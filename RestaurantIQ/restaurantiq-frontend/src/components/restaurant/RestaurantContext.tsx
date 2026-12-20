import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { apiJson } from '../../lib/api';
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
  /** Re-fetch from /api/restaurant/me. Call after onboarding completes. */
  refresh: () => Promise<void>;
}

const RestaurantContext = createContext<RestaurantContextType | undefined>(undefined);

export const useRestaurant = () => {
  const ctx = useContext(RestaurantContext);
  if (!ctx) throw new Error('useRestaurant must be used inside RestaurantProvider');
  return ctx;
};

export const RestaurantProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { session, loading: authLoading } = useAuth();
  const [restaurant, setRestaurant] = useState<Restaurant | null>(null);
  const [loading, setLoading] = useState(true);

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
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      // 404 means the user has not created a restaurant yet; any failure
      // leaves the app in that same no-restaurant state.
      setRestaurant(await apiJson<Restaurant>('/api/restaurant/me'));
    } catch {
      setRestaurant(null);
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
          setLoading(false);
        }
        return;
      }
      setLoading(true);
      try {
        const me = await apiJson<Restaurant>('/api/restaurant/me');
        if (!cancelled) setRestaurant(me);
      } catch {
        if (!cancelled) setRestaurant(null);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [authLoading, session]);

  return (
    <RestaurantContext.Provider value={{ restaurant, loading, refresh: fetchMe }}>
      {children}
    </RestaurantContext.Provider>
  );
};
