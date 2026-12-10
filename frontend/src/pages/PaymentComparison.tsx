import { useState } from "react";
import { comparePayment, type Quote } from "../lib/payment";
import LocalSales from "../components/LocalSales";

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const sample: Quote = {
  price: 400000, rate: 6, years: 30, downPct: 20, tax: 5000, insurance: 1400, hoa: 0,
  mortgageInsurance: 0, eligibleCosts: 8000, otherCosts: 0, sellerCredit: 0, lenderCredit: 0,
  sellerBuydownCost: 0, firstYearSubsidy: 0, secondYearSubsidy: 0,
};

const loanFields: [keyof Quote, string][] = [
  ["price", "Sale price ($)"], ["rate", "Quoted note rate (%)"], ["years", "Loan term (years)"],
  ["downPct", "Down payment (%)"], ["tax", "Property tax per year ($)"],
  ["insurance", "Insurance per year ($)"], ["hoa", "HOA per month ($)"],
  ["mortgageInsurance", "Mortgage insurance per month ($)"],
];
const closingFields: [keyof Quote, string][] = [
  ["eligibleCosts", "Credit-eligible closing costs ($)"], ["otherCosts", "Other closing costs ($)"],
  ["sellerCredit", "Seller closing credit ($)"], ["lenderCredit", "Lender closing credit ($)"],
  ["sellerBuydownCost", "Seller-paid points or buydown cost ($)"],
  ["firstYearSubsidy", "Year 1 subsidy per month ($)"], ["secondYearSubsidy", "Year 2 subsidy per month ($)"],
];

function QuoteCard({ quote, setQuote, label, income, target }: {
  quote: Quote; setQuote: (quote: Quote) => void; label: string; income: number; target: number;
}) {
  const [quoteDate, setQuoteDate] = useState("");
  const result = comparePayment(quote, income, target);
  const fields = (items: typeof loanFields) => items.map(([key, title]) => (
    <label key={key}>{title}
      <input type="number" min={0} step="any" value={Number.isNaN(quote[key]) ? "" : quote[key]}
        onChange={(event) => setQuote({ ...quote, [key]: event.currentTarget.valueAsNumber })} />
    </label>
  ));
  return (
    <section className="chart-card">
      <h3>{label}</h3>
      <div className="payment-fields">{fields(loanFields)}
        <label>Quote date<input type="date" value={quoteDate} onChange={(event) => setQuoteDate(event.target.value)} /></label>
      </div>
      <details>
        <summary>Closing costs and incentives</summary>
        <div className="payment-fields">{fields(closingFields)}</div>
      </details>
      {result ? (
        <dl className="payment-results">
          <dt>Full monthly payment</dt><dd>{usd.format(result.payment)}</dd>
          <dt>Principal and interest</dt><dd>{usd.format(result.principalAndInterest)}</dd>
          <dt>Other recurring costs</dt><dd>{usd.format(result.recurringCosts)}</dd>
          <dt>Monthly budget</dt><dd>{usd.format(result.paymentBudget)}</dd>
          <dt>Maximum price at budget</dt><dd>{result.maximumPrice === null ? "Set by available cash" : usd.format(result.maximumPrice)}</dd>
          <dt>Estimated cash to close</dt><dd>{usd.format(result.cashToClose)}</dd>
          <dt>Credits unused</dt><dd>{usd.format(result.unusedCredit)}</dd>
          <dt>Seller proceeds before costs</dt><dd>{usd.format(result.sellerProceeds)}</dd>
          {(quote.firstYearSubsidy > 0 || quote.secondYearSubsidy > 0) && (
            <>
              <dt>Year 1 monthly payment</dt><dd>{usd.format(result.firstYearPayment)}</dd>
              {quote.years >= 2 && <><dt>Year 2 monthly payment</dt><dd>{usd.format(result.secondYearPayment)}</dd></>}
              {quote.years >= 3 && <><dt>Year 3 onward</dt><dd>{usd.format(result.payment)}</dd></>}
            </>
          )}
        </dl>
      ) : <p role="status">Enter valid loan and payment amounts. A subsidy cannot exceed monthly principal and interest.</p>}
    </section>
  );
}

export default function PaymentComparison() {
  const [income, setIncome] = useState(96000);
  const [target, setTarget] = useState(33);
  const [left, setLeft] = useState(sample);
  const [right, setRight] = useState({ ...sample, price: 380000 });
  const a = comparePayment(left, income, target);
  const b = comparePayment(right, income, target);
  function printComparison() {
    const closed = Array.from(document.querySelectorAll<HTMLDetailsElement>(".payment-grid details:not([open])"));
    closed.forEach((details) => { details.open = true; });
    window.addEventListener("afterprint", () => {
      closed.forEach((details) => { details.open = false; });
    }, { once: true });
    window.print();
  }
  return (
    <>
      <div className="chart-card">
        <h2>Compare home payments</h2>
        <p>Start with two example offers. Enter actual home costs, lender terms, or a lower price to see the effect on your budget.</p>
        <div className="payment-fields">
          <label>Gross annual household income ($)<input type="number" min={1} value={Number.isNaN(income) ? "" : income} onChange={(e) => setIncome(e.currentTarget.valueAsNumber)} /></label>
          <label>Housing payment budget (% of income)<input type="number" min={1} max={100} value={Number.isNaN(target) ? "" : target} onChange={(e) => setTarget(e.currentTarget.valueAsNumber)} /></label>
        </div>
        {a && b && <p><strong>Offer B minus A</strong> · {usd.format(b.payment - a.payment)}/mo · {usd.format(b.cashToClose - a.cashToClose)} at closing · {usd.format(b.sellerProceeds - a.sellerProceeds)} seller proceeds</p>}
        <p className="print-only">Printed {new Date().toLocaleDateString()} · User-entered assumptions</p>
        <button type="button" className="no-print" onClick={printComparison}>Print payment comparison</button>
      </div>
      <div className="payment-grid">
        <QuoteCard quote={left} setQuote={setLeft} label="Offer A" income={income} target={target} />
        <QuoteCard quote={right} setQuote={setRight} label="Offer B" income={income} target={target} />
      </div>
      <p className="muted">
        Maximum price holds the down-payment percentage and recurring costs fixed. This is a payment budget.
        Enter lender-quoted subsidies and any seller-paid upfront buydown cost separately. Credits only reduce
        eligible costs. Seller proceeds exclude fees, loan payoff, and construction costs.
      </p>
      <LocalSales />
    </>
  );
}
