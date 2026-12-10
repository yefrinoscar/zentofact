// Espejo de stock Zentofact → Tienda Medusa, fuera del outbox. Solo para
// tiendas con stockSync='on', en el almacén elegido al conectar.
//  - incremental cada 30 s: SKUs anotados en medusa_stock_changes;
//  - conciliación completa cada 15 min (y «Comparar stock», sin escribir).
// Fórmula por SKU (los valores se calculan al momento de enviar):
//   stocked = max(0, disponibleZentofact − R_ajenas) + R_medusa_total
// R_medusa_total: reservas de Medusa del ítem en el almacén.
// R_ajenas: reservas cuyo line_item_id no es una línea de pedido que Zentofact
// ya reservó o descontó (pedidos aún no ingeridos, reservas manuales).

import {
  disableMedusaEndpoint,
  listActiveMedusaAccountIds,
  loadMedusaAccount,
  loadMedusaConnection,
  MedusaStoreError,
} from './accounts.js';
import { MedusaApiError } from './client.js';
import { withAdvisoryLock } from './lock.js';
import { shippingTypesDue, syncMedusaShippingTypes } from './shipping-type.js';

export const STOCK_PUSH_EVERY_MS = 30_000;
export const RECONCILE_EVERY_MS = 15 * 60_000;
const PAGE = 100;
const CHANGES_PER_RUN = 200;
const INVENTORY_FIELDS = 'id,sku,*location_levels';
const RESERVATION_FIELDS = 'id,inventory_item_id,line_item_id,quantity,location_id';

let corePromise;
function loadCore() {
  corePromise ||= import('@zentofact/core');
  return corePromise;
}

/** stocked objetivo. Pura. */
export function targetStocked({ zfAvailable, foreignReserved = 0, medusaReserved = 0 }) {
  return Math.max(0, Math.floor(Number(zfAvailable) || 0) - Math.max(0, Number(foreignReserved) || 0))
    + Math.max(0, Number(medusaReserved) || 0);
}

/**
 * Filas de comparación. Pura: recibe ítems de Medusa (con location_levels),
 * reservas del almacén, disponible de Zentofact por SKU y las líneas que
 * Zentofact ya reservó/descontó.
 */
export function buildStockRows({ items, reservations, availableBySku, knownLineItems, locationId }) {
  const byItem = new Map();
  for (const reservation of reservations) {
    if (reservation.location_id && reservation.location_id !== locationId) continue;
    const entry = byItem.get(reservation.inventory_item_id) || { total: 0, foreign: 0 };
    const quantity = Number(reservation.quantity) || 0;
    entry.total += quantity;
    if (!reservation.line_item_id || !knownLineItems.has(reservation.line_item_id)) entry.foreign += quantity;
    byItem.set(reservation.inventory_item_id, entry);
  }
  const rows = [];
  for (const item of items) {
    const sku = String(item.sku || '').trim();
    if (!sku || !availableBySku.has(sku)) continue;
    const level = (item.location_levels || []).find((entry) => entry.location_id === locationId) || null;
    const reserved = byItem.get(item.id) || { total: 0, foreign: 0 };
    const medusaReserved = level?.reserved_quantity != null ? Number(level.reserved_quantity) : reserved.total;
    const zfAvailable = availableBySku.get(sku);
    const target = targetStocked({ zfAvailable, foreignReserved: reserved.foreign, medusaReserved });
    const currentStocked = level ? Number(level.stocked_quantity) || 0 : null;
    rows.push({
      sku,
      inventoryItemId: item.id,
      levelExists: Boolean(level),
      zfAvailable,
      foreignReserved: reserved.foreign,
      medusaReserved,
      currentStocked,
      targetStocked: target,
      changed: currentStocked !== target,
    });
  }
  return rows;
}

/** Cuerpo de POST /admin/inventory-items/location-levels/batch. */
export function batchBody(rows, locationId) {
  const update = [];
  const create = [];
  for (const row of rows) {
    if (!row.changed) continue;
    const entry = { inventory_item_id: row.inventoryItemId, location_id: locationId, stocked_quantity: row.targetStocked };
    (row.levelExists ? update : create).push(entry);
  }
  return { ...(create.length ? { create } : {}), ...(update.length ? { update } : {}) };
}

/**
 * Disponible de Zentofact por SKU de la tienda. El SKU se resuelve primero por
 * la publicación `medusa` de esta tienda (seller_sku, asociación manual) y si
 * no hay, por products.main_sku.
 */
async function zentofactAvailable(db, skus, accountId) {
  if (!skus.length) return new Map();
  const rows = (await db.query(
    `with wanted as (select distinct unnest($1::text[]) as sku),
     resolved as (
       select w.sku, coalesce(
         (select l.product_id from product_listings l join products lp on lp.id=l.product_id
          where l.channel_code='medusa' and l.channel_account_id=$2 and l.seller_sku=w.sku
            and l.status <> 'unlinked' and lp.status <> 'archived'
          order by l.id limit 1),
         (select p.id from products p where p.main_sku=w.sku and p.status <> 'archived' order by p.id limit 1)
       ) as product_id
       from wanted w
     )
     select r.sku,
       coalesce(i.quantity_on_hand, 0) - coalesce(i.quantity_reserved, 0) - coalesce(i.quantity_pending_return, 0) as available
     from resolved r left join product_inventory i on i.product_id=r.product_id
     where r.product_id is not null`,
    [skus, accountId],
  )).rows;
  return new Map(rows.map((row) => [row.sku, Number(row.available)]));
}

async function knownLineItems(db, accountId, lineItemIds) {
  if (!lineItemIds.length) return new Set();
  const rows = (await db.query(
    `select distinct oi.external_item_id from order_items oi join orders o on o.id=oi.order_id
     where o.channel_account_id=$1 and oi.external_item_id = any($2::text[])
       and oi.stock_state in ('pending', 'applied') and coalesce(oi.stock_applied_quantity, 0) > 0`,
    [accountId, lineItemIds],
  )).rows;
  return new Set(rows.map((row) => row.external_item_id));
}

async function listReservationsFor(client, locationId, itemIds) {
  const reservations = [];
  for (let start = 0; start < itemIds.length; start += PAGE) {
    const chunk = itemIds.slice(start, start + PAGE);
    for (let offset = 0; ; offset += PAGE) {
      const data = await client.listReservations({
        location_id: locationId,
        inventory_item_id: chunk,
        fields: RESERVATION_FIELDS,
        order: 'id',
        limit: PAGE,
        offset,
      });
      const page = data.reservations || [];
      reservations.push(...page);
      if (page.length < PAGE) break;
    }
  }
  return reservations;
}

/** Calcula las filas para un conjunto de ítems de Medusa (una página o SKUs). */
async function rowsForItems(db, connection, items) {
  const locationId = connection.settings.stockLocationId;
  const skus = [...new Set(items.map((item) => String(item.sku || '').trim()).filter(Boolean))];
  const availableBySku = await zentofactAvailable(db, skus, connection.account.id);
  const relevant = items.filter((item) => availableBySku.has(String(item.sku || '').trim()));
  if (!relevant.length) return [];
  const reservations = await listReservationsFor(connection.client, locationId, relevant.map((item) => item.id));
  const known = await knownLineItems(db, connection.account.id, [...new Set(reservations.map((r) => r.line_item_id).filter(Boolean))]);
  return buildStockRows({ items: relevant, reservations, availableBySku, knownLineItems: known, locationId });
}

async function sendBatch(connection, rows) {
  const changed = rows.filter((row) => row.changed);
  for (let start = 0; start < changed.length; start += PAGE) {
    const body = batchBody(changed.slice(start, start + PAGE), connection.settings.stockLocationId);
    if (body.create || body.update) await connection.client.batchLocationLevels(body);
  }
  return changed.length;
}

/** Ítems de Medusa por SKU (en lotes de 100). */
async function itemsBySku(connection, skus) {
  const items = [];
  for (let start = 0; start < skus.length; start += PAGE) {
    const data = await connection.client.listInventoryItems({
      sku: skus.slice(start, start + PAGE),
      fields: INVENTORY_FIELDS,
      limit: PAGE,
    });
    items.push(...(data.inventory_items || []));
  }
  return items;
}

/**
 * Recorre todos los ítems de inventario de la tienda. compareOnly no escribe.
 * Devuelve diferencias (hasta `maxRows`) y totales.
 */
export async function reconcileMedusaStock(db, connection, { compareOnly = false, maxRows = 500 } = {}) {
  if (!connection.settings.stockLocationId) throw new MedusaStoreError('Elige el almacén de la tienda antes de comparar el stock.');
  const differences = [];
  let scanned = 0;
  let matched = 0;
  let changedCount = 0;
  let pushed = 0;
  for (let offset = 0; ; offset += PAGE) {
    // Orden estable: sin `order` la paginación por offset puede repetir o saltar ítems.
    const data = await connection.client.listInventoryItems({ fields: INVENTORY_FIELDS, order: 'id', limit: PAGE, offset });
    const items = data.inventory_items || [];
    scanned += items.length;
    const rows = await rowsForItems(db, connection, items);
    matched += rows.length;
    const changed = rows.filter((row) => row.changed);
    changedCount += changed.length;
    for (const row of changed) if (differences.length < maxRows) differences.push(row);
    if (!compareOnly) pushed += await sendBatch(connection, rows);
    if (items.length < PAGE) break;
  }
  return { scanned, matched, differences: changedCount, rows: differences, pushed };
}

async function saveStockState(db, accountId, fields) {
  const keys = Object.keys(fields);
  await db.query(
    `insert into medusa_sync_state (channel_account_id) values ($1) on conflict (channel_account_id) do nothing`,
    [accountId],
  );
  await db.query(
    `update medusa_sync_state set ${keys.map((key, index) => `${key}=$${index + 2}`).join(', ')}, updated_at=now()
     where channel_account_id=$1`,
    [accountId, ...keys.map((key) => fields[key])],
  );
}

/** Empuja los SKUs anotados en medusa_stock_changes. */
export async function pushChangedStock(db, connection) {
  const accountId = connection.account.id;
  const taken = (await db.query(
    `delete from medusa_stock_changes where (channel_account_id, product_id) in (
       select channel_account_id, product_id from medusa_stock_changes
       where channel_account_id=$1 order by changed_at limit $2
     ) returning product_id`,
    [accountId, CHANGES_PER_RUN],
  )).rows.map((row) => Number(row.product_id));
  if (!taken.length) return { products: 0, pushed: 0 };
  try {
    // SKUs del producto en la tienda: main_sku y los seller_sku de sus publicaciones `medusa`.
    const skus = (await db.query(
      `select main_sku as sku from products where id = any($1::bigint[]) and nullif(trim(main_sku), '') is not null
       union
       select seller_sku from product_listings
       where channel_code='medusa' and channel_account_id=$2 and product_id = any($1::bigint[])
         and status <> 'unlinked' and nullif(trim(seller_sku), '') is not null`,
      [taken, accountId],
    )).rows.map((row) => row.sku);
    const rows = await rowsForItems(db, connection, await itemsBySku(connection, skus));
    const pushed = await sendBatch(connection, rows);
    return { products: taken.length, pushed };
  } catch (error) {
    // Se devuelven a la cola para la próxima vuelta.
    await db.query(
      `insert into medusa_stock_changes (channel_account_id, product_id)
       select $1, unnest($2::bigint[]) on conflict do nothing`,
      [accountId, taken],
    );
    throw error;
  }
}

/**
 * Copia el Tipo de envío a la tienda si algún producto cambió desde la última
 * vez. Un fallo no detiene el stock: se registra y se reintenta en la próxima vuelta.
 */
async function syncShippingTypesIfDue(db, connection, { now, force = false } = {}) {
  const accountId = connection.account.id;
  try {
    if (!force && !(await shippingTypesDue(db, accountId, { now, maxAgeMs: RECONCILE_EVERY_MS }))) return null;
    // Hora de la base antes de leer: lo que cambie durante la vuelta entra en la siguiente.
    const startedAt = (await db.query('select now() as now')).rows[0].now;
    const result = await syncMedusaShippingTypes(db, connection);
    await saveStockState(db, accountId, { last_shipping_type_sync_at: startedAt });
    return result;
  } catch (error) {
    if (error instanceof MedusaApiError && (error.status === 401 || error.status === 403)) {
      await disableMedusaEndpoint(db, connection.endpoint.id, error.message);
    }
    console.error('[medusa:shipping-type]', accountId, error?.message || error);
    return { error: String(error?.message || error) };
  }
}

/** Una vuelta de stock de una tienda: conciliación si toca, si no incremental. */
export async function syncMedusaStockAccount(db, accountId, { now = new Date(), env, fetchImpl, forceReconcile = false } = {}) {
  const outcome = await withAdvisoryLock(db, `medusa-stock:${accountId}`, async () => {
    const connection = await loadMedusaConnection(db, accountId, { env, fetchImpl });
    if (!connection) return { skipped: 'tienda no conectada' };
    // El Tipo de envío se copia aunque el stock esté en pausa: de él depende el precio de envío.
    const shippingTypes = await syncShippingTypesIfDue(db, connection, { now, force: forceReconcile });
    if (connection.settings.stockSync !== 'on' || !connection.settings.stockLocationId) return { skipped: 'stock en pausa' };
    const state = (await db.query('select last_reconcile_at from medusa_sync_state where channel_account_id=$1', [accountId])).rows[0];
    const due = forceReconcile || !state?.last_reconcile_at
      || now.getTime() - new Date(state.last_reconcile_at).getTime() >= RECONCILE_EVERY_MS;
    try {
      if (due) {
        await db.query('delete from medusa_stock_changes where channel_account_id=$1', [accountId]);
        const result = await reconcileMedusaStock(db, connection, { maxRows: 0 });
        await saveStockState(db, accountId, { last_reconcile_at: now, last_stock_push_at: now, stock_error: null });
        return { reconciled: true, pushed: result.pushed, scanned: result.scanned };
      }
      const result = await pushChangedStock(db, connection);
      if (result.products) await saveStockState(db, accountId, { last_stock_push_at: now, stock_error: null });
      return result;
    } catch (error) {
      if (error instanceof MedusaApiError && (error.status === 401 || error.status === 403)) {
        await disableMedusaEndpoint(db, connection.endpoint.id, error.message);
      }
      await saveStockState(db, accountId, { stock_error: String(error?.message || error).slice(0, 500) });
      return { error: String(error?.message || error) };
    }
  });
  return outcome.skipped ? { skipped: 'en curso' } : outcome.result;
}

export async function processMedusaStock({ db, env, fetchImpl, now } = {}) {
  const pool = db || (await loadCore()).pool;
  const results = {};
  for (const accountId of await listActiveMedusaAccountIds(pool)) {
    try {
      results[accountId] = await syncMedusaStockAccount(pool, accountId, { env, fetchImpl, now });
    } catch (error) {
      console.error('[medusa:stock]', accountId, error?.message || error);
      results[accountId] = { error: String(error?.message || error) };
    }
  }
  return results;
}

/** «Comparar stock» desde la UI: diferencias sin escribir, con o sin stock activo. */
export async function previewMedusaStock(pool, companyIdValue, accountId, deps = {}) {
  const companyId = Number(companyIdValue);
  const account = await loadMedusaAccount(pool, companyId, accountId);
  const connection = await loadMedusaConnection(pool, account.id, { ...deps, requireActive: false });
  if (!connection) throw new MedusaStoreError('La tienda no tiene credenciales guardadas.');
  if (!connection.endpoint.active) throw new MedusaStoreError('La tienda rechazó la clave. Usa «Cambiar clave».');
  try {
    const result = await reconcileMedusaStock(pool, connection, { compareOnly: true });
    return {
      locationId: connection.settings.stockLocationId,
      locationName: connection.settings.stockLocationName,
      scanned: result.scanned,
      matched: result.matched,
      differences: result.differences,
      rows: result.rows.map((row) => ({
        sku: row.sku,
        zentofact: row.zfAvailable,
        foreignReserved: row.foreignReserved,
        medusaReserved: row.medusaReserved,
        currentStocked: row.currentStocked,
        targetStocked: row.targetStocked,
      })),
    };
  } catch (error) {
    if (error instanceof MedusaApiError) throw new MedusaStoreError(error.message);
    throw error;
  }
}
