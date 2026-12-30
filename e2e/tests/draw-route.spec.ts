/**
 * Drawing a route on /map in a real browser: the worker that searches the paths,
 * the file it reads, the map gestures, then the real API. What the vitest page test
 * replaces (worker, canvas, server) is what runs here.
 *
 * The network is `e2e/fixtures/trace-network.bin`: invented rides at sea, one road
 * every 2 km (`backend/scripts/make_trace_network_fixture.py` describes it).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test, expect, request, type Page } from '@playwright/test';

const API_URL = process.env.API_URL || 'http://localhost:8787';
const BASE_URL = process.env.BASE_URL || 'http://localhost:3787';
const NETWORK = readFileSync(path.resolve(__dirname, '../fixtures/trace-network.bin'));

/** (column, row) of the invented grid → [lon, lat]. */
const place = (column: number, row: number): [number, number] => [
  3.98 + (column * 2000) / (111_195 * Math.cos((42.94 * Math.PI) / 180)), 42.895 + (row * 2000) / 111_195];

type MapWindow = { __mapInstance?: {
  project: (p: [number, number]) => { x: number; y: number }; getCanvas: () => HTMLCanvasElement; getLayer: (id: string) => unknown } };

/** The outside services: a hill whose top is halfway, and no answer about the ground. */
async function invent(page: Page) {
  const context = page.context();
  await context.route('**/heatmap-display.json*', (route) => route.fulfill({ json: { network_url: '/trace-network.bin' } }));
  await context.route('**/trace-network.bin', (route) => route.fulfill({ body: NETWORK, contentType: 'application/octet-stream' }));
  await context.route('https://tiles.openfreemap.org/**', (route) => route.abort());
  await context.route('https://data.geopf.fr/altimetrie/**', (route) => {
    const count = route.request().postDataJSON().lon.split('|').length;
    return route.fulfill({ json: { elevations: Array.from({ length: count }, (_, i) => 200 - Math.abs(i / count - 0.5) * 200) } });
  });
}

/** A new account, signed in on this page. */
async function signIn(page: Page) {
  const uid = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const registered = await (await request.newContext()).post(`${API_URL}/auth/register`, {
    data: { email: `test_${uid}@example.com`, password: 'testpassword123', username: `testuser_${uid}` },
  });
  expect(registered.status()).toBe(201);
  const { access_token: token, user_id: userId } = await registered.json();
  await page.context().addCookies([{ name: 'auth_token', value: token, url: API_URL }]);
  await page.addInitScript((id) => { localStorage.setItem('user_id', id); }, userId);
  return { uid, token };
}

/** Shown in the panel, or in its header on a phone. */
const distance = (page: Page) => page.locator('[data-testid="planner-distance"]:visible');

async function openTracer(page: Page, routeId = '1') {
  await invent(page);
  await page.goto(`${BASE_URL}/map?tracer=${routeId}&lat=42.94&lon=4.02&zoom=11`);
  await expect(page.getByTestId('planner')).toBeVisible({ timeout: 20_000 });
  // The layers of the drawing are on the map: it now listens to clicks.
  await expect.poll(() => page.evaluate(() => !!(window as unknown as MapWindow).__mapInstance?.getLayer('planner-line')), { timeout: 20_000 }).toBe(true);
}

async function tap(page: Page, column: number, row: number) {
  const at = await page.evaluate((p) => {
    const map = (window as unknown as MapWindow).__mapInstance!;
    const box = map.getCanvas().getBoundingClientRect();
    const { x, y } = map.project(p);
    return { x: box.x + x, y: box.y + y };
  }, place(column, row));
  await page.mouse.click(at.x, at.y);
}

test('drawing a route: proposals on the traces, an edit, the GPX', async ({ page }) => {
  await openTracer(page);
  await page.getByTestId('planner-sport-route').click();
  await tap(page, 0, 0);
  await expect(page.getByTestId('planner-point')).toHaveCount(1);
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
