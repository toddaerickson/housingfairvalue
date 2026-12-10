# Deployment Runbook

Step-by-step guide to deploy the Housing Fair Value dashboard from scratch.

## Architecture

```
[FRED API] → [Weekly ingest (GH Actions)] → [Supabase Postgres] → [Fly.io FastAPI] → [Vercel React SPA]
```

## Prerequisites

- FRED API key: https://fred.stlouisfed.org/docs/api/api_key.html
- GitHub account with repo access
- Supabase account (free tier)
- Fly.io account (free tier)
- Vercel account (Hobby tier)

## 1. Provision Supabase Database

1. Create a new project at https://supabase.com/dashboard
2. Note the connection string from Settings > Database > Connection string (URI)
3. Run migrations via the SQL editor:
   - Paste contents of `db/migrations/001_init.sql`
   - Paste contents of `db/migrations/002_ingest_tracking.sql`
4. The `DATABASE_URL` format: `postgresql+psycopg://postgres.[ref]:[password]@aws-0-[region].pooler.supabase.com:6543/postgres`
   - Use port **6543** (PgBouncer/pooler) for the API
   - Use port **5432** (direct) for the ingest cron in GitHub Actions

## 2. Run Initial Backfill

From a local machine with Python 3.11+:

```bash
pip install -e .
export FRED_API_KEY=<your-key>
export DATABASE_URL=<supabase-direct-connection-port-5432>
python -m backend.ingest.pipeline --backfill
```

Verify: the pipeline should report 500+ monthly_fact rows and composite_history rows.

## 3. Deploy API to Fly.io

1. Install the Fly CLI: `curl -L https://fly.io/install.sh | sh`
2. Sign up / log in: `fly auth signup` or `fly auth login`
3. Launch the app (from repo root):
   ```bash
   fly launch --no-deploy
   ```
   - Accept the app name (`housingfairvalue-api`) or choose your own
   - Select region (default: `iad` / Virginia)
   - Say **no** to provisioning a Postgres database
4. Set secrets:
   ```bash
   fly secrets set DATABASE_URL="postgresql+psycopg://postgres.[ref]:[password]@db.[ref].supabase.co:6543/postgres"
   fly secrets set FRED_API_KEY="your-fred-key"
   ```
   Note: `ALLOWED_ORIGINS` is already set in `fly.toml`
5. Deploy:
   ```bash
   fly deploy --build-arg GIT_SHA="$(git rev-parse --short HEAD)"
   ```
   The `GIT_SHA` build arg is baked into the image so `/health` reports
   which commit is actually running. Omit and `/health` reports
   `"git_sha":"unknown"`.
6. Verify: `fly open /ready` — should return `{"status": "ready"}`

## 4. Deploy Frontend to Vercel

1. Connect the GitHub repo to Vercel
2. Settings:
   - **Root directory:** `frontend`
   - **Build command:** `npm run build`
   - **Output directory:** `dist`
3. Environment variables:
   - `VITE_API_BASE` = `https://<your-fly-app>.fly.dev` (no trailing slash)
4. Vercel auto-deploys from `main`

## 5. Configure the Ingest Workflow

1. In the GitHub repo, go to Settings > Secrets and variables > Actions
2. Add repository secrets:
   - `DATABASE_URL` = Supabase **direct** connection string (port 5432)
   - `FRED_API_KEY` = your FRED key
3. `.github/workflows/ingest.yml` runs Fridays at 14:00 UTC and rebuilds the
   full history from FRED each time. Each run also re-enables its own schedule,
   because GitHub disables scheduled workflows after 60 days without repo activity.
4. Verify: Actions > FRED Ingest > Run workflow, then check `/history/kpi`

## 6. Set Up Monitoring

### UptimeRobot (free)
- Monitor 1: `GET https://<fly-app>.fly.dev/health` (liveness, 5-min interval)
- Monitor 2: `GET https://<fly-app>.fly.dev/health/data` (freshness, alert on 503)
- Monitor 3: `GET https://<vercel-url>/` (frontend, 5-min interval)
- Alert contact: terickson@marathoncre.com

### Healthchecks.io (free, optional)
- Create a check with an 8-day period and 1-day grace
- Add the ping URL as a `HEALTHCHECK_PING_URL` GitHub secret, and add it to the
  `env:` of the ingest step in `ingest.yml`
- Alerts if the weekly ingest stops running

## 7. Custom Domain (Optional)

1. Register/own a domain
2. In Vercel, go to project Settings > Domains > Add
3. Add a CNAME record in your DNS pointing to `cname.vercel-dns.com`
4. Update `ALLOWED_ORIGINS` in `fly.toml` and redeploy: `fly deploy`

## Recovery

If everything breaks, the full database can be rebuilt in ~10 minutes:

```bash
# 1. Re-run migrations in Supabase SQL editor
# 2. Backfill
python -m backend.ingest.pipeline --backfill
```

All data comes from FRED — there is no user-generated data to lose.

## Environment Variables Summary

| Variable | Where | Value |
|----------|-------|-------|
| `DATABASE_URL` | Fly.io (secret) | Supabase pooler (port 6543) |
| `DATABASE_URL` | GitHub Actions | Supabase direct (port 5432) |
| `FRED_API_KEY` | Fly.io (secret), GitHub Actions | FRED API key |
| `ALLOWED_ORIGINS` | Fly.io (`fly.toml`) | Vercel URL(s), comma-separated |
| `VITE_API_BASE` | Vercel | Fly.io app URL |
| `HEALTHCHECK_PING_URL` | GitHub Actions | Healthchecks.io ping URL (optional) |

## Scenario and historical data release checks

Apply `003_new_home_price_metadata.sql` to existing databases. It changes only
the description of the active MSPUS series. The forecast uses the original
`median_price` column. Migration 004 can remain in place on databases that
have it. The ingestion service requires the `ingest_run` table from migration
002 so it can commit refresh status alongside the input and composite data.

`/health/data` retains `last_run`, `hours_since_run`, and `latest_data`.
`latest_input_month` identifies the newest resampled input bucket, which may be
partial. `latest_valuation_month` identifies the last month with all four
composite inputs. The usual ingest alert tracks the time since the last
successful refresh independently of upstream release cadence.

Compare the candidate nominal pre-1984 income splice in a shell with
`FRED_API_KEY` set. Both commands fetch and score without writing to a database.

```sh
python -m backend.ingest.fred --dry-run
python -m backend.ingest.fred --dry-run --nominal-income-splice
```

The candidate adjusts real per-capita income by CPI before matching the first
published household-income month. Review its early-year levels against
independent nominal household income evidence and record all four historical
checkpoint differences before promoting it. Keep the previous fixture and
materialized snapshot for comparison and rollback.

In the December 2026 comparison, the candidate was closer to Census CPS ASEC
[Table H-5](https://www2.census.gov/programs-surveys/cps/tables/time-series/historical-income-households/h05.xlsx)
in each year from 1980 through 1983. The January 1983 calibrated score moved
from −17.11% to −11.58%, outside the established −16% ±2 percentage point gate.
The dry-run candidate therefore leaves the published methodology and
reference values unchanged.

For the phased affordability dashboard release, deploy the merged API to Fly
first. The Vercel production ignore command preserves the current dashboard
until the API exposes the required affordability, observations, bridge, and
simulation contracts. After verifying the API, redeploy the merged Vercel
commit. Pull request previews are unaffected by this compatibility check.
