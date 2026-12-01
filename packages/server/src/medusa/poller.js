// Lectura de pedidos de las Tiendas Medusa (flag medusa_sync).
//  - cada 60 s: GET /admin/orders por updated_at desde el cursor menos 10 min;
//  - cada 15 min: barrido por created_at de los últimos 3 días, porque
//    capturar el pago no cambia updated_at del pedido.
// Solo entran pedidos pagados (captured / partially_refunded) y no borradores.
// Zentofact es dueño del despacho: lo que Medusa diga de su despacho va solo a
// provider_status y a una alerta si alguien despachó desde la tienda.

import { cancelStoreOrder, upsertStoreOrder } from '../integration/store-orders.js';
import { ProblemError } from '../integration/problems.js';
import { isMedusaSyncEnabled } from '../system-config.js';
import { disableMedusaEndpoint, listActiveMedusaAccountIds, loadMedusaConnection } from './accounts.js';
import { MedusaApiError } from './client.js';
import { withAdvisoryLock } from './lock.js';
import {
  buildStoreOrderPayload,
  isIngestable,
  isPickupShippingOption,
  medusaFulfillmentRank,
  ORDER_FIELDS,
  shippingOptionIds,
  ZENTOFACT_FULFILLMENT_RANK,
} from './payload.js';

export const OVERLAP_MS = 10 * 60_000;
export const SWEEP_EVERY_MS = 15 * 60_000;
export const SWEEP_LOOKBACK_MS = 3 * 24 * 60 * 60_000;
const PAGE_LIMIT = 50;
const MAX_PAGES = 40;
const PICKUP_CACHE_TTL_MS = 60 * 60_000;

let corePromise;
function loadCore() {
  corePromise ||= import('@zentofact/core');
  return corePromise;
}

const pickupCache = new Map();

/** Recojo en tienda según la opción de envío (cacheado por cuenta y opción). */
export async function resolvePickup(connection, order, { now = Date.now(), cache = pickupCache } = {}) {
  for (const optionId of shippingOptionIds(order)) {
    const key = `${connection.account.id}:${optionId}`;
    const cached = cache.get(key);
    if (cached && now - cached.at < PICKUP_CACHE_TTL_MS) {
      if (cached.pickup) return true;
      continue;
    }
    let pickup = false;
    try {
      pickup = isPickupShippingOption(await connection.client.getShippingOption(optionId));
    } catch (error) {
      if (!(error instanceof MedusaApiError && error.status === 404)) throw error;
    }
    cache.set(key, { pickup, at: now });
    if (pickup) return true;
  }
  return false;
}

/** Ventanas a leer en esta vuelta. Pura. */
export function pollWindows(state, now = new Date(), { forceSweep = false } = {}) {
  const nowMs = now.getTime();
  const cursor = state?.updated_cursor ? new Date(state.updated_cursor).getTime() : null;
  const since = cursor == null ? nowMs - SWEEP_LOOKBACK_MS : cursor - OVERLAP_MS;
  const lastSweep = state?.last_sweep_at ? new Date(state.last_sweep_at).getTime() : null;
  const windows = [{ field: 'updated_at', since: new Date(since).toISOString() }];
  if (forceSweep || lastSweep == null || nowMs - lastSweep >= SWEEP_EVERY_MS) {
    windows.push({ field: 'created_at', since: new Date(nowMs - SWEEP_LOOKBACK_MS).toISOString() });
  }
  return windows;
}

async function findOrder(db, accountId, externalId) {
  return (await db.query(
    `select id, order_status, fulfillment_status, provider_status, provider_updated_at, metadata
     from orders where channel_account_id=$1 and external_order_id=$2`,
    [accountId, externalId],
  )).rows[0] || null;
}

/** provider_status y alerta de despacho hecho a mano en la tienda. */
async function recordProviderFulfillment(db, orderRow, medusaOrder) {
  const providerStatus = String(medusaOrder.fulfillment_status || '') || null;
  const zfRank = ZENTOFACT_FULFILLMENT_RANK[orderRow.fulfillment_status];
  const manual = zfRank != null && medusaFulfillmentRank(providerStatus) > zfRank;
  const flagged = Boolean(orderRow.metadata?.medusaManualFulfillment);
  if (orderRow.provider_status === providerStatus && manual === flagged) return;
  await db.query(
    `update orders set provider_status=$2,
       metadata = case when $3::boolean
         then metadata || jsonb_build_object('medusaManualFulfillment', jsonb_build_object('status', $2::text, 'detectedAt', now()))
         else metadata - 'medusaManualFulfillment' end
     where id=$1`,
    [orderRow.id, providerStatus, manual],
  );
}

const REFUND_STATUSES = new Set(['refunded']);

/**
 * Deja payment_status='refunded' en Zentofact cuando la tienda reembolsó todo.
 * Con `alert` (pedido no cancelado en la tienda) marca el pedido para el aviso
 * «Tiendas Medusa requieren atención»: el operador decide (no se cancela solo).
 * Devuelve true si cambió algo.
 */
async function recordRefund(db, existing, medusaOrder, { alert }) {
  if (!REFUND_STATUSES.has(String(medusaOrder.payment_status || ''))) return false;
  const flagged = existing.metadata?.medusaManualFulfillment?.status === 'refunded';
  const changed = (await db.query(
    `update orders set payment_status='refunded',
       metadata = case when $2::boolean
         then metadata || jsonb_build_object('medusaManualFulfillment', jsonb_build_object('status', 'refunded', 'detectedAt', now()))
         else metadata end,
       updated_at=now()
     where id=$1 and (payment_status is distinct from 'refunded' or ($2::boolean and not $3::boolean))`,
    [existing.id, alert, flagged],
  )).rowCount;
  if (changed) {
    await db.query(
      `insert into order_events (order_id, event_type, source, idempotency_key, previous_values, new_values, payload)
       values ($1, 'order.medusa_refunded', 'sync', $2, '{}'::jsonb, '{"paymentStatus":"refunded"}'::jsonb, $3)
       on conflict (order_id, idempotency_key) do nothing`,
      [existing.id, `medusa.refunded:${existing.id}`, JSON.stringify({ medusaStatus: medusaOrder.status || null })],
    );
  }
  return changed > 0;
}

/**
 * Procesa un pedido de Medusa: ingiere el pagado, cancela el cancelado en la
 * tienda (libera stock y nota de crédito según la política) y registra el
 * despacho de la tienda. Devuelve qué pasó.
 */
export async function processMedusaOrder(db, connection, order, deps = {}) {
  if (!order?.id || order.is_draft_order === true) return 'skipped';
  const { account } = connection;
  const existing = await findOrder(db, account.id, order.id);

  if (order.status === 'canceled') {
    if (!existing) return 'skipped';
    if (existing.order_status === 'cancelled' || existing.fulfillment_status === 'cancelled') {
      await recordRefund(db, existing, order, { alert: false });
      return 'unchanged';
    }
    try {
      await cancelStoreOrder(account, order.id, { reason: 'other', note: 'Cancelado en la tienda Medusa.' }, db);
      await recordRefund(db, existing, order, { alert: false });
    } catch (error) {
      if (error instanceof ProblemError && error.code === 'order_already_shipped') {
        // Salió del almacén y la tienda lo canceló: el stock no se libera solo.
        await db.query(
          `update orders set provider_status='canceled', metadata = metadata || jsonb_build_object('medusaManualFulfillment',
             jsonb_build_object('status', 'canceled', 'detectedAt', now())) where id=$1`,
          [existing.id],
        );
        return 'cancel_after_shipping';
      }
      throw error;
    }
    return 'cancelled';
  }

  if (!isIngestable(order)) {
    // Reembolso total sin cancelar: no se cancela solo; se registra y se avisa.
    if (existing && REFUND_STATUSES.has(String(order.payment_status || ''))) {
      return (await recordRefund(db, existing, order, { alert: true })) ? 'refunded' : 'unchanged';
    }
    return 'unpaid';
  }
  let result = 'unchanged';
  const sameVersion = existing?.provider_updated_at && order.updated_at
    && new Date(existing.provider_updated_at).getTime() === new Date(order.updated_at).getTime();
  if (!sameVersion) {
    const pickup = await resolvePickup(connection, order, deps);
    const payload = buildStoreOrderPayload(order, { pickup });
    try {
      const upserted = await upsertStoreOrder(account, order.id, payload, db);
      result = upserted.created ? 'created' : 'updated';
    } catch (error) {
      if (error instanceof ProblemError && ['stale_update', 'order_cancellation_pending'].includes(error.code)) {
        result = 'unchanged';
      } else {
        throw error;
      }
    }
  }
  const row = await findOrder(db, account.id, order.id);
  if (row) await recordProviderFulfillment(db, row, order);
  return result;
}

function describeError(error) {
  if (error instanceof ProblemError) {
    const detail = Array.isArray(error.extra?.errors)
      ? error.extra.errors.map((entry) => `${entry.path}: ${entry.message}`).join('; ')
      : '';
    return `${error.detail}${detail ? ` ${detail}` : ''}`.slice(0, 500);
  }
  return String(error?.message || error).slice(0, 500);
}

async function saveState(db, accountId, fields) {
  const keys = Object.keys(fields);
  const sets = keys.map((key, index) => `${key}=$${index + 2}`).join(', ');
  await db.query(
    `insert into medusa_sync_state (channel_account_id) values ($1) on conflict (channel_account_id) do nothing`,
    [accountId],
  );
  await db.query(
    `update medusa_sync_state set ${sets}, updated_at=now() where channel_account_id=$1`,
    [accountId, ...keys.map((key) => fields[key])],
  );
}

/** Cursor nuevo: el mayor updated_at leído, sin pasar del primer pedido fallido. */
export function nextCursor(current, maxUpdated, minFailed) {
  const currentMs = current ? new Date(current).getTime() : null;
  let next = maxUpdated ?? currentMs;
  if (next != null && minFailed != null && minFailed < next) next = Math.max(minFailed, currentMs ?? minFailed);
  return next == null ? null : new Date(next);
}

/**
 * Incremental por updated_at ascendente con paginación por clave: cada página
 * pide `updated_at >= último leído` y salta los ya vistos con ese mismo
 * updated_at. Un pedido que cambia mientras se pagina se mueve hacia adelante
 * y se lee después (con offset podía saltarse). Lo que no entra en MAX_PAGES
 * sigue en la próxima vuelta desde el cursor.
 */
async function readIncremental(connection, window, handle) {
  let since = window.since;
  let skip = 0;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const data = await connection.client.listOrders({
      fields: ORDER_FIELDS,
      order: 'updated_at',
      limit: PAGE_LIMIT,
      offset: skip,
      updated_at: { $gte: since },
    });
    const orders = data.orders || [];
    for (const order of orders) await handle(order, window);
    if (orders.length < PAGE_LIMIT) return;
    const last = orders.at(-1)?.updated_at;
    if (!last) return;
    const sameAsLast = orders.filter((order) => order.updated_at === last).length;
    if (last === since) {
      skip += sameAsLast;
    } else {
      since = last;
      skip = sameAsLast;
    }
  }
}

/**
 * Barrido por created_at, del más nuevo al más viejo: los pedidos recientes
 * (los que importan) entran primero aunque haya más de MAX_PAGES páginas.
 * Un pedido nuevo durante el barrido solo repite lecturas (es idempotente).
 */
async function readSweep(connection, window, handle) {
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const data = await connection.client.listOrders({
      fields: ORDER_FIELDS,
      order: '-created_at',
      limit: PAGE_LIMIT,
      offset: page * PAGE_LIMIT,
      created_at: { $gte: window.since },
    });
    const orders = data.orders || [];
    for (const order of orders) await handle(order, window);
    if (orders.length < PAGE_LIMIT) return;
  }
}

/** Una vuelta de lectura de una tienda. */
export async function pollMedusaAccount(db, accountId, { now = new Date(), env, fetchImpl, forceSweep = false } = {}) {
  const outcome = await withAdvisoryLock(db, `medusa-poll:${accountId}`, async () => {
    const connection = await loadMedusaConnection(db, accountId, { env, fetchImpl });
    if (!connection) return { skipped: 'tienda no conectada' };
    const state = (await db.query('select * from medusa_sync_state where channel_account_id=$1', [accountId])).rows[0] || null;
    const windows = pollWindows(state, now, { forceSweep });
    const counts = { read: 0, created: 0, updated: 0, cancelled: 0, unpaid: 0, refunded: 0, errors: 0 };
    const errors = [];
    let maxUpdated = state?.updated_cursor ? new Date(state.updated_cursor).getTime() : null;
    let minFailed = null;
    const handle = async (order, window) => {
      counts.read += 1;
      const updatedMs = order.updated_at ? new Date(order.updated_at).getTime() : null;
      try {
        const result = await processMedusaOrder(db, connection, order);
        if (result in counts) counts[result] += 1;
        if (window.field === 'updated_at' && updatedMs != null && (maxUpdated == null || updatedMs > maxUpdated)) {
          maxUpdated = updatedMs;
        }
      } catch (error) {
        if (error instanceof MedusaApiError && (error.status === 401 || error.status === 403)) throw error;
        counts.errors += 1;
        errors.push(`${order.custom_display_id || `#${order.display_id ?? order.id}`}: ${describeError(error)}`);
        // El cursor no pasa de un pedido fallido reciente: se vuelve a leer.
        if (updatedMs != null && nowMs - updatedMs < SWEEP_LOOKBACK_MS && (minFailed == null || updatedMs < minFailed)) {
          minFailed = updatedMs;
        }
      }
    };
    const nowMs = now.getTime();
    try {
      for (const window of windows) {
        if (window.field === 'updated_at') {
          await readIncremental(connection, window, handle);
        } else {
          await readSweep(connection, window, handle);
        }
      }
    } catch (error) {
      if (error instanceof MedusaApiError && (error.status === 401 || error.status === 403)) {
        await disableMedusaEndpoint(db, connection.endpoint.id, error.message);
      }
      await saveState(db, accountId, {
        last_poll_at: now,
        last_error: describeError(error),
        last_error_at: now,
      });
      return { ...counts, error: describeError(error) };
    }
    const sweep = windows.some((window) => window.field === 'created_at');
    await saveState(db, accountId, {
      last_poll_at: now,
      updated_cursor: nextCursor(state?.updated_cursor, maxUpdated, minFailed),
      ...(sweep ? { last_sweep_at: now } : {}),
      ...(errors.length
        ? { last_error: errors.slice(0, 3).join(' · ').slice(0, 1000), last_error_at: now }
        : { last_success_at: now, last_error: null, last_error_at: null }),
    });
    return counts;
  });
  return outcome.skipped ? { skipped: 'en curso' } : outcome.result;
}

/** Vuelta del worker: todas las tiendas Medusa activas, si el flag está encendido. */
export async function pollMedusaStores({ db, env, fetchImpl, now } = {}) {
  const pool = db || (await loadCore()).pool;
  if (!await isMedusaSyncEnabled(pool)) return { skipped: 'flag medusa_sync apagado' };
  const results = {};
  for (const accountId of await listActiveMedusaAccountIds(pool)) {
    try {
      results[accountId] = await pollMedusaAccount(pool, accountId, { env, fetchImpl, now });
    } catch (error) {
      console.error('[medusa:pedidos]', accountId, error?.message || error);
      results[accountId] = { error: String(error?.message || error) };
    }
  }
  return results;
}
