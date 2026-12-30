/**
 * An export that is already unzipped: which files leave the computer, and the
 * .zip built from them. The archive is read back with JSZip, a reader we did
 * not write.
 */
import JSZip from 'jszip';
import { describe, it, expect } from 'vitest';

import {
  MAX_LOOSE_FILES, fromFileList, planFolder, readDrop, zipFolder, type PathedFile,
} from '@/lib/folder-zip';

const at = (path: string, content = 'x', lastModified = 1000): PathedFile => ({
  path, file: new File([content], path.slice(path.lastIndexOf('/') + 1), { lastModified }),
});
const paths = (files: PathedFile[]) => files.map((f) => f.path);

describe('planFolder', () => {
  it('Strava: traces and activities.csv, and nothing personal', () => {
    const plan = planFolder([
      at('export_1/activities/2.fit.gz'), at('export_1/activities.csv'), at('export_1/activities/1.gpx'),
      at('export_1/activities/3.tcx.gz'), at('export_1/media/photo.jpg'), at('export_1/profile.csv'),
      at('export_1/messages.json'), at('__MACOSX/export_1/activities/._1.gpx'), at('export_1/activities/._1.gpx'),
    ]);
    expect(paths(plan.members)).toEqual([
      'export_1/activities.csv', 'export_1/activities/1.gpx',
      'export_1/activities/2.fit.gz', 'export_1/activities/3.tcx.gz',
    ]);
    expect(plan.asArchive).toBe(true);
  });

  it('Garmin: the summaries and the inner zips of activities, no other zip', () => {
    const plan = planFolder([
      at('g/DI_CONNECT/DI-Connect-Uploaded-Files/UploadedFiles_0-_Part1.zip'),
      at('g/DI_CONNECT/DI-Connect-Fitness/9_0_summarizedActivities.json'),
      at('g/DI_CONNECT/DI-Connect-Wellness/sleep.json'), at('g/impots.zip'),
    ]);
    expect(paths(plan.members)).toEqual([
      'g/DI_CONNECT/DI-Connect-Fitness/9_0_summarizedActivities.json',
      'g/DI_CONNECT/DI-Connect-Uploaded-Files/UploadedFiles_0-_Part1.zip',
    ]);
    expect(plan.asArchive).toBe(true);
  });

  it('a few loose traces stay loose; above the limit they go as one archive', () => {
    const traces = (n: number) => Array.from({ length: n }, (_, i) => at(`d/${i}.gpx`));
    expect(planFolder(traces(MAX_LOOSE_FILES)).asArchive).toBe(false);
    expect(planFolder(traces(MAX_LOOSE_FILES + 1)).asArchive).toBe(true);
  });

  it('nothing to import → nothing to send', () => {
    const plan = planFolder([at('d/activities.csv'), at('d/notes.txt'), at('d/export.zip')]);
    expect(paths(plan.members)).toEqual([]);
    expect(plan.asArchive).toBe(false);
    expect(paths(plan.otherZips)).toEqual(['d/export.zip']);
  });
});

describe('zipFolder', () => {
  const gpx = '<gpx>é</gpx>'.repeat(500);
  const plan = planFolder([
    at('Été 2024/activities.csv', 'Activity ID,Filename\n1,activities/1.gpx\n', 5000),
    at('Été 2024/activities/1.gpx', gpx), at('Été 2024/activities/2.fit.gz', 'déjà compressé'),
  ]);

  it('a standard reader finds every file, whole, under its path', async () => {
    const steps: string[] = [];
    const { file, unreadable } = await zipFolder(plan, 'Été 2024', (d, t) => steps.push(`${d}/${t}`));
    expect(file.name).toBe('Été 2024.zip');
    expect(unreadable).toEqual([]);
    expect(steps).toEqual(['1/3', '2/3', '3/3']);
    const zip = await JSZip.loadAsync(await file.arrayBuffer(), { checkCRC32: true });
    const names = Object.keys(zip.files).filter((n) => !zip.files[n].dir).sort();
    expect(names).toEqual(paths(plan.members));
    expect(await zip.file('Été 2024/activities/1.gpx')!.async('string')).toBe(gpx);
    expect(await zip.file('Été 2024/activities/2.fit.gz')!.async('string')).toBe('déjà compressé');
    expect(file.size).toBeLessThan(gpx.length); // text is compressed
  });

  it('the same folder gives the same file: an interrupted upload can resume', async () => {
    const [a, b] = [await zipFolder(plan, 'x'), await zipFolder(plan, 'x')];
    expect(new Uint8Array(await a.file.arrayBuffer())).toEqual(new Uint8Array(await b.file.arrayBuffer()));
    expect([a.file.lastModified, b.file.lastModified]).toEqual([5000, 5000]);
  });

  it('a file the browser cannot read is left out and named', async () => {
    const cloudOnly = at('d/2.gpx');
    cloudOnly.file.arrayBuffer = () => Promise.reject(new DOMException('gone', 'NotReadableError'));
    const { file, unreadable } = await zipFolder(planFolder([at('d/1.gpx', 'one'), cloudOnly]), 'd');
    expect(unreadable).toEqual(['d/2.gpx']);
    const zip = await JSZip.loadAsync(await file.arrayBuffer(), { checkCRC32: true });
    expect(await zip.file('d/1.gpx')!.async('string')).toBe('one');
    expect(zip.file('d/2.gpx')).toBeNull();
  });
});

describe('readDrop / fromFileList', () => {
  const fileEntry = (path: string) => ({
    isDirectory: false, isFile: true, name: path.split('/').pop(), fullPath: path,
    file: (ok: (f: File) => void) => ok(at(path).file),
  });
  /** A directory that answers in batches, like Chrome (100 at a time). */
  const dirEntry = (path: string, batches: unknown[][]) => ({
    isDirectory: true, isFile: false, name: path.split('/').pop(), fullPath: path,
    createReader: () => {
      const left = [...batches, []];
      return { readEntries: (ok: (e: unknown[]) => void) => ok(left.shift()!) };
    },
  });
  const drop = (entries: unknown[], files: File[] = []) => readDrop({
    files, items: entries.map((e) => ({ webkitGetAsEntry: () => e })),
  } as unknown as DataTransfer);

  it('walks sub-folders and every batch', async () => {
    const dropped = await drop([dirEntry('/exp', [
      [fileEntry('/exp/activities.csv')],
      [dirEntry('/exp/activities', [[fileEntry('/exp/activities/1.gpx')], [fileEntry('/exp/activities/2.gpx')]])],
    ])]);
    expect(dropped.folder).toBe('exp');
    expect(paths(dropped.files)).toEqual(['exp/activities.csv', 'exp/activities/1.gpx', 'exp/activities/2.gpx']);
  });

  it('only opens what may be sent, and one closed file does not hide the others', async () => {
    const closed = (path: string) => ({
      ...fileEntry(path), file: (_ok: unknown, ko: (e: Error) => void) => ko(new Error('NotReadableError')),
    });
    const closedDir = {
      ...dirEntry('/exp/old', []), createReader: () => ({ readEntries: (_ok: unknown, ko: (e: Error) => void) => ko(new Error('gone')) }),
    };
    const dropped = await drop([dirEntry('/exp', [
      [closed('/exp/photo.jpg'), closed('/exp/1.gpx'), closedDir, fileEntry('/exp/2.gpx')],
    ])]);
    expect(paths(dropped.files)).toEqual(['exp/2.gpx']);
    expect(dropped.unreadable).toEqual(['exp/1.gpx', 'exp/old']);
  });

  it('plain files are taken as they are', async () => {
    const ride = at('ride.gpx').file;
    expect(await drop([fileEntry('/ride.gpx')], [ride])).toEqual({ files: [{ path: 'ride.gpx', file: ride }], unreadable: [], folder: null });
  });

  it('a folder picker gives paths', () => {
    const file = Object.assign(at('1.gpx').file, { webkitRelativePath: 'exp/activities/1.gpx' });
    expect(fromFileList([file])).toEqual([{ path: 'exp/activities/1.gpx', file }]);
    expect(fromFileList(null)).toEqual([]);
  });
});
