// In a Vercel ignore command, exit 0 skips a deployment and exit 1 permits it.
if (process.env.VERCEL_ENV !== "production") process.exit(1);

try {
  const base = process.env.VITE_API_BASE?.replace(/\/$/, "");
  if (!base) throw new Error("production VITE_API_BASE is unset");
  const response = await fetch(`${base}/openapi.json`, { signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error(`production API returned ${response.status}`);
  const { paths } = await response.json();
  const supportsRelease = ["/history/affordability", "/history/observations", "/history/bridge"]
    .every((path) => paths?.[path]?.get)
    && paths?.["/sensitivity/montecarlo"]?.post?.parameters?.some((p) => p.name === "price_growth")
    && paths?.["/history/bridge"]?.get?.parameters?.some((p) => p.name === "metric");
  if (!supportsRelease) throw new Error("production API must be updated before this dashboard");
  process.exitCode = 1;
} catch (error) {
  console.log(`Keeping the current production dashboard: ${error.message}`);
}
