import assert from 'node:assert/strict';
import test from 'node:test';
import { recoverInterruptedOrderSyncRuns, syncOrderAccount, syncOrders, syncRipleyPages } from './order-sync.js';

for (const scenario of [
  { name: 'no avanza el cursor cuando otro proceso ocupa el seller', response: { status: 'already_running' }, status: 'already_running', cursor: '2026-09-06T22:40:00Z' },
  { name: 'avanza el cursor si la consulta termina sin pedidos', response: { status: 'success', received: 0 }, status: 'success', cursor: '2026-09-06T22:51:00.000Z' },
  { name: 'conserva el cursor si un pedido falla', response: { status: 'partial', received: 2, upserted: 1, failed: 1 }, status: 'partial', cursor: '2026-09-06T22:40:00Z' },
]) {
test(`una cuenta Falabella ${scenario.name}`, async () => {
  let cursor = '2026-09-06T22:40:00Z';
  const db = {
    async query(sql, params = []) {
      if (sql.includes('pg_try_advisory_lock')) return { rows: [{ locked: true }] };
      if (sql.includes('select a.id as channel_account_id')) return { rows: [{
        channel_account_id: 7, company_id: 1, channel_code: 'falabella',
        active: true, company_active: true, auto_create_orders: true,
        nombre_comercial: 'LIMBO', falabella_api_user_id: 'seller', falabella_api_key: 'test',
      }] };
      if (sql.includes('select * from order_sync_state')) return { rows: [{ cursor_updated_at: cursor }] };
      if (sql.includes('insert into order_sync_runs')) return { rows: [{ id: 9 }] };
      if (sql.includes('cursor_updated_at=case') && params[1] === 'success') cursor = params[3];
      return { rows: [], rowCount: 0 };
    },
    release() {},
  };
  const result = await syncOrderAccount(7, { now: '2026-09-06T22:52:00Z' }, {
    pool: { connect: async () => db },
    syncFalabellaOrders: async () => scenario.response,
  });
  assert.equal(cursor, scenario.cursor);
  assert.equal(result.status, scenario.status);
  assert.equal(result.companyName, 'LIMBO');
});
}

test('si Falabella está ocupada no deja last_error ni retrasa el próximo intento', async () => {
  const writes = [];
  const db = {
    async query(sql, params = []) {
      writes.push({ sql, params });
      if (sql.includes('pg_try_advisory_lock')) return { rows: [{ locked: true }] };
      if (sql.includes('select a.id as channel_account_id')) return { rows: [{
        channel_account_id: 7, company_id: 1, channel_code: 'falabella',
        active: true, company_active: true, auto_create_orders: true,
        nombre_comercial: 'BEAUTY HOMEHOLD', falabella_api_user_id: 'seller', falabella_api_key: 'test',
      }] };
      if (sql.includes('select * from order_sync_state')) {
        return { rows: [{ cursor_updated_at: '2026-09-06T22:40:00Z', status: 'success', last_attempt_at: '2026-09-06T22:30:00Z' }] };
      }
      if (sql.includes('insert into order_sync_runs')) return { rows: [{ id: 9 }] };
      return { rows: [], rowCount: 0 };
    },
    release() {},
  };
  const result = await syncOrderAccount(7, { now: '2026-09-06T22:52:00Z' }, {
    pool: { connect: async () => db },
    syncFalabellaOrders: async () => ({ status: 'already_running' }),
  });
  assert.equal(result.status, 'already_running');
  assert.equal(result.companyName, 'BEAUTY HOMEHOLD');
  const stateWrite = writes.find((write) => write.sql.includes('last_attempt_at=$3'));
  assert.ok(stateWrite);
  assert.equal(stateWrite.params[1], 'success');
  assert.equal(stateWrite.params[2], '2026-09-06T22:30:00Z');
  assert.equal(writes.some((write) => write.sql.includes('last_error=$2')), false);
});

test('Ripley aísla el pedido fallido y continúa la página', async () => {
  const transactions = [];
  const db = {
    async query(sql) {
      transactions.push(sql);
      return { rows: [] };
    },
  };
  const ingested = [];
  const result = await syncRipleyPages(db, {
    channelAccountId: 12,
    companyId: 4,
    channelCode: 'ripley',
    displayName: 'Seller Ripley',
  }, {
    from: '2026-08-17T05:00:00.000Z',
    to: '2026-08-21T18:29:00.000Z',
  }, 99, {
    ripleyClient: {
      listOrders: async () => ({
        orders: [
          { orderId: 'OK-1', updatedAt: '2026-08-21T10:00:00Z' },
          { orderId: 'FAIL-2', updatedAt: '2026-08-21T11:00:00Z' },
          { orderId: 'OK-3', updatedAt: '2026-08-21T12:00:00Z' },
        ],
        totalCount: 3,
        max: 100,
      }),
    },
    ingestRipleyOrder: async ({ normalized, remapFromProvider }) => {
      if (normalized.orderId === 'FAIL-2') throw new Error('línea inválida');
      ingested.push({ orderId: normalized.orderId, remapFromProvider });
      return { order: { id: ingested.length } };
    },
  });

  assert.deepEqual(ingested, [
    { orderId: 'OK-1', remapFromProvider: false },
    { orderId: 'OK-3', remapFromProvider: false },
  ]);
  assert.deepEqual({
    pages: result.pages,
    received: result.received,
    upserted: result.upserted,
    failed: result.failed,
  }, { pages: 1, received: 3, upserted: 2, failed: 1 });
  assert.equal(typeof result.lastLogId, 'string');
  assert.equal(transactions.filter((sql) => sql === 'begin').length, 3);
  assert.equal(transactions.filter((sql) => sql === 'commit').length, 2);
  assert.equal(transactions.filter((sql) => sql === 'rollback').length, 1);
});

test('Sincronizar usa ST11 para separar confirmados de pendientes de Ripley', async () => {
  const ingested = [];
  await syncRipleyPages({
    async query(sql) {
      if (sql.includes('select external_order_id')) {
        return { rows: [
          { external_order_id: '7942121801-A' },
          { external_order_id: '7942151801-A' },
          { external_order_id: '7942236901-A' },
          { external_order_id: '7942310501-A' },
        ] };
      }
      return { rows: [] };
    },
  }, {
    channelAccountId: 12,
    companyId: 4,
    channelCode: 'ripley',
    displayName: 'LIMBO',
  }, {
    from: '2026-09-12T05:00:00.000Z',
    to: '2026-09-13T04:59:59.999Z',
  }, 102, {
    ripleyClient: {
      listOrders: async (options) => options.orderIds
        ? ({
          orders: options.orderIds.map((orderId, index) => ({
            orderId,
            updatedAt: `2026-09-12T10:0${index}:00Z`,
          })),
          totalCount: options.orderIds.length,
          max: 100,
        })
        : ({ orders: [], totalCount: 0, max: 100 }),
      listAllShipments: async () => ([
        { orderId: '7942121801-A', status: 'READY_FOR_PICK_UP', updatedAt: '2026-09-12T11:00:00Z' },
        { orderId: '7942151801-A', status: 'READY_FOR_PICK_UP', updatedAt: '2026-09-12T11:01:00Z' },
        { orderId: '7942236901-A', status: 'SHIPPING', updatedAt: '2026-09-12T11:02:00Z' },
        { orderId: '7942310501-A', status: 'SHIPPING', updatedAt: '2026-09-12T11:03:00Z' },
      ]),
      listAllPicklists: async () => { throw new Error('PL11 no debe consultarse para Ripley Perú.'); },
    },
    ingestRipleyOrder: async ({ normalized, shipmentStatus, eventId }) => {
      ingested.push({ orderId: normalized.orderId, shipmentStatus, eventId });
      return { order: { id: ingested.length } };
    },
  });

  assert.deepEqual(ingested, [
    { orderId: '7942121801-A', shipmentStatus: 'READY_FOR_PICK_UP', eventId: 'ripley:7942121801-A:2026-09-12T10:00:00Z:shipment:2026-09-12T11:00:00Z' },
    { orderId: '7942151801-A', shipmentStatus: 'READY_FOR_PICK_UP', eventId: 'ripley:7942151801-A:2026-09-12T10:01:00Z:shipment:2026-09-12T11:01:00Z' },
    { orderId: '7942236901-A', shipmentStatus: 'SHIPPING', eventId: 'ripley:7942236901-A:2026-09-12T10:02:00Z:shipment:2026-09-12T11:02:00Z' },
    { orderId: '7942310501-A', shipmentStatus: 'SHIPPING', eventId: 'ripley:7942310501-A:2026-09-12T10:03:00Z:shipment:2026-09-12T11:03:00Z' },
  ]);
});

test('Ripley conserva la cabecera sin items y deja la ventana pendiente de reintento', async () => {
  const transactions = [];
  const db = {
    async query(sql) {
      transactions.push(sql);
      return { rows: [] };
    },
  };
  const result = await syncRipleyPages(db, {
    channelAccountId: 12,
    companyId: 4,
    channelCode: 'ripley',
    displayName: 'Seller Ripley',
  }, {
    from: '2026-08-17T05:00:00.000Z',
    to: '2026-08-21T18:29:00.000Z',
  }, 100, {
    ripleyClient: {
      listOrders: async () => ({
        orders: [{ orderId: 'PENDING-1', updatedAt: '2026-08-21T12:00:00Z' }],
        totalCount: 1,
        max: 100,
      }),
    },
    ingestRipleyOrder: async () => ({
      order: { id: 501 },
      itemsPending: true,
      itemsError: 'Ripley no devolvió order_lines para el pedido.',
    }),
  });

  assert.equal(result.upserted, 1);
  assert.equal(result.failed, 1);
  assert.equal(typeof result.lastLogId, 'string');
  assert.equal(transactions.filter((sql) => sql === 'commit').length, 1);
  assert.equal(transactions.filter((sql) => sql === 'rollback').length, 0);
});

test('el backfill pide a Ripley remapear el estado desde Mirakl', async () => {
  const remaps = [];
  await syncRipleyPages({
    async query() { return { rows: [] }; },
  }, {
    channelAccountId: 12,
    companyId: 4,
    channelCode: 'ripley',
    displayName: 'Seller Ripley',
  }, {
    from: '2026-09-01T05:00:00.000Z',
    to: '2026-09-08T04:59:59.999Z',
    creationRange: true,
    remapFromProvider: true,
  }, 101, {
    ripleyClient: {
      listOrders: async () => ({
        orders: [{
          orderId: 'R-SEP',
          createdAt: '2026-09-02T12:00:00Z',
          updatedAt: '2026-09-02T12:00:00Z',
        }],
        totalCount: 1,
        max: 100,
      }),
    },
    ingestRipleyOrder: async (input) => {
      remaps.push(input.remapFromProvider);
      return { order: { id: 1 } };
    },
  });
  assert.deepEqual(remaps, [true]);
});

test('Ripley reubica listos persistidos aunque Mirakl no los vuelva a mandar', async () => {
  const remapped = [];
  const db = {
    async query(sql) {
      if (sql.includes('pg_try_advisory_lock')) return { rows: [{ locked: true }] };
      if (sql.includes('select a.id as channel_account_id')) return { rows: [{
        channel_account_id: 12, company_id: 4, channel_code: 'ripley',
        active: true, company_active: true, auto_create_orders: true,
        ripley_api_key: 'test',
      }] };
      if (sql.includes('select * from order_sync_state')) return { rows: [{ cursor_updated_at: '2026-09-07T12:00:00Z' }] };
      if (sql.includes('insert into order_sync_runs')) return { rows: [{ id: 22 }] };
      return { rows: [], rowCount: 0 };
    },
    release() {},
  };
  await syncOrderAccount(12, { now: '2026-09-07T18:00:00.000Z' }, {
    pool: { connect: async () => db },
    loadOrderSyncSettings: async () => ({ intervalMinutes: 15, lookbackDays: 5 }),
    getCompany: async () => ({ id: 4 }),
    remapPersistedRipleyReadyOrders: async (_db, accountId) => {
      remapped.push(accountId);
      return { updated: 2 };
    },
    ripleyClient: {
      listOrders: async () => ({ orders: [], totalCount: 0, max: 100 }),
    },
  });
  assert.deepEqual(remapped, [12]);
});

for (const cursor of ['2026-09-07T12:00:00Z', '2026-09-07T18:20:00Z']) {
test(`Ripley no consulta SVC con cursor ${cursor}`, async () => {
  const logistics = [];
  const db = {
    async query(sql) {
      if (sql.includes('pg_try_advisory_lock')) return { rows: [{ locked: true }] };
      if (sql.includes('select a.id as channel_account_id')) return { rows: [{
        channel_account_id: 12, company_id: 4, channel_code: 'ripley',
        active: true, company_active: true, auto_create_orders: true,
        ripley_api_key: 'test',
      }] };
      if (sql.includes('select * from order_sync_state')) return { rows: [{ cursor_updated_at: cursor }] };
      if (sql.includes('insert into order_sync_runs')) return { rows: [{ id: 22 }] };
      return { rows: [], rowCount: 0 };
    },
    release() {},
  };
  const result = await syncOrderAccount(12, { now: '2026-09-07T18:00:00.000Z' }, {
    pool: { connect: async () => db },
    loadOrderSyncSettings: async () => ({ intervalMinutes: 15, lookbackDays: 5 }),
    getCompany: async (companyId) => ({
      id: companyId,
      ripleySvcUsername: 'limbo',
      ripleySvcPassword: 'clave',
    }),
    remapPersistedRipleyReadyOrders: async () => ({ updated: 0 }),
    ripleyClient: {
      listOrders: async () => ({ orders: [], totalCount: 0, max: 100 }),
    },
    syncLogistics: async (company) => {
      logistics.push(company.id);
      return { received: 2, matched: 2 };
    },
  });
  assert.deepEqual(logistics, []);
  assert.equal(result.status, 'success');
  assert.equal(result.logistics, null);
});

}

test('Falabella sigue reconciliando si la ventana incremental ya está al día', async () => {
  const called = [];
  const db = {
    async query(sql) {
      if (sql.includes('pg_try_advisory_lock')) return { rows: [{ locked: true }] };
      if (sql.includes('select a.id as channel_account_id')) return { rows: [{
        channel_account_id: 7, company_id: 1, channel_code: 'falabella',
        active: true, company_active: true, auto_create_orders: true,
        nombre_comercial: 'LIMBO', falabella_api_user_id: 'seller', falabella_api_key: 'test',
      }] };
      if (sql.includes('select * from order_sync_state')) return { rows: [{ cursor_updated_at: '2026-09-07T18:20:00.000Z' }] };
      if (sql.includes('insert into order_sync_runs')) return { rows: [{ id: 11 }] };
      return { rows: [], rowCount: 0 };
    },
    release() {},
  };
  const result = await syncOrderAccount(7, { now: '2026-09-07T18:00:00.000Z' }, {
    pool: { connect: async () => db },
    loadOrderSyncSettings: async () => ({ intervalMinutes: 15, lookbackDays: 5 }),
    syncFalabellaOrders: async (companyId, options) => {
      called.push({ companyId, options });
      return { status: 'success', skipped: 'already_current', received: 0, lastLogId: null };
    },
  });
  assert.deepEqual(called, [{ companyId: 1, options: { mode: 'incremental' } }]);
  assert.equal(result.status, 'success');
  assert.equal(result.skipped, 'already_current');
});

test('un backfill sin fechas usa la ventana compartida', async () => {
  const windows = [];
  const db = {
    async query(sql) {
      if (sql.includes('pg_try_advisory_lock')) return { rows: [{ locked: true }] };
      if (sql.includes('select a.id as channel_account_id')) return { rows: [{
        channel_account_id: 7, company_id: 1, channel_code: 'falabella',
        active: true, company_active: true, auto_create_orders: true,
        nombre_comercial: 'LIMBO', falabella_api_user_id: 'seller', falabella_api_key: 'test',
      }] };
      if (sql.includes('select * from order_sync_state')) return { rows: [{ cursor_updated_at: '2026-09-07T12:00:00Z' }] };
      if (sql.includes('insert into order_sync_runs')) return { rows: [{ id: 11 }] };
      return { rows: [], rowCount: 0 };
    },
    release() {},
  };
  await syncOrderAccount(7, { mode: 'backfill', now: '2026-09-07T18:00:00.000Z', lookbackDays: 7 }, {
    pool: { connect: async () => db },
    loadOrderSyncSettings: async () => ({ intervalMinutes: 15, lookbackDays: 5 }),
    syncFalabellaOrders: async (_companyId, options) => {
      windows.push(options);
      return { status: 'success', received: 0 };
    },
  });
  assert.deepEqual(windows, [{
    mode: 'range_created',
    from: '2026-09-01T05:00:00.000Z',
    to: '2026-09-08T04:59:59.999Z',
  }]);
});

test('Sincronizar cierra pedidos marketplace ya enviados antes de llamar al canal', async () => {
  const closed = [];
  const result = await syncOrders({}, {
    db: { async query() { return { rows: [] }; } },
    closeStaleMarketplaceFulfillment: async (db) => {
      closed.push(Boolean(db));
      return { falabella: 4, ripley: 1 };
    },
    loadOrderSyncSettings: async () => ({ intervalMinutes: 15, lookbackDays: 5 }),
    isRipleySyncEnabled: async () => true,
  });
  assert.deepEqual(closed, [true]);
  assert.deepEqual(result.results, []);
});

test('con Ripley apagado Sincronizar no tira de cuentas Ripley', async () => {
  const seen = [];
  const result = await syncOrders({ channelCodes: ['falabella', 'ripley'] }, {
    db: {
      async query(sql, params = []) {
        seen.push({ sql: String(sql).replace(/\s+/g, ' ').trim(), params });
        return { rows: [] };
      },
    },
    closeStaleMarketplaceFulfillment: async () => ({ falabella: 0, ripley: 0 }),
    loadOrderSyncSettings: async () => ({ intervalMinutes: 15, lookbackDays: 5 }),
    isRipleySyncEnabled: async () => false,
  });
  const accounts = seen.find((query) => query.sql.includes('from order_channel_accounts'));
  assert.ok(accounts);
  assert.equal(accounts.params.includes('ripley'), false);
  assert.equal(accounts.params.includes('falabella'), true);
  assert.deepEqual(result.results, []);
});

test('al retomar una cuenta cierra las ejecuciones que quedaron running', async () => {
  const queries = [];
  const result = await recoverInterruptedOrderSyncRuns(12, {
    async query(sql) {
      queries.push(sql);
      return { rowCount: 3, rows: [] };
    },
  });

  assert.equal(result.recovered, 3);
  assert.match(queries[0], /update order_sync_runs/i);
  assert.match(queries[1], /update order_sync_state/i);
});

function falabellaAccountDb(writes) {
  return {
    async query(sql, params = []) {
      if (sql.includes('pg_try_advisory_lock')) return { rows: [{ locked: true }] };
      if (sql.includes('select a.id as channel_account_id')) return { rows: [{
        channel_account_id: 7, company_id: 3, channel_code: 'falabella',
        active: true, company_active: true, auto_create_orders: true,
        nombre_comercial: 'MANTA RAYA', falabella_api_user_id: 'seller', falabella_api_key: 'test',
      }] };
      if (sql.includes('select * from order_sync_state')) return { rows: [{ cursor_updated_at: '2026-11-23T12:00:00Z' }] };
      if (sql.includes('insert into order_sync_runs')) return { rows: [{ id: 9 }] };
      if (sql.startsWith('update order_sync_state') && sql.includes('last_error_source')) writes.push({ sql, params });
      return { rows: [], rowCount: 0 };
    },
    release() {},
  };
}

test('una sincronización parcial guarda el último error real y que falló Falabella', async () => {
  const writes = [];
  const result = await syncOrderAccount(7, { now: '2026-11-23T13:12:55Z' }, {
    pool: { connect: async () => falabellaAccountDb(writes) },
    syncFalabellaOrders: async () => ({
      status: 'partial',
      received: 3,
      upserted: 2,
      failed: 1,
      lastLogId: 'log_35d2e55e4ec2',
      lastError: 'Falabella respondió HTTP 503 sin JSON válido en GetOrderItems: upstream connect error',
      lastErrorSource: 'falabella',
      failureSummary: { falabellaFailed: 1, zentofactFailed: 0 },
    }),
  });
  assert.equal(result.status, 'partial');
  assert.equal(result.errorSource, 'falabella');
  assert.match(result.error, /^1 pedido\(s\) fallaron; se reintentará la ventana\. Último error: Falabella respondió HTTP 503/);
  const [write] = writes;
  assert.match(write.params[4], /Último error: Falabella respondió HTTP 503/);
  assert.equal(write.params[10], 'falabella');
  assert.equal(write.params[5], 'log_35d2e55e4ec2');
});

test('un error lanzado por Falabella queda con origen falabella; uno propio, zentofact', async () => {
  for (const [thrown, expected] of [
    [Object.assign(new Error('Falabella no devolvió los pedidos. Falabella respondió HTTP 401 en GetOrders: E009 Access Denied'), { details: { source: 'falabella' } }), 'falabella'],
    [new TypeError("Cannot read properties of undefined (reading 'id')"), 'zentofact'],
  ]) {
    const writes = [];
    const originalError = console.error;
    console.error = () => {};
    let result;
    try {
      result = await syncOrderAccount(7, { now: '2026-11-23T13:12:55Z' }, {
        pool: { connect: async () => falabellaAccountDb(writes) },
        syncFalabellaOrders: async () => { throw thrown; },
      });
    } finally {
      console.error = originalError;
    }
    assert.equal(result.status, 'error');
    assert.equal(result.errorSource, expected);
    assert.equal(writes.at(-1).params[4], expected);
  }
});

for (const [label, now, expected] of [
  ['fuera de hora punta usa el intervalo base', '2026-12-03T20:00:00.000Z', 10],
  ['en hora punta (16:50 Lima) baja a 1 minuto', '2026-12-03T21:50:00.000Z', 1],
]) {
  test(`syncOrders due: ${label}`, async () => {
    const queries = [];
    const db = {
      async query(sql, params = []) {
        queries.push({ sql: String(sql), params });
        return { rows: [] };
      },
    };
    await syncOrders({ mode: 'incremental', due: true, channelCodes: ['falabella'] }, {
      db,
      now: () => new Date(now),
      closeStaleMarketplaceFulfillment: null,
      loadOrderSyncSettings: async () => ({ intervalMinutes: 10, lookbackDays: 5 }),
      isRipleySyncEnabled: async () => false,
      isMercadoLibreSyncEnabled: async () => false,
    });
    const eligible = queries.find((query) => query.sql.includes('state.last_attempt_at <='));
    assert.ok(eligible, 'consulta de cuentas vencidas');
    assert.ok(eligible.params.includes(expected));
    assert.match(eligible.sql, /interval '15 seconds'/);
  });
}
