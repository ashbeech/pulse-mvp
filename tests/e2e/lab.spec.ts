// Concept: the page must never mix up measured and simulated. This checks the label in both builds.
// Set PUBLIC_DEMO=true with BASE_URL to test the public site. Without it, this tests the local stack and its real Lab.
import { expect, test } from '@playwright/test';

const PUBLIC_DEMO = process.env['PUBLIC_DEMO'] === 'true';

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Email').fill('admin@acme.example');
  await page.getByLabel('Password').fill(process.env['DEMO_PASSWORD'] ?? 'pulse-demo');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('link', { name: 'Engineering Lab' }).click();
  await expect(page.getByRole('heading', { name: 'Engineering Lab' })).toBeVisible();
});

test('the local Lab does not show simulated data', async ({ page }) => {
  test.skip(PUBLIC_DEMO, 'the public demo has no real Lab');
  await expect(page.getByRole('list', { name: 'Containers' })).toContainText('docker-proxy');
  await expect(page.getByText('Demo simulated data')).toHaveCount(0);
});

test('the public Lab is labelled, responds, and sends nothing to a Lab service', async ({ page }) => {
  test.skip(!PUBLIC_DEMO, 'the local stack has the real Lab');
  const labRequests: string[] = [];
  page.on('request', (request) => { if (request.url().includes('/lab-api/')) labRequests.push(request.url()); });
  const notice = page.getByText('Demo simulated data');
  await expect(notice).toBeVisible();

  const redis = page.locator('.scenario', { has: page.getByRole('heading', { name: 'Redis', exact: true }) });
  await redis.getByRole('button', { name: 'Stop' }).click();
  await expect(page.getByRole('list', { name: 'Containers' })).toContainText('redis stopped');
  const waiting = page.locator('.chart-card', { hasText: 'Waiting events' }).locator('.chart-value');
  await expect(waiting).toHaveText(/^[1-9][\d,.\s]* in outbox/);
  await redis.getByRole('button', { name: 'Start' }).click();
  await expect(waiting).toHaveText('0 in outbox');

  // The label stays in view at the bottom of the page.
  await page.getByRole('region', { name: 'Render pressure' }).scrollIntoViewIfNeeded();
  await expect(notice).toBeInViewport();
  expect(labRequests).toEqual([]);
});
