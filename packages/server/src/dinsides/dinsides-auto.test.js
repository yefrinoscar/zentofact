import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AUTO_ACTOR,
  DinsidesError,
  autoCancelDinsidesShipments,
  autoCancelReason,
  autoCreateDinsidesShipments,
  createDinsidesShipmentOnArrival,
  setDinsidesOptions,
} from './service.js';
import { stepsForState } from './shipment.js';
import { courierTracking, trackingMetadataPatch } from '../medusa/push.js';
import { onStoreOrderCreated } from '../integration/store-orders.js';

const PROD = { RAILWAY_ENVIRONMENT_NAME: 'production' };
const LOCAL = {};
const SINCE = '2026-12-07T14:30:00.000Z';

function autoDb({ accounts = [{ company_id: 3, mode: 'live', auto_create_since: SINCE }], candidates = [], cancelled = [], autoById = {} } = {}) {
  const queries = [];
  return {
    queries,
    async query(sql, params = []) {
      queries.push({ sql, params });
      if (/from dinsides_accounts where active and auto_create/.test(sql)) return { rows: accounts };
      if (/from dinsides_accounts where active$/.test(sql.trim())) return { rows: accounts };
      if (/not \(o\.metadata \? 'dinsides'\)/.test(sql)) return { rows: candidates.map((id) => ({ id })) };
      if (/metadata->'dinsidesAuto' as auto/.test(sql)) return { rows: [{ auto: autoById[params[0]] || null }] };
      if (/metadata->'dinsides'->>'estado' = 'registrado'/.test(sql)) return { rows: cancelled.map((id) => ({ id })) };
      return { rows: [], rowCount: 1 };
    },
  };
}

const autoMarks = (db) => db.queries
  .filter((entry) => /'dinsidesAuto'/.test(entry.sql) && /update orders/.test(entry.sql))
  .map((entry) => [entry.params[0], JSON.parse(entry.params[1])]);

test('automático: crea el envío de cada pedido nuevo como «Dinsides automático» y lo marca final', async () => {
  const db = autoDb({ candidates: [10, 11] });
  const created = [];
  const summary = await autoCreateDinsidesShipments({
    db,
    env: PROD,
    now: () => new Date('2026-12-07T15:00:00Z'),
    create: async (input) => { created.push(input); return { shipment: { codigo: `K${input.orderId}` } }; },
  });
  assert.deepEqual(summary, { created: 2, skipped: 0, failed: 0 });
  assert.deepEqual(created.map((entry) => [entry.orderId, entry.actor]), [[10, AUTO_ACTOR], [11, AUTO_ACTOR]]);
  assert.deepEqual(autoMarks(db).map(([id, mark]) => [id, mark.final, mark.codigo, mark.intentos]), [[10, true, 'K10', 1], [11, true, 'K11', 1]]);
  const select = db.queries.find((entry) => /not \(o\.metadata \? 'dinsides'\)/.test(entry.sql));
  assert.equal(select.params[1], SINCE, 'solo pedidos que llegaron desde que se activó');
  assert.match(select.sql, /fulfillment_status in \('pending', 'preparing'\)/);
  assert.match(select.sql, /ch\.code='external'/);
  assert.match(select.sql, /not \(o\.metadata \? 'storeCancellationHoldAt'\)/);
});

test('automático: datos incompletos o fuera de la convención quedan para la bandeja sin reintentar', async () => {
  const db = autoDb({ candidates: [20, 21] });
  const summary = await autoCreateDinsidesShipments({
    db,
    env: PROD,
    create: async ({ orderId }) => {
      if (orderId === 20) throw new DinsidesError('Falta distrito para crear el envío.', 400, { code: 'DATOS_INCOMPLETOS', missing: ['distrito'] });
      throw new DinsidesError('Los productos del pedido son Express: salen con nuestra movilidad, no por Dinsides.', 409);
    },
  });
  assert.deepEqual(summary, { created: 0, skipped: 2, failed: 0 });
  const [[, incomplete], [, express]] = autoMarks(db);
  assert.equal(incomplete.final, true);
  assert.deepEqual(incomplete.faltan, ['distrito']);
  assert.match(incomplete.error, /distrito/);
  assert.equal(express.final, true);
});

test('automático: un error pasajero reintenta hasta 3 veces; la clave rechazada no gasta intentos', async () => {
  const transient = autoDb({ candidates: [30], autoById: { 30: { intentos: 1 } } });
  await autoCreateDinsidesShipments({ db: transient, env: PROD, create: async () => { throw new Error('timeout'); } });
  assert.deepEqual(autoMarks(transient).map(([, mark]) => [mark.intentos, mark.final]), [[2, false]]);
  const last = autoDb({ candidates: [30], autoById: { 30: { intentos: 2 } } });
  await autoCreateDinsidesShipments({ db: last, env: PROD, create: async () => { throw new Error('timeout'); } });
  assert.deepEqual(autoMarks(last).map(([, mark]) => [mark.intentos, mark.final]), [[3, true]]);

  const key = autoDb({ candidates: [31, 32] });
  const tried = [];
  const summary = await autoCreateDinsidesShipments({
    db: key,
    env: PROD,
    create: async ({ orderId }) => { tried.push(orderId); throw new DinsidesError('Dinsides rechazó la clave (401).', 424); },
  });
  assert.deepEqual(tried, [31], 'deja de intentar con esa cuenta');
  assert.deepEqual(autoMarks(key), []);
  assert.equal(summary.failed, 1);
});

test('automático: otro proceso creando el mismo pedido no gasta intento', async () => {
  const db = autoDb({ candidates: [40] });
  await autoCreateDinsidesShipments({ db, env: PROD, create: async () => { throw new DinsidesError('Ya se está creando o anulando el envío de este pedido. Espera unos segundos.', 409); } });
  assert.deepEqual(autoMarks(db), []);
});

test('automático: con clave live fuera de producción no crea nada; con clave de prueba sí', async () => {
  const live = autoDb({ candidates: [50] });
  let calls = 0;
  await autoCreateDinsidesShipments({ db: live, env: LOCAL, create: async () => { calls += 1; return {}; } });
  assert.equal(calls, 0);
  const sandbox = autoDb({ accounts: [{ company_id: 3, mode: 'test', auto_create_since: SINCE }], candidates: [50] });
  await autoCreateDinsidesShipments({ db: sandbox, env: LOCAL, create: async () => { calls += 1; return { shipment: { codigo: 'TEST-1' } }; } });
  assert.equal(calls, 1);
});

test('anulación automática: pedido cancelado con envío registrado se anula con el motivo «POR TIENDA»', async () => {
  const cuenta = { motivos_anulacion: [{ codigo: 'A-PUCHUQ', nombre: 'NO ENVIADO' }, { codigo: 'A-W6EGBH', nombre: 'POR TIENDA' }] };
  const db = autoDb({ accounts: [{ company_id: 3, mode: 'live', cuenta }], cancelled: [60, 61] });
  const cancelled = [];
  const summary = await autoCancelDinsidesShipments({
    db,
    env: PROD,
    cancel: async (input) => {
      if (input.orderId === 61) throw new DinsidesError('Dinsides ya no permite anular este envío (ya salió o ya estaba anulado).', 409);
      cancelled.push(input);
    },
  });
  assert.deepEqual(summary, { cancelled: 1, failed: 1 });
  assert.deepEqual(cancelled, [{ orderId: 60, motivo: 'A-W6EGBH', detalle: 'Pedido cancelado', actor: AUTO_ACTOR }]);
  assert.deepEqual(autoMarks(db).map(([id, mark]) => [id, mark.anulacionFallida]), [[61, true]], 'no reintenta para siempre');
  const select = db.queries.find((entry) => /'registrado'/.test(entry.sql));
  assert.match(select.sql, /order_status='cancelled' or fulfillment_status='cancelled'/);
  assert.equal(autoCancelReason([{ codigo: 'A-1', nombre: 'OTRO' }]), 'A-1');
  assert.equal(autoCancelReason([]), null);
});

test('opciones: pausar el automático y al reactivarlo cuenta solo desde ahora', async () => {
  const queries = [];
  const db = { async query(sql, params) { queries.push({ sql, params }); return { rows: [{ company_id: 3, mode: 'live', active: true, auto_create: params[2] ?? true, cuenta: {} }] }; } };
  const account = await setDinsidesOptions(db, 3, { autoCreate: false }, 'admin');
  assert.equal(account.autoCreate, false);
  assert.deepEqual(queries[0].params, [3, null, false, 'admin']);
  assert.match(queries[0].sql, /auto_create_since = case when \$3 is true and not auto_create then now\(\)/);
  await assert.rejects(setDinsidesOptions(db, 3, {}), /active o autoCreate/);
});

test('estados para el cliente: en camino desde en_preparacion o en_ruta, sin retroceder', () => {
  assert.deepEqual(stepsForState('registrado', 'ready_to_ship'), []);
  assert.deepEqual(stepsForState('en_preparacion', 'ready_to_ship'), ['ship']);
  assert.deepEqual(stepsForState('en_preparacion', 'shipped'), [], 'en_ruta → en_preparacion no vuelve atrás');
  assert.deepEqual(stepsForState('en_ruta', 'shipped'), []);
  assert.deepEqual(stepsForState('entregado', 'shipped'), ['deliver']);
});

test('seguimiento en la tienda: guía Dinsides en metadata desde el registro, se borra si se anula', () => {
  const row = (dinsides) => ({ metadata: { dinsides } });
  const live = row({ codigo: 'K7M2QX', estado: 'registrado', trackingUrl: 'https://dinsides.com/seguimiento/K7M2QX' });
  assert.deepEqual(courierTracking(live), { carrier: 'dinsides', number: 'K7M2QX', url: 'https://dinsides.com/seguimiento/K7M2QX' });
  assert.deepEqual(trackingMetadataPatch(live, {}), { zentofact_tracking: { carrier: 'dinsides', number: 'K7M2QX', url: 'https://dinsides.com/seguimiento/K7M2QX' } });
  assert.equal(trackingMetadataPatch(live, { zentofact_tracking: { number: 'K7M2QX', url: 'https://dinsides.com/seguimiento/K7M2QX' } }), null, 'ya está al día');
  assert.deepEqual(courierTracking(row({ codigo: 'TEST-1', estado: 'registrado' })), { carrier: 'dinsides', number: 'TEST-1', url: null });
  assert.deepEqual(trackingMetadataPatch(row({ codigo: 'K7M2QX', estado: 'anulado' }), { zentofact_tracking: { number: 'K7M2QX' } }), { zentofact_tracking: '' });
  assert.equal(trackingMetadataPatch({ metadata: {} }, {}), null);
});

test('al entrar el pedido: crea su envío en el acto, solo ese pedido, sin romper la ingesta si falla', async () => {
  const db = autoDb({ candidates: [70] });
  const created = [];
  const summary = await createDinsidesShipmentOnArrival(70, { db, env: PROD, create: async (input) => { created.push(input.orderId); return { shipment: { codigo: 'K70' } }; } });
  assert.deepEqual(summary, { created: 1, skipped: 0, failed: 0 });
  assert.deepEqual(created, [70]);
  const select = db.queries.find((entry) => /not \(o\.metadata \? 'dinsides'\)/.test(entry.sql));
  assert.match(select.sql, /\$5::bigint is null or o\.id = \$5/);
  assert.equal(select.params[4], 70);
  const broken = { async query() { throw new Error('db caída'); } };
  assert.equal(await createDinsidesShipmentOnArrival(71, { db: broken, env: PROD }), null);
  const all = autoDb({ candidates: [] });
  await autoCreateDinsidesShipments({ db: all, env: PROD });
  assert.equal(all.queries.find((entry) => /not \(o\.metadata \? 'dinsides'\)/.test(entry.sql)).params[4], null, 'el worker mira todos');
});

test('al entrar el pedido: los avisos se registran y se pueden quitar', () => {
  const off = onStoreOrderCreated(() => {});
  assert.equal(typeof off, 'function');
  assert.equal(off(), true);
});
