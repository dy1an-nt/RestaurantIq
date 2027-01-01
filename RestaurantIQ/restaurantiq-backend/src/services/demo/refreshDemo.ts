/**
 * Keeps the public demo restaurant current.
 *
 * Runs at boot and then on a timer while DEMO_ENABLED is true. Each run adds any
 * missing days through the same ingestion code a real sync uses, then rebuilds
 * the alerts, forecast and saved AI answers for today.
 *
 * insights_generation_state is written last and marks the refresh complete. A run
 * that fails part way leaves the old marker, so the next one repeats the work.
 *
 * Every write names DEMO_RESTAURANT_ID. Nothing here takes an id from a caller.
 */
import { supabase } from '../../db';
import { captureBackgroundError } from '../../config/sentry';
import { toUtcDateString, utcDateDaysAgo } from '../../lib/dates';
import { generateAlerts } from '../alertsService';
import { saveForecast } from '../forecastCacheRepo';
import { buildForecast, fetchForecastInputs } from '../forecastService';
import { refreshDailySummaries, upsertOrders } from '../ingestion/persistence';
import type { NormalizedOrder } from '../ingestion/types';
import { computeDedupKey, fetchInsightInputs, getGenerationState } from '../insightsService';
import {
  DEMO_EMAIL,
  DEMO_RESTAURANT_ID,
  DEMO_USER_ID,
  discardedPassword,
  isDemoEnabled,
} from './demoAccount';
import { computeDemoFacts, demoConversation, demoForecastNarrative, demoInsights } from './demoCopy';
import { buildDemoDay, DEMO_MENU } from './demoDataset';

/** Covers the longest dashboard window (90 days). */
const HISTORY_DAYS = 91;
const CHECK_INTERVAL_MS = 10 * 60 * 1000;
const TRAILING_DAYS = 28;
const PROJECTION_DAYS = 7;
const CONVERSATION_ID = 'de300000-0000-4000-8000-000000000003';

const must = (what: string, error: { message: string } | null): void => {
  if (error) throw new Error(`demo ${what} failed: ${error.message}`);
};

/** restaurants.user_id references auth.users, so the demo needs a real user row. */
async function ensureAccount(): Promise<void> {
  const { data, error } = await supabase
    .from('restaurants')
    .select('id')
    .eq('id', DEMO_RESTAURANT_ID)
    .maybeSingle();
  must('restaurant lookup', error);
  if (data) return;

  const { data: existing } = await supabase.auth.admin.getUserById(DEMO_USER_ID);
  if (!existing?.user) {
    const { error: userErr } = await supabase.auth.admin.createUser({
      id: DEMO_USER_ID,
      email: DEMO_EMAIL,
      password: discardedPassword(),
      email_confirm: true,
    });
    must('user create', userErr);
  }

  // No provider is marked connected: the scheduler would try to sync it, and the
  // app would claim a Square or DoorDash connection that does not exist.
  const { error: insErr } = await supabase.from('restaurants').upsert(
    { id: DEMO_RESTAURANT_ID, user_id: DEMO_USER_ID, name: 'The Rustic Fork', location: 'Austin, TX' },
    { onConflict: 'id' },
  );
  must('restaurant create', insErr);
}

async function ensureMenu(): Promise<Map<string, string>> {
  const { data, error } = await supabase
    .from('menu_items')
    .upsert(
      DEMO_MENU.map(({ external_id, name, category, price_cents, cost_cents }) => ({
        restaurant_id: DEMO_RESTAURANT_ID,
        source: 'square',
        external_id,
        name,
        category,
        price_cents,
        cost_cents,
      })),
      { onConflict: 'restaurant_id,source,external_id' },
    )
    .select('id, external_id');
  must('menu upsert', error);
  return new Map((data ?? []).map((row) => [row.external_id as string, row.id as string]));
}

async function writeOrders(fromDaysAgo: number, now: Date, menuIds: Map<string, string>): Promise<void> {
  const orders: NormalizedOrder[] = [];
  for (let age = fromDaysAgo; age >= 0; age--) orders.push(...buildDemoDay(utcDateDaysAgo(age, now)));
  for (const source of ['square', 'doordash'] as const) {
    await upsertOrders(orders.filter((o) => o.order.source === source), menuIds, source);
  }
  // Today is written whole. The demo refreshes once a day, so a half-finished
  // day would leave the daily sales charts ending on a dip until tomorrow.
  await refreshDailySummaries(DEMO_RESTAURANT_ID, {
    from: new Date(`${utcDateDaysAgo(fromDaysAgo, now)}T00:00:00.000Z`),
    to: new Date(`${toUtcDateString(now)}T23:59:59.999Z`),
  }, now);

  const oldest = utcDateDaysAgo(HISTORY_DAYS, now);
  const { error: ordersErr } = await supabase
    .from('orders')
    .delete()
    .eq('restaurant_id', DEMO_RESTAURANT_ID)
    .lt('ordered_at', `${oldest}T00:00:00.000Z`);
  must('old order cleanup', ordersErr);
  const { error: summariesErr } = await supabase
    .from('daily_summaries')
    .delete()
    .eq('restaurant_id', DEMO_RESTAURANT_ID)
    .lt('date', oldest);
  must('old summary cleanup', summariesErr);
}

async function writeAlerts(): Promise<void> {
  // generateAlerts skips a dish it already flagged this week, so yesterday's
  // alerts would keep yesterday's figures. Clear them and evaluate again.
  const { error } = await supabase.from('alerts').delete().eq('restaurant_id', DEMO_RESTAURANT_ID);
  must('alert cleanup', error);
  await generateAlerts(DEMO_RESTAURANT_ID);
}

async function writeForecast(startedAt: string): Promise<void> {
  const inputs = await fetchForecastInputs(DEMO_RESTAURANT_ID);
  const forecast = buildForecast(inputs, TRAILING_DAYS, PROJECTION_DAYS);
  await saveForecast(
    DEMO_RESTAURANT_ID,
    { generated_at: new Date().toISOString(), ...forecast, narrative: demoForecastNarrative(forecast.items) },
    { input: 0, output: 0 },
    TRAILING_DAYS,
    PROJECTION_DAYS,
  );
  const { error } = await supabase
    .from('forecast_cache')
    .delete()
    .eq('restaurant_id', DEMO_RESTAURANT_ID)
    .lt('generated_at', startedAt);
  must('old forecast cleanup', error);
}

async function writeSavedAnswers(now: Date, startedAt: string): Promise<void> {
  const facts = computeDemoFacts(now);
  const { meta } = await fetchInsightInputs(DEMO_RESTAURANT_ID);

  const seenAt = new Date().toISOString();
  const { error: insightErr } = await supabase.from('insights').upsert(
    demoInsights(facts).map((insight) => {
      const { menu_item_name: _name, ...fields } = insight;
      return {
        restaurant_id: DEMO_RESTAURANT_ID,
        dedup_key: computeDedupKey(insight),
        ...fields,
        status: 'active',
        last_seen_at: seenAt,
      };
    }),
    { onConflict: 'restaurant_id,dedup_key' },
  );
  must('insight upsert', insightErr);
  const { error: staleErr } = await supabase
    .from('insights')
    .delete()
    .eq('restaurant_id', DEMO_RESTAURANT_ID)
    .lt('last_seen_at', startedAt);
  must('old insight cleanup', staleErr);

  const conversation = demoConversation(facts);
  const { error: convErr } = await supabase.from('chat_conversations').upsert(
    { id: CONVERSATION_ID, restaurant_id: DEMO_RESTAURANT_ID, title: conversation.title, updated_at: seenAt },
    { onConflict: 'id' },
  );
  must('conversation upsert', convErr);
  const { error: msgErr } = await supabase.from('chat_messages').upsert(
    conversation.messages.map((message, i) => ({
      id: `de300000-0000-4000-8000-0000000001${String(i).padStart(2, '0')}`,
      conversation_id: CONVERSATION_ID,
      restaurant_id: DEMO_RESTAURANT_ID,
      ...message,
      // One second apart, because messages are ordered by created_at.
      created_at: new Date(now.getTime() - (conversation.messages.length - i) * 1000).toISOString(),
    })),
    { onConflict: 'id' },
  );
  must('message upsert', msgErr);

  const { error: stateErr } = await supabase.from('insights_generation_state').upsert(
    {
      restaurant_id: DEMO_RESTAURANT_ID,
      last_generated_at: now.toISOString(),
      last_meta: { ...meta, source: 'Sample sales data' },
      updated_at: seenAt,
    },
    { onConflict: 'restaurant_id' },
  );
  must('refresh marker', stateErr);
}

/** Brings the demo up to date. Returns false when today is already complete. */
export async function refreshDemo(now: Date = new Date()): Promise<boolean> {
  const startedAt = new Date().toISOString();
  const state = await getGenerationState(DEMO_RESTAURANT_ID);
  const today = toUtcDateString(now);
  const lastDate = state ? toUtcDateString(new Date(state.last_generated_at)) : null;
  if (lastDate === today) return false;

  await ensureAccount();
  const menuIds = await ensureMenu();
  const missingDays = lastDate
    ? Math.round((Date.parse(today) - Date.parse(lastDate)) / 86_400_000)
    : HISTORY_DAYS;
  await writeOrders(Math.min(HISTORY_DAYS, Math.max(0, missingDays)), now, menuIds);
  await writeAlerts();
  await writeForecast(startedAt);
  await writeSavedAnswers(now, startedAt);
  return true;
}

let timer: NodeJS.Timeout | null = null;
let running = false;

async function tick(): Promise<void> {
  if (running) return;
  running = true;
  const started = Date.now();
  try {
    if (await refreshDemo()) {
      console.error(JSON.stringify({ event: 'DEMO_REFRESHED', ts: new Date().toISOString(), ms: Date.now() - started }));
    }
  } catch (err) {
    // The demo must never take the API down with it.
    console.error(JSON.stringify({ event: 'DEMO_REFRESH_FAILED', ts: new Date().toISOString(), message: (err as Error).message }));
    captureBackgroundError(err, { kind: 'demoRefresh' });
  } finally {
    running = false;
  }
}

export function startDemoRefresh(): void {
  if (timer || !isDemoEnabled()) return;
  void tick();
  timer = setInterval(() => void tick(), CHECK_INTERVAL_MS);
  timer.unref();
}

export function stopDemoRefresh(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
