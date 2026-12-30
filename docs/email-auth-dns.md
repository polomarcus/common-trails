# Email login — Resend domain verification (Paul's one-time setup)

> **Status: done (2026-07-14).** `chemins-communs.fr` is verified in Resend and
> prod sends from `EMAIL_FROM="Chemins Communs <no-reply@chemins-communs.fr>"`
> (`scripts/deploy-prod.sh`, services + the drain and reminder jobs). The steps
> below are kept as the reference for redoing the setup (new domain, key
> rotation). The code default remains Resend's test sender
> `onboarding@resend.dev` when `EMAIL_FROM` is unset.

Before the domain was verified, `EMAIL_FROM` had to use Resend's shared test
sender `onboarding@resend.dev`, which **only delivers to the Resend account
owner's address** — fine for a smoke test, useless for anyone else. That is
still what happens in an environment where `EMAIL_FROM` is unset.

## What's already done (code side)

- Secret `RESEND_API_KEY` is in GCP Secret Manager (version 1) and wired into
  `scripts/deploy-prod.sh`: the two services (`--set-secrets`), the drain and
  reminder jobs (`job_secrets_for`).
- `EMAIL_FROM` is set in `deploy-prod.sh` for the services (env block) and for those
  two jobs (`job_env_for`).
- `backend/app/services/email.py` sends via the Resend HTTP API; no-ops in
  `TEST_MODE` so tests/dev never send.

## Steps for you (~10 min + DNS propagation)

1. **Add the domain in Resend** → https://resend.com/domains → *Add Domain* →
   `chemins-communs.fr`. Pick the EU region (matches Cloud Run `europe-west1`).
2. **Copy the DNS records Resend shows** — typically:
   - an **SPF** `TXT` on a subdomain (e.g. `send.chemins-communs.fr`) →
     `v=spf1 include:amazonses.com ~all`
   - a **DKIM** `TXT` (`resend._domainkey…`) with the public key
   - an **MX** on the same `send` subdomain (for bounce handling)
   - a **DMARC** `TXT` on `_dmarc.chemins-communs.fr` →
     `v=DMARC1; p=none;` (start permissive; tighten to `quarantine` later)
3. **Create those records at your DNS registrar** for `chemins-communs.fr`.
4. **Click *Verify*** in Resend. Verification usually completes within minutes
   (can take up to a few hours for DNS to propagate).
5. **Flip `EMAIL_FROM`** to a verified address in `scripts/deploy-prod.sh`, in
   THREE places (keep them in sync):
   - the `EMAIL_FROM:` line in the env block, e.g.
     `EMAIL_FROM: "Chemins Communs <bonjour@chemins-communs.fr>"`
   - the `EMAIL_FROM=…` of the drain job and of the reminder job in `job_env_for`
   - then redeploy: `DEPLOY_YES=1 scripts/deploy-prod.sh <IMAGE_TAG>`
     (or just re-run the deploy — `EMAIL_FROM` is a plain env var, no rebuild
     needed).
6. **Smoke test**: on chemins-communs.fr, enter your email → you should get the
   login link within seconds. Click it → you land signed in on the page you came
   from, else on `/map` (or `/strava` for an account without any ride).

## Notes

- The magic link is single-use and valid 15 min (`MAGIC_LINK_TTL_MIN`).
- Rate limit: 3 requests per email and 20 per IP, per 15 min (`backend/app/api/auth.py`).
- If an email doesn't arrive, check the Resend dashboard *Logs* — an unverified
  domain or a recipient other than the account owner (on the test sender) shows
  up there as rejected.
