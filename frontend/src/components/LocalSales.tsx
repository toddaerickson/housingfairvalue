import { useState, type FormEvent } from "react";

type Sale = { id: number; market: string; type: string; date: string; source: string; price: number };
const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const metros = [
  { name: "Denver metro", id: "ATNHPIUS19740Q", earlier: 492.83, later: 489.79 },
  { name: "Phoenix metro", id: "ATNHPIUS38060Q", earlier: 509.83, later: 510.25 },
];

export default function LocalSales() {
  const today = new Date().toLocaleDateString("en-CA");
  const [sales, setSales] = useState<Sale[]>([]);
  const [group, setGroup] = useState("");
  const groupKey = (sale: Sale) => JSON.stringify([sale.market, sale.type]);
  const groups = new Map(sales.map((sale) => [groupKey(sale), `${sale.market} · ${sale.type}`]));
  const cohort = sales.filter((sale) => groupKey(sale) === group);
  const prices = cohort.map((sale) => sale.price).sort((a, b) => a - b);
  const middle = Math.floor(prices.length / 2);
  const median = prices.length % 2 ? prices[middle] : (prices[middle - 1] + prices[middle]) / 2;

  function addSale(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const sale = {
      id: (sales.at(-1)?.id ?? 0) + 1,
      market: String(fields.get("market")).trim(),
      type: String(fields.get("type")),
      date: String(fields.get("date")),
      source: String(fields.get("source")).trim(),
      price: Number(fields.get("price")),
    };
    if (!sale.market || !sale.source || !sale.date || sale.date > today
      || !Number.isFinite(sale.price) || sale.price <= 0 || sale.price > 1_000_000_000) return;
    setSales([...sales, sale]);
    setGroup(groupKey(sale));
    form.reset();
  }

  return (
    <section className="chart-card no-print">
      <h2>Local sales context</h2>
      <p>Enter closed sales for the same market and home type. Entries stay in this page. Use descriptive sources and omit personal details.</p>
      <form className="no-print" onSubmit={addSale}>
        <div className="payment-fields">
          <label>Market or neighborhood<input name="market" required maxLength={80} /></label>
          <label>Home type<select name="type"><option>New single-family</option><option>Existing single-family</option><option>Condo</option><option>Townhome</option></select></label>
          <label>Sale date<input type="date" name="date" max={today} required /></label>
          <label>Closed price ($)<input type="number" name="price" required min={1} max={1_000_000_000} /></label>
          <label>Source<input name="source" required maxLength={100} placeholder="e.g., county records" /></label>
        </div>
        <button type="submit">Add comparable sale</button>
      </form>
      {groups.size > 0 && (
        <label>Comparable sales group <select value={group} onChange={(e) => setGroup(e.currentTarget.value)}>
          {[...groups].map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select></label>
      )}
      {cohort.length > 0 && (
        <>
          <p>{cohort.length} entered sales · Median {usd.format(median)} · Range {usd.format(prices[0])}–{usd.format(prices.at(-1)!)}</p>
          <div className="bridge-table-scroll">
            <table className="bridge-table">
              <thead><tr><th scope="col">Closed</th><th scope="col">Price</th><th scope="col">Source</th><th scope="col" className="no-print">Action</th></tr></thead>
              <tbody>{cohort.map((sale) => (
                <tr key={sale.id}><td>{sale.date}</td><td>{usd.format(sale.price)}</td><td>{sale.source}</td>
                  <td className="no-print"><button type="button" onClick={() => {
                    const remaining = sales.filter((item) => item.id !== sale.id);
                    setSales(remaining);
                    if (!remaining.some((item) => groupKey(item) === group)) {
                      setGroup(remaining[0] ? groupKey(remaining[0]) : "");
                    }
                  }}>Remove</button></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        </>
      )}
      <h3>Metro price trends</h3>
      <p className="muted">FHFA all-transactions price indices, Q3 2026 versus Q3 2025. These are metro trends, separate from the entered closed-sale prices.</p>
      <ul>{metros.map(({ name, id, earlier, later }) => (
        <li key={id}>{name}: {((later / earlier - 1) * 100).toFixed(1)}% year over year. <a href={`https://fred.stlouisfed.org/series/${id}`}>FHFA series on FRED</a></li>
      ))}</ul>
    </section>
  );
}
