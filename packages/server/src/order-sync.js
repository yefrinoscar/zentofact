import { RipleyApiClient } from '@zentofact/ripley-api';
import { operationalErrorBody } from './error-log.js';
import { syncFalabellaOrders } from './falabella-sync.js';
import { closeStaleMarketplaceFulfillment } from './close-stale-marketplace-orders.js';
import { enrichMercadoLibreOrder } from './mercado-libre-webhook.js';
import { mercadoLibreClientForCompany } from './mercado-libre-tokens.js';
import { ingestMercadoLibreOrder } from './order-adapters/mercadolibre.js';
import { ingestRipleyOrder, remapPersistedRipleyReadyOrders, withRipleyOrderLines } from './order-adapters/ripley.js';
import {
  ORDER_SYNC_DUE_TOLERANCE_SECONDS,
  effectiveOrderSyncIntervalMinutes,
  resolveIncrementalOrderWindow,
  resolveLookbackBackfillWindow,
  resolveOrderBackfillWindow,
} from './order-sync-policy.js';
import { loadOrderSyncSettings } from './order-sync-settings.js';
import { providerFetch } from './provider-request.js';
import { ripleyApiUrl } from './ripley-api-url.js';
import { isFalabellaSyncEnabled, isMercadoLibreSyncEnabled, isRipleySyncEnabled } from './system-config.js';

const PAGE_SIZE = 100;
const MAX_PAGES = 1000;
const LOCK_NAMESPACE = 0x4f524452; // ORDR
const DEFAULT_CONCURRENCY = 3;
const SYNC_CHANNELS = new Set(['falabella', 'ripley', 'mercado_libre']);
let corePromise;

function loadCore() {
  corePromise ||= import('@zentofact/core');
  return corePromise;
}

function positiveId(value, field) {
  if (value === undefined || value === null || value === '') return null;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) throw new Error(`${field} inválido.`);
  return parsed;
}

function accountRow(row) {
  if (!row) return null;
  return {
    channelAccountId: Number(row.channel_account_id ?? row.id),
    companyId: Number(row.company_id),
    channelCode: row.channel_code,
    displayName: row.display_name,
    externalAccountId: row.external_account_id,
    enabled: row.auto_create_orders === true,
    active: row.active === true,
    companyActive: row.company_active === true,
    falabellaApiUserId: row.falabella_api_user_id,
    falabellaApiKey: row.falabella_api_key,
    ripleyApiKey: row.ripley_api_key,
    ripleyShopId: row.ripley_shop_id,
    mercadoLibreAppId: row.mercado_libre_app_id,
    mercadoLibreClientSecret: row.mercado_libre_client_secret,
    mercadoLibreRedirectUri: row.mercado_libre_redirect_uri,
    mercadoLibreUserId: row.mercado_libre_user_id,
    mercadoLibreSiteId: row.mercado_libre_site_id,
    mercadoLibreAccessToken: row.mercado_libre_access_token,
    mercadoLibreRefreshToken: row.mercado_libre_refresh_token,
    mercadoLibreTokenExpiresAt: row.mercado_libre_token_expires_at,
    nombre: row.nombre,
    nombreComercial: row.nombre_comercial,
    razonSocial: row.razon_social,
  };
}

export function mercadoLibreAccountHasGrant(account) {
  const userId = String(account?.mercadoLibreUserId || '').trim();
  const refreshToken = String(account?.mercadoLibreRefreshToken || '').trim();
  return Boolean(userId && refreshToken && String(account?.externalAccountId || '').trim() === userId);
}

function hasCredentials(account) {
  if (account.channelCode === 'falabella') {
    return Boolean(account.falabellaApiUserId?.trim() && account.falabellaApiKey?.trim());
  }
  if (account.channelCode === 'ripley') return Boolean(account.ripleyApiKey?.trim());
  if (account.channelCode === 'mercado_libre') return mercadoLibreAccountHasGrant(account);
  return false;
}

function companyDisplayName(account) {
  if (!account) return undefined;
  const name = String(
    account.nombreComercial || account.nombre || account.razonSocial || account.displayName || '',
  ).trim();
  return name || undefined;
}

function withAccount(account, payload) {
  const companyName = companyDisplayName(account);
  return {
    ...(account?.companyId ? { companyId: account.companyId } : {}),
    ...(account?.channelCode ? { channelCode: account.channelCode } : {}),
    ...(companyName ? { companyName } : {}),
    ...(account?.displayName ? { displayName: account.displayName } : {}),
    ...payload,
  };
}

function assertEligible(account) {
  if (!account || !account.active || !account.companyActive) {
    throw new Error('Seller o cuenta de canal inactiva.');
  }
  if (!account.enabled) throw new Error('La sincronización de pedidos está desactivada para este seller.');
  if (!hasCredentials(account)) throw new Error(`Faltan credenciales de ${account.channelCode || 'canal'}.`);
}

async function loadAccount(db, accountId) {
  const result = await db.query(
    `select a.id as channel_account_id, a.company_id, a.external_account_id,
       a.display_name, a.auto_create_orders, a.active,
       ch.code as channel_code,
       c.activo as company_active, c.nombre, c.nombre_comercial, c.razon_social,
       c.falabella_api_user_id, c.falabella_api_key, c.ripley_api_key, c.ripley_shop_id,
       c.mercado_libre_app_id, c.mercado_libre_client_secret, c.mercado_libre_redirect_uri,
       c.mercado_libre_user_id, c.mercado_libre_site_id, c.mercado_libre_access_token,
       c.mercado_libre_refresh_token, c.mercado_libre_token_expires_at
     from order_channel_accounts a
     join order_channels ch on ch.id=a.channel_id
     join companies c on c.id=a.company_id
     where a.id=$1`,
    [accountId],
  );
  return accountRow(result.rows[0]);
}

async function ensureState(db, accountId) {
  await db.query(
    `insert into order_sync_state (channel_account_id)
     values ($1) on conflict (channel_account_id) do nothing`,
    [accountId],
  );
  return (await db.query(
    'select * from order_sync_state where channel_account_id=$1',
    [accountId],
  )).rows[0];
}

export function partialAccountSyncMessage(failed, lastError, summary = null) {
  const split = summary?.falabellaFailed && summary?.zentofactFailed
    ? ` (${summary.falabellaFailed} por Falabella, ${summary.zentofactFailed} por Zentofact)`
    : '';
  const base = `${failed} pedido(s) fallaron${split}; se reintentará la ventana.`;
  return lastError ? `${base} Último error: ${String(lastError).slice(0, 1500)}` : base;
}

/** 'falabella' when the marketplace failed, 'zentofact' for our own errors, null when unknown. */
export function errorSourceFor(error, channelCode) {
  if (error?.details?.source) return String(error.details.source);
  return channelCode === 'falabella' ? 'zentofact' : null;
}

function mapSyncStatus(row) {
  return {
    channelAccountId: Number(row.channel_account_id),
    companyId: Number(row.company_id),
    channelCode: row.channel_code,
    displayName: row.display_name,
    enabled: row.auto_create_orders === true,
    status: row.status || 'pending',
    dataUpdatedThrough: row.cursor_updated_at || null,
    lastAttemptAt: row.last_attempt_at || null,
    lastStartedAt: row.last_started_at || null,
    lastFinishedAt: row.last_finished_at || null,
    lastSuccessfulSyncAt: row.last_successful_sync_at || null,
    lastError: row.last_error || null,
    lastErrorSource: row.last_error ? row.last_error_source || null : null,
    pagesProcessed: Number(row.last_pages_processed || 0),
    ordersReceived: Number(row.last_orders_received || 0),
    ordersUpserted: Number(row.last_orders_upserted || 0),
    ordersFailed: Number(row.last_orders_failed || 0),
    syncIntervalMinutes: Number(row.sync_interval_minutes || 15),
    lastRunId: row.last_run_id == null ? null : Number(row.last_run_id),
    lastLogId: row.last_log_id || null,
  };
}

export async function listOrderSyncStatuses(filters = {}, db) {
  const target = db || (await loadCore()).pool;
  const values = [];
  const where = [
    'c.activo=true',
    'a.active=true',
    "ch.code in ('falabella','ripley','mercado_libre')",
    `case ch.code
      when 'falabella' then nullif(trim(c.falabella_api_user_id), '') is not null
        and nullif(trim(c.falabella_api_key), '') is not null
      when 'ripley' then nullif(trim(c.ripley_api_key), '') is not null
      when 'mercado_libre' then nullif(trim(c.mercado_libre_refresh_token), '') is not null
        and nullif(trim(c.mercado_libre_user_id), '') is not null
        and a.external_account_id=trim(c.mercado_libre_user_id)
      else false end`,
  ];
  const companyId = positiveId(filters.companyId, 'companyId');
  const channelAccountId = positiveId(filters.channelAccountId, 'channelAccountId');
  const channelCode = String(filters.channelCode || '').trim().toLowerCase();
  if (companyId) {
    values.push(companyId);
    where.push(`a.company_id=$${values.length}`);
  }
  if (channelAccountId) {
    values.push(channelAccountId);
    where.push(`a.id=$${values.length}`);
  }
  if (channelCode) {
    if (!SYNC_CHANNELS.has(channelCode)) {
      throw new Error('channelCode inválido.');
    }
    values.push(channelCode);
    where.push(`ch.code=$${values.length}`);
  }
  const result = await target.query(
    `select a.id as channel_account_id, a.company_id, a.display_name, a.auto_create_orders,
       ch.code as channel_code, state.status, state.cursor_updated_at,
       state.last_attempt_at, state.last_started_at, state.last_finished_at,
       state.last_successful_sync_at, state.last_error, state.last_error_source, state.last_log_id,
       state.last_run_id, state.last_pages_processed, state.last_orders_received,
       state.last_orders_upserted, state.last_orders_failed, state.sync_interval_minutes
     from order_channel_accounts a
     join order_channels ch on ch.id=a.channel_id
     join companies c on c.id=a.company_id
     left join order_sync_state state on state.channel_account_id=a.id
     where ${where.join(' and ')}
     order by a.company_id, ch.name, a.display_name, a.id`,
    values,
  );
  return { accounts: result.rows.map(mapSyncStatus) };
}

function ripleyClient(account, dependencies) {
  if (dependencies.ripleyClient) return dependencies.ripleyClient;
  return new RipleyApiClient({
    baseUrl: dependencies.ripleyApiUrl || ripleyApiUrl(),
    apiKey: account.ripleyApiKey,
    shopId: account.ripleyShopId || undefined,
    fetchImpl: dependencies.ripleyFetch || providerFetch(fetch, dependencies.requestTimeoutMs),
  });
}

export async function ripleyShipmentStatuses(client, orderIds) {
  const statuses = new Map();
  if (typeof client?.listAllShipments !== 'function') return statuses;
  const ids = [...new Set(orderIds.map((value) => String(value || '').trim()).filter(Boolean))];
  for (let start = 0; start < ids.length; start += 100) {
    const shipments = await client.listAllShipments({ orderIds: ids.slice(start, start + 100) });
    for (const shipment of shipments) {
      const current = statuses.get(shipment.orderId);
      const updatedAt = shipment.updatedAt || shipment.createdAt || '';
      if (!current || updatedAt >= current.updatedAt) {
        statuses.set(shipment.orderId, { status: shipment.status, updatedAt });
      }
    }
  }
  return statuses;
}

export async function recoverInterruptedOrderSyncRuns(accountIdInput, db) {
  const accountId = positiveId(accountIdInput, 'channelAccountId');
  const target = db || (await loadCore()).pool;
  const runs = await target.query(
    `update order_sync_runs set status='error', finished_at=now(),
       error=coalesce(error, 'La sincronización anterior se interrumpió antes de finalizar.')
     where channel_account_id=$1 and status='running'`,
    [accountId],
  );
  await target.query(
    `update order_sync_state set status='error', last_finished_at=now(),
       last_error=coalesce(last_error, 'La sincronización anterior se interrumpió antes de finalizar.'),
       updated_at=now()
     where channel_account_id=$1 and status='running'`,
    [accountId],
  );
  return { recovered: Number(runs.rowCount ?? runs.rows?.length ?? 0) };
}

export async function syncRipleyPages(db, account, window, runId, dependencies = {}) {
  const client = ripleyClient(account, dependencies);
  const open = await db.query(
    `select external_order_id
     from orders
     where channel_account_id=$1
       and fulfillment_status in ('pending', 'preparing', 'ready_to_ship')
       and order_status not in ('cancelled', 'failed')
     order by id`,
    [account.channelAccountId],
  );
  const openOrderIds = [...new Set((open.rows || [])
    .map((row) => String(row.external_order_id || '').trim())
    .filter(Boolean))];
  const openOrders = [];
  for (let start = 0; start < openOrderIds.length; start += PAGE_SIZE) {
    const page = await client.listOrders({
      orderIds: openOrderIds.slice(start, start + PAGE_SIZE),
      max: PAGE_SIZE,
    });
    openOrders.push(...page.orders);
  }
  let pages = 0;
  let received = 0;
  let upserted = 0;
  let failed = 0;
  let lastLogId = null;
  let completed = false;
  for (let offset = 0; pages < MAX_PAGES; offset += PAGE_SIZE) {
    const page = await client.listOrders({
      max: PAGE_SIZE,
      offset,
      startUpdateDate: window.from,
      endUpdateDate: window.to,
    });
    pages += 1;
    received += page.orders.length;
    const windowOrders = window.initial || window.creationRange
      ? page.orders.filter((order) => {
        const createdAt = new Date(order.createdAt || '');
        return !Number.isNaN(createdAt.getTime())
          && createdAt >= new Date(window.from)
          && createdAt <= new Date(window.to);
      })
      : page.orders;
    const orders = pages === 1
      ? [...new Map([...openOrders, ...windowOrders].map((order) => [order.orderId, order])).values()]
      : windowOrders;
    const shipmentStatuses = await ripleyShipmentStatuses(client, orders.map((order) => order.orderId));
    const shipmentObservedAt = new Date().toISOString();
    for (const listed of orders) {
      try {
        await db.query('begin');
        const normalized = await withRipleyOrderLines(client, listed);
        const shipment = shipmentStatuses.get(normalized.orderId);
        const shipmentStatus = shipment?.status || null;
        const result = await (dependencies.ingestRipleyOrder || ingestRipleyOrder)({
          companyId: account.companyId,
          company: { ...account, id: account.companyId },
          account: {
            id: account.channelAccountId,
            companyId: account.companyId,
            channelCode: account.channelCode,
            displayName: account.displayName,
          },
          normalized,
          shipmentStatus,
          shipmentObservedAt: shipmentStatus ? shipmentObservedAt : null,
          remapFromProvider: window.remapFromProvider === true,
          correlationId: `order-sync:${runId}`,
          eventId: `ripley:${normalized.orderId}:${normalized.updatedAt || normalized.createdAt || 'observed'}:shipment:${shipment?.updatedAt || shipment?.status || 'none'}`,
          source: 'sync',
        }, db);
        await db.query('commit');
        if (!result.skipped) upserted += 1;
        if (result.itemsPending) {
          failed += 1;
          const logged = operationalErrorBody(
            new Error(result.itemsError || 'Ripley no devolvió los items del pedido.'),
            {
              operation: 'order_sync_items',
              context: {
                seller: account.displayName,
                companyId: account.companyId,
                channelAccountId: account.channelAccountId,
                channelCode: account.channelCode,
                runId,
                externalOrderId: normalized.orderId,
              },
            },
          );
          lastLogId = logged.logId;
        }
      } catch (error) {
        await db.query('rollback').catch(() => {});
        failed += 1;
        const logged = operationalErrorBody(error, {
          operation: 'order_sync_order',
          context: {
            seller: account.displayName,
            companyId: account.companyId,
            channelAccountId: account.channelAccountId,
            channelCode: account.channelCode,
            runId,
            externalOrderId: listed.orderId,
          },
        });
        lastLogId = logged.logId;
      }
    }
    const exhaustedByTotal = page.totalCount != null && offset + page.max >= page.totalCount;
    if (exhaustedByTotal || page.orders.length < PAGE_SIZE) {
      completed = true;
      break;
    }
  }
  if (!completed) throw new Error('La sincronización de Ripley excedió el límite seguro de páginas.');
  return { pages, received, upserted, failed, lastLogId };
}

export async function syncMercadoLibrePages(db, account, window, runId, dependencies = {}) {
  const client = dependencies.mercadoLibreClient || await mercadoLibreClientForCompany({
    id: account.companyId,
    mercadoLibreUserId: account.mercadoLibreUserId,
    mercadoLibreSiteId: account.mercadoLibreSiteId,
    mercadoLibreAccessToken: account.mercadoLibreAccessToken,
    mercadoLibreRefreshToken: account.mercadoLibreRefreshToken,
    mercadoLibreTokenExpiresAt: account.mercadoLibreTokenExpiresAt,
    mercadoLibreAppId: account.mercadoLibreAppId,
    mercadoLibreClientSecret: account.mercadoLibreClientSecret,
    mercadoLibreRedirectUri: account.mercadoLibreRedirectUri,
  }, dependencies);
  const pageSize = 50;
  let pages = 0;
  let received = 0;
  let upserted = 0;
  let failed = 0;
  let lastLogId = null;
  let completed = false;
  for (let offset = 0; pages < MAX_PAGES; offset += pageSize) {
    const page = await client.searchOrders({
      sellerId: account.mercadoLibreUserId || account.externalAccountId,
      offset,
      limit: pageSize,
      updatedFrom: window.from,
      updatedTo: window.to,
    });
    pages += 1;
    received += page.orders.length;
    for (const listed of page.orders) {
      try {
        await db.query('begin');
        const enriched = await (dependencies.enrichMercadoLibreOrder || enrichMercadoLibreOrder)(client, listed);
        const result = await (dependencies.ingestMercadoLibreOrder || ingestMercadoLibreOrder)({
          companyId: account.companyId,
          displayName: account.displayName,
          userId: account.mercadoLibreUserId || account.externalAccountId,
          account: {
            id: account.channelAccountId,
            companyId: account.companyId,
            channelCode: account.channelCode,
            displayName: account.displayName,
          },
          normalized: enriched.order,
          shipment: enriched.shipment,
          billing: enriched.billing,
          siteId: account.mercadoLibreSiteId,
          correlationId: `order-sync:${runId}`,
          eventId: `mercado-libre:${enriched.order.orderId}:${enriched.order.updatedAt || enriched.order.createdAt || 'observed'}`,
          source: 'sync',
        }, db);
        await db.query('commit');
        if (!result.skipped) upserted += 1;
      } catch (error) {
        await db.query('rollback').catch(() => {});
        failed += 1;
        const logged = operationalErrorBody(error, {
          operation: 'order_sync_order',
          context: {
            seller: account.displayName,
            companyId: account.companyId,
            channelAccountId: account.channelAccountId,
            channelCode: account.channelCode,
            runId,
            externalOrderId: listed.orderId,
          },
        });
        lastLogId = logged.logId;
      }
    }
    if (page.orders.length < pageSize || offset + page.limit >= page.total) {
      completed = true;
      break;
    }
  }
  if (!completed) throw new Error('La sincronización de Mercado Libre excedió el límite seguro de páginas.');
  return { pages, received, upserted, failed, lastLogId };
}

async function dispatchAccountSync(db, account, window, runId, dependencies) {
  if (account.channelCode === 'mercado_libre') {
    return syncMercadoLibrePages(db, account, window, runId, dependencies);
  }
  if (account.channelCode === 'ripley') {
    return syncRipleyPages(db, account, window, runId, dependencies);
  }
  if (account.channelCode === 'falabella') {
    const result = await (dependencies.syncFalabellaOrders || syncFalabellaOrders)(account.companyId, {
      mode: window.initial || window.creationRange ? 'range_created' : 'range',
      from: window.from,
      to: window.to,
    });
    if (result.status === 'already_running') {
      return { status: 'already_running', pages: 0, received: 0, upserted: 0, failed: 0, lastLogId: null };
    }
    return {
      status: result.status === 'partial' ? 'partial' : 'success',
      pages: Number(result.pages || 0),
      received: Number(result.received || 0),
      upserted: Number(result.upserted || 0),
      failed: Number(result.failed || 0),
      lastLogId: result.lastLogId || null,
      lastError: result.lastError || null,
      lastErrorSource: result.lastErrorSource || null,
      failureSummary: result.failureSummary || null,
    };
  }
  throw new Error(`El canal ${account.channelCode} no admite sincronización de pedidos.`);
}

export async function syncOrderAccount(accountIdInput, options = {}, dependencies = {}) {
  const accountId = positiveId(accountIdInput, 'channelAccountId');
  const core = dependencies.pool ? null : await loadCore();
  const pool = dependencies.pool || core.pool;
  const db = await pool.connect();
  let locked = false;
  let runId = null;
  let account = null;
  try {
    const lock = await db.query('select pg_try_advisory_lock($1,$2) as locked', [LOCK_NAMESPACE, accountId]);
    locked = lock.rows[0]?.locked === true;
    if (!locked) {
      account = await loadAccount(db, accountId).catch(() => null);
      return withAccount(account, { channelAccountId: accountId, status: 'already_running' });
    }
    account = await loadAccount(db, accountId);
    assertEligible(account);
    if (account.channelCode === 'ripley') {
      await (dependencies.remapPersistedRipleyReadyOrders || remapPersistedRipleyReadyOrders)(
        db,
        account.channelAccountId,
      );
    }
    const state = await ensureState(db, accountId);
    await recoverInterruptedOrderSyncRuns(accountId, db);
    const settings = await (dependencies.loadOrderSyncSettings || loadOrderSyncSettings)(db);
    const lookbackDays = options.lookbackDays ?? settings.lookbackDays;
    const mode = options.mode === 'backfill' ? 'backfill' : 'incremental';
    const window = mode === 'backfill'
      ? (options.from
        ? resolveOrderBackfillWindow(options)
        : resolveLookbackBackfillWindow({ lookbackDays, now: options.now }))
      : resolveIncrementalOrderWindow({
        cursor: state.cursor_updated_at,
        now: options.now,
        lookbackDays,
      });
    window.initial = mode === 'incremental' && !state.cursor_updated_at;
    window.creationRange = mode === 'backfill';
    window.remapFromProvider = mode === 'backfill';
    if (new Date(window.from) >= new Date(window.to)) {
      if (account.channelCode === 'falabella') {
        const result = await (dependencies.syncFalabellaOrders || syncFalabellaOrders)(account.companyId, {
          mode: 'incremental',
        });
        if (result.status === 'already_running') {
          return withAccount(account, { channelAccountId: accountId, status: 'already_running' });
        }
        return withAccount(account, {
          channelAccountId: accountId,
          status: result.status === 'partial' ? 'partial' : 'success',
          skipped: result.skipped || 'already_current',
          pages: Number(result.pages || 0),
          received: Number(result.received || 0),
          upserted: Number(result.upserted || 0),
          failed: Number(result.failed || 0),
          logId: result.lastLogId || null,
        });
      }
      return withAccount(account, { channelAccountId: accountId, status: 'success', skipped: 'already_current', logistics: null });
    }
    const run = await db.query(
      `insert into order_sync_runs (channel_account_id, mode, status, cursor_from, cursor_to)
       values ($1,$2,'running',$3,$4) returning id`,
      [accountId, mode, window.from, window.to],
    );
    runId = Number(run.rows[0].id);
    await db.query(
      `update order_sync_state set status='running', last_attempt_at=now(), last_started_at=now(),
       last_error=null, last_log_id=null, last_run_id=$2, updated_at=now()
       where channel_account_id=$1`,
      [accountId, runId],
    );
    const stats = await dispatchAccountSync(db, account, window, runId, dependencies);
    if (stats.status === 'already_running') {
      await db.query(
        `update order_sync_runs set status='error', error=$2, finished_at=now() where id=$1`,
        [runId, 'La sincronización de Falabella ya estaba en curso.'],
      );
      await db.query(
        `update order_sync_state set status=$2, last_attempt_at=$3, last_started_at=$4,
         last_finished_at=now(), last_error=null, last_run_id=$5, updated_at=now()
         where channel_account_id=$1`,
        [
          accountId,
          state.status && state.status !== 'running' ? state.status : 'pending',
          state.last_attempt_at || null,
          state.last_started_at || null,
          state.last_run_id || null,
        ],
      );
      return withAccount(account, { channelAccountId: accountId, status: 'already_running', runId });
    }
    const status = stats.failed > 0 || stats.status === 'partial' ? 'partial' : 'success';
    await db.query(
      `update order_sync_runs set status=$2, pages_count=$3, received_count=$4,
       upserted_count=$5, failed_count=$6, log_id=$7, finished_at=now() where id=$1`,
      [runId, status, stats.pages, stats.received, stats.upserted, stats.failed, stats.lastLogId],
    );
    await db.query(
      `update order_sync_state set status=$2, last_finished_at=now(),
       last_successful_sync_at=case when $2='success' then now() else last_successful_sync_at end,
       cursor_updated_at=case when $2='success' and $3='incremental' then $4::timestamptz else cursor_updated_at end,
       last_error=case when $2='partial' then $5 else null end,
       last_error_source=case when $2='partial' then $11 else null end,
       last_log_id=$6, last_pages_processed=$7, last_orders_received=$8,
       last_orders_upserted=$9, last_orders_failed=$10, updated_at=now()
       where channel_account_id=$1`,
      [
        accountId, status, mode, window.to,
        status === 'partial' ? partialAccountSyncMessage(stats.failed, stats.lastError, stats.failureSummary) : null,
        stats.lastLogId, stats.pages, stats.received, stats.upserted, stats.failed,
        stats.lastErrorSource || null,
      ],
    );
    return withAccount(account, {
      channelAccountId: accountId,
      status,
      runId,
      logId: stats.lastLogId,
      ...(status === 'partial' ? {
        error: partialAccountSyncMessage(stats.failed, stats.lastError, stats.failureSummary),
        errorSource: stats.lastErrorSource || null,
      } : {}),
      pages: stats.pages,
      received: stats.received,
      upserted: stats.upserted,
      failed: stats.failed,
      logistics: stats.logistics || null,
    });
  } catch (error) {
    const logged = operationalErrorBody(error, {
      operation: 'order_sync_account',
      context: {
        seller: companyDisplayName(account) || account?.displayName,
        companyId: account?.companyId,
        channelAccountId: accountId,
        channelCode: account?.channelCode,
        runId,
        source: errorSourceFor(error, account?.channelCode) || undefined,
      },
    });
    if (runId) {
      await db.query(
        `update order_sync_runs set status='error', error=$2, log_id=$3, finished_at=now() where id=$1`,
        [runId, logged.error, logged.logId],
      ).catch(() => {});
    }
    await db.query(
      `update order_sync_state set status='error', last_finished_at=now(), last_error=$2,
       last_error_source=$5, last_log_id=$3, last_run_id=coalesce($4,last_run_id), updated_at=now()
       where channel_account_id=$1`,
      [accountId, logged.error, logged.logId, runId, errorSourceFor(error, account?.channelCode)],
    ).catch(() => {});
    return withAccount(account, {
      channelAccountId: accountId,
      status: 'error',
      runId,
      logId: logged.logId,
      error: logged.error,
      errorSource: errorSourceFor(error, account?.channelCode),
    });
  } finally {
    if (locked) await db.query('select pg_advisory_unlock($1,$2)', [LOCK_NAMESPACE, accountId]).catch(() => {});
    db.release();
  }
}

async function eligibleAccountIds(filters = {}, db) {
  const target = db || (await loadCore()).pool;
  const values = [];
  const where = [
    'c.activo=true',
    'a.active=true',
    'a.auto_create_orders=true',
    "ch.code in ('falabella','ripley','mercado_libre')",
    `case ch.code
      when 'falabella' then nullif(trim(c.falabella_api_user_id), '') is not null
        and nullif(trim(c.falabella_api_key), '') is not null
      when 'ripley' then nullif(trim(c.ripley_api_key), '') is not null
      when 'mercado_libre' then nullif(trim(c.mercado_libre_refresh_token), '') is not null
        and nullif(trim(c.mercado_libre_user_id), '') is not null
        and a.external_account_id=trim(c.mercado_libre_user_id)
      else false end`,
  ];
  for (const [field, column] of [['companyId', 'a.company_id'], ['channelAccountId', 'a.id']]) {
    const id = positiveId(filters[field], field);
    if (!id) continue;
    values.push(id);
    where.push(`${column}=$${values.length}`);
  }
  const channelCode = String(filters.channelCode || '').trim().toLowerCase();
  if (channelCode) {
    if (!SYNC_CHANNELS.has(channelCode)) {
      throw new Error('channelCode inválido.');
    }
    values.push(channelCode);
    where.push(`ch.code=$${values.length}`);
  }
  if (Array.isArray(filters.channelCodes) && filters.channelCodes.length) {
    const allowed = filters.channelCodes
      .map((code) => String(code || '').trim().toLowerCase())
      .filter((code) => SYNC_CHANNELS.has(code));
    if (!allowed.length) return [];
    where.push(`ch.code in (${allowed.map((_, index) => `$${values.length + index + 1}`).join(',')})`);
    values.push(...allowed);
  }
  if (filters.due === true) {
    const intervalMinutes = clampPositiveMinutes(filters.intervalMinutes);
    values.push(intervalMinutes);
    where.push(`(
      state.last_attempt_at is null
      or state.last_attempt_at <= now() - ($${values.length} * interval '1 minute') + interval '${ORDER_SYNC_DUE_TOLERANCE_SECONDS} seconds'
    )`);
  }
  const result = await target.query(
    `select a.id
     from order_channel_accounts a
     join order_channels ch on ch.id=a.channel_id
     join companies c on c.id=a.company_id
     left join order_sync_state state on state.channel_account_id=a.id
     where ${where.join(' and ')}
     order by coalesce(state.last_attempt_at, '-infinity'::timestamptz), a.id`,
    values,
  );
  return result.rows.map((row) => Number(row.id));
}

async function mapBounded(values, limit, mapper) {
  const output = new Array(values.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, values.length) }, async () => {
    while (cursor < values.length) {
      const index = cursor;
      cursor += 1;
      output[index] = await mapper(values[index]);
    }
  });
  await Promise.all(workers);
  return output;
}

function clampPositiveMinutes(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : 15;
}

function requestedSyncChannels(options = {}) {
  if (Array.isArray(options.channelCodes) && options.channelCodes.length) {
    return options.channelCodes.map((code) => String(code || '').trim().toLowerCase());
  }
  const single = String(options.channelCode || '').trim().toLowerCase();
  if (single) return [single];
  return ['falabella', 'ripley', 'mercado_libre'];
}

export async function syncOrders(options = {}, dependencies = {}) {
  const closer = dependencies.closeStaleMarketplaceFulfillment || closeStaleMarketplaceFulfillment;
  if (typeof closer === 'function') {
    const core = dependencies.db || dependencies.pool ? null : await loadCore();
    await closer(dependencies.db || dependencies.pool || core.pool);
  }
  const settings = await (dependencies.loadOrderSyncSettings || loadOrderSyncSettings)(dependencies.db);
  const ripleyOn = await (dependencies.isRipleySyncEnabled || isRipleySyncEnabled)(dependencies.db);
  const mercadoLibreOn = await (dependencies.isMercadoLibreSyncEnabled || isMercadoLibreSyncEnabled)(dependencies.db);
  const channelCodes = requestedSyncChannels(options).filter((code) => (
    (code !== 'ripley' || ripleyOn) && (code !== 'mercado_libre' || mercadoLibreOn)
  ));
  if (!channelCodes.length) return { results: [], settings };
  const ids = await eligibleAccountIds({
    ...options,
    channelCodes,
    intervalMinutes: effectiveOrderSyncIntervalMinutes(settings.intervalMinutes, dependencies.now?.() || new Date()),
  }, dependencies.db);
  const concurrency = Math.min(Math.max(Number(dependencies.concurrency || DEFAULT_CONCURRENCY), 1), 10);
  const results = await mapBounded(ids, concurrency, (id) => syncOrderAccount(id, {
    ...options,
    lookbackDays: options.lookbackDays ?? settings.lookbackDays,
  }, dependencies));
  return { results, settings };
}

export function startOrderSyncScheduler(dependencies = {}) {
  let running = false;
  const tick = async () => {
    // El flag vive en BD (panel superadmin); la env solo actúa como kill-switch.
    const [falabellaOn, ripleyOn, mercadoLibreOn] = await Promise.all([
      isFalabellaSyncEnabled(dependencies.db),
      isRipleySyncEnabled(dependencies.db),
      isMercadoLibreSyncEnabled(dependencies.db),
    ]);
    const channelCodes = [
      falabellaOn ? 'falabella' : null,
      ripleyOn ? 'ripley' : null,
      mercadoLibreOn ? 'mercado_libre' : null,
    ].filter(Boolean);
    if (!channelCodes.length) return;
    if (running) return;
    running = true;
    try {
      await syncOrders({ mode: 'incremental', due: true, channelCodes }, dependencies);
    } finally {
      running = false;
    }
  };
  const initial = setTimeout(() => tick().catch((error) => console.error('[ORDER SYNC]', error)), 30_000);
  const interval = setInterval(() => tick().catch((error) => console.error('[ORDER SYNC]', error)), 60_000);
  initial.unref?.();
  interval.unref?.();
  return { tick, initial, interval };
}
