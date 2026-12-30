import { Link } from 'react-router-dom';
import { useAuth } from '../components/auth/AuthContext';
import { useRestaurant } from '../components/restaurant/RestaurantContext';
import { useDevMode } from '../lib/useDevMode';
import { useLeave } from '../lib/useLeave';
import Icon from '../components/Icons';

/**
 * Settings.
 *
 * A lightweight account/restaurant hub reached from the sidebar's account card —
 * deliberately NOT a top-level nav item, so it doesn't add to the owner's daily
 * navigation. It also hosts the developer-mode toggle that reveals engineering
 * surfaces (Sync Health), keeping those out of the owner's way by default.
 */
const Row = ({ label, value }: { label: string; value: string }) => (
  <div className="flex items-center justify-between px-6 py-3 border-t border-line">
    <span className="text-sm text-ink-3">{label}</span>
    <span className="text-sm font-medium text-ink text-right truncate ml-4">{value}</span>
  </div>
);

const Settings = () => {
  const { user, isDemo } = useAuth();
  const leave = useLeave();
  const { restaurant } = useRestaurant();
  const [devMode, setDevMode] = useDevMode();

  const posStatus = isDemo ? 'Sample data' : restaurant?.pos_connected ? 'Square connected' : 'Not connected';
  const deliveryStatus = isDemo ? 'Sample data' : restaurant?.delivery_connected ? 'DoorDash connected' : 'Not connected';

  return (
    <div className="max-w-2xl">
      <div className="mb-6">
        <h1 className="text-2xl font-semibold tracking-[-0.02em] text-ink">Settings</h1>
        <p className="mt-1 text-sm text-ink-3">
          Account, restaurant, and developer options
        </p>
      </div>

      {/* Account */}
      <section className="bg-surface rounded-lg shadow-panel mb-6">
        <div className="px-6 pt-4 pb-2">
          <h2 className="text-base font-semibold text-ink">Account</h2>
        </div>
        <Row label="Email" value={user?.email ?? '—'} />
      </section>

      {/* Restaurant */}
      <section className="bg-surface rounded-lg shadow-panel mb-6">
        <div className="px-6 pt-4 pb-2 flex items-center justify-between">
          <h2 className="text-base font-semibold text-ink">Restaurant</h2>
          <Link to="/integrations" className="text-[13px] font-medium text-navy-700 hover:underline">
            Manage integrations
          </Link>
        </div>
        <Row label="Name" value={restaurant?.name ?? '—'} />
        <Row label="Location" value={restaurant?.location ?? '—'} />
        <Row label="Point of sale" value={posStatus} />
        <Row label="Delivery" value={deliveryStatus} />
      </section>

      {/* Developer */}
      <section className="bg-surface rounded-lg shadow-panel mb-6">
        <div className="px-6 pt-4 pb-2">
          <h2 className="text-base font-semibold text-ink">Developer</h2>
        </div>
        <div className="flex items-center justify-between px-6 pt-2 pb-6">
          <div className="pr-4">
            <p className="text-sm font-semibold text-ink">Show developer tools</p>
            <p className="text-[13px] text-ink-3 mt-0.5">
              Reveals engineering surfaces like Sync Health in the sidebar. Off by default.
              These are diagnostics, not business analytics.
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={devMode}
            aria-label="Show developer tools"
            onClick={() => setDevMode(!devMode)}
            className={`relative inline-flex h-6 w-11 flex-shrink-0 items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-navy-500 focus-visible:ring-offset-2 ${
              devMode ? 'bg-navy-700' : 'bg-navy-200'
            }`}
          >
            <span
              className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
                devMode ? 'translate-x-[22px]' : 'translate-x-0.5'
              }`}
            />
          </button>
        </div>
      </section>

      <button
        onClick={() => void leave()}
        className="inline-flex items-center gap-2 px-4 py-2 rounded-md border border-line text-sm font-medium text-ink-2 hover:bg-canvas transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-navy-500"
      >
        <Icon name="signout" size={16} />
        {isDemo ? 'Exit demo' : 'Sign out'}
      </button>
    </div>
  );
};

export default Settings;
