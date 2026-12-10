const limits = {
  rate: [0, 30],
  price_growth: [-99, 100],
  income_growth: [-99, 100],
  years: [0, 50],
} as const;

type Assumption = keyof typeof limits;
type Assumptions = Partial<Record<Assumption, string>>;

export function readScenarioLink(hash: string): Assumptions {
  const fields = new URLSearchParams(hash.replace(/^#/, ""));
  if (fields.get("scenario") !== "1") return {};
  const assumptions: Assumptions = {};
  for (const key of Object.keys(limits) as Assumption[]) {
    const value = fields.get(key);
    if (value === null || !/^-?\d+(\.\d+)?$/.test(value)) continue;
    const [low, high] = limits[key];
    const number = Number(value);
    if (number >= low && number <= high) assumptions[key] = value;
  }
  return assumptions;
}

export function scenarioFragment(assumptions: Assumptions) {
  const params = new URLSearchParams({ scenario: "1" });
  for (const key of Object.keys(limits) as Assumption[]) {
    const value = assumptions[key];
    if (value?.trim()) params.set(key, value);
  }
  return "#" + new URLSearchParams({ scenario: "1", ...readScenarioLink(params.toString()) });
}
