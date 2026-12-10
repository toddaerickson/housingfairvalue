import { useQuery } from "@tanstack/react-query";
import { api, type HeatmapCell, type HeatmapParams } from "../lib/api";

function colorFor(pct: number): string {
  const clamped = Math.max(-50, Math.min(50, pct));
  const t = (clamped + 50) / 100;
  const r = Math.round(255 * t);
  const b = Math.round(255 * (1 - t));
  const g = Math.round(255 * (1 - Math.abs(t - 0.5) * 2));
  return `rgb(${r},${g},${b})`;
}

const LEGEND_STOPS = [-50, -25, 0, 25, 50];

type Props = { params?: HeatmapParams };

export default function SensitivityHeatmap({ params }: Props = {}) {
  const { data, isLoading, isError } = useQuery({
    queryKey: ["heatmap", params],
    queryFn: () => api.heatmap(params),
    placeholderData: (prev) => prev,
  });

  if (isLoading) return <div className="muted">Computing heatmap…</div>;
  if (isError || !data) return <div className="muted">Heatmap unavailable.</div>;

  const rates = Array.from(new Set(data.cells.map((c) => c.rate_pct))).sort((a, b) => a - b);
  const dtis = Array.from(new Set(data.cells.map((c) => c.dti_pct))).sort((a, b) => b - a);
  const lookup = new Map<string, HeatmapCell>(
    data.cells.map((c) => [`${c.rate_pct}|${c.dti_pct}`, c]),
  );

  return (
    <div className="chart-card">
      <h2>Affordable home price</h2>
      <p className="muted">
        Rows show housing payments as a share of gross income, including the {data.affordability_payment_pct}% target when it is in range. Columns show mortgage rates.
        Each cell shows the affordable price in USD and its difference from the observed
        median new-home sale price of ${data.current.median_price.toLocaleString()}.
      </p>

      <div className="heatmap-legend" aria-hidden="true">
        {LEGEND_STOPS.map((v) => (
          <span key={v} style={{ background: colorFor(v) }}>{v > 0 ? `+${v}` : v}%</span>
        ))}
      </div>

      <div className="heatmap-scroll">
        <table className="heatmap-table">
          <caption className="sr-only">
            Affordable price in dollars and percentage difference, by mortgage rate and housing payment ratio.
          </caption>
          <thead>
            <tr>
              <th scope="col" aria-label="Housing payment ratio"></th>
              {rates.map((r) => (
                <th key={r} scope="col">{r.toFixed(2)}%</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {dtis.map((d) => (
              <tr key={d}>
                <th scope="row">{d.toFixed(0)}%</th>
                {rates.map((r) => {
                  const cell = lookup.get(`${r}|${d}`);
                  if (!cell) return <td key={r}></td>;
                  const useLight = Math.abs(cell.pct_deviation_from_current) > 15;
                  return (
                    <td
                      key={r}
                      tabIndex={0}
                      style={{
                        background: colorFor(cell.pct_deviation_from_current),
                        color: useLight ? "#fff" : "#111",
                      }}
                    >
                      <div>${Math.round(cell.implied_price).toLocaleString()}</div>
                      <div>{cell.pct_deviation_from_current.toFixed(1)}%</div>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
