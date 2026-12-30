import { useAuth } from './auth/AuthContext';
import { useLeave } from '../lib/useLeave';

/** Shown on every page of the demo, so sample data is never mistaken for a real restaurant. */
const DemoBanner = () => {
  const { isDemo } = useAuth();
  const leave = useLeave();

  if (!isDemo) return null;

  return (
    <div role="note" className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 sm:gap-6 bg-navy-100 px-4 md:px-8 py-3 text-sm text-ink-2">
      <p>
        <span className="font-semibold text-ink">Demo restaurant.</span>{' '}
        The orders are made up, the AI answers are saved examples, and changes are turned off.
      </p>
      <div className="flex items-center gap-4 flex-shrink-0 font-medium text-navy-700">
        <button type="button" onClick={() => void leave('/signup')} className="rounded-sm hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-navy-500">
          Create account
        </button>
        <button type="button" onClick={() => void leave()} className="rounded-sm hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-navy-500">
          Exit demo
        </button>
      </div>
    </div>
  );
};

export default DemoBanner;
