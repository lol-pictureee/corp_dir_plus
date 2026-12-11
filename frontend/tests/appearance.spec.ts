import { expect, test } from '@playwright/test';

test('персонализация при первом входе и изоляция настроек по учётным записям', async ({ page }) => {
  let actor = { id: 'appearance-admin', email: 'appearance-admin@example.test', role: 'admin' };
  await page.route('**/api/**', route => route.fulfill({ status: 503, json: { message: 'Не используется в тесте' } }));
  await page.route('**/api/auth/me', route => route.fulfill({
    json: { ...actor, employee_id: null, biometric_search: false, biometric_manage: false },
  }));
  await page.goto('/employees');
  const welcome = page.getByRole('dialog', { name: 'Добро пожаловать!' });
  await expect(welcome.getByRole('radio', { name: /Администрирование/ })).toBeChecked();
  await welcome.getByLabel('Тема').selectOption('light');
  await welcome.getByRole('button', { name: 'Сохранить и продолжить' }).click();
  await expect(welcome).toHaveCount(0);
  const nav = page.getByRole('navigation', { name: 'Разделы справочника' });
  await expect(nav.getByRole('link').first()).toHaveAccessibleName('Встречи');
  await page.getByRole('navigation', { name: 'Управление' }).getByRole('link', { name: 'Настройки' }).click();
  await page.getByRole('button', { name: 'Выше: Сотрудники', exact: true }).click();
  await page.getByRole('button', { name: 'Открепить: Избранное', exact: true }).click();
  await page.reload();
  await expect(nav.getByRole('link').first()).toHaveAccessibleName('Сотрудники');
  await expect(nav.getByRole('link', { name: 'Встречи' })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Избранное' })).toHaveCount(0);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

  actor = { id: 'appearance-employee', email: 'appearance-employee@example.test', role: 'employee' };
  await page.goto('/employees');
  await expect(welcome).toBeVisible();
  await welcome.getByRole('button', { name: 'Оставить как есть' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(nav.getByRole('link', { name: 'Избранное' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Учётные записи' })).toHaveCount(0);
  await page.reload();
  await expect(nav.getByRole('link', { name: 'Сотрудники' })).toBeVisible();
  await expect(welcome).toHaveCount(0);
});
