import KpiStrip from "../components/KpiStrip";
import RegimeCards from "../components/RegimeCards";
import CompositeHistory from "../charts/CompositeHistory";
import CompositeDistribution from "../charts/CompositeDistribution";
import LensDecomposition from "../charts/LensDecomposition";
import ValuationBridge from "../charts/ValuationBridge";

export default function ValuationScore() {
  return (
    <div>
      <KpiStrip />
      <CompositeHistory />
      <ValuationBridge />
      <LensDecomposition />
      <CompositeDistribution />
      <RegimeCards />
    </div>
  );
}
