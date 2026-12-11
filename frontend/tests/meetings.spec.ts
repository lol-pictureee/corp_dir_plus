import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';

const dotenv = readFileSync(new URL('../../.env', import.meta.url), 'utf8');
const setting = (key: string) => process.env[key] ?? dotenv.match(new RegExp('^' + key + '=(.*)$', 'm'))?.[1].trim();
const realAudio = process.env.MEETING_TEST_WAV;
const existingFixture = process.env.MEETING_TEST_FIXTURE_ID;

function silenceWAV() {
  const sampleBytes = 32_000;
  const buffer = Buffer.alloc(44 + sampleBytes);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + sampleBytes, 4);
  buffer.write('WAVEfmt ', 8);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(16_000, 24);
  buffer.writeUInt32LE(32_000, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(sampleBytes, 40);
  return buffer;
}

test('meeting upload, processing status and confirmed removal through the directory', async ({ page }) => {
  const expectsProtocol = Boolean(realAudio || existingFixture);
  test.setTimeout(expectsProtocol ? 980_000 : 75_000);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Вход в справочник' })).toBeVisible();
  expect((await page.request.get('/api/meetings')).status()).toBe(401);
  await page.getByLabel('Служебная почта').fill(setting('ADMIN_EMAIL')!);
  await page.getByLabel('Пароль').fill(setting('ADMIN_PASSWORD')!);
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await page.getByRole('button', { name: 'Оставить как есть' }).click();
  await page.getByRole('link', { name: 'Встречи', exact: true }).click();
  await page.getByRole('link', { name: 'Архив', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Встречи', exact: true })).toBeVisible();
  const archive = await page.request.get('/api/meetings');
  expect(archive.status()).toBe(200);
  const originalIDs = new Set(((await archive.json()) ?? []).map((entry: { id: number }) => entry.id));
  let id: number, filename: string, name: string;
  if (existingFixture) {
    expect(existingFixture).toMatch(/^\d+$/);
    id = Number(existingFixture);
    const result = await page.request.get('/api/meetings/' + id);
    expect(result.status()).toBe(200);
    const detail = await result.json();
    name = detail.meeting.original_name;
    filename = detail.meeting.filename;
    expect(name).toMatch(/^integration-check-\d+\.wav$/);
    originalIDs.delete(id);
    await page.goto('/meetings/' + id);
  } else {
    name = 'integration-check-' + Date.now() + '.wav';
    await page.getByRole('button', { name: 'Загрузить запись' }).click();
    await page.locator('input[type=file]').setInputFiles({
      name, mimeType: 'audio/wav', buffer: realAudio ? readFileSync(realAudio) : silenceWAV(),
    });
    const upload = page.waitForResponse(response => response.url().endsWith('/api/meetings/upload'));
    await page.getByRole('button', { name: 'Начать обработку' }).click();
    const response = await upload;
    expect(response.status()).toBe(200);
    ({ id, filename } = await response.json());
    expect(originalIDs.has(id)).toBeFalsy();
  }
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
  await expect.poll(async () => {
    const result = await page.request.get('/api/meetings/' + id);
    return (await result.json()).meeting?.status;
  }, { timeout: expectsProtocol ? 940_000 : 58_000, intervals: [1000, 2000, 5000] }).toMatch(expectsProtocol ? /^completed$/ : /^(completed|error)$/);
  if (expectsProtocol) {
    const detail = await (await page.request.get('/api/meetings/' + id)).json();
    expect(detail.segments.length).toBeGreaterThan(0);
    expect(detail.summary.summary).toBeTruthy();
    expect((await page.request.get('/api/meetings/' + id + '/export?format=markdown')).status()).toBe(200);
  }
  await page.setViewportSize({ width: 390, height: 850 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
  await page.getByRole('button', { name: 'Удалить встречу', exact: true }).click();
  const deleteResponse = page.waitForResponse(r => r.request().method() === 'DELETE' && r.url().endsWith('/api/meetings/' + id));
  await page.getByRole('dialog').getByRole('button', { name: 'Удалить встречу', exact: true }).click();
  expect((await deleteResponse).status()).toBe(204);
  await expect(page.getByRole('heading', { name: 'Встречи', exact: true })).toBeVisible();
  expect((await page.request.get('/api/meetings/' + id)).status()).toBe(404);
  expect((await page.request.get('/api/meetings/' + id + '/export?format=json')).status()).toBe(404);
  const finalRows = (await (await page.request.get('/api/meetings')).json()) ?? [];
  expect(finalRows.map((entry: { id: number }) => entry.id)).toEqual(expect.arrayContaining([...originalIDs]));
  console.log(`Verified deletion of test meeting ${id}, storage name ${filename}`);
});
