import test from 'node:test';
import assert from 'node:assert/strict';
import { validateStoreOrderPayload } from '../integration/store-order-payload.js';
import { createMedusaClient, encodeQuery, MedusaApiError } from './client.js';
import {
  balanceLines,
  buildStoreOrderPayload,
  isIngestable,
  isPickupShippingOption,
  medusaOrderNumber,
  zoneForProvince,
} from './payload.js';
import { nextCursor, pollWindows, resolvePickup } from './poller.js';
import { convergeFulfillment, documentBody, planConvergence, shipmentLabels } from './push.js';
import { batchBody, buildStockRows, targetStocked } from './stock.js';
import { desiredShippingType, shippingTypeMetadata } from './shipping-type.js';

function medusaOrder(overrides = {}) {
  return {
    id: 'order_01',
    display_id: 42,
    custom_display_id: null,
    email: 'ana@example.com',
    status: 'pending',
    is_draft_order: false,
    currency_code: 'pen',
    payment_status: 'captured',
    fulfillment_status: 'not_fulfilled',
    created_at: '2026-11-28T15:00:00.000Z',
    updated_at: '2026-11-28T15:00:05.000Z',
    total: 144.8,
    discount_total: 10,
    items: [
      { id: 'ordli_1', product_title: 'Polo', variant_title: 'Rojo', variant_sku: 'ABC-1', quantity: 2, unit_price: 59.9, total: 109.801 },
      { id: 'ordli_2', title: 'Taza', variant_title: 'Default', variant_sku: null, quantity: 1, unit_price: 20, total: 19.996 },
    ],
    shipping_address: { first_name: 'Ana', last_name: 'Pérez', address_1: 'Av. Sol 123', address_2: '', city: 'Wanchaq', province: 'cusco', phone: '988888888' },
    shipping_methods: [{ name: 'Envío Provincia', total: 15, shipping_option_id: 'so_1' }],
    payment_collections: [{ status: 'completed', payments: [{ provider_id: 'pp_mercadopago', captured_at: '2026-11-28T15:00:01.000Z', data: { id: 123 } }] }],
    ...overrides,
  };
}

test('número de pedido: custom_display_id o #display_id', () => {
  assert.equal(medusaOrderNumber({ display_id: 42, custom_display_id: 'L-K7Q2XM' }), 'L-K7Q2XM');
  assert.equal(medusaOrderNumber({ display_id: 42, custom_display_id: '  ' }), '#42');
  assert.equal(medusaOrderNumber({ display_id: 7 }), '#7');
});

test('solo se ingieren pedidos pagados y que no son borrador', () => {
  assert.equal(isIngestable(medusaOrder()), true);
  assert.equal(isIngestable(medusaOrder({ payment_status: 'partially_refunded' })), true);
  for (const payment_status of ['authorized', 'awaiting', 'not_paid', 'refunded', 'canceled', 'requires_action']) {
    assert.equal(isIngestable(medusaOrder({ payment_status })), false, payment_status);
  }
  assert.equal(isIngestable(medusaOrder({ is_draft_order: true })), false);
  assert.equal(isIngestable(medusaOrder({ status: 'canceled' })), false);
});

test('redondeo: Σ líneas + envío = total; la diferencia va a la línea positiva más grande', () => {
  assert.deepEqual(balanceLines([109.801, 19.996], 15, 144.8), { lines: [109.8, 20], shipping: 15, total: 144.8 });
  assert.deepEqual(balanceLines([33.333, 33.333, 33.333], 0, 100), { lines: [33.34, 33.33, 33.33], shipping: 0, total: 100 });
  assert.deepEqual(balanceLines([5, 40.004, 0], 0, 45.01), { lines: [5, 40.01, 0], shipping: 0, total: 45.01 });
  // Regalo al final: la diferencia no cae en la línea en 0.
  const balanced = balanceLines([10.005, 10.005, 0], 0, 20.01);
  assert.equal(balanced.lines[2], 0);
  assert.equal(Math.round(balanced.lines.reduce((sum, value) => sum + value, 0) * 100) / 100, 20.01);
  const order = medusaOrder({
    total: 20.01,
    items: [
      { id: 'li_a', product_title: 'A', variant_sku: 'A', detail: { quantity: 1 }, unit_price: 10.005, total: 10.005 },
      { id: 'li_b', product_title: 'B', variant_sku: 'B', detail: { quantity: 1 }, unit_price: 10.005, total: 10.005 },
      { id: 'li_gift', product_title: 'Regalo', variant_sku: 'G', detail: { quantity: 1 }, unit_price: 0, total: 0 },
    ],
    shipping_methods: [],
  });
  const payload = buildStoreOrderPayload(order);
  assert.deepEqual(payload.items.map((item) => item.quantity), [1, 1, 1]);
  assert.deepEqual(validateStoreOrderPayload(payload, order.id, { allowZeroLines: true }).errors, []);
});

test('payload de envío: zona, dirección, descuento por línea y validación del contrato', () => {
  const payload = buildStoreOrderPayload(medusaOrder(), { pickup: false });
  assert.equal(payload.orderNumber, '#42');
  assert.equal(payload.currency, 'PEN');
  assert.deepEqual(payload.payment, { status: 'paid', paidAt: '2026-11-28T15:00:01.000Z', method: null, provider: 'pp_mercadopago', reference: '123' });
  assert.equal(payload.fulfillment.type, 'delivery');
  assert.equal(payload.fulfillment.zone, 'provincia');
  assert.equal(payload.fulfillment.address.recipient, 'Ana Pérez');
  assert.equal(payload.fulfillment.address.line2, null);
  assert.deepEqual(payload.items.map((item) => [item.id, item.sku, item.description, item.total, item.discount]), [
    ['ordli_1', 'ABC-1', 'Polo - Rojo', 109.8, 10],
    ['ordli_2', null, 'Taza', 20, 0],
  ]);
  assert.equal(payload.shipping.total, 15);
  assert.equal(payload.total, 144.8);
  const { errors } = validateStoreOrderPayload(payload, 'order_01');
  assert.deepEqual(errors, []);
  assert.equal(zoneForProvince('lima-metropolitana'), 'lima');
  assert.equal(zoneForProvince('Lima Metropolitana'), 'lima');
  assert.equal(zoneForProvince('Callao'), 'lima');
  assert.equal(zoneForProvince('Lima'), 'lima');
  assert.equal(zoneForProvince('Lima Provincias'), 'provincia');
  assert.equal(zoneForProvince(''), null);
});

test('payload de recojo: sin dirección; líneas con total 0 entran (solo Tiendas Medusa)', () => {
  const order = medusaOrder({
    custom_display_id: 'L-ABC123',
    total: 100,
    items: [
      { id: 'ordli_1', product_title: 'Polo', variant_sku: 'ABC-1', quantity: 1, unit_price: 100, total: 100 },
      { id: 'ordli_gift', product_title: 'Regalo', variant_sku: 'GIFT', quantity: 1, unit_price: 0, total: 0 },
    ],
    shipping_methods: [{ name: 'Recojo en almacén', total: 0, shipping_option_id: 'so_pickup' }],
  });
  const payload = buildStoreOrderPayload(order, { pickup: true });
  assert.equal(payload.orderNumber, 'L-ABC123');
  assert.deepEqual(payload.fulfillment, { type: 'pickup', zone: null, address: null });
  assert.deepEqual(payload.items.map((item) => [item.id, item.total, item.discount]), [['ordli_1', 100, 0], ['ordli_gift', 0, 0]]);
  assert.equal(payload.shipping.description, 'Recojo en almacén');
  assert.deepEqual(validateStoreOrderPayload(payload, order.id, { allowZeroLines: true }).errors, []);
  // La API propia sigue exigiendo total > 0 por línea.
  assert.deepEqual(validateStoreOrderPayload(payload, order.id).errors.map((error) => error.path), ['items[1].total']);
  assert.equal(isPickupShippingOption({ service_zone: { fulfillment_set: { type: 'pickup' } } }), true);
  assert.equal(isPickupShippingOption({ service_zone: { fulfillment_set: { type: 'shipping' } } }), false);
});

test('recojo: se detecta por la opción de envío y se cachea por cuenta', async () => {
  let calls = 0;
  const connection = {
    account: { id: 9 },
    client: {
      async getShippingOption(id) {
        calls += 1;
        return { id, service_zone: { fulfillment_set: { type: id === 'so_pickup' ? 'pickup' : 'shipping' } } };
      },
    },
  };
  const cache = new Map();
  assert.equal(await resolvePickup(connection, { shipping_methods: [{ shipping_option_id: 'so_pickup' }] }, { cache }), true);
  assert.equal(await resolvePickup(connection, { shipping_methods: [{ shipping_option_id: 'so_pickup' }] }, { cache }), true);
  assert.equal(await resolvePickup(connection, { shipping_methods: [{ shipping_option_id: 'so_ship' }] }, { cache }), false);
  assert.equal(await resolvePickup(connection, { shipping_methods: [] }, { cache }), false);
  assert.equal(calls, 2);
});

test('ventanas del poller: incremental con solape de 10 min y barrido por created_at cada 15 min', () => {
  const now = new Date('2026-11-30T12:00:00.000Z');
  const first = pollWindows(null, now);
  assert.deepEqual(first.map((window) => window.field), ['updated_at', 'created_at']);
  assert.equal(first[0].since, '2026-11-27T12:00:00.000Z');
  const recent = pollWindows({ updated_cursor: '2026-11-30T11:59:00.000Z', last_sweep_at: '2026-11-30T11:50:00.000Z' }, now);
  assert.deepEqual(recent, [{ field: 'updated_at', since: '2026-11-30T11:49:00.000Z' }]);
  const sweep = pollWindows({ updated_cursor: '2026-11-30T11:59:00.000Z', last_sweep_at: '2026-11-30T11:44:00.000Z' }, now);
  assert.deepEqual(sweep.map((window) => window.field), ['updated_at', 'created_at']);
});

test('cursor: avanza al mayor leído pero no pasa del primer pedido fallido', () => {
  const t = (iso) => new Date(iso).getTime();
  assert.equal(nextCursor(null, null, null), null);
  assert.equal(nextCursor('2026-11-30T10:00:00Z', null, null).toISOString(), '2026-11-30T10:00:00.000Z');
  assert.equal(nextCursor('2026-11-30T10:00:00Z', t('2026-11-30T11:00:00Z'), null).toISOString(), '2026-11-30T11:00:00.000Z');
  assert.equal(nextCursor('2026-11-30T10:00:00Z', t('2026-11-30T11:00:00Z'), t('2026-11-30T10:30:00Z')).toISOString(), '2026-11-30T10:30:00.000Z');
  // Nunca retrocede.
  assert.equal(nextCursor('2026-11-30T10:00:00Z', t('2026-11-30T11:00:00Z'), t('2026-11-30T09:55:00Z')).toISOString(), '2026-11-30T10:00:00.000Z');
});

test('cliente: Basic con la clave, sin redirecciones y errores tipados', async () => {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url, init });
    if (url.includes('/admin/integrations/capabilities')) return new Response(JSON.stringify({ message: 'nope' }), { status: 404 });
    if (url.includes('/admin/orders/bad')) return new Response(JSON.stringify({ type: 'invalid_data', message: 'No stock reservation found' }), { status: 400 });
    if (url.includes('/admin/orders/down')) return new Response('', { status: 503 });
    if (url.includes('/admin/orders/moved')) return new Response('', { status: 302, headers: { location: 'https://evil.example' } });
    return new Response(JSON.stringify({ stores: [{ id: 'store_1', name: 'Limbo' }] }), { status: 200 });
  };
  const client = createMedusaClient({ baseUrl: 'https://tienda.example.com/', apiKey: 'sk_abcdef123456', fetchImpl, env: { NODE_ENV: 'test' } });
  assert.deepEqual(await client.getStore(), { id: 'store_1', name: 'Limbo' });
  assert.equal(seen[0].init.headers.authorization, 'Basic sk_abcdef123456');
  assert.equal(seen[0].init.redirect, 'manual');
  assert.match(seen[0].url, /^https:\/\/tienda\.example\.com\/admin\/stores\?limit=1&fields=/);
  assert.equal(await client.getCapabilities(), null);
  await assert.rejects(client.getOrder('bad'), (error) => error instanceof MedusaApiError && error.status === 400 && !error.retryable && /reservation/.test(error.message));
  await assert.rejects(client.getOrder('down'), (error) => error.status === 503 && error.retryable);
  await assert.rejects(client.getOrder('moved'), (error) => error.status === 302 && /redirección/.test(error.message));
  const failing = createMedusaClient({ baseUrl: 'https://x.example', apiKey: 'sk_abcdef123456', env: { NODE_ENV: 'test' }, fetchImpl: async () => { throw new TypeError('fetch failed: sk_abcdef123456'); } });
  await assert.rejects(failing.getStore(), (error) => error.retryable && !error.message.includes('sk_abcdef123456'));
  assert.equal(
    decodeURIComponent(encodeQuery({ updated_at: { $gte: '2026-11-30T00:00:00Z' }, sku: ['A', 'B'], limit: 50 })),
    '?updated_at[$gte]=2026-11-30T00:00:00Z&sku[]=A&sku[]=B&limit=50',
  );
});

const items = [
  { id: 'li_1', requires_shipping: true, detail: { quantity: 2, fulfilled_quantity: 0 } },
  { id: 'li_2', requires_shipping: true, detail: { quantity: 1, fulfilled_quantity: 0 } },
];
const withFulfilled = (list, fulfilled) => list.map((item) => ({
  ...item, detail: { ...item.detail, fulfilled_quantity: fulfilled[item.id] ?? item.detail.fulfilled_quantity },
}));

test('convergencia: listo crea un fulfillment con lo pendiente, sin location_id', () => {
  assert.deepEqual(planConvergence({ status: 'pending', items, fulfillments: [] }, { target: 2 }), [
    { type: 'fulfill', items: [{ id: 'li_1', quantity: 2 }, { id: 'li_2', quantity: 1 }] },
  ]);
  const partial = { status: 'pending', items: withFulfilled(items, { li_1: 2 }), fulfillments: [
    { id: 'ful_1', items: [{ line_item_id: 'li_1', quantity: 2 }] },
    { id: 'ful_x', canceled_at: '2026-11-30', items: [{ line_item_id: 'li_2', quantity: 1 }] },
  ] };
  assert.deepEqual(planConvergence(partial, { target: 2 }), [{ type: 'fulfill', items: [{ id: 'li_2', quantity: 1 }] }]);
  assert.deepEqual(planConvergence({ status: 'pending', items, fulfillments: [] }, { target: 1 }), []);
  assert.deepEqual(planConvergence({ status: 'canceled', items, fulfillments: [] }, { target: 4 }), []);
});

test('convergencia: sin cantidades de la tienda falla en vez de dar el despacho por hecho', () => {
  // GET /admin/orders/:id?fields=items.quantity devuelve ítems sin cantidad.
  assert.throws(() => planConvergence({ status: 'pending', items: [{ id: 'li_1' }], fulfillments: [] }, { target: 2 }), /cantidad/);
  assert.throws(() => planConvergence({ status: 'pending', items: [], fulfillments: [] }, { target: 2 }), /sin ítems/);
});

test('convergencia: kit — lo despachado se lee por línea (fulfilled_quantity), no de los ítems del fulfillment', () => {
  // Línea de 2 kits con 3 ítems de inventario; un fulfillment parcial de 1 kit
  // trae 3 filas de cantidad 1 (sumarlas daría 3 ≥ 2 y parecería completo).
  const order = {
    status: 'pending',
    items: [{ id: 'li_kit', requires_shipping: true, detail: { quantity: 2, fulfilled_quantity: 1 } }],
    fulfillments: [{ id: 'ful_1', items: [
      { line_item_id: 'li_kit', inventory_item_id: 'i1', quantity: 1 },
      { line_item_id: 'li_kit', inventory_item_id: 'i2', quantity: 1 },
      { line_item_id: 'li_kit', inventory_item_id: 'i3', quantity: 1 },
    ] }],
  };
  assert.deepEqual(planConvergence(order, { target: 3 }), [{ type: 'fulfill', items: [{ id: 'li_kit', quantity: 1 }] }]);
  const done = { ...order, items: [{ ...order.items[0], detail: { quantity: 2, fulfilled_quantity: 2 } }] };
  assert.deepEqual(planConvergence(done, { target: 3 }), [{ type: 'ship', fulfillmentId: 'ful_1', items: [{ id: 'li_kit', quantity: 1 }] }]);
});

test('convergencia: separa ítems con y sin envío y por perfil de envío', () => {
  const order = {
    status: 'pending',
    shipping_methods: [{ shipping_option_id: 'so_std' }, { shipping_option_id: 'so_big' }],
    items: [
      { id: 'li_std', requires_shipping: true, variant: { product: { shipping_profile: { id: 'sp_std' } } }, detail: { quantity: 1, fulfilled_quantity: 0 } },
      { id: 'li_big', requires_shipping: true, variant: { product: { shipping_profile: { id: 'sp_big' } } }, detail: { quantity: 1, fulfilled_quantity: 0 } },
      { id: 'li_gift_card', requires_shipping: false, detail: { quantity: 1, fulfilled_quantity: 0 } },
    ],
    fulfillments: [],
  };
  const profileByOption = new Map([['so_std', 'sp_std'], ['so_big', 'sp_big']]);
  assert.deepEqual(planConvergence(order, { target: 2, profileByOption }), [
    { type: 'fulfill', items: [{ id: 'li_std', quantity: 1 }], shippingOptionId: 'so_std' },
    { type: 'fulfill', items: [{ id: 'li_big', quantity: 1 }], shippingOptionId: 'so_big' },
    { type: 'fulfill', items: [{ id: 'li_gift_card', quantity: 1 }] },
  ]);
  // Un solo método de envío: no se fuerza shipping_option_id.
  const single = { ...order, shipping_methods: [{ shipping_option_id: 'so_std' }], items: order.items.slice(0, 1).concat(order.items[2]) };
  assert.deepEqual(planConvergence(single, { target: 2 }), [
    { type: 'fulfill', items: [{ id: 'li_std', quantity: 1 }] },
    { type: 'fulfill', items: [{ id: 'li_gift_card', quantity: 1 }] },
  ]);
});

test('convergencia: enviado con etiqueta solo si hay guía; entregado; recojo sin shipment', () => {
  const fulfilled = { status: 'pending', items: withFulfilled(items, { li_1: 2, li_2: 1 }), fulfillments: [{ id: 'ful_1', items: [{ line_item_id: 'li_1', quantity: 2 }, { line_item_id: 'li_2', quantity: 1 }] }] };
  assert.deepEqual(planConvergence(fulfilled, { target: 3 }), [
    { type: 'ship', fulfillmentId: 'ful_1', items: [{ id: 'li_1', quantity: 2 }, { id: 'li_2', quantity: 1 }] },
  ]);
  const labels = shipmentLabels({ trackingNumber: 'OLV123', trackingUrl: null });
  assert.deepEqual(labels, [{ tracking_number: 'OLV123', tracking_url: '#', label_url: '#' }]);
  assert.deepEqual(shipmentLabels({ trackingNumber: 'X1', trackingUrl: 'https://olva.pe/X1' })[0].tracking_url, 'https://olva.pe/X1');
  assert.equal(shipmentLabels({ trackingNumber: '  ' }), undefined);
  assert.deepEqual(planConvergence(fulfilled, { target: 3, labels })[0].labels, labels);
  const shipped = { ...fulfilled, fulfillments: [{ ...fulfilled.fulfillments[0], shipped_at: '2026-11-30' }] };
  assert.deepEqual(planConvergence(shipped, { target: 3 }), []);
  assert.deepEqual(planConvergence(shipped, { target: 4 }), [{ type: 'deliver', fulfillmentId: 'ful_1' }]);
  assert.deepEqual(planConvergence(fulfilled, { target: 4, pickup: true }), [{ type: 'deliver', fulfillmentId: 'ful_1' }]);
  assert.deepEqual(planConvergence(fulfilled, { target: 3, pickup: true }), []);
  const delivered = { ...fulfilled, fulfillments: [{ ...fulfilled.fulfillments[0], shipped_at: 'x', delivered_at: 'y' }] };
  assert.deepEqual(planConvergence(delivered, { target: 4 }), []);
});

function fakeMedusa(order) {
  const calls = [];
  let seq = 0;
  const client = {
    async getOrder() { return structuredClone(order); },
    async createFulfillment(id, body) {
      calls.push(['fulfill', body]);
      seq += 1;
      order.fulfillments.push({ id: `ful_${seq}`, items: body.items.map((item) => ({ line_item_id: item.id, quantity: item.quantity })) });
      for (const entry of body.items) {
        const line = order.items.find((item) => item.id === entry.id);
        line.detail.fulfilled_quantity += entry.quantity;
      }
    },
    async createShipment(id, fid, body) {
      calls.push(['ship', fid, body]);
      order.fulfillments.find((f) => f.id === fid).shipped_at = '2026-11-30T00:00:00Z';
    },
    async markDelivered(id, fid) {
      calls.push(['deliver', fid]);
      order.fulfillments.find((f) => f.id === fid).delivered_at = '2026-11-30T00:00:00Z';
    },
  };
  return { client, calls };
}

test('convergencia con cliente falso: entregado de una vez y re-ejecución idempotente', async () => {
  const order = { id: 'order_01', status: 'pending', items: structuredClone(items), fulfillments: [] };
  const { client, calls } = fakeMedusa(order);
  const row = {
    external_order_id: 'order_01', order_status: 'completed', fulfillment_status: 'delivered',
    shipping: { type: 'envio' }, metadata: { storeFulfillment: { trackingNumber: 'OLV1', trackingUrl: 'https://olva.pe/1' } },
  };
  const first = await convergeFulfillment(client, row);
  assert.deepEqual(first.done, ['fulfill', 'ship', 'deliver']);
  assert.equal('location_id' in calls[0][1], false);
  assert.deepEqual(calls[1][2].labels, [{ tracking_number: 'OLV1', tracking_url: 'https://olva.pe/1', label_url: '#' }]);
  const again = await convergeFulfillment(client, row);
  assert.deepEqual(again.done, []);
  assert.equal(calls.length, 3);
});

test('convergencia con cliente falso: recojo listo → entregado sin shipment; cancelado no hace nada', async () => {
  const order = { id: 'order_02', status: 'pending', items: structuredClone(items), fulfillments: [] };
  const { client, calls } = fakeMedusa(order);
  const row = { external_order_id: 'order_02', order_status: 'confirmed', fulfillment_status: 'ready_to_ship', shipping: { type: 'recojo' }, metadata: {} };
  assert.deepEqual((await convergeFulfillment(client, row)).done, ['fulfill']);
  assert.deepEqual((await convergeFulfillment(client, { ...row, order_status: 'completed', fulfillment_status: 'delivered' })).done, ['deliver']);
  assert.deepEqual(calls.map((call) => call[0]), ['fulfill', 'deliver']);
  assert.deepEqual((await convergeFulfillment(client, { ...row, order_status: 'cancelled', fulfillment_status: 'cancelled' })).done, []);
});

test('cuerpo del documento: externalId de la nota, affects y estado', () => {
  assert.deepEqual(documentBody({ id: 'credit_note:5', kind: 'credit_note', number: 'BC01-5', status: 'accepted', issuedAt: '2026-11-30', total: 50, affects: 'boleta:3' }), {
    kind: 'credit_note', number: 'BC01-5', status: 'accepted', issuedAt: '2026-11-30T17:00:00.000Z', total: 50,
    currency: 'PEN', affects: 'zentofact:boleta:3', notify: true, file: null,
  });
  const voided = documentBody({ id: 'boleta:3', kind: 'boleta', number: 'B001-3', status: 'voided', issuedAt: null, total: 100, affects: null });
  assert.equal(voided.status, 'voided');
  assert.equal(voided.notify, false);
  assert.match('zentofact:credit_note:5', /^[a-z0-9_-]{1,20}:[A-Za-z0-9:_-]{1,79}$/);
});

test('stock: fórmula con reservas ajenas y de pedidos ya ingeridos', () => {
  assert.equal(targetStocked({ zfAvailable: 10, foreignReserved: 0, medusaReserved: 2 }), 12);
  assert.equal(targetStocked({ zfAvailable: 10, foreignReserved: 3, medusaReserved: 5 }), 12);
  assert.equal(targetStocked({ zfAvailable: 1, foreignReserved: 3, medusaReserved: 3 }), 3);
  assert.equal(targetStocked({ zfAvailable: -4, foreignReserved: 0, medusaReserved: 1 }), 1);
  const rows = buildStockRows({
    locationId: 'sloc_1',
    items: [
      { id: 'iitem_1', sku: 'ABC-1', location_levels: [{ location_id: 'sloc_1', stocked_quantity: 9, reserved_quantity: 3 }] },
      { id: 'iitem_2', sku: 'NEW-1', location_levels: [{ location_id: 'sloc_other', stocked_quantity: 4, reserved_quantity: 0 }] },
      { id: 'iitem_3', sku: 'SOLO-TIENDA', location_levels: [] },
      { id: 'iitem_4', sku: 'SAME', location_levels: [{ location_id: 'sloc_1', stocked_quantity: 5, reserved_quantity: 0 }] },
    ],
    reservations: [
      { inventory_item_id: 'iitem_1', line_item_id: 'li_known', quantity: 2, location_id: 'sloc_1' },
      { inventory_item_id: 'iitem_1', line_item_id: 'li_unpaid', quantity: 1, location_id: 'sloc_1' },
    ],
    availableBySku: new Map([['ABC-1', 6], ['NEW-1', 2], ['SAME', 5]]),
    knownLineItems: new Set(['li_known']),
  });
  assert.deepEqual(rows.map((row) => [row.sku, row.foreignReserved, row.medusaReserved, row.currentStocked, row.targetStocked, row.changed]), [
    ['ABC-1', 1, 3, 9, 8, true],
    ['NEW-1', 0, 0, null, 2, true],
    ['SAME', 0, 0, 5, 5, false],
  ]);
  assert.deepEqual(batchBody(rows, 'sloc_1'), {
    create: [{ inventory_item_id: 'iitem_2', location_id: 'sloc_1', stocked_quantity: 2 }],
    update: [{ inventory_item_id: 'iitem_1', location_id: 'sloc_1', stocked_quantity: 8 }],
  });
});

test('convergencia: confirma en la tienda antes de despachar si aún no está confirmado', async () => {
  const order = { id: 'order_03', status: 'pending', items: structuredClone(items), fulfillments: [], metadata: {} };
  const { client, calls } = fakeMedusa(order);
  client.confirmOrder = async () => {
    calls.push(['confirm']);
    order.metadata.confirmed_at = '2026-11-30T00:00:00Z';
  };
  const row = { external_order_id: 'order_03', order_status: 'confirmed', fulfillment_status: 'ready_to_ship', shipping: { type: 'envio' }, metadata: {} };
  assert.deepEqual((await convergeFulfillment(client, row, { confirm: true })).done, ['confirm', 'fulfill']);
  assert.deepEqual(calls.map((call) => call[0]), ['confirm', 'fulfill']);
  // Ya confirmado: no se vuelve a llamar.
  await convergeFulfillment(client, { ...row, order_status: 'completed', fulfillment_status: 'delivered' }, { confirm: true });
  assert.equal(calls.filter((call) => call[0] === 'confirm').length, 1);
});

test('tipo de envío: se copia por SKU y conserva la demás metadata', () => {
  const typeBySku = new Map([['A-1', 'courier'], ['A-2', 'courier'], ['B-1', 'express'], ['C-1', null]]);
  const product = (skus, metadata = {}) => ({ id: 'prod', metadata, variants: skus.map((sku) => ({ sku })) });

  assert.equal(desiredShippingType(product(['A-1', 'A-2', 'NO-ZF']), typeBySku), 'courier');
  assert.equal(desiredShippingType(product(['B-1']), typeBySku), 'express');
  assert.equal(desiredShippingType(product(['C-1']), typeBySku), null);
  // Variantes con tipos distintos: vacío, la tienda cobra la tarifa normal.
  assert.equal(desiredShippingType(product(['A-1', 'B-1']), typeBySku), null);
  // Ninguna variante en Zentofact: no se toca.
  assert.equal(desiredShippingType(product(['NO-ZF']), typeBySku), undefined);
  assert.equal(shippingTypeMetadata(product(['NO-ZF'], { shipping_type: 'courier' }), typeBySku), null);

  assert.deepEqual(shippingTypeMetadata(product(['A-1'], { sold_out_draft: true }), typeBySku), { sold_out_draft: true, shipping_type: 'courier' });
  assert.equal(shippingTypeMetadata(product(['A-1'], { shipping_type: 'Courier' }), typeBySku), null);
  assert.deepEqual(shippingTypeMetadata(product(['C-1'], { shipping_type: 'courier' }), typeBySku), { shipping_type: '' });
  assert.equal(shippingTypeMetadata(product(['C-1'], {}), typeBySku), null);
  assert.equal(shippingTypeMetadata({ id: 'prod', metadata: null, variants: [{ sku: 'C-1' }] }, typeBySku), null);
});
