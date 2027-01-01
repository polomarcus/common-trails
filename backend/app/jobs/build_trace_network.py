"""Second half of the trace-network build, called by ``build_pmtiles``.

The export child wrote the masked runs to a temporary file
(``trace_network.NetworkRunWriter``); this melts them into the graph and writes
the published file (``trace_network_file``).

It has its own process: the export's lattice already fills most of the job's 8 GB,
and its memory only goes back to the system when that process ends. And it never
raises: the heatmap publishes with or without a network.
"""
from __future__ import annotations

import contextlib
import logging
import multiprocessing
import os
import time

from app.sentry_scrub import child_process_errors
from app.services.raw_trace_display import min_users, passes_per_user_cap
from app.services.trace_network import TraceNetwork, read_runs
from app.services.trace_network_file import NetworkFileStats, write_network

log = logging.getLogger(__name__)

# Name in ``--output-dir``, and on the local site (``make pmtiles``).
NETWORK_FILE_NAME = "trace-network.bin"

# Ceilings far above need: 159 000 km of synthetic rides (3.3 M nodes) took 1.5 GB and
# 84 s with the job's 8 GB and 2 CPUs. Past them the child fails alone, not the whole job with it; the
# map waits for it, hence not longer.
MAX_MEMORY_BYTES = 4 * 1024**3
MAX_SECONDS = 8 * 60


def network_enabled() -> bool:
    """``HEATMAP_TRACE_NETWORK``: on unless explicitly ``false``."""
    return os.environ.get("HEATMAP_TRACE_NETWORK", "").strip().lower() not in ("false", "0", "off", "no")


def build_network_file(runs_path: str, output_path: str) -> NetworkFileStats:
    """Runs file → published file. The output appears complete or not at all."""
    started = time.monotonic()
    log.info("trace network: runs file of %.1f MB", os.path.getsize(runs_path) / 1e6)
    network = TraceNetwork()
    for run in read_runs(runs_path):
        network.add_run(run)
    melted = time.monotonic()
    partial = output_path + ".partial"
    stats = write_network(network, partial, passes_per_contributor=passes_per_user_cap(),
                          min_contributors=min_users())
    os.replace(partial, output_path)
    log.info("trace network: %d nodes, %d links, %d tiles, %.1f MB (largest tile %d KB), melted in %.0fs, "
             "written in %.0fs", stats.nodes, stats.links, stats.tiles, stats.size_bytes / 1e6,
             stats.largest_tile_bytes // 1000, melted - started, time.monotonic() - melted)
    return stats


def try_build_network_file(runs_path: str, output_path: str, *, isolated: bool) -> str | None:
    """``output_path`` once written, or None (nothing to publish; the reason is
    logged as an error). Always deletes the runs file."""
    try:
        if not os.path.exists(runs_path):
            raise RuntimeError("the export wrote no runs file (see its own error above)")
        if isolated:
            _build_in_child(runs_path, output_path)
        else:
            build_network_file(runs_path, output_path)
        return output_path
    except Exception:  # noqa: BLE001 — never block the heatmap
        log.error("trace network: build FAILED, the heatmap is published without it", exc_info=True)
        return None
    finally:
        for leftover in (runs_path, output_path + ".partial"):
            with contextlib.suppress(OSError):
                os.unlink(leftover)


def _build_in_child(runs_path: str, output_path: str) -> None:
    child = multiprocessing.get_context("spawn").Process(target=_child, args=(runs_path, output_path))
    child.start()
    child.join(MAX_SECONDS)
    if child.is_alive():
        child.kill()
        child.join()
        raise RuntimeError(f"killed after {MAX_SECONDS} s")
    if child.exitcode != 0:
        raise RuntimeError(f"child process exited {child.exitcode} (-9 usually means out of memory)")


def _child(runs_path: str, output_path: str) -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    _limit_memory()
    with child_process_errors():
        build_network_file(runs_path, output_path)


def _limit_memory() -> None:
    """A MemoryError here, rather than the kernel choosing a victim in the job."""
    import resource

    with contextlib.suppress(OSError, ValueError):  # not supported on macOS
        resource.setrlimit(resource.RLIMIT_AS, (MAX_MEMORY_BYTES, MAX_MEMORY_BYTES))
