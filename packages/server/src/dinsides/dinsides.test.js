import test from 'node:test';
import assert from 'node:assert/strict';
import { encryptSecret } from '../integration/crypto.js';
import { createDinsidesClient, DinsidesApiError, keyHint, keyMode, redactKey } from './client.js';
import {
  buildShipmentBody,
  contentSummary,
  courierBlocker,
  isDinsidesCourierOrder,
  creationBlocker,
  creationKey,
  matchDistrict,
  nextAttempt,
  normalizePhone,
  proposedShippingDate,
  shipmentReference,
  stepsForState,
} from './shipment.js';
import {
  applyDinsidesState,
  cancelDinsidesShipment,
  createDinsidesShipment,
  dinsidesTrackingUrl,
  linkDinsidesShipment,
  normalizeDinsidesCode,
  probeDinsides,
  simulateDinsidesState,
  syncDinsidesStatuses,
} from './service.js';

const TEST_KEY = `dk_test_${'a1B2c3D4e5'.repeat(5)}abcdef`;
const ENV = { INTEGRATION_ENCRYPTION_KEY: 'clave-de-pruebas-para-cifrar-0123456789' };
const DISTRICTS = ['huachipa', 'Lurigancho Chosica', 'Breña', 'Cercado de Lima', 'Huaycan-Ate', 'Jesús María', 'Miraflores', 'San Juan de Lurigancho', 'Santiago de Surco'];

function storeOrder(overrides = {}) {
  return {
    id: 77,
    company_id: 3,
    channel_code: 'external',
    external_order_number: 'L-K7Q2XM',
    order_status: 'confirmed',
    fulfillment_status: 'ready_to_ship',
    promised_shipping_at: '2026-12-07T17:00:00.000Z',
    customer: { name: 'Ana Ruiz', phone: '+51 987 654 321' },
    shipping: {
      type: 'envio',
      zone: 'lima',
      recipient: 'Ana Ruiz',
      address: 'Av. Larco 123, Dpto 402',
      district: 'surco',
      region: 'lima-metropolitana',
      reference: 'Frente al parque',
      phone: '987654321',
      description: 'Envío a domicilio',
    },
    metadata: {},
    account_settings: { shippingCouriers: { lima: 'dinsides', provincia: 'shaloom' } },
    ...overrides,
  };
}

const ACCOUNT = { brandAlias: 'M-SBAHVN', pickupAlias: 'D-A5DS9N', defaultTurno: 'manana' };

// ── Reglas puras ──

test('distrito: sin tildes, alias comunes y trozos de texto; «Lima» a secas no se adivina', () => {
  assert.equal(matchDistrict('MIRAFLORES', DISTRICTS), 'Miraflores');
  assert.equal(matchDistrict('jesus maria', DISTRICTS), 'Jesús María');
  assert.equal(matchDistrict('Surco', DISTRICTS), 'Santiago de Surco');
  assert.equal(matchDistrict('SJL', DISTRICTS), 'San Juan de Lurigancho');
  assert.equal(matchDistrict('Brena', DISTRICTS), 'Breña');
  assert.equal(matchDistrict('Huaycan-Ate', DISTRICTS), 'Huaycan-Ate');
  assert.equal(matchDistrict('Miraflores, Lima', DISTRICTS), 'Miraflores');
  assert.equal(matchDistrict('Distrito de Miraflores', DISTRICTS), 'Miraflores');
  assert.equal(matchDistrict('Santa María de Huachipa', DISTRICTS), 'huachipa');
  assert.equal(matchDistrict('Lurigancho', DISTRICTS), 'Lurigancho Chosica');
  assert.equal(matchDistrict('Lima', DISTRICTS), null);
  assert.equal(matchDistrict('Arequipa', DISTRICTS), null);
  assert.equal(matchDistrict('', DISTRICTS), null);
});

test('teléfono: celular de 9 dígitos sin +51', () => {
  assert.equal(normalizePhone('+51 987 654 321'), '987654321');
  assert.equal(normalizePhone('51987654321'), '987654321');
  assert.equal(normalizePhone('987-654-321'), '987654321');
  assert.equal(normalizePhone(''), null);
});

test('fecha de envío: la prometida, nunca antes de hoy ni en domingo (hora Lima)', () => {
  const saturday = new Date('2026-12-05T15:00:00Z');
  assert.equal(proposedShippingDate('2026-12-07T17:00:00Z', saturday), '2026-12-07');
  assert.equal(proposedShippingDate('2026-12-01T17:00:00Z', saturday), '2026-12-05');
  assert.equal(proposedShippingDate('2026-12-06T17:00:00Z', saturday), '2026-12-07');
  assert.equal(proposedShippingDate(null, new Date('2026-12-06T15:00:00Z')), '2026-12-07');
  // Sábado 23:30 en Lima ya es domingo en UTC: sigue siendo sábado.
  assert.equal(proposedShippingDate(null, new Date('2026-12-06T04:30:00Z')), '2026-12-05');
});

test('referencia externa: el número público del pedido o ZF-<id>', () => {
  assert.equal(shipmentReference({ id: 1, external_order_number: '#L-K7Q2XM' }), 'L-K7Q2XM');
  assert.equal(shipmentReference({ id: 9, external_order_number: 'con espacio' }), 'ZF-9');
});

test('contenido: cantidades y productos en 200 caracteres', () => {
  assert.equal(contentSummary([{ description: 'Polo negro M', quantity: '2.0000' }, { description: 'Gorra', quantity: 1 }]), '2× Polo negro M, 1× Gorra');
  assert.equal(contentSummary([], 'Envío'), 'Envío');
  assert.ok(contentSummary(Array.from({ length: 30 }, () => ({ description: 'Producto largo de prueba', quantity: 1 }))).length <= 200);
});

test('cuerpo del envío: entrega sin cobro, recojo en el almacén, fecha y distrito del catálogo', () => {
  const { body, missing, district } = buildShipmentBody({
    order: storeOrder(),
    items: [{ description: 'Polo negro M', quantity: 2 }],
    account: ACCOUNT,
    districts: DISTRICTS,
    options: { now: new Date('2026-12-05T15:00:00Z') },
  });
  assert.deepEqual(missing, []);
  assert.equal(district, 'Santiago de Surco');
  assert.deepEqual(body, {
    marca: 'M-SBAHVN',
    referencia_externa: 'L-K7Q2XM',
    destinatario: { nombre: 'Ana Ruiz', telefono: '987654321' },
    direccion: { linea: 'Av. Larco 123, Dpto 402', distrito: 'Santiago de Surco' },
    servicio: 'entrega',
    tamano: 'estandar',
    contenido: '2× Polo negro M',
    cobro: { monto: 0, metodo: 'no_cobrar' },
    fecha_envio: '2026-12-07',
    recojo: { direccion: 'D-A5DS9N', turno: 'manana' },
    observaciones: 'Frente al parque',
  });
});

test('cuerpo del envío: el operador corrige distrito, turno, tamaño y fecha; sin distrito no se envía', () => {
  const corrected = buildShipmentBody({
    order: storeOrder({ shipping: { ...storeOrder().shipping, district: 'Lima', location: '-12.1219, -77.0297' } }),
    account: ACCOUNT,
    districts: DISTRICTS,
    options: { district: 'Miraflores', turno: 'tarde', tamano: 'a4', fechaEnvio: '2026-12-09', linea: '  Jr. Ica 330, interior 2, puerta azul ' },
  });
  assert.equal(corrected.body.direccion.distrito, 'Miraflores');
  assert.equal(corrected.body.direccion.linea, 'Jr. Ica 330, interior 2, puerta azul');
  assert.equal(corrected.body.direccion.lat, -12.1219);
  assert.equal(corrected.body.recojo.turno, 'tarde');
  assert.equal(corrected.body.tamano, 'a4');
  assert.equal(corrected.body.fecha_envio, '2026-12-09');
  const missing = buildShipmentBody({
    order: storeOrder({ shipping: { ...storeOrder().shipping, district: 'Lima' } }),
    account: ACCOUNT,
    districts: DISTRICTS,
  });
  assert.deepEqual(missing.missing, ['distrito de Lima o Callao']);
});

test('se puede crear: solo tienda web, envío a domicilio, antes de salir y sin envío vigente', () => {
  assert.equal(creationBlocker(storeOrder()), null);
  assert.match(creationBlocker(storeOrder({ channel_code: 'falabella' })), /tienda web/);
  assert.match(creationBlocker(storeOrder({ shipping: { type: 'recojo' } })), /recojo/);
  assert.match(creationBlocker(storeOrder({ fulfillment_status: 'shipped' })), /salió/);
  assert.match(creationBlocker(storeOrder({ order_status: 'cancelled' })), /cancelado/);
  assert.match(creationBlocker(storeOrder({ metadata: { dinsides: { codigo: 'K7M2QX', estado: 'registrado' } } })), /K7M2QX/);
  assert.equal(creationBlocker(storeOrder({ metadata: { dinsides: { codigo: 'K7M2QX', estado: 'anulado' } } })), null);
});

test('idempotencia: misma clave por intento; tras anular, el siguiente intento usa otra', () => {
  assert.equal(nextAttempt(storeOrder()), 0);
  assert.equal(nextAttempt(storeOrder({ metadata: { dinsides: { codigo: 'A', estado: 'registrado', intento: 0 } } })), 0);
  assert.equal(nextAttempt(storeOrder({ metadata: { dinsides: { codigo: 'A', estado: 'anulado', intento: 0 } } })), 1);
  assert.equal(creationKey(77, 1), 'zf-dinsides-77-1');
});

test('estados: en ruta marca enviado y entregado completa el despacho', () => {
  assert.deepEqual(stepsForState('registrado', 'ready_to_ship'), []);
  assert.deepEqual(stepsForState('en_ruta', 'ready_to_ship'), ['ship']);
  assert.deepEqual(stepsForState('en_ruta', 'shipped'), []);
  assert.deepEqual(stepsForState('entregado', 'ready_to_ship'), ['ship', 'deliver']);
  assert.deepEqual(stepsForState('entregado', 'shipped'), ['deliver']);
  assert.deepEqual(stepsForState('entregado', 'delivered'), []);
  assert.deepEqual(stepsForState('rechazado', 'shipped'), []);
  assert.deepEqual(stepsForState('en_ruta', 'cancelled'), []);
});

test('convención de envío: solo productos Courier a Lima con Dinsides de courier de Lima', () => {
  assert.equal(isDinsidesCourierOrder({ carrier: 'dinsides', reason: 'courier' }), true);
  assert.equal(courierBlocker({ carrier: 'dinsides', reason: 'courier' }), null);
  assert.equal(isDinsidesCourierOrder({ carrier: 'dinsides', reason: 'provincia' }), false);
  assert.match(courierBlocker({ carrier: 'nosotros', reason: 'express' }), /Express/);
  assert.match(courierBlocker({ carrier: null, reason: 'mixed' }), /mezcla/);
  assert.match(courierBlocker({ carrier: null, reason: 'untyped' }), /Tipo de envío/);
  assert.match(courierBlocker({ carrier: 'shaloom', reason: 'provincia' }), /Lima y Callao/);
  assert.match(courierBlocker({ carrier: null, reason: 'no_rule' }), /courier para este destino/);
  assert.match(courierBlocker({ carrier: 'olva', reason: 'courier' }), /no es Dinsides/);
  assert.match(courierBlocker(null), /Tipo de envío/);
});

// ── Cliente HTTP ──

function fakeFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    const { status = 200, body = {}, headers = {}, pdf } = await handler(url, init);
    const responseHeaders = new Headers(headers);
    if (pdf) return new Response(pdf, { status, headers: { 'content-type': 'application/pdf', ...headers } });
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: responseHeaders });
  };
  return { fetchImpl, calls };
}

test('clave: prefijo de modo, pista sin secreto y redacción en mensajes', () => {
  assert.equal(keyMode(TEST_KEY), 'test');
  assert.equal(keyMode('dk_prod_x'), null);
  assert.equal(keyHint(TEST_KEY), `dk_test_…${TEST_KEY.slice(-4)}`);
  assert.equal(redactKey(`fallo con ${TEST_KEY}`), 'fallo con dk_test_…');
  assert.throws(() => createDinsidesClient({ apiKey: 'sk_otra' }), DinsidesApiError);
});

test('cliente: Bearer, Idempotency-Key, Content-Length y respuesta repetida', async () => {
  const { fetchImpl, calls } = fakeFetch(() => ({
    status: 201,
    body: { codigo: 'TEST-HIRQE5', estado: 'registrado' },
    headers: { 'idempotent-replayed': 'true', 'x-request-id': 'req_1' },
  }));
  const client = createDinsidesClient({ apiKey: TEST_KEY, fetchImpl });
  const result = await client.crearEnvio({ marca: 'M-1' }, 'zf-dinsides-1-0');
  assert.equal(result.data.codigo, 'TEST-HIRQE5');
  assert.equal(result.replayed, true);
  assert.equal(calls[0].url, 'https://api-tiendas.dinsides.com/v1/envios');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers.Authorization, `Bearer ${TEST_KEY}`);
  assert.equal(calls[0].init.headers['Idempotency-Key'], 'zf-dinsides-1-0');
  assert.equal(calls[0].init.headers['Content-Length'], String(Buffer.byteLength('{"marca":"M-1"}')));
  assert.equal(calls[0].init.redirect, 'manual');
});

test('cliente: problem+json con código, campos, request_id y referencia existente', async () => {
  const { fetchImpl } = fakeFetch(() => ({
    status: 409,
    body: {
      status: 409,
      code: 'REFERENCIA_DUPLICADA',
      detail: 'Ya hay un envío con esa referencia_externa en esta marca.',
      request_id: 'req_dup',
      reintentable: false,
      codigo_existente: 'K7M2QX',
    },
  }));
  const client = createDinsidesClient({ apiKey: TEST_KEY, fetchImpl });
  await assert.rejects(client.crearEnvio({}, 'k'), (error) => {
    assert.equal(error.code, 'REFERENCIA_DUPLICADA');
    assert.equal(error.requestId, 'req_dup');
    assert.equal(error.codigoExistente, 'K7M2QX');
    assert.equal(error.retryable, false);
    return true;
  });
  const validation = fakeFetch(() => ({
    status: 422,
    body: { code: 'VALIDACION', detail: 'Hay 1 campo con error.', errores: [{ campo: 'fecha_envio', codigo: 'REQUERIDO', mensaje: 'El campo es obligatorio.' }] },
  }));
  await assert.rejects(
    createDinsidesClient({ apiKey: TEST_KEY, fetchImpl: validation.fetchImpl }).validarEnvio({}),
    /fecha_envio: El campo es obligatorio/,
  );
});

test('cliente: etiqueta en PDF y consulta de listados con query', async () => {
  const { fetchImpl, calls } = fakeFetch((url) => (url.includes('/etiqueta')
    ? { pdf: Buffer.from('%PDF-1.7') }
    : { body: { datos: [], siguiente_cursor: null } }));
  const client = createDinsidesClient({ apiKey: TEST_KEY, fetchImpl });
  const pdf = await client.etiqueta('TEST-HIRQE5', 'a4_9');
  assert.equal(pdf.toString(), '%PDF-1.7');
  assert.match(calls[0].url, /\/envios\/TEST-HIRQE5\/etiqueta\?formato=a4_9$/);
  assert.equal(calls[0].init.headers.Accept, 'application/pdf');
  await client.listarEnvios({ desde: '2026-11-01', hasta: '2026-12-01', limite: 100, cursor: undefined });
  assert.match(calls[1].url, /\/envios\?desde=2026-11-01&hasta=2026-12-01&limite=100$/);
});

// ── Servicio con base de datos simulada ──

function cuentaLimbo(overrides = {}) {
  return {
    modo: 'test',
    marcas: [{
      alias: 'M-SBAHVN',
      nombre: 'LIMBO PERU',
      puede_escribir: true,
      direcciones_recojo: [{ alias: 'D-A5DS9N', nombre: 'Principal', linea: 'Calle Las Almendras', distrito: 'San Juan de Miraflores', predeterminada: true, tiene_cobertura: true }],
      turnos: [{ codigo: 'manana', nombre: 'Mañana', hora_corte: '23:00' }, { codigo: 'tarde', nombre: 'Tarde', hora_corte: '15:00' }],
    }],
    metodos_pago: [{ codigo: 'no_cobrar', nombre: 'No cobrar' }, { codigo: 'efectivo', nombre: 'Efectivo' }],
    ...overrides,
  };
}

function fakeClient(overrides = {}) {
  const calls = [];
  const client = {
    cuenta: async () => cuentaLimbo(),
    distritos: async () => DISTRICTS.map((distrito) => ({ distrito, tiene_cobertura: true })),
    motivosAnulacion: async () => [{ codigo: 'A-W6EGBH', nombre: 'POR TIENDA' }],
    validarEnvio: async () => ({ valido: true }),
    crearEnvio: async (body, key) => {
      calls.push({ op: 'crear', body, key });
      return { data: { codigo: 'TEST-HIRQE5', referencia_externa: body.referencia_externa, estado: 'registrado', fecha_envio: body.fecha_envio, turno: 'manana', precio: { monto: 10, moneda: 'PEN' } } };
    },
    anularEnvio: async (codigo, body, key) => {
      calls.push({ op: 'anular', codigo, body, key });
      return { data: { codigo, estado: 'anulado', anulado_en: '2026-12-05T10:34:32-05:00' } };
    },
    listarEnvios: async () => ({ datos: [], siguiente_cursor: null }),
    ...overrides,
  };
  return { client, calls, createClient: () => client };
}

function accountDbRow(overrides = {}) {
  return {
    company_id: 3,
    api_key_encrypted: encryptSecret(TEST_KEY, ENV),
    key_hint: keyHint(TEST_KEY),
    mode: 'test',
    brand_alias: 'M-SBAHVN',
    brand_name: 'LIMBO PERU',
    pickup_alias: 'D-A5DS9N',
    default_turno: 'manana',
    cuenta: cuentaLimbo(),
    districts: DISTRICTS,
    active: true,
    ...overrides,
  };
}

/** Pool simulado: responde por patrón de SQL y registra cada consulta. */
function fakeDb({
  order = storeOrder(),
  account = accountDbRow(),
  orders = [],
  locked = true,
  activeAccounts,
  items = [{ description: 'Polo negro M', quantity: '2.0000', shipping_type: 'courier' }],
} = {}) {
  const queries = [];
  const db = {
    queries,
    async query(sql, params = []) {
      queries.push({ sql, params });
      if (/pg_try_advisory_lock/.test(sql)) return { rows: [{ ok: locked }] };
      if (/pg_advisory_unlock/.test(sql)) return { rows: [] };
      if (/from orders o\s+join order_channel_accounts/.test(sql)) return { rows: order ? [order] : [] };
      if (/from order_items/.test(sql)) return { rows: items };
      if (/from dinsides_accounts where company_id/.test(sql)) return { rows: account ? [account] : [] };
      if (/from dinsides_accounts where active and mode='live'/.test(sql)) return { rows: account ? [account] : [] };
      if (/from dinsides_accounts where active order by/.test(sql)) return { rows: activeAccounts ?? (account ? [account] : []) };
      if (/metadata->'dinsides'->>'codigo' = any/.test(sql)) return { rows: orders };
      return { rows: [], rowCount: 1 };
    },
  };
  return db;
}

test('probar cuenta: marca con escritura, recojo predeterminado, no_cobrar y distritos ordenados', async () => {
  const { createClient } = fakeClient();
  const probe = await probeDinsides(TEST_KEY, {}, { createClient });
  assert.equal(probe.mode, 'test');
  assert.equal(probe.brand.alias, 'M-SBAHVN');
  assert.equal(probe.pickup.alias, 'D-A5DS9N');
  assert.equal(probe.defaultTurno, 'manana');
  assert.equal(probe.districts[0], 'Breña');
  assert.deepEqual(probe.cuenta.motivos_anulacion, [{ codigo: 'A-W6EGBH', nombre: 'POR TIENDA' }]);
  const sinNoCobrar = fakeClient({ cuenta: async () => cuentaLimbo({ metodos_pago: [{ codigo: 'efectivo' }] }) });
  await assert.rejects(probeDinsides(TEST_KEY, {}, { createClient: sinNoCobrar.createClient }), /No cobrar/);
  const rechazada = fakeClient({ cuenta: async () => { throw new DinsidesApiError({ status: 401, code: 'NO_AUTENTICADO', message: 'No autenticado', requestId: 'req_x' }); } });
  await assert.rejects(probeDinsides(TEST_KEY, {}, { createClient: rechazada.createClient }), /rechazó la clave \(401\)/);
});

test('crear envío: llama con la clave estable, guarda el código en el pedido y deja evento', async () => {
  const db = fakeDb();
  const { createClient, calls } = fakeClient();
  const steps = [];
  const result = await createDinsidesShipment(
    { orderId: 77, actor: 'operador@limbo.pe' },
    {
      db,
      createClient,
      env: ENV,
      now: () => new Date('2026-12-05T15:00:00Z'),
      markStep: async (input) => { steps.push(input); return { fulfillmentStatus: 'ready_to_ship' }; },
    },
  );
  assert.deepEqual(steps, [
    { orderId: 77, step: 'confirm', markedBy: 'operador@limbo.pe' },
    { orderId: 77, step: 'ready', markedBy: 'operador@limbo.pe' },
  ], 'confirma y queda listo para enviar, como Falabella');
  assert.equal(result.fulfillmentStatus, 'ready_to_ship');
  assert.equal(result.shipment.codigo, 'TEST-HIRQE5');
  assert.equal(result.shipment.modo, 'test');
  assert.equal(result.shipment.fechaEnvio, '2026-12-07');
  assert.equal(calls[0].key, 'zf-dinsides-77-0');
  assert.equal(calls[0].body.direccion.distrito, 'Santiago de Surco');
  const update = db.queries.find((entry) => /update orders set\s+metadata = metadata \|\| jsonb_build_object\('dinsides'/.test(entry.sql));
  assert.ok(update, 'guarda metadata.dinsides');
  assert.equal(JSON.parse(update.params[1]).codigo, 'TEST-HIRQE5');
  assert.equal(update.params[2], 'dinsides');
  assert.ok(db.queries.some((entry) => /insert into order_events/.test(entry.sql) && entry.params[1] === 'order.dinsides_created'));
  assert.ok(db.queries.some((entry) => /pg_advisory_unlock/.test(entry.sql)), 'libera el lock');
});

test('crear envío: si Dinsides ya tiene la referencia, adopta ese código; sin lock no llama', async () => {
  const duplicate = fakeClient({
    crearEnvio: async () => { throw new DinsidesApiError({ status: 409, code: 'REFERENCIA_DUPLICADA', message: 'dup', codigoExistente: 'K7M2QX' }); },
  });
  const result = await createDinsidesShipment({ orderId: 77 }, { db: fakeDb(), createClient: duplicate.createClient, env: ENV, markStep: async () => ({}) });
  assert.equal(result.shipment.codigo, 'K7M2QX');
  assert.equal(result.shipment.adoptado, true);
  const busy = fakeClient();
  await assert.rejects(createDinsidesShipment({ orderId: 77 }, { db: fakeDb({ locked: false }), createClient: busy.createClient, env: ENV }), /Ya se está creando/);
  assert.equal(busy.calls.length, 0);
});

test('crear envío: sin distrito reconocible no llama a Dinsides y dice qué falta', async () => {
  const { createClient, calls } = fakeClient();
  const order = storeOrder({ shipping: { ...storeOrder().shipping, district: 'Lima' } });
  await assert.rejects(
    createDinsidesShipment({ orderId: 77 }, { db: fakeDb({ order }), createClient, env: ENV }),
    /Falta distrito de Lima o Callao/,
  );
  assert.equal(calls.length, 0);
});

test('crear envío: no llama a Dinsides si el pedido no es Courier de Dinsides', async () => {
  const cases = [
    [{ items: [{ description: 'Silla', quantity: 1, shipping_type: 'express' }] }, /Express/],
    [{ items: [{ description: 'Polo', quantity: 1, shipping_type: 'courier' }, { description: 'Silla', quantity: 1, shipping_type: 'express' }] }, /mezcla/],
    [{ items: [{ description: 'Polo', quantity: 1, shipping_type: null }] }, /Tipo de envío/],
    [{ order: storeOrder({ account_settings: { shippingCouriers: { lima: 'olva' } } }) }, /no es Dinsides/],
    [{ order: storeOrder({ account_settings: {} }) }, /courier para este destino/],
    [{ order: storeOrder({ shipping: { ...storeOrder().shipping, zone: 'provincia', district: 'Arequipa' } }) }, /Lima y Callao/],
  ];
  for (const [options, message] of cases) {
    const { createClient, calls } = fakeClient();
    await assert.rejects(createDinsidesShipment({ orderId: 77 }, { db: fakeDb(options), createClient, env: ENV }), { code: 'REPARTO_NO_DINSIDES', message });
    assert.equal(calls.length, 0);
  }
});

test('anular: motivo del catálogo, clave estable por código y estado anulado en el pedido', async () => {
  const order = storeOrder({ metadata: { dinsides: { codigo: 'TEST-HIRQE5', estado: 'registrado', intento: 0 } } });
  const db = fakeDb({ order });
  const { createClient, calls } = fakeClient();
  const result = await cancelDinsidesShipment({ orderId: 77, motivo: 'A-W6EGBH' }, { db, createClient, env: ENV });
  assert.equal(result.shipment.estado, 'anulado');
  assert.deepEqual(calls[0], { op: 'anular', codigo: 'TEST-HIRQE5', body: { motivo: 'A-W6EGBH' }, key: 'zf-dinsides-anular-TEST-HIRQE5' });
  await assert.rejects(cancelDinsidesShipment({ orderId: 77, motivo: '' }, { db, createClient, env: ENV }), /motivo/);
});

test('estados: en ruta y entregado avanzan el despacho con Dinsides como transportista', async () => {
  const orders = [
    { id: 1, fulfillment_status: 'ready_to_ship', metadata: { dinsides: { codigo: 'AAA111', estado: 'registrado' } } },
    { id: 2, fulfillment_status: 'shipped', metadata: { dinsides: { codigo: 'BBB222', estado: 'en_ruta' } } },
    { id: 3, fulfillment_status: 'ready_to_ship', metadata: { dinsides: { codigo: 'CCC333', estado: 'registrado' } } },
  ];
  const db = fakeDb({ account: accountDbRow({ mode: 'live' }), orders });
  const { createClient } = fakeClient({
    listarEnvios: async () => ({
      datos: [
        { codigo: 'AAA111', estado: 'en_ruta' },
        { codigo: 'BBB222', estado: 'entregado' },
        { codigo: 'CCC333', estado: 'registrado' },
      ],
      siguiente_cursor: null,
    }),
  });
  const steps = [];
  const summary = await syncDinsidesStatuses({
    db,
    createClient,
    env: ENV,
    markStep: async (input) => { steps.push(input); },
  });
  assert.deepEqual(summary, { accounts: 1, updated: 2, advanced: 2, errors: 0 });
  assert.deepEqual(steps.map((entry) => [entry.orderId, entry.step, entry.carrier, entry.trackingNumber]), [
    [1, 'ship', 'dinsides', 'AAA111'],
    [2, 'deliver', 'dinsides', 'BBB222'],
  ]);
});

// ── Línea de tiempo de estados ──

const NOW = new Date('2026-12-05T15:00:00Z');
const NOW_ISO = NOW.toISOString();

function metadataUpdate(db) {
  return db.queries.find((entry) => /update orders set\s+metadata = metadata \|\| jsonb_build_object\('dinsides'/.test(entry.sql));
}

function stateUpdates(db) {
  return db.queries.filter((entry) => /jsonb_set\(\s*(?:o\.)?metadata, '\{dinsides\}'/.test(entry.sql));
}

test('línea de tiempo: al crear empieza de cero con fuente zentofact aunque hubo un envío anulado', async () => {
  const order = storeOrder({
    metadata: { dinsides: { codigo: 'TEST-OLD111', estado: 'anulado', intento: 0, anuladoEn: '2026-12-04T10:00:00.000Z', estados: [{ estado: 'registrado', en: 'x', fuente: 'zentofact' }, { estado: 'anulado', en: 'y', fuente: 'zentofact' }] } },
  });
  const db = fakeDb({ order });
  const { createClient } = fakeClient();
  const result = await createDinsidesShipment({ orderId: 77 }, { db, createClient, env: ENV, now: () => NOW, markStep: async () => ({}) });
  assert.deepEqual(result.shipment.estados, [{ estado: 'registrado', en: NOW_ISO, fuente: 'zentofact' }]);
  assert.deepEqual(result.shipment.historial, [{ codigo: 'TEST-OLD111', estado: 'anulado', anuladoEn: '2026-12-04T10:00:00.000Z' }]);
  assert.deepEqual(JSON.parse(metadataUpdate(db).params[1]).estados, result.shipment.estados);
});

test('línea de tiempo: anular agrega anulado con fuente zentofact', async () => {
  const estados = [{ estado: 'registrado', en: '2026-12-05T10:00:00.000Z', fuente: 'zentofact' }];
  const order = storeOrder({ metadata: { dinsides: { codigo: 'TEST-HIRQE5', estado: 'registrado', intento: 0, estados } } });
  const db = fakeDb({ order });
  const { createClient } = fakeClient();
  const result = await cancelDinsidesShipment({ orderId: 77, motivo: 'A-W6EGBH' }, { db, createClient, env: ENV, now: () => NOW });
  assert.deepEqual(result.shipment.estados, [...estados, { estado: 'anulado', en: NOW_ISO, fuente: 'zentofact' }]);
  assert.deepEqual(JSON.parse(metadataUpdate(db).params[1]).estados, result.shipment.estados);
});

test('línea de tiempo: la sincronización anexa cada cambio con fuente dinsides sin pisar el resto', async () => {
  const orders = [{ id: 1, fulfillment_status: 'ready_to_ship', metadata: { dinsides: { codigo: 'AAA111', estado: 'registrado' } } }];
  const db = fakeDb({ account: accountDbRow({ mode: 'live' }), orders });
  const { createClient } = fakeClient({ listarEnvios: async () => ({ datos: [{ codigo: 'AAA111', estado: 'en_ruta' }], siguiente_cursor: null }) });
  await syncDinsidesStatuses({ db, createClient, env: ENV, now: () => NOW, markStep: async () => ({}) });
  const [update] = stateUpdates(db);
  assert.match(update.sql, /coalesce\(o\.metadata->'dinsides'->'estados', '\[\]'::jsonb\) \|\| \$3::jsonb/);
  assert.deepEqual(JSON.parse(update.params[1]), { estado: 'en_ruta', estadoEn: NOW_ISO });
  assert.deepEqual(JSON.parse(update.params[2]), [{ estado: 'en_ruta', en: NOW_ISO, fuente: 'dinsides' }]);
  const event = db.queries.find((entry) => /insert into order_events/.test(entry.sql) && entry.params[1] === 'order.dinsides_state');
  assert.equal(JSON.parse(event.params[4]).fuente, 'dinsides');
});

test('línea de tiempo: la sincronización guarda las horas reales de Dinsides y los estados intermedios', async () => {
  const known = { estado: 'registrado', en: '2026-12-04T19:21:48-05:00', fuente: 'dinsides' };
  const orders = [{ id: 1, fulfillment_status: 'shipped', metadata: { dinsides: { codigo: 'E0FVXW', estado: 'en_ruta', estados: [known] } } }];
  const db = fakeDb({ account: accountDbRow({ mode: 'live' }), orders });
  const consultas = [];
  const { createClient } = fakeClient({
    listarEnvios: async () => ({ datos: [{ codigo: 'E0FVXW', estado: 'entregado' }], siguiente_cursor: null }),
    consultarEnvio: async (codigo) => {
      consultas.push(codigo);
      return remoteShipment({
        estado: 'entregado',
        linea_de_tiempo: [
          { estado: 'registrado', fecha: '2026-12-04T19:21:48-05:00' },
          { estado: 'en_preparacion', fecha: '2026-12-05T06:51:58-05:00' },
          { estado: 'entregado', fecha: '2026-12-05T15:51:21-05:00' },
        ],
      });
    },
  });
  await syncDinsidesStatuses({ db, createClient, env: ENV, now: () => NOW, markStep: async () => ({}) });
  assert.deepEqual(consultas, ['E0FVXW']);
  const [update] = stateUpdates(db);
  assert.deepEqual(JSON.parse(update.params[1]), { estado: 'entregado', estadoEn: '2026-12-05T15:51:21-05:00' });
  assert.deepEqual(JSON.parse(update.params[2]), [
    { estado: 'en_preparacion', en: '2026-12-05T06:51:58-05:00', fuente: 'dinsides' },
    { estado: 'entregado', en: '2026-12-05T15:51:21-05:00', fuente: 'dinsides' },
  ]);
});

test('línea de tiempo: si el detalle falla, la sincronización usa la hora de la lectura', async () => {
  const orders = [{ id: 1, fulfillment_status: 'ready_to_ship', metadata: { dinsides: { codigo: 'AAA111', estado: 'registrado' } } }];
  const db = fakeDb({ account: accountDbRow({ mode: 'live' }), orders });
  const { createClient } = fakeClient({
    listarEnvios: async () => ({ datos: [{ codigo: 'AAA111', estado: 'en_ruta' }], siguiente_cursor: null }),
    consultarEnvio: async () => { throw new Error('timeout'); },
  });
  await syncDinsidesStatuses({ db, createClient, env: ENV, now: () => NOW, markStep: async () => ({}) });
  assert.deepEqual(JSON.parse(stateUpdates(db)[0].params[2]), [{ estado: 'en_ruta', en: NOW_ISO, fuente: 'dinsides' }]);
});

test('anulado en Dinsides: la sincronización guarda anuladoEn con la hora real de Dinsides', async () => {
  const orders = [{ id: 1, fulfillment_status: 'ready_to_ship', metadata: { dinsides: { codigo: 'HJJD7G', estado: 'registrado', estados: [{ estado: 'registrado', en: '2026-12-11T09:00:00-05:00', fuente: 'zentofact' }] } } }];
  const db = fakeDb({ account: accountDbRow({ mode: 'live' }), orders });
  const { createClient } = fakeClient({
    listarEnvios: async () => ({ datos: [{ codigo: 'HJJD7G', estado: 'anulado' }], siguiente_cursor: null }),
    consultarEnvio: async () => remoteShipment({
      estado: 'anulado',
      linea_de_tiempo: [
        { estado: 'registrado', fecha: '2026-12-11T09:00:00-05:00' },
        { estado: 'anulado', fecha: '2026-12-11T17:19:58-05:00' },
      ],
    }),
  });
  await syncDinsidesStatuses({ db, createClient, env: ENV, now: () => NOW, markStep: async () => ({}) });
  const [update] = stateUpdates(db);
  assert.deepEqual(JSON.parse(update.params[1]), {
    estado: 'anulado',
    estadoEn: '2026-12-11T17:19:58-05:00',
    anuladoEn: '2026-12-11T17:19:58-05:00',
    anuladoPor: 'Dinsides',
    anuladoOrigen: 'dinsides',
  });
  const event = db.queries.find((entry) => /insert into order_events/.test(entry.sql) && entry.params[1] === 'order.dinsides_state');
  assert.equal(JSON.parse(event.params[4]).origen, 'dinsides');
  assert.equal(event.params[5], 'sync');
});

test('anulado en Dinsides: applyDinsidesState no pisa un anuladoEn existente y lo refleja en el envío', async () => {
  const order = { id: 1, channel_code: 'manual', fulfillment_status: 'ready_to_ship', metadata: { dinsides: { codigo: 'HJJD7G', estado: 'registrado' } } };
  const db = fakeDb();
  const result = await applyDinsidesState(db, order, 'anulado', 'dinsides', { now: () => NOW }, {
    remoteTimeline: [{ estado: 'anulado', fecha: '2026-12-11T17:19:58-05:00' }],
  });
  assert.equal(result.shipment.anuladoEn, '2026-12-11T17:19:58-05:00');
  assert.equal(result.shipment.anuladoPor, 'Dinsides');
  const kept = { ...order, metadata: { dinsides: { ...order.metadata.dinsides, anuladoEn: '2026-12-11T17:00:00.000Z', anuladoPor: 'ana' } } };
  const again = await applyDinsidesState(fakeDb(), kept, 'anulado', 'dinsides', { now: () => NOW });
  assert.equal(again.shipment.anuladoEn, '2026-12-11T17:00:00.000Z');
  assert.equal(again.shipment.anuladoPor, 'ana');
});

test('historial: un envío anulado por la sincronización sin anuladoEn guarda la hora de su paso anulado', async () => {
  const order = storeOrder({
    metadata: { dinsides: {
      codigo: 'HJJD7G', estado: 'anulado', intento: 0, estadoEn: '2026-12-11T22:20:05.000Z',
      estados: [
        { estado: 'registrado', en: '2026-12-11T09:00:00-05:00', fuente: 'zentofact' },
        { estado: 'anulado', en: '2026-12-11T17:19:58-05:00', fuente: 'dinsides' },
      ],
    } },
  });
  const { createClient } = fakeClient();
  const result = await createDinsidesShipment({ orderId: 77 }, { db: fakeDb({ order }), createClient, env: ENV, now: () => NOW, markStep: async () => ({}) });
  assert.deepEqual(result.shipment.historial, [{ codigo: 'HJJD7G', estado: 'anulado', anuladoEn: '2026-12-11T17:19:58-05:00' }]);
  const sinPasos = storeOrder({ metadata: { dinsides: { codigo: 'HJJD7G', estado: 'anulado', intento: 0, estadoEn: '2026-12-11T22:20:05.000Z' } } });
  const fallback = await createDinsidesShipment({ orderId: 77 }, { db: fakeDb({ order: sinPasos }), createClient, env: ENV, now: () => NOW, markStep: async () => ({}) });
  assert.equal(fallback.shipment.historial[0].anuladoEn, '2026-12-11T22:20:05.000Z');
});

// ── Simulador (modo prueba) ──

function testShipmentOrder(fulfillment_status, dinsides = {}) {
  return storeOrder({
    fulfillment_status,
    metadata: { dinsides: { codigo: 'TEST-HIRQE5', estado: 'registrado', modo: 'test', estados: [{ estado: 'registrado', en: '2026-12-05T10:00:00.000Z', fuente: 'zentofact' }], ...dinsides } },
  });
}

test('simular: rechaza envíos live, códigos reales y estados no permitidos sin llamar a Dinsides', async () => {
  const { createClient, calls } = fakeClient();
  const live = fakeDb({ order: testShipmentOrder('ready_to_ship', { modo: 'live', codigo: 'K7M2QX' }) });
  await assert.rejects(
    simulateDinsidesState({ orderId: 77, estado: 'en_ruta' }, { db: live, createClient, env: ENV }),
    (error) => error.status === 409 && /Solo se simula en modo prueba/.test(error.message),
  );
  assert.equal(stateUpdates(live).length, 0);
  const realCode = fakeDb({ order: testShipmentOrder('ready_to_ship', { codigo: 'K7M2QX' }) });
  await assert.rejects(simulateDinsidesState({ orderId: 77, estado: 'en_ruta' }, { db: realCode, createClient, env: ENV }), /Solo se simula en modo prueba/);
  await assert.rejects(simulateDinsidesState({ orderId: 77, estado: 'anulado' }, { db: fakeDb(), createClient, env: ENV }), /inválido/);
  const cancelled = fakeDb({ order: testShipmentOrder('ready_to_ship', { estado: 'anulado' }) });
  await assert.rejects(simulateDinsidesState({ orderId: 77, estado: 'en_ruta' }, { db: cancelled, createClient, env: ENV }), /no tiene un envío vigente/);
  await assert.rejects(simulateDinsidesState({ orderId: 77, estado: 'en_ruta' }, { db: fakeDb({ order: testShipmentOrder('ready_to_ship'), locked: false }), createClient, env: ENV }), /Ya se está/);
  assert.equal(calls.length, 0);
});

test('simular en ruta: avanza a enviado con Dinsides como transportista y registra fuente simulado', async () => {
  const db = fakeDb({ order: testShipmentOrder('ready_to_ship') });
  const steps = [];
  const result = await simulateDinsidesState(
    { orderId: 77, estado: 'en_ruta', actor: 'operador@limbo.pe' },
    { db, env: ENV, now: () => NOW, markStep: async (input) => { steps.push(input); return { fulfillmentStatus: 'shipped' }; } },
  );
  assert.deepEqual(steps, [{ orderId: 77, step: 'ship', carrier: 'dinsides', trackingNumber: 'TEST-HIRQE5', markedBy: 'operador@limbo.pe' }]);
  assert.equal(result.shipment.estado, 'en_ruta');
  assert.equal(result.fulfillmentStatus, 'shipped');
  assert.deepEqual(result.shipment.estados.at(-1), { estado: 'en_ruta', en: NOW_ISO, fuente: 'simulado' });
  assert.deepEqual(JSON.parse(stateUpdates(db)[0].params[2]), [{ estado: 'en_ruta', en: NOW_ISO, fuente: 'simulado' }]);
  const event = db.queries.find((entry) => /insert into order_events/.test(entry.sql) && entry.params[1] === 'order.dinsides_state');
  assert.deepEqual(JSON.parse(event.params[4]), { codigo: 'TEST-HIRQE5', estado: 'en_ruta', anterior: 'registrado', fuente: 'simulado' });
  assert.equal(event.params[2], 'operador@limbo.pe');
  assert.ok(db.queries.some((entry) => /pg_advisory_unlock/.test(entry.sql)), 'libera el lock');
});

test('simular entregado: completa ship+deliver o solo deliver según el despacho; rechazado no avanza', async () => {
  const cases = [
    ['ready_to_ship', 'registrado', 'entregado', ['ship', 'deliver']],
    ['shipped', 'en_ruta', 'entregado', ['deliver']],
    ['shipped', 'en_ruta', 'rechazado', []],
  ];
  for (const [fulfillment, current, estado, expected] of cases) {
    const steps = [];
    const result = await simulateDinsidesState(
      { orderId: 77, estado },
      { db: fakeDb({ order: testShipmentOrder(fulfillment, { estado: current }) }), env: ENV, now: () => NOW, markStep: async (input) => { steps.push(input); return {}; } },
    );
    assert.deepEqual(steps.map((entry) => entry.step), expected, `${fulfillment} + ${estado}`);
    assert.ok(steps.every((entry) => entry.markedBy === 'Dinsides (simulado)'));
    assert.equal(result.shipment.estados.at(-1).fuente, 'simulado');
  }
});

test('clave de producción: fuera de producción no crea ni anula envíos reales', async () => {
  const live = accountDbRow({ mode: 'live' });
  const local = { ...ENV, NODE_ENV: 'development' };
  const { createClient, calls } = fakeClient();
  await assert.rejects(
    createDinsidesShipment({ orderId: 77 }, { db: fakeDb({ account: live }), createClient, env: local }),
    /no se crean ni anulan envíos reales/,
  );
  const order = storeOrder({ metadata: { dinsides: { codigo: 'K7M2QX', estado: 'registrado', modo: 'live' } } });
  await assert.rejects(
    cancelDinsidesShipment({ orderId: 77, motivo: 'A-W6EGBH' }, { db: fakeDb({ order, account: live }), createClient, env: local }),
    /no se crean ni anulan envíos reales/,
  );
  assert.equal(calls.length, 0);
  const allowed = await createDinsidesShipment(
    { orderId: 77 },
    { db: fakeDb({ account: live }), createClient, env: { ...local, DINSIDES_ALLOW_LIVE_WRITES: 'true' }, markStep: async () => ({}) },
  );
  assert.ok(allowed.shipment.codigo);
  const prod = await createDinsidesShipment(
    { orderId: 77 },
    { db: fakeDb({ account: live }), createClient, env: { ...ENV, RAILWAY_ENVIRONMENT_NAME: 'production' }, markStep: async () => ({}) },
  );
  assert.ok(prod.shipment.codigo);
});

// ── Asociar un envío existente ──

function remoteShipment(overrides = {}) {
  return {
    codigo: 'E0FVXW',
    marca: 'M-SBAHVN',
    referencia_externa: null,
    estado: 'entregado',
    fecha_envio: '2026-12-03',
    servicio: 'entrega',
    destinatario: { nombre: 'Ana Ruiz', telefono: '987654321' },
    direccion: { linea: 'Av. Larco 123', distrito: 'Miraflores' },
    linea_de_tiempo: [
      { estado: 'registrado', fecha: '2026-12-02T18:00:00-05:00' },
      { estado: 'en_ruta', fecha: '2026-12-03T09:10:00-05:00' },
      { estado: 'entregado', fecha: '2026-12-03T13:40:00-05:00' },
    ],
    ...overrides,
  };
}

test('asociar: normaliza código y enlace de seguimiento; enlace público salvo TEST-', () => {
  assert.equal(normalizeDinsidesCode('  e0fvxw '), 'E0FVXW');
  assert.equal(normalizeDinsidesCode('https://dinsides.com/seguimiento/e0fvxw'), 'E0FVXW');
  assert.equal(normalizeDinsidesCode('dinsides.com/seguimiento/E0FVXW?ref=wa'), 'E0FVXW');
  assert.throws(() => normalizeDinsidesCode('E0F'), /código del envío/);
  assert.throws(() => normalizeDinsidesCode('E0 FVXW'), /código del envío/);
  assert.throws(() => normalizeDinsidesCode(''), /código del envío/);
  assert.equal(dinsidesTrackingUrl('E0FVXW'), 'https://dinsides.com/seguimiento/E0FVXW');
  assert.equal(dinsidesTrackingUrl('TEST-HIRQE5'), null);
});

test('asociar: un 404 de Dinsides se explica; con clave de prueba aclara el motivo', async () => {
  const notFound = async () => { throw new DinsidesApiError({ status: 404, code: 'NO_ENCONTRADO', message: 'No existe' }); };
  const live = fakeClient({ consultarEnvio: notFound });
  await assert.rejects(
    linkDinsidesShipment({ orderId: 77, codigo: 'E0FVXW' }, { db: fakeDb({ account: accountDbRow({ mode: 'live' }) }), createClient: live.createClient, env: ENV }),
    (error) => error.status === 400 && /No encontramos el envío E0FVXW en la cuenta de Dinsides de la empresa\.$/.test(error.message),
  );
  const sandbox = fakeClient({ consultarEnvio: notFound });
  await assert.rejects(
    linkDinsidesShipment({ orderId: 77, codigo: 'E0FVXW' }, { db: fakeDb(), createClient: sandbox.createClient, env: ENV }),
    /clave de prueba/,
  );
});

test('asociar: con otro envío vigente responde 409 sin consultar Dinsides; anulado en Dinsides también 409', async () => {
  const consultas = [];
  const { createClient } = fakeClient({ consultarEnvio: async (codigo) => { consultas.push(codigo); return remoteShipment(); } });
  const order = storeOrder({ metadata: { dinsides: { codigo: 'K7M2QX', estado: 'registrado' } } });
  await assert.rejects(
    linkDinsidesShipment({ orderId: 77, codigo: 'E0FVXW' }, { db: fakeDb({ order }), createClient, env: ENV }),
    (error) => error.status === 409 && /K7M2QX/.test(error.message),
  );
  assert.equal(consultas.length, 0);
  const anulado = fakeClient({ consultarEnvio: async () => remoteShipment({ estado: 'anulado' }) });
  await assert.rejects(
    linkDinsidesShipment({ orderId: 77, codigo: 'E0FVXW' }, { db: fakeDb({ account: accountDbRow({ mode: 'live' }) }), createClient: anulado.createClient, env: ENV }),
    (error) => error.status === 409 && /anulado/.test(error.message),
  );
});

test('asociar entregado desde listo para enviar: guarda la línea de tiempo y marca ship+deliver con enlace', async () => {
  const db = fakeDb({ account: accountDbRow({ mode: 'live' }) });
  const { createClient } = fakeClient({ consultarEnvio: async () => remoteShipment() });
  const steps = [];
  // Cuenta live sin DINSIDES_ALLOW_LIVE_WRITES fuera de producción: leer sí se permite.
  const result = await linkDinsidesShipment(
    { orderId: 77, codigo: 'https://dinsides.com/seguimiento/e0fvxw', actor: 'operador@limbo.pe' },
    {
      db,
      createClient,
      env: { ...ENV, NODE_ENV: 'development' },
      now: () => NOW,
      markStep: async (input) => { steps.push(input); return { fulfillmentStatus: input.step === 'deliver' ? 'delivered' : 'shipped' }; },
    },
  );
  const url = 'https://dinsides.com/seguimiento/E0FVXW';
  assert.deepEqual(steps, [
    { orderId: 77, step: 'ship', carrier: 'dinsides', trackingNumber: 'E0FVXW', trackingUrl: url, markedBy: 'operador@limbo.pe' },
    { orderId: 77, step: 'deliver', carrier: 'dinsides', trackingNumber: 'E0FVXW', trackingUrl: url, markedBy: 'operador@limbo.pe' },
  ]);
  assert.equal(result.advanced, 2);
  assert.equal(result.fulfillmentStatus, 'delivered');
  assert.equal(result.mismatch, undefined);
  assert.equal(result.advanceError, undefined);
  const saved = JSON.parse(metadataUpdate(db).params[1]);
  assert.equal(metadataUpdate(db).params[2], 'dinsides', 'shipping.carrier = dinsides');
  assert.deepEqual(saved.estados, [
    { estado: 'registrado', en: '2026-12-02T18:00:00-05:00', fuente: 'dinsides' },
    { estado: 'en_ruta', en: '2026-12-03T09:10:00-05:00', fuente: 'dinsides' },
    { estado: 'entregado', en: '2026-12-03T13:40:00-05:00', fuente: 'dinsides' },
  ]);
  assert.equal(saved.codigo, 'E0FVXW');
  assert.equal(saved.estado, 'entregado');
  assert.equal(saved.modo, 'live');
  assert.equal(saved.asociado, true);
  assert.equal(saved.asociadoEn, NOW_ISO);
  assert.equal(saved.asociadoPor, 'operador@limbo.pe');
  assert.equal(saved.trackingUrl, url);
  assert.equal(saved.distrito, 'Miraflores');
  assert.equal(saved.destinatario, 'Ana Ruiz');
  assert.ok(db.queries.some((entry) => /insert into order_events/.test(entry.sql) && entry.params[1] === 'order.dinsides_linked'));
  assert.ok(db.queries.some((entry) => /pg_advisory_unlock/.test(entry.sql)), 'libera el lock');
});

test('asociar: avisa si la referencia no coincide, sin bloquear; un error al avanzar no deshace la asociación', async () => {
  const db = fakeDb({ account: accountDbRow({ mode: 'live' }), order: storeOrder({ fulfillment_status: 'pending' }) });
  const { createClient } = fakeClient({ consultarEnvio: async () => remoteShipment({ referencia_externa: 'L-OTRO11', estado: 'en_ruta', linea_de_tiempo: [] }) });
  const result = await linkDinsidesShipment(
    { orderId: 77, codigo: 'E0FVXW' },
    { db, createClient, env: ENV, now: () => NOW, markStep: async () => { throw new Error('Pedido retenido.'); } },
  );
  assert.match(result.mismatch, /L-OTRO11.*L-K7Q2XM/);
  assert.equal(result.advanceError, 'Pedido retenido.');
  assert.equal(result.advanced, 0);
  assert.deepEqual(result.shipment.estados, [{ estado: 'en_ruta', en: NOW_ISO, fuente: 'dinsides' }]);
  assert.ok(metadataUpdate(db), 'la asociación queda guardada');
  const same = await linkDinsidesShipment(
    { orderId: 77, codigo: 'E0FVXW' },
    { db: fakeDb({ account: accountDbRow({ mode: 'live' }), order: storeOrder({ metadata: { dinsides: { codigo: 'E0FVXW', estado: 'en_ruta' } } }) }), createClient: fakeClient({ consultarEnvio: async () => remoteShipment({ referencia_externa: 'L-K7Q2XM' }) }).createClient, env: ENV, markStep: async () => ({}) },
  );
  assert.equal(same.shipment.estado, 'entregado', 'el mismo código refresca el envío');
  assert.equal(same.mismatch, undefined);
});

test('configuración automática: DINSIDES_API_KEY + DINSIDES_COMPANY conectan la cuenta una sola vez', async () => {
  const { bootstrapDinsidesFromEnv } = await import('./bootstrap.js');
  const saved = [];
  const save = async (db, companyId, input) => { saved.push({ companyId, input }); return { mode: 'live', keyHint: keyHint(input.apiKey), districts: [] }; };
  const db = (companies, account) => ({ async query(sql) {
    if (/from companies/.test(sql)) return { rows: companies };
    if (/from dinsides_accounts/.test(sql)) return { rows: account ? [account] : [] };
    return { rows: [] };
  } });
  assert.deepEqual(await bootstrapDinsidesFromEnv(db([{ id: 1 }]), {}, { save }), { skipped: 'sin variables' });
  const env = { DINSIDES_API_KEY: TEST_KEY, DINSIDES_COMPANY: 'LIMBO' };
  assert.match((await bootstrapDinsidesFromEnv(db([]), env, { save })).skipped, /no hay una empresa/);
  assert.match((await bootstrapDinsidesFromEnv(db([{ id: 1 }, { id: 2 }]), env, { save })).skipped, /varias empresas/);
  assert.equal(saved.length, 0);
  const done = await bootstrapDinsidesFromEnv(db([{ id: 1 }]), env, { save });
  assert.equal(done.companyId, 1);
  assert.equal(saved[0].input.apiKey, TEST_KEY);
  const again = await bootstrapDinsidesFromEnv(db([{ id: 1 }], { key_hint: keyHint(TEST_KEY), active: true }), env, { save });
  assert.deepEqual(again, { companyId: 1, unchanged: true });
  assert.equal(saved.length, 1);
});

test('asociar en venta registrada sin empresa: usa la única cuenta activa, guarda el estado y no toca el despacho', async () => {
  const order = storeOrder({ company_id: null, channel_code: 'manual', external_order_number: '2612095311', fulfillment_status: 'delivered', account_settings: {} });
  const db = fakeDb({ account: accountDbRow({ mode: 'live' }), order });
  const { createClient } = fakeClient({ consultarEnvio: async () => remoteShipment() });
  const steps = [];
  const result = await linkDinsidesShipment(
    { orderId: 77, codigo: 'E0FVXW', actor: 'operador@limbo.pe' },
    { db, createClient, env: ENV, now: () => NOW, markStep: async (input) => { steps.push(input); return {}; } },
  );
  assert.deepEqual(steps, [], 'la venta manual no avanza con el despacho de la tienda');
  assert.equal(result.advanced, 0);
  assert.equal(result.advanceError, undefined);
  const saved = JSON.parse(metadataUpdate(db).params[1]);
  assert.equal(saved.estado, 'entregado');
  assert.equal(saved.empresaId, 3, 'guarda la empresa de la cuenta para sincronizar');
  await assert.rejects(
    linkDinsidesShipment({ orderId: 77, codigo: 'E0FVXW' }, { db: fakeDb({ order, activeAccounts: [accountDbRow(), accountDbRow({ company_id: 4 })] }), createClient, env: ENV }),
    (error) => error.status === 409 && /varias cuentas/.test(error.message),
  );
  await assert.rejects(
    linkDinsidesShipment({ orderId: 77, codigo: 'E0FVXW' }, { db: fakeDb({ order: storeOrder({ channel_code: 'falabella' }) }), createClient, env: ENV }),
    (error) => error.status === 409 && /ventas registradas/.test(error.message),
  );
});

test('sincronizar: una venta registrada guarda el estado de Dinsides sin avanzar el despacho', async () => {
  const orders = [{ id: 5, channel_code: 'manual', fulfillment_status: 'pending', metadata: { dinsides: { codigo: 'CCC333', estado: 'registrado', empresaId: 3 } } }];
  const db = fakeDb({ account: accountDbRow({ mode: 'live' }), orders });
  const { createClient } = fakeClient({
    listarEnvios: async () => ({ datos: [{ codigo: 'CCC333', estado: 'entregado' }], siguiente_cursor: null }),
    consultarEnvio: async () => ({ linea_de_tiempo: [] }),
  });
  const steps = [];
  const summary = await syncDinsidesStatuses({ db, createClient, env: ENV, now: () => NOW, markStep: async (input) => { steps.push(input); } });
  assert.deepEqual(summary, { accounts: 1, updated: 1, advanced: 0, errors: 0 });
  assert.deepEqual(steps, []);
  assert.deepEqual(JSON.parse(stateUpdates(db)[0].params[1]), { estado: 'entregado', estadoEn: NOW_ISO });
  const sync = db.queries.find((entry) => /metadata->'dinsides'->>'codigo' = any/.test(entry.sql));
  assert.match(sync.sql, /coalesce\(\(o\.metadata->'dinsides'->>'empresaId'\)::int, o\.company_id\)=\$1/);
});

function manualSale(overrides = {}) {
  return storeOrder({
    company_id: null,
    channel_code: 'manual',
    external_order_number: '2612105511',
    fulfillment_status: 'ready_to_ship',
    customer: { name: 'Carla Gómez', phone: '987654321' },
    shipping: {
      type: 'envio',
      carrier: 'dinsides',
      address: 'Av. Larco 345, Dpto 402, Miraflores, Lima',
      district: 'Miraflores',
      recipient: 'Carla Gómez',
      phone: '987654321',
      lat: -12.12,
      lng: -77.03,
    },
    metadata: { collectOnDelivery: { carrier: 'dinsides', amount: 89.9 } },
    account_settings: {},
    ...overrides,
  });
}

test('venta registrada: crea el envío con cobro contra entrega, sin convención de tienda ni pasos de despacho', async () => {
  const db = fakeDb({ order: manualSale() });
  const { createClient, calls } = fakeClient();
  const steps = [];
  const result = await createDinsidesShipment(
    { orderId: 77, actor: 'vendedora@limbo.pe' },
    { db, createClient, env: ENV, now: () => new Date('2026-12-05T15:00:00Z'), markStep: async (input) => { steps.push(input); return {}; } },
  );
  const [crear] = calls;
  assert.deepEqual(crear.body.cobro, { monto: 89.9, metodo: 'efectivo' });
  assert.equal(crear.body.referencia_externa, '2612105511');
  assert.equal(crear.body.destinatario.telefono, '987654321');
  assert.equal(crear.body.direccion.distrito, 'Miraflores');
  assert.deepEqual([crear.body.direccion.lat, crear.body.direccion.lng], [-12.12, -77.03]);
  assert.deepEqual(steps, [], 'la venta ya nace lista para enviar');
  assert.equal(result.shipment.empresaId, 3, 'usa la única cuenta activa');
  assert.deepEqual(result.shipment.cobro, { monto: 89.9, metodo: 'efectivo' });
});

test('venta registrada: ya pagada no cobra; otro reparto o sin efectivo en la cuenta se rechaza', async () => {
  const paid = fakeClient();
  await createDinsidesShipment({ orderId: 77 }, { db: fakeDb({ order: manualSale({ metadata: {} }) }), createClient: paid.createClient, env: ENV, markStep: async () => ({}) });
  assert.deepEqual(paid.calls[0].body.cobro, { monto: 0, metodo: 'no_cobrar' });
  await assert.rejects(
    createDinsidesShipment({ orderId: 77 }, { db: fakeDb({ order: manualSale({ shipping: { ...manualSale().shipping, carrier: 'shaloom' } }) }), createClient: fakeClient().createClient, env: ENV }),
    (error) => error.status === 409 && /no sale con Dinsides/.test(error.message),
  );
  const sinEfectivo = accountDbRow({ cuenta: cuentaLimbo({ metodos_pago: [{ codigo: 'no_cobrar' }] }) });
  await assert.rejects(
    createDinsidesShipment({ orderId: 77 }, { db: fakeDb({ order: manualSale(), account: sinEfectivo }), createClient: fakeClient().createClient, env: ENV }),
    (error) => error.code === 'COBRO_NO_DISPONIBLE' || /contra entrega/.test(error.message),
  );
});

test('venta programada: bloquea el alta manual hasta el fin de los diez minutos', async () => {
  const sale = manualSale();
  const due = new Date(NOW.getTime() + 10 * 60_000);
  sale.metadata.dinsidesAuto = { programadoPara: due.toISOString() };
  const { createClient, calls } = fakeClient();
  const db = fakeDb({ order: sale });
  await assert.rejects(
    createDinsidesShipment({ orderId: 77 }, { db, createClient, env: ENV, now: () => new Date(due.getTime() - 1) }),
    (error) => error.status === 409 && /10 minutos/.test(error.message),
  );
  assert.equal(calls.length, 0);
  await createDinsidesShipment({ orderId: 77 }, { db, createClient, env: ENV, now: () => due });
  assert.equal(calls.length, 1);
});

test('venta contra entrega: solo una entrega con efectivo activa el registro de pago', async () => {
  for (const [estado, metodo, shouldPay] of [
    ['entregado', 'efectivo', true],
    ['en_ruta', 'efectivo', false],
    ['rechazado', 'efectivo', false],
    ['entregado', 'no_cobrar', false],
  ]) {
    const order = manualSale({ metadata: { dinsides: {
      modo: 'test', codigo: 'TEST-HIRQE5', estado: 'registrado', cobro: { metodo, monto: 89.9 },
    } } });
    const db = fakeDb({ order });
    await simulateDinsidesState({ orderId: 77, estado }, { db, env: ENV, now: () => NOW });
    const [update] = stateUpdates(db);
    assert.equal(update.params[4], shouldPay);
    assert.equal(update.params[5], NOW_ISO);
  }
});
