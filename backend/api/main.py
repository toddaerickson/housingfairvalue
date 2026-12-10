"""FastAPI app entrypoint."""

from __future__ import annotations

import logging
import os
from datetime import UTC, datetime

from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from slowapi import _rate_limit_exceeded_handler
from slowapi.errors import RateLimitExceeded
from slowapi.middleware import SlowAPIMiddleware
from sqlalchemy import text
from starlette.middleware.gzip import GZipMiddleware

from .db import engine
from .limiter import limiter
from .routers import history, sensitivity

log = logging.getLogger(__name__)

# Baked into the image by the Dockerfile via --build-arg GIT_SHA=$(git rev-parse --short HEAD).
# `unknown` when running outside a build (local dev, tests).
GIT_SHA = os.environ.get("GIT_SHA", "unknown")

app = FastAPI(
    title="Housing Fair Value API",
    description="National US housing overvaluation composite signal — history + sensitivity.",
    version="0.1.0",
)
app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)
# Required for @limiter.limit decorators and default_limits to actually fire.
app.add_middleware(SlowAPIMiddleware)

_origins = [
    o.strip()
    for o in os.environ.get("ALLOWED_ORIGINS", "http://localhost:5173").split(",")
    if o.strip()
]
app.add_middleware(
    CORSMiddleware,
    allow_origins=_origins,
    allow_methods=["GET", "POST"],
    allow_headers=["content-type"],
)
app.add_middleware(GZipMiddleware, minimum_size=500)

@app.exception_handler(RequestValidationError)
async def validation_error(_request: Request, exc: RequestValidationError):
    return JSONResponse(status_code=422, content={"detail": [
        {key: issue[key] for key in ("loc", "msg", "type")}
        for issue in exc.errors()
    ]})


app.include_router(history.router)
app.include_router(sensitivity.router)

_CACHE_HISTORY = "public, max-age=3600, stale-while-revalidate=86400"
_CACHE_SENSITIVITY = "public, max-age=3600"


@app.middleware("http")
async def add_cache_headers(request: Request, call_next):
    response: Response = await call_next(request)
    # Don't cache mutating methods. /sensitivity/montecarlo is POST and would
    # otherwise pick up the public Cache-Control below.
    if request.method != "GET":
        return response
    path = request.url.path
    if path.startswith("/history/"):
        response.headers["Cache-Control"] = _CACHE_HISTORY
    elif path.startswith("/sensitivity/"):
        response.headers["Cache-Control"] = _CACHE_SENSITIVITY
    return response


@app.get("/health")
def health():
    """Liveness only — does not touch the DB."""
    return {"status": "ok", "git_sha": GIT_SHA}


@app.get("/ready")
def ready():
    """Readiness — pings the DB. Render/k8s should use this for traffic gating."""
    try:
        with engine().connect() as conn:
            conn.execute(text("SELECT 1"))
    except Exception:
        # Don't leak DSN / driver internals to anonymous callers.
        log.exception("readiness check failed")
        raise HTTPException(status_code=503, detail="database unavailable")
    return {"status": "ready"}


# The ingest runs weekly; allow one missed run plus a day before reporting stale.
STALE_AFTER_HOURS = 8 * 24


@app.get("/health/data")
def health_data():
    """Data freshness check — queries ingest_run and monthly_fact for staleness."""
    try:
        with engine().connect().execution_options(isolation_level="REPEATABLE READ") as conn:
            row = conn.execute(text(
                "SELECT finished_at, status, rows_obs, rows_fact "
                "FROM ingest_run WHERE status = 'ok' "
                "ORDER BY finished_at DESC LIMIT 1"
            )).fetchone()
            attempt = conn.execute(text(
                "SELECT finished_at, status FROM ingest_run WHERE finished_at IS NOT NULL "
                "ORDER BY finished_at DESC, id DESC LIMIT 1"
            )).fetchone()
            observed = conn.execute(text("""
                SELECT series_id, MAX(obs_date)
                FROM observation
                WHERE series_id IN ('MSPUS', 'MEHOINUSA646N', 'MORTGAGE30US', 'CUSR0000SEHC')
                GROUP BY series_id
            """)).all()
            latest = conn.execute(text(
                """
                SELECT MAX(obs_date),
                       MAX(obs_date) FILTER (
                           WHERE median_price IS NOT NULL AND median_income IS NOT NULL
                             AND mortgage_rate_30y IS NOT NULL AND oer_index IS NOT NULL
                       )
                FROM monthly_fact
                """
            )).fetchone()

        finished = row[0] if row else None
        hours_since = (datetime.now(UTC) - finished).total_seconds() / 3600 if finished else None
        latest_date = str(latest[0]) if latest and latest[0] else None
        stale = hours_since is None or hours_since > STALE_AFTER_HOURS
        result = {
            "status": "stale" if stale else "ok",
            "last_run": finished.isoformat() if finished else None,
            "hours_since_run": round(hours_since, 1) if hours_since is not None else None,
            "latest_data": latest_date,
            "latest_input_month": latest_date[:7] if latest_date else None,
            "latest_valuation_month": latest[1].strftime("%Y-%m") if latest and latest[1] else None,
            "source_observation_dates": {series: date.isoformat() for series, date in observed},
            "last_attempt": {
                "finished_at": attempt[0].isoformat(), "status": attempt[1],
            } if attempt else None,
        }
        if finished is None:
            result["detail"] = "no successful ingest runs"
        return JSONResponse(status_code=503 if stale else 200, content=result)

    except Exception:
        return {"status": "unknown", "detail": "ingest_run table not available"}
