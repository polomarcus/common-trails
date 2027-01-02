"""Transactional email via the Resend HTTP API.

One public function, :func:`send_email`. Callers never talk to Resend
directly — they hand over ``to`` / ``subject`` / ``html`` and this module
decides whether to actually send.

Behaviour matrix:

* ``TEST_MODE=true``          → NO network call. Logs + returns True so the
  test suite and local dev never send a real email (and never need a key).
* ``RESEND_API_KEY`` unset    → NO network call. Logs a warning + returns
  False (misconfiguration in a non-test env — surface it, don't crash).
* otherwise                   → POST https://api.resend.com/emails.

Resend errors NEVER crash the caller: any exception / non-2xx is logged
and turned into a ``False`` return. The magic-link request endpoint relies
on this — it must always return its generic 200 regardless of the email
backend's health (no account enumeration, no 500 on a transient SMTP hiccup).
"""
from __future__ import annotations

import html as html_lib
import logging
import math
import os
import re
from dataclasses import dataclass

import httpx

from app.config import EMAIL_FROM, RESEND_API_KEY, SUPPORT_EMAIL, TEST_MODE

# Where "a new rider confirmed their account" notifications go. Unset → none.
ADMIN_NOTIFY_EMAIL = os.environ.get("ADMIN_NOTIFY_EMAIL", "").strip()

logger = logging.getLogger(__name__)

_RESEND_ENDPOINT = "https://api.resend.com/emails"
_TIMEOUT_S = 10.0


def _heatmap_public_base_url() -> str:
    """Public base URL under which the community heatmap is served.

    SSOT for the "calque" (gpx.studio / VisuGPX overlay) tile URL promoted in
    transactional email. Mirrors ``build_pmtiles._public_base_url`` but the
    email service has no bucket_name in scope, so it defaults to the live prod
    bucket object URL. In prod ``HEATMAP_PUBLIC_BASE_URL`` is the first-party
    path relayed by the web service (``https://chemins-communs.fr/tiles``). No
    trailing slash — callers append ``/<path>``.
    """
    return os.environ.get(
        "HEATMAP_PUBLIC_BASE_URL",
        "https://storage.googleapis.com/common-trails-heatmap-prod",
    ).rstrip("/")


def mask_email(address: str | None) -> str:
    """``jean.dupont@example.org`` → ``j***@example.org`` for log lines: enough
    to tell recipients apart while debugging, without the full address."""
    local, sep, domain = (address or "").strip().partition("@")
    if not sep:
        return "***"
    return f"{local[:1]}***@{domain}"


@dataclass(frozen=True)
class MapView:
    """Where a "see the map" link opens: the area the rider just imported."""

    lat: float
    lon: float
    zoom: float


_MAP_URL = "https://chemins-communs.fr/map"


def map_url(view: MapView | None = None) -> str:
    """``/map`` link, framed on ``view`` when there is one (the page reads
    ``?lat=&lon=&zoom=``); the bare map otherwise."""
    if view is None:
        return _MAP_URL
    return f"{_MAP_URL}?lat={view.lat:.3f}&lon={view.lon:.3f}&zoom={view.zoom:.1f}"


_LINK_RE = re.compile(r'<a\b[^>]*?href="([^"]*)"[^>]*>(.*?)</a>', re.IGNORECASE | re.DOTALL)
_BLOCK_END_RE = re.compile(r"</(?:p|div|h[1-6]|ul|ol|li)>|<br\s*/?>", re.IGNORECASE)
_TAG_RE = re.compile(r"<[^>]+>")


def html_to_text(html: str) -> str:
    """Plain-text alternative of one of OUR emails (simple, known markup).

    A message with only an HTML part scores worse with spam filters and is
    unreadable in a text-only client. Links keep their address
    (``label (url)``), list items become ``- `` lines, blocks become
    paragraphs. Not a general HTML converter.
    """

    # Link addresses are set aside while the text is unescaped: some templates
    # insert a raw URL, and ``html.unescape`` would rewrite a parameter that
    # merely looks like an entity (``&region=`` → ``®ion=``).
    urls: list[str] = []

    def _keep(url: str) -> str:
        urls.append(url.replace("&amp;", "&"))
        return f"\x00{len(urls) - 1}\x00"

    def _link(match: re.Match[str]) -> str:
        url = match.group(1).strip()
        label = " ".join(_TAG_RE.sub("", match.group(2)).split())
        bare = url.removeprefix("mailto:")
        if not label or label in (url, bare):
            return _keep(bare)
        return f"{label} ({_keep(url)})"

    text = _LINK_RE.sub(_link, html)
    text = re.sub(r"<li\b[^>]*>", "- ", text, flags=re.IGNORECASE)
    text = _BLOCK_END_RE.sub("\n", text)
    text = html_lib.unescape(_TAG_RE.sub("", text))
    text = re.sub(r"\x00(\d+)\x00", lambda m: urls[int(m.group(1))], text)
    lines = [" ".join(line.split()) for line in text.splitlines()]
    out: list[str] = []
    for line in lines:
        if line or (out and out[-1]):
            out.append(line)
    return "\n".join(out).strip() + "\n"


def send_email(to: str, subject: str, html: str, text: str | None = None,
               headers: dict[str, str] | None = None) -> bool:
    """Send one email. Returns True on success, False otherwise.

    Always sent as HTML + plain text: ``text`` defaults to
    :func:`html_to_text` of the HTML part. ``headers`` are extra mail headers
    (:func:`unsubscribe_headers` for a reminder).

    Never raises — a failed send is logged and returns False so callers on
    a no-enumeration path (magic-link request) can proceed unconditionally.
    """
    if TEST_MODE:
        # No external calls in tests / local dev. Log at debug so a test run
        # stays quiet but the intent is inspectable.
        logger.debug("TEST_MODE: skipping real email send to %s (subject=%r)", mask_email(to), subject)
        return True

    if not RESEND_API_KEY:
        logger.warning(
            "RESEND_API_KEY unset — cannot send email to %s (subject=%r). "
            "Wire the secret in prod (scripts/deploy-prod.sh).",
            mask_email(to),
            subject,
        )
        return False

    try:
        resp = httpx.post(
            _RESEND_ENDPOINT,
            headers={
                "Authorization": f"Bearer {RESEND_API_KEY}",
                "Content-Type": "application/json",
            },
            json={
                "from": EMAIL_FROM,
                "to": [to],
                "subject": subject,
                "html": html,
                "text": text if text is not None else html_to_text(html),
                **({"headers": headers} if headers else {}),
            },
            timeout=_TIMEOUT_S,
        )
    except Exception as exc:  # noqa: BLE001 — never let a send crash the request
        logger.error("Resend request failed for %s: %s", mask_email(to), exc)
        return False

    if resp.status_code >= 300:
        # Log the body — Resend returns a helpful JSON error (bad key, unverified
        # domain, invalid recipient). Truncate to keep logs sane.
        logger.error(
            "Resend returned %s for %s: %s",
            resp.status_code,
            mask_email(to),
            resp.text[:500],
        )
        return False

    logger.info("Sent email to %s (subject=%r)", mask_email(to), subject)
    return True


def render_magic_link_email(verify_url: str, locale: str = "fr") -> tuple[str, str]:
    """Return ``(subject, html)`` for the passwordless login email.

    Bilingual (fr default, en). Plain, self-contained HTML — no external
    assets (many mail clients block them) and one obvious button.
    """
    if locale == "en":
        subject = "Your Chemins Communs login link"
        intro = "Click the button below to sign in. This link is valid for 15 minutes and can be used once."
        button = "Sign in"
        ignore = "If you did not request this, you can safely ignore this email."
    else:
        subject = "Ton lien de connexion Chemins Communs"
        intro = "Clique sur le bouton ci-dessous pour te connecter. Ce lien est valable 15 minutes et à usage unique."
        button = "Se connecter"
        ignore = "Si tu n'es pas à l'origine de cette demande, tu peux ignorer cet email."

    html = f"""\
<div style="font-family:system-ui,-apple-system,sans-serif;max-width:480px;margin:0 auto;padding:24px;color:#1a1a1a">
  <h1 style="font-size:20px;color:#1a4731;margin:0 0 16px">Chemins Communs</h1>
  <p style="font-size:15px;line-height:1.5;margin:0 0 24px">{intro}</p>
  <p style="margin:0 0 24px">
    <a href="{verify_url}"
       style="display:inline-block;padding:12px 28px;background:#2d6a4f;color:#fff;
              text-decoration:none;border-radius:10px;font-weight:600;font-size:15px">
      {button}
    </a>
  </p>
  <p style="font-size:13px;color:#666;line-height:1.5;margin:0 0 8px">{ignore}</p>
  <p style="font-size:12px;color:#999;word-break:break-all;margin:0">{verify_url}</p>
</div>"""
    return subject, html


def _wrap_html(body: str) -> str:
    """Shared self-contained shell (no external assets — mail clients block them)."""
    return (
        '<div style="font-family:system-ui,-apple-system,sans-serif;max-width:480px;'
        'margin:0 auto;padding:24px;color:#1a1a1a">\n'
        '  <h1 style="font-size:20px;color:#1a4731;margin:0 0 16px">Chemins Communs</h1>\n'
        f"{body}"
        "</div>"
    )


def render_archive_done_email(
    *,
    imported: int,
    skipped: int,
    failed: int,
    locale: str = "fr",
    contribute_heatmap: bool = True,
    skipped_no_sport: int = 0,
    imported_undated: int = 0,
    imported_default_sport: int = 0,
    map_view: MapView | None = None,
) -> tuple[str, str]:
    """Return ``(subject, html)`` for the "your archive finished draining" email.

    ``map_view`` frames the "see the map" link on the area of the imported
    rides (the bare map otherwise).

    Two wordings: the happy path (>=1 trace imported) and the nothing-new path
    (``imported == 0`` — typically every member was a duplicate of
    already-imported activities or out-of-scope).

    The happy path must stay TRUTHFUL about timing (2026-11):
    the user's own rides show up at once in the "Ma heatmap" layer (served live
    from the DB), but the community heatmap is a static PMTiles rebuilt by a
    job (~30 min build + cold start + pointer cache, more for an archive whose
    rebuild ping was deferred) — so never claim the traces are already on the
    heatmap; promise "usually within the hour". When the archive does NOT
    contribute to the heatmap (``contribute_heatmap=False``) no rebuild is
    triggered, so the copy only points to "Ma heatmap". The count is NOT
    repeated in the intro — the list below already carries it.

    Provider-neutral wording ("Ton archive", never "archive Strava"): the
    drain does not record which platform produced the .zip (pending_archives
    has no provider column; Garmin/Komoot/… exports go through the same path).
    ``skipped`` is the total; ``skipped_no_sport`` (members whose sport could
    not be identified — no activities.csv row, no usable FIT/GPX sport, no
    sport picked) is part of it but gets its OWN actionable line instead of
    being passed off as duplicates / out-of-scope. Strava-export planned
    routes (``routes/*.gpx``) are never yielded by the drain (no bucket); an
    ``activities/`` file the activities.csv doesn't list counts as an
    out-of-scope skip — never in "pick a sport and re-import them".

    ``imported_undated`` (part of ``imported``): traces with no date at all —
    in practice planned itineraries. They are in "Ma heatmap" but never on
    the public map (``provenance.community_eligible_conditions``), and the
    email says so on its own line rather than promising them to the
    community heatmap.

    ``imported_default_sport`` (part of ``imported``): bike rides the archive
    only calls "Ride", or with no type and "road" picked for the whole archive —
    imported as road BY DEFAULT (``sport_is_default``).
    One line invites the rider to re-classify them from the map.
    """
    map_link = html_lib.escape(map_url(map_view))
    default_sport = max(0, min(imported_default_sport, imported))
    no_sport = max(0, min(skipped_no_sport, skipped))
    other_skipped = skipped - no_sport
    undated = max(0, min(imported_undated, imported))
    # Only promise the community heatmap when at least one DATED trace feeds it.
    promise_public = contribute_heatmap and imported > undated
    # The community heatmap is also published as a raster XYZ tile pyramid on
    # public GCS, so it can be added as a custom OVERLAY ("calque") in gpx.studio
    # / VisuGPX via one URL. Promote it in the done email — closes the loop
    # ("your archive is in → here's how to plan on top of the whole heatmap").
    # The XYZ template of the default calque (``bike``, every cycling sport) —
    # what gpx.studio / VisuGPX accept (a TileJSON would be read as vector); the
    # all-sports ``raster/`` pyramid is not built. The per-sport calques are on
    # the calque page.
    from app.jobs.build_pmtiles import DEFAULT_CALQUE_SPORT, calque_prefix

    calque_url = f"{_heatmap_public_base_url()}/{calque_prefix(DEFAULT_CALQUE_SPORT)}/{{z}}/{{x}}/{{y}}.png"
    calque_page = "https://chemins-communs.fr/calque"
    if locale == "en":
        if imported > 0:
            subject = "Your archive has been imported 🚴"
            intro = (
                "Your archive has been processed. Your rides are visible right away in the "
                "<strong>My heatmap</strong> layer on the map"
                + ("; the community heatmap will include them, usually within the hour." if promise_public else ".")
            )
        else:
            subject = "Your archive has been processed"
            intro = (
                "Your archive has been processed, but no new trace was added — "
                "they were most likely already imported (duplicates) or out of scope "
                "(virtual rides, other sports…)."
            )
        lines = [f"<strong>{imported}</strong> imported"]
        if other_skipped:
            lines.append(f"<strong>{other_skipped}</strong> skipped (out of scope / duplicates)")
        if undated:
            lines.append(
                f"<strong>{undated}</strong> with no date (planned routes?) — "
                "visible in My heatmap only, not on the public map"
            )
        if default_sport:
            lines.append(
                f"<strong>{default_sport}</strong> bike ride{'s' if default_sport != 1 else ''} "
                "with no specific type (the archive does not say road, gravel or MTB), filed "
                "under Road by default — "
                "you can re-classify them from the map"
            )
        if no_sport:
            lines.append(
                f"<strong>{no_sport}</strong> with no identifiable sport — "
                "pick a sport and re-import them"
            )
        if failed:
            lines.append(f"<strong>{failed}</strong> failed")
        button = "See the map"
        calque_title = "💡 Did you know?"
        calque_body = (
            "You can display the community heatmap as an overlay in "
            "<strong>gpx.studio</strong> or <strong>VisuGPX</strong> and plan your route on top of it — "
            "add a custom map layer with this tile URL (all cycling; step-by-step and one overlay per sport on "
            f'<a href="{calque_page}" style="color:#2d6a4f">chemins-communs.fr/calque</a>):'
        )
    else:
        if imported > 0:
            subject = "Ton archive est importée 🚴"
            intro = (
                "Ton archive a été traitée. Tes sorties sont visibles dès maintenant "
                "dans le calque <strong>Ma heatmap</strong> de la carte"
                + (" ; la heatmap communautaire les intégrera, en général dans l'heure." if promise_public else ".")
            )
        else:
            subject = "Ton archive a été traitée"
            intro = (
                "Ton archive a été traitée, mais aucune nouvelle trace n'a été "
                "ajoutée — elles étaient probablement déjà importées (doublons) ou hors "
                "périmètre (sorties virtuelles, autres sports…)."
            )
        lines = [f"<strong>{imported}</strong> importée{'s' if imported > 1 else ''}"]
        if other_skipped:
            lines.append(
                f"<strong>{other_skipped}</strong> ignorée{'s' if other_skipped > 1 else ''} "
                "(hors-scope / doublons)"
            )
        if undated:
            lines.append(
                f"<strong>{undated}</strong> trace{'s' if undated > 1 else ''} sans date "
                "(itinéraires planifiés ?) : visible"
                f"{'s' if undated > 1 else ''} dans Ma heatmap uniquement, "
                "pas sur la carte publique"
            )
        if default_sport:
            plural = "s" if default_sport > 1 else ""
            lines.append(
                f"<strong>{default_sport}</strong> sortie{plural} vélo sans type précis "
                f"(l'archive ne précise pas route, gravel ou VTT), classée{plural} « Route » "
                "par défaut — "
                "tu peux les reclasser depuis la carte"
            )
        if no_sport:
            lines.append(
                f"<strong>{no_sport}</strong> sans sport identifiable — "
                "choisis un sport et réimporte-les"
            )
        if failed:
            lines.append(f"<strong>{failed}</strong> en erreur")
        button = "Voir la carte"
        calque_title = "💡 Le savais-tu ?"
        calque_body = (
            "Tu peux afficher la heatmap communautaire en calque dans "
            "<strong>gpx.studio</strong> ou <strong>VisuGPX</strong> et tracer ton itinéraire par-dessus — "
            "ajoute une couche de carte personnalisée avec cette URL de tuiles (tous les vélos ; "
            f'le pas-à-pas et un calque par sport sont sur <a href="{calque_page}" style="color:#2d6a4f">chemins-communs.fr/calque</a>) :'
        )

    items = "".join(f'<li style="margin:0 0 4px">{li}</li>' for li in lines)
    body = f"""\
  <p style="font-size:15px;line-height:1.5;margin:0 0 16px">{intro}</p>
  <ul style="font-size:15px;line-height:1.5;margin:0 0 24px;padding-left:20px">{items}</ul>
  <p style="margin:0 0 24px">
    <a href="{map_link}"
       style="display:inline-block;padding:12px 28px;background:#2d6a4f;color:#fff;
              text-decoration:none;border-radius:10px;font-weight:600;font-size:15px">
      {button}
    </a>
  </p>
  <p style="font-size:12px;color:#999;word-break:break-all;margin:0 0 28px">{map_link}</p>
  <div style="border:1px solid #d8e6df;background:#f4faf7;border-radius:10px;padding:14px 16px">
    <p style="font-size:14px;font-weight:600;margin:0 0 6px">{calque_title}</p>
    <p style="font-size:14px;line-height:1.5;color:#333;margin:0 0 8px">{calque_body}</p>
    <p style="font-size:12px;color:#2d6a4f;word-break:break-all;font-family:monospace;margin:0">{calque_url}</p>
  </div>
"""
    return subject, _wrap_html(body)


def render_files_done_email(
    *,
    imported: int,
    locale: str = "fr",
    contribute_heatmap: bool = True,
    imported_undated: int = 0,
    imported_default_sport: int = 0,
    first_contribution: bool = False,
    map_view: MapView | None = None,
) -> tuple[str, str]:
    """Return ``(subject, html)`` for the recap of a GPX / FIT drop.

    Counterpart of :func:`render_archive_done_email` for ``/imports/files``,
    with the same truthfulness rules: the rides are in "Ma heatmap" at once,
    the community heatmap follows "usually within the hour" and only for DATED
    rides the rider chose to share (``contribute_heatmap``). Skipped / refused
    files are NOT repeated here: the page already listed each of them with its
    reason when the drop finished. ``first_contribution`` adds a welcome line.
    The calque (gpx.studio / VisuGPX overlay) is promoted with a link to its
    page, where the address to paste depends on the tool.
    """
    map_link = html_lib.escape(map_url(map_view))
    calque_page = "https://chemins-communs.fr/calque"
    undated = max(0, min(imported_undated, imported))
    default_sport = max(0, min(imported_default_sport, imported))
    promise_public = contribute_heatmap and imported > undated
    if locale == "en":
        plural = "s" if imported != 1 else ""
        subject = f"{imported} ride{plural} imported 🚴"
        welcome = "Welcome, and thank you for your first contribution. " if first_contribution else ""
        intro = (
            f"{welcome}Your <strong>{imported}</strong> ride{plural} "
            f"{'are' if imported != 1 else 'is'} visible right away in the "
            "<strong>My heatmap</strong> layer on the map"
            + ("; the community heatmap will include them, usually within the hour." if promise_public else ".")
        )
        lines = []
        if undated:
            lines.append(
                f"<strong>{undated}</strong> with no date (planned routes?) — "
                "visible in My heatmap only, not on the public map"
            )
        if default_sport:
            lines.append(
                f"<strong>{default_sport}</strong> bike ride{'s' if default_sport != 1 else ''} "
                "with no specific type, filed under Road by default — "
                "you can re-classify them from the map"
            )
        button = "See my rides on the map"
        calque_title = "💡 Plan your next ride on the heatmap"
        calque_body = (
            "The community heatmap can be displayed as an overlay in <strong>gpx.studio</strong> "
            "or <strong>VisuGPX</strong>, to draw your route where others actually ride. "
            f'One address to paste, in a minute: <a href="{calque_page}" style="color:#2d6a4f">'
            "chemins-communs.fr/calque</a>."
        )
    else:
        plural = "s" if imported > 1 else ""
        subject = f"{imported} sortie{plural} importée{plural} 🚴"
        welcome = "Bienvenue, et merci pour ta première contribution. " if first_contribution else ""
        intro = (
            f"{welcome}{'Tes' if imported > 1 else 'Ta'} <strong>{imported}</strong> sortie{plural} "
            f"{'sont' if imported > 1 else 'est'} visible{plural} dès maintenant "
            "dans le calque <strong>Ma heatmap</strong> de la carte"
            + (" ; la heatmap communautaire les intégrera, en général dans l'heure." if promise_public else ".")
        )
        lines = []
        if undated:
            lines.append(
                f"<strong>{undated}</strong> trace{'s' if undated > 1 else ''} sans date "
                f"(itinéraires planifiés ?) : visible{'s' if undated > 1 else ''} dans Ma heatmap "
                "uniquement, pas sur la carte publique"
            )
        if default_sport:
            dplural = "s" if default_sport > 1 else ""
            lines.append(
                f"<strong>{default_sport}</strong> sortie{dplural} vélo sans type précis, "
                f"classée{dplural} « Route » par défaut — tu peux les reclasser depuis la carte"
            )
        button = "Voir mes sorties sur la carte"
        calque_title = "💡 Trace ta prochaine sortie sur la heatmap"
        calque_body = (
            "La heatmap communautaire s'affiche en calque dans <strong>gpx.studio</strong> ou "
            "<strong>VisuGPX</strong>, pour tracer là où les autres roulent vraiment. "
            f'Une adresse à coller, une minute : <a href="{calque_page}" style="color:#2d6a4f">'
            "chemins-communs.fr/calque</a>."
        )

    items = "".join(f'<li style="margin:0 0 4px">{li}</li>' for li in lines)
    details = (
        f'  <ul style="font-size:15px;line-height:1.5;margin:0 0 24px;padding-left:20px">{items}</ul>\n'
        if lines
        else ""
    )
    body = f"""\
  <p style="font-size:15px;line-height:1.5;margin:0 0 16px">{intro}</p>
{details}  <p style="margin:0 0 24px">
    <a href="{map_link}"
       style="display:inline-block;padding:12px 28px;background:#2d6a4f;color:#fff;
              text-decoration:none;border-radius:10px;font-weight:600;font-size:15px">
      {button}
    </a>
  </p>
  <p style="font-size:12px;color:#999;word-break:break-all;margin:0 0 28px">{map_link}</p>
  <div style="border:1px solid #d8e6df;background:#f4faf7;border-radius:10px;padding:14px 16px">
    <p style="font-size:14px;font-weight:600;margin:0 0 6px">{calque_title}</p>
    <p style="font-size:14px;line-height:1.5;color:#333;margin:0">{calque_body}</p>
  </div>
"""
    return subject, _wrap_html(body)


def format_duration_estimate(seconds: float, locale: str = "fr") -> str:
    """Friendly, rounded-UP duration for the start-of-import email.

    Never "0 minute": anything under a minute reads "about 1 minute". Under
    10 min → to the minute; under an hour → next 5 min; beyond → next half
    hour ("environ 1 heure", "environ 1 h 30", "environ 2 heures").
    """
    minutes = max(1, math.ceil(max(0.0, float(seconds)) / 60))
    if minutes >= 10:
        minutes = math.ceil(minutes / 5) * 5
    if minutes >= 60:
        minutes = math.ceil(minutes / 30) * 30
        hours, rest = divmod(minutes, 60)
        if locale == "en":
            label = f"{hours} hour{'s' if hours > 1 else ''}"
            return f"about {label}" + (" 30 minutes" if rest else "")
        if rest:
            return f"environ {hours} h 30"
        return f"environ {hours} heure{'s' if hours > 1 else ''}"
    if locale == "en":
        return f"about {minutes} minute{'s' if minutes > 1 else ''}"
    return f"environ {minutes} minute{'s' if minutes > 1 else ''}"


def render_archive_started_email(
    *,
    members: int,
    estimated_seconds: float,
    locale: str = "fr",
) -> tuple[str, str]:
    """Return ``(subject, html)`` for the "your import has started" email.

    Sent ONCE when the drain actually starts processing the archive (not at
    upload, so queue time doesn't skew the estimate). Same shell / styling /
    provider-neutral wording as :func:`render_archive_done_email`, which
    follows at the end. The duration is an ESTIMATE ("environ …"); the copy
    says so and promises the end-of-import email.
    """
    map_url = "https://chemins-communs.fr/map"
    duration = format_duration_estimate(estimated_seconds, locale)
    if locale == "en":
        subject = f"Your import has started ({duration})"
        intro = (
            "Processing of your archive has just started: "
            f"<strong>{members}</strong> activity file{'s' if members != 1 else ''} to import, "
            f"estimated at <strong>{duration}</strong>."
        )
        detail = (
            "Your rides appear progressively in the <strong>My heatmap</strong> layer "
            "on the map. You will receive a second email as soon as the import is finished."
        )
        button = "See the map"
    else:
        subject = f"Début de ton import, estimé à {duration}"
        intro = (
            "Le traitement de ton archive vient de commencer : "
            f"<strong>{members}</strong> fichier{'s' if members > 1 else ''} d'activité à importer, "
            f"durée estimée à <strong>{duration}</strong>."
        )
        detail = (
            "Tes sorties apparaissent au fur et à mesure dans le calque "
            "<strong>Ma heatmap</strong> de la carte. Tu recevras un second email "
            "dès que l'import sera terminé."
        )
        button = "Voir la carte"
    body = f"""\
  <p style="font-size:15px;line-height:1.5;margin:0 0 16px">{intro}</p>
  <p style="font-size:15px;line-height:1.5;margin:0 0 24px">{detail}</p>
  <p style="margin:0 0 24px">
    <a href="{map_url}"
       style="display:inline-block;padding:12px 28px;background:#2d6a4f;color:#fff;
              text-decoration:none;border-radius:10px;font-weight:600;font-size:15px">
      {button}
    </a>
  </p>
  <p style="font-size:12px;color:#999;word-break:break-all;margin:0">{map_url}</p>
"""
    return subject, _wrap_html(body)


_ARCHIVE_TOO_BIG_MARKERS = ("too many members", "too large", "zip-bomb", "decompresses to")


def render_archive_failed_email(last_error: str | None, locale: str = "fr") -> tuple[str, str]:
    """Return ``(subject, html)`` for the "your archive could not be processed" email.

    The stored ``last_error`` is mapped onto a WHITELIST of user-friendly
    reasons — the raw text (which may embed exception details) is NEVER put in
    the email. Unknown errors get the generic "retry or contact us" copy.
    """
    low = (last_error or "").lower()
    too_big = any(m in low for m in _ARCHIVE_TOO_BIG_MARKERS)
    if locale == "en":
        subject = "Your archive could not be processed"
        if too_big:
            reason = (
                "Your export is too large for a single upload — please split it "
                "into several smaller .zip files and upload them one by one."
            )
        else:
            reason = (
                "Something went wrong while processing your archive. Please try "
                f"again, or contact us at {SUPPORT_EMAIL} and we will look into it."
            )
    else:
        subject = "Ton archive n'a pas pu être traitée"
        if too_big:
            reason = (
                "Ton export est trop volumineux pour un seul envoi — découpe-le "
                "en plusieurs .zip plus petits et envoie-les un par un."
            )
        else:
            reason = (
                "Une erreur est survenue pendant le traitement de ton archive. "
                f"Réessaie, ou écris-nous à {SUPPORT_EMAIL} et nous regarderons."
            )

    body = f"""\
  <p style="font-size:15px;line-height:1.5;margin:0 0 24px">{reason}</p>
  <p style="font-size:13px;color:#666;line-height:1.5;margin:0">
    <a href="mailto:{SUPPORT_EMAIL}" style="color:#2d6a4f">{SUPPORT_EMAIL}</a>
  </p>
"""
    return subject, _wrap_html(body)


# ── Reminders (app.services.reminders) ───────────────────────────────────────
# Bilingual in ONE email, French first (Paul's brief): the account has no language.

_SITE_URL = "https://chemins-communs.fr"
_IMPORT_URL = f"{_SITE_URL}/strava"
_STRAVA_EXPORT_URL = "https://support.strava.com/hc/en-us/articles/216918437-Exporting-your-Data-and-Bulk-Export"
_GARMIN_EXPORT_URL = "https://www.garmin.com/fr-FR/account/datamanagement/exportdata"


def unsubscribe_url(token: str) -> str:
    return f"{_SITE_URL}/email/unsubscribe?token={token}"


def unsubscribe_headers(link: str) -> dict[str, str]:
    """The "unsubscribe" button of Gmail, Apple Mail… (RFC 8058, one click)."""
    return {
        "List-Unsubscribe": f"<{link}>",
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    }


def _reminder_html(fr: list[str], fr_button: str, en: list[str], en_button: str, unsubscribe: str) -> str:
    """French, a button to the import page, the same in English, then how to stop."""
    paragraphs_fr = "".join(f'  <p style="font-size:15px;line-height:1.5;margin:0 0 16px">{p}</p>\n' for p in fr)
    paragraphs_en = "".join(
        f'  <p style="font-size:14px;line-height:1.5;color:#444;margin:0 0 12px"><em>{p}</em></p>\n' for p in en)
    return _wrap_html(f"""\
{paragraphs_fr}  <p style="margin:0 0 24px">
    <a href="{_IMPORT_URL}"
       style="display:inline-block;padding:12px 28px;background:#2d6a4f;color:#fff;
              text-decoration:none;border-radius:10px;font-weight:600;font-size:15px">
      {fr_button}
    </a>
  </p>
  <hr style="border:none;border-top:1px solid #e0e0e0;margin:0 0 24px" />
{paragraphs_en}  <p style="font-size:14px;line-height:1.5;color:#444;margin:0 0 24px">
    <em><a href="{_IMPORT_URL}" style="color:#2d6a4f">{en_button}</a></em>
  </p>
  <p style="font-size:12px;line-height:1.5;color:#777;margin:0">
    <a href="{unsubscribe}" style="color:#777">Ne plus recevoir de rappels</a> ·
    <a href="{unsubscribe}" style="color:#777">Stop these reminders</a>
  </p>
""")


def _link(url: str, label: str) -> str:
    return f'<a href="{url}" style="color:#2d6a4f">{label}</a>'


def render_archive_reminder_email(unsubscribe: str) -> tuple[str, str]:
    """``(subject, html)`` of the reminder the rider asked for while waiting for
    their Strava / Garmin archive."""
    return "Ton archive est arrivée ? / Has your archive arrived?", _reminder_html(
        [
            "Tu nous as demandé de te rappeler ton archive Strava ou Garmin.",
            "Cherche leur message dans ta boîte (et dans les indésirables) : il contient un lien "
            "pour télécharger un fichier .zip. Dépose ce fichier tel quel, on s'occupe du reste.",
            "Rien reçu ? Strava met souvent quelques heures, Garmin un à deux jours, parfois "
            "jusqu'à 30. Tu peux demander un nouveau rappel sur la même page.",
        ],
        "Déposer mon archive",
        [
            "You asked us to remind you about your Strava or Garmin archive.",
            "Look for their message in your inbox (and in spam): it has a link to download a .zip "
            "file. Drop that file as it is, we do the rest.",
            "Nothing yet? Strava often takes a few hours, Garmin one to two days, sometimes up to "
            "30. You can ask for another reminder on the same page.",
        ],
        "Drop my archive →",
        unsubscribe,
    )


def render_first_upload_reminder_email(unsubscribe: str) -> tuple[str, str]:
    """``(subject, html)`` of the one reminder to an account without any ride."""
    return "Ta carte est encore vide / Your map is still empty", _reminder_html(
        [
            "Tu as créé un compte Chemins Communs, mais aucune de tes sorties n'y est encore.",
            "Le plus rapide, deux minutes : exporte quelques sorties récentes de Strava, Garmin ou "
            "Komoot et dépose les fichiers. Tu les vois aussitôt sur ta carte, et elles renforcent "
            "les chemins de ton coin sur la carte commune (départs et arrivées masqués).",
            f"Pour tout ton historique, demande ton archive à {_link(_STRAVA_EXPORT_URL, 'Strava')} "
            f"(souvent quelques heures) ou à {_link(_GARMIN_EXPORT_URL, 'Garmin')} (un à deux jours).",
            "C'est le seul rappel que tu recevras à ce sujet.",
        ],
        "Déposer mes premières sorties",
        [
            "You created a Chemins Communs account, but none of your rides are on it yet.",
            "The quickest way, two minutes: export a few recent rides from Strava, Garmin or Komoot "
            "and drop the files. You see them on your map right away, and they strengthen the trails "
            "around you on the common map (start and end points masked).",
            f"For your whole history, ask {_link(_STRAVA_EXPORT_URL, 'Strava')} (often a few hours) or "
            f"{_link(_GARMIN_EXPORT_URL, 'Garmin')} (one to two days) for your archive.",
            "This is the only reminder you will get about it.",
        ],
        "Drop my first rides →",
        unsubscribe,
    )


def render_resync_reminder_email(unsubscribe: str) -> tuple[str, str]:
    """``(subject, html)`` of the yearly "re-export and upload again" reminder.

    The community heatmap is fed by MANUAL uploads only (Strava-API stays
    personal), so a contributor's rides since their last export never reach the map.
    """
    strava, garmin = _link(_STRAVA_EXPORT_URL, "Strava"), _link(_GARMIN_EXPORT_URL, "Garmin")
    subject = "Tes dernières sorties manquent sur la carte 🚴 / Your latest rides are missing from the map"
    return subject, _reminder_html(
        [
            "Bonjour,",
            "La carte communautaire n'est enrichie que par les fichiers que tu <strong>importes "
            "toi-même</strong> — tes sorties récentes n'y sont donc pas encore. Pense à ré-exporter tes "
            f"données depuis {strava} ou {garmin} et à les redéposer : chaque trace partagée renforce "
            "les chemins communs (sous licence ODbL, tes départs et arrivées restent masqués).",
        ],
        "Mettre à jour mes traces",
        [
            "Hi,",
            "The community map only grows from the files you <strong>upload yourself</strong> — so your "
            f"recent rides aren't on it yet. Re-export your data from {strava} or {garmin} and upload it "
            "again: every shared trace strengthens the common trails (ODbL-licensed; your start and end "
            "points stay masked).",
        ],
        "Update my traces →",
        unsubscribe,
    )


def render_email_change_email(confirm_url: str, locale: str = "fr") -> tuple[str, str]:
    """Return ``(subject, html)`` for the confirm-your-new-email link.

    Sent to the NEW address when a user sets/changes the email on their account
    (account unification — e.g. a Strava-OAuth user replacing their synthetic
    ``strava_<id>@strava.local`` address). Clicking finalizes the change; until
    then the account keeps its previous address, so we never bind an unverified
    email. Same self-contained, asset-free style as the login email.
    """
    if locale == "en":
        subject = "Confirm your Chemins Communs email"
        intro = (
            "Confirm this address to attach it to your Chemins Communs account. "
            "This link is valid for 15 minutes and can be used once."
        )
        button = "Confirm my email"
        ignore = "If you did not request this, you can safely ignore this email."
    else:
        subject = "Confirme ton email Chemins Communs"
        intro = (
            "Confirme cette adresse pour la rattacher à ton compte Chemins "
            "Communs. Ce lien est valable 15 minutes et à usage unique."
        )
        button = "Confirmer mon email"
        ignore = "Si tu n'es pas à l'origine de cette demande, tu peux ignorer cet email."

    html = f"""\
<div style="font-family:system-ui,-apple-system,sans-serif;max-width:480px;margin:0 auto;padding:24px;color:#1a1a1a">
  <h1 style="font-size:20px;color:#1a4731;margin:0 0 16px">Chemins Communs</h1>
  <p style="font-size:15px;line-height:1.5;margin:0 0 24px">{intro}</p>
  <p style="margin:0 0 24px">
    <a href="{confirm_url}"
       style="display:inline-block;padding:12px 28px;background:#2d6a4f;color:#fff;
              text-decoration:none;border-radius:10px;font-weight:600;font-size:15px">
      {button}
    </a>
  </p>
  <p style="font-size:13px;color:#666;line-height:1.5;margin:0 0 8px">{ignore}</p>
  <p style="font-size:12px;color:#999;word-break:break-all;margin:0">{confirm_url}</p>
</div>"""
    return subject, html


def render_admin_new_account_email(new_email: str) -> tuple[str, str]:
    """``(subject, html)`` of the admin notification sent when a new account
    confirms its address (first successful magic-link login). Internal mail:
    French only, no marketing — the address, and a link to the admin page."""
    safe = html_lib.escape(new_email)
    subject = f"Nouveau compte sur Chemins Communs : {new_email}"
    body = f"""\
  <p style="font-size:15px;line-height:1.5;margin:0 0 12px">
    Un nouveau compte vient de confirmer son adresse :
  </p>
  <p style="font-size:16px;font-weight:700;margin:0 0 20px">{safe}</p>
  <p style="margin:0 0 8px">
    <a href="https://chemins-communs.fr/admin"
       style="display:inline-block;padding:10px 22px;background:#2d6a4f;color:#fff;
              text-decoration:none;border-radius:10px;font-weight:600;font-size:14px">
      Ouvrir la page admin
    </a>
  </p>
  <p style="font-size:12px;color:#888;margin:16px 0 0">
    Notification automatique — envoyée une seule fois par compte, à sa première connexion.
  </p>
"""
    return subject, _wrap_html(body)


def notify_admin_new_account(new_email: str) -> bool:
    """Tell the admin (``ADMIN_NOTIFY_EMAIL``) that a new account confirmed its
    address. No-op (False) when the variable is unset. Never raises."""
    if not ADMIN_NOTIFY_EMAIL:
        return False
    try:
        subject, html = render_admin_new_account_email(new_email)
        return send_email(ADMIN_NOTIFY_EMAIL, subject, html)
    except Exception:  # noqa: BLE001 — a notification must never break a login
        logger.warning("admin new-account notification failed", exc_info=True)
        return False
