import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { User, Session, AuthError } from '@supabase/supabase-js';
import { supabase } from '../../lib/supabase';
import { currentSession, DEMO_SESSION, isDemoActive, setDemoActive } from '../../lib/demo';

interface AuthContextType {
  user: User | null;
  session: Session | null;
  loading: boolean;
  /** True while this tab is showing the public demo restaurant. */
  isDemo: boolean;
  startDemo: () => void;
  signUp: (email: string, password: string) => Promise<{ error: AuthError | null }>;
  signIn: (email: string, password: string) => Promise<{ error: AuthError | null }>;
  signOut: () => Promise<void>;
  resetPasswordForEmail: (email: string) => Promise<{ error: AuthError | null }>;
  updatePassword: (password: string) => Promise<{ error: AuthError | null }>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};

/**
 * Supabase reports the session again each time the tab becomes visible and after
 * each token refresh. Pages reload when `session` changes, which would clear what
 * the user typed or generated, so keep the same object while it is the same user.
 * Requests are not affected: they read the latest token from Supabase.
 */
const keepSameUser = (next: Session | null) => (prev: Session | null) =>
  prev && prev.user.id === next?.user.id ? prev : next;

interface AuthProviderProps {
  children: React.ReactNode;
}

export const AuthProvider: React.FC<AuthProviderProps> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;

    // Get initial session
    currentSession().then((session) => {
      // The demo can open while Supabase is still answering. Its late "nobody is
      // signed in" must not close the demo again.
      if (cancelled || (isDemoActive() && session !== DEMO_SESSION)) return;
      setSession(keepSameUser(session));
      setUser(session?.user ?? null);
      setLoading(false);
    });

    // Listen for auth changes
    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      async (_event, session) => {
        // Supabase reports its own session, or none, while the demo is open.
        if (cancelled || isDemoActive()) return;
        setSession(keepSameUser(session));
        setUser(session?.user ?? null);
        setLoading(false);
      }
    );

    return () => {
      cancelled = true;
      subscription.unsubscribe();
    };
  }, []);

  const startDemo = useCallback(() => {
    setDemoActive(true);
    setSession(DEMO_SESSION);
    setUser(DEMO_SESSION.user);
    setLoading(false);
  }, []);

  /** Leaves the demo and goes back to whoever is signed in on this browser. */
  const endDemo = async () => {
    if (!isDemoActive()) return;
    // Hide the demo pages first. Once the flag is off, requests carry the real
    // user's token, so nothing on the demo screens may still be clickable.
    setLoading(true);
    setDemoActive(false);
    const real = await currentSession();
    setSession(real);
    setUser(real?.user ?? null);
    setLoading(false);
  };

  const signUp = async (email: string, password: string) => {
    await endDemo();
    const { error } = await supabase.auth.signUp({
      email,
      password,
    });
    return { error };
  };

  const signIn = async (email: string, password: string) => {
    await endDemo();
    const { error } = await supabase.auth.signInWithPassword({
      email,
      password,
    });
    return { error };
  };

  const signOut = async () => {
    // Leaving the demo must not sign a real user out of their own account.
    if (isDemoActive()) return endDemo();
    await supabase.auth.signOut();
  };

  const resetPasswordForEmail = async (email: string) => {
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: `${window.location.origin}/reset-password`,
    });
    return { error };
  };

  const updatePassword = async (password: string) => {
    const { error } = await supabase.auth.updateUser({ password });
    if (!error) await endDemo();
    return { error };
  };

  const value = {
    user,
    session,
    loading,
    isDemo: session === DEMO_SESSION,
    startDemo,
    signUp,
    signIn,
    signOut,
    resetPasswordForEmail,
    updatePassword,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};