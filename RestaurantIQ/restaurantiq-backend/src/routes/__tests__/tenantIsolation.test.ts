/**
 * Cross-router tenant-isolation sweep (engineering review H5).
 *
 * The insights suite introduced the HTTP harness; this file extends it to the
 * ENTIRE mounted route surface. Three layers of guarantee:
 *
 *   1. Auth sweep — every route on every router is discovered by introspecting
 *      the Express route tables (so a newly added endpoint is swept
 *      automatically, no manual list to forget) and must 401 without a token.
 *   2. No-restaurant sweep — every route behind requireRestaurant must 404 for
 *      an authenticated user with no restaurant row.
 *   3. Wrong-tenant matrix — for every route that touches a tenant-scoped
 *      resource via URL param or body, a valid token for user A against user
 *      B's resource must 404 AND leave B's rows untouched. Reads must
 *      never include B's rows.
 *
 * Real code under test: authMiddleware (actual HS256 JWT verification),
 * requireRestaurant, every router, chatService's ownership check, and real
 * AES-GCM token encryption on the integrations routes. Mocked: the DB (fake
 * Supabase), rate limiters, the chat daily cap, and every paid AI/sync call —
 * none of which is the boundary under test, and none of which is reachable in
 * a wrong-tenant request anyway (that's what these tests prove).
 */
jest.mock('../../db', () => {
  const { createFakeSupabase: make } = require('../../services/ingestion/__tests__/fakeSupabase');
  return { supabase: make() };
});

jest.mock('../../middleware/rateLimit', () => ({
  createAiRateLimiter:
    () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));

jest.mock('../../middleware/chatDailyCap', () => ({
  chatDailyCap: (_req: unknown, _res: unknown, next: () => void) => next(),
  getChatUsage: jest.fn(async () => ({
    messagesToday: 0,
    dailyCap: 30,
    resetsAt: '2099-01-01T00:00:00.000Z',
  })),
}));

const generateInsightsMock = jest.fn();
jest.mock('../../services/anthropicService', () => ({
  ...jest.requireActual('../../services/anthropicService'),
  generateInsights: (...args: unknown[]) => generateInsightsMock(...args),
}));

const generateMarketingCopyMock = jest.fn();
jest.mock('../../services/marketingService', () => ({
  generateMarketingCopy: (...args: unknown[]) => generateMarketingCopyMock(...args),
}));

const syncIntegrationMock = jest.fn();
jest.mock('../../services/syncScheduler', () => ({
  syncIntegration: (...args: unknown[]) => syncIntegrationMock(...args),
}));

// HS256 auth mode: SUPABASE_URL must be unset BEFORE the auth middleware first
// resolves its mode (it caches after the first request). The encryption key
// makes the integrations routes exercise REAL token crypto.
delete process.env.SUPABASE_URL;
// No Square app credentials, so a disconnect test that does not stub fetch can
// never reach the real Square revoke endpoint.
for (const key of [
  'SQUARE_APPLICATION_ID',
  'SQUARE_APPLICATION_SECRET',
  'SQUARE_CLIENT_ID',
  'SQUARE_CLIENT_SECRET',
]) {
  delete process.env[key];
}
process.env.SUPABASE_JWT_SECRET = 'test-secret';
process.env.TOKEN_ENCRYPTION_KEY = 'a'.repeat(64);
process.env.ANTHROPIC_API_KEY = 'test-key';

import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { supabase } from '../../db';
import { encryptToken } from '../../lib/tokenCrypto';
import restaurantRoutes from '../restaurant';
import menuItemsRouter, { legacyMenuItemsRouter } from '../menuItems';
import insightsRouter from '../insights';
import squareIntegrationRouter from '../integrations/square';
import doordashIntegrationRouter from '../integrations/doordash';
import syncStatusRouter from '../integrations/syncStatus';
import alertsRouter from '../alerts';
import analyticsRouter from '../analytics';
import marketingRouter from '../marketing';
import chatRouter from '../chat';
import advisorRouter from '../advisor';

const fake = supabase as any;

// Mirror server.ts exactly (minus the unauthenticated /health mounts).
const MOUNTS: Array<[string, express.Router]> = [
  ['/api/menu-items', menuItemsRouter],
  ['/api/restaurants', legacyMenuItemsRouter],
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

// ── Route discovery ───────────────────────────────────────────────────────────
// Walk each router's stack so the sweeps cover every registered endpoint —
// including ones added after this file was written.

interface DiscoveredRoute {
  mount: string;
  method: string;
  path: string; // full path, params still in :name form
}

const discoverRoutes = (): DiscoveredRoute[] => {
  const out: DiscoveredRoute[] = [];
  for (const [mount, router] of MOUNTS) {
    for (const layer of (router as any).stack) {
      if (!layer.route) continue;
      const paths: string[] = Array.isArray(layer.route.path)
        ? layer.route.path
        : [layer.route.path];
      for (const p of paths) {
        for (const method of Object.keys(layer.route.methods)) {
          const full = p === '/' ? mount : `${mount}${p}`;
          out.push({ mount, method: method.toUpperCase(), path: full });
        }
      }
    }
  }
  return out;
};

const ROUTES = discoverRoutes();
const urlFor = (route: DiscoveredRoute): string => route.path.replace(/:[^/]+/g, 'x');
const send = (method: string, url: string) =>
  (request(app) as any)[method.toLowerCase()](url);

// Routers where requireRestaurant resolves the tenant before any handler runs.
const TENANT_RESOLVED_MOUNTS = new Set([
  '/api/menu-items',
  '/api/restaurants', // legacy menu-items alias
  '/api/integrations/square', // all but /status
  '/api/integrations/doordash', // all but /status
  '/api/insights',
  '/api/integrations', // syncStatus router only (square/doordash have their own mounts)
  '/api/alerts',
  '/api/analytics',
  '/api/marketing',
  '/api/chat',
  '/api/advisor',
]);

// ── Fixtures ──────────────────────────────────────────────────────────────────

const tokenFor = (userId: string): string =>
  jwt.sign({ sub: userId }, 'test-secret', { audience: 'authenticated', expiresIn: '1h' });

const USER_A = 'user-a';
const USER_B = 'user-b';
const REST_A = 'rest-a';
const REST_B = 'rest-b';
const asA = { Authorization: `Bearer ${tokenFor(USER_A)}` };

const seedTenants = () => {
  fake.__seed('restaurants', [
    {
      id: REST_A,
      user_id: USER_A,
      name: 'A Diner',
      location: null,
      pos_connected: true,
      delivery_connected: true,
      square_location_id: 'loc-a',
      doordash_store_id: 'store-a',
      square_access_token: 'a-square-token',
      doordash_access_token: 'a-doordash-token',
      doordash_commission_bps: 1500,
      doordash_flat_fee_cents: 0,
    },
    {
      id: REST_B,
      user_id: USER_B,
      name: 'B Bistro',
      location: null,
      pos_connected: true,
      delivery_connected: true,
      square_location_id: 'loc-b',
      doordash_store_id: 'store-b',
      square_access_token: 'b-square-token',
      doordash_access_token: 'b-doordash-token',
      doordash_commission_bps: 3000,
      doordash_flat_fee_cents: 100,
    },
  ]);
};

const seedMenuItems = () => {
  fake.__seed('menu_items', [
    { id: 'item-a', restaurant_id: REST_A, name: 'A Burger', category: 'mains', price_cents: 1000, cost_cents: 300, source: 'square' },
    { id: 'item-b', restaurant_id: REST_B, name: 'B Salad', category: 'mains', price_cents: 900, cost_cents: 250, source: 'square' },
  ]);
};

beforeEach(() => {
  fake.__reset();
  generateInsightsMock.mockReset();
  generateMarketingCopyMock.mockReset();
  syncIntegrationMock.mockReset();
});

// ── 1. Auth sweep ─────────────────────────────────────────────────────────────

describe('auth sweep — every mounted route rejects unauthenticated requests', () => {
  it('discovered the full route surface', () => {
    // If this shrinks, discovery broke (an entire router silently vanished
    // from the sweep is exactly the failure this file exists to prevent).
    expect(ROUTES.length).toBeGreaterThanOrEqual(29);
  });

  it.each(ROUTES.map((r) => [r.method, r.path, r] as const))(
    '%s %s → 401 without a token',
    async (_m, _p, route) => {
      const res = await send(route.method, urlFor(route));
      expect(res.status).toBe(401);
      expect(res.body).toEqual({ data: null, error: 'Unauthorized' });
    },
  );

  it('401s a token signed with the wrong secret', async () => {
    const bad = jwt.sign({ sub: USER_A }, 'wrong-secret', { audience: 'authenticated' });
    const res = await request(app).get('/api/alerts').set('Authorization', `Bearer ${bad}`);
    expect(res.status).toBe(401);
  });
});

// ── 2. No-restaurant sweep ────────────────────────────────────────────────────

describe('requireRestaurant sweep — authenticated user with no restaurant gets 404', () => {
  const guarded = ROUTES.filter(
    (r) => TENANT_RESOLVED_MOUNTS.has(r.mount) && !r.path.endsWith('/status'),
  );

  it('covers the requireRestaurant surface', () => {
    expect(guarded.length).toBeGreaterThanOrEqual(17);
  });

  it.each(guarded.map((r) => [r.method, r.path, r] as const))(
    '%s %s → 404 with no restaurant',
    async (_m, _p, route) => {
      seedTenants(); // other tenants exist; the caller still owns nothing
      const res = await send(route.method, urlFor(route)).set(
        'Authorization',
        `Bearer ${tokenFor('user-with-nothing')}`,
      );
      expect(res.status).toBe(404);
    },
  );
});

// ── 3. Wrong-tenant matrix ────────────────────────────────────────────────────

describe('restaurant routes — /api/restaurant', () => {
  it("GET /:id 404s for another tenant's restaurant", async () => {
    seedTenants();
    const res = await request(app).get(`/api/restaurant/${REST_B}`).set(asA);
    expect(res.status).toBe(404);
  });

  it("PUT /:id 404s and does not rename another tenant's restaurant", async () => {
    seedTenants();
    const res = await request(app)
      .put(`/api/restaurant/${REST_B}`)
      .set(asA)
      .send({ name: 'Hijacked' });
    expect(res.status).toBe(404);
    const b = fake.__rows('restaurants').find((r: any) => r.id === REST_B);
    expect(b.name).toBe('B Bistro');
  });

  it('GET /me returns only the caller’s restaurant', async () => {
    seedTenants();
    const res = await request(app).get('/api/restaurant/me').set(asA);
    expect(res.status).toBe(200);
    expect(res.body.error).toBeNull();
    expect(res.body.data.id).toBe(REST_A);
    expect(res.body.data.name).toBe('A Diner');
  });

  it('GET /me 404s for a user with no restaurant', async () => {
    seedTenants();
    const res = await request(app)
      .get('/api/restaurant/me')
      .set({ Authorization: `Bearer ${tokenFor('user-with-nothing')}` });
    expect(res.status).toBe(404);
    expect(res.body.data).toBeNull();
  });
});

// A foreign restaurant id and an id that exists nowhere must get the same
// response, so the status and body never reveal which ids belong to a tenant.
describe('client-sent restaurant ids — no existence oracle', () => {
  it.each([
    ['GET', (id: string) => `/api/restaurants/${id}/menu-items`, undefined],
    ['PATCH', (id: string) => `/api/restaurants/${id}/menu-items/item-b`, () => ({ name: 'x' })],
  ] as const)('%s %p answers a foreign id exactly like a missing one', async (method, url, body) => {
    seedTenants();
    const call = (id: string) => {
      const req = send(method, url(id)).set(asA);
      return body ? req.send(body(id)) : req;
    };
    const foreign = await call(REST_B);
    const missing = await call('rest-does-not-exist');
    expect(foreign.status).toBe(404);
    expect({ status: foreign.status, body: foreign.body }).toEqual({
      status: missing.status,
      body: missing.body,
    });
  });
});

describe('menu items: /api/menu-items', () => {
  it('GET returns only the caller’s items', async () => {
    seedTenants();
    seedMenuItems();
    const res = await request(app).get('/api/menu-items').set(asA);
    expect(res.status).toBe(200);
    expect(res.body.data.map((i: any) => i.id)).toEqual(['item-a']);
  });

  it("PATCH 404s for another tenant's item and leaves it untouched", async () => {
    seedTenants();
    seedMenuItems();
    const res = await request(app)
      .patch('/api/menu-items/item-b')
      .set(asA)
      .send({ cost_cents: 1 });
    expect(res.status).toBe(404);
    const b = fake.__rows('menu_items').find((r: any) => r.id === 'item-b');
    expect(b.cost_cents).toBe(250);
  });

  it('PATCH updates the caller’s own item', async () => {
    seedTenants();
    seedMenuItems();
    const res = await request(app)
      .patch('/api/menu-items/item-a')
      .set(asA)
      .send({ cost_cents: 350 });
    expect(res.status).toBe(200);
    expect(res.body.data.cost_cents).toBe(350);
  });
});

describe('menu items: legacy alias /api/restaurants/:restaurantId/menu-items', () => {
  it("GET 404s for another tenant's restaurantId", async () => {
    seedTenants();
    seedMenuItems();
    const res = await request(app)
      .get(`/api/restaurants/${REST_B}/menu-items`)
      .set(asA);
    expect(res.status).toBe(404);
    expect(res.body.data).toBeNull();
  });

  it("PATCH 404s and does not mutate another tenant's item", async () => {
    seedTenants();
    seedMenuItems();
    const res = await request(app)
      .patch(`/api/restaurants/${REST_B}/menu-items/item-b`)
      .set(asA)
      .send({ cost_cents: 1 });
    expect(res.status).toBe(404);
    const b = fake.__rows('menu_items').find((r: any) => r.id === 'item-b');
    expect(b.cost_cents).toBe(250);
  });

  it("PATCH on the caller's own restaurant 404s for a foreign itemId (no cross-item write)", async () => {
    seedTenants();
    seedMenuItems();
    const res = await request(app)
      .patch(`/api/restaurants/${REST_A}/menu-items/item-b`)
      .set(asA)
      .send({ cost_cents: 1 });
    expect(res.status).toBe(404);
    const b = fake.__rows('menu_items').find((r: any) => r.id === 'item-b');
    expect(b.cost_cents).toBe(250);
  });

  it('GET returns only the owner’s items', async () => {
    seedTenants();
    seedMenuItems();
    const res = await request(app)
      .get(`/api/restaurants/${REST_A}/menu-items`)
      .set(asA);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].id).toBe('item-a');
  });
});

describe('alerts — /api/alerts', () => {
  const seedAlerts = () => {
    fake.__seed('alerts', [
      { id: 'alert-a', restaurant_id: REST_A, type: 'no_sales', is_read: false, created_at: '2026-07-01T00:00:00Z' },
      { id: 'alert-b', restaurant_id: REST_B, type: 'no_sales', is_read: false, created_at: '2026-07-01T00:00:00Z' },
    ]);
  };

  it("GET / never includes another tenant's alerts", async () => {
    seedTenants();
    seedAlerts();
    const res = await request(app).get('/api/alerts').set(asA);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].id).toBe('alert-a');
  });

  it("POST /read-all leaves other tenants' alerts unread", async () => {
    seedTenants();
    seedAlerts();
    const res = await request(app).post('/api/alerts/read-all').set(asA);
    expect(res.status).toBe(200);
    expect(res.body.data.updated).toBe(1);
    const b = fake.__rows('alerts').find((r: any) => r.id === 'alert-b');
    expect(b.is_read).toBe(false);
  });

  it("POST /:id/read 404s for another tenant's alert without mutating it (no 403/404 existence oracle — review L1)", async () => {
    seedTenants();
    seedAlerts();
    const res = await request(app).post('/api/alerts/alert-b/read').set(asA);
    expect(res.status).toBe(404);
    const b = fake.__rows('alerts').find((r: any) => r.id === 'alert-b');
    expect(b.is_read).toBe(false);
  });

  it('POST /:id/read returns the SAME 404 for a nonexistent alert (oracle closed)', async () => {
    seedTenants();
    seedAlerts();
    const foreign = await request(app).post('/api/alerts/alert-b/read').set(asA);
    const missing = await request(app).post('/api/alerts/no-such-alert/read').set(asA);
    expect(foreign.status).toBe(missing.status);
    expect(foreign.body).toEqual(missing.body);
  });

  it('POST /:id/read still works for the owner', async () => {
    seedTenants();
    seedAlerts();
    const res = await request(app).post('/api/alerts/alert-a/read').set(asA);
    expect(res.status).toBe(200);
    const a = fake.__rows('alerts').find((r: any) => r.id === 'alert-a');
    expect(a.is_read).toBe(true);
  });
});

describe('chat — /api/chat', () => {
  const seedConversations = () => {
    fake.__seed('chat_conversations', [
      { id: 'conv-a', restaurant_id: REST_A, title: 'A chat', created_at: '2026-07-01T00:00:00Z', updated_at: '2026-07-01T00:00:00Z' },
      { id: 'conv-b', restaurant_id: REST_B, title: 'B chat', created_at: '2026-07-01T00:00:00Z', updated_at: '2026-07-01T00:00:00Z' },
    ]);
  };

  it("GET /conversations never includes another tenant's conversations", async () => {
    seedTenants();
    seedConversations();
    const res = await request(app).get('/api/chat/conversations').set(asA);
    expect(res.status).toBe(200);
    expect(res.body.data.conversations).toHaveLength(1);
    expect(res.body.data.conversations[0].id).toBe('conv-a');
  });

  it("GET /conversations/:id/messages 404s for another tenant's conversation", async () => {
    seedTenants();
    seedConversations();
    const res = await request(app)
      .get('/api/chat/conversations/conv-b/messages')
      .set(asA);
    expect(res.status).toBe(404);
  });

  it("PATCH /conversations/:id 404s and does not rename another tenant's conversation", async () => {
    seedTenants();
    seedConversations();
    const res = await request(app)
      .patch('/api/chat/conversations/conv-b')
      .set(asA)
      .send({ title: 'Hijacked' });
    expect(res.status).toBe(404);
    const b = fake.__rows('chat_conversations').find((r: any) => r.id === 'conv-b');
    expect(b.title).toBe('B chat');
  });

  it("DELETE /conversations/:id 404s and does not delete another tenant's conversation", async () => {
    seedTenants();
    seedConversations();
    const res = await request(app).delete('/api/chat/conversations/conv-b').set(asA);
    expect(res.status).toBe(404);
    expect(fake.__rows('chat_conversations').some((r: any) => r.id === 'conv-b')).toBe(true);
  });

  it('DELETE /conversations/:id works for the owner', async () => {
    seedTenants();
    seedConversations();
    const res = await request(app).delete('/api/chat/conversations/conv-a').set(asA);
    expect(res.status).toBe(200);
    expect(res.body.data.deleted).toBe(true);
    expect(fake.__rows('chat_conversations').some((r: any) => r.id === 'conv-a')).toBe(false);
  });

  it("POST /conversations/:id/messages 404s for another tenant's conversation before any AI call (real chatService ownership check)", async () => {
    seedTenants();
    seedConversations();
    const res = await request(app)
      .post('/api/chat/conversations/conv-b/messages')
      .set(asA)
      .send({ content: 'hello' });
    expect(res.status).toBe(404);
    // No message row leaked into the foreign conversation.
    expect(fake.__rows('chat_messages')).toHaveLength(0);
  });
});

describe('marketing — /api/marketing/generate', () => {
  it("404s for another tenant's menu item and never reaches the AI call", async () => {
    seedTenants();
    seedMenuItems();
    const res = await request(app)
      .post('/api/marketing/generate')
      .set(asA)
      .send({ menuItemId: 'item-b', tone: 'fun', platform: 'instagram' });
    expect(res.status).toBe(404);
    expect(generateMarketingCopyMock).not.toHaveBeenCalled();
  });
});

describe('analytics — /api/analytics', () => {
  it("PATCH /delivery-economics updates only the caller's restaurant", async () => {
    seedTenants();
    const res = await request(app)
      .patch('/api/analytics/delivery-economics')
      .set(asA)
      .send({ doordash_commission_bps: 2000 });
    expect(res.status).toBe(200);
    const rows = fake.__rows('restaurants');
    expect(rows.find((r: any) => r.id === REST_A).doordash_commission_bps).toBe(2000);
    expect(rows.find((r: any) => r.id === REST_B).doordash_commission_bps).toBe(3000);
  });

  it("GET /dashboard and /channel-margins count only the caller's orders", async () => {
    seedTenants();
    const ordered_at = new Date(Date.now() - 1000).toISOString();
    fake.__seed('orders', [
      { id: 'order-a', restaurant_id: REST_A, source: 'square', total_cents: 1000, ordered_at },
      { id: 'order-b', restaurant_id: REST_B, source: 'square', total_cents: 9999, ordered_at },
    ]);

    const dashboard = await request(app).get('/api/analytics/dashboard').set(asA);
    expect(dashboard.body.data.hourlyDistribution).toEqual([
      expect.objectContaining({ orders: 1, revenue_cents: 1000 }),
    ]);
    const margins = await request(app).get('/api/analytics/channel-margins').set(asA);
    expect(margins.body.data.summary.in_house.order_count).toBe(1);
  });
});

const PROVIDERS = [
  {
    name: 'square',
    idField: 'location_id',
    idColumn: 'square_location_id',
    tokenColumn: 'square_access_token',
    connected: 'pos_connected',
    disconnect: true,
  },
  {
    name: 'doordash',
    idField: 'store_id',
    idColumn: 'doordash_store_id',
    tokenColumn: 'doordash_access_token',
    connected: 'delivery_connected',
    disconnect: true,
  },
] as const;

describe.each(PROVIDERS)('integrations: $name', (p) => {
  const base = `/api/integrations/${p.name}`;
  const rowOf = (id: string) => fake.__rows('restaurants').find((r: any) => r.id === id);

  it("POST /connect writes only the caller's row, even with another tenant's restaurant_id in the body", async () => {
    seedTenants();
    const res = await request(app)
      .post(`${base}/connect`)
      .set(asA)
      .send({ restaurant_id: REST_B, [p.idField]: 'new-id', access_token: 'tok' });
    expect(res.status).toBe(200);
    expect(res.body.data.id).toBe(REST_A);
    expect(rowOf(REST_A)[p.idColumn]).toBe('new-id');
    expect(rowOf(REST_B)[p.idColumn]).not.toBe('new-id');
    expect(rowOf(REST_B)[p.tokenColumn]).toBe(`b-${p.name}-token`);
  });

  it('POST /connect stores the token ENCRYPTED, never plaintext', async () => {
    seedTenants();
    const res = await request(app)
      .post(`${base}/connect`)
      .set(asA)
      .send({ [p.idField]: 'new-id', access_token: 'plaintext-token' });
    expect(res.status).toBe(200);
    const stored = rowOf(REST_A)[p.tokenColumn];
    expect(stored).not.toContain('plaintext-token');
    expect(stored).toContain(':'); // iv:tag:cipher format
  });

  it('POST /connect 400s without the provider id', async () => {
    seedTenants();
    const res = await request(app).post(`${base}/connect`).set(asA).send({ access_token: 't' });
    expect(res.status).toBe(400);
    expect(rowOf(REST_A)[p.tokenColumn]).toBe(`a-${p.name}-token`);
  });

  it("POST /sync dispatches for the caller's restaurant, ignoring a body restaurant_id", async () => {
    seedTenants();
    syncIntegrationMock.mockResolvedValue({ ok: true, catalogCount: 3, orderCount: 7 });
    const res = await request(app)
      .post(`${base}/sync`)
      .set(asA)
      .send({ restaurant_id: REST_B });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ ok: true, mock: expect.any(Boolean), catalogCount: 3, orderCount: 7 });
    expect(syncIntegrationMock).toHaveBeenCalledTimes(1);
    expect(syncIntegrationMock.mock.calls[0][0].id).toBe(REST_A);
    expect(syncIntegrationMock.mock.calls[0][1]).toBe(p.name);
  });

  if (p.disconnect) {
    it("POST /disconnect clears only the caller's row", async () => {
      seedTenants();
      const res = await request(app)
        .post(`${base}/disconnect`)
        .set(asA)
        .send({ restaurant_id: REST_B });
      expect(res.status).toBe(200);
      expect(rowOf(REST_A)[p.connected]).toBe(false);
      expect(rowOf(REST_A)[p.tokenColumn]).toBeNull();
      expect(rowOf(REST_B)[p.connected]).toBe(true);
    });
  } else {
    it('has no /disconnect route', async () => {
      seedTenants();
      const res = await request(app).post(`${base}/disconnect`).set(asA);
      expect(res.status).toBe(404);
      expect(rowOf(REST_A)[p.connected]).toBe(true);
    });
  }
});

describe('integrations: square /disconnect revokes at Square', () => {
  const original = { ...process.env };
  const realFetch = global.fetch;
  const rowOf = (id: string) => fake.__rows('restaurants').find((r: any) => r.id === id);
  const seedWithTokenA = (token: string | null) => {
    seedTenants();
    const rows = fake
      .__rows('restaurants')
      .map((r: any) => (r.id === REST_A ? { ...r, square_access_token: token } : r));
    fake.__reset();
    fake.__seed('restaurants', rows);
  };

  beforeEach(() => {
    delete process.env.USE_MOCK;
    process.env.SQUARE_APPLICATION_ID = 'sq-app-id';
    process.env.SQUARE_APPLICATION_SECRET = 'sq-app-secret';
  });

  afterEach(() => {
    process.env = { ...original };
    global.fetch = realFetch;
  });

  it("revokes the caller's own token and reports revoked: true", async () => {
    seedTenants();
    global.fetch = jest
      .fn()
      .mockResolvedValue({ ok: true, json: async () => ({ success: true }) }) as any;

    const res = await request(app)
      .post('/api/integrations/square/disconnect')
      .set(asA)
      .send({ restaurant_id: REST_B });

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ id: REST_A, revoked: true });
    expect(global.fetch).toHaveBeenCalledTimes(1);
    const [url, init] = (global.fetch as jest.Mock).mock.calls[0];
    expect(url).toMatch(/\/oauth2\/revoke$/);
    expect(JSON.parse(init.body)).toMatchObject({
      access_token: 'a-square-token',
      revoke_only_access_token: true,
    });
    expect(rowOf(REST_B).square_access_token).toBe('b-square-token');
  });

  it('decrypts an encrypted stored token before revoking it', async () => {
    seedWithTokenA(encryptToken('a-real-token'));
    global.fetch = jest
      .fn()
      .mockResolvedValue({ ok: true, json: async () => ({ success: true }) }) as any;

    const res = await request(app).post('/api/integrations/square/disconnect').set(asA);

    expect(res.body.data.revoked).toBe(true);
    const [, init] = (global.fetch as jest.Mock).mock.calls[0];
    expect(JSON.parse(init.body).access_token).toBe('a-real-token');
  });

  it('reports revoked: true without calling Square when no token is stored', async () => {
    seedWithTokenA(null);
    global.fetch = jest.fn() as any;

    const res = await request(app).post('/api/integrations/square/disconnect').set(asA);

    expect(res.status).toBe(200);
    expect(res.body.data.revoked).toBe(true);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('still clears the credentials and reports revoked: false when Square fails', async () => {
    seedTenants();
    global.fetch = jest.fn().mockRejectedValue(new Error('ECONNRESET')) as any;

    const res = await request(app).post('/api/integrations/square/disconnect').set(asA);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ data: expect.objectContaining({ revoked: false }), error: null });
    expect(rowOf(REST_A).square_access_token).toBeNull();
    expect(rowOf(REST_A).pos_connected).toBe(false);
  });
});

// ── 4. Envelope spot-checks on tenant-scoped reads ───────────────────────────

describe('response envelope — tenant-scoped reads return { data, error: null }', () => {
  const cases: Array<[string, () => void]> = [
    ['/api/chat/usage', () => {}],
    ['/api/advisor/forecast', () => {}],
    ['/api/integrations/sync-status', () => {}],
    ['/api/analytics/dashboard', () => {
      fake.__seed('daily_summaries', [
        {
          restaurant_id: REST_A,
          menu_item_id: 'item-a',
          date: '2026-07-01',
          total_quantity: 2,
          total_revenue_cents: 2000,
          total_orders: 2,
          menu_items: [{ name: 'A Burger', category: 'mains' }],
        },
      ]);
    }],
  ];

  it.each(cases.map(([url, seed]) => [url, seed] as const))(
    'GET %s → 200 envelope',
    async (url, seed) => {
      seedTenants();
      seed();
      const res = await request(app).get(url).set(asA);
      expect(res.status).toBe(200);
      expect(res.body.error).toBeNull();
      expect(res.body.data).toBeDefined();
    },
  );
});
