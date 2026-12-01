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

/** Tienda Medusa falsa: estado en memoria y registro de llamadas. */
function createFakeMedusa() {
  const state = {
    key: API_KEY,
    capabilities: { orderDocuments: 1, orderConfirm: 1 },
    orders: new Map(),
    shippingOptions: {
      so_ship: { id: 'so_ship', service_zone: { fulfillment_set: { type: 'shipping' } } },
      so_pickup: { id: 'so_pickup', service_zone: { fulfillment_set: { type: 'pickup' } } },
    },
    inventoryItems: [],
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
    let match;
    if (req.method === 'GET' && path === '/admin/stores') return ok({ stores: [{ id: 'store_1', name: 'Limbo' }] });
    if (req.method === 'GET' && path === '/admin/stock-locations') {
      return ok({ stock_locations: [{ id: 'sloc_1', name: 'Almacén Lima' }, { id: 'sloc_2', name: 'Otro' }] });
    }
    if (req.method === 'GET' && path === '/admin/erp/capabilities') {
      return state.capabilities ? ok(state.capabilities) : send(res, 404, { message: 'Not found' });
    }
    if (req.method === 'GET' && path === '/admin/orders') {
      const offset = Number(url.searchParams.get('offset') || 0);
      const limit = Number(url.searchParams.get('limit') || 20);
      const all = [...state.orders.values()].filter((order) => !order.is_draft_order);
      return ok({ orders: structuredClone(all.slice(offset, offset + limit)), count: all.length, offset, limit });
    }
    if ((match = path.match(/^\/admin\/shipping-options\/([^/]+)$/)) && req.method === 'GET') {
      const option = state.shippingOptions[match[1]];
      return option ? ok({ shipping_option: option }) : send(res, 404, { message: 'not found' });
    }
    if ((match = path.match(/^\/admin\/orders\/([^/]+)(\/.*)?$/))) {
      const order = state.orders.get(match[1]);
      if (!order) return send(res, 404, { type: 'not_found', message: 'Order not found' });
      const rest = match[2] || '';
      if (req.method === 'GET' && !rest) return ok({ order: structuredClone(order) });
      if (req.method === 'POST' && rest === '/confirm') return ok({ order: { id: order.id } });
      if (req.method === 'POST' && rest === '/fulfillments') {
        state.seq += 1;
        order.fulfillments.push({
          id: `ful_${state.seq}`,
          items: body.items.map((item) => ({ line_item_id: item.id, quantity: item.quantity })),
        });
        return ok({ order: { id: order.id } });
      }
      let ful;
      if ((ful = rest.match(/^\/fulfillments\/([^/]+)\/shipments$/)) && req.method === 'POST') {
        order.fulfillments.find((entry) => entry.id === ful[1]).shipped_at = new Date().toISOString();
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
      return ok({ inventory_items: structuredClone(items.slice(offset, offset + limit)) });
    }
    if (req.method === 'GET' && path === '/admin/reservations') {
      const ids = url.searchParams.getAll('inventory_item_id[]');
      const location = url.searchParams.get('location_id');
      const offset = Number(url.searchParams.get('offset') || 0);
      const rows = state.reservations.filter((entry) => ids.includes(entry.inventory_item_id) && entry.location_id === location);
      return ok({ reservations: rows.slice(offset, offset + 100) });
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
      { id: `${id}_li1`, product_title: 'Polo', variant_title: 'Rojo', variant_sku: 'ABC-1', quantity: 2, unit_price: 59.9, total: 119.8 },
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
    const deliver = () => processDeliveries({ db, core: fakeCore, limit: 50 });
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
      const paused = await syncMedusaStockAccount(db, accountId);
      assert.equal(paused.skipped, 'stock en pausa');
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

    await t.test('401 desactiva el endpoint; una clave nueva lo reactiva y reenvía', async () => {
      state.orders.set('order_late', medusaOrder('order_late', 106));
      await pollMedusaAccount(db, accountId);
      const lateId = Number((await db.query(`select id from orders where channel_account_id=$1 and external_order_id='order_late'`, [accountId])).rows[0].id);
      await deliver();
      state.key = 'sk_rotated_key_987654';
      await markStoreOrderStep({ orderId: lateId, step: 'ready' }, { db });
      await deliver();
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
