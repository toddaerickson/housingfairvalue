import HousingAffordability from "../charts/HousingAffordability";
import ValuationBridge from "../charts/ValuationBridge";
import RawHistoryCharts from "../charts/RawHistoryCharts";

export default function History() {
  return (
    <div>
      <HousingAffordability />
      <ValuationBridge metric="affordability" />
      <RawHistoryCharts />
    </div>
  );
}
