const BASE = import.meta.env.VITE_API_BASE ?? "/api";

export type CompositePoint = {
  obs_date: string;
  z_affordability: number;
  z_price_income: number;
  z_price_rent: number;
  composite_z: number;
  overvaluation_pct: number;
  percentile_rank: number;
};

export type Kpi = {
  obs_date: string;
  overvaluation_pct: number;
  percentile_rank: number;
  price_to_income: number;
  price_to_rent: number;
  mortgage_rate_30y: number;
};

export type RegimeRow =
  | {
      name: string;
      obs_date: string;
      missing: true;
    }
  | {
      name: string;
      obs_date: string;
      missing?: false;
      overvaluation_pct: number;
      percentile_rank: number;
      median_price: number;
      mortgage_rate_30y: number;
      median_income: number;
    };

export type HeatmapCell = {
  rate_pct: number;
  dti_pct: number;
  implied_price: number;
  pct_deviation_from_current: number;
};

export type TornadoBar = {
  input: string;
  delta: number;
  shock_size?: number;
  shock_unit?: "percent" | "percentage_points";
  down_delta?: number;
  price_change_up_pct: number;
  price_change_down_pct: number;
  abs_effect: number;
};

export type TornadoResponse = {
  base_price_change_pct: number;
  bars: TornadoBar[];
};

export type BreakpointsResponse = {
  affordability_payment_pct: number;
  affordable_price: number;
  rate_to_neutralize_pct: number | null;
  income_to_neutralize_usd: number | null;
  price_change_pct: number;
};

export type YearsToFvCell = {
  price_growth_pct: number;
  income_growth_pct: number;
  years: number | null;
};

export type YearsToFvResponse = {
  base_price_change_pct: number;
  grid: YearsToFvCell[];
};

export type SimulationSettings = {
  seed: number;
  price_growth: number;
  income_growth: number;
  long_run_rate: number;
  sigma_price: number;
  sigma_rate: number;
  rho_price_rate: number;
  horizon_years: number;
};

export type MonteCarloResponse = {
  base_price_change_pct: number;
  n_paths: number;
  horizon_years: number;
  share_reaching_fv: number;
  median_years: number | null;
  p10_years: number | null;
  p90_years: number | null;
  histogram_years: number[];
  histogram_counts: number[];
  censored_count: number;
};

export type HeatmapParams = {
  rate_min?: number;
  rate_max?: number;
  rate_step?: number;
  dti_min?: number;
  dti_max?: number;
  dti_step?: number;
};

export type HeatmapResponse = {
  affordability_payment_pct: number;
  current: { rate_pct: number; median_price: number };
  cells: HeatmapCell[];
};

export type FairValueSolveFor = "rate" | "price_growth" | "years";

export type FairValueRequest = {
  rate: number | null;
  price_growth: number | null;
  years: number | null;
  income_growth: number;
  solve_for: FairValueSolveFor | null;
};

export type HousingAffordability = {
  target_pct: number;
  down_payment_pct: number;
  property_tax_pct: number;
  insurance_pct: number;
  data: {
    obs_date: string;
    median_price: number;
    affordable_price: number;
    affordable_price_30_pct: number;
    affordable_price_40_pct: number;
    mortgage_rate_30y: number;
    monthly_payment: number;
    target_monthly_payment: number;
    payment_share_pct: number;
    price_change_pct: number;
  }[];
};

export type ValuationBridge = {
  start_date: string;
  end_date: string;
  start_score: number;
  end_score: number;
  inputs: { name: string; start: number; end: number; contribution: number }[];
};

export type RawObservation = { obs_date: string; value: number };

export type FairValueResponse = {
  rate: number;
  price_growth: number;
  years: number | null;
  readout_year: number;
  no_equilibrium_reason: "same_growth" | "moving_away" | "beyond_horizon" | null;
  affordability_payment_pct: number;
  projection: { year: number; home_price: number; affordable_price: number }[];
  income_growth: number;
  implied_pti: number;
  price_change_pct: number;
  future_affordable_price: number;
  future_price: number;
  future_income: number;
};

async function get<T>(path: string): Promise<T> {
  const r = await fetch(`${BASE}${path}`);
  if (!r.ok) throw new Error(`${path}: ${r.status}`);
  return r.json();
}

async function post<T>(path: string): Promise<T> {
  const r = await fetch(`${BASE}${path}`, { method: "POST" });
  if (!r.ok) throw new Error(`${path}: ${r.status}`);
  return r.json();
}

async function postJson<T>(path: string, body: unknown): Promise<T> {
  const r = await fetch(`${BASE}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!r.ok) {
    const { detail } = await r.json().catch(() => ({ detail: r.statusText }));
    const message = Array.isArray(detail)
      ? detail.map((issue) => `${String(issue.loc?.at(-1) ?? "Input").replaceAll("_", " ")}: ${issue.msg}`).join(". ")
      : detail;
    throw new Error(message || `Scenario request failed (${r.status})`);
  }
  return r.json();
}

function qs(params: Record<string, number | string | undefined>): string {
  const entries = Object.entries(params).filter(([, v]) => v !== undefined && v !== null);
  if (!entries.length) return "";
  return "?" + new URLSearchParams(entries.map(([k, v]) => [k, String(v)])).toString();
}

export const api = {
  affordability: () => get<HousingAffordability>("/history/affordability"),
  bridge: (start: string, end: string, metric: "valuation" | "affordability") =>
    get<ValuationBridge>(`/history/bridge${qs({ start, end, metric })}`),
  observations: () => get<{ series: Record<string, RawObservation[]> }>("/history/observations"),
  composite: () => get<{ data: CompositePoint[] }>("/history/composite"),
  kpi: () => get<Kpi>("/history/kpi"),
  regimes: () => get<{ regimes: RegimeRow[] }>("/history/regimes"),
  heatmap: (params: HeatmapParams = {}) => get<HeatmapResponse>(`/sensitivity/heatmap${qs(params)}`),
  tornado: () => get<TornadoResponse>("/sensitivity/tornado"),
  breakpoints: () => get<BreakpointsResponse>("/sensitivity/breakpoints"),
  yearsToFv: () => get<YearsToFvResponse>("/sensitivity/years-to-fv"),
  monteCarlo: (settings: SimulationSettings) => post<MonteCarloResponse>(`/sensitivity/montecarlo${qs(settings)}`),
  fairValue: (body: FairValueRequest) => postJson<FairValueResponse>("/sensitivity/fair-value", body),
};
