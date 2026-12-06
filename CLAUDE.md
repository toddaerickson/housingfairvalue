# CLAUDE.md — Housing Fair Value

## Project Overview
National Housing Fair Value Calculator — interactive dashboard blending three affordability lenses (payment-affordability, price-to-income, price-to-rent) into a composite z-score overvaluation signal with 45 years of monthly history (1980→present). Python backend (FastAPI + FRED ingestion), React frontend (Vite + Recharts), Postgres + TimescaleDB via docker-compose.

## Development Commands
```bash
# First-time setup
cp .env.example .env          # Set FRED_API_KEY, POSTGRES_PASSWORD
docker compose up -d db       # Start Postgres (migrations auto-apply)
pip install -e ".[dev]"       # Install Python deps
python -m backend.ingest.fred             # Populate monthly_fact (1980→now)

# Run locally
uvicorn backend.api.main:app --reload    # API at :8000
cd frontend && npm install && npm run dev # Frontend at :5173

# Test & lint
pytest                        # Calc engine + API smoke + validation gate
ruff check backend            # Lint Python
ruff format backend           # Auto-format

# Data pipeline (every run fetches 1980→now and rebuilds; there is no incremental mode)
python -m backend.ingest.fred --dry-run   # Fetch and build without writing
```

## Architecture
- `backend/` — FastAPI app, three calc lenses, FRED ingestion, tests
- `frontend/` — React + Vite dashboard (History, Sensitivity, Methodology tabs)
- `db/migrations/` — Two-file schema: init + ingest tracking (auto-apply on compose up)
- `backend/calc/composite.py` — Equal-weighted z-blend of three lenses with empirical CDF percentile
- `backend/api/routers/{history,sensitivity}.py` — Two endpoints; empty-data returns 503 with detail

## Key Conventions
1. **Validation gate (non-negotiable):** `pytest backend/tests/test_validation_gate.py` enforces four regimes — 2024 current (+31.4%), 2006 peak (+30.3%), 2012 trough (−8.0%), 1983 trough (−16.0%) — each ±2pp on overvaluation_pct and ±2-3pp on percentile_rank (2012 and 1983 at 3pp; ranks drift as months are added). Reference values in `backend/calc/regimes.py`; calibration knob is `DEFAULT_PCT_PER_SIGMA` in `composite.py` (currently 28.0, calibrated 2026-04-25). Gate runs in CI off `backend/fixtures/monthly_fact.csv`; re-generate after intentional calibration changes via the snippet in `backend/fixtures/README.md`.
2. **Income outside the published years:** `backend/ingest/fred.py` stitches pre-1984 income from `A229RX0` (anchored on the first published month) and nowcasts months after the last published year by nominal DPI per capita (`A229RX0` × `CPIAUCSL`). Quarterly and annual series fill to the end of their period (`to_monthly`).
3. **Common-availability mask:** All three z-series use the same observations so the composite is stable.
4. **No ZIP/MSA breakouts:** National scope only.

## CI/Deploy
- **GitHub Actions** (`ci.yml`): ruff lint + pytest + frontend typecheck/build on push to main and PRs
- **FRED ingest** (`ingest.yml`): Fridays 14:00 UTC; full rebuild via the pipeline job; re-enables its own schedule each run
- **Deploy:** API on Fly.io (`fly.toml`, app `housingfairvalue-api`); frontend on Vercel, root `frontend/`, skips builds with no `frontend/` change; database on Supabase
- **Docker:** non-root `app` user on port 8000. Health check: `/ready` (DB-touching)

## Pitfalls
- Gate failures post-backfill → suspect `pct_per_sigma` calibration (the only tunable knob)
- Sensitivity perturbation endpoints (`/sensitivity/breakpoints`, `/tornado`, `/heatmap`) must act on the latest *complete* row (`comp.index[-1]`), not `monthly.iloc[-1]` — the tail of `monthly_fact` carries fresh rates with no `median_price` yet (quarterly, about a month behind), which `compute_lenses` drops
- `fly deploy` must be invoked with `--build-arg GIT_SHA="$(git rev-parse --short HEAD)"` so `/health` reports the running commit; otherwise it returns `"git_sha":"unknown"`
