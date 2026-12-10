// Integración con PostgreSQL real y una tienda Medusa falsa (node:http).
// Ejecuta con INTEGRATION_TEST_DATABASE_URL=postgresql://... (crea y borra un schema propio).
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import pg from 'pg';

const baseUrl = process.env.INTEGRATION_TEST_DATABASE_URL;
const schema = `medusa_test_${process.pid}_${Date.now()}`;
const API_KEY = 'sk_test_0123456789abcdef';
const PDF_BASE64 = Buffer.from('%PDF-1.4 fake').toString('base64');

// ── Proyección de `fields` como el remote query de Medusa 2.21 ──
// Solo vuelve lo pedido: `a.b` (campo), `a.*` (escalares de a), `*a` (a con
// todo). En los ítems del pedido la cantidad vive en el detalle (OrderItem):
// `items.quantity` sola NO trae la cantidad; sí `items.detail.quantity`,
// `*items` o un campo de totales del pedido (que carga los ítems completos).
const TOTAL_FIELDS = new Set(['total', 'subtotal', 'tax_total', 'discount_total', 'item_total', 'shipping_total', 'original_total']);

function parseFields(list) {
  const tree = {};
  for (const raw of list) {
    const field = String(raw || '').trim();
    if (!field) continue;
    const full = field.startsWith('*');
    const parts = (full ? field.slice(1) : field).split('.');
    let node = tree;
    for (let i = 0; i < parts.length - 1; i += 1) {
      if (node[parts[i]] === true) node[parts[i]] = { '*': true };
      node = node[parts[i]] ||= {};
    }
    const last = parts.at(-1);
    if (full) node[last] = { '**': true };
    else if (last === '*') node['*'] = true;
    else if (!node[last]) node[last] = true;
  }
  return tree;
}

const isRelation = (value) => value !== null && typeof value === 'object';

function project(value, tree) {
  if (Array.isArray(value)) return value.map((entry) => project(entry, tree));
  if (!isRelation(value)) return value;
  if (tree === true || tree['**']) return structuredClone(value);
  const out = {};
  for (const [key, entry] of Object.entries(value)) {
    const sub = tree[key];
    if (sub === true) out[key] = isRelation(entry) ? project(entry, { '*': true }) : entry;
    else if (sub && typeof sub === 'object') out[key] = entry == null ? entry : project(entry, sub);
    else if (tree['*'] && !isRelation(entry)) out[key] = entry;
  }
  return out;
}

/** Ítem del pedido "formateado" con su detalle, como lo arma el módulo de pedidos. */
function formatItems(order) {
  const fulfilled = new Map();
  for (const fulfillment of order.fulfillments) {
    if (fulfillment.canceled_at) continue;
    for (const item of fulfillment.items) {
      const required = item.required_quantity || 1;
      if (item.inventory_item_id && item.kit_index > 0) continue; // un kit cuenta una vez por línea
      fulfilled.set(item.line_item_id, (fulfilled.get(item.line_item_id) || 0) + item.quantity / required);
    }
  }
  return order.items.map((item) => ({
    ...item,
    detail: { quantity: item.quantity, fulfilled_quantity: fulfilled.get(item.id) || 0, shipped_quantity: 0, delivered_quantity: 0 },
  }));
}

function projectOrder(order, fieldsParam, extra) {
  if (fieldsParam == null) return { ...structuredClone(order), items: formatItems(order) };
  const fields = [...fieldsParam.split(','), ...extra];
  const tree = parseFields(fields);
  const withTotals = fields.some((field) => TOTAL_FIELDS.has(field));
  if (withTotals) tree.items = { '**': true };
  const itemsTree = tree.items;
  const quantityRequested = itemsTree && (itemsTree === true || itemsTree['**'] || (itemsTree.detail && (itemsTree.detail === true || itemsTree.detail['**'] || itemsTree.detail.quantity || itemsTree.detail['*'])));
  const formatted = { ...structuredClone(order), items: formatItems(order) };
  if (itemsTree && typeof itemsTree === 'object' && !itemsTree['**']) delete itemsTree.quantity;
  const out = project(formatted, tree);
  if (out.items) {
    for (const item of out.items) {
      if (quantityRequested) item.quantity = item.detail?.quantity ?? formatted.items.find((entry) => entry.id === item.id).quantity;
      else delete item.quantity;
    }
  }
  // Estados agregados que siempre calculan los workflows de Medusa.
  out.payment_status = order.payment_status;
  out.fulfillment_status = order.fulfillment_status;
  return out;
}

const DETAIL_EXTRA = ['id', 'status', 'version', 'payment_collections.*', 'fulfillments.*'];
const LIST_EXTRA = ['id', 'status', 'version', 'items.*', 'payment_collections.status', 'fulfillments.packed_at',
  'fulfillments.shipped_at', 'fulfillments.delivered_at', 'fulfillments.canceled_at'];

/** Tienda Medusa falsa: estado en memoria y registro de llamadas. */
function createFakeMedusa() {
  const state = {
    key: API_KEY,
    capabilities: { orderDocuments: 1, orderConfirm: 1 },
    locations: [{ id: 'sloc_1', name: 'Almacén Lima', address_id: null }, { id: 'sloc_2', name: 'Otro', address_id: null }],
    orders: new Map(),
    shippingOptions: {
      so_ship: { id: 'so_ship', name: 'Envío', shipping_profile_id: 'sp_default', service_zone: { fulfillment_set: { type: 'shipping' } } },
      so_big: { id: 'so_big', name: 'Carga', shipping_profile_id: 'sp_big', service_zone: { fulfillment_set: { type: 'shipping' } } },
      so_pickup: { id: 'so_pickup', name: 'Recojo', shipping_profile_id: 'sp_default', service_zone: { fulfillment_set: { type: 'pickup' } } },
    },
    inventoryItems: [],
    products: [],
    reservations: [],
    documents: new Map(),
    failures: [],
    calls: [],
    seq: 0,
  };
  const send = (res, status, body) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(body === undefined ? '' : JSON.stringify(body));
  };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : undefined;
    const path = decodeURIComponent(url.pathname);
    state.calls.push({ method: req.method, path, query: url.searchParams, body });
    if (req.headers.authorization !== `Basic ${state.key}`) return send(res, 401, { type: 'unauthorized', message: 'Unauthorized' });
    const failure = state.failures.find((entry) => entry.method === req.method && entry.pattern.test(path));
    if (failure) return send(res, failure.status, failure.body);
    const ok = (data) => send(res, 200, data);
    const fieldsParam = url.searchParams.get('fields');
    const pick = (rows) => (fieldsParam == null ? structuredClone(rows) : project(rows, parseFields(['id', ...fieldsParam.split(',')])));
    let match;
    if (req.method === 'GET' && path === '/admin/stores') return ok({ stores: pick([{ id: 'store_1', name: 'Limbo', default_location_id: null, metadata: {} }]) });
    if (req.method === 'GET' && path === '/admin/stock-locations') {
      return ok({ stock_locations: pick(state.locations) });
    }
    if (req.method === 'GET' && path === '/admin/integrations/capabilities') {
      return state.capabilities ? ok(state.capabilities) : send(res, 404, { message: 'Not found' });
    }
    if (req.method === 'GET' && path === '/admin/orders') {
      const offset = Number(url.searchParams.get('offset') || 0);
      const limit = Number(url.searchParams.get('limit') || 20);
      const orderBy = url.searchParams.get('order') || 'created_at';
      const field = orderBy.replace(/^-/, '');
      const gte = url.searchParams.get(`${field}[$gte]`);
      const all = [...state.orders.values()]
        .filter((order) => !order.is_draft_order)
        .filter((order) => !gte || new Date(order[field]).getTime() >= new Date(gte).getTime())
        .sort((a, b) => (new Date(a[field]) - new Date(b[field])) * (orderBy.startsWith('-') ? -1 : 1) || a.id.localeCompare(b.id));
      const page = all.slice(offset, offset + limit).map((order) => projectOrder(order, fieldsParam, LIST_EXTRA));
      return ok({ orders: page, count: all.length, offset, limit });
    }
    if ((match = path.match(/^\/admin\/shipping-options\/([^/]+)$/)) && req.method === 'GET') {
      const option = state.shippingOptions[match[1]];
      return option ? ok({ shipping_option: pick(option) }) : send(res, 404, { message: 'not found' });
    }
    if ((match = path.match(/^\/admin\/orders\/([^/]+)(\/.*)?$/))) {
      const order = state.orders.get(match[1]);
      if (!order) return send(res, 404, { type: 'not_found', message: 'Order not found' });
      const rest = match[2] || '';
      if (req.method === 'GET' && !rest) return ok({ order: projectOrder(order, fieldsParam, DETAIL_EXTRA) });
      if (req.method === 'POST' && rest === '/confirm') {
        order.metadata = { ...(order.metadata || {}), confirmed_at: order.metadata?.confirmed_at || new Date().toISOString() };
        return ok({ order: { id: order.id } });
      }
      if (req.method === 'POST' && rest === '/fulfillments') {
        // Validaciones de createOrderFulfillmentWorkflow (Medusa 2.21).
        if (order.status === 'canceled') return send(res, 400, { type: 'invalid_data', message: `Order with id ${order.id} has been canceled.` });
        const formatted = formatItems(order);
        const lines = body.items.map((entry) => formatted.find((item) => item.id === entry.id));
        if (lines.some((line) => !line)) return send(res, 400, { type: 'invalid_data', message: 'Items do not exist in order' });
        const shipping = lines.map((line) => line.requires_shipping !== false);
        if (shipping.includes(true) && shipping.includes(false)) {
          return send(res, 400, { type: 'invalid_data', message: 'Fulfillment can only be created entirely with items with shipping or items without shipping. Split this request into 2 fulfillments.' });
        }
        const optionId = body.shipping_option_id ?? order.shipping_methods?.[0]?.shipping_option_id;
        const option = state.shippingOptions[optionId];
        for (const line of lines) {
          const profile = line.variant?.product?.shipping_profile?.id;
          if (line.requires_shipping !== false && profile && option?.shipping_profile_id !== profile) {
            return send(res, 400, { type: 'invalid_data', message: `Shipping profile ${option?.shipping_profile_id} does not match the shipping profile of the order item ${line.id}` });
          }
        }
        for (const entry of body.items) {
          const line = formatted.find((item) => item.id === entry.id);
          if (entry.quantity > line.detail.quantity - line.detail.fulfilled_quantity) {
            return send(res, 400, { type: 'invalid_data', message: `Cannot fulfill more items than ordered for item ${line.id}` });
          }
        }
        state.seq += 1;
        order.fulfillments.push({
          id: `ful_${state.seq}`,
          shipping_option_id: optionId,
          packed_at: new Date().toISOString(),
          items: body.items.flatMap((entry) => {
            const line = order.items.find((item) => item.id === entry.id);
            if (!line.kit?.length) return [{ line_item_id: entry.id, quantity: entry.quantity }];
            return line.kit.map((part, index) => ({
              line_item_id: entry.id, inventory_item_id: part.inventory_item_id, kit_index: index,
              required_quantity: part.required_quantity, quantity: entry.quantity * part.required_quantity,
            }));
          }),
        });
        return ok({ order: { id: order.id } });
      }
      let ful;
      if ((ful = rest.match(/^\/fulfillments\/([^/]+)\/shipments$/)) && req.method === 'POST') {
        const fulfillment = order.fulfillments.find((entry) => entry.id === ful[1]);
        if (fulfillment.shipped_at) return send(res, 400, { type: 'not_allowed', message: 'Shipment has already been created' });
        fulfillment.shipped_at = new Date().toISOString();
        fulfillment.labels = body.labels || [];
        return ok({ order: { id: order.id } });
      }
      if ((ful = rest.match(/^\/fulfillments\/([^/]+)\/mark-as-delivered$/)) && req.method === 'POST') {
        order.fulfillments.find((entry) => entry.id === ful[1]).delivered_at = new Date().toISOString();
        return ok({ order: { id: order.id } });
      }
      let doc;
      if ((doc = rest.match(/^\/documents\/(.+)$/)) && req.method === 'PUT') {
        if (!/^[a-z0-9_-]{1,20}:[A-Za-z0-9:_-]{1,79}$/.test(doc[1])) return send(res, 400, { type: 'invalid_data', message: 'externalId' });
        const key = `${order.id}/${doc[1]}`;
        const created = !state.documents.has(key);
        if (created && body.status === 'accepted' && !body.file) return send(res, 400, { type: 'invalid_data', message: 'file required' });
        if (body.file && !Buffer.from(body.file.contentBase64, 'base64').toString('latin1').startsWith('%PDF-')) {
          return send(res, 400, { type: 'invalid_data', message: 'not a pdf' });
        }
        state.documents.set(key, { ...state.documents.get(key), ...body });
        return send(res, created ? 201 : 200, { document: { externalId: doc[1] } });
      }
    }
    if (req.method === 'GET' && path === '/admin/inventory-items') {
      const skus = url.searchParams.getAll('sku[]');
      const offset = Number(url.searchParams.get('offset') || 0);
      const limit = Number(url.searchParams.get('limit') || 20);
      const items = state.inventoryItems.filter((item) => !skus.length || skus.includes(item.sku));
      if (offset > 0 && !url.searchParams.get('order')) return send(res, 400, { message: 'fake: paginar sin order no es estable' });
      return ok({ inventory_items: pick(items.slice(offset, offset + limit)) });
    }
    if (req.method === 'GET' && path === '/admin/products') {
      const offset = Number(url.searchParams.get('offset') || 0);
      const limit = Number(url.searchParams.get('limit') || 20);
      if (offset > 0 && !url.searchParams.get('order')) return send(res, 400, { message: 'fake: paginar sin order no es estable' });
      return ok({ products: pick(state.products.slice(offset, offset + limit)) });
    }
    if (req.method === 'GET' && (match = path.match(/^\/admin\/products\/([^/]+)$/))) {
      const product = state.products.find((candidate) => candidate.id === match[1]);
      if (!product) return send(res, 404, { message: 'product not found' });
      return ok({ product: pick(product) });
    }
    if (req.method === 'POST' && (match = path.match(/^\/admin\/products\/([^/]+)$/))) {
      const product = state.products.find((candidate) => candidate.id === match[1]);
      if (!product) return send(res, 404, { message: 'product not found' });
      // Como Medusa: `metadata` reemplaza la metadata completa.
      if (body.metadata !== undefined) product.metadata = body.metadata;
      if (body.status !== undefined) product.status = body.status;
      return ok({ product: structuredClone(product) });
    }
    if (req.method === 'GET' && path === '/admin/reservations') {
      const ids = url.searchParams.getAll('inventory_item_id[]');
      const location = url.searchParams.get('location_id');
      const offset = Number(url.searchParams.get('offset') || 0);
      const rows = state.reservations.filter((entry) => ids.includes(entry.inventory_item_id) && entry.location_id === location);
      return ok({ reservations: pick(rows.slice(offset, offset + 100)) });
    }
    if (req.method === 'POST' && path === '/admin/inventory-items/location-levels/batch') {
      for (const entry of [...(body.create || []), ...(body.update || [])]) {
        const item = state.inventoryItems.find((candidate) => candidate.id === entry.inventory_item_id);
        const level = item.location_levels.find((candidate) => candidate.location_id === entry.location_id);
        if (level) level.stocked_quantity = entry.stocked_quantity;
        else item.location_levels.push({ location_id: entry.location_id, stocked_quantity: entry.stocked_quantity, reserved_quantity: 0 });
      }
      return ok({ created: body.create || [], updated: body.update || [], deleted: [] });
    }
    return send(res, 404, { message: `no route ${req.method} ${path}` });
  });
  return { server, state };
}

function medusaOrder(id, displayId, overrides = {}) {
  const now = new Date().toISOString();
  return {
    id,
    display_id: displayId,
    custom_display_id: null,
    email: 'ana@example.com',
    status: 'pending',
    is_draft_order: false,
    currency_code: 'pen',
    payment_status: 'captured',
    fulfillment_status: 'not_fulfilled',
    created_at: now,
    updated_at: now,
    total: 134.8,
    discount_total: 0,
    items: [
      { id: `${id}_li1`, product_title: 'Polo', variant_title: 'Rojo', variant_sku: 'ABC-1', quantity: 2, unit_price: 59.9, total: 119.8,
        requires_shipping: true, variant: { product: { shipping_profile: { id: 'sp_default' } } } },
    ],
    shipping_address: { first_name: 'Ana', last_name: 'Pérez', address_1: 'Av. Sol 123', city: 'Miraflores', province: 'lima-metropolitana', phone: '988888888' },
    shipping_methods: [{ name: 'Envío Lima', total: 15, shipping_option_id: 'so_ship' }],
    payment_collections: [{ status: 'completed', payments: [{ provider_id: 'pp_mercadopago', captured_at: now, data: { id: 'mp_1' } }] }],
    fulfillments: [],
    ...overrides,
  };
}

test('PostgreSQL real: Tienda Medusa de punta a punta (conexión, pedidos, despacho, comprobantes, stock)', {
  skip: !baseUrl && 'define INTEGRATION_TEST_DATABASE_URL para ejecutar la integración',
  timeout: 180_000,
}, async (t) => {
  const admin = new pg.Pool({ connectionString: baseUrl, max: 2 });
  await admin.query(`create schema ${schema}`);
  const url = new URL(baseUrl);
  url.searchParams.set('options', `-c search_path=${schema},public`);
  process.env.DATABASE_URL_POSTGRES = url.toString();
  process.env.INTEGRATION_ENCRYPTION_KEY = 'clave-de-prueba-para-integracion-123';
  process.env.NODE_ENV = 'test';
  delete process.env.RAILWAY_ENVIRONMENT_NAME;
  delete process.env.RAILWAY_ENVIRONMENT;

  const { server, state } = createFakeMedusa();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const backendUrl = `http://127.0.0.1:${server.address().port}`;

  const core = await import('@zentofact/core');
  const db = core.pool;
  try {
    await core.runMigrations(db);
    const { ensureSystemConfigTable, invalidateSystemConfigCache } = await import('../system-config.js');
    await ensureSystemConfigTable(db);
    await db.query('create table if not exists "user" (id text primary key, name text, role text, commission_percent numeric)');
    await db.query(`insert into system_settings (key, value) values ('catalog_inventory', '{"enabled": true}'), ('medusa_sync', '{"enabled": true}')
      on conflict (key) do update set value=excluded.value`);
    invalidateSystemConfigCache();

    const accounts = await import('./accounts.js');
    const { pollMedusaAccount, pollMedusaStores } = await import('./poller.js');
    const { syncMedusaStockAccount, previewMedusaStock } = await import('./stock.js');
    const { processDeliveries } = await import('../integration/deliveries.js');
    const { flushInventoryChanges, reconcileOrderDocuments } = await import('../integration/events.js');
    const { processDocumentCommands } = await import('../integration/document-jobs.js');
    const { markStoreOrderStep } = await import('../integration/store-fulfillment.js');
    const { cancelManualOrder, getOrder } = await import('../order-management.js');

    const fakeCore = {
      generateAcceptedBoletaPdfBase64: async () => PDF_BASE64,
      generateAcceptedFacturaPdfBase64: async () => PDF_BASE64,
      generateAcceptedCreditNotePdfBase64: async () => PDF_BASE64,
    };
    const deliver = async () => {
      const all = [];
      for (let round = 0; round < 20; round += 1) {
        const batch = await processDeliveries({ db, core: fakeCore, limit: 50 });
        all.push(...batch);
        if (batch.length < 50) break;
      }
      return all;
    };
    const callsTo = (pattern, method = 'POST') => state.calls.filter((call) => call.method === method && pattern.test(call.path));

    const company = (await db.query(
      `insert into companies (nombre, ruc, razon_social) values ('LIMBO', '20100070970', 'LIMBO SAC') returning id`,
    )).rows[0];
    const product = (await db.query(`insert into products (main_sku, name) values ('ABC-1', 'Polo') returning id`)).rows[0];
    await db.query(`insert into product_inventory (product_id, quantity_on_hand) values ($1, 10)`, [product.id]);

    let accountId;
    await t.test('probar y conectar: nombre, almacenes, capacidades y clave cifrada', async () => {
      await assert.rejects(accounts.testMedusaCredentials(db, company.id, { backendUrl, apiKey: 'nope' }), /sk_/);
      await assert.rejects(accounts.testMedusaCredentials(db, company.id, { backendUrl, apiKey: 'sk_wrong_key_123456' }), /rechazó la clave/);
      const probe = await accounts.testMedusaCredentials(db, company.id, { backendUrl, apiKey: API_KEY });
      assert.equal(probe.storeName, 'Limbo');
      assert.deepEqual(probe.locations.map((location) => location.id), ['sloc_1', 'sloc_2']);
      assert.deepEqual(probe.capabilities, { orderDocuments: true, orderConfirm: true });
      await assert.rejects(accounts.connectMedusaStore(db, company.id, { backendUrl, apiKey: API_KEY }), /almacén/);
      const { store } = await accounts.connectMedusaStore(db, company.id, { backendUrl, apiKey: API_KEY, stockLocationId: 'sloc_1' });
      accountId = store.id;
      assert.equal(store.storeName, 'Limbo');
      assert.equal(store.connected, true);
      assert.equal(store.stockSync, 'paused');
      assert.equal(store.keyHint, 'sk_…cdef');
      await assert.rejects(accounts.connectMedusaStore(db, company.id, { backendUrl, apiKey: API_KEY, stockLocationId: 'sloc_1' }), /ya está conectada/);
      const account = (await db.query('select * from order_channel_accounts where id=$1', [accountId])).rows[0];
      assert.equal(account.settings.source, 'medusa');
      assert.equal(account.settings.integration, true);
      assert.equal(account.settings.backendUrl, backendUrl);
      const endpoint = (await db.query('select * from integration_endpoints where channel_account_id=$1', [accountId])).rows[0];
      assert.equal(endpoint.transport, 'medusa');
      assert.equal(endpoint.url, backendUrl);
      assert.doesNotMatch(endpoint.secret_encrypted, /sk_/);
      const listed = await accounts.listMedusaStores(db, company.id);
      assert.equal(listed.pollingEnabled, true);
      assert.equal(listed.stores.length, 1);
      assert.equal(JSON.stringify(listed).includes(API_KEY), false);
    });

    let paidId;
    let pickupId;
    await t.test('lectura: ingiere pagados (envío y recojo); omite no pagados y borradores', async () => {
      state.orders.set('order_paid', medusaOrder('order_paid', 101));
      state.orders.set('order_unpaid', medusaOrder('order_unpaid', 102, { payment_status: 'authorized' }));
      state.orders.set('order_draft', medusaOrder('order_draft', 103, { is_draft_order: true }));
      state.orders.set('order_pickup', medusaOrder('order_pickup', 104, {
        custom_display_id: 'L-PICK01',
        total: 119.8,
        shipping_methods: [{ name: 'Recojo en almacén', total: 0, shipping_option_id: 'so_pickup' }],
      }));
      const result = (await pollMedusaStores({ db }))[accountId];
      assert.equal(result.created, 2);
      assert.ok(result.unpaid >= 1); // la ventana incremental y el barrido leen el mismo pedido
      const rows = (await db.query(
        `select id, external_order_id, external_order_number, shipping, payment_status, fulfillment_status
         from orders where channel_account_id=$1 order by external_order_id`,
        [accountId],
      )).rows;
      assert.deepEqual(rows.map((row) => [row.external_order_id, row.external_order_number, row.shipping.type]), [
        ['order_paid', '#101', 'envio'],
        ['order_pickup', 'L-PICK01', 'recojo'],
      ]);
      paidId = Number(rows[0].id);
      pickupId = Number(rows[1].id);
      assert.equal(rows[0].payment_status, 'paid');
      const order = await getOrder(paidId, db);
      assert.equal(order.channelName, 'Tienda Medusa · Limbo');
      const inventory = (await db.query('select quantity_reserved from product_inventory where product_id=$1', [product.id])).rows[0];
      assert.equal(Number(inventory.quantity_reserved), 4);
      const stateRow = (await db.query('select * from medusa_sync_state where channel_account_id=$1', [accountId])).rows[0];
      assert.ok(stateRow.last_success_at && stateRow.last_sweep_at && stateRow.updated_cursor);
      // El pago capturado más tarde no cambia updated_at: lo encuentra el barrido.
      state.orders.get('order_unpaid').payment_status = 'captured';
      const again = await pollMedusaAccount(db, accountId, { forceSweep: true });
      assert.equal(again.created, 1);
    });

    await t.test('Bandeja → tienda: confirmar, listo, enviado con guía y entregado (idempotente)', async () => {
      await markStoreOrderStep({ orderId: paidId, step: 'confirm' }, { db });
      await markStoreOrderStep({ orderId: paidId, step: 'ready' }, { db });
      await deliver();
      assert.equal(callsTo(/^\/admin\/orders\/order_paid\/confirm$/).length, 1);
      const fulfill = callsTo(/^\/admin\/orders\/order_paid\/fulfillments$/);
      assert.equal(fulfill.length, 1);
      assert.deepEqual(fulfill[0].body, { items: [{ id: 'order_paid_li1', quantity: 2 }] });
      assert.equal('location_id' in fulfill[0].body, false);
      await markStoreOrderStep({ orderId: paidId, step: 'ship', carrier: 'olva', trackingNumber: 'OLV-1' }, { db });
      await deliver();
      const ship = callsTo(/^\/admin\/orders\/order_paid\/fulfillments\/[^/]+\/shipments$/);
      assert.equal(ship.length, 1);
      assert.deepEqual(ship[0].body.labels, [{ tracking_number: 'OLV-1', tracking_url: '#', label_url: '#' }]);
      await markStoreOrderStep({ orderId: paidId, step: 'deliver' }, { db });
      await deliver();
      assert.equal(callsTo(/^\/admin\/orders\/order_paid\/fulfillments\/[^/]+\/mark-as-delivered$/).length, 1);
      const statuses = (await db.query(
        `select e.type, d.status from integration_deliveries d join integration_events e on e.id=d.event_id
         where e.order_id=$1 order by e.id`,
        [paidId],
      )).rows;
      assert.ok(statuses.every((row) => row.status === 'delivered'), JSON.stringify(statuses));
      // Re-entregar todo no crea nada nuevo en la tienda (confirm es seguro de repetir).
      await db.query(`update integration_deliveries set status='pending', next_attempt_at=now() where event_id in (select id from integration_events where order_id=$1)`, [paidId]);
      const writes = () => state.calls.filter((call) => call.method === 'POST' && !/\/confirm$/.test(call.path)).length;
      const before = writes();
      await deliver();
      assert.equal(writes(), before);
    });

    await t.test('recojo: listo crea fulfillment y entregado marca entrega sin shipment', async () => {
      await markStoreOrderStep({ orderId: pickupId, step: 'ready' }, { db });
      await markStoreOrderStep({ orderId: pickupId, step: 'deliver' }, { db });
      await deliver();
      assert.equal(callsTo(/^\/admin\/orders\/order_pickup\/fulfillments$/).length, 1);
      assert.equal(callsTo(/^\/admin\/orders\/order_pickup\/fulfillments\/[^/]+\/shipments$/).length, 0);
      assert.equal(callsTo(/^\/admin\/orders\/order_pickup\/fulfillments\/[^/]+\/mark-as-delivered$/).length, 1);
    });

    await t.test('re-leer no retrocede el despacho; un despacho hecho en la tienda queda como alerta', async () => {
      const paid = state.orders.get('order_paid');
      paid.fulfillment_status = 'delivered';
      paid.updated_at = new Date(Date.now() + 1000).toISOString();
      paid.email = 'nuevo@example.com';
      await pollMedusaAccount(db, accountId);
      let row = (await db.query('select fulfillment_status, provider_status, customer, metadata from orders where id=$1', [paidId])).rows[0];
      assert.equal(row.fulfillment_status, 'delivered');
      assert.equal(row.provider_status, 'delivered');
      assert.equal(row.customer.email, 'nuevo@example.com');
      assert.equal(row.metadata.medusaManualFulfillment, undefined);

      const unpaid = state.orders.get('order_unpaid');
      unpaid.fulfillment_status = 'shipped';
      unpaid.updated_at = new Date(Date.now() + 2000).toISOString();
      await pollMedusaAccount(db, accountId);
      row = (await db.query(`select fulfillment_status, provider_status, metadata from orders where channel_account_id=$1 and external_order_id='order_unpaid'`, [accountId])).rows[0];
      assert.equal(row.fulfillment_status, 'pending');
      assert.equal(row.provider_status, 'shipped');
      assert.equal(row.metadata.medusaManualFulfillment.status, 'shipped');
      const { listForUser } = await import('../notifications.js');
      await (await import('../notifications.js')).ensureTables(db);
      const notifications = await listForUser({ id: 'u1', role: 'admin' }, db);
      assert.ok(notifications.items.some((item) => item.kind === 'medusa_store_issue'), JSON.stringify(notifications.items));
    });

    let boletaId;
    let cancelId;
    await t.test('comprobante aceptado → PUT de documentos con PDF', async () => {
      state.orders.set('order_cancel', medusaOrder('order_cancel', 105));
      await pollMedusaAccount(db, accountId);
      cancelId = Number((await db.query(`select id from orders where channel_account_id=$1 and external_order_id='order_cancel'`, [accountId])).rows[0].id);
      const branch = (await db.query(`insert into branches (company_id, codigo, nombre) values ($1, '0000', 'Principal') returning id`, [company.id])).rows[0];
      const client = (await db.query(`insert into clients (company_id, tipo_documento, numero_documento, razon_social) values ($1, '1', '12345678', 'Ana') returning id`, [company.id])).rows[0];
      boletaId = Number((await db.query(
        `insert into boletas (company_id, branch_id, client_id, serie, correlativo, numero_completo, fecha_emision, detalles,
           estado_sunat, mto_imp_venta, order_number)
         values ($1, $2, $3, 'B001', '7', 'B001-7', '2026-11-30', '[]', 'ACEPTADO', '134.8', '#105') returning id`,
        [company.id, branch.id, client.id],
      )).rows[0].id);
      await reconcileOrderDocuments(db, cancelId);
      await deliver();
      const doc = state.documents.get(`order_cancel/zentofact:boleta:${boletaId}`);
      assert.ok(doc, JSON.stringify([...state.documents.keys()]));
      assert.equal(doc.kind, 'boleta');
      assert.equal(doc.status, 'accepted');
      assert.equal(doc.number, 'B001-7');
      assert.equal(doc.total, 134.8);
      assert.equal(doc.notify, true);
      assert.equal(doc.file.contentBase64, PDF_BASE64);
      assert.equal(doc.file.filename, 'B001-7.pdf');
    });

    await t.test('Bandeja no cancela pedidos de la tienda; la cancelación llega de la tienda con nota de crédito', async () => {
      await assert.rejects(cancelManualOrder(cancelId, {}, db), /Cancela y reembolsa en la tienda/);
      const reservedBefore = Number((await db.query('select quantity_reserved from product_inventory where product_id=$1', [product.id])).rows[0].quantity_reserved);
      const order = state.orders.get('order_cancel');
      order.status = 'canceled';
      order.payment_status = 'refunded';
      order.updated_at = new Date(Date.now() + 3000).toISOString();
      const result = await pollMedusaAccount(db, accountId);
      assert.equal(result.cancelled, 1);
      const row = (await db.query('select order_status, fulfillment_status from orders where id=$1', [cancelId])).rows[0];
      assert.equal(row.order_status, 'cancelled');
      const reservedAfter = Number((await db.query('select quantity_reserved from product_inventory where product_id=$1', [product.id])).rows[0].quantity_reserved);
      assert.equal(reservedAfter, reservedBefore - 2);
      const command = (await db.query(`select status from order_commands where order_id=$1 and command_type='integration.credit_note'`, [cancelId])).rows[0];
      assert.equal(command.status, 'pending');
      const boleta = (await db.query('select * from boletas where id=$1', [boletaId])).rows[0];
      const stats = await processDocumentCommands({
        db,
        core: {
          async createAndSendCreditNoteFromBoleta(id) {
            const note = (await db.query(
              `insert into credit_notes (company_id, branch_id, client_id, affected_boleta_id, serie, correlativo, numero_completo,
                 tipo_doc_afectado, num_doc_afectado, cod_motivo, des_motivo, fecha_emision, detalles, estado_sunat, mto_imp_venta)
               values ($1, $2, $3, $4, 'BC01', '1', 'BC01-1', '03', 'B001-7', '01', 'ANULACION DE LA OPERACION', '2026-11-30', '[]', 'ACEPTADO', '134.8')
               returning id`,
              [boleta.company_id, boleta.branch_id, boleta.client_id, id],
            )).rows[0];
            return { success: true, creditNoteId: note.id };
          },
        },
      });
      assert.equal(stats.creditNotes, 1);
      await reconcileOrderDocuments(db, cancelId);
      const events = (await db.query(`select type, payload from integration_events where order_id=$1 and type like 'document.%' order by id`, [cancelId])).rows;
      assert.deepEqual(events.map((event) => event.type), ['document.issued', 'document.accepted', 'document.accepted', 'document.voided']);
      assert.equal(events[2].payload.kind, 'credit_note');
      await deliver();
      const creditNote = [...state.documents.entries()].find(([key]) => key.startsWith('order_cancel/zentofact:credit_note:'));
      assert.ok(creditNote);
      assert.equal(creditNote[1].kind, 'credit_note');
      assert.equal(creditNote[1].affects, `zentofact:boleta:${boletaId}`);
      assert.equal(creditNote[1].file.contentBase64, PDF_BASE64);
      assert.equal(state.documents.get(`order_cancel/zentofact:boleta:${boletaId}`).status, 'voided');
    });

    await t.test('stock: pausado no envía; activo concilia con la fórmula e incremental por SKU', async () => {
      state.inventoryItems.push(
        { id: 'iitem_abc', sku: 'ABC-1', location_levels: [{ location_id: 'sloc_1', stocked_quantity: 50, reserved_quantity: 3 }] },
        { id: 'iitem_other', sku: 'NO-EN-ZF', location_levels: [{ location_id: 'sloc_1', stocked_quantity: 7, reserved_quantity: 0 }] },
      );
      // 2 de un pedido no pagado (ajena) y 1 de un pedido que Zentofact ya reservó.
      const known = (await db.query(
        `select oi.external_item_id from order_items oi join orders o on o.id=oi.order_id
         where o.channel_account_id=$1 and o.external_order_id='order_unpaid'`,
        [accountId],
      )).rows[0].external_item_id;
      state.reservations.push(
        { id: 'res_1', inventory_item_id: 'iitem_abc', location_id: 'sloc_1', line_item_id: 'li_not_ingested', quantity: 2 },
        { id: 'res_2', inventory_item_id: 'iitem_abc', location_id: 'sloc_1', line_item_id: known, quantity: 1 },
      );
      // Tipo de envío → metadata del producto en la tienda, aunque el stock esté en pausa.
      state.products.push(
        { id: 'prod_abc', metadata: { sold_out_draft: true }, variants: [{ sku: 'ABC-1' }] },
        { id: 'prod_other', metadata: { shipping_type: 'courier' }, variants: [{ sku: 'NO-EN-ZF' }] },
      );
      await db.query(`update products set shipping_type='courier', updated_at=now() where id=$1`, [product.id]);
      const paused = await syncMedusaStockAccount(db, accountId);
      assert.equal(paused.skipped, 'stock en pausa');
      assert.deepEqual(state.products[0].metadata, { sold_out_draft: true, shipping_type: 'courier' });
      // Un producto que no está en Zentofact no se toca.
      assert.deepEqual(state.products[1].metadata, { shipping_type: 'courier' });
      const productWrites = () => callsTo(/^\/admin\/products\//).length;
      assert.equal(productWrites(), 1);
      // Sin cambios en Zentofact no vuelve a recorrer ni escribir.
      const listsBefore = callsTo(/^\/admin\/products$/, 'GET').length;
      await syncMedusaStockAccount(db, accountId);
      assert.equal(callsTo(/^\/admin\/products$/, 'GET').length, listsBefore);
      // Quitar el tipo en Zentofact lo vacía en la tienda (cobra la tarifa normal).
      await db.query(`update products set shipping_type=null, updated_at=now() where id=$1`, [product.id]);
      await syncMedusaStockAccount(db, accountId);
      assert.deepEqual(state.products[0].metadata, { sold_out_draft: true, shipping_type: '' });
      assert.equal(productWrites(), 2);
      const inventory = (await db.query(
        `select quantity_on_hand - quantity_reserved - coalesce(quantity_pending_return, 0) as available
         from product_inventory where product_id=$1`,
        [product.id],
      )).rows[0];
      const zfAvailable = Number(inventory.available);
      const expected = Math.max(0, zfAvailable - 2) + 3;
      const preview = await previewMedusaStock(db, company.id, accountId);
      assert.equal(preview.matched, 1);
      assert.deepEqual(preview.rows, [{ sku: 'ABC-1', zentofact: zfAvailable, foreignReserved: 2, medusaReserved: 3, currentStocked: 50, targetStocked: expected }]);
      assert.equal(callsTo(/location-levels\/batch$/).length, 0);

      await accounts.updateMedusaStore(db, company.id, accountId, { stockSync: 'on' });
      const reconciled = await syncMedusaStockAccount(db, accountId);
      assert.equal(reconciled.reconciled, true);
      const batch = callsTo(/location-levels\/batch$/);
      assert.equal(batch.length, 1);
      assert.deepEqual(batch[0].body, { update: [{ inventory_item_id: 'iitem_abc', location_id: 'sloc_1', stocked_quantity: expected }] });

      // Cambio de inventario: la tienda Medusa no recibe inventory.updated; se anota para el lote.
      await db.query('update product_inventory set quantity_on_hand = quantity_on_hand + 5 where product_id=$1', [product.id]);
      await flushInventoryChanges({ db, quietMs: 0, maxWaitMs: 0 });
      const queued = (await db.query('select product_id from medusa_stock_changes where channel_account_id=$1', [accountId])).rows;
      assert.equal(queued.length, 1);
      const inventoryEvents = (await db.query(`select count(*)::int as n from integration_events where channel_account_id=$1 and type='inventory.updated'`, [accountId])).rows[0];
      assert.equal(inventoryEvents.n, 0);
      const incremental = await syncMedusaStockAccount(db, accountId);
      assert.equal(incremental.pushed, 1);
      const last = callsTo(/location-levels\/batch$/).at(-1);
      assert.equal(last.body.update[0].stocked_quantity, expected + 5);
      assert.equal((await db.query('select count(*)::int as n from medusa_stock_changes')).rows[0].n, 0);
    });

    const orderIdOf = async (externalId) => Number((await db.query(
      'select id from orders where channel_account_id=$1 and external_order_id=$2', [accountId, externalId],
    )).rows[0].id);

    await t.test('regalo (línea en 0): entra al pedido y reserva su stock; no va al comprobante', async () => {
      const gift = (await db.query(`insert into products (main_sku, name) values ('GIFT-1', 'Regalo') returning id`)).rows[0];
      await db.query('insert into product_inventory (product_id, quantity_on_hand) values ($1, 5)', [gift.id]);
      state.orders.set('order_gift', medusaOrder('order_gift', 110, {
        total: 20.01,
        shipping_methods: [{ name: 'Recojo', total: 0, shipping_option_id: 'so_pickup' }],
        items: [
          { id: 'gift_a', product_title: 'A', variant_sku: 'ABC-1', quantity: 1, unit_price: 10.005, total: 10.005, requires_shipping: true },
          { id: 'gift_b', product_title: 'B', variant_sku: 'ABC-1-B', quantity: 1, unit_price: 10.005, total: 10.005, requires_shipping: true },
          { id: 'gift_free', product_title: 'Regalo', variant_sku: 'GIFT-1', quantity: 1, unit_price: 0, total: 0, requires_shipping: true },
        ],
      }));
      const result = await pollMedusaAccount(db, accountId);
      assert.equal(result.errors, 0, JSON.stringify(result));
      const giftOrderId = await orderIdOf('order_gift');
      const lines = (await db.query('select external_item_id, total from order_items where order_id=$1 order by external_item_id', [giftOrderId])).rows;
      assert.deepEqual(lines.map((line) => [line.external_item_id, Number(line.total) === 0]), [['gift_a', false], ['gift_b', false], ['gift_free', true]]);
      const reserved = (await db.query('select quantity_reserved from product_inventory where product_id=$1', [gift.id])).rows[0];
      assert.equal(Number(reserved.quantity_reserved), 1);
      const { buildOrderDocumentInput } = await import('../order-documents.js');
      const order = await getOrder(giftOrderId, db);
      const built = buildOrderDocumentInput(order, {
        kind: 'boleta', branchId: 1, serie: 'B001', client: { documentType: '1', documentNumber: '12345678', name: 'Ana' },
      });
      assert.equal(built.detalles.length, 2);
      assert.equal(Math.round(built.detalles.reduce((sum, line) => sum + line.mto_bruto, 0) * 100) / 100, 20.01);
    });

    await t.test('despacho: ítems con y sin envío y de distinto perfil van en fulfillments separados', async () => {
      state.orders.set('order_mixed', medusaOrder('order_mixed', 111, {
        total: 50,
        shipping_methods: [
          { name: 'Envío', total: 15, shipping_option_id: 'so_ship' },
          { name: 'Carga', total: 0, shipping_option_id: 'so_big' },
        ],
        items: [
          { id: 'mix_std', product_title: 'Polo', variant_sku: 'ABC-1', quantity: 1, unit_price: 10, total: 10, requires_shipping: true, variant: { product: { shipping_profile: { id: 'sp_default' } } } },
          { id: 'mix_big', product_title: 'Mueble', variant_sku: 'BIG-1', quantity: 1, unit_price: 20, total: 20, requires_shipping: true, variant: { product: { shipping_profile: { id: 'sp_big' } } } },
          { id: 'mix_card', product_title: 'Tarjeta regalo', variant_sku: 'CARD-1', quantity: 1, unit_price: 5, total: 5, requires_shipping: false },
        ],
      }));
      await pollMedusaAccount(db, accountId);
      const mixedId = await orderIdOf('order_mixed');
      await db.query('delete from medusa_stock_changes');
      await markStoreOrderStep({ orderId: mixedId, step: 'ready' }, { db });
      await deliver();
      const bodies = callsTo(/^\/admin\/orders\/order_mixed\/fulfillments$/).map((call) => call.body);
      assert.deepEqual(bodies, [
        { items: [{ id: 'mix_std', quantity: 1 }], shipping_option_id: 'so_ship' },
        { items: [{ id: 'mix_big', quantity: 1 }], shipping_option_id: 'so_big' },
        { items: [{ id: 'mix_card', quantity: 1 }] },
      ]);
      assert.equal(state.orders.get('order_mixed').fulfillments.length, 3);
      // Tras el fulfillment se vuelve a anotar el SKU para el espejo de stock.
      const queued = (await db.query('select product_id from medusa_stock_changes where channel_account_id=$1', [accountId])).rows;
      assert.deepEqual(queued.map((row) => Number(row.product_id)), [Number(product.id)]);
    });

    await t.test('kit: un fulfillment parcial no se toma como completo', async () => {
      state.orders.set('order_kit', medusaOrder('order_kit', 112, {
        total: 134.8,
        items: [{
          id: 'kit_li', product_title: 'Pack', variant_sku: 'KIT-1', quantity: 2, unit_price: 59.9, total: 119.8, requires_shipping: true,
          kit: [{ inventory_item_id: 'iitem_k1', required_quantity: 1 }, { inventory_item_id: 'iitem_k2', required_quantity: 2 }],
        }],
      }));
      await pollMedusaAccount(db, accountId);
      // Alguien despachó 1 de 2 desde la tienda.
      state.orders.get('order_kit').fulfillments.push({ id: 'ful_kit_manual', items: [
        { line_item_id: 'kit_li', inventory_item_id: 'iitem_k1', kit_index: 0, required_quantity: 1, quantity: 1 },
        { line_item_id: 'kit_li', inventory_item_id: 'iitem_k2', kit_index: 1, required_quantity: 2, quantity: 2 },
      ] });
      await markStoreOrderStep({ orderId: await orderIdOf('order_kit'), step: 'ready' }, { db });
      await deliver();
      assert.deepEqual(callsTo(/^\/admin\/orders\/order_kit\/fulfillments$/).map((call) => call.body), [{ items: [{ id: 'kit_li', quantity: 1 }] }]);
    });

    await t.test('lock por pedido: con otra entrega en curso se reprograma sin gastar intentos', async () => {
      state.orders.set('order_lock', medusaOrder('order_lock', 113));
      await pollMedusaAccount(db, accountId);
      const lockId = await orderIdOf('order_lock');
      const holder = await db.connect();
      try {
        await holder.query('select pg_advisory_lock(hashtextextended($1, 0))', [`medusa-order:${lockId}`]);
        await markStoreOrderStep({ orderId: lockId, step: 'ready' }, { db });
        await deliver();
        const delivery = (await db.query(
          `select d.status, d.attempts, d.next_attempt_at > now() as later from integration_deliveries d
           join integration_events e on e.id=d.event_id where e.order_id=$1 and e.type='order.ready'`,
          [lockId],
        )).rows[0];
        assert.deepEqual([delivery.status, delivery.attempts, delivery.later], ['pending', 0, true]);
        assert.equal(callsTo(/^\/admin\/orders\/order_lock\/fulfillments$/).length, 0);
      } finally {
        await holder.query('select pg_advisory_unlock(hashtextextended($1, 0))', [`medusa-order:${lockId}`]);
        holder.release();
      }
      await db.query(`update integration_deliveries set next_attempt_at=now() where status='pending'`);
      await deliver();
      assert.equal(callsTo(/^\/admin\/orders\/order_lock\/fulfillments$/).length, 1);
    });

    await t.test('reembolso total sin cancelar: payment_status refunded y aviso, sin cancelar', async () => {
      state.orders.set('order_refund', medusaOrder('order_refund', 114));
      await pollMedusaAccount(db, accountId);
      const order = state.orders.get('order_refund');
      order.payment_status = 'refunded';
      order.updated_at = new Date(Date.now() + 4000).toISOString();
      const result = await pollMedusaAccount(db, accountId);
      assert.equal(result.refunded, 1);
      const row = (await db.query('select order_status, payment_status, metadata from orders where id=$1', [await orderIdOf('order_refund')])).rows[0];
      assert.equal(row.payment_status, 'refunded');
      assert.notEqual(row.order_status, 'cancelled');
      assert.equal(row.metadata.medusaManualFulfillment.status, 'refunded');
      assert.equal((await pollMedusaAccount(db, accountId)).refunded, 0);
      // El pedido cancelado antes en la tienda (y reembolsado) queda refunded.
      const cancelled = (await db.query('select payment_status from orders where id=$1', [cancelId])).rows[0];
      assert.equal(cancelled.payment_status, 'refunded');
    });

    await t.test('comprobantes: lo entregado sin orderDocuments se reenvía cuando la tienda anuncia la capacidad', async () => {
      state.capabilities = { orderConfirm: 1 };
      await accounts.testMedusaStore(db, company.id, accountId);
      state.orders.set('order_docs_late', medusaOrder('order_docs_late', 115));
      await pollMedusaAccount(db, accountId);
      const docsOrderId = await orderIdOf('order_docs_late');
      const refs = (await db.query('select branch_id, client_id from boletas where id=$1', [boletaId])).rows[0];
      const lateBoleta = Number((await db.query(
        `insert into boletas (company_id, branch_id, client_id, serie, correlativo, numero_completo, fecha_emision, detalles,
           estado_sunat, mto_imp_venta, order_number)
         values ($1, $2, $3, 'B001', '8', 'B001-8', '2026-11-30', '[]', 'ACEPTADO', '134.8', '#115') returning id`,
        [company.id, refs.branch_id, refs.client_id],
      )).rows[0].id);
      await reconcileOrderDocuments(db, docsOrderId);
      await deliver();
      const key = `order_docs_late/zentofact:boleta:${lateBoleta}`;
      assert.equal(state.documents.has(key), false);
      const noted = (await db.query(
        `select d.status, d.last_error from integration_deliveries d join integration_events e on e.id=d.event_id
         where e.order_id=$1 and e.type='document.accepted'`,
        [docsOrderId],
      )).rows[0];
      assert.deepEqual([noted.status, noted.last_error], ['delivered', 'la tienda no anuncia orderDocuments']);
      state.capabilities = { orderDocuments: 1, orderConfirm: 1 };
      await accounts.testMedusaStore(db, company.id, accountId);
      await deliver();
      assert.equal(state.documents.get(key)?.status, 'accepted');
    });

    await t.test('lectura paginada por clave: muchos pedidos con el mismo updated_at entran todos', async () => {
      const stamp = new Date(Date.now() + 5000).toISOString();
      const later = new Date(Date.now() + 6000).toISOString();
      for (let i = 0; i < 110; i += 1) {
        state.orders.set(`order_bulk_${i}`, medusaOrder(`order_bulk_${i}`, 1000 + i, {
          updated_at: i < 60 ? stamp : later,
          items: [{ id: `bulk_${i}_li`, product_title: 'Varios', variant_sku: 'NO-EN-ZF', quantity: 1, unit_price: 119.8, total: 119.8, requires_shipping: true }],
        }));
      }
      await pollMedusaAccount(db, accountId);
      const n = (await db.query(`select count(*)::int as n from orders where channel_account_id=$1 and external_order_id like 'order_bulk_%'`, [accountId])).rows[0].n;
      assert.equal(n, 110);
      const cursor = (await db.query('select updated_cursor from medusa_sync_state where channel_account_id=$1', [accountId])).rows[0].updated_cursor;
      assert.equal(new Date(cursor).toISOString(), later);
    });

    await t.test('401 desactiva el endpoint; una clave nueva lo reactiva y reenvía (también lo ocurrido mientras)', async () => {
      state.orders.set('order_late', medusaOrder('order_late', 106));
      state.orders.set('order_meanwhile', medusaOrder('order_meanwhile', 108));
      await pollMedusaAccount(db, accountId);
      const lateId = Number((await db.query(`select id from orders where channel_account_id=$1 and external_order_id='order_late'`, [accountId])).rows[0].id);
      const meanwhileId = await orderIdOf('order_meanwhile');
      await deliver();
      state.key = 'sk_rotated_key_987654';
      await markStoreOrderStep({ orderId: lateId, step: 'ready' }, { db });
      await deliver();
      // Con el endpoint desactivado, el evento nuevo no tiene entrega.
      await markStoreOrderStep({ orderId: meanwhileId, step: 'ready' }, { db });
      const orphan = (await db.query(
        `select count(d.id)::int as n from integration_events e left join integration_deliveries d on d.event_id=e.id
         where e.order_id=$1 and e.type='order.ready'`,
        [meanwhileId],
      )).rows[0];
      assert.equal(orphan.n, 0);
      const endpoint = (await db.query('select active, disabled_reason from integration_endpoints where channel_account_id=$1', [accountId])).rows[0];
      assert.equal(endpoint.active, false);
      assert.match(endpoint.disabled_reason, /401/);
      const delivery = (await db.query(
        `select d.status, d.last_status_code from integration_deliveries d join integration_events e on e.id=d.event_id
         where e.order_id=$1 and e.type='order.ready'`,
        [lateId],
      )).rows[0];
      assert.equal(delivery.status, 'disabled');
      assert.equal(delivery.last_status_code, 401);
      const listed = await accounts.listMedusaStores(db, company.id);
      assert.equal(listed.stores[0].connected, false);
      assert.ok(listed.stores[0].deliveryErrors.length >= 1);
      // Polling se omite con el endpoint desactivado.
      assert.deepEqual(await pollMedusaStores({ db }), {});

      await assert.rejects(accounts.updateMedusaStore(db, company.id, accountId, { backendUrl: 'http://localhost:1' }), /vuelve a ingresar la clave/);
      const { store } = await accounts.updateMedusaStore(db, company.id, accountId, { apiKey: 'sk_rotated_key_987654' });
      assert.equal(store.connected, true);
      assert.equal(store.keyHint, 'sk_…7654');
      await deliver();
      assert.equal(callsTo(/^\/admin\/orders\/order_late\/fulfillments$/).length, 1);
      assert.equal(callsTo(/^\/admin\/orders\/order_meanwhile\/fulfillments$/).length, 1);
    });

    await t.test('volver a conectar una tienda desconectada converge los pedidos avanzados mientras tanto', async () => {
      state.orders.set('order_offline', medusaOrder('order_offline', 109));
      await pollMedusaAccount(db, accountId);
      const offlineId = await orderIdOf('order_offline');
      await deliver();
      await accounts.disconnectMedusaStore(db, company.id, accountId);
      await markStoreOrderStep({ orderId: offlineId, step: 'ready' }, { db });
      await deliver();
      assert.equal(callsTo(/^\/admin\/orders\/order_offline\/fulfillments$/).length, 0);
      const { store } = await accounts.connectMedusaStore(db, company.id, { backendUrl, apiKey: 'sk_rotated_key_987654', stockLocationId: 'sloc_1' });
      assert.equal(store.connected, true);
      await deliver();
      assert.equal(callsTo(/^\/admin\/orders\/order_offline\/fulfillments$/).length, 1);
    });

    await t.test('400 de la tienda marca la entrega como fallida sin reintentos', async () => {
      state.orders.set('order_bad', medusaOrder('order_bad', 107));
      await pollMedusaAccount(db, accountId);
      const badId = Number((await db.query(`select id from orders where channel_account_id=$1 and external_order_id='order_bad'`, [accountId])).rows[0].id);
      state.failures.push({
        method: 'POST',
        pattern: /^\/admin\/orders\/order_bad\/fulfillments$/,
        status: 400,
        body: { type: 'not_allowed', message: 'No stock reservation found for item' },
      });
      await markStoreOrderStep({ orderId: badId, step: 'ready' }, { db });
      await deliver();
      const delivery = (await db.query(
        `select d.status, d.last_error from integration_deliveries d join integration_events e on e.id=d.event_id
         where e.order_id=$1 and e.type='order.ready'`,
        [badId],
      )).rows[0];
      assert.equal(delivery.status, 'failed');
      assert.match(delivery.last_error, /No stock reservation/);
    });

    await t.test('provision --webhook-url no desactiva la conexión Medusa ni mueve sus entregas', async () => {
      const { provisionIntegration } = await import('../integration/provision.js');
      await provisionIntegration(db, { accountId, webhookUrl: 'https://hooks.example.com/zf', env: 'test' });
      const endpoints = (await db.query(
        'select transport, active from integration_endpoints where channel_account_id=$1 order by id', [accountId],
      )).rows;
      assert.deepEqual(endpoints.map((row) => [row.transport, row.active]), [['medusa', true], ['webhook', true]]);
      await db.query(`update integration_endpoints set active=false where channel_account_id=$1 and transport='webhook'`, [accountId]);
    });

    await t.test('publicaciones Medusa: sync, asociar, switch de publicación y stock por la asociación', async () => {
      const { syncMedusaListingsAccount } = await import('./listings.js');
      const { updateMarketplacePublication } = await import('../catalog/marketplace-publication.js');
      const listingService = await import('../catalog/listing-service.js');
      const { listLiveAssociationCandidates } = await import('../catalog/association-candidate-service.js');
      const listingOf = async (sku) => (await db.query(
        `select * from product_listings where channel_code='medusa' and company_id=$1 and seller_sku=$2`, [company.id, sku],
      )).rows[0];

      // prod_abc (SKU = main_sku ABC-1) y prod_assoc (SKU de la tienda distinto del main_sku de Zentofact).
      Object.assign(state.products[0], {
        title: 'Polo', handle: 'polo', status: 'published',
        variants: [{ id: 'variant_abc', sku: 'ABC-1', title: 'Default', prices: [{ amount: 59.9, currency_code: 'pen' }] }],
      });
      state.products[0].metadata = { ...state.products[0].metadata, sold_out_draft: true };
      state.products.push({
        id: 'prod_assoc', title: 'Taza', handle: 'taza', status: 'published', metadata: {},
        variants: [
          { id: 'variant_assoc', sku: 'LIMBO-ASSOC', title: 'Roja', prices: [{ amount: 25, currency_code: 'pen' }] },
          { id: 'variant_assoc_2', sku: 'LIMBO-ASSOC-2', title: 'Azul', prices: [] },
        ],
      });
      state.inventoryItems.push({ id: 'iitem_assoc', sku: 'LIMBO-ASSOC', location_levels: [{ location_id: 'sloc_1', stocked_quantity: 0, reserved_quantity: 0 }] });
      const assoc = (await db.query(`insert into products (main_sku, name) values ('ZF-ASSOC', 'Taza roja') returning id`)).rows[0];
      await db.query('insert into product_inventory (product_id, quantity_on_hand) values ($1, 4)', [assoc.id]);

      // Stock activo y conciliado antes de asociar: LIMBO-ASSOC aún no es de Zentofact.
      await accounts.updateMedusaStore(db, company.id, accountId, { stockSync: 'on' });
      assert.equal((await syncMedusaStockAccount(db, accountId, { forceReconcile: true })).reconciled, true);
      assert.equal(state.inventoryItems.find((item) => item.id === 'iitem_assoc').location_levels[0].stocked_quantity, 0);

      const sync = await syncMedusaListingsAccount(db, accountId, { force: true });
      assert.equal(sync.created, 1);
      assert.equal(sync.unmatched, 3); // LIMBO-ASSOC, LIMBO-ASSOC-2 y NO-EN-ZF
      const abc = await listingOf('ABC-1');
      assert.equal(Number(abc.product_id), Number(product.id));
      assert.equal(Number(abc.channel_account_id), accountId);
      assert.equal(abc.shop_sku, 'variant_abc');
      assert.equal(abc.external_product_id, 'prod_abc');
      assert.equal(abc.title, 'Polo');
      assert.equal(abc.status, 'active');
      assert.equal(abc.metadata.source, 'medusa');
      assert.equal(abc.metadata.storeName, 'Limbo');
      assert.equal(abc.metadata.isPublished, true);
      assert.equal(abc.metadata.soldOutDraft, true);
      assert.equal(abc.metadata.price, 59.9);
      assert.equal(abc.metadata.url, `${backendUrl}/producto/polo`);
      assert.ok((await db.query('select last_listings_sync_at from medusa_sync_state where channel_account_id=$1', [accountId])).rows[0].last_listings_sync_at);
      // Al día: no vuelve a leer la tienda antes de 10 min.
      assert.deepEqual(await syncMedusaListingsAccount(db, accountId), { skipped: 'al día' });

      // Asociar: la variante sin main_sku aparece como candidata con su tienda.
      const candidates = await listLiveAssociationCandidates(
        { productId: assoc.id, channelCode: 'medusa' },
        { db, listCompanies: async () => [{ id: company.id, activo: true, nombre: 'LIMBO' }], cache: new Map() },
      );
      const candidate = candidates.candidates.find((entry) => entry.sellerSku === 'LIMBO-ASSOC');
      assert.ok(candidate);
      assert.equal(candidate.channelAccountId, accountId);
      assert.equal(candidate.externalProductId, 'prod_assoc');
      assert.equal(candidate.title, 'Taza · Roja');
      assert.equal(candidates.candidates.some((entry) => entry.sellerSku === 'ABC-1'), false);
      await assert.rejects(
        listingService.linkListingsBatch({ productId: assoc.id, listings: [{ ...candidate, channelAccountId: null }] }),
        /channelAccountId/,
      );
      const linked = await listingService.linkListingsBatch({ productId: assoc.id, listings: [candidate] });
      assert.equal(linked.listings[0].channelAccountId, accountId);

      // Stock: el SKU de la tienda se resuelve por la publicación (seller_sku ≠ main_sku).
      const queued = (await db.query('select product_id from medusa_stock_changes where channel_account_id=$1', [accountId])).rows;
      assert.equal(queued.some((row) => Number(row.product_id) === Number(assoc.id)), true);
      const incremental = await syncMedusaStockAccount(db, accountId);
      assert.equal(incremental.reconciled, undefined);
      const level = state.inventoryItems.find((item) => item.id === 'iitem_assoc').location_levels[0];
      assert.equal(level.stocked_quantity, 4);

      // Switch: borrador en la tienda, sin el flag de Falabella y sin job.
      const off = await updateMarketplacePublication(abc.id, { visible: false }, { db, enabled: false });
      assert.deepEqual(off, { queued: false, applied: true, status: 'draft', listingIds: [Number(abc.id)] });
      assert.equal(state.products[0].status, 'draft');
      assert.ok(!state.products[0].metadata.sold_out_draft);
      assert.equal(state.products[0].metadata.shipping_type, '');
      let row = await listingOf('ABC-1');
      assert.equal(row.status, 'inactive');
      assert.equal(row.metadata.isPublished, false);
      assert.equal(row.metadata.isSellable, false);
      assert.equal(row.metadata.soldOutDraft, false);
      assert.equal(row.metadata.marketplaceStatus, 'draft');
      const on = await updateMarketplacePublication(abc.id, { visible: true }, { db, enabled: false });
      assert.equal(on.status, 'published');
      assert.equal(state.products[0].status, 'published');
      row = await listingOf('ABC-1');
      assert.equal(row.status, 'active');
      assert.equal(row.metadata.isPublished, true);
      await assert.rejects(
        updateMarketplacePublication(abc.id, { visible: 'no' }, { db }),
        /visible/,
      );

      // Pedido de la tienda con el SKU asociado: la línea descuenta del producto asociado.
      state.orders.set('order_assoc', medusaOrder('order_assoc', 130, {
        total: 40,
        items: [{ id: 'assoc_li', product_title: 'Taza', variant_title: 'Roja', variant_sku: 'LIMBO-ASSOC', quantity: 1, unit_price: 25, total: 25,
          requires_shipping: true, variant: { product: { shipping_profile: { id: 'sp_default' } } } }],
      }));
      await pollMedusaAccount(db, accountId);
      const line = (await db.query(
        `select oi.product_id from order_items oi join orders o on o.id=oi.order_id
         where o.channel_account_id=$1 and o.external_order_id='order_assoc'`,
        [accountId],
      )).rows[0];
      assert.equal(Number(line.product_id), Number(assoc.id));
      const reserved = (await db.query('select quantity_reserved from product_inventory where product_id=$1', [assoc.id])).rows[0];
      assert.equal(Number(reserved.quantity_reserved), 1);

      // Desasociar se respeta; una variante que sale de la tienda queda inactiva.
      await listingService.unlinkListing(abc.id);
      state.products.splice(state.products.findIndex((entry) => entry.id === 'prod_assoc'), 1);
      const again = await syncMedusaListingsAccount(db, accountId, { force: true });
      assert.equal(again.unlinked, 1);
      assert.equal(again.deactivated, 1);
      assert.equal((await listingOf('ABC-1')).status, 'unlinked');
      const gone = await listingOf('LIMBO-ASSOC');
      assert.equal(gone.status, 'inactive');
      assert.equal(gone.metadata.isPublished, false);
      assert.equal(gone.metadata.marketplaceStatus, 'not_found');
    });

    await t.test('desconectar: la cuenta queda inactiva', async () => {
      const { store } = await accounts.disconnectMedusaStore(db, company.id, accountId);
      assert.equal(store.active, false);
      assert.equal(store.stockSync, 'paused');
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await db.end().catch(() => {});
    await admin.query(`drop schema if exists ${schema} cascade`).catch(() => {});
    await admin.end();
  }
});
