# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this repo does

Terraform for the DNS records in the `jaywithers.uk` Cloudflare zone, the
R2 bucket that holds the apps' off-Azure backups, and the Worker that moves
health to its Azure standby, through the
`cloudflare/cloudflare` provider (v5). Zone settings stay manual in the
dashboard. Made from `template-repo-terraform-root`; the template's reusable
Azure module, its example and its stg/prd environments are gone, and
`terraform/` is a single root configuration with one environment, `dev`.

## Terraform layout

- `terraform/environments/dev.tfvars` is where records change. `app_domains`
  (subdomain => container app) generates each app's CNAME and `asuid` TXT;
  `resend_domains` (subdomain, `@` for the apex) generates each Resend
  domain's `resend._domainkey` TXT and `send`/`rsend` CNAMEs; `records` takes
  anything else. `locals.tf` expands all three into `local.records`, keyed
  `<TYPE> <name>`.
- **App CNAMEs must stay DNS only** (`proxied = false`). The Azure managed
  certificate on each app validates against the CNAME; a proxied record
  breaks validation and renewal.
- **Names are written in full and TXT values quoted** in `main.tf`, because
  that's how Cloudflare stores them. A relative name or a bare TXT value
  plans a change on every run.
- **Anything else that writes records in this zone will fight Terraform.**
  A Cloudflare Tunnel's public hostname, for one, creates its own CNAME. If
  something like that is ever added, leave its record out of here.
- The verification ID and default domain of `cae-platform-dev` are literals
  in `dev.tfvars`, not looked up: this repo's identity can reach its own
  state container and nothing else in Azure.
- To adopt a record made in the dashboard, add it to `dev.tfvars` and its
  key to `adopt` there too. `imports.tf` looks its ID up
  by name, type and content (`data.imports.tf`) in the PR's real plan, so no
  record ID is copied and no local token is needed. The plan should show it
  as an import, not a create (Cloudflare refuses an identical duplicate).
  Empty `adopt` once applied. `local.adopt` only keeps keys the
  configuration has, so the tests, whose variables don't produce them, plan
  no import.
- **The backup bucket** (`main.r2.tf`) is in the `eu` jurisdiction, which
  can't change once it exists, on the account read off the zone
  (`local.account_id`), so there is no account ID literal. Its lifecycle
  rules are the only retention: `daily/` 30 days, `monthly/` 365. Apps in
  `locked_backup_apps` also have a bucket lock ending a day before that. To
  unlock, apply an empty list: the provider's delete does nothing, so removing
  the resource leaves the lock live. The apps
  write to it with their own bucket-scoped R2 credentials, not this repo's
  token. The bucket has `prevent_destroy`, so renaming it or changing its
  jurisdiction fails the plan. Moving it means a new bucket, copying the
  objects across, and removing the old one from state by hand.
- **The failover Worker** (`main.failover.tf`, code in
  `workers/health-failover/`) is under `terraform/` because the Terraform
  workflows only run for changes there. Terraform uploads `index.js` as it is:
  no build step, no npm dependency at run time, no second module.
  - health's failover client depends on its API exactly, and
    `tests/health-client.test.js` makes the same calls. Change both together.
  - `health.jaywithers.uk` reaches it by a route on a proxied record, not a custom
    domain: only a route can fail open. That switch is in the dashboard, so
    replacing the route loses it.
  - Every decision is made inside the Durable Object, against the `version`
    the check began with. Don't move one into the cron handler: a freeze or an
    activate could land between the read and the write.
  - It tells health's own 5xx from Google's or Cloudflare's by the
    `Content-Security-Policy` header, which health sets on every answer. Without
    it, health's error becomes the trouble page.
  - Destroying the Worker, or deleting its class in a migration, forgets which
    side is active, and a new one starts on Google.
  - Health data passes through it: log fixed words only, never a URL, header,
    body or error message.
  - `keep_bindings` is what keeps the dashboard's secrets through an upload.
- `terraform/tests/records.tftest.hcl` checks how the three inputs expand,
  `r2.tftest.hcl` the bucket's jurisdiction and retention,
  `failover.tftest.hcl` the Worker's settings, and
  `adopt.tftest.hcl` that `local.adopt` drops keys the configuration lacks,
  against a mocked provider (`make test`, and the `terraform / Test` job).
- **File layout is enforced** by `scripts/check-tf-standards.sh`:
  `locals`/`variable`/`output`/`data` blocks in `locals.tf`/`variables.tf`/
  `outputs.tf`/`data.tf` (or `<kind>.<topic>.tf`), `terraform{}`/`provider{}`
  in `versions.tf`. The script is a verbatim copy of
  `template-repo-terraform-root`'s; re-copy rather than editing it here.

## Auth

- **State:** the `azurerm` backend in `sttfsharedjw2`, container `cloudflare`.
  github-repos creates the container and a state-only identity federated to
  this repo's `dev` environment. Locally, `az login`.
- **Cloudflare:** `CLOUDFLARE_API_TOKEN`, a token with Zone·DNS·Edit and
  Zone·Zone·Read on `jaywithers.uk`, plus Account·Workers R2 Storage·Edit on
  the account for the backup bucket, and Account·Workers Scripts·Edit (shown as
  Workers Admin in newer dashboards) and Zone·Workers Routes·Edit for the
  failover Worker. Locally from the gitignored `.env`
  (copied from `.env.example`); in CI from the secret of that name on the
  `dev` environment, never a repository secret. Never put it on a command
  line.

## Commands

`make` with no target prints the self-documenting help (the default goal).

```bash
make install           # install tools, hooks and the Worker's packages (run once after cloning)
make lint              # run all pre-commit hooks against every file
make validate          # terraform init (no backend) + validate
make test              # the Worker's tests and terraform test (no credentials)
make typecheck         # tsc over the Worker
make lint-node         # ESLint and Prettier over the Worker
make plan              # plan dev (az login, token from .env)
make inventory         # every record in the zone with its ID (token from .env)
```

There is no `make apply`: applies go through cd-terraform.

## Commit messages

Commits must follow [Conventional Commits](https://www.conventionalcommits.org/) — enforced by commitlint at commit-msg time. Examples: `feat: add the support domain`, `fix: unproxy the career CNAME`, `chore: bump the cloudflare provider`.

## Pre-commit config

Hooks are in `.pre-commit-config.yaml` at the repo root. The `no-commit-to-branch` hook blocks direct commits to `main`. `terraform_fmt`/`terraform_validate`/`terraform_docs` come from `antonbabenko/pre-commit-terraform`. TFLint and Checkov are run by local hooks instead of that repo's `terraform_tflint`/`terraform_checkov`: `scripts/tflint-per-env.sh` and `scripts/checkov-per-env.sh` each glob `terraform/environments/*.tfvars` and run their tool once per environment with `--var-file`, so rules that depend on concrete variable values (naming, tags, region-specific checks) are evaluated against what each environment actually deploys — dropping a new environment's tfvars in `terraform/environments/` picks it up automatically, no config change needed. `tflint-per-env.sh` also discovers every directory under `terraform/` containing `.tf` files (not just the module root) since tflint, unlike checkov, doesn't recurse — both scripts prune hidden directories (via `-name '.?*'`, not `-name .terraform` specifically) so any future tool cache directory is excluded too without code changes; don't switch that to `-name '.*'` — it also matches the find root `.` itself and silently prunes everything. `checkov-per-env.sh` deliberately does **not** pass `--download-external-modules` — it was tried (to scan resources created by registry modules like `Azure/naming/azurerm`), but cost ~15s per invocation regardless of caching (checkov's own graph-building overhead, not network time) for zero benefit here, since that module has no resources of its own. Checkov logs a harmless "Failed to download module" warning as a result. The other local hook, `check-tf-standards` (`scripts/check-tf-standards.sh`), enforces the file-layout standards described above.

## CI

Workflows are prefixed `ci-` (pull-request checks), `cd-` (post-merge
delivery) or `schedule-`. Every Terraform one calls a shared workflow in
`jay-withers/workflows` pinned by SHA (v1.21.0+, the first to map
`CLOUDFLARE_API_TOKEN`), and every call to `terraform-deploy.yml` passes
`secrets: inherit`: without it the called job sees no secrets, its own
environment's included, and the provider has no token.

- **ci-pre-commit**: `pre-commit / Pre-commit`, all hooks.
- **ci-terraform**: `terraform / Terraform` (credential-free validate and
  tests), then a
  real plan of dev commented on the PR, behind the always-reporting
  `terraform-plan` gate.
- **ci-node**: `test / Test`, the Worker's tests, coverage floors, types, lint
  and format.
- **cd-terraform**: applies dev on merges touching Terraform, unless the plan
  deletes or replaces anything. That opens a `terraform-pending` issue, and
  **Actions → cd-terraform → Run workflow** applies it.
- **schedule-drift**: nightly plan with `drift: true`, recorded as an
  `OpsEvents_CL` row once github-repos gives this repo `send_events`.
- **cd-tag**: semver tag on every merge to `main`.

## GitHub repo settings

Managed by [jay-withers/github-repos](https://github.com/jay-withers/github-repos)'s
`var.repos` (ruleset, required checks) and `state_consumers` (identity, state
container, `dev` environment variables).

## Decisions not to re-litigate

Changes considered and declined, one line each: what, why not, and what
would change the answer. Reviews read this first, so they don't propose
them again.

- None yet.
