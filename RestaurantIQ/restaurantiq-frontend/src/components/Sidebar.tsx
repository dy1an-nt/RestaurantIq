import { useEffect, useRef } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { useAuth } from './auth/AuthContext';
import { useRestaurant } from './restaurant/RestaurantContext';
import { useUnreadAlerts } from '../lib/useUnreadAlerts';
import { useDevMode } from '../lib/useDevMode';
import { useLeave } from '../lib/useLeave';
import Icon, { IconName } from './Icons';
import Logo from './Logo';

interface NavItem {
  label: string;
  path: string;
  icon: IconName;
  end?: boolean;
}

interface NavSection {
  heading: string;
  items: NavItem[];
}

// Grouped, owner-first navigation. Channel Margins is folded into the
// Margins page (tabs); Sync Health is developer-only (appended below when dev
// mode is on); the two "Advisor" items are renamed so their purpose is obvious.
const navSections: NavSection[] = [
  {
    heading: 'Overview',
    items: [
      { label: 'Dashboard', path: '/', icon: 'dashboard', end: true },
      { label: 'Analytics', path: '/analytics', icon: 'analytics' },
      { label: 'Margins', path: '/margins', icon: 'margins' },
      { label: 'Alerts', path: '/alerts', icon: 'alerts' },
    ],
  },
  {
    heading: 'Tools',
    items: [
      { label: 'AI Assistant', path: '/ai', icon: 'insights' },
      { label: 'Forecast', path: '/advisor', icon: 'advisor' },
      { label: 'Marketing', path: '/marketing', icon: 'marketing' },
    ],
  },
  {
    heading: 'Setup',
    items: [{ label: 'Integrations', path: '/integrations', icon: 'integrations' }],
  },
];

// Revealed only when developer mode is enabled in Settings.
const developerSection: NavSection = {
  heading: 'Developer',
  items: [{ label: 'Sync Health', path: '/sync-health', icon: 'sync' }],
};

/** Two-letter initials from a restaurant name ("Bella Trattoria" → "BT"). */
function initials(name: string | undefined): string {
  if (!name) return 'RIQ'.slice(0, 2);
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return 'R';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

const Sidebar = () => {
  const { isDemo } = useAuth();
  const leave = useLeave();
  const { restaurant } = useRestaurant();
  const unread = useUnreadAlerts();
  const [devMode] = useDevMode();
  const { pathname } = useLocation();
  const navRef = useRef<HTMLElement>(null);

  // On phones the nav is a sideways row: keep the current page's link in view.
  useEffect(() => {
    navRef.current
      ?.querySelector('[aria-current="page"]')
      ?.scrollIntoView({ inline: 'center', block: 'nearest' });
  }, [pathname]);

  const source = isDemo ? 'Sample data' : restaurant?.pos_connected ? 'Square' : 'Not connected';
  const metaLine = [restaurant?.location, source].filter(Boolean).join(' · ');

  const sections = devMode ? [...navSections, developerSection] : navSections;

  return (
    <aside className="w-full md:w-[248px] flex-shrink-0 bg-navy-900 text-white flex flex-col md:h-screen md:sticky md:top-0 z-10">
      {/* Brand */}
      <div className="flex items-center gap-3 px-6 pt-4 pb-2 md:pt-6 md:pb-4">
        <Logo size={24} on="dark" />
        <span className="text-[17px] font-semibold tracking-[-0.02em]">RestaurantIQ</span>
      </div>

      {/* A side column from md up; on phones, one row that scrolls sideways. */}
      <nav
        ref={navRef}
        aria-label="Primary"
        className="px-3 pt-1.5 pb-3 flex md:flex-col gap-1 md:flex-1 overflow-x-auto md:overflow-x-visible md:overflow-y-auto"
      >
        {sections.map((section) => (
          <div key={section.heading} className="flex md:flex-col gap-1">
            <div className="hidden md:block px-3 pt-3 pb-1 text-xs font-medium text-navy-200">
              {section.heading}
            </div>
            {section.items.map((item) => {
              const showBadge = item.path === '/alerts' && unread > 0;
              return (
                <NavLink
                  key={item.path}
                  to={item.path}
                  end={item.end}
                  className={({ isActive }) =>
                    `flex items-center gap-3 px-3 py-2 rounded-md text-sm font-medium whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white ${
                      isActive
                        ? 'bg-navy-700 text-white'
                        : 'text-navy-200 hover:bg-navy-800 hover:text-white'
                    }`
                  }
                >
                  <Icon name={item.icon} size={20} />
                  <span>{item.label}</span>
                  {showBadge && (
                    <span
                      aria-label={`${unread} unread`}
                      className="ml-auto inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full bg-accent text-navy-900 text-xs font-semibold"
                    >
                      {unread}
                    </span>
                  )}
                </NavLink>
              );
            })}
          </div>
        ))}
        {/* The account card below is hidden on phones, so Settings (which also
            has Sign out) joins the nav row there. */}
        <NavLink
          to="/settings"
          className={({ isActive }) =>
            `md:hidden flex items-center gap-3 px-3 py-2 rounded-md text-sm font-medium whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white ${
              isActive ? 'bg-navy-700 text-white' : 'text-navy-200 hover:bg-navy-800 hover:text-white'
            }`
          }
        >
          <Icon name="settings" size={20} />
          Settings
        </NavLink>
      </nav>

      {/* Footer */}
      <div className="hidden md:flex p-3 flex-col gap-1">
        <NavLink
          to="/settings"
          aria-label="Settings and account"
          className="flex items-center gap-3 px-3 py-2 rounded-md hover:bg-navy-800 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
        >
          <span className="w-8 h-8 rounded-sm bg-navy-700 text-white text-xs font-semibold flex items-center justify-center flex-shrink-0">
            {initials(restaurant?.name)}
          </span>
          <span className="min-w-0 leading-[1.25]">
            <span className="block text-[13px] font-medium text-white whitespace-nowrap truncate">
              {restaurant?.name ?? 'Your restaurant'}
            </span>
            <span className="block text-xs text-navy-200 whitespace-nowrap truncate">
              {metaLine || '—'}
            </span>
          </span>
          <Icon name="chevron" size={16} className="ml-auto text-navy-200 flex-shrink-0" />
        </NavLink>

        <button
          onClick={() => void leave()}
          className="flex items-center gap-3 px-3 py-2 rounded-md text-sm font-medium text-navy-200 hover:bg-navy-800 hover:text-white transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
        >
          <Icon name="signout" size={20} />
          <span>{isDemo ? 'Exit demo' : 'Sign out'}</span>
        </button>
      </div>
    </aside>
  );
};

export default Sidebar;
