// Captures the README screenshots and GIF from the running production demo.
//
//   pnpm build && pnpm media
//
// Starts `next start` on a spare port, drives the UI with Playwright, writes
// PNGs to /docs, and converts a recorded video to a GIF with ffmpeg (if found).
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const here = dirname(fileURLToPath(import.meta.url));
const appDir = resolve(here, '..');
const docsDir = resolve(appDir, '../../docs');
const PORT = 3200;
const BASE_URL = `http://localhost:${String(PORT)}`;

mkdirSync(docsDir, { recursive: true });

const server = spawn('pnpm', ['exec', 'next', 'start', '--port', String(PORT)], {
  cwd: appDir,
  stdio: 'ignore',
});

async function waitForServer() {
  for (let i = 0; i < 60; i++) {
    try {
      const response = await fetch(BASE_URL);
      if (response.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('Demo server did not start');
}

const wait = (page, ms) => page.waitForTimeout(ms);
const nav = (page) => page.getByRole('navigation', { name: 'Conversations' });

async function open(browser, options) {
  const context = await browser.newContext({ deviceScaleFactor: 2, ...options });
  const page = await context.newPage();
  await page.goto(BASE_URL);
  await page.waitForLoadState('networkidle');
  return { context, page };
}

async function setDark(page) {
  await page.getByRole('button', { name: 'Switch to dark theme' }).click();
}

async function send(page, prompt) {
  const input = page.getByLabel('Message', { exact: true });
  await input.fill(prompt);
  await input.press('Enter');
}

async function screenshots(browser) {
  // 1. Light: four concurrent streams, viewing one mid-stream.
  {
    const { context, page } = await open(browser, { viewport: { width: 1280, height: 800 } });
    await page.getByRole('button', { name: 'Stream all four at once' }).click();
    await wait(page, 2600);
    await nav(page)
      .getByRole('button', { name: /Back-pressure/ })
      .click();
    await wait(page, 300);
    await page.screenshot({ path: join(docsDir, 'screenshot-concurrent-light.png') });
    await context.close();
  }

  // 2. Dark: a dropped connection being recovered.
  {
    const { context, page } = await open(browser, {
      viewport: { width: 1280, height: 800 },
      colorScheme: 'dark',
    });
    // Hold the resume request briefly so the reconnecting state is on screen
    // long enough to photograph (normally it lasts well under a second).
    await page.route('**/api/stream**', async (route) => {
      if (route.request().headers()['last-event-id']) await wait(page, 4000);
      await route.continue();
    });
    await page.getByRole('switch', { name: 'Simulate network drop' }).click();
    await send(page, 'Write a haiku about reconnecting');
    await page.getByText(/Connection lost\. Reconnecting/).waitFor();
    await page.screenshot({ path: join(docsDir, 'screenshot-reconnect-dark.png') });
    await context.close();
  }

  // 3. Mobile: finished response that survived a drop.
  {
    const { context, page } = await open(browser, {
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });
    await page.getByRole('switch', { name: 'Simulate network drop' }).click();
    await send(page, 'What is Last-Event-ID for?');
    await page.getByTestId('live-response').and(page.locator('[data-status="done"]')).waitFor({
      timeout: 20_000,
    });
    await page.screenshot({ path: join(docsDir, 'screenshot-mobile.png') });
    await context.close();
  }
}

async function recordGif(browser) {
  const videoDir = mkdtempSync(join(tmpdir(), 'rsk-video-'));
  const size = { width: 1280, height: 800 };
  const context = await browser.newContext({
    viewport: size,
    recordVideo: { dir: videoDir, size },
  });
  const page = await context.newPage();
  await page.goto(BASE_URL);
  await page.waitForLoadState('networkidle');
  await wait(page, 600);

  // Start a stream, then hop away mid-response and come back.
  await page.getByRole('button', { name: /Why do streaming UIs break/ }).click();
  await wait(page, 1600);
  await nav(page)
    .getByRole('button', { name: /Back-pressure/ })
    .click();
  await wait(page, 900);
  await page.getByRole('button', { name: /Explain back-pressure/ }).click();
  await wait(page, 1400);
  await nav(page)
    .getByRole('button', { name: /Surviving remounts/ })
    .click();
  await wait(page, 1800);

  // Drop the network on the next request and watch it resume.
  await nav(page)
    .getByRole('button', { name: /Reconnect haiku/ })
    .click();
  await page.getByRole('switch', { name: 'Simulate network drop' }).click();
  await wait(page, 500);
  await send(page, 'Write a haiku about reconnecting');
  await page.getByTestId('live-response').and(page.locator('[data-status="done"]')).waitFor({
    timeout: 20_000,
  });
  await wait(page, 1500);

  await context.close();
  const video = readdirSync(videoDir).find((f) => f.endsWith('.webm'));
  if (!video) throw new Error('No video recorded');

  const ffmpeg = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' });
  if (ffmpeg.status !== 0) {
    console.warn('ffmpeg not found: skipping GIF conversion');
    return;
  }
  const filters = 'fps=12,scale=960:-1:flags=lanczos';
  const palette = join(videoDir, 'palette.png');
  const input = join(videoDir, video);
  spawnSync(
    'ffmpeg',
    ['-y', '-i', input, '-vf', `${filters},palettegen=stats_mode=diff`, palette],
    {
      stdio: 'ignore',
    },
  );
  const result = spawnSync(
    'ffmpeg',
    [
      '-y',
      '-i',
      input,
      '-i',
      palette,
      '-lavfi',
      `${filters} [x]; [x][1:v] paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle`,
      join(docsDir, 'demo.gif'),
    ],
    { stdio: 'ignore' },
  );
  rmSync(videoDir, { recursive: true, force: true });
  if (result.status !== 0) throw new Error('ffmpeg failed to write the GIF');
}

try {
  await waitForServer();
  const browser = await chromium.launch();
  await screenshots(browser);
  await recordGif(browser);
  await browser.close();
  console.log(`Media written to ${docsDir}`);
} finally {
  server.kill();
}
