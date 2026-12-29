import { useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../components/auth/AuthContext';

/**
 * Signs out, or leaves the demo. A demo visitor goes to `demoPath`, because a
 * protected page would otherwise send them to a login form they have no use for.
 */
export function useLeave(): (demoPath?: string) => Promise<void> {
  const { isDemo, signOut } = useAuth();
  const navigate = useNavigate();

  return useCallback(async (demoPath = '/') => {
    // Navigate first: the redirect to /login runs as soon as the session is gone.
    if (isDemo) navigate(demoPath);
    await signOut();
  }, [isDemo, navigate, signOut]);
}
