import { useCallback, useEffect, useRef, useState } from 'react';
import { apiJson } from '../lib/api';
import { relativeTime } from '../lib/format';
import { useAuth } from '../components/auth/AuthContext';
import { useRestaurant } from '../components/restaurant/RestaurantContext';

interface SyncResult {
  ok: boolean;
  mock?: boolean;
  catalogCount: number;
  orderCount: number;
  fallbackUsedPayments?: boolean;
  message?: string;
}

interface IntegrationStatus {
  mock: boolean;
  environment: string;
}

type SyncStatus =
  | 'connected'
  | 'syncing'
  | 'success'
  | 'failed'
  | 'disconnected'
  | 'token_expired';

interface ProviderHealth {
  provider: 'square' | 'doordash';
  connected: boolean;
  status: SyncStatus;
  last_success_at: string | null;
  last_attempted_at: string | null;
  last_error: string | null;
}

/** Status → pill tone + label for the sync-health row. */
const STATUS_DISPLAY: Record<SyncStatus, { tone: 'green' | 'gray' | 'yellow' | 'red'; label: string }> = {
  success: { tone: 'green', label: 'Up to date' },
  connected: { tone: 'gray', label: 'Connected' },
  syncing: { tone: 'yellow', label: 'Syncing…' },
  failed: { tone: 'red', label: 'Sync failed' },
  token_expired: { tone: 'red', label: 'Reconnect required' },
  disconnected: { tone: 'gray', label: 'Disconnected' },
};

const Card = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <div className="bg-surface rounded-lg shadow-panel p-6 space-y-4">
    <h2 className="text-base font-semibold text-ink">{title}</h2>
    {children}
  </div>
);

const Pill = ({ tone, children }: { tone: 'green' | 'gray' | 'yellow' | 'red'; children: React.ReactNode }) => {
  const tones = {
    green: 'bg-pos-bg text-pos',
    gray: 'bg-navy-50 text-ink-2',
    yellow: 'bg-warn-bg text-warn',
    red: 'bg-neg-bg text-neg',
  };
  return <span className={`inline-flex items-center px-2 py-0.5 rounded-sm text-xs font-medium ${tones[tone]}`}>{children}</span>;
};

/**
 * Per-provider configuration. Everything that differs between Square and
 * DoorDash lives here; the IntegrationCard below renders identical UI/behavior
 * for both, so the DoorDash flow mirrors Square 1:1 by construction.
 */
interface IntegrationConfig {
  title: string;
  /** API base, e.g. '/api/integrations/square'. */
  basePath: string;
  /** Body key for the store/location identifier on /connect. */
  idField: string;
  idLabel: string;
  idPlaceholder: string;
  tokenLabel: string;
  tokenPlaceholder: string;
  tokenHelp: React.ReactNode;
  /** Whether the provider is currently connected (derived from restaurant row). */
  connected: boolean;
  /** Short identifier to show next to the "Connected" pill. */
  connectedLabel: string | null;
  /** Whether to render a disconnect button (provider must back /disconnect). */
  supportsDisconnect?: boolean;
  /** Latest sync health for this provider (from /api/integrations/sync-status). */
  health: ProviderHealth | null;
  /** Re-fetch sync health after a connect/sync/disconnect changes it. */
  onHealthChange: () => void;
}

const IntegrationCard = ({ config }: { config: IntegrationConfig }) => {
  const { restaurant, refresh } = useRestaurant();
  // Never let a visitor send a real provider token to the read-only demo.
  const { isDemo } = useAuth();

  // Connect form state
  const [idValue, setIdValue] = useState('');
  const [accessToken, setAccessToken] = useState('');
  const [connectBusy, setConnectBusy] = useState(false);
  const [connectMsg, setConnectMsg] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);

  // Sync state
  const [syncBusy, setSyncBusy] = useState(false);
  const [syncResult, setSyncResult] = useState<SyncResult | null>(null);
  const [syncErr, setSyncErr] = useState<string | null>(null);

  // Disconnect state
  const [disconnectBusy, setDisconnectBusy] = useState(false);

  // Backend status
  const [status, setStatus] = useState<IntegrationStatus | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const next = await apiJson<IntegrationStatus>(`${config.basePath}/status`);
        if (!cancelled) setStatus(next);
      } catch {
        /* ignore */
      }
    })();
    return () => { cancelled = true; };
  }, [config.basePath]);

  const handleConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!restaurant) return;
    setConnectBusy(true);
    setConnectMsg(null);
    try {
      await apiJson(
        `${config.basePath}/connect`,
        {
          method: 'POST',
          body: JSON.stringify({
            [config.idField]: idValue.trim(),
            access_token: accessToken.trim(),
          }),
        },
        'Connect failed',
      );
      setConnectMsg({ tone: 'ok', text: `Connected. ${config.title} credentials saved.` });
      setAccessToken(''); // don't keep token in DOM
      await refresh();
      config.onHealthChange();
    } catch (err: any) {
      setConnectMsg({ tone: 'err', text: err.message });
    } finally {
      setConnectBusy(false);
    }
  };

  const handleSync = async () => {
    if (!restaurant) return;
    setSyncBusy(true);
    setSyncErr(null);
    setSyncResult(null);
    try {
      const result = await apiJson<SyncResult>(
        `${config.basePath}/sync`,
        { method: 'POST' },
        'Sync failed',
      );
      setSyncResult(result);
    } catch (err: any) {
      setSyncErr(err.message);
    } finally {
      setSyncBusy(false);
      config.onHealthChange();
    }
  };

  const handleDisconnect = async () => {
    if (!restaurant) return;
    setDisconnectBusy(true);
    setConnectMsg(null);
    try {
      const result = await apiJson<{ revoked?: boolean }>(
        `${config.basePath}/disconnect`,
        { method: 'POST' },
        'Disconnect failed',
      );
      setSyncResult(null);
      // revoked is only sent by providers that revoke at their end. false means
      // the credentials are gone here but the provider did not confirm it.
      setConnectMsg(
        result?.revoked === false
          ? {
              tone: 'err',
              text: `${config.title} disconnected here, but ${config.title} did not confirm the token was revoked. If you pasted a token from the ${config.title} Developer Dashboard, rotate it there.`,
            }
          : { tone: 'ok', text: `${config.title} disconnected.` },
      );
      await refresh();
      config.onHealthChange();
    } catch (err: any) {
      setConnectMsg({ tone: 'err', text: err.message });
    } finally {
      setDisconnectBusy(false);
    }
  };

  const connected = config.connected;

  return (
    <Card title={config.title}>
      <div className="flex items-center gap-2 text-sm">
        <span className="text-ink-2">Status:</span>
        {connected
          ? <Pill tone="green">Connected · {config.connectedLabel}</Pill>
          : <Pill tone="gray">Not connected</Pill>}
        {status && (
          <Pill tone={status.mock ? 'yellow' : 'gray'}>
            {status.mock ? 'mock mode' : 'live'} · {status.environment}
          </Pill>
        )}
      </div>

      {connected && config.health && (
        <div className="rounded-md bg-canvas p-4 space-y-2 text-sm">
          <div className="flex items-center justify-between">
            <span className="text-ink-2">Sync health</span>
            <Pill tone={STATUS_DISPLAY[config.health.status].tone}>
              {STATUS_DISPLAY[config.health.status].label}
            </Pill>
          </div>
          <div className="flex items-center justify-between text-ink-2">
            <span className="text-ink-3">Last successful sync</span>
            <span title={config.health.last_success_at ?? undefined}>
              {relativeTime(config.health.last_success_at)}
            </span>
          </div>
          <div className="flex items-center justify-between text-ink-2">
            <span className="text-ink-3">Last attempt</span>
            <span title={config.health.last_attempted_at ?? undefined}>
              {relativeTime(config.health.last_attempted_at)}
            </span>
          </div>
          {config.health.last_error && (
            <div className="text-xs text-neg pt-1 border-t border-line-2">
              {config.health.last_error}
            </div>
          )}
          <p className="text-xs text-ink-3 pt-1">
            Syncs run automatically in the background, so there is no need to press a button.
          </p>
        </div>
      )}

      <form onSubmit={handleConnect} className="space-y-3 pt-2">
        <div>
          <label htmlFor={`${config.basePath}-id`} className="block text-sm font-medium text-ink-2">{config.idLabel}</label>
          <input
            id={`${config.basePath}-id`}
            type="text"
            required
            placeholder={config.idPlaceholder}
            value={idValue}
            disabled={connectBusy || isDemo}
            onChange={(e) => setIdValue(e.target.value)}
            className="mt-1 block w-full px-3 py-2 border border-line rounded-md text-sm focus:ring-navy-500 focus:border-navy-500 disabled:opacity-50"
          />
        </div>
        <div>
          <label htmlFor={`${config.basePath}-tok`} className="block text-sm font-medium text-ink-2">{config.tokenLabel}</label>
          <input
            id={`${config.basePath}-tok`}
            type="password"
            required
            placeholder={config.tokenPlaceholder}
            autoComplete="off"
            value={accessToken}
            disabled={connectBusy || isDemo}
            onChange={(e) => setAccessToken(e.target.value)}
            className="mt-1 block w-full px-3 py-2 border border-line rounded-md text-sm focus:ring-navy-500 focus:border-navy-500 disabled:opacity-50"
          />
          <p className="mt-1 text-xs text-ink-3">{config.tokenHelp}</p>
        </div>
        <button
          type="submit"
          disabled={connectBusy || !restaurant || isDemo}
          className="px-4 py-2 bg-navy-700 text-white text-sm font-medium rounded-md hover:bg-navy-800 disabled:opacity-50"
        >
          {connectBusy ? 'Saving…' : connected ? 'Update credentials' : `Connect ${config.title}`}
        </button>
        {connected && config.supportsDisconnect && (
          <button
            type="button"
            onClick={handleDisconnect}
            disabled={disconnectBusy}
            className="ml-2 px-4 py-2 bg-white border border-line text-ink-2 text-sm font-medium rounded-md hover:bg-canvas disabled:opacity-50"
          >
            {disconnectBusy ? 'Disconnecting…' : 'Disconnect'}
          </button>
        )}
        {isDemo && <p className="text-xs text-ink-3">Create an account to connect a real {config.title} store.</p>}
        {connectMsg && (
          <div className={`text-sm ${connectMsg.tone === 'ok' ? 'text-pos' : 'text-neg'}`}>
            {connectMsg.text}
          </div>
        )}
      </form>

      <div className="border-t border-line-2 pt-4 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="text-sm font-medium text-ink">Pull catalog and orders</div>
            <div className="text-xs text-ink-3">Refreshes menu items, orders, and the last 30 days of summaries.</div>
          </div>
          <div className="flex flex-col items-start sm:items-end gap-1 flex-shrink-0">
            <button
              onClick={handleSync}
              disabled={syncBusy || !connected}
              className="px-4 py-2 bg-navy-700 text-white text-sm font-medium rounded-md hover:bg-navy-800 disabled:opacity-50"
            >
              {syncBusy ? 'Syncing…' : 'Run sync'}
            </button>
            {!connected && (
              <p className="text-xs text-ink-3">Connect {config.title} first to enable sync.</p>
            )}
          </div>
        </div>
        {syncErr && <div className="text-sm text-neg">{syncErr}</div>}
        {syncResult && (
          <div className="text-sm text-ink-2 bg-canvas rounded-md p-3 space-y-1">
            <div>
              <Pill tone={syncResult.ok ? 'green' : 'red'}>{syncResult.ok ? 'success' : 'failed'}</Pill>
              {syncResult.mock && <span className="ml-2"><Pill tone="yellow">mock</Pill></span>}
              {syncResult.fallbackUsedPayments && <span className="ml-2"><Pill tone="gray">payments fallback</Pill></span>}
            </div>
            <div>Catalog items: <strong>{syncResult.catalogCount}</strong></div>
            <div>New orders: <strong>{syncResult.orderCount}</strong></div>
            {syncResult.message && <div className="text-xs text-ink-3">{syncResult.message}</div>}
          </div>
        )}
      </div>
    </Card>
  );
};

const DoorDashPlannedCard = () => (
  <Card title="DoorDash">
    <div className="flex items-center gap-2 text-sm">
      <span className="text-ink-2">Status:</span>
      <Pill tone="gray">Planned</Pill>
    </div>
    <p className="text-sm text-ink-2">
      You can't connect DoorDash yet. Your analytics use Square data for now.
    </p>
  </Card>
);

const Integrations = () => {
  const { restaurant } = useRestaurant();

  const [health, setHealth] = useState<Record<'square' | 'doordash', ProviderHealth> | null>(null);

  // One controller for every health request of the current restaurant, held in
  // a ref rather than passed as an argument so the card's post-connect/sync
  // refetch is covered by the same cancellation as the poll. Passing the signal
  // in left that path unguarded, since the cards call it as `() => void`.
  const healthAbort = useRef<AbortController | null>(null);

  const fetchHealth = useCallback(async () => {
    if (!restaurant) return;
    const signal = healthAbort.current?.signal;
    try {
      const next = await apiJson<Record<'square' | 'doordash', ProviderHealth>>(
        '/api/integrations/sync-status',
        { signal },
      );
      // A slow response for the previously selected restaurant would otherwise
      // land in state after the user switched, showing the wrong provider
      // health under the new restaurant.
      if (signal?.aborted) return;
      setHealth(next);
    } catch {
      /* health is best-effort, leave the prior value on failure */
    }
  }, [restaurant]);

  // Load once, then poll so background (scheduled) syncs surface without a
  // reload. One controller covers both, so a restaurant switch or an unmount
  // discards whatever was in flight.
  useEffect(() => {
    if (!restaurant) return;
    const controller = new AbortController();
    healthAbort.current = controller;
    void fetchHealth();
    const id = setInterval(() => void fetchHealth(), 30_000);
    return () => {
      controller.abort();
      clearInterval(id);
    };
  }, [restaurant, fetchHealth]);

  const squareConfig: IntegrationConfig = {
    title: 'Square',
    basePath: '/api/integrations/square',
    idField: 'location_id',
    idLabel: 'Location ID',
    idPlaceholder: 'L1PME46WZHPZE',
    tokenLabel: 'Access Token',
    tokenPlaceholder: 'EAAA…',
    tokenHelp: (
      <>
        Get one from <a href="https://developer.squareup.com/apps" target="_blank" rel="noreferrer" className="text-navy-700 hover:underline">developer.squareup.com</a> → your app → Sandbox → Credentials.
      </>
    ),
    connected: !!restaurant?.square_location_id,
    connectedLabel: restaurant?.square_location_id ?? null,
    supportsDisconnect: true,
    health: health?.square ?? null,
    onHealthChange: fetchHealth,
  };

  const doordashConfig: IntegrationConfig = {
    title: 'DoorDash',
    basePath: '/api/integrations/doordash',
    idField: 'store_id',
    idLabel: 'Store ID',
    idPlaceholder: 'st_1a2b3c4d',
    tokenLabel: 'Access Token',
    tokenPlaceholder: 'ddx_…',
    tokenHelp: (
      <>
        Get one from <a href="https://developer.doordash.com" target="_blank" rel="noreferrer" className="text-navy-700 hover:underline">developer.doordash.com</a> → your app → Credentials.
      </>
    ),
    connected: !!restaurant?.doordash_store_id,
    connectedLabel: restaurant?.doordash_store_id ?? null,
    supportsDisconnect: true,
    health: health?.doordash ?? null,
    onHealthChange: fetchHealth,
  };

  return (
    <div className="max-w-3xl space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-[-0.02em] text-ink">Integrations</h1>
        <p className="mt-1 text-sm text-ink-3">Connect Square to start pulling live menu and order data.</p>
      </div>

      <IntegrationCard config={squareConfig} />
      {/* The DoorDash API is partner-gated, so new stores can't connect. A store
          that already has one keeps its controls, or it could not disconnect. */}
      {doordashConfig.connected ? <IntegrationCard config={doordashConfig} /> : <DoorDashPlannedCard />}
    </div>
  );
};

export default Integrations;
