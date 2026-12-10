export type Quote = {
  price: number;
  rate: number;
  years: number;
  downPct: number;
  tax: number;
  insurance: number;
  hoa: number;
  mortgageInsurance: number;
  eligibleCosts: number;
  otherCosts: number;
  sellerCredit: number;
  lenderCredit: number;
  sellerBuydownCost: number;
  firstYearSubsidy: number;
  secondYearSubsidy: number;
};

export function monthlyPrincipalAndInterest(loan: number, annualRate: number, years: number) {
  const rate = annualRate / 1200;
  const months = years * 12;
  return rate === 0 ? loan / months : loan * rate / -Math.expm1(-months * Math.log1p(rate));
}

export function comparePayment(quote: Quote, income: number, targetPct: number) {
  if ([...Object.values(quote), income, targetPct].some((value) => !Number.isFinite(value) || value < 0)
    || quote.price === 0 || income === 0 || targetPct <= 0 || targetPct > 100
    || quote.years < 1 || quote.years > 50 || !Number.isInteger(quote.years)
    || quote.downPct > 100 || quote.rate > 30
    || (quote.years < 2 && quote.secondYearSubsidy > 0)) return null;

  // Bound monetary inputs to keep all readouts representable and catch input mistakes.
  const maxDollars = 1_000_000_000;
  if (income > maxDollars || Object.values(quote).some((value) => value > maxDollars)) return null;
  const down = quote.price * (quote.downPct / 100);
  const loan = quote.price - down;
  const principalAndInterest = monthlyPrincipalAndInterest(loan, quote.rate, quote.years);
  if (quote.firstYearSubsidy > principalAndInterest || quote.secondYearSubsidy > principalAndInterest) return null;

  const recurringCosts = (quote.tax + quote.insurance) / 12 + quote.hoa
    + (loan > 0 ? quote.mortgageInsurance : 0);
  const payment = principalAndInterest + recurringCosts;
  // Apply lender credit first, then only the seller credit used at closing.
  const lenderCreditUsed = Math.min(quote.lenderCredit, quote.eligibleCosts);
  const sellerCreditUsed = Math.min(quote.sellerCredit, quote.eligibleCosts - lenderCreditUsed);
  const creditUsed = lenderCreditUsed + sellerCreditUsed;
  const paymentBudget = income / 12 * targetPct / 100;
  const paymentPerDollar = monthlyPrincipalAndInterest(1 - quote.downPct / 100, quote.rate, quote.years);
  const maximumPrice = recurringCosts > paymentBudget
    ? 0
    : paymentPerDollar === 0 ? null : (paymentBudget - recurringCosts) / paymentPerDollar;
  return {
    principalAndInterest, recurringCosts, payment, paymentBudget, maximumPrice,
    firstYearPayment: payment - quote.firstYearSubsidy,
    secondYearPayment: payment - quote.secondYearSubsidy,
    cashToClose: down + quote.eligibleCosts + quote.otherCosts - creditUsed,
    unusedCredit: quote.sellerCredit + quote.lenderCredit - creditUsed,
    sellerProceeds: quote.price - sellerCreditUsed - quote.sellerBuydownCost,
  };
}
