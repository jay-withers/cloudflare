# cloudflare

Terraform for the DNS records in the `jaywithers.uk` Cloudflare zone: every
app's custom-domain CNAME and `asuid` TXT, and every Resend sending domain's
records. Until this repo existed they were all made by hand in the dashboard.
It also holds the R2 bucket for the apps' encrypted off-Azure backups, and the
Worker that moves health to its Azure standby when Google is down.

The zone's own settings stay manual in the dashboard.

What it manages today (`terraform/environments/dev.tfvars`):

- **App custom domains** on the shared Container Apps environment:
  `career`, `marketagent`, `observability` and `support`.
  `finances`, `health` and `observability-gcp` point at Cloud Run, so their
  CNAMEs are plain entries in `records`.
- **Resend sending domains:** the apex, `career`, `finances`, `health` and
  `send`.
- **The `jw-app-backups` R2 bucket** (below).
- **The `health-failover` Worker** (below), its own host name, which Cloudflare
  makes a DNS record for itself, and the route that puts it in front of `health`.

## First-time setup

Tools come from mise ([toolchain](https://github.com/jay-withers/toolchain)
sets a machine up once). Then:

```bash
make install            # mise install, the git hooks and the Worker's npm packages
```

## Backup bucket

`main.r2.tf` makes `jw-app-backups`, an R2 bucket in the EU jurisdiction.
The apps' scheduled backups write age-encrypted copies of their documents
to `daily/<repo>/` and `monthly/<repo>/`. R2 deletes them after 30 and 365
days. That lifecycle is the only retention policy.

The apps share one read-write token, so `locked_backup_apps` in `dev.tfvars`
(health) puts a bucket lock on an app's copies: until the day before they
expire, nothing can delete or overwrite them. New copies are unaffected.

Before the first apply, turn R2 on for the account in the dashboard (it asks
for a payment method; this usage stays inside the free tier) and add
**Account · Workers R2 Storage · Edit** to the `apply` token below.

## health's failover Worker

health runs on Google Cloud Run, with a standby on Azure Container Apps. The
Worker in `terraform/workers/health-failover/` passes people on to the active
side and is the only thing that knows which that is.

- **Each minute** it asks Google's `/ready`. Each failure also asks the standby's
  `/takeover`, which wakes it. After 3 failures in a row it moves to Azure, if the
  standby says it is ready. It never moves back by itself, and while Azure is
  active it asks `/takeover` each minute, to keep it from sleeping.
- **It emails** when it moves, and once an outage if the standby isn't ready.
- **While the active side can't be reached** people get a short page saying a
  save may not have gone through. The Worker never repeats a request.
- **If it can't tell which side is active** it uses the last one it knew, or Google
  if it has only just started.
- **It changes only two things** it passes on: a redirect to the active side's own
  address, and an `Origin` naming the public one.

| Host | What it is |
| --- | --- |
| `health-failover.jaywithers.uk` | The API below, health's `FAILOVER_URL` |
| `health.jaywithers.uk` | Whichever side is active |

| Request | What it does |
| --- | --- |
| `GET /status` | `active` and `frozen`. With the token, also `failures`, `drill`, `since` and `email_waiting` |
| `POST /freeze` | Tells health to refuse saves, and stops the Worker moving by itself until the next `activate`. On Google it also ends a drill |
| `POST /activate` | `{"side": "google"}` or `"azure"`: sends people there, unfreezes and ends a drill |
| `POST /drill` | Treats Google as down until the next `activate`. Refused (409) while saves are frozen on Google |

### Setting it up

1. Before the merge that creates it, add **Account · Workers Scripts · Edit** and
   **Zone · Workers Routes · Edit** to the `apply` token below. Newer dashboards call the
   first one **Workers Admin**; **Workers Editor** isn't enough to create a Worker.
2. After the first apply, open **Workers & Pages → health-failover → Settings →
   Variables and Secrets** and add these with the type **Secret**. Later applies
   keep them.

   | Secret | Value |
   | --- | --- |
   | `ADMIN_TOKEN` | At least 32 random characters, e.g. `openssl rand -hex 32`. The same value as health's `FAILOVER-ADMIN-TOKEN` |
   | `RESEND_API_KEY` | A Resend key that may send from `jaywithers.uk` |
   | `ALERT_EMAIL_TO` | Where the alerts go |

Until `ADMIN_TOKEN` is set, every `POST` answers 503. Without the other two it
still moves, and keeps the email until they are set.

### How `health.jaywithers.uk` reaches it

The name keeps its CNAME to Google, proxied, with a Worker route in front. If the
Worker is removed or out of requests, people still reach Google.

The free plan allows the account 100,000 Worker requests a day. After the first
apply, open **jaywithers.uk → Workers Routes**, edit `health.jaywithers.uk/*` and
set its request limit failure mode to **Fail open**: past the limit, Cloudflare
then skips the Worker instead of showing an error. The provider can't set this, so
check it again if the route is ever replaced.

The Worker's memory of which side is active has its own limit of 100,000 a day,
which runs out slightly sooner. The Worker then uses the last side it knew, or
Google if it has only just started, and can't move either way until midnight UTC.
Whichever it uses, health checks for itself which side may save, so nothing is
lost.

A second route, with no script, lets `/.well-known/acme-challenge/` past the
Worker, for Google to renew its certificate for the name.

Two zone settings under **SSL/TLS** matter here: keep the mode on **Full** (on
Flexible, people sent past the Worker get a redirect loop) and **Always Use
HTTPS** off (it would redirect Google's renewal check).

To undo the move:

1. Make Google active, with health's `health-failback` job if anything was saved
   on Azure.
2. Check that Google's own certificate for the name is in date. Nothing shows it
   while the name is proxied:

   ```bash
   openssl s_client -connect ghs.googlehosted.com:443 -servername health.jaywithers.uk </dev/null \
     | openssl x509 -noout -enddate
   ```

3. To undo it at once, switch the record to **DNS only** in the dashboard.
4. Remove `proxied` from `CNAME health` and delete both routes. The plan deletes
   them, so it waits for a run by hand. Don't revert the PR instead: that also
   changes the name the Worker answers to, and people could get a 404 meanwhile.

### Drilling and moving by hand

`read` keeps the token out of your shell history, and `-H @-` out of the
process list:

```bash
read -rs TOKEN      # paste ADMIN_TOKEN, then Enter
failover() { curl -sS -H @- "https://health-failover.jaywithers.uk/$1" "${@:2}" <<<"Authorization: Bearer $TOKEN"; echo; }

failover status
failover drill -X POST
failover activate --json '{"side": "google"}'
unset TOKEN
```

A drill moves only once the standby says it is ready, which needs health's
`FAILOVER_URL` set on the standby. Until it moves, `health.jaywithers.uk`
shows the trouble page, so a drill is about 3 minutes of real downtime. health's
[runbook](https://github.com/jay-withers/health/blob/main/docs/failover-runbook.md)
has the whole exercise.

If anything was saved on Azure, go back with health's `health-failback` job,
which copies it to Google first. A bare `activate` leaves it behind.

### Turning it off

- **Stop it moving, now:** delete the cron trigger under **Settings → Trigger
  events** in the dashboard. People still reach the active side. Any merge that
  applies puts the trigger back, so also disable **Actions → cd-terraform** (its
  **⋯** menu) until the problem is fixed.
- **Remove it:** make Google active first, since the Worker's memory of which
  side is active goes with it. Then delete `main.failover.tf` and what only it
  uses. The Worker's `prevent_destroy` stops a plan that would replace it, but
  goes with the file. The plan deletes things, so it waits for a run by hand.

Google's side always answers at its own `run.app` address too.

## Adding a record

Edit `terraform/environments/dev.tfvars` and open a PR. Read the plan on the
PR: merging applies it. A plan that deletes or replaces a record applies nothing
and opens a `terraform-pending` issue, and **Actions → cd-terraform → Run
workflow** applies it.

- **An app's custom domain:** one line in `app_domains`,
  `subdomain = "<container app name>"`. That gives the CNAME and the `asuid`
  TXT, both DNS only: the Azure managed certificate validates against the
  CNAME, and proxying it breaks validation. The app repo still owns the
  Azure half (custom domain and certificate) and applies it after this.
- **A Resend sending domain:** add the domain in the Resend dashboard, then an
  entry in `resend_domains` keyed by subdomain (`@` for the apex) with the
  DKIM value Resend shows, without its quotes. That gives
  `resend._domainkey`, `send` and `rsend`.
- **Anything else:** an entry in `records`, keyed `<TYPE> <name>`.

**Adopting a record made in the dashboard:** add it to `dev.tfvars`, and its
key to `adopt` in the same file. The pull request's
plan looks the record's ID up by name, type and content and imports it,
rather than creating a duplicate Cloudflare would refuse. Empty the list once
it's applied.

## Running it locally

```bash
make validate           # terraform init (no backend) + validate
make test               # the Worker's tests, then terraform test against a mocked provider
make typecheck          # tsc over the Worker
make lint-node          # ESLint and Prettier over the Worker
make lint               # every pre-commit hook (fmt, docs, tflint, checkov, layout)

cp .env.example .env    # then paste a token into CLOUDFLARE_API_TOKEN
az login                # the state backend is Azure storage (sttfsharedjw2/cloudflare)
make plan
make inventory          # every record in the zone, as Cloudflare has it
```

`make` with no target lists every target. The tests
(`terraform/tests/`) check how `app_domains`, `resend_domains` and `records`
expand into records, the bucket's jurisdiction and retention, and the Worker's
settings. The Worker's own tests run in Cloudflare's runtime with every request
it sends faked.

There are two Cloudflare tokens, each a secret named `CLOUDFLARE_API_TOKEN`:

| GitHub environment | Used by | Zone permissions on `jaywithers.uk` | Account permissions |
| --- | --- | --- | --- |
| `apply`, only from `main` | cd-terraform | DNS · Edit, Workers Routes · Edit, Zone · Read | Workers R2 Storage · Edit, Workers Scripts · Edit |
| `dev` | PR plans, schedule-drift and your `.env` | DNS · Read, Workers Routes · Read, Zone · Read | Workers R2 Storage · Read, Workers Scripts · Read |

A PR's plan runs the PR's own code, so its token must not be able to change
anything. There is no `make apply`: applies go through cd-terraform.

## CI/CD

Each workflow is a thin caller of a shared one in
[jay-withers/workflows](https://github.com/jay-withers/workflows):

- **ci-pre-commit** and **ci-terraform** on PRs: every hook, then validate,
  `terraform test` and a real plan of dev commented on the PR.
- **ci-node** on PRs: the Worker's tests with coverage floors, type check, lint
  and format.
- **ci-codeql** scans the workflows and the Worker.
- **cd-terraform** applies on merge. A plan that deletes or replaces anything
  opens a `terraform-pending` issue instead, and running it from the Actions
  tab applies it.
- **cd-tag** tags a semver release on every merge to `main`.
- **manual-terraform-unlock** releases a stuck state lock: run it by hand
  with the lock ID from an "Error acquiring the state lock" message.

The repo's settings, required checks, `dev` and `apply` environments and state
identity are managed by [github-repos](https://github.com/jay-withers/github-repos).

## Drift

`schedule-drift` plans nightly, so a record edited in the dashboard shows up
as drift. Put it back by running cd-terraform, or bring the change into
`dev.tfvars`. `make inventory` lists what's live, with each record's ID. A
record made in the dashboard that isn't in `dev.tfvars` won't show as drift:
compare the inventory with `dev.tfvars` to find one, then adopt it through
`adopt` (above).
