import { useQuery } from "@tanstack/react-query";
import {
  Bar, CartesianGrid, ComposedChart, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import { api, type RawObservation } from "../lib/api";

const series = [
  { id: "MSPUS", title: "Median sale price of new homes", unit: "USD", decimals: 0 },
  { id: "MSPUS", title: "Median sale price of new homes — year-over-year change", unit: "%", decimals: 2, yearOverYear: true, periodMonths: 3 },
  { id: "MEHOINUSA646N", title: "Median household income", unit: "%", decimals: 2, yearOverYear: true, periodMonths: 12 },
  { id: "MORTGAGE30US", title: "30-year mortgage rate", unit: "%", decimals: 2 },
  { id: "CUSR0000SEHC", title: "Owners’ equivalent rent", unit: "%", decimals: 2, yearOverYear: true },
  { id: "CSUSHPINSA", title: "Case-Shiller national home price index", unit: "%", decimals: 2, yearOverYear: true },
  { id: "USAUCSFRCONDOSMSAMID", title: "Zillow Home Value Index", unit: "%", decimals: 2, yearOverYear: true },
  { id: "DGS10", title: "10-year Treasury yield", unit: "%", decimals: 2 },
  { id: "CPIAUCSL", title: "Consumer Price Index", unit: "%", decimals: 2, yearOverYear: true },
  { id: "A229RX0", title: "Real disposable personal income per capita", unit: "%", decimals: 2, yearOverYear: true },
] as const;

function yearOverYearPoints(observations: RawObservation[], periodMonths: number) {
  const valuesByMonth = new Map(
    observations.map(({ obs_date, value }) => [obs_date.slice(0, 7), value]),
  );
  const points = observations.map(({ obs_date, value }) => {
    const previousMonth = `${Number(obs_date.slice(0, 4)) - 1}${obs_date.slice(4, 7)}`;
    const previous = valuesByMonth.get(previousMonth);
    return {
      date: Date.parse(`${obs_date.slice(0, 7)}-01`),
      value: previous === undefined || previous === 0 ? null : (value / previous - 1) * 100,
    };
  });
  const firstComparable = points.findIndex(({ value }) => value !== null);
  if (firstComparable === -1) return [];

  // Reserve a bar slot for each reporting period, including missing periods.
  const comparable = points.slice(firstComparable);
  const byDate = new Map(comparable.map((point) => [point.date, point.value]));
  const date = new Date(comparable[0].date);
  const lastDate = comparable[comparable.length - 1].date;
  const periods = [];
  while (date.getTime() <= lastDate) {
    const time = date.getTime();
    periods.push({ date: time, value: byDate.get(time) ?? null });
    date.setUTCMonth(date.getUTCMonth() + periodMonths);
  }
  return periods;
}

function RawSeriesChart({
  spec, observations,
}: { spec: (typeof series)[number]; observations: RawObservation[] }) {
  const yearOverYear = "yearOverYear" in spec;
  const usd = spec.unit === "USD";
  const tick = new Intl.NumberFormat("en-US", {
    ...(usd ? { style: "currency", currency: "USD" } : {}),
    notation: usd ? "compact" : "standard",
    maximumFractionDigits: usd ? 1 : 2,
  });
  const detail = new Intl.NumberFormat("en-US", {
    ...(usd ? { style: "currency", currency: "USD" } : {}),
    maximumFractionDigits: spec.decimals,
  });
  const suffix = spec.unit === "%" ? "%" : "";
  const points = yearOverYear
    ? yearOverYearPoints(observations, "periodMonths" in spec ? spec.periodMonths : 1)
    : observations.map(({ obs_date, value }) => ({ date: Date.parse(obs_date), value }));

  const barTicks = yearOverYear ? points.filter(({ date }) => {
    const period = new Date(date);
    return period.getUTCMonth() === 0 && period.getUTCFullYear() % 5 === 0;
  }).map(({ date }) => date) : [];

  return (
    <div className="chart-card">
      <h3>{spec.title}</h3>
      <p className="muted">
        <a href={`https://fred.stlouisfed.org/series/${spec.id}`}>{spec.id} on FRED</a>
        {" · "}{yearOverYear ? "% change year over year" : spec.unit}
      </p>
      {points.length === 0 ? <p>{yearOverYear ? "No year-over-year comparisons available." : "No observations available."}</p> : (
        <ResponsiveContainer width="100%" height={235}>
          <ComposedChart data={points} margin={{ right: 18 }}>
            <CartesianGrid strokeDasharray="3 3" />
            <XAxis
              {...(yearOverYear
                ? { type: "category" as const, scale: "band", ticks: barTicks.length ? barTicks : undefined }
                : { type: "number" as const, scale: "time", domain: ["dataMin", "dataMax"] })}
              dataKey="date"
              tickFormatter={(date: number) => String(new Date(date).getUTCFullYear())}
            />
            <YAxis width={68} domain={yearOverYear
              ? [(min: number) => Math.min(min, 0), (max: number) => Math.max(max, 0)]
              : ["auto", "auto"]}
              tickFormatter={(value: number) => tick.format(value) + suffix} />
            <Tooltip labelFormatter={(date) => new Date(Number(date)).toISOString().slice(0, 10)}
              formatter={(value: number) => detail.format(value) + suffix} />
            {yearOverYear && <ReferenceLine y={0} stroke="#78838f" strokeDasharray="4 4" />}
            {yearOverYear ? (
              <Bar name={spec.title} dataKey="value" fill="#245da8" maxBarSize={20}
                isAnimationActive={false} />
            ) : (
              <Line name={spec.title} dataKey="value" stroke="#245da8"
                strokeWidth={1.5} dot={false} isAnimationActive={false} />
            )}
          </ComposedChart>
        </ResponsiveContainer>
      )}
    </div>
  );
}

export default function RawHistoryCharts() {
  const { data, isPending, isError } = useQuery({
    queryKey: ["raw-observations"],
    queryFn: api.observations,
  });

  return (
    <section aria-labelledby="raw-history-heading">
      <h2 id="raw-history-heading">FRED source series</h2>
      <p className="muted">Year-over-year charts compare each observation with the same period one year earlier. Sale prices and interest rates show observed levels.</p>
      {isPending && <p>Loading source data…</p>}
      {isError && <p>Source data is unavailable.</p>}
      {data && series.map((spec) => (
        <RawSeriesChart key={spec.title} spec={spec} observations={data.series[spec.id] ?? []} />
      ))}
    </section>
  );
}
