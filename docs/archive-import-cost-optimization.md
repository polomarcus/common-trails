# Archive-import cost optimization (10K-file `.zip` drains)

**Status:** the drain ingests in **one streaming pass** with **adaptive pacing**
(`backend/app/jobs/ingest_pending_archives.py`: `drain_pending_archives`,
`_resolve_pace_mode`, `_next_pace`). Batched writes, parallel parsing and a smaller
job (below) are ideas, not done. The drain is the load-bearing ingest path: any
change wants a reviewed PR and `test_archive_drain_raw_golden.py` +
`test_archive_import_e2e.py` green.

## How the drain paces itself

- Sleep before a member = real ingest time of the previous one ×
  `DRAIN_PACE_RATIO` (1.0 → about half of the time asleep), at most
  `DRAIN_PACE_MAX_SECONDS` (1.0 s). A slow database gets more room by itself.
- `DRAIN_PACE_SECONDS` set (or `--pace`) = a fixed sleep instead; the tests use 0.
- Every query of the drain is cut at `DRAIN_STATEMENT_TIMEOUT_MS` (120 s).

The pause protects the shared **db-f1-micro** from an ingest storm. So the lever is
not "sleep less" (that just moves the storm onto the database) but **make each DB
interaction cheaper and fewer**.

## ⭐ Measured 2026-08-15 — pacing AND per-member work both matter

Two measurements against a local **docker** Postgres:

1. **Tiny synthetic GPX (6 points/file):** 500 members in 1.3 s = **2.5 ms/member**.
   This is a *floor for trivial files* and MASSIVELY under-represents real rides.
2. **Real ride files** (600 from `data/strava-export`, thousands of points each,
   real `.gpx`/`.fit.gz`, 146 MB uncompressed):
   - pure work (`pace=0`): 93.9 s = **156.5 ms/member**
   - adaptive (ratio 1.0): 192.9 s = **321.6 ms/member** (≈ 2× work — the 50 %
     duty design: sleep ≈ the previous member's real work).

On real rides the **per-member WORK (~156 ms of GPX parse + dedup SELECT +
INSERT) dominates**, and the adaptive sleep is about half of the wall-time.
Projected to a 16,000-member archive (**docker**, extrapolated):

| Pacing | ms/member | 16 k archive |
|---|---|---|
| pure work floor (irreducible without cutting work) | 156 | **~42 min** |
| **adaptive, ratio 1.0 (current)** | 322 | **~86 min** |
| 0.25 s fixed | 407 | ~108 min |
| 1.0 s fixed | 1157 | **~5.1 h** |

⚠️ **All on docker — f1-micro is weaker (CPU-bound parsing + slower DB),
so the true prod numbers are larger and UNMEASURED.**

If a real prod drain is too slow, the cheap knob is **lowering `DRAIN_PACE_RATIO`**
(e.g. 0.25 → sleep ≈ 40 ms → 16 k ≈ ~52 min on docker), watched against f1-micro
CPU / conns / `connection reset`.

## Not done, ranked by impact ÷ risk

1. **Bulk the DB writes.** INSERT in batches inside one transaction, committing every N (e.g. 200): fewer round-trips and fsyncs. It only helps the DB slice of the ~156 ms — parsing (CPU) is untouched, so profile parse-vs-DB first. **Effort/risk: high** — `ingest_activity` does per-activity cross-source dedup (±5 min / ±5 % seeded from user history) + promotion; batching must preserve those.
2. **Parallelise parsing.** Parse GPX/FIT/TCX (CPU-bound) with a small worker pool while a single writer serialises the DB batch. **Risk: medium**, only worth it after (1).
3. **Right-size the job.** 8Gi is for streaming a 2GB `.zip` into tmpfs (= RAM); it can only shrink if the archive stops being held there. **Risk: low**, do last.

## Guardrails
- Keep `test_archive_drain_raw_golden.py` (upload → drain → `activities`, dedup, pacing), `test_drain_*.py` and `test_archive_import_e2e.py` green through every step.
- Watch Cloud SQL `connection reset by peer` + the web service's `/healthz` during a real large drain — the whole point is *less* DB stress, so a regression there means the batch sizing is wrong.
- Never let a batch hold the whole archive in RAM: batch by count (e.g. 200), not "all".
