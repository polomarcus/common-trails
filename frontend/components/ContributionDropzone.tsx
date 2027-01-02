'use client';

/**
 * The ONE contribution card — TWO clearly-labeled intent blocks.
 *
 * Paul's UX call (2026-07): "un bloc dépôt archive strava (avec lien pour
 * avoir l'extrait) / et un bloc dépôt manuel de trace GPX, avec un système
 * pour laisser l'utilisateur dire que c'est VTT/Gravel etc".
 *
 * (Rendered files-first: block B comes before block A on the page.)
 *
 *   - **Block A — Strava archive (.zip)**: signed-URL init → PUT straight to
 *     storage → complete (`uploadArchive`), GB-safe, never touches the
 *     ~32–50 MB Cloud Run cap. NO sport question — the archive's
 *     `activities.csv` / each file's own sport is authoritative; a chip the
 *     user EXPLICITLY picked is only a last resort for files with none (no
 *     pick → those are skipped server-side). Carries a link that opens the collapsed "get your archive"
 *     how-to below the dropzone.
 *     An export that is already unzipped (Safari does it by itself) is taken
 *     too, dropped or picked as a FOLDER: packed back into a .zip
 *     (`lib/folder-zip`) and sent the same way.
 *   - **Block B — loose GPX / FIT / TCX**: streamed through `/imports/files`.
 *     The sport is OPTIONAL: most FIT files say it. The chips matter only for
 *     files that don't, and the recap below asks when there are some.
 *
 * Pre-send recap: a whole export, or loose files that don't declare their own
 * sport, wait for a confirmation that states which sport those files will get
 * (« N fichier(s) ne précisent pas leur sport : ils seront classés … »), with
 * the chips at hand.
 *
 * Cross-routing guard: BOTH blocks dispatch through `chooseUploadPath`
 * (pure, unit-tested) — a `.zip` dropped on Block B still takes the archive
 * path (chips ignored), loose GPX dropped on Block A still streams through
 * `/imports/files`. Mis-drops route, they never error.
 *
 * ONE ODbL-consent checkbox (above the blocks) gates BOTH paths. Progress
 * reuses the shared plumbing (`lib/upload-progress`): a live bar for the
 * big-ZIP path (sending X% → finalizing → received ✓) and the simple
 * "Import de N fichier(s)…" line for GPX/FIT — shared area below the blocks.
 */
import { useEffect, useRef, useState, type ChangeEvent, type CSSProperties, type DragEvent } from 'react';
import Link from 'next/link';

import { API_URL } from '@/lib/api-client';
import { getToken } from '@/lib/auth';
import { useI18n } from '@/lib/i18n';
import { buildUploadSummary, failedFileNote, skippedFileNote } from '@/lib/strava-upload-summary';
import { countUndeclaredSport, partitionUpload } from '@/lib/upload-route';
import { fromFileList, isActivityFile, planFolder, readDrop, zipFolder, type Dropped, type FolderPlan } from '@/lib/folder-zip';
import { markArchivePending } from '@/lib/archive-pending';
import { archiveErrorKey, checkArchiveSize, uploadArchive } from '@/lib/strava-archive-upload';
import { buildFilesConsentFields, CONTRIBUTION_CONSENT_VERSION } from '@/lib/strava-archive-consent';
import { describeUpload, phaseForStage, type UploadPhase } from '@/lib/upload-progress';

const SPORTS = [
  { key: 'road', icon: '🚴' },
  { key: 'gravel', icon: '🪨' },
  { key: 'mtb', icon: '⛰️' },
  { key: 'offroad', icon: '🌿' },
  { key: 'running', icon: '🏃' },
] as const;

/** The sport choice: clicking the chosen chip again clears it. */
function SportChips({ sport, onPick, idPrefix }: {
  sport: string | null; onPick: (sport: string | null) => void; idPrefix: string;
}) {
  const { t } = useI18n();
  return (
    <div style={{ display: 'flex', gap: 6, justifyContent: 'center', flexWrap: 'wrap' }}>
      {SPORTS.map((s) => {
        const on = sport === s.key;
        return (
          <button
            key={s.key}
            type="button"
            data-testid={`${idPrefix}-${s.key}`}
            aria-pressed={on}
            onClick={() => onPick(on ? null : s.key)}
            style={{
              padding: '5px 10px', borderRadius: 16, fontSize: 11, cursor: 'pointer',
              background: on ? 'rgba(45,106,79,0.3)' : 'rgba(255,255,255,0.04)',
              color: on ? '#2ecc71' : 'rgba(255,255,255,0.6)',
              border: on ? '1px solid rgba(45,106,79,0.5)' : '1px solid rgba(255,255,255,0.12)',
              fontWeight: on ? 700 : 500,
              transition: 'all 0.15s ease',
            }}
          >
            {s.icon} {t(`sport.${s.key}`)}
          </button>
        );
      })}
    </div>
  );
}

/** A long list of names would push the page away: the first ones, then "…". */
const listNames = (names: string[]): string => names.slice(0, 5).join(', ') + (names.length > 5 ? '…' : '');

/** Turn a FastAPI error body into a human line (string detail, pydantic
 *  validation array, or a bare status) so the user learns WHY an upload failed. */
function describeApiError(detail: unknown, status: number): string {
  if (typeof detail === 'string' && detail.trim()) return detail;
  if (Array.isArray(detail)) {
    const msgs = detail
      .map((d) => (d && typeof d === 'object' && 'msg' in d ? String((d as { msg: unknown }).msg) : String(d)))
      .filter(Boolean);
    if (msgs.length) return msgs.join(', ');
  }
  return `HTTP ${status}`;
}

export default function ContributionDropzone() {
  const { t, locale } = useI18n();
  // NO preselected sport (a silent "VTT" default mislabelled road rides in the
  // common heatmap), and no obligation to pick one: each file's own sport or
  // activities.csv decides. Only files that say nothing need it; without a
  // pick the server skips them and says so.
  const [sport, setSport] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState<'archive' | 'files' | null>(null);

  // Archive (.zip → direct-to-storage) progress phase + byte fraction.
  const [phase, setPhase] = useState<UploadPhase>('idle');
  const [fraction, setFraction] = useState(0);
  // GPX/FIT (/imports/files) status line + in-flight flag.
  const [filesMsg, setFilesMsg] = useState<string | null>(null);
  const [filesBusy, setFilesBusy] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const view = describeUpload(phase, fraction);
  const busy = view.busy || filesBusy;
  const done = phase === 'done';
  // No consent GATE any more (Paul 2026-08-07: "le consentement on l'oublie").
  // Uploading IS the affirmative ODbL act; the consent row is still recorded
  // server-side on every upload (the backend community gate needs it), and a
  // passive ODbL note stays visible — but nothing blocks the picker.
  const canPick = !busy;
  const [ignoredMsg, setIgnoredMsg] = useState<string | null>(null);
  // Why the server skipped some uploaded files (one line per file).
  const [skippedMsg, setSkippedMsg] = useState<string | null>(null);
  // Upload awaiting the pre-send sport recap confirmation.
  const [pending, setPending] = useState<
    | { kind: 'archive'; file: File }
    | { kind: 'files'; files: File[]; undeclared: number }
    | { kind: 'folder'; plan: FolderPlan; name: string; inFolder: boolean }
    | null
  >(null);
  const recapRef = useRef<HTMLDivElement>(null);
  // The recap opens under both blocks: bring it into view, or on a phone
  // nothing seems to happen after picking the files.
  useEffect(() => {
    if (pending) recapRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
  }, [pending]);

  // Leaving the page mid-upload silently kills a multi-GB archive transfer —
  // warn while (and only while) an upload is in flight.
  useEffect(() => {
    if (!busy) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = t('strava.archive.leaveWarning');
      return e.returnValue;
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [busy, t]);

  const runArchiveUpload = async (file: File, token: string) => {
    setFilesMsg(null);
    setErrMsg(null);
    setFraction(0);
    // Refuse a too-big export BEFORE uploading GBs the backend would 413.
    const tooBig = checkArchiveSize(file);
    if (tooBig) {
      setErrMsg(t(archiveErrorKey(tooBig)));
      setPhase('error');
      return;
    }
    setPhase('uploading');
    try {
      await uploadArchive({
        apiUrl: API_URL,
        token,
        blob: file,
        payload: {
          // Sport ONLY if the user explicitly picked a chip — never a default
          // (a silent 'mtb' here used to file runs/hikes under VTT). Server-
          // side it is a last resort: activities.csv and each file's own
          // FIT/GPX sport win; a member nothing classifies is skipped.
          ...(sport !== null ? { sport } : {}),
          consent: true,
          consent_version: CONTRIBUTION_CONSENT_VERSION,
          consent_text: t('strava.archive.consentLabel'),
          locale,
          filename: file.name || 'strava-archive.zip',
        },
        onProgress: (f) => { setPhase('uploading'); setFraction(f); },
        onStage: (s) => setPhase(phaseForStage(s)),
      });
      // /map then shows "processing…" instead of « Importe tes traces »
      // while the background drain runs.
      markArchivePending();
      setPhase('done');
    } catch (err) {
      // Translated message — never the raw English server/XHR text.
      setErrMsg(t(archiveErrorKey(err)));
      setPhase('error');
    }
  };

  const runFilesUpload = async (files: File[], fileSport: string | null) => {
    setErrMsg(null);
    setFilesBusy(true);
    setFilesMsg(t('strava.importingFiles', { count: files.length }));
    let imported = 0, skipped = 0, failed = 0;
    // Collect a human reason per rejected file so the user learns WHY (too
    // large, parse error, …) instead of a bare "N failed" count.
    const failures: string[] = [];
    const skips: string[] = [];
    setSkippedMsg(null);
    // ODbL consent audit trail (gap #7): the first request carries the exact
    // consent wording + version; the backend records ONE contribution_consents
    // row and returns its id, which every subsequent request reuses.
    let consentId: string | null = null;
    for (let i = 0; i < files.length; i++) {
      const formData = new FormData();
      formData.append('file', files[i]);
      if (fileSport !== null) formData.append('sport', fileSport);
      // One pick for several files: the server keeps the rides whose file does
      // not say "road" itself as "to be checked" on the map.
      if (fileSport !== null && files.length > 1) formData.append('sport_for_many', 'true');
      formData.append('contribute_heatmap', 'true');
      // Fire the PMTiles display rebuild ONCE per batch — on the last file only
      // — so a multi-file drop refreshes the community map a single time instead
      // of once per file. The backend triggers the build-pmtiles job on this
      // flag (best-effort). See imports.py::import_files.
      formData.append('rebuild_display', String(i === files.length - 1));
      const consentFields = buildFilesConsentFields(
        t('strava.archive.consentLabel'), locale, consentId,
      );
      for (const [key, value] of Object.entries(consentFields)) formData.append(key, value);
      try {
        const resp = await fetch(`${API_URL}/imports/files`, {
          method: 'POST', credentials: 'include', body: formData,
        });
        let data: {
          imported?: number; skipped?: number; failed?: number; errors?: unknown; reasons?: unknown;
          consent_id?: string; detail?: unknown;
        } | null = null;
        try { data = await resp.json(); } catch { /* error bodies may not be JSON */ }
        if (resp.ok) {
          imported += data?.imported ?? 0; skipped += data?.skipped ?? 0;
          if (data?.consent_id) consentId = data.consent_id;
          // A 202 can still carry a refusal (a file that does not parse, a
          // trace too dense): show it, translated, and count it — the server
          // counts neither `skipped` nor `failed` for a file it could not read.
          const refusal = failedFileNote(files[i].name, data, t, t('strava.archive.failed'));
          if (refusal) {
            failed += Math.max(1, data?.failed ?? 0);
            failures.push(refusal);
          }
          // A skipped file (already imported, out-of-scope sport…) is not an
          // error, but say why.
          const skipNote = skippedFileNote(files[i].name, data, t);
          if (skipNote) skips.push(skipNote);
        } else {
          failed++;
          failures.push(`${files[i].name} — ${describeApiError(data?.detail, resp.status)}`);
        }
      } catch (e) {
        failed++;
        failures.push(`${files[i].name} — ${e instanceof Error ? e.message : t('strava.archive.failed')}`);
      }
      setFilesMsg(t('strava.importProgress', { current: i + 1, total: files.length }));
    }
    setFilesMsg(buildUploadSummary({ imported, skipped, failed }, t));
    // Surface the actual per-file reasons (too large, parse error, …) so a
    // failed upload is never a silent "N failed" with no explanation.
    if (failures.length) setErrMsg(failures.join('\n'));
    if (skips.length) setSkippedMsg(skips.join('\n'));
    setFilesBusy(false);
  };

  const sayUnreadable = (names: string[]) => {
    const line = t('strava.folder.someUnreadable', { count: names.length, names: listNames(names) });
    setIgnoredMsg((before) => (before ? `${before}\n${line}` : line));
  };

  // Pack a folder (or a big batch) into one .zip, then send it as an archive.
  const runFolderUpload = async (plan: FolderPlan, name: string, token: string) => {
    setErrMsg(null);
    setFilesBusy(true);
    try {
      const { file, unreadable } = await zipFolder(plan, name, (done, total) => {
        setFilesMsg(t('strava.folder.packing', { current: done, total }));
      });
      if (plan.members.every((m) => unreadable.includes(m.path) || !isActivityFile(m.path))) {
        setFilesMsg(null);
        setErrMsg(t('strava.folder.unreadable'));
        return;
      }
      if (unreadable.length) sayUnreadable(unreadable);
      await runArchiveUpload(file, token);
    } catch {
      setFilesMsg(null);
      setErrMsg(t('strava.folder.unreadable'));
    } finally {
      setFilesBusy(false);
    }
  };

  // The single entry point BOTH blocks funnel through: dispatch by FILE TYPE
  // (not by which block was used) — the cross-routing guard. A .zip always
  // takes the archive path, loose traces always stream, a whole export folder
  // (or a big batch of traces) is packed into an archive. No consent gate:
  // consent is implicit (recorded server-side on upload).
  const dispatch = async (picked: Dropped | Promise<Dropped>) => {
    setErrMsg(null);
    setIgnoredMsg(null);
    setPending(null);
    let dropped: Dropped;
    if (picked instanceof Promise) {
      // A big folder takes a while to read: say so, and take nothing else meanwhile.
      setFilesBusy(true);
      setFilesMsg(t('strava.folder.reading'));
      try {
        dropped = await picked;
      } catch {
        setErrMsg(t('strava.folder.unreadable'));
        return;
      } finally {
        setFilesBusy(false);
        setFilesMsg(null);
      }
    } else dropped = picked;
    if (!getToken()) { setErrMsg(t('strava.loginToImport')); return; }
    const plan = planFolder(dropped.files);
    const inFolder = dropped.folder !== null;
    // A folder without any ride but with a .zip: that .zip is the export.
    const chosen = !inFolder ? dropped.files : plan.members.length ? plan.traces : plan.otherZips;
    if (inFolder && !chosen.length && !plan.members.length) {
      setErrMsg(dropped.unreadable.length
        ? t('strava.folder.unreadable')
        : t('strava.folder.empty', { name: dropped.folder ?? '' }));
      return;
    }
    const { route, ignored } = partitionUpload(chosen.map((f) => f.file));
    const packed = plan.asArchive && route.kind !== 'archive';
    const left = new Set([...ignored, ...(inFolder && plan.members.length ? plan.otherZips.map((f) => f.file) : [])]);
    if (packed) plan.members.forEach((m) => left.delete(m.file));
    if (left.size) {
      setIgnoredMsg(t('strava.filesIgnored', { count: left.size, names: listNames([...left].map((f) => f.name)) }));
    }
    if (dropped.unreadable.length) sayUnreadable(dropped.unreadable);
    if (packed) {
      setPending({ kind: 'folder', plan, name: dropped.folder ?? 'traces', inFolder });
      return;
    }
    if (route.kind === 'empty') return;
    // Pre-send recap: say which sport the files that don't declare their own
    // will get, with the chips still changeable, BEFORE anything is sent.
    // A zip's content is unknown client-side → always recap it.
    if (route.kind === 'archive') {
      // A too-big export is refused right away — no point confirming it.
      const tooBig = checkArchiveSize(route.file);
      if (tooBig) { setErrMsg(t(archiveErrorKey(tooBig))); setPhase('error'); return; }
      setPending({ kind: 'archive', file: route.file });
      return;
    }
    const undeclared = await countUndeclaredSport(route.files);
    if (undeclared > 0) setPending({ kind: 'files', files: route.files, undeclared });
    else await runFilesUpload(route.files, sport);
  };

  const confirmPending = async () => {
    const p = pending;
    if (!p) return;
    const token = getToken();
    if (!token) { setErrMsg(t('strava.loginToImport')); return; }
    setPending(null);
    if (p.kind === 'archive') await runArchiveUpload(p.file, token);
    else if (p.kind === 'folder') await runFolderUpload(p.plan, p.name, token);
    else await runFilesUpload(p.files, sport);
  };

  // Reveal + scroll to the collapsed "get your Strava archive" how-to that
  // lives further down /strava (same mechanism as the page-subtitle link).
  const openStravaHelp = () => {
    const el = document.getElementById('strava-help') as HTMLDetailsElement | null;
    if (!el) return;
    el.open = true;
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const reset = () => {
    setPhase('idle');
    setFraction(0);
    setFilesMsg(null);
    setErrMsg(null);
    setIgnoredMsg(null);
    setSkippedMsg(null);
  };

  const blockStyle = (kind: 'archive' | 'files'): CSSProperties => ({
    flex: '1 1 230px', minWidth: 0,
    background: dragOver === kind ? 'rgba(46,204,113,0.16)' : 'rgba(255,255,255,0.03)',
    border: `2px dashed ${dragOver === kind ? '#2ecc71' : 'rgba(46,204,113,0.3)'}`,
    borderRadius: 12, padding: '16px 14px', textAlign: 'center',
    transition: 'all 0.2s ease',
    display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10,
  });

  const dropHandlers = (kind: 'archive' | 'files') => ({
    onDragOver: (e: DragEvent<HTMLDivElement>) => { if (canPick) { e.preventDefault(); setDragOver(kind); } },
    onDragLeave: () => setDragOver(null),
    onDrop: async (e: DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      setDragOver(null);
      if (canPick) await dispatch(readDrop(e.dataTransfer));
    },
  });

  const pickHandler = async (e: ChangeEvent<HTMLInputElement>) => {
    // Copied before the reset below empties the live FileList.
    const files = fromFileList(e.target.files);
    e.target.value = '';
    const top = files[0]?.path.split('/') ?? [];
    await dispatch({ files, unreadable: [], folder: top.length > 1 ? top[0] : null });
  };

  const pickButtonStyle: CSSProperties = {
    display: 'inline-flex', alignItems: 'center', gap: 6,
    padding: '10px 18px', borderRadius: 10,
    cursor: canPick ? 'pointer' : 'not-allowed',
    background: 'linear-gradient(135deg, #27ae60, #2d6a4f)',
    color: '#fff', fontWeight: 700, fontSize: 13,
    boxShadow: '0 4px 16px rgba(39,174,96,0.22)',
    opacity: canPick ? 1 : 0.55,
  };

  // Every picked file needs a sport and none is chosen: the server would skip
  // them all.
  const nothingToSend = pending?.kind === 'files' && sport === null
    && pending.undeclared === pending.files.length;

  // ── Archive "received ✓" card (the .zip path finished) ──
  if (done) {
    return (
      <div
        data-testid="strava-gpx-upload"
        style={{
          background: 'rgba(46,204,113,0.1)', border: '1px solid rgba(46,204,113,0.28)',
          borderRadius: 14, padding: '22px 18px', textAlign: 'center',
        }}
      >
        <div style={{
          width: 44, height: 44, borderRadius: '50%',
          background: 'linear-gradient(135deg, #27ae60, #2ecc71)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          margin: '0 auto 10px', boxShadow: '0 6px 20px rgba(39,174,96,0.3)',
        }}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
        </div>
        <p data-testid="strava-gpx-msg" style={{ color: '#2ecc71', fontSize: 14, fontWeight: 700, margin: '0 0 8px' }}>
          {t('strava.archive.acceptedQueued')}
        </p>
        {ignoredMsg && (
          <p role="status" data-testid="archive-left-out" style={{ color: '#fcd34d', fontSize: 12, lineHeight: 1.5, whiteSpace: 'pre-line', margin: '0 0 12px' }}>
            ⚠️ {ignoredMsg}
          </p>
        )}
        <p style={{ margin: '0 0 12px' }}>
          <Link
            href="/map"
            data-testid="archive-see-map"
            style={{ color: '#2ecc71', fontSize: 13, fontWeight: 700, textDecoration: 'underline' }}
          >
            {t('strava.archive.seeMap')}
          </Link>
        </p>
        <button
          data-testid="hero-reset"
          onClick={reset}
          style={{
            background: 'rgba(255,255,255,0.06)', color: 'rgba(255,255,255,0.75)',
            border: '1px solid rgba(255,255,255,0.12)', borderRadius: 8,
            padding: '7px 16px', fontSize: 12, fontWeight: 600, cursor: 'pointer',
          }}
        >
          {t('strava.archive.importAnother')}
        </button>
      </div>
    );
  }

  return (
    <div
      data-testid="strava-gpx-upload"
      style={{
        background: 'rgba(46,204,113,0.05)',
        border: '1px solid rgba(46,204,113,0.22)',
        borderRadius: 14, padding: '18px 16px', textAlign: 'center',
      }}
    >
      <style>{`
        @keyframes ct-hero-indeterminate { 0% { transform: translateX(-120%); } 100% { transform: translateX(320%); } }
      `}</style>

      {/* Logged out: say so BEFORE the visitor picks files, instead of
          refusing them afterwards. The pickers stay live (dispatch re-checks). */}
      {!getToken() && (
        <p data-testid="dropzone-login-note" style={{ color: '#fcd34d', fontSize: 12, fontWeight: 600, lineHeight: 1.5, margin: '0 0 10px' }}>
          {t('strava.loggedOutNote')}
        </p>
      )}

      <div style={{ fontSize: 28, marginBottom: 4 }} aria-hidden="true">📥</div>
      <p style={{ color: '#fff', fontSize: 16, fontWeight: 700, margin: '0 0 2px' }}>
        {t('strava.depositTitle')}
      </p>
      <p style={{ color: 'rgba(255,255,255,0.45)', fontSize: 12, margin: '0 0 8px' }}>
        {t('strava.depositSub')}
      </p>

      {/* ODbL note — passive, no gate (Paul 2026-08-07: "le consentement on
          l'oublie"). Uploading is the affirmative act; consent is recorded
          server-side on every upload. Kept visible for transparency only. */}
      <p
        data-testid="hero-consent-note"
        style={{ color: 'rgba(255,255,255,0.5)', fontSize: 11.5, lineHeight: 1.5, textAlign: 'left', margin: '0 0 12px' }}
      >
        {t('strava.archive.consentLabel')}
      </p>

      {/* ── The two intent blocks — stacked on mobile, side-by-side when it fits ── */}
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'stretch' }}>

        {/* Files first: a few GPX/FIT is the two-minute path; the archive
            (hours to days to obtain) is the second block. */}
        {/* Block B — loose GPX / FIT / TCX, sport optional (chips). */}
        <div data-testid="files-block" {...dropHandlers('files')} style={blockStyle('files')}>
          <div style={{ fontSize: 22, lineHeight: 1 }} aria-hidden="true">🛰️</div>
          <p style={{ color: '#fff', fontSize: 13.5, fontWeight: 700, margin: 0 }}>
            {t('strava.blockFilesTitle')}
          </p>
          <p style={{ color: 'rgba(255,255,255,0.45)', fontSize: 11, lineHeight: 1.45, margin: 0 }}>
            {t('strava.sportConfirmTitle')}
          </p>
          <SportChips sport={sport} onPick={setSport} idPrefix="sport-chip" />
          <label data-testid="files-pick" aria-disabled={!canPick} style={pickButtonStyle}>
            <input
              type="file"
              accept=".gpx,.fit,.tcx,.gz"
              multiple
              data-testid="files-input"
              disabled={!canPick}
              style={{ display: 'none' }}
              onChange={pickHandler}
            />
            {t('strava.chooseFiles')}
          </label>
          <p style={{ color: 'rgba(255,255,255,0.25)', fontSize: 10, margin: 0 }}>
            {t('strava.compatible')}
          </p>
        </div>

        {/* Block A — Strava archive (.zip). No sport question: activities.csv governs. */}
        <div data-testid="archive-block" {...dropHandlers('archive')} style={blockStyle('archive')}>
          <div style={{ fontSize: 22, lineHeight: 1 }} aria-hidden="true">📦</div>
          <p style={{ color: '#fff', fontSize: 13.5, fontWeight: 700, margin: 0 }}>
            {t('strava.blockArchiveTitle')}
          </p>
          <p style={{ color: 'rgba(255,255,255,0.45)', fontSize: 11, lineHeight: 1.45, margin: 0 }}>
            {t('strava.sportFromArchive')}
          </p>
          <label style={pickButtonStyle}>
            <input
              type="file"
              accept=".zip"
              data-testid="archive-input"
              disabled={!canPick}
              style={{ display: 'none' }}
              onChange={pickHandler}
            />
            {t('strava.chooseArchive')}
          </label>
          <label
            data-testid="folder-pick"
            aria-disabled={!canPick}
            style={{
              color: '#2ecc71', textDecoration: 'underline', fontSize: 12, fontWeight: 600,
              cursor: canPick ? 'pointer' : 'not-allowed', opacity: canPick ? 1 : 0.55,
            }}
          >
            <input
              type="file"
              {...{ webkitdirectory: '' }}
              data-testid="folder-input"
              disabled={!canPick}
              style={{ display: 'none' }}
              onChange={pickHandler}
            />
            {t('strava.chooseFolder')}
          </label>
          <p data-testid="archive-max-size" style={{ color: 'rgba(255,255,255,0.4)', fontSize: 10.5, margin: 0 }}>
            {t('strava.archive.maxSize')}
          </p>
          <a
            role="button"
            tabIndex={0}
            data-testid="dropzone-strava-help-link"
            onClick={openStravaHelp}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openStravaHelp(); } }}
            style={{ color: '#fc8c4c', textDecoration: 'underline', cursor: 'pointer', fontSize: 11 }}
          >
            {t('strava.archiveHelpLink')}
          </a>
        </div>
      </div>

      {/* Pre-send sport recap (shared area): nothing is sent until confirmed;
          the chips above stay live, so the line updates as the user changes
          the sport. */}
      {pending && (
        <div
          data-testid="upload-recap"
          ref={recapRef}
          style={{
            margin: '14px 0 0', padding: '10px 12px', borderRadius: 10, textAlign: 'left',
            background: 'rgba(252,211,77,0.08)', border: '1px solid rgba(252,211,77,0.3)',
          }}
        >
          <p data-testid="upload-recap-text" style={{ color: '#fff', fontSize: 12.5, margin: '0 0 4px', fontWeight: 600 }}>
            {pending.kind === 'files'
              ? sport
                ? t('strava.recap.files', { count: pending.undeclared, sport: t(`sport.${sport}`) })
                : t('strava.recap.filesNoSport', { count: pending.undeclared })
              : sport
                ? t('strava.recap.archiveSport', { sport: t(`sport.${sport}`) })
                : t('strava.recap.archiveNoSport')}
          </p>
          {pending.kind === 'folder' && (
            <p data-testid="upload-recap-folder" style={{ color: 'rgba(255,255,255,0.75)', fontSize: 11.5, margin: '0 0 4px' }}>
              {t(pending.inFolder ? 'strava.recap.folder' : 'strava.recap.batch', { count: pending.plan.members.length })}
            </p>
          )}
          {pending.kind !== 'files' && (
            <p style={{ color: 'rgba(255,255,255,0.55)', fontSize: 11, margin: '0 0 4px' }}>
              {t('strava.recap.archiveCsvNote')}
            </p>
          )}
          {/* A pick made once for many rides can be wrong for some: say where
              it is corrected (the /map notice, DefaultSportNotice). */}
          {(pending.kind !== 'files' || (sport === 'road' && pending.files.length > 1)) && (
            <p data-testid="upload-recap-check" style={{ color: 'rgba(255,255,255,0.75)', fontSize: 11.5, margin: '0 0 4px' }}>
              {t(pending.kind === 'files' ? 'strava.recap.filesCheck' : 'strava.recap.archiveCheck')}
            </p>
          )}
          <div style={{ margin: '8px 0 10px' }}>
            <SportChips sport={sport} onPick={setSport} idPrefix="recap-sport" />
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              data-testid="upload-recap-confirm"
              onClick={confirmPending}
              disabled={nothingToSend}
              style={{
                ...pickButtonStyle, padding: '7px 16px', border: 'none',
                ...(nothingToSend ? { cursor: 'not-allowed', opacity: 0.45 } : {}),
              }}
            >
              {t('strava.recap.confirm')}
            </button>
            <button
              type="button"
              data-testid="upload-recap-cancel"
              onClick={() => setPending(null)}
              style={{
                background: 'rgba(255,255,255,0.06)', color: 'rgba(255,255,255,0.75)',
                border: '1px solid rgba(255,255,255,0.12)', borderRadius: 8,
                padding: '7px 16px', fontSize: 12, fontWeight: 600, cursor: 'pointer',
              }}
            >
              {t('strava.recap.cancel')}
            </button>
          </div>
        </div>
      )}

      {/* Live progress bar for the direct-to-storage .zip path (shared area). */}
      {view.showBar && (
        <div data-testid="archive-progress" style={{ margin: '14px 0 0' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 6 }}>
            <span style={{ color: 'rgba(255,255,255,0.7)', fontSize: 12, fontWeight: 600 }}>
              {view.labelKey ? t(view.labelKey, view.labelVars) : ''}
            </span>
            {!view.indeterminate && (
              <span style={{ color: 'rgba(255,255,255,0.5)', fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
                {view.pct}%
              </span>
            )}
          </div>
          <div style={{ background: 'rgba(255,255,255,0.08)', borderRadius: 6, height: 8, overflow: 'hidden', position: 'relative' }}>
            {view.indeterminate ? (
              <div style={{
                position: 'absolute', top: 0, bottom: 0, width: '35%',
                background: 'linear-gradient(90deg, transparent, #2ecc71, transparent)',
                animation: 'ct-hero-indeterminate 1.1s ease-in-out infinite',
              }} />
            ) : (
              <div
                data-testid="archive-progressbar"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={view.pct}
                style={{
                  height: '100%', borderRadius: 6,
                  background: 'linear-gradient(90deg, #27ae60, #2ecc71)',
                  width: `${view.pct}%`, transition: 'width 0.3s ease',
                }}
              />
            )}
          </div>
        </div>
      )}

      {/* Simple status line for the GPX/FIT path. */}
      {filesMsg && (
        <p data-testid="strava-gpx-msg" style={{ color: 'rgba(255,255,255,0.6)', fontSize: 12, margin: '10px 0 0', fontWeight: 500 }}>
          {filesMsg}
        </p>
      )}

      {ignoredMsg && (
        <p data-testid="upload-ignored-files" style={{ color: '#fcd34d', fontSize: 12, margin: '10px 0 0', fontWeight: 500, whiteSpace: 'pre-line' }}>
          ⚠ {ignoredMsg}
        </p>
      )}

      {skippedMsg && (
        <p data-testid="upload-skipped-reasons" style={{ color: '#fcd34d', fontSize: 12, margin: '10px 0 0', fontWeight: 500, whiteSpace: 'pre-line' }}>
          {t('strava.skippedReasons')}{'\n'}{skippedMsg}
        </p>
      )}

      {errMsg && (
        <p data-testid="hero-upload-error" style={{ color: '#ff8a80', fontSize: 12, margin: '10px 0 0', fontWeight: 500, whiteSpace: 'pre-line' }}>
          ✗ {errMsg}
        </p>
      )}
    </div>
  );
}
