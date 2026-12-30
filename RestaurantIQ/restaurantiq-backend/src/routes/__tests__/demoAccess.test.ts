/**
 * The demo token reaches real routes without an account, so this checks it can
 * only read, can only see the demo restaurant, and does nothing when the demo is
 * off. Routes are discovered from the routers, so a new endpoint is covered.
 */
jest.mock('../../db', () => {
  const { createFakeSupabase: make } = require('../../services/ingestion/__tests__/fakeSupabase');
  return { supabase: make() };
});
const paidCall = jest.fn();
jest.mock('../../services/anthropicService', () => ({
  ...jest.requireActual('../../services/anthropicService'),
  generateInsights: (...args: unknown[]) => paidCall(...args),
}));

process.env.SUPABASE_SERVICE_ROLE_KEY = 'test';
process.env.TOKEN_ENCRYPTION_KEY = 'a'.repeat(64);
process.env.ANTHROPIC_API_KEY = 'test-key';
// createAiRateLimiter validates the environment when the routers load.
process.env.SUPABASE_URL = 'http://127.0.0.1:1';

import express from 'express';
import request from 'supertest';
import { loadEnv } from '../../config/env';
import { supabase } from '../../db';
import { DEMO_RESTAURANT_ID, DEMO_USER_ID } from '../../services/demo/demoAccount';
import restaurantRoutes from '../restaurant';
import menuItemsRouter from '../menuItems';
import insightsRouter from '../insights';
import squareIntegrationRouter from '../integrations/square';
import doordashIntegrationRouter from '../integrations/doordash';
import syncStatusRouter from '../integrations/syncStatus';
import alertsRouter from '../alerts';
import analyticsRouter from '../analytics';
import marketingRouter from '../marketing';
import chatRouter from '../chat';
import advisorRouter from '../advisor';

const MOUNTS: Array<[string, express.Router]> = [
  ['/api/menu-items', menuItemsRouter],
  ['/api/restaurant', restaurantRoutes],
  ['/api/insights', insightsRouter],
  ['/api/integrations/square', squareIntegrationRouter],
  ['/api/integrations/doordash', doordashIntegrationRouter],
  ['/api/integrations', syncStatusRouter],
  ['/api/alerts', alertsRouter],
  ['/api/analytics', analyticsRouter],
  ['/api/marketing', marketingRouter],
  ['/api/chat', chatRouter],
  ['/api/advisor', advisorRouter],
];
const app = express();
app.use(express.json());
for (const [path, router] of MOUNTS) app.use(path, router);

const ROUTES = MOUNTS.flatMap(([mount, router]) =>
  (router as any).stack
    .filter((layer: any) => layer.route)
    .flatMap((layer: any) =>
      Object.keys(layer.route.methods).map((method) => ({
        method,
        url: `${mount}${layer.route.path === '/' ? '' : layer.route.path}`.replace(/:[^/]+/g, 'x'),
      })),
    ),
);
const WRITES = ROUTES.filter((r) => r.method !== 'get');

const fake = supabase as any;
const send = (method: string, url: string) =>
  (request(app) as any)[method](url).set('Authorization', 'Bearer demo');

beforeEach(() => {
  process.env.DEMO_ENABLED = 'true';
  fake.__reset();
  fake.__seed('restaurants', [
    { id: DEMO_RESTAURANT_ID, user_id: DEMO_USER_ID, name: 'Demo' },
    { id: 'other', user_id: 'someone', name: 'Other' },
  ]);
  fake.__seed('alerts', [
    { id: 'a1', restaurant_id: DEMO_RESTAURANT_ID, created_at: '2027-01-01' },
    { id: 'a2', restaurant_id: 'other', created_at: '2027-01-01' },
  ]);
});

describe('demo access', () => {
  it('finds the write routes', () => {
    expect(WRITES.length).toBeGreaterThan(10);
  });

  it.each(WRITES)('refuses $method $url', async ({ method, url }) => {
    const before = JSON.stringify(fake.__tables);
    const res = await send(method, url).send({});
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ data: null, error: expect.stringContaining('read-only') });
    expect(JSON.stringify(fake.__tables)).toBe(before);
  });

  it.each(ROUTES)('answers 401 to $method $url while the demo is off', async ({ method, url }) => {
    process.env.DEMO_ENABLED = 'false';
    expect((await send(method, url)).status).toBe(401);
  });

  it.each(['', 'TRUE', '1', 'true '])('stays off, and lets the API boot, when DEMO_ENABLED is %j', async (value) => {
    process.env.DEMO_ENABLED = value;
    expect(() => loadEnv()).not.toThrow();
    expect((await send('get', '/api/restaurant/me')).status).toBe(401);
  });

  it('does not show visitors which server runs the scheduler', async () => {
    fake.__seed('scheduler_state', [{ id: 1, leader_instance_id: 'host-123', last_tick_jobs_processed: 7 }]);
    const res = await send('get', '/api/integrations/sync-metrics');
    expect(res.status).toBe(200);
    expect(res.body.data.scheduler).toMatchObject({ leader_instance_id: null, last_tick_jobs_processed: 0 });
  });

  it('reads only the demo restaurant', async () => {
    expect((await send('get', '/api/restaurant/me')).body.data.id).toBe(DEMO_RESTAURANT_ID);
    expect((await send('get', '/api/restaurant/other')).status).toBe(404);
    const alerts = await send('get', '/api/alerts');
    expect(alerts.body.data.map((a: any) => a.id)).toEqual(['a1']);
  });

  it('never generates insights for a demo read, even before the first refresh', async () => {
    fake.__seed('daily_summaries', Array.from({ length: 5 }, (_, i) => ({
      id: `s${i}`, restaurant_id: DEMO_RESTAURANT_ID, menu_item_id: 'm', date: '2099-01-01',
      total_quantity: 1, total_revenue_cents: 1, total_orders: 1,
    })));
    expect((await send('get', '/api/insights')).status).toBe(200);
    expect(paidCall).not.toHaveBeenCalled();
  });
});
