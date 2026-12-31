import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

// The build of deploy-gcp.yml: an empty API address means "the address of the site".
// The fallback was a host without DNS, so no public route was ever listed.
it('lists the public routes, asked from the site itself', async () => {
  vi.stubEnv('NEXT_PUBLIC_API_URL', '');
  vi.stubEnv('NEXT_PUBLIC_SITE_URL', undefined);
  const asked: string[] = [];
  vi.stubGlobal('fetch', async (url: string) => {
    asked.push(url);
    return Response.json([{ id: 'r-1', created_at: '2026-12-01T00:00:00+00:00' }]);
  });
  const { default: sitemap } = await import('../../app/sitemap');

  const urls = (await sitemap()).map((entry) => entry.url);

  expect(asked).toEqual(['https://chemins-communs.fr/routes?visibility=public&limit=500']);
  expect(urls).toContain('https://chemins-communs.fr/');
  expect(urls).toContain('https://chemins-communs.fr/routes?id=r-1');
});
