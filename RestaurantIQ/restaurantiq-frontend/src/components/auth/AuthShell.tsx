import { Link } from 'react-router-dom';
import Logo from '../Logo';

interface AuthShellProps {
  mode: 'login' | 'signup';
  hideTabs?: boolean;
  children: React.ReactNode;
}

/**
 * Split-screen auth layout: a navy brand/marketing panel on the left and a
 * centered form column on the right. The segmented tab control maps directly
 * to the existing `/login` and `/signup` routes.
 */
const AuthShell = ({ mode, hideTabs = false, children }: AuthShellProps) => {
  const isLogin = mode === 'login';

  return (
    <div className="flex min-h-screen w-full bg-surface text-ink">
      {/* Brand panel */}
      <div className="hidden lg:flex w-[42%] flex-shrink-0 bg-navy-700 text-white p-12 flex-col">

        <Link to="/" className="flex items-center gap-3 hover:opacity-80 transition-opacity">
          <Logo size={28} on="dark" />
          <span className="text-[19px] font-semibold tracking-[-0.03em]">RestaurantIQ</span>
        </Link>

        <div className="mt-auto">
          <h2 className="text-[32px] leading-[1.15] font-semibold tracking-tighter max-w-[13ch]">
            Know what to promote, cut, or reprice.
          </h2>
          <p className="mt-4 text-sm leading-[1.55] text-white/70 max-w-[34ch]">
            RestaurantIQ syncs your POS and delivery orders, then turns the numbers into plain-English decisions.
          </p>
          <ul className="mt-8 border-t border-white/15 divide-y divide-white/15 text-sm text-white/80 max-w-[42ch]">
            <li className="py-3">Rank every dish by sales, orders, and margin after cost</li>
            <li className="py-3">See your busiest hours by day of the week</li>
            <li className="py-3">Get an alert when a dish stops selling or trends down</li>
          </ul>
        </div>
      </div>

      {/* Form column */}
      <div className="flex-1 flex items-center justify-center p-6 sm:p-12">
        <div className="w-full max-w-[380px]">
          {/* Tab switch */}
          {!hideTabs && <div className="flex gap-1 bg-canvas border border-line rounded-md p-1 mb-8">
            <Link
              to="/login"
              className={`flex-1 text-center py-2 rounded-sm text-sm font-medium transition-colors ${
                isLogin ? 'bg-surface text-navy-700 shadow-sm' : 'text-ink-3 hover:text-ink-2'
              }`}
            >
              Sign in
            </Link>
            <Link
              to="/signup"
              className={`flex-1 text-center py-2 rounded-sm text-sm font-medium transition-colors ${
                !isLogin ? 'bg-surface text-navy-700 shadow-sm' : 'text-ink-3 hover:text-ink-2'
              }`}
            >
              Create account
            </Link>
          </div>}

          {children}
        </div>
      </div>
    </div>
  );
};

export default AuthShell;
