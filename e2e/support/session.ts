/** What most specs need: the addresses, an account, the synthetic rides. */
import path from 'node:path';
import { expect, type Page } from '@playwright/test';

export const API_URL = process.env.API_URL || 'http://localhost:8787';
export const BASE_URL = process.env.BASE_URL || 'http://localhost:3787';

export const gpxFixture = (name: string) => path.resolve(__dirname, '../fixtures/gpx', name);

/** A new account, signed in on this page: the server sets the session cookie itself. */
export async function signIn(page: Page) {
  const uid = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const email = `test_${uid}@example.com`;
  const registered = await page.request.post(`${API_URL}/auth/register`, {
    data: { email, password: 'testpassword123', username: `testuser_${uid}` },
  });
  expect(registered.status()).toBe(201);
  const { access_token: token, user_id: userId } = await registered.json();
  // Once per tab: a page that signs out must stay signed out.
  await page.addInitScript((id) => {
    if (sessionStorage.getItem('e2e_signed_in')) return;
    sessionStorage.setItem('e2e_signed_in', '1');
    localStorage.setItem('user_id', id);
  }, userId);
  return { uid, email, token: token as string, userId: userId as string, auth: { Authorization: `Bearer ${token}` } };
}
