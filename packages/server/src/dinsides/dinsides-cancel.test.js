import test from 'node:test';
import assert from 'node:assert/strict';
import { encryptSecret } from '../integration/crypto.js';
import { createDinsidesClient, DinsidesApiError } from './client.js';
import {
  AUTO_ACTOR,
  autoCancelDinsidesShipments,
  cancelDinsidesShipment,
  cancelManualOrderWithShipment,
  cancelRetryDelayMs,
  createDinsidesShipment,
  dinsidesLabel,
  syncDinsidesStatuses,
} from './service.js';

const KEY_ENV = { INTEGRATION_ENCRYPTION_KEY: 'clave-de-pruebas-para-cifrar-0123456789' };
const ENV = { ...KEY_ENV, RAILWAY_ENVIRONMENT_NAME: 'production' };
const KEY = `dk_live_${'a1B2c3D4e5'.repeat(5)}abcdef`;
const START = Date.parse('2026-12-21T15:00:00.000Z');
const ANA = { id: 'user-ana', name: 'Ana Pérez', email: 'ana@limbo.pe' };
const REFUSED = () => new DinsidesApiError({ status: 409, code: 'ESTADO_NO_PERMITE_ANULAR', message: 'No se puede anular.' });
const TIMEOUT = () => new DinsidesApiError({ message: 'Dinsides no respondió a tiempo.', retryable: true });

function account(company_id, overrides = {}) {
  return {
    company_id, mode: 'live', active: true, api_key_encrypted: encryptSecret(KEY, KEY_ENV), districts: [],
    cuenta: { motivos_anulacion: [{ codigo: 'A-OTRO', nombre: 'NO ENVIADO' }, { codigo: 'A-W6EGBH', nombre: 'POR TIENDA' }] },
    ...overrides,
  };
}

function sale(id, { dinsides = {}, ...overrides } = {}) {
  return {
    id, company_id: null, channel_code: 'manual', order_status: 'cancelled', fulfillment_status: 'cancelled', payment_status: 'pending',
    shipping: { type: 'envio', carrier: 'dinsides' }, account_settings: {},
    metadata: { dinsides: { codigo: `K${id}`, estado: 'registrado', empresaId: 3, estados: [], ...dinsides } },
    ...overrides,
  };
}

/** Base en memoria: aplica a los pedidos lo que hacen las consultas de anulación. */
function memoryDb({ orders, accounts = [account(3)], canceller = null, locked = true }) {
  const events = [];
  const writes = [];
  const byId = (id) => orders.find((order) => String(order.id) === String(id));
  const open = (order) => ['registrado', 'en_preparacion', 'en_ruta'].includes(order.metadata.dinsides?.estado);
  const cleanAuto = (order) => {
    if (!order.metadata.dinsidesAuto) return;
    for (const key of ['anulacion', 'anulacionFallida', 'anulacionError']) delete order.metadata.dinsidesAuto[key];
  };
  const db = {
    events,
    writes,
    async query(sql, params = []) {
      const order = byId(params[0]);
      if (/pg_try_advisory_lock/.test(sql)) return { rows: [{ ok: locked }] };
      if (/from orders o\s+join order_channel_accounts/.test(sql)) return { rows: order ? [structuredClone(order)] : [] };
      if (/from order_events e/.test(sql)) return { rows: canceller ? [canceller] : [] };
      if (/from dinsides_accounts where company_id/.test(sql)) return { rows: accounts.filter((row) => row.company_id === params[0]) };
      if (/from dinsides_accounts where active and mode='live'/.test(sql)) return { rows: accounts.filter((row) => row.active) };
      if (/from dinsides_accounts where active order by/.test(sql)) return { rows: accounts.filter((row) => row.active) };
      if (/from dinsides_accounts$/.test(sql)) return { rows: accounts };
      if (/cross join lateral/.test(sql)) {
        const [states, blocked, now, limit] = params;
        return { rows: orders.filter((item) => {
          const { dinsides, dinsidesAuto } = item.metadata;
          const mark = dinsidesAuto?.anulacion;
          const abierto = states.includes(dinsides?.estado);
          const source = abierto ? dinsides : dinsidesAuto?.altaSinConfirmar;
          if (item.order_status !== 'cancelled' || !source) return false;
          if (blocked.includes(source.empresaId ?? item.company_id ?? 0)) return false;
          if (!mark || mark.codigo !== (abierto ? dinsides.codigo : null)) return true;
          if (mark.estado === 'revision') return abierto && mark.estadoEnvio !== dinsides.estado;
          return !mark.proximoIntento || mark.proximoIntento <= now;
        }).slice(0, limit).map(({ id }) => ({ id })) };
      }
      if (/unnest\(\$1/.test(sql)) return { rows: params[0].filter((code) => orders.some((item) => item.metadata.dinsides?.codigo === code)).map((code) => ({ code })) };
      if (/altaSinConfirmar', \$2/.test(sql)) {
        const auto = { ...order.metadata.dinsidesAuto };
        if (params[1]) auto.altaSinConfirmar = JSON.parse(params[1]); else delete auto.altaSinConfirmar;
        order.metadata.dinsidesAuto = auto;
        return { rows: [], rowCount: 1 };
      }
      if (/codigo' = any\(\$2/.test(sql)) return { rows: orders.filter((item) => params[1].includes(item.metadata.dinsides?.codigo)).map((item) => structuredClone(item)) };
      if (/as shipment, .* as anulacion/s.test(sql)) return { rows: [{ shipment: order.metadata.dinsides, anulacion: order.metadata.dinsidesAuto?.anulacion }] };
      if (/insert into order_events/.test(sql) && !/with current/.test(sql)) {
        events.push({ type: params[1], actor: params[2], payload: JSON.parse(params[4]), source: params[5] });
        return { rows: [] };
      }
      if (/anulacionSolicitada\}'/.test(sql)) {
        if (params[1]) order.metadata.dinsides.anulacionSolicitada = JSON.parse(params[1]);
        else delete order.metadata.dinsides.anulacionSolicitada;
        return { rows: [], rowCount: 1 };
      }
      if (/with current as/.test(sql)) {
        const patch = JSON.parse(params[1]);
        if (patch.estado === 'anulado') delete order.metadata.dinsides.anulacionSolicitada;
        Object.assign(order.metadata.dinsides, patch);
        return { rows: [{ fulfillment_status: order.fulfillment_status }], rowCount: 1 };
      }
      if (/jsonb_build_object\('dinsides', \$2/.test(sql)) {
        if (/<> 'anulado'/.test(sql) && order.metadata.dinsides.estado === 'anulado') return { rows: [], rowCount: 0 };
        order.metadata.dinsides = JSON.parse(params[1]);
        if (/altaSinConfirmar/.test(sql)) delete order.metadata.dinsidesAuto?.altaSinConfirmar;
        else cleanAuto(order);
        return { rows: [], rowCount: 1 };
      }
      if (/jsonb_build_object\('anulacion', \$2/.test(sql)) {
        if (order.order_status !== 'cancelled' || (params[2] ? !open(order) : open(order) || !order.metadata.dinsidesAuto?.altaSinConfirmar)) return { rows: [], rowCount: 0 };
        cleanAuto(order);
        writes.push(order.id);
        order.metadata.dinsidesAuto = { ...order.metadata.dinsidesAuto, anulacion: JSON.parse(params[1]) };
        return { rows: [], rowCount: 1 };
      }
      if (/\?\| array\['anulacion'/.test(sql)) cleanAuto(order);
      return { rows: [], rowCount: 1 };
    },
  };
  return db;
}

function setup(options, api = {}) {
  const db = memoryDb(options);
  const calls = [];
  const creations = [];
  const searches = [];
  let minutes = 0;
  const client = {
    anularEnvio: async (codigo, body, key) => {
      calls.push({ codigo, body, key });
      return api.anular ? api.anular(codigo, calls.length) : { data: { anulado_en: '2026-12-21T10:00:01-05:00' } };
    },
    consultarEnvio: async (codigo) => { if (!api.consultar) throw new DinsidesApiError({ status: 404, message: 'x' }); return api.consultar(codigo); },
    crearEnvio: async (body, key) => { creations.push({ body, key }); return api.crear(body, creations.length); },
    listarEnvios: async (query) => { searches.push(query); if (api.listar) return api.listar(query); return ({ datos: api.listado || [], siguiente_cursor: null }); },
    etiqueta: async () => Buffer.from('pdf'),
  };
  const deps = { db, env: ENV, createClient: () => client, now: () => new Date(START + minutes * 60_000), markStep: async () => ({}) };
  return { db, calls, creations, searches, deps, at: (value) => { minutes = value; }, tick: () => autoCancelDinsidesShipments(deps) };
}

test('espera entre intentos: crece y se queda en 30 minutos', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 60].map((n) => cancelRetryDelayMs(n) / 60_000), [1, 2, 4, 8, 16, 30, 30]);
});

test('worker: un timeout queda pendiente, respeta la espera y luego anula con la misma clave', async () => {
  const order = sale(1);
  order.metadata.dinsidesAuto = { programadoPara: 'x', anulacionFallida: true, anulacionError: 'viejo' };
  const { calls, tick, at, db } = setup({ orders: [order] }, {
    anular: async (_codigo, n) => { if (n < 3) throw TIMEOUT(); return { data: { anulado_en: '2026-12-21T10:03:00-05:00' } }; },
  });
  assert.deepEqual(await tick(), { cancelled: 0, failed: 1 }, 'la marca vieja anulacionFallida también se reintenta');
  assert.deepEqual(order.metadata.dinsidesAuto, {
    programadoPara: 'x',
    anulacion: { estado: 'pendiente', codigo: 'K1', intentos: 1, error: 'Dinsides no respondió a tiempo.', proximoIntento: '2026-12-21T15:01:00.000Z' },
  });
  await tick();
  assert.equal(calls.length, 1, 'todavía no toca');
  at(1);
  await tick();
  assert.equal(order.metadata.dinsidesAuto.anulacion.intentos, 2);
  assert.equal(order.metadata.dinsidesAuto.anulacion.proximoIntento, '2026-12-21T15:03:00.000Z');
  at(3);
  assert.deepEqual(await tick(), { cancelled: 1, failed: 0 });
  assert.equal(new Set(calls.map((call) => call.key)).size, 1);
  const { dinsides, dinsidesAuto } = order.metadata;
  assert.deepEqual(dinsidesAuto, { programadoPara: 'x' });
  assert.equal(dinsides.anulacionSolicitada, undefined);
  assert.deepEqual(
    [dinsides.estado, dinsides.anuladoOrigen, dinsides.anuladoPor, dinsides.anuladoPorNombre, dinsides.anulacionAutomatica, dinsides.motivoAnulacion, dinsides.motivoAnulacionNombre],
    ['anulado', 'zentofact', AUTO_ACTOR, undefined, true, 'A-W6EGBH', 'POR TIENDA'],
  );
  assert.deepEqual(db.events, [{
    type: 'order.dinsides_cancelled', actor: AUTO_ACTOR, source: 'system',
    payload: { codigo: 'K1', motivo: 'A-W6EGBH', motivoNombre: 'POR TIENDA', origen: 'zentofact', automatico: true },
  }]);
});

test('worker: intenta en_preparacion y en_ruta; un pedido que falla no frena al resto', async () => {
  const orders = [sale(1), sale(2, { dinsides: { estado: 'en_preparacion' } }), sale(3, { dinsides: { estado: 'en_ruta' } }), sale(4, { dinsides: { estado: 'entregado' } })];
  const { tick } = setup({ orders }, { anular: async (codigo) => { if (codigo === 'K1') throw new TypeError('roto'); return { data: {} }; } });
  assert.deepEqual(await tick(), { cancelled: 2, failed: 1 });
  assert.deepEqual(orders.map((order) => order.metadata.dinsides.estado), ['registrado', 'anulado', 'anulado', 'entregado']);
  assert.match(orders[0].metadata.dinsidesAuto.anulacion.error, /error interno/);
});

test('worker: si Dinsides se niega queda en revisión y solo insiste cuando cambia el estado', async () => {
  const order = sale(1);
  const { calls, tick, at } = setup({ orders: [order] }, { anular: async () => { throw REFUSED(); }, consultar: async () => ({ estado: 'registrado' }) });
  await tick();
  assert.deepEqual(order.metadata.dinsidesAuto.anulacion, {
    estado: 'revision', codigo: 'K1', intentos: 1, error: 'Dinsides ya no permite anular este envío.', proximoIntento: null, estadoEnvio: 'registrado',
  });
  assert.equal(order.metadata.dinsides.anulacionSolicitada, undefined);
  at(600);
  await tick();
  assert.equal(calls.length, 1);
  order.metadata.dinsides.estado = 'en_ruta';
  await tick();
  assert.equal(calls.length, 2);
  assert.notEqual(calls[0].key, calls[1].key, 'otra clave para no repetir la negativa guardada');
});

test('ya anulado en Dinsides: se registra de su lado, o como nuestro si coincide con una solicitud sin respuesta', async () => {
  const theirs = sale(1);
  const remote = (fecha) => async () => ({ estado: 'anulado', linea_de_tiempo: [{ estado: 'anulado', fecha }] });
  const first = setup({ orders: [theirs], canceller: ANA }, { anular: async () => { throw REFUSED(); }, consultar: remote('2026-12-21T08:00:00-05:00') });
  assert.deepEqual(await first.tick(), { cancelled: 1, failed: 0 });
  assert.equal(theirs.metadata.dinsides.anuladoOrigen, 'dinsides');
  assert.equal(theirs.metadata.dinsides.anuladoPor, 'Dinsides');
  assert.equal(theirs.metadata.dinsides.anulacionAutomatica, undefined);
  assert.deepEqual([first.db.events[0].type, first.db.events[0].source, first.db.events[0].payload.origen], ['order.dinsides_state', 'sync', 'dinsides']);

  for (const [fecha, origen] of [['2026-12-21T10:00:05-05:00', 'zentofact'], ['2026-12-21T09:00:00-05:00', 'dinsides']]) {
    const order = sale(1);
    const lost = setup({ orders: [order], canceller: ANA }, { anular: async (_c, n) => { throw n === 1 ? TIMEOUT() : REFUSED(); }, consultar: remote(fecha) });
    await lost.tick();
    assert.ok(order.metadata.dinsides.anulacionSolicitada);
    lost.at(1);
    await lost.tick();
    assert.equal(order.metadata.dinsides.anuladoOrigen, origen);
    assert.equal(order.metadata.dinsides.anuladoPorNombre, origen === 'zentofact' ? 'Ana Pérez' : undefined);
    assert.equal(order.metadata.dinsides.anulacionSolicitada, undefined);
    assert.equal(order.metadata.dinsidesAuto.anulacion, undefined);
  }
});

test('la sincronización atribuye a Zentofact la anulación cuya respuesta se perdió y no revive un anulado', async () => {
  const order = sale(1);
  const done = sale(2, { dinsides: { estado: 'anulado', anuladoEn: 'x' } });
  const { deps, tick, db } = setup({ orders: [order, done], canceller: ANA }, {
    anular: async () => { throw TIMEOUT(); },
    listado: [{ codigo: 'K1', estado: 'anulado' }, { codigo: 'K2', estado: 'registrado' }],
    consultar: async () => ({ linea_de_tiempo: [{ estado: 'anulado', fecha: '2026-12-21T10:00:02-05:00' }] }),
  });
  await tick();
  await syncDinsidesStatuses(deps);
  assert.equal(order.metadata.dinsides.anuladoOrigen, 'zentofact');
  assert.equal(order.metadata.dinsides.anuladoPor, ANA.email);
  assert.equal(order.metadata.dinsidesAuto.anulacion, undefined);
  assert.equal(db.events[0].payload.origen, 'zentofact');
  assert.equal(done.metadata.dinsides.estado, 'anulado');
});

test('venta sin empresa con dos cuentas activas: usa la del envío; si está pausada no usa la otra', async () => {
  const order = sale(1, { dinsides: { empresaId: 4 } });
  const used = [];
  const ok = setup({ orders: [order], accounts: [account(3), account(4, { cuenta: { motivos_anulacion: [{ codigo: 'A-CUATRO', nombre: 'POR TIENDA' }] } })] });
  await dinsidesLabel({ orderId: 1 }, ok.deps);
  await ok.tick();
  used.push(ok.calls[0].body.motivo);
  assert.deepEqual(used, ['A-CUATRO']);
  assert.equal(order.metadata.dinsides.estado, 'anulado');

  const paused = sale(2, { company_id: 3, dinsides: { empresaId: 4 } });
  const off = setup({ orders: [paused], accounts: [account(3), account(4, { active: false })] });
  await off.tick();
  await off.tick();
  assert.equal(off.calls.length, 0);
  assert.equal(off.db.writes.length, 1, 'no reescribe en cada vuelta');
  assert.match(paused.metadata.dinsidesAuto.anulacion.error, /está pausada/);
  await assert.rejects(cancelDinsidesShipment({ orderId: 2, motivo: 'A-W6EGBH' }, off.deps), /está pausada/);
});

test('sin motivos queda pendiente; lock ocupado también; fuera de producción no toca envíos reales', async () => {
  const empty = sale(1);
  const noReasons = setup({ orders: [empty], accounts: [account(3, { cuenta: {} })] });
  await noReasons.tick();
  assert.match(empty.metadata.dinsidesAuto.anulacion.error, /no tiene motivos/);
  const busy = sale(1);
  await setup({ orders: [busy], locked: false }).tick();
  assert.equal(busy.metadata.dinsidesAuto.anulacion.estado, 'pendiente');
  const local = sale(1);
  const dev = setup({ orders: [local] });
  assert.deepEqual(await autoCancelDinsidesShipments({ ...dev.deps, env: KEY_ENV }), { cancelled: 0, failed: 0 });
  assert.equal(dev.calls.length, 0);
  assert.equal(local.metadata.dinsidesAuto, undefined);
});

test('anular desde la bandeja: usuario, nombre y motivo, sin marca de automática', async () => {
  const order = sale(1, { order_status: 'confirmed', fulfillment_status: 'ready_to_ship' });
  const { deps, db } = setup({ orders: [order] });
  const { shipment } = await cancelDinsidesShipment({ orderId: 1, motivo: 'A-OTRO', actor: ANA.email, actorName: ANA.name, actorUserId: ANA.id }, deps);
  assert.deepEqual(
    [shipment.anuladoOrigen, shipment.anuladoPor, shipment.anuladoPorNombre, shipment.anulacionAutomatica, shipment.motivoAnulacionNombre],
    ['zentofact', ANA.email, ANA.name, undefined, 'NO ENVIADO'],
  );
  assert.deepEqual([db.events[0].source, db.events[0].actor, db.events[0].payload.automatico], ['user', ANA.id, false]);
  assert.equal(order.fulfillment_status, 'ready_to_ship', 'anular el envío no cambia el despacho');
});

test('cancelar la venta: anula al momento a nombre del usuario', async () => {
  const order = sale(1);
  const { deps, db } = setup({ orders: [order], canceller: ANA });
  const result = await cancelManualOrderWithShipment('1', { actorUserId: ANA.id }, { ...deps, cancelOrder: async () => structuredClone(order), getOrder: async () => order });
  assert.equal(result.metadata.dinsides.estado, 'anulado');
  assert.deepEqual(
    [result.metadata.dinsides.anuladoPor, result.metadata.dinsides.anuladoPorNombre, result.metadata.dinsides.anulacionAutomatica],
    [ANA.email, ANA.name, true],
  );
  assert.deepEqual([db.events[0].source, db.events[0].actor], ['user', ANA.id]);
});

test('cancelar la venta: sigue cancelada si Dinsides falla, tarda o la base no responde', async () => {
  const cancelWith = async (anular, extra = {}) => {
    const order = sale(1);
    const { deps } = setup({ orders: [order], canceller: ANA }, { anular });
    return cancelManualOrderWithShipment(1, {}, { ...deps, cancelOrder: async () => structuredClone(order), getOrder: async () => order, ...extra });
  };
  const failed = await cancelWith(async () => { throw new DinsidesApiError({ status: 503, message: 'x', retryable: true }); });
  assert.equal(failed.order_status, 'cancelled');
  assert.equal(failed.metadata.dinsidesAuto.anulacion.estado, 'pendiente');
  const slow = await cancelWith(() => new Promise(() => {}), { waitMs: 5 });
  assert.match(slow.metadata.dinsidesAuto.anulacion.error, /tardando/);
  const broken = await cancelWith(undefined, { getOrder: async () => { throw new Error('db'); } });
  assert.equal(broken.order_status, 'cancelled');
  await assert.rejects(cancelManualOrderWithShipment(1, {}, { cancelOrder: async () => { throw new Error('No se puede cancelar'); } }), /No se puede cancelar/);
});

test('cancelado antes de la hora programada: no crea; si el alta se cruzó, el worker anula el envío', async () => {
  const pending = sale(1);
  delete pending.metadata.dinsides;
  const { deps } = setup({ orders: [pending] });
  await assert.rejects(createDinsidesShipment({ orderId: 1 }, deps), /cancelado/);
  const result = await cancelManualOrderWithShipment(1, {}, { ...deps, cancelOrder: async () => structuredClone(pending) });
  assert.equal(result.metadata.dinsidesAuto, undefined);
  const raced = sale(2);
  const worker = setup({ orders: [raced] });
  await worker.tick();
  assert.equal(raced.metadata.dinsides.estado, 'anulado');
});

// ── Alta sin respuesta ──

const PRODUCTS = [{ description: 'Polo', quantity: 1, shipping_type: 'courier' }];

function unsent(id, overrides = {}) {
  return {
    ...sale(id), order_status: 'confirmed', fulfillment_status: 'ready_to_ship', external_order_number: `V-${id}`, metadata: {},
    shipping: { type: 'envio', carrier: 'dinsides', region: 'lima', zone: 'lima', address: 'Av. Larco 123, Dpto 402', district: 'Miraflores', recipient: 'Ana', phone: '987654321' },
    customer: {}, account_settings: { shippingCouriers: { lima: 'dinsides' } }, ...overrides,
  };
}

function lostCreation(order, api = {}) {
  const context = setup(
    { orders: [order], accounts: [account(3, { districts: ['Miraflores'], brand_alias: 'M-1', pickup_alias: 'D-1', default_turno: 'manana' })] },
    { crear: async () => { throw TIMEOUT(); }, ...api },
  );
  const query = context.db.query.bind(context.db);
  context.db.query = async (sql, params) => (/from order_items/.test(sql) ? { rows: PRODUCTS } : query(sql, params));
  return context;
}

test('alta sin respuesta y pedido cancelado: busca por referencia exacta, adopta y anula sin repetir el alta', async () => {
  for (const overrides of [{}, { channel_code: 'external', company_id: 3 }]) {
    const order = unsent(1, overrides);
    const listed = [];
    const context = lostCreation(order, {
      listar: async () => ({ datos: listed, siguiente_cursor: null }),
      consultar: async (codigo) => ({ referencia_externa: codigo === 'NUEVO1' ? 'V-1' : 'V-11' }),
    });
    await assert.rejects(createDinsidesShipment({ orderId: 1 }, context.deps), /no respondió/);
    const alta = order.metadata.dinsidesAuto.altaSinConfirmar;
    assert.deepEqual([alta.en, alta.referencia, alta.empresaId], ['2026-12-21T15:00:00.000Z', 'V-1', 3]);
    assert.deepEqual(await context.tick(), { cancelled: 0, failed: 0 }, 'sin cancelar no se busca');
    Object.assign(order, { order_status: 'cancelled', fulfillment_status: 'cancelled' });
    await context.tick();
    const { anulacion } = order.metadata.dinsidesAuto;
    assert.deepEqual([anulacion.estado, anulacion.codigo, anulacion.intentos, anulacion.proximoIntento], ['pendiente', null, 1, '2026-12-21T15:01:00.000Z']);
    // El listado se atrasa y no trae la referencia: se lee del detalle.
    listed.push({ codigo: 'OTRO11', estado: 'registrado' }, { codigo: 'NUEVO1', estado: 'registrado' });
    context.at(1);
    assert.deepEqual(await context.tick(), { cancelled: 1, failed: 0 });
    assert.equal(context.creations.length, 1);
    assert.deepEqual(context.calls.map((call) => call.codigo), ['NUEVO1']);
    assert.equal(order.metadata.dinsides.codigo, 'NUEVO1');
    assert.equal(order.metadata.dinsides.estado, 'anulado');
    assert.equal(order.metadata.dinsides.anulacionAutomatica, true);
    assert.deepEqual(order.metadata.dinsidesAuto, {});
    assert.deepEqual(context.db.events.map((event) => event.type), ['order.dinsides_created', 'order.dinsides_cancelled']);
  }
});

test('alta sin respuesta: sin coincidencia pasa a revisión tras una hora; un corte al buscar no cuenta', async () => {
  const order = unsent(1);
  let down = false;
  const context = lostCreation(order, { listar: async () => { if (down) throw TIMEOUT(); return { datos: [{ codigo: 'X1', estado: 'registrado', referencia_externa: 'V-10' }] }; } });
  await assert.rejects(createDinsidesShipment({ orderId: 1 }, context.deps));
  Object.assign(order, { order_status: 'cancelled', fulfillment_status: 'cancelled' });
  await context.tick();
  down = true;
  context.at(90);
  await context.tick();
  assert.equal(order.metadata.dinsidesAuto.anulacion.estado, 'pendiente');
  down = false;
  context.at(120);
  await context.tick();
  assert.deepEqual(order.metadata.dinsidesAuto.anulacion, {
    estado: 'revision', codigo: null, intentos: 3, error: 'No se pudo confirmar si el envío se creó. Revísalo en Dinsides.', proximoIntento: null,
  });
  const before = context.searches.length;
  context.at(999);
  await context.tick();
  assert.equal(context.searches.length, before, 'en revisión no se vuelve a buscar');
  assert.equal(context.calls.length, 0);
});

test('alta sin respuesta: un rechazo definitivo borra la marca, salvo la de un intento anterior ambiguo; crear la borra', async () => {
  const rejected = () => new DinsidesApiError({ status: 422, code: 'VALOR_NO_PERMITIDO', message: 'No.' });
  const order = unsent(1);
  const context = lostCreation(order, { crear: async (_body, n) => {
    if (n === 1 || n === 3) throw rejected();
    if (n === 2) throw TIMEOUT();
    return n === 4 ? { data: null } : { data: { codigo: 'K9', estado: 'registrado' } };
  } });
  const create = () => createDinsidesShipment({ orderId: 1 }, context.deps);
  const marked = () => Boolean(order.metadata.dinsidesAuto?.altaSinConfirmar);
  const seen = [];
  for (let n = 0; n < 4; n += 1) { await assert.rejects(create()); seen.push(marked()); }
  assert.deepEqual(seen, [false, true, true, true]);
  await create();
  assert.equal(marked(), false);
  assert.equal(order.metadata.dinsides.codigo, 'K9');
});

test('alta con referencia duplicada y sin código: el envío existe, la marca sigue', async () => {
  const order = unsent(1);
  const context = lostCreation(order, { crear: async () => { throw new DinsidesApiError({ status: 409, code: 'REFERENCIA_DUPLICADA', message: 'x' }); } });
  await assert.rejects(createDinsidesShipment({ orderId: 1 }, context.deps));
  assert.ok(order.metadata.dinsidesAuto.altaSinConfirmar);
});

test('rechazo 4xx definitivo al anular va a revisión; 401, 408 y 429 siguen pendientes', async () => {
  for (const [status, estado] of [[404, 'revision'], [422, 'revision'], [401, 'pendiente'], [403, 'pendiente'], [408, 'pendiente'], [429, 'pendiente']]) {
    const order = sale(1, { dinsides: { estado: 'en_ruta' } });
    const { tick, calls } = setup({ orders: [order] }, { anular: async () => { throw new DinsidesApiError({ status, message: 'No.', retryable: [408, 429].includes(status) }); } });
    await tick();
    const { anulacion } = order.metadata.dinsidesAuto;
    assert.equal(anulacion.estado, estado, String(status));
    assert.equal(anulacion.estadoEnvio, estado === 'revision' ? 'en_ruta' : undefined);
    await tick();
    assert.equal(calls.length, 1);
  }
});

test('negativa de Dinsides: si no se pudo releer el envío queda pendiente, no en revisión', async () => {
  for (const error of [TIMEOUT(), new TypeError('roto'), new DinsidesApiError({ status: 401, message: 'x' })]) {
    const order = sale(1);
    await setup({ orders: [order] }, { anular: async () => { throw REFUSED(); }, consultar: async () => { throw error; } }).tick();
    assert.equal(order.metadata.dinsidesAuto.anulacion.estado, 'pendiente');
  }
});

test('cliente: un cuerpo que no termina de llegar es un error reintentable', async () => {
  const stalled = async () => { throw new DOMException('timeout', 'TimeoutError'); };
  const fetchImpl = async () => ({ ok: true, status: 200, headers: new Headers(), text: stalled, arrayBuffer: stalled });
  const client = createDinsidesClient({ apiKey: KEY, fetchImpl });
  for (const run of [() => client.anularEnvio('K1', {}, 'k'), () => client.etiqueta('K1')]) {
    await assert.rejects(run(), (error) => error instanceof DinsidesApiError && error.retryable && /no respondió a tiempo/.test(error.message));
  }
});

test('origen: una anulación entre dos intentos sin respuesta, lejos de ambos, es de Dinsides', async () => {
  for (const [hora, origen] of [['10:15:00', 'dinsides'], ['10:31:00', 'zentofact']]) {
    const order = sale(1);
    const context = setup({ orders: [order] }, {
      anular: async (_codigo, n) => { throw n < 3 ? TIMEOUT() : REFUSED(); },
      consultar: async () => ({ estado: 'anulado', linea_de_tiempo: [{ estado: 'anulado', fecha: `2026-12-21T${hora}-05:00` }] }),
    });
    for (const minute of [0, 30, 60]) { context.at(minute); await context.tick(); }
    assert.equal(order.metadata.dinsides.anuladoOrigen, origen);
  }
  const long = sale(1);
  const outage = setup({ orders: [long] }, { anular: async () => { throw TIMEOUT(); } });
  for (let n = 0; n < 15; n += 1) { outage.at(n * 40); await outage.tick(); }
  assert.equal(long.metadata.dinsides.anulacionSolicitada.length, 10);
});

test('si la sincronización guardó el anulado durante la llamada, no hay segundo evento', async () => {
  const order = sale(1);
  const context = setup({ orders: [order], canceller: ANA }, {
    listado: [{ codigo: 'K1', estado: 'anulado' }],
    consultar: async () => ({ linea_de_tiempo: [{ estado: 'anulado', fecha: '2026-12-21T10:00:01-05:00' }] }),
    anular: async () => { await syncDinsidesStatuses(context.deps); return { data: { anulado_en: '2026-12-21T10:00:01-05:00' } }; },
  });
  assert.deepEqual(await context.tick(), { cancelled: 1, failed: 0 });
  assert.deepEqual(context.db.events.map((event) => [event.type, event.payload.origen]), [['order.dinsides_state', 'zentofact']]);
  assert.equal(order.metadata.dinsides.anuladoPorNombre, ANA.name);
});
