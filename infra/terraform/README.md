# ⛔ Terraform — RETIRED / NON-AUTHORITATIVE (2026-08-05)

**Do NOT `terraform apply` this. Prod is NOT managed by terraform.**

The `.tf` files here have been renamed to `*.tf.archived` on purpose, so
`terraform init/plan/apply` finds no configuration and cannot run. They are kept
only as **reference documentation** of the intended topology.

## Why it was retired

- **Prod's SSOT is [`scripts/deploy-prod.sh`](../../scripts/deploy-prod.sh) + `gcloud`.** The CD workflow
  [`deploy-gcp.yml`](../../.github/workflows/deploy-gcp.yml) deploys via that script on every push to `main` (except docs-only ones) —
  it deliberately does NOT run terraform.
- **The terraform state is dangerously stale.** It
  still references the OLD Cloud SQL instance that was DELETED + recreated
  out-of-band during the 2026-08-04 downgrade (42→10 GB), plus dead
  matched-era Cloud Run jobs and dead Cloud Tasks queues that were removed at the
  raw-trace pivot. **Any `terraform apply` would RECREATE all of them — the
  ~€65/mo trap.**
- Keeping a parallel IaC that no deploy path uses = perpetual drift risk for zero
  benefit. Paul's decision 2026-08-05: retire it.

## Consequences (already handled in this change)

- The `Makefile` reads the database address from Secret Manager; `DATA_BUCKET` is a
  fixed literal.
- Nothing in `Makefile` / `scripts/` / `.github/workflows/` invokes terraform
  anymore (only historical comments remain).

## If you ever want terraform back

For Paul only, never for an assistant. Start from a NEW, empty state and import the live
resources into it until `terraform plan` shows nothing to create or destroy. Never run
`apply` on the old state.
