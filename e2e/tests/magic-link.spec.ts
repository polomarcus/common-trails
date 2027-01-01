/**
 * Signing in as people do: the address typed on the home page, the link received, the
 * session. vitest answers in place of the server, pytest has no browser to accept the
 * cookie: only here do both halves meet.
 *
 * In TEST_MODE the server prints the link instead of sending it. `E2E_BACKEND_LOGS_CMD`
 * prints the server's log.
 */
import { execSync } from 'node:child_process';
import { test, expect } from '@playwright/test';

const LOGS_CMD = process.env.E2E_BACKEND_LOGS_CMD || '';

test('the emailed link signs in, leads back to the page left, and works once', async ({ page, browser }) => {
  test.skip(!LOGS_CMD && !process.env.CI, 'E2E_BACKEND_LOGS_CMD unset: the link is only in the server log');
  const uid = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const email = `test_${uid}@example.com`;
  const left = `/map?lat=43.6&lon=3.87&zoom=12&from=${uid}`;

  await page.goto(`/?redirect=${encodeURIComponent(left)}`);
  await page.getByTestId('email-login-input').fill(email);
  await page.getByTestId('email-login-submit').click();
  await expect(page.getByTestId('email-login-sent')).toContainText(email);

  let link = '';
  await expect.poll(() => {
    const log = execSync(`${LOGS_CMD} 2>&1`, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    link = log.match(new RegExp(`http\\S+/auth/verify\\?token=\\S+${uid}`))?.[0] ?? '';
    return link;
  }, { message: 'the link of this address in the server log', timeout: 15_000 }).not.toBe('');

  await page.goto(link);
  await expect(page).toHaveURL(left, { timeout: 20_000 });
  // The account button shows the address the server answers for this cookie.
  await expect(page.getByTestId('map-import-btn')).toContainText(email, { timeout: 20_000 });
  const session = (await page.context().cookies()).find((cookie) => cookie.name === 'auth_token');
  expect(session).toMatchObject({ httpOnly: true, sameSite: 'Lax' });

  const someoneElse = await (await browser.newContext()).newPage();
  await someoneElse.goto(link);
  await expect(someoneElse.getByTestId('verify-back-home')).toBeVisible();
  expect(await someoneElse.context().cookies()).toEqual([]);
  await someoneElse.context().close();
});
