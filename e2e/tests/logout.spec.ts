/** Signing out in a browser: the cookie is httpOnly, only the server can take it back. */
import { test, expect } from '@playwright/test';
import { API_URL, signIn } from '../support/session';

test('signing out leaves nothing of the session behind', async ({ page, context }) => {
  const { email, auth } = await signIn(page);
  await page.goto('/map?lat=43.6&lon=3.87&zoom=12');
  const account = page.getByTestId('map-import-btn');
  await expect(account).toContainText(email, { timeout: 20_000 });
  await account.click();
  await page.getByRole('button', { name: 'Se déconnecter' }).click();

  await expect(page.getByText('Tu as bien été déconnecté.')).toBeVisible({ timeout: 15_000 });
  expect(new URL(page.url()).pathname).toBe('/');
  expect((await context.cookies()).map((cookie) => cookie.name)).not.toContain('auth_token');
  // A copy of the session is refused too.
  expect((await context.request.get(`${API_URL}/me/activities`, { headers: auth })).status()).toBe(401);

  await page.goto('/me/routes');
  await expect(page.getByTestId('me-routes-signed-out')).toBeVisible();
});
