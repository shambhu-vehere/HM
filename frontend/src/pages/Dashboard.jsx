import HighBandwidthProbes from "../components/HighBandwidthProbes";
import HighFileCountBox from "../components/HighFIleCount";
import HighFileCountLogstash from "../components/HighFileCountLogstash";
import ServicesDownBox from "../components/ServicesDownBox";
// import LoadBalancerPage from "./LoadBalancerPage";

const Dashboard = () => {
  return (
    <div className="flex-1 min-h-0 flex flex-col p-4 bg-gray-100 dark:bg-gray-900">
      <div className="flex-1 min-h-0 grid grid-cols-2 gap-4 grid-rows-2 w-full">
        <div className="min-h-0 flex flex-col">
          <ServicesDownBox />
        </div>
        <div className="min-h-0 flex flex-col">
          <HighFileCountBox />
        </div>
        <div className="min-h-0 flex flex-col">
          <HighFileCountLogstash />
        </div>
        <div className="min-h-0 flex flex-col">
          <HighBandwidthProbes />
        </div>
      </div>
    </div>
  );
};

export default Dashboard;
