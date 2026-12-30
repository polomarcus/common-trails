// @vitest-environment jsdom
/** "Remind me" about the Strava / Garmin archive, on the import page. */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import ArchiveReminder from '@/components/ArchiveReminder';
import { markArchivePending } from '@/lib/archive-pending';
import { I18nProvider } from '@/lib/i18n';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let dueAt: string | null;
let status: number;
const calls: string[] = [];
const $ = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

async function show() {
  await act(async () => root.render(<I18nProvider><ArchiveReminder /></I18nProvider>));
}

beforeEach(() => {
  dueAt = null;
  status = 200;
  calls.length = 0;
  localStorage.clear();
  globalThis.fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    calls.push(`${method} ${new URL(String(url), 'http://x').pathname}`);
    if (status === 200 && method === 'POST') dueAt = '2027-01-07T08:00:00+01:00';
    if (status === 200 && method === 'DELETE') dueAt = null;
    return new Response(JSON.stringify({ due_at: dueAt }), { status });
  }) as unknown as typeof fetch;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); });

describe('ArchiveReminder', () => {
  it('asks, gives the day of the email, and can be cancelled', async () => {
    await show();
    expect(container.textContent).toContain('dans 3 jours');
    await act(async () => $('archive-reminder-ask')!.click());
    expect(container.textContent).toContain('jeudi 7 janvier');
    await act(async () => $('archive-reminder-cancel')!.click());
    expect($('archive-reminder-ask')).not.toBeNull();
    expect(calls).toEqual(['GET', 'POST', 'DELETE'].map((m) => `${m} /me/archive-reminder`));
  });

  it('still shows it on the next visit', async () => {
    dueAt = '2027-01-07T08:00:00+01:00';
    await show();
    expect(container.textContent).toContain('jeudi 7 janvier');
  });

  it('is gone once the archive was dropped on the same page', async () => {
    dueAt = '2027-01-07T08:00:00+01:00';
    await show();
    dueAt = null; // what the server does when the archive arrives
    await act(async () => markArchivePending());
    expect($('archive-reminder-ask')).not.toBeNull();
    expect(container.textContent).not.toContain('7 janvier');
  });

  it('never says it is set when the server refused', async () => {
    await show();
    status = 409;
    await act(async () => $('archive-reminder-ask')!.click());
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    expect($('archive-reminder-ask')).not.toBeNull();
  });

  it('shows nothing when the server cannot tell', async () => {
    status = 401;
    await show();
    expect($('archive-reminder')).toBeNull();
  });
});
