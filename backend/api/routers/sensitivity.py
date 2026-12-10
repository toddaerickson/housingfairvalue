"""Sensitivity tab endpoints: heatmap, tornado, breakpoints, monte carlo, years-to-FV."""

from __future__ import annotations

import math
from typing import Literal

import numpy as np
from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel, Field

from backend.calc.affordability import (
    AFFORDABILITY_FIELDS,
    AFFORDABILITY_PAYMENT_SHARE,
    affordability_inputs,
    affordable_price,
    piti,
    required_price_change_pct,
)

from ..db import load_monthly_fact
from ..limiter import limiter

router = APIRouter(prefix="/sensitivity", tags=["sensitivity"])


def _latest():
    inputs = affordability_inputs(load_monthly_fact())
    if inputs.empty:
        raise HTTPException(status_code=503, detail="No months with price, income, and mortgage rate")
    last = inputs.iloc[-1]
    return last.name, tuple(float(last[field]) for field in AFFORDABILITY_FIELDS)


@router.get("/heatmap")
def heatmap(
    rate_min: float = Query(4.0, ge=0.5, le=20.0),
    rate_max: float = Query(9.0, ge=0.5, le=20.0),
    rate_step: float = Query(0.25, gt=0, le=2.0),
    dti_min: float = Query(20.0, ge=5.0, le=60.0),
    dti_max: float = Query(36.0, ge=5.0, le=60.0),
    dti_step: float = Query(2.0, gt=0, le=10.0),
):
    if rate_max <= rate_min or dti_max <= dti_min:
        raise HTTPException(status_code=400, detail="max must exceed min")

    last_date, (current_price, annual_income, current_rate) = _latest()
    rates = np.arange(rate_min, rate_max + rate_step / 2, rate_step)
    dtis = np.arange(dti_min, dti_max + dti_step / 2, dti_step)
    target = AFFORDABILITY_PAYMENT_SHARE * 100
    if dti_min <= target <= dti_max and not np.isclose(dtis, target, rtol=0).any():
        dtis = np.sort(np.append(dtis, target))

    rows = []
    for d in dtis:
        for r in rates:
            implied_price = float(affordable_price(annual_income, r, d / 100))
            pct_dev = (implied_price - current_price) / current_price * 100.0
            rows.append({
                "rate_pct": float(r),
                "dti_pct": float(d),
                "implied_price": float(implied_price),
                "pct_deviation_from_current": float(pct_dev),
            })
    return {
        "obs_date": last_date.date().isoformat(),
        "affordability_payment_pct": target,
        "current": {
            "rate_pct": current_rate,
            "median_price": current_price,
        },
        "cells": rows,
    }


@router.get("/tornado")
def tornado():
    """Recalculate the required price adjustment for each preset input shock."""
    last_date, values = _latest()
    base_pct = float(required_price_change_pct(*values))
    shocks = [(10.0, "percent"), (5.0, "percent"), (1.0, "percentage_points")]

    bars = []
    for i, (name, (size, unit)) in enumerate(zip(AFFORDABILITY_FIELDS, shocks, strict=True)):
        up, down = list(values), list(values)
        delta = size if unit == "percentage_points" else values[i] * size / 100
        up[i] += delta
        down[i] -= delta
        if name == "mortgage_rate_30y":
            down[i] = max(0.0, down[i])
        pct_up = float(required_price_change_pct(*up))
        pct_down = float(required_price_change_pct(*down))
        bars.append({
            "input": name,
            "delta": delta,
            "shock_size": size,
            "shock_unit": unit,
            "down_delta": values[i] - down[i],
            "price_change_up_pct": pct_up,
            "price_change_down_pct": pct_down,
            "abs_effect": abs(pct_up - base_pct) + abs(pct_down - base_pct),
        })
    bars.sort(key=lambda b: b["abs_effect"], reverse=True)
    return {"obs_date": last_date.date().isoformat(), "base_price_change_pct": base_pct, "bars": bars}


def _bisect_to_zero(f, lo: float, hi: float, tol: float = 1e-3, max_iter: int = 50) -> float | None:
    """Solve for zero within a sign-changing interval or at an endpoint."""
    f_lo, f_hi = f(lo), f(hi)
    if abs(f_lo) <= tol:
        return lo
    if abs(f_hi) <= tol:
        return hi
    if (f_lo < 0) == (f_hi < 0):
        return None
    for _ in range(max_iter):
        mid = (lo + hi) / 2
        f_mid = f(mid)
        if abs(f_mid) <= tol:
            return mid
        if (f_lo < 0) == (f_mid < 0):
            lo, f_lo = mid, f_mid
        else:
            hi = mid
    return None


@router.get("/breakpoints")
@limiter.limit("10/minute")
def breakpoints(request: Request):
    """Mortgage rate, income, and price adjustment that meet the 33% target."""
    last_date, (price, income, rate) = _latest()
    def rate_gap(candidate: float) -> float:
        return float(piti(price, candidate)) * 12 / income - AFFORDABILITY_PAYMENT_SHARE

    return {
        "obs_date": last_date.date().isoformat(),
        "affordability_payment_pct": AFFORDABILITY_PAYMENT_SHARE * 100,
        "affordable_price": float(affordable_price(income, rate)),
        "rate_to_neutralize_pct": _bisect_to_zero(rate_gap, 0, 30, tol=1e-8),
        "income_to_neutralize_usd": float(piti(price, rate)) * 12 / AFFORDABILITY_PAYMENT_SHARE,
        "price_change_pct": float(required_price_change_pct(price, income, rate)),
    }


@router.get("/years-to-fv")
def years_to_fv(
    threshold_pct: float = Query(0.0, ge=0, le=20),
    horizon_years: int = Query(30, ge=1, le=50),
):
    """First year prices are affordable, with an optional price-shortfall tolerance."""
    last_date, (price, income, rate) = _latest()
    base_pct = float(required_price_change_pct(price, income, rate))

    def years(price_g: float, income_g: float) -> int | None:
        for year in range(horizon_years + 1):
            price_y = price * (1 + price_g / 100) ** year
            income_y = income * (1 + income_g / 100) ** year
            if required_price_change_pct(price_y, income_y, rate) >= -threshold_pct:
                return year
        return None

    grid = [
        {"price_growth_pct": pg, "income_growth_pct": ig, "years": years(pg, ig)}
        for pg in (-3.0, 0.0, 3.0)
        for ig in (2.0, 3.0, 4.0)
    ]
    return {"obs_date": last_date.date().isoformat(), "base_price_change_pct": base_pct, "grid": grid}


@router.post("/montecarlo")
@limiter.limit("5/minute")
def montecarlo(
    request: Request,
    n_paths: int = Query(5000, ge=100, le=20000),
    horizon_years: int = Query(15, ge=1, le=30),
    seed: int = Query(42, ge=0, le=2**32 - 1),
    price_growth: float = Query(0.0, ge=-20, le=20),
    income_growth: float = Query(3.0, ge=-20, le=20),
    long_run_rate: float = Query(6.0, ge=0, le=30),
    rho_price_rate: float = Query(-0.4, ge=-0.99, le=0.99),
    sigma_price: float = Query(3.0, gt=0, le=15.0),
    sigma_rate: float = Query(1.0, gt=0, le=5.0),
):
    """Monte Carlo distribution of the first year the price is affordable.

    rate: AR(1) around the specified long-run mean (autoregression coefficient 0.7).
    income growth: normal with the specified mean and 1.5 pp deviation i.i.d.
    price growth and rate innovation drawn from a bivariate normal with
    correlation `rho_price_rate` so the documented coupling is exact (rather
    than the accidental ratio-of-variances behavior of the prior version).
    Right-censored paths report `None` years; the median/percentiles are
    computed only over paths that actually reach the payment target.
    """
    last_date, (p0, i0, r0) = _latest()
    base_pct = float(required_price_change_pct(p0, i0, r0))
    rng = np.random.default_rng(seed)

    cov = np.array([[sigma_rate ** 2, rho_price_rate * sigma_rate * sigma_price],
                    [rho_price_rate * sigma_rate * sigma_price, sigma_price ** 2]])
    innov = rng.multivariate_normal(mean=[0.0, 0.0], cov=cov, size=(n_paths, horizon_years))
    rate_innov = innov[..., 0]
    price_g = price_growth + innov[..., 1]
    income_g = rng.normal(income_growth, 1.5, size=(n_paths, horizon_years))

    rate = np.full(n_paths, r0)
    price = np.full(n_paths, p0)
    income = np.full(n_paths, i0)
    years_to = np.full(n_paths, 0.0 if base_pct >= 0 else np.nan)
    for t in range(horizon_years):
        rate = np.clip(0.7 * rate + 0.3 * long_run_rate + rate_innov[:, t], 0.0, 30.0)
        price *= 1 + np.maximum(price_g[:, t], -99.0) / 100
        income *= 1 + np.maximum(income_g[:, t], -99.0) / 100
        hit = (price <= affordable_price(income, rate)) & np.isnan(years_to)
        years_to[hit] = t + 1

    valid = years_to[~np.isnan(years_to)]
    first_year = 0 if base_pct >= 0 else 1
    histogram = np.histogram(valid, bins=range(first_year, horizon_years + 2))[0].tolist()

    return {
        "obs_date": last_date.date().isoformat(),
        "base_price_change_pct": base_pct,
        "n_paths": n_paths,
        "horizon_years": horizon_years,
        "share_reaching_fv": float(valid.size / n_paths),
        "median_years": float(np.median(valid)) if valid.size else None,
        "p10_years": float(np.percentile(valid, 10)) if valid.size else None,
        "p90_years": float(np.percentile(valid, 90)) if valid.size else None,
        "histogram_years": list(range(first_year, horizon_years + 1)),
        "histogram_counts": histogram,
        "censored_count": int(np.isnan(years_to).sum()),
    }


MAX_FORECAST_YEARS = 50


class FairValueRequest(BaseModel):
    rate: float | None = Field(None, ge=0, le=30, description="30-yr mortgage rate %, e.g., 6.5")
    price_growth: float | None = Field(None, ge=-99, le=100, description="annual home price growth %")
    years: float | None = Field(None, ge=0, le=MAX_FORECAST_YEARS, description="years to equilibrium")
    income_growth: float = Field(..., ge=-99, le=100, description="annual income growth %, required")
    solve_for: Literal["rate", "price_growth", "years"] | None = Field(None)


@router.post("/fair-value")
def fair_value(req: FairValueRequest):
    """Solve for the price path reaching the 33% housing-payment target."""
    last_date, (p0, i0, _) = _latest()

    def projected_levels(price_growth, years):
        price = p0 * (1 + price_growth / 100) ** years
        income = i0 * (1 + req.income_growth / 100) ** years
        return price, income

    def price_gap_at(rate: float, growth: float, years: float) -> float:
        price, income = projected_levels(growth, years)
        return float(required_price_change_pct(price, income, rate))

    no_equilibrium_reason = None
    if req.solve_for == "years":
        if req.rate is None or req.price_growth is None:
            raise HTTPException(400, "solving years requires rate and price_growth")
        rate_f, gp_f = req.rate, req.price_growth
        starting_ratio = float(affordable_price(i0, rate_f)) / p0
        relative_growth = math.log1p(gp_f / 100) - math.log1p(req.income_growth / 100)
        if math.isclose(starting_ratio, 1.0, abs_tol=1e-10):
            y_f = 0.0
        elif relative_growth == 0:
            y_f = None
            no_equilibrium_reason = "same_growth"
        else:
            crossing = math.log(starting_ratio) / relative_growth
            y_f = crossing if 0 <= crossing <= MAX_FORECAST_YEARS else None
            if y_f is None:
                no_equilibrium_reason = "moving_away" if crossing < 0 else "beyond_horizon"
    elif req.solve_for is None:
        if req.rate is None or req.price_growth is None or req.years is None:
            raise HTTPException(
                400,
                "without solve_for, all of rate/price_growth/years must be set",
            )
        rate_f, gp_f, y_f = req.rate, req.price_growth, req.years
    else:
        bounds = {
            "rate": (0.0, 30.0),
            "price_growth": (-99.0, 100.0),
        }
        lo, hi = bounds[req.solve_for]

        if req.solve_for == "rate":
            if req.price_growth is None or req.years is None:
                raise HTTPException(400, "solving rate requires price_growth and years")
            gp_in, y_in = req.price_growth, req.years
            f = lambda r: price_gap_at(r, gp_in, y_in)  # noqa: E731
        else:
            if req.rate is None or req.years is None:
                raise HTTPException(400, "solving price_growth requires rate and years")
            r_in, y_in = req.rate, req.years
            f = lambda g: price_gap_at(r_in, g, y_in)  # noqa: E731
        if abs(f(lo)) <= 1e-3 and abs(f(hi)) <= 1e-3 and math.isclose(
            f(lo), f(hi), abs_tol=1e-10,
        ):
            raise HTTPException(422, f"{req.solve_for} is not uniquely determined")
        result = _bisect_to_zero(f, lo, hi)
        if result is None:
            raise HTTPException(
                422,
                f"no solution for {req.solve_for} in [{lo}, {hi}] — "
                "the home price and affordable price do not meet across this range",
            )

        rate_f = req.rate if req.solve_for != "rate" else result
        gp_f = req.price_growth if req.solve_for != "price_growth" else result
        y_f = req.years if req.solve_for != "years" else result

    horizon = MAX_FORECAST_YEARS if y_f is None else max(10, math.ceil(y_f))
    readout_year = horizon if y_f is None else y_f
    p_y_out, i_y_out = projected_levels(gp_f, readout_year)
    sample_years = np.arange(horizon + 1, dtype=float)
    if y_f is not None:
        sample_years = np.union1d(sample_years, [y_f])
    prices, incomes = projected_levels(gp_f, sample_years)
    affordable_prices = affordable_price(incomes, rate_f)
    piti_monthly = float(piti(np.array([p_y_out]), np.array([rate_f]))[0])
    pti_y = piti_monthly * 12.0 / i_y_out
    price_gap = price_gap_at(rate_f, gp_f, readout_year)

    return {
        "obs_date": last_date.date().isoformat(),
        "rate": rate_f,
        "price_growth": gp_f,
        "years": y_f,
        "readout_year": readout_year,
        "no_equilibrium_reason": no_equilibrium_reason,
        "affordability_payment_pct": AFFORDABILITY_PAYMENT_SHARE * 100,
        "projection": [
            {"year": float(year), "home_price": float(price), "affordable_price": float(affordable)}
            for year, price, affordable in zip(sample_years, prices, affordable_prices, strict=True)
        ],
        "income_growth": req.income_growth,
        "implied_pti": pti_y,
        "price_change_pct": price_gap,
        "future_affordable_price": float(affordable_price(i_y_out, rate_f)),
        "future_price": p_y_out,
        "future_income": i_y_out,
    }
