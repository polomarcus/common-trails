/**
 * The common heatmap, down to the lines on the screen: the file of tiles, read in pieces
 * by the `pmtiles://` protocol, then drawn by a real MapLibre. What each layer must look
 * like is in the vitest suite (community-heatmap-layers.test.ts).
 */
import { test, expect, type Page } from '@playwright/test';

const VIEW = '/map?lat=43.6&lon=3.87&zoom=12';

/* eslint-disable @typescript-eslint/no-explicit-any */
async function openMap(page: Page) {
  await page.addInitScript(() => { localStorage.setItem('cc_beta_dismissed', '1'); localStorage.setItem('cc_beta_footer_dismissed', '1'); });
  await page.goto(VIEW);
  await page.waitForFunction(() => !!(window as any).__mapInstance, undefined, { timeout: 30_000 });
  const built = await page.evaluate(() => !!(window as any).__mapInstance.getSource('community-trails'));
  test.skip(!built && !process.env.CI, 'site built without NEXT_PUBLIC_HEATMAP_URL');
  expect(built, 'the site must be built with NEXT_PUBLIC_HEATMAP_URL').toBe(true);
}

const drawn = (page: Page) => page.evaluate(() =>
  (window as any).__mapInstance.queryRenderedFeatures({ layers: ['community-trails-line'] }).length as number);
const expectDrawn = (page: Page) => expect.poll(() => drawn(page), { message: 'heatmap lines on the screen', timeout: 20_000 }).toBeGreaterThan(0);
const expectHidden = (page: Page) => expect.poll(() => drawn(page), { message: 'heatmap lines on the screen', timeout: 10_000 }).toBe(0);

test('the heatmap is drawn, a path gives its counts, H and the checkbox hide and show it', async ({ page }) => {
  await openMap(page);
  await expectDrawn(page);

  // A path away from the panels, in the middle of the map.
  const path = await page.evaluate(() => {
    const map = (window as any).__mapInstance;
    const box = map.getCanvas().getBoundingClientRect();
    for (const f of map.queryRenderedFeatures({ layers: ['community-trails-hit'] })) {
      const line = f.geometry.type === 'LineString' ? f.geometry.coordinates : f.geometry.coordinates[0];
      const { x, y } = map.project(line[Math.floor(line.length / 2)]);
      if (Math.abs(x - box.width / 2) < box.width / 4 && Math.abs(y - box.height / 2) < box.height / 4) {
        return { x: box.x + x, y: box.y + y, users: f.properties.user_count as number, passes: f.properties.pass_count as number };
      }
    }
    return null;
  });
  expect(path, 'a path in the middle of the map').not.toBeNull();
  await page.mouse.click(path!.x, path!.y);
  // The card, not the tooltip: moving the mouse there already shows the same counts.
  await expect(page.getByText('Chemin emprunté').locator('..')).toContainText(new RegExp(`${path!.users} contributeurs?.*${path!.passes} passages?`));

  await page.keyboard.press('h');
  await expectHidden(page);
  await page.keyboard.press('h');
  await expectDrawn(page);

  // Typed in the search field, it is a letter.
  await page.getByTestId('place-search-input').pressSequentially('h');
  await page.getByTestId('map-layers-btn').click();
  const checkbox = page.getByTestId('toggle-heatmap').getByRole('checkbox');
  await expect(checkbox).toBeChecked();
  await checkbox.uncheck();
  await expectHidden(page);
  await checkbox.check();
  await expectDrawn(page);
});

// MapLibre drops a value it refuses, in silence: read back what it kept.
test('MapLibre accepted the colours, the blur and the floor of the lines', async ({ page }) => {
  await openMap(page);
  const live = await page.evaluate(() => {
    const map = (window as any).__mapInstance;
    if (!map.getLayer('community-trails-line')) return null;
    const style = map.getStyle();
    return {
      color: map.getPaintProperty('community-trails-line', 'line-color'),
      blur: map.getPaintProperty('community-trails-line', 'line-blur'),
      minzoom: style.layers.find((l: { id: string }) => l.id === 'community-trails-line').minzoom,
      sourceMinzoom: style.sources['community-trails'].minzoom,
      types: Object.fromEntries(style.layers.filter((l: { source?: string }) => l.source === 'community-trails').map((l: any) => [l.id, l.type])),
    };
  });
  if (!live) throw new Error('MapLibre refused the line layer');
  expect(live.color).toEqual(['interpolate', ['linear'], ['get', 'heat_score'],
    0.2, '#f5b3cf', 0.4, '#e0619e', 0.6, '#c2185b', 0.75, '#8e0f4a', 0.9, '#5c0a33']);
  expect(live.blur.slice(0, 5)).toEqual(['interpolate', ['linear'], ['zoom'], 13, 0]);
  expect(JSON.stringify(live.blur)).toContain('["get","pass_count"]');
  // A floor above the source's hides lines the tiles already hold.
  expect(live.minzoom).toBe(live.sourceMinzoom);
  // No blurred density layer, no dots: thin lines, their arrows, and what a click hits.
  expect(live.types).toEqual({ 'community-trails-line': 'line', 'community-trails-arrows': 'symbol', 'community-trails-hit': 'line' });
});
