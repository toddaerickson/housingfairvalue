"""API smoke tests using FastAPI's TestClient.

Mocks `load_monthly_fact` so we don't depend on a live DB. Verifies the
empty-data path returns 503 cleanly (rather than the prior unhandled 500
from `compute_composite` / `iloc[-1]`).
"""

from __future__ import annotations

import numpy as np
import pandas as pd
import pytest

pytest.importorskip("fastapi")
from fastapi.testclient import TestClient  # noqa: E402

from backend.api import main  # noqa: E402
from backend.api.routers import history, sensitivity  # noqa: E402


@pytest.fixture
def client() -> TestClient:
    return TestClient(main.app)


def _patch_loader(monkeypatch, df: pd.DataFrame) -> None:
    monkeypatch.setattr(history, "load_monthly_fact", lambda: df)
    monkeypatch.setattr(sensitivity, "load_monthly_fact", lambda: df)


@pytest.fixture
def empty_data(monkeypatch) -> None:
    empty = pd.DataFrame(
        columns=[
            "median_price", "median_income", "mortgage_rate_30y", "oer_index",
            "cs_hpi", "zhvi", "treasury_10y", "cpi", "real_dpi_per_capita",
        ],
        index=pd.DatetimeIndex([], name="obs_date"),
    )
    _patch_loader(monkeypatch, empty)


@pytest.fixture
def sample_data(monkeypatch) -> None:
    idx = pd.date_range("1995-01-31", "2024-12-31", freq="ME")
    n = len(idx)
    df = pd.DataFrame({
        "median_price":      np.linspace(100_000, 400_000, n),
        "median_income":     np.full(n, 60_000.0),
        "mortgage_rate_30y": np.full(n, 6.0),
        "oer_index":         np.full(n, 100.0),
        "cs_hpi":            np.full(n, 100.0),
        "zhvi":              np.full(n, 100_000.0),
        "treasury_10y":      np.full(n, 4.0),
        "cpi":               np.full(n, 250.0),
        "real_dpi_per_capita": np.full(n, 50_000.0),
    }, index=idx).rename_axis("obs_date")
    _patch_loader(monkeypatch, df)


def test_health_does_not_touch_db(client: TestClient) -> None:
    r = client.get("/health")
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "ok"
    assert "git_sha" in body  # populated from GIT_SHA build arg; "unknown" in tests


def test_history_composite_empty_returns_503(client: TestClient, empty_data) -> None:
    r = client.get("/history/composite")
    assert r.status_code == 503


def test_history_kpi_empty_returns_503(client: TestClient, empty_data) -> None:
    r = client.get("/history/kpi")
    assert r.status_code == 503


def test_history_series_unknown_name_returns_404(client: TestClient, sample_data) -> None:
    r = client.get("/history/series", params={"name": "definitely_not_a_column"})
    assert r.status_code == 404
    assert "available" not in r.json().get("detail", "")


def test_history_composite_with_data(client: TestClient, sample_data) -> None:
    r = client.get("/history/composite")
    assert r.status_code == 200
    body = r.json()
    assert len(body["data"]) > 0
    assert {"obs_date", "composite_z", "overvaluation_pct", "percentile_rank"}.issubset(
        body["data"][0].keys()
    )


def test_history_kpi_with_data(client: TestClient, sample_data) -> None:
    r = client.get("/history/kpi")
    assert r.status_code == 200
    body = r.json()
    for k in ("overvaluation_pct", "percentile_rank", "price_to_income",
              "price_to_rent", "mortgage_rate_30y"):
        assert k in body
    assert body["price_to_rent"] > 0


def test_sensitivity_heatmap_empty_returns_503(client: TestClient, empty_data) -> None:
    r = client.get("/sensitivity/heatmap")
    assert r.status_code == 503


def test_sensitivity_heatmap_with_data(client: TestClient, sample_data) -> None:
    r = client.get("/sensitivity/heatmap", params={"rate_min": 4, "rate_max": 6, "rate_step": 1})
    assert r.status_code == 200
    body = r.json()
    assert "cells" in body and len(body["cells"]) > 0


@pytest.fixture
def stale_tail_data(monkeypatch) -> None:
    """sample_data + extra months with NaN median_income.

    Mirrors production: MEHOINUSA646N is annual and lags the monthly grid by
    ~1 year, so the tail of monthly_fact carries fresh rates with stale
    income/price. The latest row driving composite_z.iloc[-1] is the last
    *complete* row, not the last row of monthly_fact.
    """
    idx = pd.date_range("1995-01-31", "2024-12-31", freq="ME")
    n = len(idx)
    body = pd.DataFrame({
        "median_price":      np.linspace(100_000, 400_000, n),
        "median_income":     np.full(n, 60_000.0),
        "mortgage_rate_30y": np.full(n, 6.0),
        "oer_index":         np.full(n, 100.0),
        "cs_hpi":            np.full(n, 100.0),
        "zhvi":              np.full(n, 100_000.0),
        "treasury_10y":      np.full(n, 4.0),
        "cpi":               np.full(n, 250.0),
        "real_dpi_per_capita": np.full(n, 50_000.0),
    }, index=idx).rename_axis("obs_date")
    tail_idx = pd.date_range("2025-01-31", periods=18, freq="ME")
    tail = pd.DataFrame({
        "median_price":      np.nan,
        "median_income":     np.nan,
        "mortgage_rate_30y": np.linspace(6.5, 7.5, 18),
        "oer_index":         np.linspace(105.0, 115.0, 18),
        "cs_hpi":            np.linspace(105.0, 115.0, 18),
        "zhvi":              np.linspace(105_000.0, 115_000.0, 18),
        "treasury_10y":      np.linspace(4.0, 4.5, 18),
        "cpi":               np.linspace(250.0, 270.0, 18),
        "real_dpi_per_capita": np.linspace(50_000.0, 52_000.0, 18),
    }, index=tail_idx).rename_axis("obs_date")
    _patch_loader(monkeypatch, pd.concat([body, tail]))


def test_sensitivity_breakpoints_with_stale_tail(client: TestClient, stale_tail_data) -> None:
    """Regression: perturbations must hit the last *complete* row, not the last
    row of monthly_fact (which the lenses drop for missing income/price)."""
    r = client.get("/sensitivity/breakpoints")
    assert r.status_code == 200
    body = r.json()
    assert body["affordability_payment_pct"] == 33
    assert body["price_change_pct"] < 0
    neutralizers = (
        body["rate_to_neutralize_pct"],
        body["income_to_neutralize_usd"],
        body["price_change_pct"],
    )
    assert any(v is not None for v in neutralizers), neutralizers


def test_sensitivity_tornado_with_stale_tail(client: TestClient, stale_tail_data) -> None:
    """Regression: every tornado bar must register a non-zero abs_effect when
    the tail has stale income/price. If perturbation hit the stale row,
    abs_effect collapses to 0 for every input."""
    r = client.get("/sensitivity/tornado")
    assert r.status_code == 200
    body = r.json()
    assert any(b["abs_effect"] > 0 for b in body["bars"]), body["bars"]


def test_history_composite_invalid_date_returns_400(client: TestClient, sample_data) -> None:
    r = client.get("/history/composite", params={"start": "not-a-date"})
    assert r.status_code == 400


def test_solver_replays_observed_affordability(client: TestClient, stale_tail_data) -> None:
    latest = client.get("/history/affordability").json()["data"][-1]
    result = client.post("/sensitivity/fair-value", json={
        "rate": latest["mortgage_rate_30y"], "years": 0,
        "price_growth": 0, "income_growth": 3,
    })
    assert result.status_code == 200
    assert result.json()["price_change_pct"] == pytest.approx(latest["price_change_pct"])


@pytest.mark.parametrize("invalid", [{"income_growth": -101}, {"years": -5}, {"rate": -1}])
def test_solver_rejects_invalid_inputs(client: TestClient, invalid: dict) -> None:
    result = client.post("/sensitivity/fair-value", json={
        "rate": 6, "years": 7.5, "price_growth": 0, "income_growth": 3,
    } | invalid)
    assert result.status_code == 422


def test_solver_finds_price_growth_at_payment_target(
    client: TestClient, monkeypatch, monthly_fact,
) -> None:
    _patch_loader(monkeypatch, monthly_fact)
    response = client.post("/sensitivity/fair-value", json={
        "rate": 6, "years": 7, "income_growth": 3, "solve_for": "price_growth",
    })
    assert response.status_code == 200
    result = response.json()
    assert abs(result["price_change_pct"]) <= 0.001
    assert result["future_price"] == pytest.approx(
        393_300 * (1 + result["price_growth"] / 100) ** 7,
    )


def test_root_at_either_boundary() -> None:
    assert sensitivity._bisect_to_zero(lambda x: x - 1, 1, 10) == 1
    assert sensitivity._bisect_to_zero(lambda x: x - 10, 1, 10) == 10
    assert sensitivity._bisect_to_zero(lambda x: x + 1, 1, 10) is None


def test_simulation_counts_sampled_paths(client: TestClient, stale_tail_data) -> None:
    response = client.post("/sensitivity/montecarlo", params={"n_paths": 100})
    assert response.status_code == 200
    result = response.json()
    hits = sum(result["histogram_counts"])
    assert hits + result["censored_count"] == 100
    assert result["share_reaching_fv"] == hits / 100


def test_solver_rejects_nonfinite_json_number(client: TestClient) -> None:
    result = client.post(
        "/sensitivity/fair-value",
        content='{"rate": 1e999, "years": 7, "price_growth": 0, "income_growth": 3}',
        headers={"Content-Type": "application/json"},
    )
    assert result.status_code == 422
    assert result.json()["detail"][0]["loc"][-1] == "rate"


def test_new_home_forecast_expands_quarterly_prices(
    client: TestClient, monkeypatch, monthly_fact,
) -> None:
    from backend.ingest.fred import PRICE_SERIES, SERIES, build_monthly_fact

    dates = pd.date_range("2026-01-01", periods=3, freq="QS")
    ancillary = monthly_fact.rename(columns={
        "median_income": "MEHOINUSA646N",
        "mortgage_rate_30y": "MORTGAGE30US",
        "oer_index": "CUSR0000SEHC",
        "cs_hpi": "CSUSHPINSA",
        "zhvi": "USAUCSFRCONDOSMSAMID",
        "treasury_10y": "DGS10",
        "cpi": "CPIAUCSL",
        "real_dpi_per_capita": "A229RX0",
    })
    raw = {key: ancillary[key].dropna() for key in SERIES if key != PRICE_SERIES}
    raw[PRICE_SERIES] = pd.Series([400_000.0, 420_000.0, 410_000.0], index=dates)
    fact = build_monthly_fact(raw)
    _patch_loader(monkeypatch, fact)

    history_response = client.get("/history/composite")
    assert history_response.status_code == 200
    payload = history_response.json()
    assert payload["price_series"] == "MSPUS"
    assert [point["obs_date"] for point in payload["data"]] == [
        "2026-01-31", "2026-02-28", "2026-03-31",
        "2026-04-30", "2026-05-31", "2026-06-30",
        "2026-07-31", "2026-08-31", "2026-09-30",
    ]
    scenario = client.post("/sensitivity/fair-value", json={
        "rate": 6, "years": 1, "price_growth": 5, "income_growth": 3,
    })
    assert scenario.status_code == 200
    assert scenario.json()["future_price"] == pytest.approx(430_500)


@pytest.mark.parametrize(("growth", "reason"), [
    (3, "same_growth"), (2, "moving_away"), (3.001, "beyond_horizon"),
])
def test_years_without_equilibrium_returns_projection(
    client: TestClient, monkeypatch, monthly_fact, growth, reason,
) -> None:
    from backend.calc.affordability import piti

    _patch_loader(monkeypatch, monthly_fact)
    response = client.post("/sensitivity/fair-value", json={
        "rate": 6, "price_growth": growth, "income_growth": 3, "solve_for": "years",
    })
    assert response.status_code == 200
    data = response.json()
    assert data["no_equilibrium_reason"] == reason
    assert data["years"] is None
    assert data["readout_year"] == 50
    assert [point["year"] for point in data["projection"]] == list(range(51))
    assert data["projection"][0]["home_price"] == 393_300
    assert data["projection"][-1]["home_price"] == pytest.approx(data["future_price"])
    assert float(piti(data["projection"][-1]["affordable_price"], 6)) == pytest.approx(
        data["future_income"] / 12 * 0.33,
    )


def test_years_solver_includes_exact_crossing_in_projection(
    client: TestClient, monkeypatch, monthly_fact,
) -> None:
    _patch_loader(monkeypatch, monthly_fact)
    response = client.post("/sensitivity/fair-value", json={
        "rate": 6, "price_growth": 4, "income_growth": 3, "solve_for": "years",
    })
    assert response.status_code == 200
    data = response.json()
    assert 0 < data["years"] < 50
    assert data["no_equilibrium_reason"] is None
    assert data["price_change_pct"] == pytest.approx(0, abs=1e-10)
    crossing = next(point for point in data["projection"] if point["year"] == data["years"])
    assert crossing["home_price"] == pytest.approx(data["future_price"])


def test_valuation_bridge_reconciles_to_historical_scores(client, monkeypatch, monthly_fact):
    _patch_loader(monkeypatch, monthly_fact)
    start, end = "2025-09-30", "2026-09-30"
    response = client.get("/history/bridge", params={"start": start, "end": end})
    assert response.status_code == 200
    data = response.json()
    scores = {
        row["obs_date"]: row["overvaluation_pct"]
        for row in client.get("/history/composite").json()["data"]
    }
    assert data["start_score"] == pytest.approx(scores[start])
    assert data["end_score"] == pytest.approx(scores[end])
    assert sum(item["contribution"] for item in data["inputs"]) == pytest.approx(
        scores[end] - scores[start],
    )

    same = client.get("/history/bridge", params={"start": end, "end": end}).json()
    assert all(item["contribution"] == 0 for item in same["inputs"])
    assert client.get("/history/bridge", params={"start": end, "end": start}).status_code == 422


def test_valuation_bridge_assigns_a_single_change_to_its_input(client, monkeypatch, monthly_fact):
    frame = monthly_fact.copy()
    start, end = "2025-09-30", "2026-09-30"
    fields = ["median_price", "median_income", "mortgage_rate_30y", "oer_index"]
    frame.loc[end, fields] = frame.loc[start, fields]
    frame.loc[end, "mortgage_rate_30y"] += 1
    _patch_loader(monkeypatch, frame)
    data = client.get("/history/bridge", params={"start": start, "end": end}).json()
    effects = {item["name"]: item["contribution"] for item in data["inputs"]}
    assert effects["mortgage_rate_30y"] > 0
    assert all(effects[field] == 0 for field in fields if field != "mortgage_rate_30y")


def test_affordability_price_targets_33_percent_without_rent(client, monkeypatch):
    frame = pd.DataFrame({
        "median_price": [400_000.0, 400_000.0],
        "median_income": [96_000.0, 80_000.0],
        "mortgage_rate_30y": [6.5, 6.5],
    }, index=pd.to_datetime(["2026-01-31", "2026-02-28"])).rename_axis("obs_date")
    _patch_loader(monkeypatch, frame)
    response = client.get("/history/affordability")
    assert response.status_code == 200
    data = response.json()
    assert data["target_pct"] == 33
    first, second = data["data"]
    # Independently calculated monthly PITI at the observed $400,000 price.
    monthly_payment = 2555.95
    affordable = 400_000 * (96_000 / 12 * 0.33) / monthly_payment
    assert first["affordable_price"] == pytest.approx(affordable, abs=1)
    assert first["affordable_price_30_pct"] == pytest.approx(400_000 * 8000 * 0.30 / monthly_payment, abs=1)
    assert first["affordable_price_40_pct"] == pytest.approx(400_000 * 8000 * 0.40 / monthly_payment, abs=1)
    assert first["payment_share_pct"] == pytest.approx(monthly_payment / 8000 * 100, abs=0.001)
    assert first["price_change_pct"] > 0 > second["price_change_pct"]


def test_affordability_bridge_reconciles_without_rent(client, monkeypatch):
    start, end = "2026-01-31", "2026-02-28"
    frame = pd.DataFrame({
        "median_price": [400_000.0, 425_000.0],
        "median_income": [96_000.0, 100_000.0],
        "mortgage_rate_30y": [6.5, 6.0],
    }, index=pd.to_datetime([start, end])).rename_axis("obs_date")
    _patch_loader(monkeypatch, frame)
    response = client.get("/history/bridge", params={
        "start": start, "end": end, "metric": "affordability",
    })
    assert response.status_code == 200
    bridge = response.json()
    first, second = client.get("/history/affordability").json()["data"]
    assert bridge["start_score"] == pytest.approx(first["price_change_pct"])
    assert bridge["end_score"] == pytest.approx(second["price_change_pct"])
    drivers = {item["name"]: item["contribution"] for item in bridge["inputs"]}
    assert set(drivers) == set(frame.columns)
    assert drivers["median_price"] < 0
    assert drivers["median_income"] > 0
    assert drivers["mortgage_rate_30y"] > 0
    assert sum(drivers.values()) == pytest.approx(second["price_change_pct"] - first["price_change_pct"])


def test_sensitivity_uses_33_percent_target_without_rent(client, monkeypatch):
    frame = pd.DataFrame({
        "median_price": [400_000.0],
        "median_income": [96_000.0],
        "mortgage_rate_30y": [6.5],
    }, index=pd.to_datetime(["2026-01-31"])).rename_axis("obs_date")
    _patch_loader(monkeypatch, frame)
    history = client.get("/history/affordability").json()["data"][-1]
    breakpoints = client.get("/sensitivity/breakpoints").json()
    assert breakpoints["affordable_price"] == pytest.approx(history["affordable_price"])
    heatmap = client.get("/sensitivity/heatmap").json()
    cell = next(
        cell for cell in heatmap["cells"] if cell["rate_pct"] == 6.5 and cell["dti_pct"] == 33
    )
    assert cell["implied_price"] == pytest.approx(history["affordable_price"])
    tornado = client.get("/sensitivity/tornado").json()
    assert {bar["input"] for bar in tornado["bars"]} == set(frame.columns)
    assert tornado["base_price_change_pct"] == pytest.approx(history["price_change_pct"])
    assert all(row["years"] == 0 for row in client.get("/sensitivity/years-to-fv").json()["grid"])


def test_simulation_repeats_and_responds_to_price_assumptions(client, monkeypatch, monthly_fact):
    _patch_loader(monkeypatch, monthly_fact)
    options = {"seed": 42, "n_paths": 100, "horizon_years": 3}
    low = client.post("/sensitivity/montecarlo", params=options | {"price_growth": -20})
    repeat = client.post("/sensitivity/montecarlo", params=options | {"price_growth": -20})
    high = client.post("/sensitivity/montecarlo", params=options | {"price_growth": 20})
    assert low.status_code == repeat.status_code == high.status_code == 200
    assert low.json() == repeat.json()
    assert low.json()["share_reaching_fv"] > high.json()["share_reaching_fv"]
