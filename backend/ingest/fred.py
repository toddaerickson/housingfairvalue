"""FRED ingestion + monthly resampling + pre-1984 income stitch.

Run:
    python -m backend.ingest.fred             # fetch 1980->today, rebuild everything
    python -m backend.ingest.fred --dry-run   # fetch and build, write nothing

Reads FRED_API_KEY from env. Writes raw observations to `observation`, a
joined monthly grid to `monthly_fact`, and materialized composite scores
to `composite_history` — all within a single DB transaction.

Every run fetches the full history. The monthly grid needs it: an annual or
quarterly value covers months long after its observation date, and the
pre-1984 stitch and the income nowcast both anchor on points outside any short
lookback window. Nine series from 1980 is a few seconds of FRED calls.
"""

from __future__ import annotations

import argparse
import logging
import os
from dataclasses import dataclass
from datetime import UTC, date, datetime

import pandas as pd
from fredapi import Fred
from sqlalchemy import Connection, create_engine, text

log = logging.getLogger(__name__)


PRICE_SERIES = "MSPUS"

SERIES = {
    PRICE_SERIES:          "Q",
    "MEHOINUSA646N":        "A",
    "MORTGAGE30US":         "W",
    "CUSR0000SEHC":         "M",
    "CSUSHPINSA":           "M",
    "USAUCSFRCONDOSMSAMID": "M",
    "DGS10":                "D",
    "CPIAUCSL":             "M",
    "A229RX0":              "M",
}

START_DATE = date(1980, 1, 1)
INCOME_SPLICE_DATE = pd.Timestamp("1984-01-01")

# Range validation bounds per series (min, max)
VALIDATION_BOUNDS: dict[str, tuple[float, float]] = {
    PRICE_SERIES:          (10_000, 2_000_000),
    "MEHOINUSA646N":        (1_000, 500_000),
    "MORTGAGE30US":         (0.1, 30.0),
    "CUSR0000SEHC":         (0.01, 1_000),
    "CSUSHPINSA":           (0.01, 1_000),
    "USAUCSFRCONDOSMSAMID": (1_000, 5_000_000),
    "DGS10":                (0.01, 30.0),
    "CPIAUCSL":             (0.01, 1_000),
    "A229RX0":              (100, 200_000),
}


@dataclass(frozen=True)
class Config:
    fred_api_key: str
    database_url: str

    @classmethod
    def from_env(cls) -> Config:
        key = os.environ.get("FRED_API_KEY")
        if not key:
            raise SystemExit("FRED_API_KEY not set")
        url = os.environ.get("DATABASE_URL")
        if not url:
            raise SystemExit("DATABASE_URL not set")
        from ..db_url import normalize_db_url
        return cls(fred_api_key=key, database_url=normalize_db_url(url))


def validate_series(series_id: str, s: pd.Series) -> pd.Series:
    """Drop observations that fall outside expected bounds."""
    bounds = VALIDATION_BOUNDS.get(series_id)
    if bounds is None:
        return s
    lo, hi = bounds
    mask = (s >= lo) & (s <= hi)
    n_dropped = (~mask).sum()
    if n_dropped > 0:
        log.warning(
            "validation: dropped %d/%d rows from %s outside [%s, %s]",
            n_dropped, len(s), series_id, lo, hi,
        )
    return s[mask]


def fetch_series(fred: Fred, series_id: str, start: date) -> pd.Series:
    s = fred.get_series(series_id, observation_start=start)
    s.name = series_id
    s.index = pd.to_datetime(s.index)
    s = s.dropna()
    return validate_series(series_id, s)


_PERIOD = {"Q": "Q", "A": "Y"}


def to_monthly(s: pd.Series, freq: str) -> pd.Series:
    """Resample a series to a monthly grid.

    - D/W/M: month-end last value (mortgage rate weekly, treasury daily, OER monthly).
    - Q/A: each value fills every month of its reporting period. FRED stamps
      quarterly and annual observations at the period start, so the grid is
      extended to the end of the *last* observation's period; without that the
      newest value would cover only its first month (2024 income: January only).
    """
    if freq in ("D", "W", "M"):
        return s.resample("ME").last()
    if freq in ("Q", "A"):
        if s.empty:
            return s.resample("ME").last()
        m = s.resample("ME").ffill()
        period_end = pd.Period(s.index.max(), freq=_PERIOD[freq]).end_time.normalize()
        grid = pd.date_range(m.index.min(), period_end, freq="ME")
        return m.reindex(grid).ffill()
    raise ValueError(f"unknown freq: {freq}")


def stitch_income(median_income_m: pd.Series, real_dpi_m: pd.Series) -> pd.Series:
    """Backfill MEHOINUSA646N (1984+) with A229RX0 scaled at the splice point.

    Anchors on the *first non-NaN month* of the median household income series
    (rather than a hardcoded date) since the actual splice month varies with
    FRED's reporting cadence and our resampling rules. Pre-splice values use
    the scaled DPI; post-splice values are unchanged.
    """
    if median_income_m.dropna().empty or real_dpi_m.dropna().empty:
        return median_income_m

    splice = median_income_m.dropna().index.min()
    if splice not in real_dpi_m.index or pd.isna(real_dpi_m.loc[splice]):
        log.warning("Income splice anchor %s not in real DPI — returning unspliced", splice)
        return median_income_m

    scale = median_income_m.loc[splice] / real_dpi_m.loc[splice]
    pre = real_dpi_m.loc[real_dpi_m.index < splice] * scale
    return pd.concat([pre, median_income_m.dropna()]).sort_index()


def nowcast_income(
    median_income_m: pd.Series, real_dpi_m: pd.Series, cpi_m: pd.Series
) -> pd.Series:
    """Carry median household income past its last published month.

    MEHOINUSA646N is annual and published about nine months after the year
    ends, so without this the composite stops 12-20 months behind. Each later
    month is the last published value grown by nominal disposable income per
    person, taken as real DPI per capita (A229RX0) times CPI (CPIAUCSL), from
    the anchor month. Real DPI alone would miss inflation, which the nominal
    income series includes. The estimate is replaced by the published figure
    when FRED releases it, since every ingest rebuilds the grid.
    """
    published = median_income_m.dropna()
    if published.empty:
        return median_income_m
    anchor = published.index.max()
    nominal_dpi = (real_dpi_m * cpi_m.reindex(real_dpi_m.index)).dropna()
    # The anchor month itself can lack CPI (October 2025 was never published),
    # so measure growth from the latest month at or before it that has both.
    base = nominal_dpi.loc[nominal_dpi.index <= anchor]
    after = nominal_dpi.loc[nominal_dpi.index > anchor]
    if base.empty or after.empty:
        return median_income_m
    estimate = published.loc[anchor] * after / base.iloc[-1]
    return pd.concat([median_income_m.loc[:anchor], estimate]).sort_index()


def stitch_nominal_income(
    median_income_m: pd.Series, real_dpi_m: pd.Series, cpi_m: pd.Series,
) -> pd.Series:
    """Candidate early-income proxy using nominal per-capita growth."""
    published = median_income_m.dropna()
    if published.empty:
        raise ValueError("published income is required for the nominal income splice")
    anchor = published.index.min()
    nominal_proxy = real_dpi_m * cpi_m.reindex(real_dpi_m.index)
    anchor_value = nominal_proxy.get(anchor)
    if anchor_value is None or pd.isna(anchor_value) or anchor_value <= 0:
        raise ValueError(f"nominal income splice requires real DPI and CPI at {anchor.date()}")
    return stitch_income(median_income_m, nominal_proxy)


def build_monthly_fact(
    raw: dict[str, pd.Series], *, nominal_income_splice: bool = False,
) -> pd.DataFrame:
    monthly = {sid: to_monthly(s, SERIES[sid]) for sid, s in raw.items()}

    if nominal_income_splice:
        income_spliced = stitch_nominal_income(
            monthly["MEHOINUSA646N"], monthly["A229RX0"], monthly["CPIAUCSL"],
        )
    else:
        income_spliced = stitch_income(monthly["MEHOINUSA646N"], monthly["A229RX0"])
    income_spliced = nowcast_income(income_spliced, monthly["A229RX0"], monthly["CPIAUCSL"])

    df = pd.DataFrame({
        "median_price":         monthly[PRICE_SERIES],
        "median_income":        income_spliced,
        "mortgage_rate_30y":    monthly["MORTGAGE30US"],
        "oer_index":            monthly["CUSR0000SEHC"],
        "cs_hpi":               monthly["CSUSHPINSA"],
        "zhvi":                 monthly["USAUCSFRCONDOSMSAMID"],
        "treasury_10y":         monthly["DGS10"],
        "cpi":                  monthly["CPIAUCSL"],
        "real_dpi_per_capita":  monthly["A229RX0"],
    })
    df.index.name = "obs_date"
    return df.loc[df.index >= pd.Timestamp(START_DATE)]


_INSERT_CHUNK = 1000

ALLOWED_FACT_COLS = {
    "median_price", "median_income", "mortgage_rate_30y", "oer_index",
    "cs_hpi", "zhvi", "treasury_10y", "cpi", "real_dpi_per_capita",
}


def _chunked(rows: list[dict], n: int = _INSERT_CHUNK):
    for i in range(0, len(rows), n):
        yield rows[i:i + n]


def write_observations(conn: Connection, raw: dict[str, pd.Series]) -> int:
    """Write raw FRED observations. Returns row count."""
    rows: list[dict] = []
    for sid, s in raw.items():
        for ts, v in s.items():
            rows.append({"series_id": sid, "obs_date": ts.date(), "value": float(v)})
    if not rows:
        return 0
    sql = text("""
        INSERT INTO observation (series_id, obs_date, value)
        VALUES (:series_id, :obs_date, :value)
        ON CONFLICT (series_id, obs_date) DO UPDATE SET value = EXCLUDED.value
    """)
    for chunk in _chunked(rows):
        conn.execute(sql, chunk)
    return len(rows)


def write_monthly_fact(conn: Connection, df: pd.DataFrame) -> int:
    """Write monthly fact grid. Returns row count."""
    if df.empty:
        return 0
    cols = list(df.columns)
    bad = set(cols) - ALLOWED_FACT_COLS
    if bad:
        raise ValueError(f"monthly_fact has unexpected columns: {sorted(bad)}")
    df = df.dropna(how="all")
    if df.empty:
        return 0
    payload = [
        {"obs_date": ts.date(), **{c: (None if pd.isna(row[c]) else float(row[c])) for c in cols}}
        for ts, row in df.iterrows()
    ]
    set_clause = ", ".join(f"{c} = EXCLUDED.{c}" for c in cols)
    sql = text(
        f"INSERT INTO monthly_fact (obs_date, {', '.join(cols)}) "
        f"VALUES (:obs_date, {', '.join(':' + c for c in cols)}) "
        f"ON CONFLICT (obs_date) DO UPDATE SET {set_clause}"
    )
    for chunk in _chunked(payload):
        conn.execute(sql, chunk)
    return len(payload)


def materialize_composite(conn: Connection) -> int:
    """Read all monthly_fact rows, compute composite, and upsert into composite_history.

    Does a FULL recompute (not append) because z-score baselines (mean/std) shift
    as new data extends the history window.
    """
    from backend.calc.composite import compute_composite

    df = pd.read_sql(
        "SELECT obs_date, median_price, median_income, mortgage_rate_30y, "
        "oer_index, cs_hpi, zhvi, treasury_10y, cpi, real_dpi_per_capita "
        "FROM monthly_fact ORDER BY obs_date",
        conn,
        parse_dates=["obs_date"],
    ).set_index("obs_date")

    if df.empty:
        return 0

    comp = compute_composite(df)
    if comp.empty:
        return 0

    rows = [
        {
            "obs_date": ts.date(),
            "z_affordability": float(row["z_affordability"]),
            "z_price_income": float(row["z_price_income"]),
            "z_price_rent": float(row["z_price_rent"]),
            "composite_z": float(row["composite_z"]),
            "overvaluation_pct": float(row["overvaluation_pct"]),
            "percentile_rank": float(row["percentile_rank"]),
        }
        for ts, row in comp.iterrows()
    ]
    sql = text("""
        INSERT INTO composite_history
            (obs_date, z_affordability, z_price_income, z_price_rent,
             composite_z, overvaluation_pct, percentile_rank)
        VALUES
            (:obs_date, :z_affordability, :z_price_income, :z_price_rent,
             :composite_z, :overvaluation_pct, :percentile_rank)
        ON CONFLICT (obs_date) DO UPDATE SET
            z_affordability = EXCLUDED.z_affordability,
            z_price_income = EXCLUDED.z_price_income,
            z_price_rent = EXCLUDED.z_price_rent,
            composite_z = EXCLUDED.composite_z,
            overvaluation_pct = EXCLUDED.overvaluation_pct,
            percentile_rank = EXCLUDED.percentile_rank
    """)
    for chunk in _chunked(rows):
        conn.execute(sql, chunk)
    log.info("materialized %d composite_history rows", len(rows))
    return len(rows)


def run(
    write: bool = True, *, nominal_income_splice: bool = False,
) -> tuple[pd.DataFrame, int, int, int]:
    """Fetch the full FRED history and optionally write to DB.

    Returns (monthly_df, rows_obs, rows_fact, rows_composite).
    """
    started_at = datetime.now(UTC)
    if nominal_income_splice and write:
        raise ValueError("the nominal income splice is available for dry-run comparisons")
    if write:
        cfg = Config.from_env()
        key = cfg.fred_api_key
    else:
        key = os.environ.get("FRED_API_KEY")
        if not key:
            raise SystemExit("FRED_API_KEY not set")
    fred = Fred(api_key=key)
    raw = {sid: fetch_series(fred, sid, START_DATE) for sid in SERIES}
    empty = [sid for sid, series in raw.items() if series.empty]
    if empty:
        raise ValueError(f"required FRED series are empty: {', '.join(empty)}")
    monthly = build_monthly_fact(raw, nominal_income_splice=nominal_income_splice)

    rows_obs = rows_fact = rows_composite = 0
    if write:
        eng = create_engine(cfg.database_url)
        with eng.begin() as conn:
            # Serialize full rebuilds so their snapshots and status commit together.
            conn.execute(text("SELECT pg_advisory_xact_lock(49317321)"))
            rows_obs = write_observations(conn, raw)
            for series_id, series in raw.items():
                conn.execute(text("""
                    DELETE FROM observation
                    WHERE series_id = :series_id AND obs_date >= :start
                      AND NOT (obs_date = ANY(:dates))
                """), {
                    "series_id": series_id,
                    "start": START_DATE,
                    "dates": list(series.index.date),
                })
            rows_fact = write_monthly_fact(conn, monthly)
            conn.execute(
                text("DELETE FROM monthly_fact WHERE NOT (obs_date = ANY(:dates))"),
                {"dates": [ts.date() for ts in monthly.dropna(how="all").index]},
            )
            conn.execute(text("DELETE FROM composite_history"))
            rows_composite = materialize_composite(conn)
            if not rows_composite:
                raise ValueError("ingest produced no complete valuation months")
            conn.execute(text("""
                INSERT INTO ingest_run
                    (started_at, finished_at, since_date, rows_obs, rows_fact, status)
                VALUES (:started_at, clock_timestamp(), :since_date, :rows_obs, :rows_fact, 'ok')
            """), {
                "started_at": started_at,
                "since_date": START_DATE,
                "rows_obs": rows_obs,
                "rows_fact": rows_fact,
            })
        log.info(
            "wrote %d obs, %d fact, %d composite rows (%s..%s)",
            rows_obs, rows_fact, rows_composite,
            monthly.index.min(), monthly.index.max(),
        )
    return monthly, rows_obs, rows_fact, rows_composite


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--backfill", action="store_true",
                   help="accepted for old scripts; every run fetches the full history")
    p.add_argument("--dry-run", action="store_true", help="don't write to DB")
    p.add_argument("--nominal-income-splice", action="store_true",
                   help="compare the candidate pre-1984 nominal proxy in a dry run")
    args = p.parse_args()
    if args.nominal_income_splice and not args.dry_run:
        p.error("--nominal-income-splice requires --dry-run")

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    monthly, *_ = run(write=not args.dry_run, nominal_income_splice=args.nominal_income_splice)
    if args.dry_run:
        from backend.calc.composite import compute_composite

        comp = compute_composite(monthly)
        log.info("dry run: %d input rows, %d complete valuation months", len(monthly), len(comp))
        if not comp.empty:
            latest = comp.iloc[-1]
            log.info("latest valuation %s: score %.2f, percentile %.2f",
                     comp.index[-1].date(), latest["overvaluation_pct"], latest["percentile_rank"])


if __name__ == "__main__":
    main()
