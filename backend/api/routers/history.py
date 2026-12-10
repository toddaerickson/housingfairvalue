"""History tab endpoints: composite series, decomposition, KPI strip."""

from __future__ import annotations

from itertools import permutations
from typing import Literal

import pandas as pd
from fastapi import APIRouter, HTTPException, Query
from sqlalchemy import text

from backend.calc.affordability import (
    AFFORDABILITY_FIELDS,
    AFFORDABILITY_PAYMENT_SHARE,
    DEFAULT_DOWN_PCT,
    DEFAULT_INSURANCE_PCT,
    DEFAULT_PROP_TAX_PCT,
    affordability_inputs,
    affordable_price,
    piti,
    required_price_change_pct,
)
from backend.calc.composite import DEFAULT_PCT_PER_SIGMA, compute_composite
from backend.calc.ratios import oer_to_dollar_rent
from backend.calc.regimes import REGIMES
from backend.calc.scenario import ScenarioBaseline
from backend.ingest.fred import SERIES

from ..db import engine, load_monthly_fact

router = APIRouter(prefix="/history", tags=["history"])

ALLOWED_SERIES = {
    "median_price", "median_income", "mortgage_rate_30y", "oer_index",
    "cs_hpi", "zhvi", "treasury_10y", "cpi", "real_dpi_per_capita",
}
REGIME_TOLERANCE = pd.Timedelta(days=35)


def _parse_date(label: str, value: str | None) -> pd.Timestamp | None:
    if value is None:
        return None
    try:
        return pd.Timestamp(value)
    except (ValueError, TypeError) as e:
        raise HTTPException(status_code=400, detail=f"invalid {label}: {e}") from e


def _records(df: pd.DataFrame) -> list[dict]:
    out = df.reset_index()
    out["obs_date"] = out["obs_date"].dt.strftime("%Y-%m-%d")
    return out.to_dict(orient="records")


def _require_data() -> pd.DataFrame:
    monthly = load_monthly_fact()
    if monthly.empty:
        raise HTTPException(status_code=503, detail="no monthly_fact data — run backfill")
    return monthly


@router.get("/composite")
def composite(
    start: str | None = Query("1980-01-01"),
    end: str | None = Query(None),
):
    comp = compute_composite(_require_data())
    if comp.empty:
        raise HTTPException(status_code=503, detail="composite history is empty")
    s = _parse_date("start", start)
    e = _parse_date("end", end)
    sliced = comp.loc[s:e] if (s is not None or e is not None) else comp
    return {"data": _records(sliced), "price_series": "MSPUS"}


@router.get("/affordability")
def affordability():
    """Price adjustment needed for PITI to meet the gross-income target."""
    inputs = affordability_inputs(_require_data())
    if inputs.empty:
        raise HTTPException(503, "No months with price, income, and mortgage rate")
    price = inputs["median_price"].to_numpy()
    income = inputs["median_income"].to_numpy()
    rate = inputs["mortgage_rate_30y"].to_numpy()
    affordable = affordable_price(income, rate)
    data = inputs.assign(
        affordable_price=affordable,
        affordable_price_30_pct=affordable_price(income, rate, 0.30),
        affordable_price_40_pct=affordable_price(income, rate, 0.40),
        monthly_payment=piti(price, rate),
        target_monthly_payment=income / 12 * AFFORDABILITY_PAYMENT_SHARE,
        payment_share_pct=piti(price, rate) / (income / 12) * 100,
        price_change_pct=(affordable / price - 1) * 100,
    )
    return {
        "target_pct": AFFORDABILITY_PAYMENT_SHARE * 100,
        "down_payment_pct": DEFAULT_DOWN_PCT * 100,
        "property_tax_pct": DEFAULT_PROP_TAX_PCT * 100,
        "insurance_pct": DEFAULT_INSURANCE_PCT * 100,
        "data": _records(data),
    }


@router.get("/bridge")
def bridge(start: str, end: str, metric: Literal["valuation", "affordability"] = "valuation"):
    """Attribute the score change by averaging each input's effect over all change orders."""
    start_date, end_date = _parse_date("start", start), _parse_date("end", end)
    monthly = _require_data()
    if start_date > end_date:
        raise HTTPException(422, "The start month must be on or before the end month")
    fields = AFFORDABILITY_FIELDS
    if metric == "affordability":
        available = affordability_inputs(monthly).index

        def score(price, income, rate):
            return float(required_price_change_pct(price, income, rate))
    else:
        available = compute_composite(monthly).index
        fields = (*fields, "oer_index")
        baseline = ScenarioBaseline.from_history(monthly)

        def score(price, income, rate, oer):
            return float(baseline.score(price, income, rate, oer)) * DEFAULT_PCT_PER_SIGMA

    if start_date not in available or end_date not in available:
        raise HTTPException(422, "Choose two months with complete inputs for this measure")
    starting = monthly.loc[start_date, list(fields)].to_numpy(dtype=float)
    ending = monthly.loc[end_date, list(fields)].to_numpy(dtype=float)
    mask_end = (1 << len(fields)) - 1
    scores = {}
    for mask in range(mask_end + 1):
        values = [ending[i] if mask & (1 << i) else starting[i] for i in range(len(fields))]
        scores[mask] = score(*values)

    contributions = dict.fromkeys(fields, 0.0)
    orders = list(permutations(range(len(fields))))
    for order in orders:
        mask = 0
        for i in order:
            next_mask = mask | (1 << i)
            contributions[fields[i]] += (scores[next_mask] - scores[mask]) / len(orders)
            mask = next_mask

    return {
        "start_date": start_date.date().isoformat(),
        "end_date": end_date.date().isoformat(),
        "start_score": scores[0],
        "end_score": scores[mask_end],
        "inputs": [
            {
                "name": field,
                "start": float(starting[i]),
                "end": float(ending[i]),
                "contribution": contributions[field],
            }
            for i, field in enumerate(fields)
        ],
    }


@router.get("/series")
def series(
    name: str = Query(..., description="series column from monthly_fact"),
    start: str | None = Query("1980-01-01"),
    end: str | None = Query(None),
):
    if name not in ALLOWED_SERIES:
        raise HTTPException(status_code=404, detail=f"unknown series '{name}'")
    monthly = _require_data()
    s = _parse_date("start", start)
    e = _parse_date("end", end)
    df = monthly[[name]].loc[s:e] if (s is not None or e is not None) else monthly[[name]]
    return {"data": _records(df)}


@router.get("/observations")
def observations():
    """Original FRED observations, before monthly resampling or income estimates."""
    data = {series_id: [] for series_id in SERIES}
    with engine().connect() as conn:
        rows = conn.execute(text("""
            SELECT series_id, obs_date, value
            FROM observation
            WHERE series_id = ANY(:series_ids) AND value IS NOT NULL
            ORDER BY series_id, obs_date
        """), {"series_ids": list(SERIES)})
        for series_id, obs_date, value in rows:
            data[series_id].append({"obs_date": obs_date.isoformat(), "value": value})
    return {"series": data}


@router.get("/kpi")
def kpi():
    monthly = _require_data()
    comp = compute_composite(monthly)
    if comp.empty:
        raise HTTPException(status_code=503, detail="composite history is empty")
    last_date = comp.index[-1]
    last = comp.iloc[-1]
    last_m = monthly.loc[last_date]

    monthly_rent = float(oer_to_dollar_rent(monthly["oer_index"].dropna()).loc[last_date])
    return {
        "obs_date": last_date.strftime("%Y-%m-%d"),
        "price_series": "MSPUS",
        "overvaluation_pct": float(last["overvaluation_pct"]),
        "percentile_rank": float(last["percentile_rank"]),
        "price_to_income": float(last_m["median_price"] / last_m["median_income"]),
        "price_to_rent": float(last_m["median_price"] / (monthly_rent * 12.0)),
        "mortgage_rate_30y": float(last_m["mortgage_rate_30y"]),
    }


@router.get("/regimes")
def regimes():
    monthly = _require_data()
    comp = compute_composite(monthly)
    if comp.empty:
        raise HTTPException(status_code=503, detail="composite history is empty")
    out = []
    for r in REGIMES:
        ts = pd.Timestamp(r.obs_date)
        idx_pos = comp.index.get_indexer([ts], method="nearest", tolerance=REGIME_TOLERANCE)[0]
        if idx_pos == -1:
            out.append({"name": r.name, "obs_date": r.obs_date, "missing": True})
            continue
        idx = comp.index[idx_pos]
        row = comp.loc[idx]
        m = monthly.loc[idx]
        out.append({
            "name": r.name,
            "obs_date": idx.strftime("%Y-%m-%d"),
            "overvaluation_pct": float(row["overvaluation_pct"]),
            "percentile_rank": float(row["percentile_rank"]),
            "median_price": float(m["median_price"]),
            "mortgage_rate_30y": float(m["mortgage_rate_30y"]),
            "median_income": float(m["median_income"]),
        })
    return {"regimes": out}
