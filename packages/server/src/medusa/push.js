// Transporte `medusa` del outbox (integration_deliveries). Cada entrega lee el
// estado ACTUAL del pedido en Zentofact y en Medusa y ejecuta solo lo que
// falta (convergencia): repetir una entrega es seguro y el orden entre
// entregas del mismo pedido no importa. Medusa no tiene Idempotency-Key.
//
//   order.ready/shipped/delivered → fulfillment, shipment, mark-as-delivered
//   order.confirmed               → POST /admin/orders/:id/confirm (capacidad orderConfirm)
//   document.accepted/voided      → PUT documents (capacidad orderDocuments)
//   order.received/cancelled, inventory.updated, integration.ping → nada

import { storeOrderDocuments } from '../integration/store-orders.js';
import { loadMedusaConnection, NOTE_NO_CONFIRM, NOTE_NO_DOCUMENTS } from './accounts.js';
import { MedusaApiError } from './client.js';
import { withAdvisoryLock } from './lock.js';
import { ZENTOFACT_FULFILLMENT_RANK } from './payload.js';

/**
 * Campos de GET /admin/orders/:id para converger. El remote query solo
 * devuelve lo pedido: la cantidad y lo ya despachado viven en el detalle del
 * ítem (`items.detail.*`); `items.quantity` sola vuelve vacía.
 * `fulfilled_quantity` es por línea, así un kit (varios ítems de inventario
 * por línea) no se cuenta de más.
 */
export const CONVERGE_ORDER_FIELDS = [
  'id',
  'status',
  'items.id',
  'items.requires_shipping',
  'items.detail.quantity',
  'items.detail.fulfilled_quantity',
  'items.variant.product.shipping_profile.id',
  'shipping_methods.shipping_option_id',
  'fulfillments.id',
  'fulfillments.shipped_at',
  'fulfillments.delivered_at',
  'fulfillments.canceled_at',
  'fulfillments.items.line_item_id',
  'fulfillments.items.quantity',
  'metadata',
].join(',');

// order.sync: convergencia pedida al reconectar la tienda (no la emite el trigger).
const FULFILLMENT_EVENTS = new Set(['order.ready', 'order.shipped', 'order.delivered', 'order.sync']);
const DOCUMENT_EVENTS = new Set(['document.accepted', 'document.voided']);
const MAX_PASSES = 4;
export const BUSY_RETRY_SECONDS = 20;

let corePromise;
function loadCore() {
  corePromise ||= import('@zentofact/core');
  return corePromise;
}

export function isPickupOrder(row) {
  return String(row?.shipping?.type || row?.metadata?.delivery || '').trim().toLowerCase() === 'recojo';
}

/** Etiqueta de envío solo si hay guía: tracking_url '#' cuando falta (Medusa acepta '#'). */
export function shipmentLabels(progress = {}) {
  const trackingNumber = String(progress.trackingNumber || '').trim();
  if (!trackingNumber) return undefined;
  const trackingUrl = String(progress.trackingUrl || '').trim();
  return [{ tracking_number: trackingNumber, tracking_url: trackingUrl || '#', label_url: '#' }];
}

/**
 * Guía del courier que el cliente puede seguir antes de que el paquete salga:
 * el envío Dinsides vigente del pedido. Medusa solo acepta guías al marcar
 * enviado, así que va en `metadata.zentofact_tracking` del pedido y la página
 * de seguimiento de la tienda la muestra hasta que exista el envío.
 */
export function courierTracking(row) {
  const dinsides = row?.metadata?.dinsides;
  const number = String(dinsides?.codigo || '').trim();
  if (!number || dinsides?.estado === 'anulado') return null;
  const url = String(dinsides.trackingUrl || '').trim();
  return { carrier: 'dinsides', number, url: /^https:\/\//.test(url) ? url : null };
}

/** Cambio de `metadata.zentofact_tracking` para Medusa, o null si ya está al día. '' borra la clave. */
export function trackingMetadataPatch(row, orderMetadata = {}) {
  const wanted = courierTracking(row);
  const current = orderMetadata?.zentofact_tracking || null;
  if (!wanted) return current ? { zentofact_tracking: '' } : null;
  if (current?.number === wanted.number && (current?.url || null) === wanted.url) return null;
  return { zentofact_tracking: wanted };
}

function finite(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * Ítems con cantidad por despachar. Lanza si la tienda no devolvió cantidades:
 * planear "nada" con datos incompletos daría la entrega por hecha.
 */
export function pendingItems(order) {
  const items = (order?.items || []).filter((item) => item?.id);
  if (!items.length) throw new Error('La tienda devolvió el pedido sin ítems; no se puede despachar.');
  const pending = [];
  for (const item of items) {
    const quantity = finite(item.detail?.quantity ?? item.quantity);
    const fulfilled = finite(item.detail?.fulfilled_quantity);
    if (quantity == null || fulfilled == null) {
      throw new Error(`La tienda no devolvió la cantidad del ítem ${item.id}; no se puede despachar.`);
    }
    const left = quantity - fulfilled;
    if (left > 0) pending.push({ item, quantity: left });
  }
  return pending;
}

/**
 * Agrupa lo pendiente en fulfillments que Medusa acepta: no mezcla ítems con
 * y sin envío, y separa por perfil de envío. Con varios métodos de envío elige
 * la opción cuyo perfil coincide (`profileByOption`).
 */
export function fulfillmentGroups(order, pending, profileByOption = null) {
  const optionIds = [...new Set((order.shipping_methods || []).map((m) => m?.shipping_option_id).filter(Boolean))];
  const groups = new Map();
  for (const { item, quantity } of pending) {
    const ships = item.requires_shipping !== false;
    const profile = ships ? item.variant?.product?.shipping_profile?.id || null : null;
    const key = ships ? `ship:${profile || ''}` : 'noship';
    if (!groups.has(key)) groups.set(key, { ships, profile, items: [] });
    groups.get(key).items.push({ id: item.id, quantity });
  }
  return [...groups.values()].map((group) => {
    let shippingOptionId;
    if (group.ships && optionIds.length > 1 && profileByOption) {
      shippingOptionId = optionIds.find((id) => profileByOption.get(id) === group.profile)
        || (group.profile ? undefined : optionIds[0]);
    }
    return { type: 'fulfill', items: group.items, ...(shippingOptionId ? { shippingOptionId } : {}) };
  });
}

/**
 * Siguiente paso para que el pedido de Medusa alcance el avance de Zentofact.
 * `target`: rango de Zentofact (2 listo, 3 enviado, 4 entregado).
 * Devuelve [] cuando ya convergió. Pura: se prueba sin red.
 */
export function planConvergence(order, { target, pickup = false, labels, profileByOption = null } = {}) {
  if (!order || order.status === 'canceled' || !(target >= 2)) return [];
  const active = (order.fulfillments || []).filter((fulfillment) => fulfillment && !fulfillment.canceled_at);
  const pending = pendingItems(order);
  if (pending.length) return fulfillmentGroups(order, pending, profileByOption);

  if (target >= 3 && !pickup) {
    const ships = active
      .filter((fulfillment) => !fulfillment.shipped_at && !fulfillment.delivered_at)
      .map((fulfillment) => {
        // Una fila por línea (un kit trae una por ítem de inventario); Medusa
        // calcula las cantidades del shipment desde el fulfillment.
        const byLine = new Map();
        for (const item of fulfillment.items || []) {
          if (item?.line_item_id && !byLine.has(item.line_item_id)) byLine.set(item.line_item_id, Number(item.quantity || 0));
        }
        return {
          type: 'ship',
          fulfillmentId: fulfillment.id,
          items: [...byLine].map(([id, quantity]) => ({ id, quantity })),
          ...(labels ? { labels } : {}),
        };
      });
    if (ships.length) return ships;
  }
  if (target >= 4) {
    return active
      .filter((fulfillment) => !fulfillment.delivered_at)
      .map((fulfillment) => ({ type: 'deliver', fulfillmentId: fulfillment.id }));
  }
  return [];
}

async function executeAction(client, orderId, action) {
  if (action.type === 'fulfill') {
    await client.createFulfillment(orderId, {
      items: action.items,
      ...(action.shippingOptionId ? { shipping_option_id: action.shippingOptionId } : {}),
    });
  } else if (action.type === 'ship') {
    await client.createShipment(orderId, action.fulfillmentId, {
      items: action.items,
      ...(action.labels ? { labels: action.labels } : {}),
    });
  } else if (action.type === 'deliver') {
    await client.markDelivered(orderId, action.fulfillmentId);
  }
}

/** Perfil de envío de cada opción, solo si el pedido tiene varios métodos de envío. */
async function shippingProfiles(client, order, cache) {
  const optionIds = [...new Set((order?.shipping_methods || []).map((m) => m?.shipping_option_id).filter(Boolean))];
  if (optionIds.length < 2) return null;
  for (const id of optionIds) {
    if (cache.has(id)) continue;
    const option = await client.getShippingOption(id).catch((error) => {
      if (error instanceof MedusaApiError && error.status === 404) return null;
      throw error;
    });
    cache.set(id, option?.shipping_profile_id || null);
  }
  return cache;
}

/** Converge el despacho del pedido. Devuelve las acciones ejecutadas. */
export async function convergeFulfillment(client, row, { confirm = false } = {}) {
  const target = ZENTOFACT_FULFILLMENT_RANK[row.fulfillment_status];
  if (row.order_status === 'cancelled' || !(target >= 2)) return { done: [], note: 'sin despacho que enviar' };
  const pickup = isPickupOrder(row);
  const labels = shipmentLabels(row.metadata?.storeFulfillment || {});
  const profiles = new Map();
  const done = [];
  for (let pass = 0; pass < MAX_PASSES; pass += 1) {
    const order = await client.getOrder(row.external_order_id, CONVERGE_ORDER_FIELDS);
    if (order?.status === 'canceled') return { done, note: 'pedido cancelado en la tienda' };
    // order.confirmed y order.ready pueden entregarse en cualquier orden (réplicas,
    // reintentos): se confirma antes de despachar para que el correo de
    // confirmación salga primero.
    if (confirm && pass === 0 && !order?.metadata?.confirmed_at) {
      await client.confirmOrder(row.external_order_id);
      done.push('confirm');
    }
    const trackingPatch = pass === 0 ? trackingMetadataPatch(row, order?.metadata || {}) : null;
    if (trackingPatch) {
      await client.updateOrder(row.external_order_id, { metadata: trackingPatch });
      done.push('tracking');
    }
    const profileByOption = await shippingProfiles(client, order, profiles);
    const actions = planConvergence(order, { target, pickup, labels, profileByOption });
    if (!actions.length) return { done };
    // Los fulfillments nuevos cambian los ids: se vuelve a leer antes de seguir.
    for (const action of actions) {
      await executeAction(client, row.external_order_id, action);
      done.push(action.type);
    }
  }
  return { done, note: 'convergencia incompleta; se reintentará' };
}

/**
 * Tras crear un fulfillment, Medusa descuenta su stock: se vuelve a anotar el
 * SKU para que el espejo de stock lo recalcule en la próxima vuelta (30 s).
 */
async function requeueOrderStock(pool, row) {
  await pool.query(
    `insert into medusa_stock_changes (channel_account_id, product_id)
     select o.channel_account_id, oi.product_id from orders o
     join order_items oi on oi.order_id=o.id
     join order_channel_accounts a on a.id=o.channel_account_id
     where o.id=$1 and oi.product_id is not null and a.settings->>'stockSync'='on'
     on conflict (channel_account_id, product_id) do update set changed_at=now()`,
    [row.id],
  );
}

export function documentExternalId(documentKey) {
  return `zentofact:${documentKey}`;
}

function issuedAtIso(value) {
  if (!value) return null;
  const text = String(value);
  const date = /^\d{4}-\d{2}-\d{2}$/.test(text) ? new Date(`${text}T12:00:00-05:00`) : new Date(text);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

async function pdfBase64(core, doc) {
  const id = Number(String(doc.id).split(':')[1]);
  if (doc.kind === 'boleta') return core.generateAcceptedBoletaPdfBase64(id);
  if (doc.kind === 'factura') return core.generateAcceptedFacturaPdfBase64(id);
  return core.generateAcceptedCreditNotePdfBase64(id);
}

/** Cuerpo de PUT /admin/orders/:id/documents/:externalId (docs/order-documents-api-v1.md). */
export function documentBody(doc, { file = null } = {}) {
  const status = doc.status === 'voided' ? 'voided' : doc.status === 'rejected' ? 'rejected' : 'accepted';
  return {
    kind: ['boleta', 'factura', 'credit_note'].includes(doc.kind) ? doc.kind : 'other',
    number: doc.number,
    status,
    issuedAt: issuedAtIso(doc.issuedAt),
    total: doc.total,
    currency: 'PEN',
    affects: doc.affects ? documentExternalId(doc.affects) : null,
    notify: status === 'accepted',
    file,
  };
}

/**
 * Sube el comprobante con su estado actual (aceptado o anulado) y su PDF.
 * Siempre manda el archivo: así el orden entre accepted y voided no importa.
 */
export async function pushDocument(client, db, row, documentKey, core) {
  const docs = await storeOrderDocuments(db, row);
  const doc = docs.find((entry) => entry.id === documentKey);
  if (!doc) return { note: 'comprobante no encontrado' };
  if (!['accepted', 'voided'].includes(doc.status)) return { note: `comprobante ${doc.status}` };
  const contentBase64 = await pdfBase64(core, doc);
  const body = documentBody(doc, {
    file: { filename: `${doc.number}.pdf`, contentType: 'application/pdf', contentBase64 },
  });
  await client.putOrderDocument(row.external_order_id, documentExternalId(doc.id), body);
  return { done: [`document:${doc.status}`] };
}

/**
 * Ejecuta una entrega del outbox para una tienda Medusa. Lanza MedusaApiError
 * (u otro error) cuando falla; deliveries.js decide reintento o desactivación.
 * El despacho de un pedido se serializa con un lock por pedido (réplicas o
 * lease vencido): si otra entrega lo tiene, se devuelve `reschedule`.
 */
export async function runMedusaDelivery(pool, event, endpoint, deps = {}) {
  const type = event.type;
  if (!FULFILLMENT_EVENTS.has(type) && !DOCUMENT_EVENTS.has(type) && type !== 'order.confirmed') {
    return { note: 'sin acción en la tienda' };
  }
  if (!event.order_id) return { note: 'pedido no encontrado' };
  const connection = deps.connection
    || await loadMedusaConnection(pool, endpoint.channel_account_id, { env: deps.env, fetchImpl: deps.fetchImpl });
  if (!connection) throw new MedusaApiError({ message: 'La tienda no está conectada.', retryable: true });
  const { client, settings } = connection;
  const loadRow = async () => (await pool.query('select * from orders where id=$1', [event.order_id])).rows[0] || null;

  if (type === 'order.confirmed' || FULFILLMENT_EVENTS.has(type)) {
    const locked = await withAdvisoryLock(pool, `medusa-order:${event.order_id}`, async () => {
      const row = await loadRow();
      if (!row) return { note: 'pedido no encontrado' };
      if (type === 'order.confirmed') {
        if (!settings.capabilities.orderConfirm) return { note: NOTE_NO_CONFIRM };
        if (row.order_status === 'cancelled' || row.fulfillment_status === 'cancelled') return { note: 'pedido cancelado' };
        const current = await client.getOrder(row.external_order_id, 'id,metadata');
        if (current?.metadata?.confirmed_at) return { done: [], note: 'ya confirmado en la tienda' };
        await client.confirmOrder(row.external_order_id);
        return { done: ['confirm'] };
      }
      const result = await convergeFulfillment(client, row, { confirm: settings.capabilities.orderConfirm });
      if (result.done.includes('fulfill')) await requeueOrderStock(pool, row);
      return result;
    });
    if (locked.skipped) return { reschedule: BUSY_RETRY_SECONDS, note: 'otra entrega del pedido está en curso' };
    return locked.result;
  }

  if (!settings.capabilities.orderDocuments) return { note: NOTE_NO_DOCUMENTS };
  const row = await loadRow();
  if (!row) return { note: 'pedido no encontrado' };
  const core = deps.core || await loadCore();
  const key = event.payload?.documentId;
  if (!key) return { note: 'evento sin comprobante' };
  return pushDocument(client, pool, row, key, core);
}
