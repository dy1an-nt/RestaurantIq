import { Request, Response } from 'express';
import { supabase } from '../db';
import { ApiError } from '../middleware/errorHandler';

export const RESTAURANT_COLUMNS =
  'id, name, location, square_location_id, doordash_store_id, pos_connected, delivery_connected';

// These handlers work on the restaurants row itself, so the `user_id` filter in
// each query is the tenant check. Every other tenant-scoped route resolves the
// restaurant through requireRestaurant instead.

export const createRestaurant = async (req: Request, res: Response) => {
  const { name, location, pos_connected, delivery_connected, square_location_id, doordash_store_id } = req.body;
  const userId = req.user?.sub;
  if (!userId) {
    return res.status(401).json({ data: null, error: 'Missing user id on token' });
  }

  // Guard against double-create (network retries, double-click).
  const { data: existing } = await supabase
    .from('restaurants')
    .select('id')
    .eq('user_id', userId)
    .maybeSingle();
  if (existing) {
    return res.status(409).json({ data: null, error: 'A restaurant already exists for this account' });
  }

  const { data, error } = await supabase
    .from('restaurants')
    .insert({
      user_id: userId,
      name,
      location,
      pos_connected: pos_connected || false,
      delivery_connected: delivery_connected || false,
      square_location_id: square_location_id ?? null,
      doordash_store_id: doordash_store_id ?? null,
      created_at: new Date().toISOString()
    })
    .select()
    .single();

  if (error) {
    // Postgres unique_violation → a restaurant already exists for this owner.
    if (error.code === '23505') {
      return res.status(409).json({ data: null, error: 'A restaurant already exists for this account' });
    }
    throw new ApiError(500, 'Failed to create restaurant', { cause: error });
  }

  res.json({ data, error: null });
};

/** Mounted after requireRestaurant(RESTAURANT_COLUMNS), which 404s when there is none. */
export const getMyRestaurant = (req: Request, res: Response) => {
  res.json({ data: req.restaurant, error: null });
};

export const getRestaurant = async (req: Request, res: Response) => {
  const { id } = req.params;
  const userId = req.user?.sub;
  if (!userId) return res.status(401).json({ data: null, error: 'Unauthorized' });

  const { data, error } = await supabase
    .from('restaurants')
    .select(RESTAURANT_COLUMNS)
    .eq('id', id)
    .eq('user_id', userId)
    .maybeSingle();

  // 22P02 = invalid uuid syntax: a malformed :id is a 404, not a 500. The demo
  // makes this reachable without an account, and every 500 is a Sentry event.
  if (error?.code === '22P02') return res.status(404).json({ data: null, error: 'Not found' });
  if (error) throw new ApiError(500, 'Failed to load restaurant', { cause: error });
  if (!data) return res.status(404).json({ data: null, error: 'Not found' });

  res.json({ data, error: null });
};

export const updateRestaurant = async (req: Request, res: Response) => {
  const { id } = req.params;
  const userId = req.user?.sub;
  if (!userId) return res.status(401).json({ data: null, error: 'Unauthorized' });

  const { name, location, doordash_store_id } = req.body;
  const updates: Record<string, unknown> = {};
  if (name !== undefined) updates.name = name;
  if (location !== undefined) updates.location = location;
  if (doordash_store_id !== undefined) updates.doordash_store_id = doordash_store_id;

  const { data, error } = await supabase
    .from('restaurants')
    .update(updates)
    .eq('id', id)
    .eq('user_id', userId)
    .select(RESTAURANT_COLUMNS)
    .maybeSingle();

  if (error) throw new ApiError(500, 'Failed to update restaurant', { cause: error });
  if (!data) return res.status(404).json({ data: null, error: 'Not found' });

  res.json({ data, error: null });
};