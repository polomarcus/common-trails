/**
 * Drawing a route on /map in a real browser: the worker that searches the paths,
 * the file it reads, the map gestures, then the real API. What the vitest page test
 * replaces (worker, canvas, server) is what runs here.
 */
import { readFileSync } from 'node:fs';
import { test, expect, request, type Page } from '@playwright/test';
import { distance, invent, onScreen, openTracer, styled } from '../support/planner';
import { API_URL, BASE_URL, signIn } from '../support/session';

async function tap(page: Page, column: number, row: number) {
  const at = await onScreen(page, column, row);
  // To the nearest pixel: WebKit drops the decimals, up to 56 m when zoomed out, which is another road.
  await page.mouse.click(Math.round(at.x), Math.round(at.y));
}

test('drawing a route: proposals on the traces, an edit, the GPX', async ({ page }) => {
  await openTracer(page);
  await page.getByTestId('planner-sport-route').click();
  await tap(page, 0, 0);
  await expect(page.getByTestId('planner-point')).toHaveCount(1, { timeout: 20_000 }); // the worker reads its file first
  await tap(page, 5, 5);
  await expect(distance(page)).toHaveText(/^(19|20)\.\d km$/, { timeout: 20_000 });
  await expect(page.getByTestId('planner-option-1')).toBeVisible();
  await expect(page.getByTestId('planner-off-trace')).toHaveCount(0);

  await page.getByTestId('planner-undo').click();
  await expect(page.getByTestId('planner-point')).toHaveCount(1);
  await tap(page, 5, 0);
  await expect(distance(page)).toHaveText(/^(9|10)\.\d km$/);
  // A tap on the line adds a point there, and changes nothing else.
  await tap(page, 2.5, 0);
  await expect(page.getByTestId('planner-point')).toHaveCount(3);
  await expect(distance(page)).toHaveText(/^(9|10)\.\d km$/);
  // Dragged with the mouse, a point moves: nothing is added, one "undo" takes it back.
  const before = await distance(page).innerText();
  const box = (await page.locator('.planner-point-middle').boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y - 60, { steps: 8 });
  await page.mouse.up();
  await expect(distance(page)).not.toHaveText(before);
  await expect(page.getByTestId('planner-point')).toHaveCount(3);
  await page.getByTestId('planner-undo').click();
  await expect(distance(page)).toHaveText(before);
  await expect(page.getByTestId('planner-point')).toHaveCount(3);

  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('planner-gpx').click()]);
  expect(download.suggestedFilename()).toMatch(/^Itineraire-de-10-km\.gpx$/);
  const gpx = readFileSync(await download.path(), 'utf8');
  const positions = gpx.match(/<trkpt /g)!.length;
  expect(positions).toBeGreaterThan(300);
  await expect(page.locator('[data-testid="planner-climb"]:visible')).toContainText(/\d+ m/);
  expect(gpx.match(/<ele>/g)).toHaveLength(positions);
});

test('a drawn route is saved, changed and opened again', async ({ page }) => {
  const { uid, token } = await signIn(page);
  await openTracer(page);
  await page.getByTestId('planner-sport-route').click();
  await tap(page, 2, 0);
  await tap(page, 5, 0);
  await expect(distance(page)).toHaveText(/^[56]\.\d km$/, { timeout: 20_000 });
  await page.getByTestId('planner-save').click();
  await page.getByTestId('planner-name').fill(`Sortie ${uid}`);
  await page.getByTestId('planner-save-confirm').click();
  await expect(page.getByTestId('planner-saved')).toBeVisible({ timeout: 20_000 });
  const id = new URL(page.url()).searchParams.get('tracer')!;
  // A connection of its own for each reading: the server closes the idle ones.
  const read = async (headers: Record<string, string>) => (await request.newContext()).get(`${API_URL}/routes/${id}`, { headers });
  const saved = await (await read({ Authorization: `Bearer ${token}` })).json();
  expect(saved).toMatchObject({ name: `Sortie ${uid}`, visibility: 'private', sport: 'road' });
  // Private: nobody else can read it.
  expect((await read({})).status()).toBe(404);

  await tap(page, 5, 2);
  await expect(distance(page)).toHaveText(/^(9\.\d|10\.\d) km$/);
  await page.getByTestId('planner-save').click();
  await page.getByTestId('planner-save-confirm').click();
  await expect(page.getByTestId('planner-saved')).toBeVisible({ timeout: 20_000 });

  await page.reload();
  await styled(page);
  await expect(distance(page)).toHaveText(/^(9\.\d|10\.\d) km$/, { timeout: 20_000 });
  await expect(page.getByTestId('planner')).toContainText(`Sortie ${uid}`);
  await expect(page.getByTestId('planner-point')).toHaveCount(3, { timeout: 20_000 });
});

test('a route open on two devices: the later save replaces nothing', async ({ page, browser }) => {
  const { token } = await signIn(page);
  await openTracer(page);
  await page.getByTestId('planner-sport-route').click();
  await tap(page, 2, 0);
  await tap(page, 5, 0);
  await expect(distance(page)).toHaveText(/^[56]\.\d km$/, { timeout: 20_000 });
  const save = async (on: Page) => {
    await on.getByTestId('planner-save').click();
    await on.getByTestId('planner-save-confirm').click();
  };
  await save(page);
  await expect(page.getByTestId('planner-saved')).toBeVisible({ timeout: 20_000 });
  const id = new URL(page.url()).searchParams.get('tracer')!;
  const phone = await (await browser.newContext({ storageState: await page.context().storageState() })).newPage();
  await openTracer(phone, id);

  await page.getByTestId('planner-reverse').click();
  await save(page);
  await expect(page.getByTestId('planner-saved')).toBeVisible({ timeout: 20_000 });
  await phone.getByTestId('planner-back').click();
  await save(phone);
  await expect(phone.getByTestId('planner-save-error')).toBeVisible({ timeout: 20_000 });
  await save(phone);
  await expect(phone.getByTestId('planner-saved')).toBeVisible({ timeout: 20_000 });
  const mine = await (await request.newContext()).get(`${API_URL}/me/routes`, { headers: { Authorization: `Bearer ${token}` } });
  expect(await mine.json()).toHaveLength(2);
  await phone.context().close();
});

test('a route is shared by its link, adapted by a friend, then private again', async ({ page, browser }) => {
  await signIn(page);
  await openTracer(page);
  await page.getByTestId('planner-sport-route').click();
  await tap(page, 0, 0);
  await tap(page, 5, 0);
  await expect(distance(page)).toHaveText(/^(9|10)\.\d km$/, { timeout: 20_000 });
  await page.getByTestId('planner-save').click();
  await page.getByTestId('planner-save-confirm').click();
  await page.getByTestId('planner-share').click({ timeout: 20_000 });
  await page.getByTestId('route-share-start').click();
  const link = await page.getByTestId('route-share-url').inputValue();
  expect(link).toContain(new URL(page.url()).searchParams.get('tracer')!);

  const friend = await (await browser.newContext()).newPage();
  await invent(friend);
  await friend.goto(link);
  await expect(friend.getByTestId('shared-route-card')).toContainText('10', { timeout: 20_000 });
  await friend.getByTestId('shared-route-edit').click();
  await expect(distance(friend)).toHaveText(/^(9|10)\.\d km$/, { timeout: 20_000 });
  // No account needed to change it. To save it, one is: the copy waits, then lands there.
  await friend.getByTestId('planner-reverse').click();
  await friend.getByTestId('planner-save').click();
  await friend.getByTestId('planner-save-confirm').click();
  await expect(friend.getByTestId('planner-login')).toBeVisible();
  const { token } = await signIn(friend);
  await friend.reload();
  await styled(friend);
  await expect(distance(friend)).toHaveText(/^(9|10)\.\d km$/, { timeout: 20_000 });
  await friend.getByTestId('planner-save').click();
  await friend.getByTestId('planner-save-confirm').click();
  await expect(friend.getByTestId('planner-saved')).toBeVisible({ timeout: 20_000 });
  const theirs = await (await request.newContext()).get(`${API_URL}/me/routes`, { headers: { Authorization: `Bearer ${token}` } });
  expect((await theirs.json()).map((route: { visibility: string }) => route.visibility)).toEqual(['private']);

  await page.goto(`${BASE_URL}/me/routes`);
  await page.getByTestId('route-card-share').click({ timeout: 20_000 });
  await page.getByTestId('route-share-stop').click();
  await expect(page.getByTestId('route-share-start')).toBeVisible();
  const gone = await friend.goto(link);
  expect(gone!.status()).toBe(404);
});

/** Whole on screen, with nothing over it, and nobody had to scroll. */
async function atHand(page: Page, ...ids: string[]) {
  for (const id of ids) {
    const button = page.getByTestId(id);
    await expect(button, id).toBeInViewport({ ratio: 0.99 });
    expect(await button.evaluate((el) => {
      const { left, top, width, height } = el.getBoundingClientRect();
      const floor = window.visualViewport!.offsetTop + window.visualViewport!.height; // the top of the keyboard
      return top + height <= floor + 1
        && [top + 3, top + height - 3].every((y) => el.contains(document.elementFromPoint(left + width / 2, y)));
    }), `${id} is under something`).toBe(true);
  }
}

/** How many pixels of the panel one has to scroll for. */
const outOfSight = (page: Page) => page.getByTestId('planner').evaluate((panel) => [panel, ...panel.querySelectorAll('*')]
  .filter((el) => el.clientHeight && /auto|scroll/.test(getComputedStyle(el).overflowY))
  .reduce((px, el) => px + Math.max(0, el.scrollHeight - el.clientHeight - 1), 0));

/** A phone draws its keyboard over the page, and only says so. */
const keyboard = (page: Page, px: number) => page.evaluate((covered) => {
  const seen = window.visualViewport!;
  Object.defineProperty(seen, 'height', { configurable: true, value: window.innerHeight - covered });
  seen.dispatchEvent(new Event('resize'));
}, px);

const LAPTOP_VIEW = 'lat=42.94&lon=4.02&zoom=11';
const PHONE_VIEW = 'lat=42.82&lon=4.04&zoom=10';
const SIDE_VIEW = 'lat=42.9&lon=3.93&zoom=10';

async function drawTenKm(page: Page, view: string) {
  await openTracer(page, '1', view);
  await page.getByTestId('planner-sport-route').click();
  await tap(page, 0, 0);
  await expect(page.getByTestId('planner-point')).toHaveCount(1, { timeout: 20_000 });
  await tap(page, 5, 0);
  await expect(distance(page)).toHaveText(/^(9|10)\.\d km$/, { timeout: 20_000 });
  await expect(page.getByTestId('beta-banner')).toBeVisible();
}

for (const [screen, size, view] of [
  ['a laptop', { width: 1280, height: 720 }, LAPTOP_VIEW],
  ['a low laptop', { width: 1366, height: 620 }, LAPTOP_VIEW],
  ['a small phone', { width: 375, height: 667 }, PHONE_VIEW],
  ['the same on its side', { width: 667, height: 375 }, SIDE_VIEW],
  ['a small window', { width: 660, height: 500 }, SIDE_VIEW],
] as const) {
  test(`closing, saving and sharing are at hand without scrolling: ${screen}`, async ({ page }) => {
    await page.setViewportSize(size);
    await signIn(page);
    await drawTenKm(page, view);
    await expect(page.locator('[data-testid="planner-climb"]:visible')).toBeVisible(); // the last thing to come in the panel
    await atHand(page, 'planner-close', 'planner-undo', 'planner-save', 'planner-gpx');
    if (size.height > 400) expect(await outOfSight(page)).toBe(0);

    await page.getByTestId('planner-save').click();
    await atHand(page, 'planner-close', 'planner-name', 'planner-save-confirm');
    await page.getByTestId('planner-save-confirm').click();
    await expect(page.getByTestId('planner-saved')).toBeVisible({ timeout: 20_000 });
    await atHand(page, 'planner-close', 'planner-share', 'planner-gpx');
    await page.getByTestId('planner-share').click();
    await atHand(page, 'planner-close', 'route-share-start');
    await page.getByTestId('route-share-start').click();
    await atHand(page, 'planner-close', 'route-share-url', 'route-share-copy');

    // Changed again: saving comes back, as near as the first time.
    await page.getByTestId('planner-share').click();
    await page.getByTestId('planner-reverse').click();
    await atHand(page, 'planner-close', 'planner-save', 'planner-gpx');
  });
}

for (const [held, size, keys] of [
  ['upright', { width: 375, height: 553 }, 260], // what Safari leaves of a 667 px screen, with its own bars
  ['on its side', { width: 667, height: 375 }, 200],
  ['a smaller one on its side', { width: 640, height: 360 }, 200],
] as const) {
  test(`on a phone, the keyboard never hides the button it is for: ${held}`, async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await drawTenKm(page, PHONE_VIEW);
    await page.setViewportSize(size);

    await page.getByTestId('planner-save').click();
    await expect(page.getByTestId('planner-name')).toBeFocused();
    await keyboard(page, keys);
    await atHand(page, 'planner-close', 'planner-name', 'planner-save-confirm');
    await keyboard(page, 0);
    await page.getByTestId('planner-save-confirm').click();
    await atHand(page, 'planner-close', 'email-login-input', 'email-login-submit');
    await page.getByTestId('email-login-input').focus();
    await keyboard(page, keys);
    await atHand(page, 'planner-close', 'email-login-input', 'email-login-submit');
  });
}

test('on a phone, a question gives way to the drawing as soon as it goes on', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 667 });
  await drawTenKm(page, PHONE_VIEW);
  await page.getByTestId('planner-save').click();
  await page.getByTestId('planner-save-confirm').click();
  await expect(page.getByTestId('planner-login')).toBeVisible();
  await expect(page.getByTestId('planner-undo')).toBeHidden();
  await tap(page, 5, 2);
  await expect(distance(page)).toHaveText(/^1[34]\.\d km$/);
  await page.getByTestId('planner-undo').click();
  await expect(distance(page)).toHaveText(/^(9|10)\.\d km$/);
  await page.getByTestId('planner-redo').click(); // still there
  await expect(distance(page)).toHaveText(/^1[34]\.\d km$/);
  await expect(page.getByTestId('planner-login')).toBeVisible();
});
