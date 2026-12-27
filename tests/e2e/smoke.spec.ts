// Concept: a smoke test covers the path a person takes, from sign-in to live data.
// Unit and integration tests cover the details, so this stays short.
import { expect, test, type Page } from '@playwright/test';

async function signIn(page: Page, email: string) {
  await page.goto('/');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(process.env['DEMO_PASSWORD'] ?? 'pulse-demo');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('.connection')).toContainText('Live');
}

test('live data reaches the page, and a machine opens', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await signIn(page, 'admin@acme.example');
  await expect(page.getByRole('button', { name: /All machines/ })).toContainText(/70\d/); // 701 when a real agent has enrolled
  // Only the visible rows exist in the page.
  expect(await page.locator('.fleet-row .hostname').count()).toBeLessThan(60);

  await page.getByLabel('Search machines').fill('LON-WS-005');
  const cpu = page.locator('.fleet-row .meter').first();
  const before = await cpu.innerText();
  await expect.poll(() => cpu.innerText(), { timeout: 15_000 }).not.toBe(before);

  await page.locator('.fleet-row .hostname').first().click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('LON-WS-005');
  await page.getByRole('region', { name: 'CPU' }).getByRole('button', { name: 'Show table' }).click();
  await expect(page.getByRole('region', { name: 'CPU' }).locator('tbody tr').nth(10)).toBeVisible();
  expect(errors).toEqual([]);
});

test('another organisation sees its own fleet and no Lab', async ({ page }) => {
  await signIn(page, 'admin@globex.example');
  await expect(page.getByRole('button', { name: /All machines/ })).toContainText('300');
  await expect(page.getByRole('link', { name: 'Engineering Lab' })).toHaveCount(0);
  await page.goto('/lab');
  await expect(page.getByText('There is no page here')).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
});

test('a consultant switches organisation, and the fleet changes with it', async ({ page }) => {
  await signIn(page, 'consultant@pulse.example');
  const total = page.getByRole('button', { name: /All machines/ });
  await expect(total).toContainText(/70\d/);
  await page.getByLabel('Organisation').selectOption({ label: 'Globex' });
  await expect(total).toContainText('300');
  await expect(page.locator('.connection')).toContainText('Live');
});
