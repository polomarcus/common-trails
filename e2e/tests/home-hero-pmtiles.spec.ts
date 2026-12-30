/**
 * The map of the home page: the same static file as /map, drawn as thin lines, and never
 * tiles computed per visitor. It was once a purple fog (a blurred density layer), once
 * empty (a paint value MapLibre refused, in silence).
 */
import { test, expect } from '@playwright/test';

/* eslint-disable @typescript-eslint/no-explicit-any */
test('the home map draws the common heatmap, and a sport chip keeps only its sport', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => !!(window as any).__heroMapInstance, undefined, { timeout: 30_000 });
  /** The sports drawn, or null while the layer is not there. */
  const sports = () => page.evaluate(() => {
    const map = (window as any).__heroMapInstance;
    if (!map.getLayer('community-trails-line')) return null;
    return [...new Set(map.queryRenderedFeatures({ layers: ['community-trails-line'] }).map((f: any) => f.properties.sport))].sort();
  });
  const drawn = () => expect.poll(sports, { message: 'sports drawn (null: site built without NEXT_PUBLIC_HEATMAP_URL)', timeout: 20_000 });

  await drawn().toContain('mtb');
  const style = await page.evaluate(() => (window as any).__heroMapInstance.getStyle());
  expect(style.sources['community-trails'].url).toMatch(/^pmtiles:\/\//);
  expect(style.layers.filter((l: any) => l.type === 'heatmap')).toEqual([]);

  await page.getByRole('button', { name: 'Route' }).click();
  await drawn().toEqual(['road']);
  await page.getByRole('button', { name: 'Tous' }).click();
  await drawn().toContain('mtb');
});
