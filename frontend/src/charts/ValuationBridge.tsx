import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Bar, BarChart, CartesianGrid, Cell, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import { api } from "../lib/api";

const labels: Record<string, string> = {
  median_price: "New-home price",
  median_income: "Household income",
  mortgage_rate_30y: "Mortgage rate",
  oer_index: "Owners’ equivalent rent",
};

const dollars = new Intl.NumberFormat("en-US", {
  style: "currency", currency: "USD", maximumFractionDigits: 0,
});
const months = new Intl.DateTimeFormat("en-US", {
  month: "short", year: "numeric", timeZone: "UTC",
});

function inputValue(name: string, value: number) {
  if (name === "mortgage_rate_30y") return `${value.toFixed(2)}%`;
  if (name === "oer_index") return `${value.toFixed(2)} index pts`;
  return dollars.format(value);
}

function points(value: number, unit: string) {
  return `${value >= 0.05 ? "+" : ""}${(Math.abs(value) < 0.05 ? 0 : value).toFixed(1)} ${unit}`;
}

export default function ValuationBridge({
  metric = "valuation",
}: { metric?: "valuation" | "affordability" }) {
  const affordability = metric === "affordability";
  const title = affordability ? "Affordability change waterfall" : "Housing valuation score waterfall";
  const measure = affordability ? "Required price change" : "Housing valuation score";
  const impactUnit = affordability ? "pp" : "pts";
  const level = (value: number) => `${value.toFixed(1)}${affordability ? "%" : " pts"}`;
  const [pickedStart, setStart] = useState("");
  const [pickedEnd, setEnd] = useState("");
  const scoreHistory = useQuery({
    queryKey: ["composite"], queryFn: api.composite, enabled: !affordability,
  });
  const affordabilityHistory = useQuery({
    queryKey: ["housing-affordability"], queryFn: api.affordability, enabled: affordability,
  });
  const history = affordability ? affordabilityHistory : scoreHistory;
  const dates = history.data?.data.map((point) => point.obs_date) ?? [];
  const end = pickedEnd || dates[dates.length - 1];
  const start = pickedStart || dates[Math.max(0, dates.indexOf(end) - 12)];
  const bridge = useQuery({
    queryKey: ["valuation-bridge", metric, start, end],
    queryFn: () => api.bridge(start, end, metric),
    enabled: Boolean(start && end),
  });
  const data = bridge.data;
  let running = data?.start_score ?? 0;
  const bars = data ? [
    { label: "Start", range: [Math.min(0, data.start_score), Math.max(0, data.start_score)], color: "#46546a", detail: level(data.start_score) },
    ...data.inputs.map((input, i) => {
      const before = running;
      running += input.contribution;
      return {
        label: ["Price", "Income", "Rate", "Rent"][i],
        range: [Math.min(before, running), Math.max(before, running)],
        color: (affordability ? input.contribution < 0 : input.contribution >= 0) ? "#a6462d" : "#247360",
        detail: points(input.contribution, impactUnit),
      };
    }),
    { label: "End", range: [Math.min(0, data.end_score), Math.max(0, data.end_score)], color: "#46546a", detail: level(data.end_score) },
  ] : [];

  return (
    <section className="chart-card" aria-labelledby={`${metric}-bridge-title`}>
      <h2 id={`${metric}-bridge-title`}>{title}</h2>
      <p className="muted">
        {affordability
          ? "Each bar shows how an input changed the price adjustment needed to reach the 33% payment target. A positive contribution improves affordability by reducing the required price cut or increasing room for prices to rise."
          : "Each bar shows how an input moved the housing valuation score in points, holding the historical benchmark fixed."}
        {" "}Effects are averaged across all input-change orders.
      </p>
      {dates.length > 0 && (
        <div className="bridge-controls">
          <label>
            Start month
            <select value={start} onChange={(event) => setStart(event.target.value)}>
              {dates.filter((date) => date <= end).map((date) =>
                <option value={date} key={date}>{months.format(new Date(date))}</option>,
              )}
            </select>
          </label>
          <label>
            End month
            <select value={end} onChange={(event) => setEnd(event.target.value)}>
              {dates.filter((date) => date >= start).map((date) =>
                <option value={date} key={date}>{months.format(new Date(date))}</option>,
              )}
            </select>
          </label>
        </div>
      )}
      {(history.isLoading || bridge.isLoading) && <p>Loading change…</p>}
      {(history.isError || bridge.isError) && <p>Change attribution is unavailable.</p>}
      {data && (
        <>
          <p><strong>{points(data.end_score - data.start_score, impactUnit)}</strong> total change</p>
          <ResponsiveContainer width="100%" height={270}>
            <BarChart data={bars} margin={{ right: 10 }}>
              <CartesianGrid vertical={false} strokeDasharray="3 3" />
              <XAxis dataKey="label" />
              <YAxis width={50} tickFormatter={(value: number) => affordability ? `${value}%` : String(value)} />
              <ReferenceLine y={0} stroke="#78838f" />
              <Tooltip formatter={(_value, _name, item) => String(item.payload.detail)} />
              <Bar name={measure} dataKey="range" maxBarSize={64} isAnimationActive={false}>
                {bars.map((bar) => <Cell key={bar.label} fill={bar.color} />)}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
          <div className="bridge-table-scroll">
            <table className="bridge-table">
              <caption className="sr-only">{measure} by input</caption>
              <thead><tr><th scope="col">Input</th><th scope="col">Start</th><th scope="col">End</th><th scope="col">Impact</th></tr></thead>
              <tbody>
                {data.inputs.map((input) => (
                  <tr key={input.name}>
                    <th scope="row">{labels[input.name]}</th>
                    <td>{inputValue(input.name, input.start)}</td>
                    <td>{inputValue(input.name, input.end)}</td>
                    <td>{points(input.contribution, impactUnit)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row">{measure}</th>
                  <td>{level(data.start_score)}</td>
                  <td>{level(data.end_score)}</td>
                  <td>{points(data.end_score - data.start_score, impactUnit)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
