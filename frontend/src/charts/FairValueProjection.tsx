import {
  CartesianGrid, Legend, Line, LineChart, ReferenceLine, ResponsiveContainer,
  Tooltip, XAxis, YAxis,
} from "recharts";
import type { FairValueResponse } from "../lib/api";

const dollars = new Intl.NumberFormat("en-US", {
  style: "currency", currency: "USD", maximumFractionDigits: 0,
});
const compactDollars = new Intl.NumberFormat("en-US", {
  style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 1,
});

export default function FairValueProjection({ result }: { result: FairValueResponse }) {
  return (
    <div className="chart-card">
      <h2>Projected home price and affordability</h2>
      <p className="muted">
        The affordable price keeps principal, interest, taxes, and insurance at
        {" "}{result.affordability_payment_pct}% of gross household income at the scenario mortgage rate.
        The marker shows when the projected home price equals the affordable price.
      </p>
      <ResponsiveContainer width="100%" height={340}>
        <LineChart data={result.projection} margin={{ left: 10, right: 20, bottom: 18 }}>
          <CartesianGrid strokeDasharray="3 3" />
          <XAxis
            type="number"
            dataKey="year"
            domain={[0, "dataMax"]}
            label={{ value: "Years from start", position: "insideBottom", offset: -10 }}
          />
          <YAxis width={80} tickFormatter={(value: number) => compactDollars.format(value)} />
          <Tooltip
            labelFormatter={(year) => `Year ${Number(Number(year).toFixed(2))}`}
            formatter={(value: number) => dollars.format(value)}
          />
          <Legend verticalAlign="top" />
          {result.years !== null && Math.abs(result.price_change_pct) <= 0.001 && (
            <ReferenceLine x={result.years} stroke="#636b77" strokeDasharray="4 4"
              label={{ value: "33% payment target", position: "insideTopRight", fontSize: 12 }} />
          )}
          <Line name="Projected new-home price" dataKey="home_price" stroke="#245da8"
            strokeWidth={2} dot={false} isAnimationActive={false} />
          <Line name="Affordable price" dataKey="affordable_price" stroke="#137f60"
            strokeWidth={2} dot={false} isAnimationActive={false} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
