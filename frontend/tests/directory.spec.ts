import { expect, test } from '@playwright/test';
import type { APIRequestContext } from '@playwright/test';
import { readFileSync, mkdirSync } from 'node:fs';

const dotenv = readFileSync(new URL('../../.env', import.meta.url), 'utf8');
const setting = (key: string) => process.env[key] ?? dotenv.match(new RegExp('^' + key + '=(.*)$', 'm'))?.[1].trim();
const email = setting('ADMIN_EMAIL')!;
const password = setting('ADMIN_PASSWORD')!;
const origin = process.env.TEST_ORIGIN ?? setting('APP_ORIGIN') ?? 'http://localhost:8080';
const suffix = Date.now().toString(36);
const cleanups: (() => Promise<unknown>)[] = [];

test.afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
  cleanups.length = 0;
});

async function mutate(request: APIRequestContext, path: string, method: string, data?: unknown) {
  return request.fetch('/api' + path, { method, data, headers: { Origin: origin } });
}

test('real directory, persisted edit, favorites, scoped roles and photo validation', async ({ page, browser }, testInfo) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const request = page.request;
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Вход в справочник' })).toBeVisible();
  expect((await request.get('/api/employees')).status()).toBe(401);
  expect((await request.post('/api/auth/login', { data: { email, password } })).status()).toBe(403);
  await page.getByLabel('Служебная почта').fill(email);
  await page.getByLabel('Пароль').fill(password);
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await page.getByRole('button', { name: 'Оставить как есть' }).click();
  await expect(page.getByRole('heading', { name: 'Сотрудники', exact: true })).toBeVisible();
  expect((await request.get('/api/auth/me')).status()).toBe(200);
  const departmentName = 'Проверка отдела ' + suffix;
  const positionName = 'Инженер ' + suffix;
  const deptResponse = await mutate(request, '/departments', 'POST', { name: departmentName });
  expect(deptResponse.status()).toBe(201);
  const department = (await deptResponse.json()).id;
  cleanups.push(() => mutate(request, '/departments/' + department, 'DELETE'));
  const posResponse = await mutate(request, '/positions', 'POST', { title: positionName, level: 2, salary_range_min: 100, salary_range_max: 200 });
  expect(posResponse.status()).toBe(201);
  const position = (await posResponse.json()).id;
  cleanups.push(() => mutate(request, '/positions/' + position, 'DELETE'));
  const suffixB = 'Подраздел ' + suffix;
  const childResponse = await mutate(request, '/departments', 'POST', { name: suffixB, parent_department_id: department });
  expect(childResponse.status()).toBe(201);
  const child = (await childResponse.json()).id;
  cleanups.push(() => mutate(request, '/departments/' + child, 'DELETE'));
  expect((await mutate(request, '/departments/' + department, 'PATCH', { parent_department_id: child })).status()).toBe(409);
  await page.reload();
  const duplicate = 'qa-' + suffix + '@example.test';
  await page.getByRole('link', { name: 'Добавить сотрудника' }).click();
  await page.getByLabel('Фамилия').fill('Проверочный');
  await page.getByLabel('Имя', { exact: true }).fill('Алексей');
  await page.getByLabel('Служебная почта').fill(duplicate);
  await page.getByLabel('Внутренний номер').fill('7103');
  await page.getByLabel('Дата найма').fill('2025-03-10');
  await page.getByLabel('Подразделение', { exact: true }).selectOption(department);
  await page.getByLabel('Должность', { exact: true }).selectOption(position);
  await page.getByLabel('Кадровые заметки').fill('Служебная тестовая заметка');
  const created = page.waitForResponse(response => response.url().endsWith('/api/employees') && response.request().method() === 'POST');
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
  const createdResponse = await created;
  expect(createdResponse.status(), await createdResponse.text()).toBe(201);
  const id = (await createdResponse.json()).id;
  const profile = '/employees/' + id;
  cleanups.push(() => mutate(request, profile, 'DELETE'));
  await expect(page.getByRole('heading', { name: 'Проверочный Алексей' })).toBeVisible();
  expect((await mutate(request, '/employees', 'POST', { first_name: 'Тест', last_name: 'Копия', email: duplicate.toUpperCase(), hire_date: '2025-03-10', internal_number: '1', department_id: department, position_id: position })).status()).toBe(409);
  expect((await mutate(request, '/departments/' + department, 'DELETE')).status()).toBe(409);
  await page.getByRole('link', { name: 'Редактировать' }).click();
  await page.getByLabel('Служебный телефон').fill('+7 900 000 00 00');
  await page.getByRole('link', { name: 'Подразделения', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Выйти без сохранения?' })).toBeVisible();
  await page.getByRole('button', { name: 'Продолжить редактирование' }).click();
  await expect(page.getByLabel('Служебный телефон')).toHaveValue('+7 900 000 00 00');
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect(page.getByText('+7 900 000 00 00')).toBeVisible();
  await page.reload();
  await expect(page.getByText('+7 900 000 00 00')).toBeVisible();
  await page.getByRole('button', { name: 'В избранное', exact: true }).click();
  await expect(page.getByRole('button', { name: 'В избранном', exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Избранное', exact: true }).click();
  await expect(page.locator('a.identity[href="' + profile + '"]')).toBeVisible();
  await page.getByRole('link', { name: 'Сотрудники', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Поиск сотрудников' }).fill(duplicate);
  await expect(page).toHaveURL(/search=qa-/);
  await expect(page.locator('a.identity[href="' + profile + '"]')).toBeVisible();
  await page.getByLabel('Подразделение', { exact: true }).selectOption(department);
  await expect(page).toHaveURL(/department_id=/);

  const actor = await (await request.get('/api/auth/me')).json();
  cleanups.push(() => mutate(request, '/users/' + actor.id, 'PATCH', {
    email, role: 'admin', employee_id: actor.employee_id, biometric_search: actor.biometric_search,
    biometric_manage: actor.biometric_manage, is_active: true,
  }));
  expect((await mutate(request, profile + '/create-embedding', 'POST')).status()).toBe(403);
  expect((await mutate(request, '/users/' + actor.id, 'PATCH', {
    email, role: 'admin', employee_id: actor.employee_id, biometric_search: true, biometric_manage: true, is_active: true,
  })).status()).toBe(200);
  const blank = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aEdkAAAAASUVORK5CYII=', 'base64');
  const photo = { name: 'blank.png', mimeType: 'image/png', buffer: blank };
  const postPhoto = (path: string, file = photo) =>
    request.post('/api' + path, { headers: { Origin: origin }, multipart: { photo: file } });
  expect((await postPhoto(profile + '/create-embedding')).status()).toBe(403);
  const consent = { scope: 'avatar', legal_basis: 'Только тестовые данные QA', expires_at: new Date(Date.now() + 86_400_000).toISOString() };
  expect((await mutate(request, profile + '/biometrics/consent', 'POST', consent)).status()).toBe(204);
  const uploaded = await postPhoto(profile + '/avatar');
  expect(uploaded.status(), await uploaded.text()).toBe(204);
  expect((await request.get('/api' + profile + '/avatar')).headers()['content-type']).toContain('image/jpeg');
  expect((await mutate(request, profile + '/biometrics/revoke-consent', 'POST', { scope: 'avatar' })).status()).toBe(204);
  expect((await request.get('/api' + profile + '/avatar')).status()).toBe(404);
  const blankResponse = await postPhoto('/employees/search-by-photo');
  expect(blankResponse.status(), await blankResponse.text()).toBe(422);
  expect((await blankResponse.json()).error.code).toBe('FACE_NOT_FOUND');
  const invalid = await postPhoto('/employees/search-by-photo', { name: 'bad.png', mimeType: 'image/png', buffer: Buffer.from('fake') });
  expect(invalid.status()).toBe(415);
  const realPhoto = process.env.CONSENTED_TEST_PHOTO;
  if (realPhoto) {
    const mime = /\.png$/i.test(realPhoto) ? 'image/png' : /\.webp$/i.test(realPhoto) ? 'image/webp' : 'image/jpeg';
    const authorized = { name: 'authorized-fixture', mimeType: mime, buffer: readFileSync(realPhoto) };
    expect((await mutate(request, profile + '/biometrics/consent', 'POST', { ...consent, scope: 'face_search' })).status()).toBe(204);
    const enrolled = await postPhoto(profile + '/create-embedding', authorized);
    expect(enrolled.status(), await enrolled.text()).toBe(200);
    expect(await (await request.get('/api' + profile + '/biometrics/status')).json()).toMatchObject({ has_template: true });
    await page.reload();
    await page.getByRole('button', { name: 'Поиск по фото', exact: true }).click();
    const searchDialog = page.getByRole('dialog', { name: 'Поиск по фотографии' });
    await searchDialog.locator('input[type=file]').setInputFiles(authorized);
    const searchResponse = page.waitForResponse(response =>
      response.url().endsWith('/api/employees/search-by-photo') && response.request().method() === 'POST',
    );
    await searchDialog.getByRole('button', { name: 'Найти совпадения' }).click();
    const found = await searchResponse;
    expect(found.status(), await found.text()).toBe(200);
    expect((await found.json()).results).toEqual(expect.arrayContaining([expect.objectContaining({ employee_id: id })]));
    await expect(searchDialog.getByRole('link', { name: /Проверочный Алексей/ })).toBeVisible();
    await page.keyboard.press('Escape');
    expect((await mutate(request, profile + '/biometrics/revoke-consent', 'POST', { scope: 'face_search' })).status()).toBe(204);
    expect(await (await request.get('/api' + profile + '/biometrics/status')).json()).toMatchObject({ has_template: false });
    const absent = await postPhoto('/employees/search-by-photo', authorized);
    expect(absent.status()).toBe(200);
    expect((await absent.json()).results).not.toEqual(expect.arrayContaining([expect.objectContaining({ employee_id: id })]));
  }

  const lowEmail = 'employee-' + suffix + '@example.test';
  const lowPassword = 'qa-' + crypto.randomUUID();
  const accountResult = await mutate(request, '/users', 'POST', { email: lowEmail, password: lowPassword, role: 'employee', is_active: true });
  expect(accountResult.status()).toBe(201);
  const lowID = (await accountResult.json()).id;
  cleanups.push(() => mutate(request, '/users/' + lowID, 'PATCH', { email: lowEmail, role: 'employee', is_active: false }));
  const low = await browser.newContext({ baseURL: origin });
  try {
    expect((await mutate(low.request, '/auth/login', 'POST', { email: lowEmail, password: lowPassword })).status()).toBe(200);
    const visible = await (await low.request.get('/api' + profile)).json();
    expect(visible).not.toHaveProperty('notes');
    expect(visible).not.toHaveProperty('face_embedding');
    const positions = await (await low.request.get('/api/positions')).json();
    expect(positions.find((item: { id: string }) => item.id === position)).not.toHaveProperty('salary_range_min');
    expect((await mutate(low.request, profile, 'PATCH', { notes: 'denied' })).status()).toBe(403);
    expect((await low.request.get('/api' + profile + '/biometrics/status')).status()).toBe(403);
    expect((await low.request.get('/api/meetings')).status()).toBe(403);
    const foreignResponse = await mutate(request, '/employees', 'POST', {
      first_name: 'Сергей', last_name: 'Тестовый', email: 'outside-' + suffix + '@example.test',
      hire_date: '2025-03-10', internal_number: '7104', department_id: child, position_id: position,
    });
    expect(foreignResponse.status()).toBe(201);
    const foreign = '/employees/' + (await foreignResponse.json()).id;
    cleanups.push(() => mutate(request, foreign, 'DELETE'));
    expect((await mutate(request, '/users/' + lowID, 'PATCH', {
      email: lowEmail, role: 'manager', employee_id: id, is_active: true,
    })).status()).toBe(200);
    expect((await low.request.get('/api' + profile)).status()).toBe(200);
    expect((await low.request.get('/api' + foreign)).status()).toBe(404);
    expect((await mutate(low.request, '/me/favorites/' + foreign.split('/').pop(), 'POST')).status()).toBe(404);
    expect((await mutate(request, foreign, 'DELETE')).status()).toBe(204);
  } finally { await low.close(); }

  await page.reload();
  await expect(page.getByRole('button', { name: 'Поиск по фото', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Поиск по фото', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Поиск по фото', exact: true })).toBeFocused();
  await page.goto('/employees');
  await page.setViewportSize({ width: 1440, height: 900 });
  const preview = page.getByRole('complementary', { name: 'Предпросмотр профиля' });
  const employeeLink = page.locator('a.identity[href="' + profile + '"]');
  await employeeLink.click();
  await expect(employeeLink).toHaveAttribute('aria-current', 'true');
  await expect(preview.getByRole('heading', { name: 'Проверочный Алексей' })).toBeVisible();
  await expect(preview.getByRole('link', { name: 'Открыть профиль' })).toHaveAttribute('href', profile);
  await preview.getByRole('button', { name: 'Журнал' }).click();
  await expect(preview.getByText('Последнее изменение:', { exact: false })).toBeVisible();
  await preview.getByRole('button', { name: 'О сотруднике' }).click();
  await page.getByRole('navigation', { name: 'Отчёты' }).getByRole('link', { name: 'Аналитика' }).click();
  await expect(page.getByRole('heading', { name: 'Активные сотрудники' })).toBeVisible();
  await page.getByRole('link', { name: departmentName, exact: true }).click();
  await expect(page).toHaveURL(/department_id=/);
  await page.goto('/employees');
  mkdirSync(testInfo.outputDir, { recursive: true });
  for (const width of [1440, 1024, 768, 390, 360]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(page.locator('a.identity[href="' + profile + '"]')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
    if (width === 1440 || width === 390) {
      await page.locator('.roster tbody tr').first().waitFor();
      await page.screenshot({ path: testInfo.outputPath('catalog-' + width + '.png'), animations: 'disabled' });
    }
  }
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  expect(await page.locator('.page-enter').evaluate(node => parseFloat(getComputedStyle(node).animationDuration))).toBeLessThan(.001);
  expect(errors).toEqual([]);
  expect((await mutate(request, profile, 'DELETE')).status()).toBe(204);
  expect((await mutate(request, '/departments/' + child, 'DELETE')).status()).toBe(204);
  expect((await mutate(request, '/departments/' + department, 'DELETE')).status()).toBe(204);
  expect((await mutate(request, '/positions/' + position, 'DELETE')).status()).toBe(204);
});
