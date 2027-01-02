// @vitest-environment jsdom
/**
 * ContributionDropzone — onboarding-friction guards, driven through the REAL
 * component + I18nProvider (only auth, next/link and the network are faked):
 *
 *  - no preselected "VTT" and no obligation to pick a sport: files that say
 *    theirs go at once, the others ask for it before anything is sent;
 *  - an unzipped export folder, dropped or picked, goes as one archive;
 *  - a too-big archive (> 2 GiB) is refused BEFORE any network call, with a
 *    translated message (not the raw English server text);
 *  - unsupported / extra dropped files are reported, never silently ignored;
 *  - a `beforeunload` guard exists only while an upload is in flight.
 */
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@/lib/auth', () => ({ getToken: () => 'cookie-auth' }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) =>
    React.createElement('a', { href, ...rest }, children),
}));

import ContributionDropzone from '@/components/ContributionDropzone';
import { I18nProvider } from '@/lib/i18n';
import { MAX_ARCHIVE_BYTES } from '@/lib/strava-archive-upload';
import { isArchivePending } from '@/lib/archive-pending';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

/** A file-like object: the dropzone only reads name/size before uploading. */
function fakeFile(name: string, size = 1000): File {
  const f = new File(['<gpx/>'], name);
  Object.defineProperty(f, 'size', { value: size });
  return f;
}

async function drop(target: Element, files: File[]) {
  const ev = new Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(ev, 'dataTransfer', { value: { files, types: ['Files'] } });
  await act(async () => { target.dispatchEvent(ev); });
}

/** Drop a folder: `tree` maps each relative path to its content; null is a file
 *  that opens but cannot be read (still in the cloud). */
async function dropFolder(target: Element, name: string, tree: Record<string, string | null>) {
  const files = Object.entries(tree).map(([path, content]) => ({
    isDirectory: false, name: path.split('/').pop()!, fullPath: `/${name}/${path}`,
    file: (ok: (f: File) => void) => {
      const file = new File([content ?? ''], path.split('/').pop()!);
      if (content === null) file.arrayBuffer = () => Promise.reject(new Error('NotReadableError'));
      ok(file);
    },
  }));
  const batches = [files, []];
  const entry = {
    isDirectory: true, name, fullPath: `/${name}`,
    createReader: () => ({ readEntries: (ok: (e: unknown[]) => void) => ok(batches.shift()!) }),
  };
  const ev = new Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(ev, 'dataTransfer', {
    value: { files: [], items: [{ webkitGetAsEntry: () => entry }], types: ['Files'] },
  });
  await act(async () => { target.dispatchEvent(ev); });
}

const q = (c: HTMLElement, id: string) => c.querySelector(`[data-testid="${id}"]`);

/** A loose GPX whose content is real text (the recap reads its `<type>`). */
function gpxFile(name: string, type: string | null): File {
  const typeXml = type === null ? '' : `<type>${type}</type>`;
  return new File([`<?xml version="1.0"?><gpx><trk><name>x</name>${typeXml}<trkseg/></trk></gpx>`], name);
}

async function click(c: HTMLElement, id: string) {
  await act(async () => { (q(c, id) as HTMLButtonElement).click(); });
}

describe('ContributionDropzone', () => {
  let container: HTMLDivElement;
  let root: Root | null = null;
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    fetchSpy = vi.fn().mockResolvedValue({
      ok: true, status: 200, json: async () => ({ imported: 1, skipped: 0, consent_id: 'c1' }),
    });
    vi.stubGlobal('fetch', fetchSpy);
    container = document.createElement('div');
    document.body.appendChild(container);
    await act(async () => {
      root = createRoot(container);
      root.render(<I18nProvider><ContributionDropzone /></I18nProvider>);
    });
  });
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    container.remove();
    vi.unstubAllGlobals();
  });

  it('no sport is preselected, and none is required to pick files', () => {
    for (const s of ['road', 'gravel', 'mtb', 'offroad', 'running']) {
      expect(q(container, `sport-chip-${s}`)!.getAttribute('aria-pressed')).toBe('false');
    }
    const input = q(container, 'files-input') as HTMLInputElement;
    expect(input.disabled).toBe(false);
    for (const ext of ['.gpx', '.fit', '.tcx']) expect(input.accept).toContain(ext);
  });

  it('FIT files go at once without a sport: they carry their own', async () => {
    await drop(q(container, 'files-block')!, [fakeFile('a.fit'), fakeFile('b.fit.gz')]);
    expect(q(container, 'upload-recap')).toBeNull();
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect((fetchSpy.mock.calls[0][1].body as FormData).has('sport')).toBe(false);
  });

  it('files that all lack a sport ask for it, chips at hand, before sending anything', async () => {
    await drop(q(container, 'files-block')!, [fakeFile('ride.gpx')]);
    expect(q(container, 'upload-recap-text')!.textContent)
      .toBe('1 fichier(s) ne précisent pas leur sport : choisis-le, sinon ils seront ignorés.');
    expect((q(container, 'upload-recap-confirm') as HTMLButtonElement).disabled).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
    await click(container, 'recap-sport-mtb');
    await click(container, 'upload-recap-confirm');
    expect((fetchSpy.mock.calls[0][1].body as FormData).get('sport')).toBe('mtb');
  });

  it('one file without a sport does not block the others', async () => {
    await drop(q(container, 'files-block')!, [fakeFile('ride.gpx'), fakeFile('a.fit')]);
    expect((q(container, 'upload-recap-confirm') as HTMLButtonElement).disabled).toBe(false);
    await click(container, 'upload-recap-confirm');
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect((fetchSpy.mock.calls[0][1].body as FormData).has('sport')).toBe(false);
  });

  /** The server and the storage accept the next archive. */
  const acceptArchive = () => {
    class OkXHR {
      status = 200;
      upload = {};
      onload: null | (() => void) = null;
      onerror: null | (() => void) = null;
      open() {}
      setRequestHeader() {}
      send() { queueMicrotask(() => this.onload?.()); }
    }
    vi.stubGlobal('XMLHttpRequest', OkXHR as unknown as typeof XMLHttpRequest);
    fetchSpy
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({
        archive_id: 'a1', consent_id: 'c1', bucket_key: 'k', upload_url: 'https://gcs/put',
        upload_method: 'PUT', content_type: 'application/zip', max_bytes: 1, storage_backend: 'gcs',
      }) })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ archive_id: 'a1', status: 'uploaded', enqueue: 'ok' }) });
  };

  // ── A folder (an export Safari already unzipped) ─────────────────────────
  it('a dropped export folder is packed and sent as ONE archive', async () => {
    fetchSpy.mockResolvedValue({ ok: false, status: 500, json: async () => ({}) });
    await dropFolder(q(container, 'files-block')!, 'export_1', {
      'activities.csv': 'Filename', 'activities/1.gpx': '<gpx/>', 'activities/2.tcx.gz': 'x', 'media/a.jpg': 'x',
    });
    expect(q(container, 'upload-recap-folder')!.textContent).toContain('3 fichier(s)');
    expect(fetchSpy).not.toHaveBeenCalled();
    await click(container, 'upload-recap-confirm');
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
    const [url, init] = fetchSpy.mock.calls[0];
    expect(String(url)).toContain('/imports/strava-archive/init');
    expect(JSON.parse(String(init.body)).filename).toBe('export_1.zip');
  });

  it('a folder of a few rides is sent file by file, for an immediate answer', async () => {
    await dropFolder(q(container, 'archive-block')!, 'rides', { 'a.fit': 'x', 'b.fit': 'x', 'notes.txt': 'x' });
    expect(q(container, 'upload-recap')).toBeNull();
    expect(fetchSpy.mock.calls.map(([url]) => String(url).split('/imports/')[1])).toEqual(['files', 'files']);
  });

  it('a folder without any trace says so', async () => {
    await dropFolder(q(container, 'files-block')!, 'photos', { 'a.jpg': 'x' });
    expect(q(container, 'hero-upload-error')!.textContent).toContain('photos');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('the final card names the files that could not be read', async () => {
    acceptArchive();
    await dropFolder(q(container, 'files-block')!, 'exp', { 'activities.csv': 'x', '1.gpx': '<gpx/>', '2.gpx': null });
    await click(container, 'upload-recap-confirm');
    await vi.waitFor(() => expect(q(container, 'archive-see-map')).not.toBeNull());
    expect(q(container, 'archive-left-out')!.textContent).toMatch(/1 fichier\(s\) illisible.*exp\/2\.gpx/);
  });

  it('a folder whose rides are all unreadable sends nothing', async () => {
    await dropFolder(q(container, 'files-block')!, 'exp', { 'activities.csv': 'x', '1.gpx': null });
    await click(container, 'upload-recap-confirm');
    await vi.waitFor(() => expect(q(container, 'hero-upload-error')!.textContent).toContain("n'a pas pu être lu"));
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('a .zip inside a folder is sent when it is all there is, and named otherwise', async () => {
    await dropFolder(q(container, 'files-block')!, 'Downloads', { 'export_9.zip': 'x', 'a.jpg': 'x' });
    expect(q(container, 'upload-recap-text')!.textContent).toContain('archive');
    await click(container, 'upload-recap-cancel');
    await dropFolder(q(container, 'files-block')!, 'Downloads', { 'export_9.zip': 'x', 'a.fit': 'x' });
    expect(q(container, 'upload-ignored-files')!.textContent).toContain('export_9.zip');
  });

  it('a batch above the limit goes as one archive, without talking of a folder', async () => {
    const many = Array.from({ length: 151 }, (_, i) => new File(['x'], `${i}.fit`));
    await drop(q(container, 'files-block')!, [...many, new File(['x'], 'activities.csv')]);
    expect(q(container, 'upload-recap-folder')!.textContent).toBe('152 fichier(s) à envoyer, en une seule fois.');
    expect(q(container, 'upload-ignored-files')).toBeNull();
  });

  it('the folder picker takes the same road', async () => {
    const input = q(container, 'folder-input') as HTMLInputElement;
    expect(input.hasAttribute('webkitdirectory')).toBe(true);
    const files = ['activities.csv', 'activities/1.gpx'].map((p) => Object.assign(
      new File(['x'], p.split('/').pop()!), { webkitRelativePath: `export_2/${p}` },
    ));
    Object.defineProperty(input, 'files', { value: files });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(q(container, 'upload-recap-folder')!.textContent).toContain('2 fichier(s)');
  });

  it('after choosing a sport, the drop uploads with THAT sport', async () => {
    await act(async () => { (q(container, 'sport-chip-road') as HTMLButtonElement).click(); });
    expect((q(container, 'files-input') as HTMLInputElement).disabled).toBe(false);
    await drop(q(container, 'files-block')!, [fakeFile('ride.gpx')]);
    // untyped GPX → pre-send recap first, nothing sent yet
    expect(fetchSpy).not.toHaveBeenCalled();
    await click(container, 'upload-recap-confirm');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const body = fetchSpy.mock.calls[0][1].body as FormData;
    expect(body.get('sport')).toBe('road');
  });

  it('reports ignored files (unsupported formats) instead of dropping them silently', async () => {
    await act(async () => { (q(container, 'sport-chip-gravel') as HTMLButtonElement).click(); });
    await drop(q(container, 'files-block')!, [fakeFile('ride.gpx'), fakeFile('notes.txt')]);
    await click(container, 'upload-recap-confirm');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const note = q(container, 'upload-ignored-files')!.textContent!;
    expect(note).toContain('1 fichier');
    expect(note).toContain('notes.txt');
  });

  it('shows the 2 Go archive limit', () => {
    expect(q(container, 'archive-max-size')!.textContent).toContain('2 Go');
  });

  it('refuses a > 2 GiB archive BEFORE any network call, with a translated message', async () => {
    await drop(q(container, 'archive-block')!, [fakeFile('export.zip', MAX_ARCHIVE_BYTES + 1)]);
    expect(fetchSpy).not.toHaveBeenCalled();
    const err = q(container, 'hero-upload-error')!.textContent!;
    expect(err).toContain('2 Go');
    expect(err).not.toMatch(/too large/i);
  });

  it('maps a server failure to a translated message (no raw English)', async () => {
    fetchSpy.mockResolvedValue({ ok: false, status: 500, json: async () => ({ detail: 'init failed boom' }) });
    await drop(q(container, 'archive-block')!, [fakeFile('export.zip', 10_000)]);
    await click(container, 'upload-recap-confirm');
    const err = q(container, 'hero-upload-error')!.textContent!;
    expect(err).not.toContain('boom');
    expect(err).toContain('serveur');
  });

  it('a 202 that refuses the file (too dense to import here) shows the reason, not a silent 0', async () => {
    fetchSpy.mockResolvedValue({
      ok: true, status: 202,
      json: async () => ({ imported: 0, skipped: 0, failed: 1, errors: ['FIT has too many records'], activity_ids: [] }),
    });
    await act(async () => { (q(container, 'sport-chip-road') as HTMLButtonElement).click(); });
    await drop(q(container, 'files-block')!, [fakeFile('long.gpx')]);
    await click(container, 'upload-recap-confirm');
    const err = q(container, 'hero-upload-error')!.textContent!;
    expect(err).toContain('long.gpx');
    expect(err).toContain('FIT has too many records');
  });

  it('an accepted archive stamps the "processing" marker read by /map', async () => {
    localStorage.clear();
    acceptArchive();
    expect(isArchivePending()).toBe(false);
    await drop(q(container, 'archive-block')!, [fakeFile('export.zip', 10_000)]);
    await click(container, 'upload-recap-confirm');
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(q(container, 'archive-see-map')).not.toBeNull();
    expect(isArchivePending()).toBe(true);
  });

  it('an archive init carries a sport ONLY when the user explicitly picked one', async () => {
    fetchSpy.mockResolvedValue({ ok: false, status: 500, json: async () => ({}) });
    // No chip: the old client silently sent sport='mtb' for the whole archive.
    await drop(q(container, 'archive-block')!, [fakeFile('export.zip', 10_000)]);
    await click(container, 'upload-recap-confirm');
    // Explicit chip → sent as the server-side last resort.
    await click(container, 'sport-chip-gravel');
    await drop(q(container, 'archive-block')!, [fakeFile('export.zip', 10_000)]);
    await click(container, 'upload-recap-confirm');
    const inits = fetchSpy.mock.calls.filter(([url]) => String(url).endsWith('/imports/strava-archive/init'));
    expect(inits.length).toBe(2);
    expect(JSON.parse(String(inits[0][1].body))).not.toHaveProperty('sport');
    expect(JSON.parse(String(inits[1][1].body)).sport).toBe('gravel');
  });

  it('warns on beforeunload only while an upload is in flight', async () => {
    const unload = () => {
      const ev = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(ev);
      return ev.defaultPrevented;
    };
    expect(unload()).toBe(false);

    let release: (v: unknown) => void = () => {};
    fetchSpy.mockReturnValue(new Promise((r) => { release = r; }));
    await drop(q(container, 'archive-block')!, [fakeFile('export.zip', 10_000)]);
    await click(container, 'upload-recap-confirm');
    expect(unload()).toBe(true); // init request pending → upload in flight

    await act(async () => {
      release({ ok: false, status: 500, json: async () => ({}) });
    });
    expect(unload()).toBe(false); // listener removed once the upload ended
  });

  // ── Pre-send sport recap ────────────────────────────────────────────────
  it('recaps how many loose files lack a sport, live with the chip, before sending', async () => {
    await click(container, 'sport-chip-road');
    await drop(q(container, 'files-block')!, [
      gpxFile('a.gpx', null), gpxFile('b.gpx', 'cycling'), gpxFile('c.gpx', 'mountain_biking'),
    ]);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(q(container, 'upload-recap-text')!.textContent)
      .toBe('2 fichier(s) ne précisent pas leur sport : ils seront classés Route.');
    // change the chip → the recap follows, and the upload uses the new sport
    await click(container, 'sport-chip-gravel');
    expect(q(container, 'upload-recap-text')!.textContent).toContain('ils seront classés Gravel');
    await click(container, 'upload-recap-confirm');
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect((fetchSpy.mock.calls[0][1].body as FormData).get('sport')).toBe('gravel');
    expect(q(container, 'upload-recap')).toBeNull();
  });

  it('says where to correct a sport picked once for many rides', async () => {
    const check = () => q(container, 'upload-recap-check')?.textContent ?? null;
    // An archive: whatever the pick, a plain "ride" of the CSV or the watch lands on Route.
    await drop(q(container, 'archive-block')!, [fakeFile('export.zip', 10_000)]);
    const archive = 'Une sortie notée juste « vélo » peut finir en Route\u00a0: si c’est du gravel ou du VTT, tu pourras la reclasser sur la carte.';
    expect(check()).toBe(archive);
    await click(container, 'recap-sport-mtb');
    expect(check()).toBe(archive);
    await click(container, 'upload-recap-cancel');
    // Loose files: only when "Route" covers several of them.
    await drop(q(container, 'files-block')!, [gpxFile('a.gpx', null), gpxFile('b.gpx', null)]);
    expect(check()).toBeNull();
    await click(container, 'recap-sport-road');
    expect(check()).toBe('Certaines sont du gravel ou du VTT ? Tu pourras les reclasser sur la carte.');
    await click(container, 'upload-recap-cancel');
    await drop(q(container, 'files-block')!, [gpxFile('a.gpx', null)]);
    expect(check()).toBeNull();
  });

  it('tells the server when one pick covers several files, never for a single file', async () => {
    const sent = (i: number) => (fetchSpy.mock.calls[i][1].body as FormData).get('sport_for_many');
    await click(container, 'sport-chip-road');
    await drop(q(container, 'files-block')!, [fakeFile('a.fit')]);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(sent(0)).toBeNull();
    await drop(q(container, 'files-block')!, [fakeFile('b.fit'), fakeFile('c.fit')]);
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect([sent(1), sent(2)]).toEqual(['true', 'true']);
  });

  it('files that all declare their sport upload at once, without a recap', async () => {
    await click(container, 'sport-chip-road');
    await drop(q(container, 'files-block')!, [gpxFile('a.gpx', 'GravelRide'), fakeFile('b.fit')]);
    expect(q(container, 'upload-recap')).toBeNull();
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('an archive is recapped with the zip wording; cancel sends nothing', async () => {
    await drop(q(container, 'archive-block')!, [fakeFile('export.zip', 10_000)]);
    expect(q(container, 'upload-recap-text')!.textContent)
      .toBe('Les fichiers sans sport de cette archive seront ignorés.');
    await click(container, 'sport-chip-mtb');
    expect(q(container, 'upload-recap-text')!.textContent)
      .toBe('Les fichiers sans sport de cette archive seront classés VTT.');
    // clicking the chosen chip again picks none
    await click(container, 'sport-chip-mtb');
    expect(q(container, 'upload-recap-text')!.textContent).toContain('seront ignorés');
    await click(container, 'upload-recap-cancel');
    expect(q(container, 'upload-recap')).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
