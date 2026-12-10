import { useQuery } from "@tanstack/react-query";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { api, type TornadoBar } from "../lib/api";

const LABELS: Record<string, string> = {
  mortgage_rate_30y: "30-yr mortgage rate",
  median_income: "Median income",
  median_price: "Median price",
};

// Mirrors the deltas defined in backend/api/routers/sensitivity.py::tornado:
// rate moves ±1pp, price ±10%, income ±5%.
const PERTURBATION: Record<string, string> = {
  mortgage_rate_30y: "±100 bps",
  median_income: "±5%",
  median_price: "±10%",
};

function formatDelta(input: string): string {
  return PERTURBATION[input] ?? "perturbed";
}

type Row = {
  input: string;
  label: string;
  range: [number, number];
  shockLabel: string;
  price_change_up_pct: number;
  price_change_down_pct: number;
};

function toRow(b: TornadoBar): Row {
  const lo = Math.min(b.price_change_up_pct, b.price_change_down_pct);
  const hi = Math.max(b.price_change_up_pct, b.price_change_down_pct);
  return {
    input: b.input,
    label: LABELS[b.input] ?? b.input,
    range: [lo, hi],
    shockLabel: b.shock_size === undefined
      ? formatDelta(b.input)
      : b.shock_unit === "percentage_points"
        ? `+${b.shock_size * 100} / −${((b.down_delta ?? b.shock_size) * 100).toFixed(0)} bps`
        : `±${b.shock_size}%`,
    price_change_up_pct: b.price_change_up_pct,
    price_change_down_pct: b.price_change_down_pct,
  };
}

export default function SensitivityTornado() {
  const { data, isLoading, isError } = useQuery({
    queryKey: ["tornado"],
    queryFn: api.tornado,
  });

  if (isLoading) return <div className="muted">Computing tornado…</div>;
  if (isError || !data) return <div className="muted">Tornado unavailable.</div>;

  const rows = data.bars.map(toRow);
  const base = data.base_price_change_pct;

  return (
    <div className="chart-card">
      <h2>Input sensitivity to preset changes</h2>
      <p className="muted">
        Each bar shows how a change in one input affects the price adjustment needed to meet
        the 33% payment target. The dashed line marks the current adjustment ({base.toFixed(1)}%).
      </p>
      <div style={{ width: "100%", height: 280 }}>
        <ResponsiveContainer>
          <BarChart
            data={rows}
            layout="vertical"
            margin={{ top: 8, right: 24, bottom: 8, left: 96 }}
          >
            <CartesianGrid strokeDasharray="3 3" horizontal={false} />
            <XAxis type="number" domain={["auto", "auto"]} tickFormatter={(v: number) => `${v.toFixed(1)}%`} />
            <YAxis type="category" dataKey="label" width={140} />
            <ReferenceLine x={base} stroke="#888" strokeDasharray="4 4" />
            <Tooltip
              formatter={(_v, _n, ctx) => {
                const r = ctx?.payload as Row | undefined;
                if (!r) return ["", ""];
                return [
                  `${r.price_change_down_pct.toFixed(2)}% … ${r.price_change_up_pct.toFixed(2)}% (${r.shockLabel})`,
                  r.label,
                ];
              }}
              labelFormatter={() => ""}
            />
            <Bar dataKey="range" fill="#3b82f6" isAnimationActive={false}>
              {rows.map((r) => (
                <Cell key={r.input} fill={r.price_change_up_pct >= r.price_change_down_pct ? "#3b82f6" : "#ef4444"} />
              ))}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
