import { expect, test } from '@playwright/test';
import type { BrowserContext, Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

const dotenv = readFileSync(new URL('../../.env', import.meta.url), 'utf8');
const setting = (key: string) => process.env[key] ?? dotenv.match(new RegExp('^' + key + '=(.*)$', 'm'))?.[1].trim();
const origin = process.env.TEST_ORIGIN ?? setting('APP_ORIGIN') ?? 'http://localhost:8088';
const headers = { Origin: origin };
const mediaArgs = [
  '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
  ...(process.env.CALLS_TEST_LOOPBACK === '1' ? ['--allow-loopback-in-peer-connection'] : []),
];
test.use({ launchOptions: { args: mediaArgs } });
const hangUp = /leave|hang up|покинуть|завершить/i;
const mediaCheck = process.env.CALLS_E2E_MEDIA === '1';

async function observeMedia(context: BrowserContext) {
  if (!mediaCheck) return;
  await context.addInitScript(() => {
    const peers: RTCPeerConnection[] = [];
    Object.defineProperty(globalThis, 'corpCallsTestPeers', { value: peers });
    const Peer = globalThis.RTCPeerConnection;
    globalThis.RTCPeerConnection = class extends Peer {
      constructor(config?: RTCConfiguration) {
        super(config);
        peers.push(this);
      }
    };
  });
}

async function login(context: BrowserContext, email: string, password: string) {
  const res = await context.request.post('/api/auth/login', { headers, data: { email, password } });
  expect(res.status()).toBe(200);
}

async function joinRoom(page: Page) {
  await page.getByRole('button', { name: 'Подключиться', exact: true }).click();
  const room = page.frameLocator('iframe[title="Комната встречи"]');
  const prejoin = room.locator('[data-testid="prejoin.joinMeeting"]');
  await expect(prejoin).toBeVisible({ timeout: 25000 });
  await prejoin.click();
  await expect(room.getByRole('button', { name: hangUp }).first()).toBeVisible({ timeout: 30000 });
  return room;
}

test('закрытый созвон и посещаемость с двух браузерных сессий', async ({ browser, page }) => {
  test.skip(process.env.CALLS_E2E !== '1', 'Требуется запущенный профиль calls');
  test.setTimeout(180000);
  const invitee = await browser.newContext({ baseURL: origin, permissions: ['microphone', 'camera'] });
  const outsider = await browser.newContext({ baseURL: origin });
  await page.context().grantPermissions(['microphone', 'camera']);
  await observeMedia(page.context());
  await observeMedia(invitee);
  const suffix = randomUUID().slice(0, 8);
  const password = randomUUID();
  const created: { id: string; email: string }[] = [];
  let callID: string | undefined;
  const title = 'Проверка созвона ' + suffix;
  async function employee(kind: string) {
    const email = 'call-' + kind + '-' + suffix + '@example.test';
    const response = await page.request.post('/api/users',
      { headers, data: { email, password, role: 'employee', is_active: true } });
    expect(response.status()).toBe(201);
    created.push({ id: (await response.json()).id, email });
    return email;
  }
  try {
    await login(page.context(), setting('ADMIN_EMAIL')!, setting('ADMIN_PASSWORD')!);
    const invitedEmail = await employee('invited');
    await login(invitee, invitedEmail, password);
    await login(outsider, await employee('outsider'), password);
    await page.goto('/meetings');
    await page.getByRole('button', { name: 'Создать встречу' }).click();
    await page.getByLabel('Название встречи').fill(title);
    await page.getByLabel('Почта приглашённых').fill(invitedEmail);
    const creation = page.waitForResponse(r => r.url().endsWith('/api/calls') && r.request().method() === 'POST');
    await page.getByRole('button', { name: 'Создать', exact: true }).click();
    const response = await creation;
    expect(response.status()).toBe(201);
    callID = (await response.json()).id;
    await expect(page.getByRole('heading', { name: title })).toBeVisible();
    expect((await outsider.request.get('/api/calls/' + callID)).status()).toBe(404);
    expect((await outsider.request.post('/api/calls/' + callID + '/join', { headers })).status()).toBe(404);
    expect((await invitee.request.post('/api/calls', { headers, data: { title: 'Нет права' } })).status()).toBe(403);
    expect((await invitee.request.get('/api/meetings')).status()).toBe(403);
    expect((await invitee.request.get('/api/calls/' + callID + '/attendance')).status()).toBe(403);
    expect((await invitee.request.post('/api/calls/' + callID + '/end', { headers })).status()).toBe(403);
    const invitedPage = await invitee.newPage();
    await invitedPage.goto('/meetings/calls/' + callID);
    await expect(invitedPage.getByRole('heading', { name: title })).toBeVisible();
    await page.getByRole('button', { name: 'Посещаемость' }).click();
    await expect(page.getByText('Посещение не подтверждено', { exact: false })).toBeVisible();

    const organizerRoom = await joinRoom(page);
    const invitedRoom = await joinRoom(invitedPage);
    const history = async () => {
      const res = await page.request.get('/api/calls/' + callID + '/attendance');
      expect(res.status()).toBe(200);
      return (await res.json() as { email: string; left_at: string | null }[]).filter(row => row.email === invitedEmail);
    };
    await expect.poll(async () => (await history()).length, { timeout: 20000 }).toBe(1);
    if (mediaCheck) {
      await organizerRoom.getByRole('button', { name: /unmute|включить микрофон/i }).first().click();
      await expect.poll(async () => await invitedRoom.locator('body').evaluate(async () => {
        const peers = (globalThis as typeof globalThis & { corpCallsTestPeers?: RTCPeerConnection[] }).corpCallsTestPeers;
        let received = 0;
        for (const peer of peers ?? []) {
          if (peer.connectionState === 'closed') continue;
          (await peer.getStats()).forEach(report => {
            if (report.type === 'inbound-rtp' && report.kind === 'audio') received += report.packetsReceived;
          });
        }
        return received;
      }), { timeout: 25000 }).toBeGreaterThan(10);
      await organizerRoom.getByRole('button', { name: /^mute|выключить микрофон/i }).first().click();
      await expect(organizerRoom.getByRole('button', { name: /unmute|включить микрофон/i }).first()).toBeVisible();
    }
    await invitedRoom.getByRole('button', { name: hangUp }).first().click();
    await invitedPage.getByRole('button', { name: 'Закрыть окно созвона' }).click();
    const rejoined = await joinRoom(invitedPage);
    await expect.poll(async () => (await history()).length, { timeout: 20000 }).toBe(2);
    await rejoined.getByRole('button', { name: hangUp }).first().click();
    await invitedPage.getByRole('button', { name: 'Закрыть окно созвона' }).click();
    // Prosody can retain a resumable session briefly after an abrupt frame close.
    await expect.poll(async () => (await history()).filter(row => row.left_at).length, { timeout: 80000 }).toBe(2);
    expect((await page.request.post('/api/calls/' + callID + '/end', { headers })).status()).toBe(204);
    expect((await invitee.request.post('/api/calls/' + callID + '/join', { headers })).status()).toBe(409);
  } finally {
    await Promise.all([invitee.close(), outsider.close()]);
    if (callID) await page.request.post('/api/calls/' + callID + '/end', { headers });
    for (const { id, email } of created) {
      await page.request.patch('/api/users/' + id, { headers, data: { email, role: 'employee', is_active: false } });
    }
  }
});
