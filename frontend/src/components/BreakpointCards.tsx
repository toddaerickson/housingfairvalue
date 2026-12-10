import { useQuery } from "@tanstack/react-query";
import { api, type BreakpointsResponse } from "../lib/api";

const usd0 = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});

type CardSpec = {
  label: string;
  format: (b: BreakpointsResponse) => string | null;
  tagline: (b: BreakpointsResponse) => string;
};

const CARDS: CardSpec[] = [
  {
    label: "Mortgage rate needed",
    format: (b) =>
      b.rate_to_neutralize_pct === null
        ? null
        : `${b.rate_to_neutralize_pct.toFixed(2)}%`,
    tagline: () =>
      "Holds the observed home price and household income fixed.",
  },
  {
    label: "Annual household income needed",
    format: (b) =>
      b.income_to_neutralize_usd === null
        ? null
        : usd0.format(b.income_to_neutralize_usd),
    tagline: () =>
      "Holds the observed home price and mortgage rate fixed.",
  },
  {
    label: "Home price adjustment needed",
    format: (b) => {
      const change = b.price_change_pct;
      if (Math.abs(change) < 0.05) return "No change";
      return `${change < 0 ? "Decrease" : "Increase"} ${Math.abs(change).toFixed(1)}%`;
    },
    tagline: (b) => `${usd0.format(b.affordable_price)} at the observed mortgage rate and income.`,
  },
];

export default function BreakpointCards() {
  const { data, isLoading, isError } = useQuery({
    queryKey: ["breakpoints"],
    queryFn: api.breakpoints,
  });

  if (isLoading) return <div className="chart-card muted">Computing breakpoints…</div>;
  if (isError || !data) return <div className="chart-card muted">Breakpoints unavailable.</div>;

  return (
    <div className="chart-card">
      <h2>What would meet the {data.affordability_payment_pct}% payment target?</h2>
      <p className="muted">
        Each card changes one input and holds the others at their observed values.
      </p>
      <div className="breakpoint-grid">
        {CARDS.map((c) => {
          const v = c.format(data);
          return (
            <div className="breakpoint-card" key={c.label}>
              <div className="breakpoint-label">{c.label}</div>
              <div className={`breakpoint-value ${v === null ? "missing" : ""}`}>
                {v ?? "no solution in range"}
              </div>
              <div className="breakpoint-tagline">{c.tagline(data)}</div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
