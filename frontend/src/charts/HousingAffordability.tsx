import { Link } from "react-router-dom";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Area, CartesianGrid, ComposedChart, Legend, Line, LineChart, ReferenceLine,
  ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import { api } from "../lib/api";

const dollars = new Intl.NumberFormat("en-US", {
  style: "currency", currency: "USD", maximumFractionDigits: 0,
});
const compactDollars = new Intl.NumberFormat("en-US", {
  style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 1,
});
const month = new Intl.DateTimeFormat("en-US", {
  month: "long", year: "numeric", timeZone: "UTC",
});

export default function HousingAffordability() {
  const [logScale, setLogScale] = useState(false);
  const { data, isPending, isError } = useQuery({
    queryKey: ["housing-affordability"],
    queryFn: api.affordability,
  });
  const observations = useQuery({ queryKey: ["raw-observations"], queryFn: api.observations });
  const latest = data?.data.at(-1);
  const observedMonth = latest?.obs_date.slice(0, 7);
  const mortgageDate = observations.data?.series.MORTGAGE30US
    ?.filter((point) => point.obs_date.startsWith(observedMonth ?? "unused")).at(-1)?.obs_date;
  const publishedIncomeYear = observations.data?.series.MEHOINUSA646N?.at(-1)?.obs_date.slice(0, 4);
  const prices = data?.data.map((point) => ({
    ...point,
    affordability_band: [point.affordable_price_30_pct, point.affordable_price_40_pct] as const,
  }));

  // Use positive dollar bounds for log scaling, including both edges of the band.
  const bounds = data?.data.reduce<[number, number]>(([low, high], point) => [
    Math.min(low, point.median_price, point.affordable_price_30_pct),
    Math.max(high, point.median_price, point.affordable_price_40_pct),
  ], [Infinity, 0]);

  return (
    <section className="chart-card" aria-labelledby="housing-affordability-heading">
      <h2 id="housing-affordability-heading">Housing affordability</h2>
      {isPending && <p>Loading affordability…</p>}
      {isError && <p>Affordability data is unavailable.</p>}
      {data && latest && (
        <>
          <p>
            <strong>{dollars.format(latest.affordable_price)}</strong> affordable new-home price
            {" · "}{month.format(new Date(latest.obs_date))}
          </p>
          <p>
            Observed price was {dollars.format(latest.median_price)} and required
            {" "}{latest.payment_share_pct.toFixed(1)}% of gross household income.
            {" "}{Math.abs(latest.price_change_pct) < 0.05
              ? `The observed price was at the ${data.target_pct}% target.`
              : `A ${Math.abs(latest.price_change_pct).toFixed(1)}% price ${latest.price_change_pct < 0 ? "decrease" : "increase"} would bring payments to ${data.target_pct}% of income.`}
          </p>
          <p>
            <strong>{dollars.format(latest.monthly_payment)}/mo</strong> modeled payment
            {" · "}{dollars.format(latest.target_monthly_payment)}/mo at the {data.target_pct}% target
            {" · "}{dollars.format(Math.abs(latest.monthly_payment - latest.target_monthly_payment))}/mo
            {" "}{latest.monthly_payment > latest.target_monthly_payment ? "above" : "below"} target.
          </p>
          <p className="muted">
            National new-home benchmark. Price: Q{Math.ceil(Number(latest.obs_date.slice(5, 7)) / 3)} {latest.obs_date.slice(0, 4)}.
            Mortgage rate: {latest.mortgage_rate_30y.toFixed(2)}%{mortgageDate ? ` observed ${mortgageDate}` : ""}.
            {" "}{publishedIncomeYear && latest.obs_date.slice(0, 4) > publishedIncomeYear
              ? `Income is estimated from the ${publishedIncomeYear} published household income.`
              : "Annual household income is carried across its reporting year and estimated after the latest published year."}
          </p>
          <p><Link to="/payment-comparison">Try my numbers</Link></p>
          <h3>New-home prices and the affordability range</h3>
          <p className="muted">
            The shaded range spans home prices with monthly housing payments of 30% to 40%
            of gross median household income. In {month.format(new Date(latest.obs_date))}, the range was
            {" "}{dollars.format(latest.affordable_price_30_pct)} to {dollars.format(latest.affordable_price_40_pct)}.
          </p>
          <button
            type="button"
            className="axis-scale-button"
            aria-pressed={logScale}
            onClick={() => setLogScale((enabled) => !enabled)}
          >
            Log scale
          </button>
          <ResponsiveContainer width="100%" height={330}>
            <ComposedChart data={prices} margin={{ right: 16 }}>
              <CartesianGrid vertical={false} strokeDasharray="3 3" />
              <XAxis dataKey="obs_date" minTickGap={35} tickFormatter={(date: string) => date.slice(0, 4)} />
              <YAxis
                width={70}
                scale={logScale ? "log" : "linear"}
                domain={logScale ? bounds : [0, "auto"]}
                tickFormatter={(value: number) => compactDollars.format(value)}
              />
              <Tooltip
                labelFormatter={(date) => month.format(new Date(date))}
                formatter={(value) => Array.isArray(value)
                  ? value.map((bound) => dollars.format(Number(bound))).join(" – ")
                  : dollars.format(Number(value))}
              />
              <Legend />
              <Area dataKey="affordability_band" name="30%–40% affordability range"
                fill="#5ea393" fillOpacity={0.35} stroke="none"
                isAnimationActive={false} legendType="square" />
              <Line dataKey="median_price" name="Actual median new-home price" stroke="#245da8"
                strokeWidth={2.5} dot={false} isAnimationActive={false} />
            </ComposedChart>
          </ResponsiveContainer>
          <h3>Price change needed to reach the {data.target_pct}% payment target</h3>
          <ResponsiveContainer width="100%" height={270}>
            <LineChart data={data.data} margin={{ right: 16 }}>
              <CartesianGrid vertical={false} strokeDasharray="3 3" />
              <XAxis dataKey="obs_date" minTickGap={35} tickFormatter={(date: string) => date.slice(0, 4)} />
              <YAxis width={54} tickFormatter={(value: number) => `${value}%`} />
              <ReferenceLine y={0} stroke="#78838f" />
              <Tooltip labelFormatter={(date) => month.format(new Date(date))}
                formatter={(value: number) => `${value.toFixed(1)}%`} />
              <Line dataKey="price_change_pct" name="Required price change" stroke="#245da8"
                strokeWidth={2} dot={false} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
          <p className="muted">
            Payments include principal, interest, taxes, and insurance. Assumes a 30-year mortgage,
            {" "}{data.down_payment_pct}% down, {data.property_tax_pct}% annual property tax, and
            {" "}{data.insurance_pct}% annual insurance, both as shares of the home price.
          </p>
        </>
      )}
    </section>
  );
}
