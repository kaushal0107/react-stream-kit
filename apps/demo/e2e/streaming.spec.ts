import { expect, test, type Page } from '@playwright/test';

const conversation = (page: Page, name: string | RegExp) =>
  page.getByRole('navigation', { name: 'Conversations' }).getByRole('button', { name });

const liveResponse = (page: Page) => page.getByTestId('live-response');

async function send(page: Page, prompt: string) {
  const input = page.getByLabel('Message', { exact: true });
  await input.fill(prompt);
  await input.press('Enter');
}

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.waitForLoadState('networkidle');
});

test('a stream keeps going while you look at another conversation', async ({ page }) => {
  await send(page, 'Why do streaming UIs break when I switch conversations?');
  await expect(liveResponse(page)).toHaveAttribute('data-status', 'streaming');
  const before = (await liveResponse(page).textContent()) ?? '';

  // Switching fully unmounts the thread component.
  await conversation(page, /Back-pressure/).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Back-pressure');
  await expect(conversation(page, /Surviving remounts/)).toContainText(/Streaming|Done/);

  await conversation(page, /Surviving remounts/).click();
  await expect(liveResponse(page)).toHaveAttribute('data-status', 'done', { timeout: 15_000 });
  const after = (await liveResponse(page).textContent()) ?? '';
  expect(after.length).toBeGreaterThan(before.length);
  expect(after).toContain('Naive streaming code');
  expect(after).toContain('not the stream.');
});

test('stop keeps partial text, then continue and regenerate', async ({ page }) => {
  await send(page, 'Explain back-pressure in one minute');
  await expect(liveResponse(page)).toHaveAttribute('data-status', 'streaming');
  await page.getByLabel('Message', { exact: true }).press('Escape');

  await expect(liveResponse(page)).toHaveAttribute('data-status', 'aborted');
  await expect(page.getByTestId('stream-meta')).toContainText('Stopped');
  const partial = (await liveResponse(page).textContent()) ?? '';
  expect(partial.length).toBeGreaterThan(0);

  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(liveResponse(page)).toHaveAttribute('data-status', 'done', { timeout: 15_000 });
  const continued = (await liveResponse(page).textContent()) ?? '';
  expect(continued.startsWith(partial)).toBe(true);
  expect(continued).toContain('sixty times a second instead of six hundred.');

  await page.getByRole('button', { name: 'Regenerate' }).click();
  await expect(liveResponse(page)).toHaveAttribute('data-status', /connecting|streaming/);
  await expect(liveResponse(page)).toHaveAttribute('data-status', 'done', { timeout: 15_000 });
});

test('recovers from a dropped connection without duplicating text', async ({ page }) => {
  await page.getByRole('switch', { name: 'Simulate network drop' }).click();
  await send(page, 'Write a haiku about reconnecting');

  // The "Reconnecting" state can be too brief to observe on a fast runner, so
  // assert on the outcome: exactly one recovered drop and no duplicated text.
  await expect(liveResponse(page)).toHaveAttribute('data-status', 'done', { timeout: 15_000 });
  await expect(page.getByTestId('stream-meta')).toContainText('recovered from 1 drop');

  const text = (await liveResponse(page).textContent()) ?? '';
  expect(text.startsWith('Reconnecting quietly,')).toBe(true);
  expect(text.endsWith('dropped on arrival.')).toBe(true);
  expect(text.match(/Each event carries an id/g)).toHaveLength(1);
});

test('runs several streams concurrently', async ({ page }) => {
  await page.getByRole('button', { name: 'Stream all four at once' }).click();
  const nav = page.getByRole('navigation', { name: 'Conversations' });
  await expect(nav.getByText('Streaming')).not.toHaveCount(0);
  await expect(nav.locator('[data-status="streaming"]')).toHaveCount(4, { timeout: 5_000 });
  await expect(nav.locator('[data-status="done"]')).toHaveCount(4, { timeout: 20_000 });
});

test('is keyboard and screen-reader friendly', async ({ page }) => {
  await expect(liveResponse(page)).toHaveCount(0);
  await page.getByRole('button', { name: /Why do streaming/ }).click();
  await expect(liveResponse(page)).toHaveAttribute('aria-live', 'polite');
  await expect(liveResponse(page)).toHaveAttribute('aria-busy', 'true');

  // Arrow keys move between conversations.
  await conversation(page, /Surviving remounts/).focus();
  await page.keyboard.press('ArrowDown');
  await expect(conversation(page, /Back-pressure/)).toBeFocused();
  await expect(conversation(page, /Back-pressure/)).toHaveAttribute('aria-current', 'page');

  // "/" focuses the composer.
  await page.keyboard.press('/');
  await expect(page.getByLabel('Message', { exact: true })).toBeFocused();

  await page.keyboard.press('ArrowUp');
  await conversation(page, /Surviving remounts/).click();
  await expect(liveResponse(page)).toHaveAttribute('aria-busy', 'false', { timeout: 15_000 });
  await expect(page.getByRole('status').filter({ hasText: 'response complete' })).toHaveCount(1);
});
