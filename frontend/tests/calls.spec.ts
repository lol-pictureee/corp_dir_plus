import { chromium, expect, test } from '@playwright/test';
import type { BrowserContext, Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

const dotenv = readFileSync(new URL('../../.env', import.meta.url), 'utf8');
const setting = (key: string) => process.env[key] ?? dotenv.match(new RegExp('^' + key + '=(.*)$', 'm'))?.[1].trim();
const origin = process.env.TEST_ORIGIN ?? setting('APP_ORIGIN') ?? 'http://localhost:8088';
const headers = { Origin: origin };
const shareCheck = process.env.CALLS_E2E_SHARE === '1';
const recordingAudio = process.env.CALLS_E2E_RECORDING_WAV;
const inviteeAudio = process.env.CALLS_E2E_INVITEE_WAV;
const overlapCheck = process.env.CALLS_E2E_OVERLAP === '1';
// Compose allows 30 minutes for audio processing and then 15 for protocol generation.
const processingTimeout = 46 * 60_000;
const shareFixtureTitle = 'Corp Calls Share Fixture';
const mediaArgs = [
  '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
  ...(process.env.CALLS_TEST_LOOPBACK === '1' ? ['--allow-loopback-in-peer-connection'] : []),
  ...(shareCheck ? ['--auto-select-tab-capture-source-by-title=' + shareFixtureTitle] : []),
  ...(recordingAudio ? ['--use-file-for-fake-audio-capture=' + recordingAudio] : []),
];
test.use({ launchOptions: { args: mediaArgs } });
const hangUp = /leave|hang up|покинуть|завершить/i;
const mediaCheck = shareCheck || Boolean(recordingAudio) || process.env.CALLS_E2E_MEDIA === '1';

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

async function receivedPackets(room: Awaited<ReturnType<typeof joinRoom>>, kind: 'audio' | 'video') {
  return await room.locator('body').evaluate(async (_, wantedKind) => {
    const peers = (globalThis as typeof globalThis & { corpCallsTestPeers?: RTCPeerConnection[] }).corpCallsTestPeers;
    let received = 0;
    for (const peer of peers ?? []) {
      if (peer.connectionState === 'closed') continue;
      (await peer.getStats()).forEach(report => {
        if (report.type === 'inbound-rtp' && report.kind === wantedKind) received += report.packetsReceived;
      });
    }
    return received;
  }, kind);
}

test('закрытый созвон и посещаемость с двух браузерных сессий', async ({ browser, page }) => {
  test.skip(process.env.CALLS_E2E !== '1', 'Требуется запущенный профиль calls');
  test.setTimeout(recordingAudio ? processingTimeout + 240_000 : 180_000);
  if (inviteeAudio && !recordingAudio) throw new Error('Для двух голосов нужны оба тестовых WAV');
  if (overlapCheck && !inviteeAudio) throw new Error('Для проверки перебивания нужны оба тестовых WAV');
  const secondBrowser = inviteeAudio ? await chromium.launch({
    channel: process.env.PLAYWRIGHT_CHANNEL,
    args: mediaArgs.map(arg => arg.startsWith('--use-file-for-fake-audio-capture=')
      ? '--use-file-for-fake-audio-capture=' + inviteeAudio : arg),
  }) : undefined;
  const invitee = await (secondBrowser ?? browser).newContext({ baseURL: origin, permissions: ['microphone', 'camera'] });
  const outsider = await browser.newContext({ baseURL: origin });
  await page.context().grantPermissions(['microphone', 'camera']);
  await observeMedia(page.context());
  await observeMedia(invitee);
  const suffix = randomUUID().slice(0, 8);
  const password = randomUUID();
  const created: { id: string; email: string }[] = [];
  let callID: string | undefined;
  const title = (overlapCheck ? 'Проверка перебивания ' : 'Проверка созвона ') + suffix;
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
    await expect(page.getByRole('heading', { name: 'Встречи', exact: true })).toBeVisible();
    if (process.env.CALLS_UI_PROOF === '1') {
      await page.screenshot({ path: test.info().outputPath('calls-desktop.png') });
      await page.setViewportSize({ width: 390, height: 844 });
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
      await page.screenshot({ path: test.info().outputPath('calls-mobile.png') });
      await page.setViewportSize({ width: 1280, height: 900 });
    }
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
      await expect.poll(() => receivedPackets(invitedRoom, 'audio'), { timeout: 25000 }).toBeGreaterThan(10);
      await organizerRoom.getByRole('button', { name: /^mute|выключить микрофон/i }).first().click();
      await expect(organizerRoom.getByRole('button', { name: /unmute|включить микрофон/i }).first()).toBeVisible();
    }
    if (shareCheck) {
      const fixtureTab = await page.context().newPage();
      try {
        await fixtureTab.setContent('<title>' + shareFixtureTitle + '</title><h1>Тестовая вкладка</h1>');
        await page.bringToFront();
        await organizerRoom.getByRole('button', {
          name: /share your screen|start (sharing your screen|screen sharing)|показать экран/i,
        }).first().click({ timeout: 10000 });
        await expect.poll(() => receivedPackets(invitedRoom, 'video'), { timeout: 25000 }).toBeGreaterThan(0);
        await organizerRoom.getByRole('button', { name: /stop sharing|stop screen sharing|остановить показ/i })
          .first().click({ timeout: 10000 });
      } finally {
        await fixtureTab.close();
      }
    }
    if (recordingAudio) {
      await expect.poll(() => organizerRoom.locator('body').evaluate(() => {
        const app = (window as unknown as { APP?: { store?: { getState(): Record<string, any> } } }).APP;
        const user = app?.store?.getState()['features/base/participants']?.local;
        return user?.role === 'moderator' && String(user?.features?.recording) === 'true';
      }), { timeout: 15000 }).toBe(true);
      const recordLabel = /^(record(?: and transcribe|ing)?|start recording|stop recording)$/i;
      const recordingControl = organizerRoom.getByRole('button', { name: recordLabel })
        .or(organizerRoom.getByRole('menuitem', { name: recordLabel }))
        .or(organizerRoom.getByText(recordLabel)).first();
      const openRecording = async () => {
        await page.bringToFront();
        await organizerRoom.locator('body').hover({ position: { x: 120, y: 220 }, timeout: 5000 });
        if (!(await recordingControl.isVisible())) {
          await organizerRoom.getByRole('button', { name: 'More actions', exact: true }).click({ timeout: 10000 });
        }
        await recordingControl.click({ timeout: 10000 });
      };
      await openRecording();
      await organizerRoom.getByTestId('recordingDialog.startRecording').press('Enter', { timeout: 10000 });
      const recordingState = async (room: typeof invitedRoom) => room.locator('body').evaluate(() => {
        const app = (window as unknown as { APP?: { store?: { getState(): Record<string, any> } } }).APP;
        const state = app?.store?.getState()['features/recording'];
        return (state?.sessionDatas ?? []).map(({ mode, status }: { mode: string; status: string }) => ({ mode, status }));
      });
      // Unlike the notification toast, the file-recording session is persistent.
      try {
        await expect.poll(() => recordingState(invitedRoom), { timeout: 30000 })
          .toContainEqual({ mode: 'file', status: 'on' });
      } catch (error) {
        console.log('Recording sessions (organizer / invitee): ' +
          JSON.stringify([await recordingState(organizerRoom), await recordingState(invitedRoom)]));
        throw error;
      }
      const beforeSpeech = await receivedPackets(invitedRoom, 'audio');
      const recordingClock = Date.now();
      await organizerRoom.getByRole('button', { name: /unmute/i }).first().click();
      await expect.poll(() => receivedPackets(invitedRoom, 'audio'), { timeout: 25000 }).toBeGreaterThan(beforeSpeech + 20);
      if (inviteeAudio) {
        await new Promise(resolve => setTimeout(resolve, overlapCheck ? 6500 : 20000));
        if (!overlapCheck) await organizerRoom.getByRole('button', { name: /^mute/i }).first().click();
        const beforeInvitee = await receivedPackets(organizerRoom, 'audio');
        await invitedPage.bringToFront();
        await invitedRoom.getByRole('button', { name: 'Unmute microphone', exact: true }).press('Enter');
        await expect(invitedRoom.getByRole('button', { name: 'Mute microphone', exact: true })).toBeVisible();
        await expect.poll(() => receivedPackets(organizerRoom, 'audio'), { timeout: 25000 })
          .toBeGreaterThan(beforeInvitee + 20);
        if (overlapCheck) {
          const start = Date.now();
          const [a, b] = await Promise.all([receivedPackets(organizerRoom, 'audio'), receivedPackets(invitedRoom, 'audio')]);
          await new Promise(resolve => setTimeout(resolve, 8000));
          const [endA, endB] = await Promise.all([receivedPackets(organizerRoom, 'audio'), receivedPackets(invitedRoom, 'audio')]);
          expect(endA - a).toBeGreaterThan(20);
          expect(endB - b).toBeGreaterThan(20);
          await page.bringToFront();
          await organizerRoom.getByRole('button', { name: 'Mute microphone', exact: true }).press('Enter');
          await expect(organizerRoom.getByRole('button', { name: 'Unmute microphone', exact: true })).toBeVisible();
          console.log('Двустороннее аудио в окне ' + ((start - recordingClock) / 1000).toFixed(1) + '–' +
            ((Date.now() - recordingClock) / 1000).toFixed(1) + ' с после сигнала записи; пакеты: ' + (endA - a) + '/' + (endB - b));
          await new Promise(resolve => setTimeout(resolve, 7000));
          await invitedPage.bringToFront();
        } else {
          await new Promise(resolve => setTimeout(resolve, 20000));
        }
        await invitedRoom.getByRole('button', { name: 'Mute microphone', exact: true }).press('Enter');
      } else {
        // The local browser repeats the ~16 s WAV; record at least two cycles.
        await new Promise(resolve => setTimeout(resolve, 35000));
      }
      await openRecording();
      await organizerRoom.getByTestId('recordingDialog.stopRecording').press('Enter', { timeout: 10000 });
      console.log('Jibri recording stopped after the synthetic speech fixture');
      const archive = '/api/calls/' + callID + '/recordings';
      const recordings = async () => {
        const reply = await page.request.get(archive);
        expect(reply.status()).toBe(200);
        return reply.json() as Promise<{ id: number; status: string }[]>;
      };
      await expect.poll(async () => (await recordings()).length, { timeout: 100000 }).toBe(1);
      const [recording] = await recordings();
      const path = archive + '/' + recording.id;
      console.log('Jibri audio imported as recording ' + recording.id + ', call ' + callID);
      expect((await page.request.get('/api/meetings/' + recording.id)).status()).toBe(404);
      expect((await outsider.request.get(archive)).status()).toBe(404);
      expect(await (await invitee.request.get(archive)).json()).toEqual([]);
      expect((await invitee.request.get(path + '/audio')).status()).toBe(403);
      expect((await invitee.request.get(path + '/protocol')).status()).toBe(404);
      expect((await page.request.get(path + '/audio', { headers: { Range: 'bytes=0-63' } })).status()).toBe(206);
      if (overlapCheck) {
        const transcript = page.getByRole('region', { name: 'Расшифровка по спикерам' });
        await expect(transcript.getByRole('listitem').first()).toBeVisible({ timeout: processingTimeout });
        const detail = await page.request.get(path + '/detail');
        expect(detail.status()).toBe(200);
        const { speech_overlaps = [], segments = [] } = await detail.json();
        const player = page.locator('audio[aria-label="Аудиозапись созвона"]');
        const search = transcript.getByRole('searchbox', { name: 'Поиск по расшифровке' });
        const sample = segments[0]?.text.trim().split(/\s+/)[0];
        if (sample) {
          await search.fill(sample.toUpperCase());
          await expect(transcript.locator('mark[data-current-match]')).toHaveText(sample);
          await transcript.locator('mark[data-current-match]').getByRole('button').press('Enter');
          await expect.poll(() => player.evaluate(audio => (audio as HTMLAudioElement).currentTime))
            .toBeCloseTo(segments[0].start_time, 2);
          await search.fill('');
          await expect(transcript.locator('mark')).toHaveCount(0);
        }
        await expect(transcript.getByText('Говорят одновременно', { exact: true })).toHaveCount(speech_overlaps.length);
        const clips = transcript.getByRole('button', { name: /^Перейти к реплике:/ });
        const follow = transcript.getByRole('switch', { name: 'Автопрокрутка' });
        await expect(follow).toBeChecked();
        const clipIndex = segments.findIndex((seg: { start_time: number }) => seg.start_time > 0.5);
        if (clipIndex !== -1) {
          await clips.nth(clipIndex).click();
          await expect.poll(() => player.evaluate(audio => (audio as HTMLAudioElement).currentTime))
            .toBeCloseTo(segments[clipIndex].start_time, 2);
          const clip = segments[clipIndex];
          await follow.uncheck();
          await player.evaluate((audio, seconds) => { (audio as HTMLAudioElement).currentTime = seconds; },
            (clip.start_time + clip.end_time) / 2);
          await expect(clips.nth(clipIndex).locator('..')).toHaveAttribute('aria-current', 'true');
          await expect(follow).not.toBeChecked();
          await follow.check();
        }
        if (speech_overlaps.length) {
          await transcript.getByRole('button', { name: /^Перейти к одновременной речи:/ }).first().press('Enter');
          await expect.poll(() => player.evaluate(audio => (audio as HTMLAudioElement).currentTime))
            .toBeCloseTo(speech_overlaps[0].start_time, 2);
        }
        const rows = await transcript.getByRole('listitem').filter({ has: page.locator('time') }).evaluateAll(items => items.map(item => ({
          time: item.querySelector('time')?.textContent,
          speaker: item.querySelector('strong')?.textContent,
          text: item.querySelector('p')?.textContent,
        })));
        console.log('Обнаруженные интервалы наложения речи: ' + JSON.stringify(speech_overlaps));
        console.log('Реплики в вебе: ' + JSON.stringify(rows));
        return;
      }
      await expect.poll(async () => (await recordings())[0]?.status, {
        timeout: processingTimeout, intervals: [1000, 3000, 8000, 15000],
      }).toMatch(/^(completed|error)$/);
      expect((await recordings())[0]?.status).toBe('completed');
      const result = await page.request.get(path + '/detail');
      const detail = await result.json();
      expect(detail.segments.map((seg: { text: string }) => seg.text).join(' ')).toMatch(/демонстрац|макет|оборудован/i);
      expect(detail.summary.summary).toBeTruthy();
      if (inviteeAudio) {
        const segments = detail.segments as { text: string; speaker: string | null }[];
        const labels = (pattern: RegExp) => new Set(segments
          .filter(seg => seg.speaker && pattern.test(seg.text)).map(seg => seg.speaker));
        const first = labels(/макет|демонстрац/i);
        const second = labels(/оборудован|микрофон|поставк/i);
        console.log('Реплики: ' + JSON.stringify(segments));
        expect(first.size).toBe(1);
        expect(second.size).toBe(1);
        expect([...first]).not.toEqual([...second]);
        const transcript = page.getByRole('region', { name: 'Расшифровка по спикерам' });
        await expect(transcript.getByText(String([...first][0]) + ':', { exact: true }).first()).toBeVisible();
        await expect(transcript.getByText(String([...second][0]) + ':', { exact: true }).first()).toBeVisible();
        const md = await page.request.get(path + '/export?format=markdown');
        expect(md.status()).toBe(200);
        expect(md.headers()['content-disposition']).toMatch(/attachment.*\.md"/);
        expect(md.headers()['cache-control']).toBe('no-store');
        const markdown = await md.text();
        expect(markdown).toContain(String([...first][0]));
        expect(markdown).toContain(String([...second][0]));
        const json = await page.request.get(path + '/export?format=json');
        expect(json.status()).toBe(200);
        expect(json.headers()['content-disposition']).toMatch(/attachment.*\.json"/);
        expect(await json.json()).toEqual(detail.summary);
      }
      expect((await page.request.post(path + '/publish', { headers })).status()).toBe(204);
      expect((await invitee.request.get(path + '/protocol')).status()).toBe(200);
      expect((await invitee.request.get(path + '/audio')).status()).toBe(403);
      expect((await outsider.request.get(path + '/protocol')).status()).toBe(404);
      if (inviteeAudio) {
        expect((await invitee.request.get(path + '/export?format=markdown')).status()).toBe(403);
        expect((await outsider.request.get(path + '/export?format=json')).status()).toBe(404);
      }
      console.log('Whisper transcript and Gemma protocol verified; publication respected access rules');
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
    await secondBrowser?.close();
    if (callID) await page.request.post('/api/calls/' + callID + '/end', { headers });
    for (const { id, email } of created) {
      await page.request.patch('/api/users/' + id, { headers, data: { email, role: 'employee', is_active: false } });
    }
  }
});
