import { Link } from 'react-router-dom';
import MenuItemsTable from '../components/MenuItemsTable';
import DashboardKpis from '../components/DashboardKpis';
import DashboardPriority from '../components/DashboardPriority';
import Icon from '../components/Icons';
import LastSyncedIndicator from '../components/LastSyncedIndicator';

// Dashboard sections are ordered to answer an owner's three questions in turn
//: what needs attention today (priority strip) → how am I doing
// (KPIs) → the detail behind it (menu table). The revenue methodology note was
// removed as a duplicate — the same explanation now lives only in the Menu
// sales tooltip, reducing clutter.
const Dashboard = () => (
  <div className="max-w-[1240px] mx-auto flex flex-col gap-6">
    <header className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <h1 className="text-[24px] font-semibold tracking-[-0.02em] text-ink">Menu performance</h1>
        {/* A label, not a control: every surface uses a fixed 30-day window. */}
        <span className="px-3 py-1 rounded-full bg-navy-100 text-[13px] font-medium text-ink-2">Last 30 days</span>
        <LastSyncedIndicator />
      </div>
      <Link
        to="/integrations"
        className="inline-flex items-center justify-center gap-2 h-10 px-5 rounded-[10px] bg-navy-700 text-white text-sm font-medium hover:bg-navy-800 transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-navy-500 focus-visible:ring-offset-2"
      >
        <Icon name="sync" size={17} />
        Run sync
      </Link>
    </header>
    <DashboardPriority />
    <DashboardKpis />
    <MenuItemsTable />
  </div>
);

export default Dashboard;
