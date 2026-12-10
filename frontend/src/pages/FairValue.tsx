import { useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { api, type FairValueResponse, type FairValueSolveFor } from "../lib/api";

import { readScenarioLink, scenarioFragment } from "../lib/scenarioLink";
import FairValueProjection from "../charts/FairValueProjection";

const EQUILIBRIUM_MESSAGES = {
  same_growth: "The affordability gap stays constant because prices and income grow at the same rate.",
  moving_away: "The projected home price moves farther from the affordable price.",
  beyond_horizon: "The projected home price meets the affordable price beyond the 50-year forecast.",
};

type Field = FairValueSolveFor;

const FIELD_LABELS: Record<Field, string> = {
  rate: "Mortgage rate (%)",
  price_growth: "Annual home price growth (%)",
  years: "Years to the 33% payment target",
};

const FIELD_PLACEHOLDERS: Record<Field, string> = {
  rate: "e.g. 6.50",
  price_growth: "e.g. 3.0",
  years: "e.g. 7",
};

function parseField(s: string): number | null {
  const t = s.trim();
  if (t === "") return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

function formatField(field: Field, value: number): string {
  if (field === "years") return value.toFixed(1);
  return value.toFixed(2);
}

export default function FairValue() {
  const [shared] = useState(() => readScenarioLink(window.location.hash));
  const [shareLink, setShareLink] = useState("");
  const [enteredRate, setRate] = useState<string | null>(shared.rate ?? null);
  const [priceGrowth, setPriceGrowth] = useState(shared.price_growth ?? "0");
  const { data: history } = useQuery({ queryKey: ["housing-affordability"], queryFn: api.affordability });
  const rate = enteredRate ?? history?.data.at(-1)?.mortgage_rate_30y.toFixed(2) ?? "";
  const [years, setYears] = useState(shared.years ?? "");
  const [incomeGrowth, setIncomeGrowth] = useState(shared.income_growth ?? "3.0");
  const [result, setResult] = useState<FairValueResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const revision = useRef(0);

  const values: Record<Field, number | null> = {
    rate: parseField(rate),
    price_growth: parseField(priceGrowth),
    years: parseField(years),
  };
  const giValid = parseField(incomeGrowth) !== null;

  function canSolveFor(target: Field): boolean {
    if (!giValid) return false;
    return (["rate", "price_growth", "years"] as Field[])
      .filter((f) => f !== target)
      .every((f) => values[f] !== null);
  }

  const mutation = useMutation({
    mutationFn: ({ solveFor }: { solveFor: Field; revision: number }) =>
      api.fairValue({
        rate: solveFor === "rate" ? null : values.rate,
        price_growth: solveFor === "price_growth" ? null : values.price_growth,
        years: solveFor === "years" ? null : values.years,
        income_growth: parseField(incomeGrowth)!,
        solve_for: solveFor,
      }),
    onSuccess: (data, request) => {
      if (request.revision !== revision.current) return;
      const { solveFor } = request;
      setResult(data);
      setError(null);
      const solved = data[solveFor];
      const formatted = solved === null ? "" : formatField(solveFor, solved);
      if (solveFor === "rate") setRate(formatted);
      else if (solveFor === "price_growth") setPriceGrowth(formatted);
      else setYears(formatted);
    },
    onError: (err: Error, request) => {
      if (request.revision === revision.current) setError(err.message);
    },
  });

  function update(setValue: (value: string) => void, value: string) {
    revision.current += 1;
    setValue(value);
    setResult(null);
    setError(null);
    setShareLink("");
  }

  const setters: Record<Field, (s: string) => void> = {
    rate: setRate,
    price_growth: setPriceGrowth,
    years: setYears,
  };
  const rawValues: Record<Field, string> = {
    rate,
    price_growth: priceGrowth,
    years,
  };

  return (
    <div className="layout-2col">
      <aside>
        <div className="chart-card">
          <h2>How it works</h2>
          <p className="muted">
            The solver finds the input that makes the projected home price equal the affordable price at year y. Fill in any two of mortgage rate, price
            growth, and years to the payment target; click <strong>Solve</strong> next to the third
            to back out its value. With all three filled, every field gets a Solve button so
            you can recompute any one.
          </p>
          <p className="muted">
            The target is a housing payment equal to 33% of gross household income.
            The scenario compounds home prices and income and holds the mortgage rate fixed.
          </p>
        </div>
      </aside>
      <section>
        <div className="chart-card">
          <h2>Housing affordability solver</h2>

          <div className="bridge-controls" aria-label="Scenario presets">
            {[
              { label: "Flat prices", price: "0", income: "3" },
              { label: "Prices and income grow 3%", price: "3", income: "3" },
              { label: "Prices fall 3%", price: "-3", income: "3" },
            ].map((preset) => (
              <button type="button" key={preset.label} onClick={() => {
                update(setPriceGrowth, preset.price);
                setIncomeGrowth(preset.income);
              }}>{preset.label}</button>
            ))}
          </div>
          <div className="fv-form">
            <div className="fv-row">
              <label htmlFor="fv-income">Income growth (% per yr, required)</label>
              <input
                id="fv-income"
                type="number"
                step="0.1"
                value={incomeGrowth}
                onChange={(e) => update(setIncomeGrowth, e.target.value)}
                placeholder="3.0"
              />
              <div className="fv-solve-slot" />
            </div>

            {(["rate", "price_growth", "years"] as Field[]).map((f) => (
              <div className="fv-row" key={f}>
                <label htmlFor={`fv-${f}`}>{FIELD_LABELS[f]}</label>
                <input
                  id={`fv-${f}`}
                  type="number"
                  step={f === "years" ? "0.5" : "0.1"}
                  value={rawValues[f]}
                  onChange={(e) => update(setters[f], e.target.value)}
                  placeholder={FIELD_PLACEHOLDERS[f]}
                />
                <div className="fv-solve-slot">
                  {canSolveFor(f) && (
                    <button
                      type="button"
                      className="fv-solve-btn"
                      onClick={() => {
                        setResult(null);
                        setError(null);
                        mutation.mutate({ solveFor: f, revision: ++revision.current });
                      }}
                      disabled={mutation.isPending}
                    >
                      {mutation.isPending && mutation.variables?.solveFor === f ? "Solving…" : "Solve"}
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>

          <div className="no-print">
            <button type="button" onClick={() => {
              const fragment = scenarioFragment({ rate, price_growth: priceGrowth, years, income_growth: incomeGrowth });
              setShareLink(window.location.origin + window.location.pathname + fragment);
            }}>Create scenario link</button>
            {shareLink && <p><label>Scenario link <input readOnly value={shareLink} onFocus={(event) => event.currentTarget.select()} /></label>
              {" "}The link contains these scenario assumptions and uses the latest national baseline when opened.
            </p>}
          </div>
          {error && <div role="alert" className="fv-error">Error: {error}</div>}
          {result?.no_equilibrium_reason && (
            <p role="status">
              <strong>No match to the payment target within 50 years.</strong>{" "}
              {EQUILIBRIUM_MESSAGES[result.no_equilibrium_reason]}
            </p>
          )}

          <div className="fv-readout">
            {result && <p className="muted">Results at year {Number(result.readout_year.toFixed(2))}</p>}
            <div className="fv-readout-row">
              <span className="muted">Implied PTI (PITI / income)</span>
              <strong>
                {result ? `${(result.implied_pti * 100).toFixed(1)}%` : "—"}
              </strong>
            </div>
            <div className="fv-readout-row">
              <span className="muted">Price adjustment needed at year y</span>
              <strong>{result ? `${result.price_change_pct.toFixed(2)}%` : "—"}</strong>
            </div>
            {result && (
              <>
                <div className="fv-readout-row">
                  <span className="muted">Affordable price at year y</span>
                  <strong>${Math.round(result.future_affordable_price).toLocaleString()}</strong>
                </div>
                <div className="fv-readout-row">
                  <span className="muted">New-home sale price at year y</span>
                  <strong>${Math.round(result.future_price).toLocaleString()}</strong>
                </div>
                <div className="fv-readout-row">
                  <span className="muted">Annual household income at year y</span>
                  <strong>${Math.round(result.future_income).toLocaleString()}</strong>
                </div>
              </>
            )}
          </div>
        </div>
        {result && <FairValueProjection result={result} />}
      </section>
    </div>
  );
}
