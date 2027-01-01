"""Centralized configuration constants."""
import importlib.metadata
import os
import tomllib
from pathlib import Path


def _app_version() -> str:
    """The version release-please writes in pyproject.toml."""
    try:
        return importlib.metadata.version("common-trails-backend")
    except importlib.metadata.PackageNotFoundError:
        pass
    try:
        pyproject = tomllib.loads((Path(__file__).parent.parent / "pyproject.toml").read_text())
        return pyproject["project"]["version"]
    except (OSError, KeyError, ValueError):
        return "dev"


APP_VERSION = _app_version()

TEST_MODE = os.environ.get("TEST_MODE", "false").lower() == "true"
FRONTEND_URL = os.environ.get("FRONTEND_URL", "http://localhost:3787")
VALID_SPORTS = frozenset({"road", "gravel", "mtb", "offroad", "running"})
# Sports a user may pick when CORRECTING an activity's sport after import
# (PATCH /me/activities/...). ``offroad`` is excluded on purpose: it is a
# filter/aggregation alias (see ``expand_sport``) that the import classifier
# never produces — a correction must name a concrete practice.
EDITABLE_SPORTS = frozenset(VALID_SPORTS - {"offroad"})

# ── Transactional email (Resend) + passwordless magic-link login ─────────────
# Resend HTTP API key. Empty/unset means "no email backend" — fine for local
# dev + TEST_MODE (email.send_email() no-ops); in prod it is wired from Secret
# Manager (see scripts/deploy-prod.sh --set-secrets).
RESEND_API_KEY = os.environ.get("RESEND_API_KEY", "")
# Sending identity. Until the chemins-communs.fr domain is DKIM/SPF/DMARC
# verified in Resend, keep the default test sender (onboarding@resend.dev),
# which only delivers to the Resend account owner. Flip to
# "Chemins Communs <bonjour@chemins-communs.fr>" once the domain is verified
# (see docs/email-auth-dns.md).
EMAIL_FROM = os.environ.get("EMAIL_FROM", "Chemins Communs <onboarding@resend.dev>")
# Human support address shown in user-facing failure emails (matches the
# frontend /support page).
SUPPORT_EMAIL = os.environ.get("SUPPORT_EMAIL", "paul@epauler.fr")
# Magic-link token time-to-live (minutes). Short by design — a login link is
# single-use and should not linger valid in an inbox.
MAGIC_LINK_TTL_MIN = int(os.environ.get("MAGIC_LINK_TTL_MIN", "15"))

# ── Start-of-import email (archive drain) ───────────────────────────────────
# When the drain starts processing an archive it emails the owner an ESTIMATED
# duration: members × per-member cost + fixed overhead. Conservative on
# purpose (a local drain of a real ~1500-member Strava export ran at
# ~3.4 members/s; prod is slower: shared CPU, db-f1-micro, adaptive pacing).
ARCHIVE_ESTIMATE_SECONDS_PER_MEMBER = float(
    os.environ.get("ARCHIVE_ESTIMATE_SECONDS_PER_MEMBER", "0.4")
)
ARCHIVE_ESTIMATE_OVERHEAD_SECONDS = float(
    os.environ.get("ARCHIVE_ESTIMATE_OVERHEAD_SECONDS", "60")
)
# Below this estimate no start email is sent: a small archive finishes within
# a couple of minutes and the end email alone is enough (two emails a few
# seconds apart would be noise). 0 → always send.
ARCHIVE_START_EMAIL_MIN_SECONDS = float(
    os.environ.get("ARCHIVE_START_EMAIL_MIN_SECONDS", "180")
)

# Recap email after a loose GPX / FIT drop (``/imports/files``): always sent
# for a rider's first contribution, then only for a batch of at least this many
# imported rides — a rider who drops one ride after each outing gets no email.
FILES_RECAP_MIN_IMPORTED = int(os.environ.get("FILES_RECAP_MIN_IMPORTED", "5"))

def expand_sport(sport: str) -> list[str]:
    """Expand 'offroad' into its component sports for aggregation queries.

    After migration 0035 added a dedicated ``heat_edges_offroad`` partition,
    activities tagged ``sport=offroad`` write to that partition. So an
    aggregation query for ``offroad`` must read mtb + gravel + offroad
    (not just mtb + gravel — that was the pre-0035 mapping). Without
    'offroad' in this list, offroad users contribute heatmap data they
    never see when their own profile queries the heatmap.
    """
    return ["mtb", "offroad", "gravel"] if sport == "offroad" else [sport]
