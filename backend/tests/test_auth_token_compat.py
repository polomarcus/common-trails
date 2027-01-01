"""Tokens signed before the python-jose → PyJWT switch must keep working.

Sessions last 90 days and login links are already in people's inboxes: the
``OLD_*`` strings below were produced by python-jose 3.5.0 (the library the app
used until then), with a secret and an account that exist only in this file.

Nothing here imports a JWT library, on purpose: the same tests passed on the
code that still used python-jose, so they describe what must not change.
"""
import base64
import hashlib
import hmac
import json
from datetime import UTC, datetime

import pytest

from app.api import auth
from app.db.models import MagicLinkToken, User
from app.db.session import SessionLocal

SECRET = "compat-fixture-secret-used-by-this-test-only"
SHORT_SECRET = "short-secret"  # below the 32 bytes PyJWT recommends
USER_ID = "00000000-0000-4000-8000-00000000c0de"
JTI = "00000000-0000-4000-8000-00000000cafe"
EMAIL = "compat@example.com"
NEW_EMAIL = "compat-new@example.com"
EXPIRE = datetime(2100, 1, 1, tzinfo=UTC)

HEADER = {"alg": "HS256", "typ": "JWT"}
EXP = int(EXPIRE.timestamp())
SESSION_CLAIMS = {"sub": USER_ID, "email": EMAIL, "tv": 0, "exp": EXP}
LOGIN_LINK_CLAIMS = {"sub": USER_ID, "purpose": "magic_link", "jti": JTI, "exp": EXP}
EMAIL_CHANGE_CLAIMS = {
    "sub": USER_ID, "purpose": "email_change", "jti": JTI, "email": NEW_EMAIL, "exp": EXP,
}

OLD_SESSION = (
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9."
    "eyJzdWIiOiIwMDAwMDAwMC0wMDAwLTQwMDAtODAwMC0wMDAwMDAwMGMwZGUiLCJlbWFpbCI6ImNvbXBhdEBleGFtcGxlLmNvbSIsInR2IjowLCJleHAiOjQxMDI0NDQ4MDB9."
    "4EGFFQZimvqiP5uxBrlwRWx-DPY6-jLMFLfvoLYyIqw"
)
OLD_SESSION_SHORT_SECRET = (
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9."
    "eyJzdWIiOiIwMDAwMDAwMC0wMDAwLTQwMDAtODAwMC0wMDAwMDAwMGMwZGUiLCJlbWFpbCI6ImNvbXBhdEBleGFtcGxlLmNvbSIsInR2IjowLCJleHAiOjQxMDI0NDQ4MDB9."
    "evWnwleG724fnXSpx7rrztO0oI3p9BBXr1gWyiRuMvc"
)
OLD_LOGIN_LINK = (
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9."
    "eyJzdWIiOiIwMDAwMDAwMC0wMDAwLTQwMDAtODAwMC0wMDAwMDAwMGMwZGUiLCJwdXJwb3NlIjoibWFnaWNfbGluayIsImp0aSI6IjAwMDAwMDAwLTAwMDAtNDAwMC04MDAwLTAwMDAwMDAwY2FmZSIsImV4cCI6NDEwMjQ0NDgwMH0."
    "-of_F1PtDl9y21jMnFEcmSKgCKyu2ChMvxdQJgKQCm4"
)
OLD_EMAIL_CHANGE_LINK = (
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9."
    "eyJzdWIiOiIwMDAwMDAwMC0wMDAwLTQwMDAtODAwMC0wMDAwMDAwMGMwZGUiLCJwdXJwb3NlIjoiZW1haWxfY2hhbmdlIiwianRpIjoiMDAwMDAwMDAtMDAwMC00MDAwLTgwMDAtMDAwMDAwMDBjYWZlIiwiZW1haWwiOiJjb21wYXQtbmV3QGV4YW1wbGUuY29tIiwiZXhwIjo0MTAyNDQ0ODAwfQ."
    "AjMWx9LZpuZR5USWRpUoBdeqG2NonUny-dcwa1CyTNg"
)


def _b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


def _sign(claims: dict, secret: str = SECRET, alg: str = "HS256") -> str:
    signed = ".".join(
        _b64(json.dumps(part, separators=(",", ":")).encode())
        for part in ({"alg": alg, "typ": "JWT"}, claims)
    )
    if alg == "none":
        return f"{signed}."
    digest = {"HS256": hashlib.sha256, "HS512": hashlib.sha512}[alg]
    return f"{signed}.{_b64(hmac.new(secret.encode(), signed.encode(), digest).digest())}"


def _read(token: str) -> tuple[dict, dict]:
    """Header and claims, without checking the signature."""
    header, claims, _signature = token.split(".")
    return tuple(json.loads(base64.urlsafe_b64decode(s + "==")) for s in (header, claims))


def _delete_account() -> None:
    db = SessionLocal()
    try:
        db.query(MagicLinkToken).filter(MagicLinkToken.jti == JTI).delete()
        db.query(User).filter(User.id == USER_ID).delete()
        db.commit()
    finally:
        db.close()


@pytest.fixture(autouse=True)
def account(monkeypatch):
    """The account the old tokens belong to, on a server that has their secret."""
    monkeypatch.setattr(auth, "JWT_SECRET", SECRET)
    monkeypatch.setattr(auth, "notify_admin_new_account", lambda _email: False)
    _delete_account()
    db = SessionLocal()
    try:
        db.add(User(id=USER_ID, email=EMAIL, username="compat"))
        db.commit()
    finally:
        db.close()
    yield
    _delete_account()


def _issue_link_row(purpose: str, email: str) -> None:
    db = SessionLocal()
    try:
        db.add(MagicLinkToken(
            jti=JTI, user_id=USER_ID, email=email, purpose=purpose, expires_at=EXPIRE,
        ))
        db.commit()
    finally:
        db.close()


class TestOldTokensStillWork:
    @pytest.mark.parametrize(
        ("secret", "token"),
        [(SECRET, OLD_SESSION), (SHORT_SECRET, OLD_SESSION_SHORT_SECRET)],
        ids=["long secret", "short secret"],
    )
    def test_session(self, client, monkeypatch, secret, token):
        monkeypatch.setattr(auth, "JWT_SECRET", secret)
        for headers in (
            {"Cookie": f"auth_token={token}"},
            {"Authorization": f"Bearer {token}"},
        ):
            resp = client.get("/auth/me", headers=headers)
            assert resp.status_code == 200, resp.text
            assert resp.json()["user_id"] == USER_ID

    def test_login_link_opens_a_session_once(self, client):
        _issue_link_row("magic_link", EMAIL)
        resp = client.post("/auth/email/verify", json={"token": OLD_LOGIN_LINK})
        assert resp.status_code == 200, resp.text
        assert resp.json()["user_id"] == USER_ID
        session = resp.cookies["auth_token"]
        assert client.get(
            "/auth/me", headers={"Authorization": f"Bearer {session}"}
        ).status_code == 200

        again = client.post("/auth/email/verify", json={"token": OLD_LOGIN_LINK})
        assert again.status_code == 401

    def test_email_change_link(self, client):
        _issue_link_row("email_change", NEW_EMAIL)
        resp = client.post("/auth/me/email/confirm", json={"token": OLD_EMAIL_CHANGE_LINK})
        assert resp.status_code == 200, resp.text
        assert resp.json()["email"] == NEW_EMAIL


class TestNewTokensHaveTheSameShape:
    """Same header, same claims, same types: during a deploy, or after going
    back to the previous version, each side reads the other's tokens."""

    def test_session(self):
        header, claims = _read(auth._create_token(USER_ID, EMAIL, 0))
        assert header == HEADER
        assert type(claims.pop("exp")) is int
        assert claims == {k: v for k, v in SESSION_CLAIMS.items() if k != "exp"}

    def test_links(self):
        assert _read(auth._create_magic_link_token(USER_ID, JTI, EXPIRE)) == _read(OLD_LOGIN_LINK)
        assert _read(
            auth._create_email_change_token(USER_ID, NEW_EMAIL, JTI, EXPIRE)
        ) == _read(OLD_EMAIL_CHANGE_LINK)


_REFUSED = {
    "expired": lambda claims: _sign({**claims, "exp": 1577836800}),
    "signed with another secret": lambda claims: _sign(claims, secret="another-secret"),
    "signed with another algorithm": lambda claims: _sign(claims, alg="HS512"),
    "not signed": lambda claims: _sign(claims, alg="none"),
    "sub is not a string": lambda claims: _sign({**claims, "sub": 42}),
    "cut short": lambda claims: _sign(claims)[:-5],
    "not a token": lambda claims: "not.a.jwt",
}


@pytest.mark.parametrize("make_token", _REFUSED.values(), ids=_REFUSED.keys())
class TestRefusedTokens:
    """Same status and same message as before the switch, on the three readers."""

    def test_session(self, client, make_token):
        # The helper signs like the old library: only the defect is refused.
        assert _sign(SESSION_CLAIMS) == OLD_SESSION
        resp = client.get(
            "/auth/me", headers={"Authorization": f"Bearer {make_token(SESSION_CLAIMS)}"}
        )
        assert resp.status_code == 401
        assert resp.json() == {"detail": "Invalid or expired token"}
        assert resp.headers["www-authenticate"] == "Bearer"

    def test_login_link(self, client, make_token):
        assert _sign(LOGIN_LINK_CLAIMS) == OLD_LOGIN_LINK
        _issue_link_row("magic_link", EMAIL)
        resp = client.post("/auth/email/verify", json={"token": make_token(LOGIN_LINK_CLAIMS)})
        assert resp.status_code == 401
        assert resp.json() == {
            "detail": "This login link is invalid or has expired. Please request a new one."
        }

    def test_email_change_link(self, client, make_token):
        assert _sign(EMAIL_CHANGE_CLAIMS) == OLD_EMAIL_CHANGE_LINK
        _issue_link_row("email_change", NEW_EMAIL)
        resp = client.post(
            "/auth/me/email/confirm", json={"token": make_token(EMAIL_CHANGE_CLAIMS)}
        )
        assert resp.status_code == 401
        assert resp.json() == {
            "detail": "This confirmation link is invalid or has expired. Please request a new one."
        }
