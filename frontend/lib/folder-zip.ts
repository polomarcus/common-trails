/**
 * An export that is already unzipped, or a big batch of loose traces.
 *
 * Safari unzips a downloaded export by itself: the rider is left with a FOLDER,
 * which the page used to refuse. The folder is read here, sorted, and packed
 * back into one .zip that takes the archive path (`uploadArchive`): one upload
 * that can resume, instead of hundreds of requests against an hourly limit.
 *
 * Only what the importer reads leaves the computer: the traces, the Strava
 * `activities.csv`, the Garmin activity summaries and Garmin's inner zips of
 * activities. Photos, messages, profile… stay in the folder.
 */
import { isTraceName, isZipName } from './upload-route';
import { buildZip, type ZipResult } from './zip-writer';

/** A file and its path from the dropped folder (its name for a loose file). */
export interface PathedFile {
  path: string;
  file: File;
}

/** Above this many loose traces, one archive: the server takes 200 files an hour
 *  one by one. Not lower: only a loose file is refined by the sport the rider
 *  picked ("gravel" on a generic Garmin ride), an archive keeps "road". */
export const MAX_LOOSE_FILES = 150;

const basename = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

/** macOS leftovers next to every real file of a re-zipped folder. */
const isJunk = (path: string): boolean =>
  path.split('/').includes('__MACOSX') || basename(path).startsWith('._');

const isStravaCsv = (path: string): boolean => basename(path).toLowerCase() === 'activities.csv';
const isGarminSummary = (path: string): boolean => /summarizedActivities\.json$/i.test(path);
/** `DI_CONNECT/DI-Connect-Uploaded-Files/UploadedFiles_….zip`, and no other
 *  zip: a dropped Downloads folder may hold anything. */
const isGarminActivityZip = (path: string): boolean => /(^|\/)UploadedFiles_[^/]*\.zip$/i.test(path);

/** A ride, or a zip of rides (as opposed to the lists that describe them). */
export const isActivityFile = (path: string): boolean => isTraceName(path) || isGarminActivityZip(path);

const isWanted = (path: string): boolean => !isJunk(path) && (
  isTraceName(path) || isStravaCsv(path) || isGarminSummary(path) || isZipName(path));

export interface FolderPlan {
  /** What will be sent, in a stable order. */
  members: PathedFile[];
  /** Loose traces among them (Garmin's inner zips not included). */
  traces: PathedFile[];
  /** Other .zip files: not sent with the rest, the rider is told. */
  otherZips: PathedFile[];
  /** A whole export, or too many files: goes as ONE archive. */
  asArchive: boolean;
}

export function planFolder(files: readonly PathedFile[]): FolderPlan {
  const real = files.filter((f) => !isJunk(f.path));
  const traces = real.filter((f) => isTraceName(f.path));
  const extras = real.filter(
    (f) => isStravaCsv(f.path) || isGarminSummary(f.path) || isGarminActivityZip(f.path),
  );
  const hasActivities = traces.length > 0 || extras.some((f) => isGarminActivityZip(f.path));
  const byPath = (a: PathedFile, b: PathedFile) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  return {
    members: hasActivities ? [...traces, ...extras].sort(byPath) : [],
    traces,
    otherZips: real.filter((f) => isZipName(f.path) && !isGarminActivityZip(f.path)),
    asArchive: hasActivities && (extras.length > 0 || traces.length > MAX_LOOSE_FILES),
  };
}

/** Pack a plan into the .zip `File` the archive upload takes. */
export async function zipFolder(
  plan: FolderPlan, name: string, onProgress?: (done: number, total: number) => void,
): Promise<{ file: File; unreadable: ZipResult['unreadable'] }> {
  const { blob, unreadable } = await buildZip(plan.members, onProgress);
  // Stable name + size + date: how an interrupted upload recognises its file.
  const lastModified = plan.members.reduce((max, m) => Math.max(max, m.file.lastModified || 0), 0);
  return {
    file: new File([blob], `${name || 'traces'}.zip`, { type: 'application/zip', lastModified }),
    unreadable,
  };
}

// ── Reading what the user gave ───────────────────────────────────────────────

/** Files of a picker; with `webkitdirectory` they carry their path. */
export function fromFileList(files: ArrayLike<File> | null | undefined): PathedFile[] {
  return Array.from(files ?? []).map((file) => ({
    path: (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name,
    file,
  }));
}

function readDirectory(dir: FileSystemDirectoryEntry): Promise<FileSystemEntry[]> {
  const reader = dir.createReader();
  const all: FileSystemEntry[] = [];
  return new Promise((resolve, reject) => {
    // Chrome hands out 100 entries per call, then an empty list.
    const next = () => reader.readEntries((batch) => {
      if (!batch.length) resolve(all);
      else { all.push(...batch); next(); }
    }, reject);
    next();
  });
}

/** Only the files that may be sent are opened, and one that cannot be read never
 *  hides the others. */
async function walk(entry: FileSystemEntry, out: PathedFile[], unreadable: string[]): Promise<void> {
  const path = entry.fullPath.replace(/^\/+/, '');
  try {
    if (entry.isDirectory) {
      for (const child of await readDirectory(entry as FileSystemDirectoryEntry)) await walk(child, out, unreadable);
    } else if (isWanted(path)) {
      const file = await new Promise<File>((resolve, reject) => {
        (entry as FileSystemFileEntry).file(resolve, reject);
      });
      out.push({ path, file });
    }
  } catch {
    unreadable.push(path);
  }
}

export interface Dropped {
  files: PathedFile[];
  /** Files and sub-folders the browser could not open. */
  unreadable: string[];
  /** Name of the first dropped folder; null when only files were dropped. */
  folder: string | null;
}

/**
 * What a drop holds, folders walked. Call it synchronously from the `drop`
 * handler: the browser empties `dataTransfer` as soon as the handler returns.
 */
export function readDrop(dt: Pick<DataTransfer, 'files' | 'items'>): Dropped | Promise<Dropped> {
  const plain = fromFileList(dt.files);
  const entries = Array.from(dt.items ?? [])
    .map((item) => item.webkitGetAsEntry?.() ?? null)
    .filter((e): e is FileSystemEntry => e !== null);
  const folder = entries.find((e) => e.isDirectory);
  if (!folder) return { files: plain, unreadable: [], folder: null };
  return (async () => {
    const files: PathedFile[] = [];
    const unreadable: string[] = [];
    for (const entry of entries) await walk(entry, files, unreadable);
    return { files, unreadable, folder: folder.name };
  })();
}
