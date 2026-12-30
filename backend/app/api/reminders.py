"""Reminder emails: asking for the archive one, and unsubscribing from all.

    GET    /me/archive-reminder            → {"due_at": … | null}
    POST   /me/archive-reminder            → sets it, 3 days ahead
    DELETE /me/archive-reminder            → cancels it
    GET    /email/unsubscribe?token=…      → a small page with ONE button
    POST   /email/unsubscribe?token=…      → unsubscribes (``&reminders=on`` undoes it)

The GET never unsubscribes by itself: mail scanners open every link of a message.
The POST is also what the "unsubscribe" button of Gmail or Apple Mail calls (RFC
8058). No login on these two: the token of the email is enough, and it can do
nothing else.
"""
from __future__ import annotations

from datetime import datetime
from html import escape
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import HTMLResponse
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.api.auth import AuthenticatedUser, get_current_user
from app.config import SUPPORT_EMAIL
from app.db.models import User
from app.db.session import get_db
from app.rate_limit import limiter, user_or_ip_key
from app.services import reminders

router = APIRouter(tags=["reminders"])


class ArchiveReminder(BaseModel):
    due_at: datetime | None


@router.get("/me/archive-reminder")
def get_archive_reminder(
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db, scope="function")],
) -> ArchiveReminder:
    due = db.query(User.archive_reminder_due_at).filter(User.id == current_user.user_id).scalar()
    return ArchiveReminder(due_at=due)


@router.post("/me/archive-reminder")
@limiter.limit("20/hour", key_func=user_or_ip_key)
def ask_archive_reminder(
    request: Request,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db, scope="function")],
) -> ArchiveReminder:
    if (current_user.email or "").endswith("@strava.local"):
        raise HTTPException(status_code=409, detail="This account has no email address.")
    due = reminders.archive_reminder_date()
    reminders.set_archive_reminder(db, current_user.user_id, due)
    return ArchiveReminder(due_at=due)


@router.delete("/me/archive-reminder")
def cancel_archive_reminder(
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db, scope="function")],
) -> ArchiveReminder:
    reminders.set_archive_reminder(db, current_user.user_id, None)
    return ArchiveReminder(due_at=None)


# ── Unsubscribe page ─────────────────────────────────────────────────────────

_TEXTS = {
    "fr": {
        "on": ("Ne plus recevoir de rappels ?",
               "Tu garderas les emails qui répondent à tes actions : lien de connexion, récap d'import.",
               "Arrêter les rappels"),
        "off": ("C'est fait : plus de rappels.", "Tu as changé d'avis ?", "Reprendre les rappels"),
        "unknown": ("Ce lien n'est plus valable.",
                    f"Utilise celui du dernier rappel reçu, ou écris-nous à {SUPPORT_EMAIL}.", ""),
    },
    "en": {
        "on": ("Stop the reminders?",
               "You will still get the emails that answer what you do: login link, import recap.",
               "Stop the reminders"),
        "off": ("Done: no more reminders.", "Changed your mind?", "Get reminders again"),
        "unknown": ("This link no longer works.",
                    f"Use the one in the last reminder you got, or write to {SUPPORT_EMAIL}.", ""),
    },
}


def _page(request: Request, enabled: bool | None) -> HTMLResponse:
    lang = "en" if request.headers.get("accept-language", "").lower().startswith("en") else "fr"
    title, body, button = _TEXTS[lang]["unknown" if enabled is None else "on" if enabled else "off"]
    form = ""
    if enabled is not None:
        token = escape(request.query_params["token"], quote=True)
        form = (
            f'<form method="post" action="/email/unsubscribe?token={token}&amp;reminders={"off" if enabled else "on"}">'
            f'<button style="padding:12px 24px;border:0;border-radius:10px;background:#2d6a4f;color:#fff;'
            f'font-size:15px;font-weight:600;cursor:pointer">{button}</button></form>'
        )
    return HTMLResponse(
        f'<!doctype html><html lang="{lang}"><head><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">'
        f'<title>Chemins Communs</title></head><body style="font-family:system-ui,sans-serif;max-width:460px;'
        f'margin:15vh auto 0;padding:0 24px;color:#1a1a1a;line-height:1.5"><h1 style="font-size:22px;'
        f'color:#1a4731">{title}</h1><p>{body}</p>{form}'
        '<p style="margin-top:32px"><a href="/map" style="color:#2d6a4f">Chemins Communs</a></p></body></html>',
        status_code=404 if enabled is None else 200,
        headers={"Cache-Control": "no-store"},
    )


@router.get("/email/unsubscribe")
@limiter.limit("60/minute")
def unsubscribe_page(
    request: Request, db: Annotated[Session, Depends(get_db, scope="function")], token: Annotated[str, Query(max_length=64)] = "",
) -> HTMLResponse:
    return _page(request, reminders.reminders_enabled(db, token))


@router.post("/email/unsubscribe")
@limiter.limit("60/minute")
def unsubscribe(
    request: Request,
    db: Annotated[Session, Depends(get_db, scope="function")],
    token: Annotated[str, Query(max_length=64)] = "",
    reminders_: Annotated[Literal["on", "off"], Query(alias="reminders")] = "off",
) -> HTMLResponse:
    known = reminders.set_reminders(db, token, reminders_ == "on")
    return _page(request, (reminders_ == "on") if known else None)
