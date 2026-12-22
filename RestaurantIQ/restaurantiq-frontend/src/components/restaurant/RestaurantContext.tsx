import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { ApiError, apiJson } from '../../lib/api';
import { supabase } from '../../lib/supabase';

export interface Restaurant {
  id: string;
  name: string;
  location: string | null;
  square_location_id: string | null;
  doordash_store_id: string | null;
  pos_connected: boolean;
  delivery_connected: boolean;
}

interface RestaurantContextType {
  restaurant: Restaurant | null;
  loading: boolean;
  /**
   * True when /api/restaurant/me failed for any reason other than a 404 (the
   * backend asleep or redeploying, a network error, a 5xx). Only a 404 means
   * "no restaurant yet"; anything else must not send the user to onboarding.
   */
  loadFailed: boolean;
  /** Re-fetch from /api/restaurant/me. Call after onboarding completes. */
  refresh: () => Promise<void>;
}

const RestaurantContext = createContext<RestaurantContextType | undefined>(undefined);

export const useRestaurant = () => {
  const ctx = useContext(RestaurantContext);
  if (!ctx) throw new Error('useRestaurant must be used inside RestaurantProvider');
  return ctx;
};

/** A 404 from /me is the one answer that means the user has no restaurant yet. */
const isNoRestaurant = (err: unknown) => err instanceof ApiError && err.status === 404;

export const RestaurantProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { session, loading: authLoading } = useAuth();
  const [restaurant, setRestaurant] = useState<Restaurant | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);

  // Track which user ID we last rendered for. When it changes to a non-null
  // value we call setLoading(true) *during the render* so React re-renders
  // this component before painting any children. This prevents RequireRestaurant
  // from ever seeing loading:false + restaurant:null with a live session, which
  // was causing a flash redirect to /onboarding on every login.
  const [prevUserId, setPrevUserId] = useState<string | null>(() => session?.user.id ?? null);
  const currentUserId = session?.user.id ?? null;
  if (currentUserId !== prevUserId) {
    setPrevUserId(currentUserId);
    if (currentUserId !== null) {
      setLoading(true);
    }
  }

  const fetchMe = useCallback(async () => {
    const { data: { session: currentSession } } = await supabase.auth.getSession();
    if (!currentSession) {
      setRestaurant(null);
      setLoadFailed(false);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      setRestaurant(await apiJson<Restaurant>('/api/restaurant/me'));
      setLoadFailed(false);
    } catch (err) {
      setRestaurant(null);
      setLoadFailed(!isNoRestaurant(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (authLoading) return;
    let cancelled = false;
    (async () => {
      if (!session) {
        if (!cancelled) {
          setRestaurant(null);
          setLoadFailed(false);
          setLoading(false);
        }
        return;
      }
      setLoading(true);
      try {
        const me = await apiJson<Restaurant>('/api/restaurant/me');
        if (!cancelled) {
          setRestaurant(me);
          setLoadFailed(false);
        }
      } catch (err) {
        if (!cancelled) {
          setRestaurant(null);
          setLoadFailed(!isNoRestaurant(err));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [authLoading, session]);

  return (
    <RestaurantContext.Provider value={{ restaurant, loading, loadFailed, refresh: fetchMe }}>
      {children}
    </RestaurantContext.Provider>
  );
};
