import { useEffect, useState } from 'react';

/**
 * Counts how many times the user has come back to this browser tab. Add it to an
 * effect's dependencies to load something again on return, without reloading the page.
 */
export function useTabReturns(): number {
  const [returns, setReturns] = useState(0);

  useEffect(() => {
    const onChange = () => {
      if (document.visibilityState === 'visible') setReturns((n) => n + 1);
    };
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, []);

  return returns;
}
