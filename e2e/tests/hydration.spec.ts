/**
 * The pages are exported signed out. A first render that reads the browser (account,
 * language, saved layers…) differs from that HTML: React #418, and the page is rebuilt
 * from scratch. It hit /map, /strava, / and /stats in turn; jsdom never starts from the
 * exported HTML, so only a browser sees it.
 */
import { test, expect, type Page } from '@playwright/test';
import { signIn } from '../support/session';

/** Page → what it only shows to a signed-in rider, so once React has taken over. */
const PAGES: Record<string, (page: Page, email: string) => Promise<void>> = {
  '/': (page) => expect(page.getByRole('button', { name: 'Log out' })).toBeVisible(),
  '/map': (page, email) => expect(page.getByTestId('map-import-btn')).toContainText(email, { timeout: 20_000 }),
  '/strava': (page) => expect(page.getByTestId('contrib-status')).toBeVisible(),
  '/stats': (page) => expect(page.getByTestId('stats-empty-state')).toBeVisible(),
  '/me/routes': (page) => expect(page.getByTestId('me-routes-empty')).toBeVisible(),
  '/calque': (page) => expect(page.getByRole('link', { name: 'My account' })).toBeVisible(),
};
// Read during the first render too, once: the address, and the width of the screen.
const CASES = [...Object.keys(PAGES).map((path) => ({ path, width: 1280 })),
  { path: '/strava?user_id=someone', width: 1280 }, { path: '/map', width: 375 }];

for (const { path, width } of CASES) {
  test(`${path} at ${width} px opens without a hydration error for a returning rider`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    const { email } = await signIn(page);
    await page.addInitScript(() => {
      localStorage.setItem('ct_locale', 'en');
      localStorage.setItem('cc_basemap', 'satellite');
      localStorage.setItem('cc_waymarked', JSON.stringify({ hiking: true, cycling: false, mtb: true }));
      localStorage.setItem('cc_beta_dismissed', '1');
      localStorage.setItem('cc_beta_footer_dismissed', '1');
    });
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(path);
    await PAGES[path.split('?')[0]](page, email);
    expect(errors).toEqual([]);
  });
}

test('/stats asks a visitor to sign in instead of loading for ever', async ({ page }) => {
  await page.goto('/stats');
  await expect(page.getByText('Connecte-toi pour voir tes stats.')).toBeVisible();
});
