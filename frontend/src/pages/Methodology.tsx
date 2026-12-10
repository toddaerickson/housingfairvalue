export default function Methodology() {
  return (
    <div className="chart-card" style={{ maxWidth: 760 }}>
      <h2>Methodology</h2>
      <h3 id="glossary">Glossary</h3>
      <dl>
        <dt><strong>Housing affordability (33% payment target)</strong></dt>
        <dd>
          Affordable price is the home price at which monthly principal, interest, property tax,
          and insurance equal 33% of gross monthly household income. The model uses a 30-year
          fixed mortgage with 20% down, annual property tax of 1.25% of price, and annual insurance
          of 0.35% of price. Affordable price = (0.33 × annual household income ÷ 12) ÷ monthly
          payment per dollar of home price. Required price change = (affordable price ÷ observed
          median new-home price − 1) × 100. A negative result indicates the needed price cut.
        </dd>
        <dt><strong>Housing valuation score</strong></dt>
        <dd>
          A historical comparison of three equally weighted measures: housing payments relative
          to income, home prices relative to income, and home prices relative to owners’ equivalent
          rent. Each measure is standardized against its historical average and variation. The
          average standardized result is multiplied by 28 and displayed in score points.
          Zero is the historical benchmark. The score has no direct dollar or price-change conversion.
        </dd>
        <dt><strong>Percentile rank</strong></dt>
        <dd>The position of a valuation score within the historical distribution of scores.</dd>
      </dl>

      <h3>Pre-1984 income stitch</h3>
      <p>
        FRED's median household income series (MEHOINUSA646N) starts in 1984.
        For the 1980-1983 window we backfill with real disposable personal
        income per capita (A229RX0), scaled to dollar-match the household
        income series at the January 1984 splice point. This is a stitch, not
        a reconstruction — the level is right but the methodology shift can
        introduce small distortions in pre-1984 readings.
      </p>

      <h3>Recent income is an estimate</h3>
      <p>
        Median household income is published once a year, about nine months
        after the year ends. For the months since the last published year, we
        grow the last published value by nominal disposable income per person
        (real disposable personal income per capita, A229RX0, times CPI). Each
        estimate is replaced by the published figure when FRED releases it, so
        recent readings can be revised. Tested on 2015–2025, the estimate came
        within 4% of the published figure in 8 of 11 years. It ran 6.6% low
        in 2019 and overstated 2020 and 2021, when stimulus payments lifted
        disposable income.
      </p>

      <h3>Resampling</h3>
      <p>
        Each quarterly new-home sale price is applied to the three months in its reporting quarter. Annual published income fills its
        reporting year, and subsequent income values are estimated monthly. The valuation starts
        with the first month for which all three components can be calculated.
      </p>

      <h3>Data sources</h3>
      <ul>
        <li>The U.S. Census Bureau and HUD provide the
          {" "}<a href="https://fred.stlouisfed.org/series/MSPUS">national median sale price of new houses sold (MSPUS)</a>
          {" "}via FRED, in nominal USD per home. The quarterly series is not seasonally adjusted.</li>
        <li>NBER — recession dates (overlay only)</li>
      </ul>

      <h3>Benchmark coverage</h3>
      <p>
        The benchmark starts with the first month that has all required inputs.
        Seasonality and the mix of homes sold can move the median. The historical
        reference checkpoints were calibrated to this new-home price series.
      </p>
    </div>
  );
}
