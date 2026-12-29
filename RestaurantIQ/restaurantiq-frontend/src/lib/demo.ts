import type { Session } from '@supabase/supabase-js';
import { supabase } from './supabase';

/**
 * The public demo.
 *
 * The backend accepts one fixed token for its read-only sample restaurant
 * (docs/demo.md), so a visitor needs no Supabase account. The flag lives in
 * sessionStorage: it survives a reload, stays in one tab, and leaves a real
 * sign-in in any other tab alone.
 */
const KEY = 'riq_demo';

/**
 * Null until first read. The answer is kept here as well as in sessionStorage, so
 * a browser that blocks storage cannot show the demo while requests go out with a
 * real user's token.
 */
let active: boolean | null = null;

export const DEMO_READ_ONLY = 'The demo is read-only, so this was not saved.';

export const DEMO_SESSION = {
  access_token: 'demo',
  token_type: 'bearer',
  user: { id: 'demo', email: 'demo@example.test' },
} as Session;

export function isDemoActive(): boolean {
  if (active === null) {
    try {
      active = sessionStorage.getItem(KEY) === '1';
    } catch {
      active = false;
    }
  }
  return active;
}

export function setDemoActive(on: boolean): void {
  active = on;
  try {
    if (on) sessionStorage.setItem(KEY, '1');
    else sessionStorage.removeItem(KEY);
  } catch {
    /* sessionStorage unavailable: the demo lasts until the next reload */
  }
}

/** The session requests should use: the demo's while it is open, else Supabase's. */
export async function currentSession(): Promise<Session | null> {
  if (isDemoActive()) return DEMO_SESSION;
  const { data: { session } } = await supabase.auth.getSession();
  return session;
}
