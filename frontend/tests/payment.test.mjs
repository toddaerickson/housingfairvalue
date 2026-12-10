import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import test from "node:test";
import ts from "typescript";

async function load(name) {
  const source = await readFile(new URL(`../src/lib/${name}.ts`, import.meta.url), "utf8");
  const js = ts.transpile(source, { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext });
  return import("data:text/javascript," + encodeURIComponent(js));
}
const { comparePayment } = await load("payment");
const { readScenarioLink, scenarioFragment } = await load("scenarioLink");

const base = {
  price: 400000, rate: 6, years: 30, downPct: 20,
  tax: 5000, insurance: 1400, hoa: 0, mortgageInsurance: 0,
  eligibleCosts: 5000, otherCosts: 1500, sellerCredit: 1000, lenderCredit: 0,
  sellerBuydownCost: 0, firstYearSubsidy: 0, secondYearSubsidy: 0,
};

test("conventional quote agrees with hand-calculated payment and cash", () => {
  const q = comparePayment(base, 96000, 33);
  assert.ok(Math.abs(q.payment - 2451.90) < 0.01);
  assert.equal(q.cashToClose, 85500);
  assert.equal(q.sellerProceeds, 399000);
  const atMaximum = comparePayment({ ...base, price: q.maximumPrice }, 96000, 33);
  assert.ok(Math.abs(atMaximum.payment - 2640) < 0.01);
});

test("credits don't reduce down payment and temporary subsidies expire", () => {
  const q = comparePayment({
    ...base, lenderCredit: 1000, sellerCredit: 7000, sellerBuydownCost: 6000,
    firstYearSubsidy: 300, secondYearSubsidy: 150,
  }, 96000, 33);
  assert.equal(q.cashToClose, 81500);
  assert.equal(q.unusedCredit, 3000);
  assert.equal(q.sellerProceeds, 390000);
  assert.equal(q.payment - q.firstYearPayment, 300);
  assert.equal(q.payment - q.secondYearPayment, 150);
});

test("handles zero rates, cash purchases, impossible budgets, and invalid entries", () => {
  assert.equal(comparePayment({ ...base, rate: 0 }, 96000, 33).principalAndInterest, 320000 / 360);
  const cash = comparePayment({ ...base, downPct: 100, mortgageInsurance: 100 }, 96000, 33);
  assert.equal(cash.payment, 6400 / 12);
  assert.equal(cash.maximumPrice, null);
  assert.equal(comparePayment({ ...base, downPct: 100, tax: 18000, insurance: 0 }, 60000, 30).maximumPrice, null);
  assert.equal(comparePayment({ ...base, price: Number.MAX_VALUE }, 96000, 33), null);
  assert.equal(comparePayment({ ...base, hoa: 3000 }, 96000, 33).maximumPrice, 0);
  assert.equal(comparePayment({ ...base, firstYearSubsidy: 10000 }, 96000, 33), null);
  assert.equal(comparePayment({ ...base, price: -1 }, 96000, 33), null);
});

test("scenario links are versioned and allowlist nonpersonal assumptions", () => {
  const hash = scenarioFragment({ rate: "6", price_growth: "-3", income: "96000", name: "someone" });
  assert.deepEqual(readScenarioLink(hash), { rate: "6", price_growth: "-3" });
  assert.equal(hash.includes("96000"), false);
  assert.equal(hash.includes("someone"), false);
  assert.deepEqual(readScenarioLink("#scenario=1&rate=31&years=NaN&income_growth=3"), { income_growth: "3" });
  assert.deepEqual(readScenarioLink("#scenario=2&rate=6"), {});
});
