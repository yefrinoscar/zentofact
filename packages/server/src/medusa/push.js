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
import { loadMedusaConnection } from './accounts.js';
import { MedusaApiError } from './client.js';
import { ZENTOFACT_FULFILLMENT_RANK } from './payload.js';

export const CONVERGE_ORDER_FIELDS = [
  'id',
  'status',
  'items.id',
  'items.quantity',
  'fulfillments.id',
  'fulfillments.shipped_at',
  'fulfillments.delivered_at',
  'fulfillments.canceled_at',
  'fulfillments.items.line_item_id',
  'fulfillments.items.quantity',
].join(',');

const FULFILLMENT_EVENTS = new Set(['order.ready', 'order.shipped', 'order.delivered']);
const DOCUMENT_EVENTS = new Set(['document.accepted', 'document.voided']);
const MAX_PASSES = 4;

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
 * Siguiente paso para que el pedido de Medusa alcance el avance de Zentofact.
 * `target`: rango de Zentofact (2 listo, 3 enviado, 4 entregado).
 * Devuelve [] cuando ya convergió. Pura: se prueba sin red.
 */
export function planConvergence(order, { target, pickup = false, labels } = {}) {
  if (!order || order.status === 'canceled' || !(target >= 2)) return [];
  const active = (order.fulfillments || []).filter((fulfillment) => fulfillment && !fulfillment.canceled_at);
  const fulfilled = new Map();
  for (const fulfillment of active) {
    for (const item of fulfillment.items || []) {
      if (!item?.line_item_id) continue;
      fulfilled.set(item.line_item_id, (fulfilled.get(item.line_item_id) || 0) + Number(item.quantity || 0));
    }
  }
  const pending = (order.items || [])
    .filter((item) => item?.id)
    .map((item) => ({ id: item.id, quantity: Number(item.quantity || 0) - (fulfilled.get(item.id) || 0) }))
    .filter((item) => item.quantity > 0);
  if (pending.length) return [{ type: 'fulfill', items: pending }];

  if (target >= 3 && !pickup) {
    const ships = active
      .filter((fulfillment) => !fulfillment.shipped_at && !fulfillment.delivered_at)
      .map((fulfillment) => ({
        type: 'ship',
        fulfillmentId: fulfillment.id,
        items: (fulfillment.items || [])
          .filter((item) => item?.line_item_id)
          .map((item) => ({ id: item.line_item_id, quantity: Number(item.quantity || 0) })),
        ...(labels ? { labels } : {}),
      }));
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
    await client.createFulfillment(orderId, { items: action.items });
  } else if (action.type === 'ship') {
    await client.createShipment(orderId, action.fulfillmentId, {
      items: action.items,
      ...(action.labels ? { labels: action.labels } : {}),
    });
  } else if (action.type === 'deliver') {
    await client.markDelivered(orderId, action.fulfillmentId);
  }
}

/** Converge el despacho del pedido. Devuelve las acciones ejecutadas. */
export async function convergeFulfillment(client, row) {
  const target = ZENTOFACT_FULFILLMENT_RANK[row.fulfillment_status];
  if (row.order_status === 'cancelled' || !(target >= 2)) return { done: [], note: 'sin despacho que enviar' };
  const pickup = isPickupOrder(row);
  const labels = shipmentLabels(row.metadata?.storeFulfillment || {});
  const done = [];
  for (let pass = 0; pass < MAX_PASSES; pass += 1) {
    const order = await client.getOrder(row.external_order_id, CONVERGE_ORDER_FIELDS);
    if (order?.status === 'canceled') return { done, note: 'pedido cancelado en la tienda' };
    const actions = planConvergence(order, { target, pickup, labels });
    if (!actions.length) return { done };
    // Un fulfillment nuevo cambia los ids: se vuelve a leer antes de seguir.
    const batch = actions[0].type === 'fulfill' ? [actions[0]] : actions;
    for (const action of batch) {
      await executeAction(client, row.external_order_id, action);
      done.push(action.type);
    }
  }
  return { done, note: 'convergencia incompleta; se reintentará' };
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
 */
export async function runMedusaDelivery(pool, event, endpoint, deps = {}) {
  const type = event.type;
  if (!FULFILLMENT_EVENTS.has(type) && !DOCUMENT_EVENTS.has(type) && type !== 'order.confirmed') {
    return { note: 'sin acción en la tienda' };
  }
  const connection = deps.connection
    || await loadMedusaConnection(pool, endpoint.channel_account_id, { env: deps.env, fetchImpl: deps.fetchImpl });
  if (!connection) throw new MedusaApiError({ message: 'La tienda no está conectada.', retryable: true });
  const row = event.order_id
    ? (await pool.query('select * from orders where id=$1', [event.order_id])).rows[0]
    : null;
  if (!row) return { note: 'pedido no encontrado' };
  const { client, settings } = connection;

  if (type === 'order.confirmed') {
    if (!settings.capabilities.orderConfirm) return { note: 'la tienda no anuncia orderConfirm' };
    if (row.order_status === 'cancelled' || row.fulfillment_status === 'cancelled') return { note: 'pedido cancelado' };
    await client.confirmOrder(row.external_order_id);
    return { done: ['confirm'] };
  }
  if (FULFILLMENT_EVENTS.has(type)) return convergeFulfillment(client, row);

  if (!settings.capabilities.orderDocuments) return { note: 'la tienda no anuncia orderDocuments' };
  const core = deps.core || await loadCore();
  const key = event.payload?.documentId;
  if (!key) return { note: 'evento sin comprobante' };
  return pushDocument(client, pool, row, key, core);
}
