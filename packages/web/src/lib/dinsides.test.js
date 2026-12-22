import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canCancelDinsidesShipment,
  canCreateDinsidesShipment,
  canLinkDinsidesShipment,
  dinsidesKeyError,
  dinsidesAutoError,
  dinsidesCancellation,
  dinsidesCancelledByLabel,
  dinsidesCancelOrderNotice,
  dinsidesEventView,
  dinsidesPendingCancellation,
  dinsidesScheduledAt,
  dinsidesShipmentOf,
  dinsidesStateTone,
  dinsidesTimeline,
  dinsidesUnconfirmedCreation,
  formatPrice,
  formatShippingDate,
  isDinsidesManaged,
  isDinsidesNeverCreated,
  shouldRefreshDinsides,
  turnoOptionLabel,
} from './dinsides.ts';

const COMPANIES = new Set([3]);

function order(overrides = {}) {
  return {
    companyId: 3,
    channelCode: 'external',
    orderStatus: 'confirmed',
    fulfillmentStatus: 'ready_to_ship',
    shipping: { type: 'envio', district: 'Miraflores' },
    courierSuggestion: { carrier: 'dinsides', reason: 'courier' },
    metadata: {},
    ...overrides,
  };
}

test('crear envío Dinsides: tienda web a domicilio, antes de salir, empresa conectada y sin envío vigente', () => {
  assert.equal(canCreateDinsidesShipment(order(), COMPANIES), true);
  assert.equal(canCreateDinsidesShipment(order({ companyId: 9 }), COMPANIES), false);
  assert.equal(canCreateDinsidesShipment(order({ channelCode: 'falabella' }), COMPANIES), false);
  assert.equal(canCreateDinsidesShipment(order({ shipping: { type: 'recojo' } }), COMPANIES), false);
  assert.equal(canCreateDinsidesShipment(order({ fulfillmentStatus: 'shipped' }), COMPANIES), false);
  assert.equal(canCreateDinsidesShipment(order({ orderStatus: 'cancelled' }), COMPANIES), false);
  assert.equal(canCreateDinsidesShipment(order({ metadata: { dinsides: { codigo: 'K7M2QX', estado: 'registrado' } } }), COMPANIES), false);
  assert.equal(canCreateDinsidesShipment(order({ metadata: { dinsides: { codigo: 'K7M2QX', estado: 'anulado' } } }), COMPANIES), true);
});

test('crear envío Dinsides: solo si la convención de envío lo manda a Dinsides', () => {
  assert.equal(canCreateDinsidesShipment(order({ courierSuggestion: { carrier: 'nosotros', reason: 'express' } }), COMPANIES), false);
  assert.equal(canCreateDinsidesShipment(order({ courierSuggestion: { carrier: null, reason: 'mixed' } }), COMPANIES), false);
  assert.equal(canCreateDinsidesShipment(order({ courierSuggestion: { carrier: null, reason: 'untyped' } }), COMPANIES), false);
  assert.equal(canCreateDinsidesShipment(order({ courierSuggestion: { carrier: 'dinsides', reason: 'provincia' } }), COMPANIES), false);
  assert.equal(canCreateDinsidesShipment(order({ courierSuggestion: { carrier: 'olva', reason: 'courier' } }), COMPANIES), false);
  assert.equal(canCreateDinsidesShipment(order({ courierSuggestion: null }), COMPANIES), false);
});

test('asociar envío Dinsides: tienda web con Dinsides, no cancelado y sin envío vigente; no exige Courier ni paso', () => {
  assert.equal(canLinkDinsidesShipment(order(), COMPANIES), true);
  assert.equal(canLinkDinsidesShipment(order({ courierSuggestion: null, fulfillmentStatus: 'shipped', shipping: { type: 'recojo' } }), COMPANIES), true);
  assert.equal(canLinkDinsidesShipment(order({ companyId: 9 }), COMPANIES), false);
  assert.equal(canLinkDinsidesShipment(order({ companyId: null }), COMPANIES), false);
  assert.equal(canLinkDinsidesShipment(order({ channelCode: 'falabella' }), COMPANIES), false);
  assert.equal(canLinkDinsidesShipment(order({ orderStatus: 'cancelled' }), COMPANIES), false);
  assert.equal(canLinkDinsidesShipment(order({ fulfillmentStatus: 'cancelled' }), COMPANIES), false);
  assert.equal(canLinkDinsidesShipment(order({ metadata: { dinsides: { codigo: 'E0FVXW', estado: 'entregado' } } }), COMPANIES), false);
  assert.equal(canLinkDinsidesShipment(order({ metadata: { dinsides: { codigo: 'K7M2QX', estado: 'anulado' } } }), COMPANIES), true);
});

test('asociar envío Dinsides en ventas registradas: solo a domicilio; sin empresa, con una sola cuenta activa', () => {
  const manual = (overrides = {}) => order({ channelCode: 'manual', courierSuggestion: null, shipping: { type: 'envio', carrier: 'dinsides' }, ...overrides });
  assert.equal(canLinkDinsidesShipment(manual(), COMPANIES), true);
  assert.equal(canLinkDinsidesShipment(manual({ shipping: { type: 'recojo' } }), COMPANIES), false);
  assert.equal(canLinkDinsidesShipment(manual({ companyId: null }), new Set([3])), true);
  assert.equal(canLinkDinsidesShipment(manual({ companyId: null }), new Set([3, 4])), false);
  assert.equal(canLinkDinsidesShipment(manual({ companyId: null }), new Set()), false);
  assert.equal(canLinkDinsidesShipment(manual({ companyId: 9 }), COMPANIES), false);
  assert.equal(canLinkDinsidesShipment(manual({ metadata: { dinsides: { codigo: 'E0FVXW', estado: 'entregado' } } }), COMPANIES), false);
});

test('anular: solo mientras Dinsides no lo entregó ni lo anuló', () => {
  const withState = (estado) => order({ metadata: { dinsides: { codigo: 'K7M2QX', estado } } });
  assert.equal(canCancelDinsidesShipment(withState('registrado')), true);
  assert.equal(canCancelDinsidesShipment(withState('en_ruta')), true);
  assert.equal(canCancelDinsidesShipment(withState('entregado')), false);
  assert.equal(canCancelDinsidesShipment(withState('anulado')), false);
  assert.equal(canCancelDinsidesShipment(order()), false);
  assert.equal(dinsidesShipmentOf(order()), null);
});

test('clave pegada: prefijo, sin espacios y 64 caracteres', () => {
  assert.match(dinsidesKeyError(''), /Pega/);
  assert.match(dinsidesKeyError('sk_123'), /dk_test_/);
  assert.match(dinsidesKeyError(`dk_test_${'a'.repeat(58)}`), /mide 66/);
  assert.equal(dinsidesKeyError(`dk_test_${'a'.repeat(56)}`), null);
  assert.equal(dinsidesKeyError(`  dk_live_${'b'.repeat(56)}\n`), null);
});

test('formato: fecha corta, precio y turno con corte', () => {
  assert.equal(formatShippingDate('2026-12-07'), 'lun, 7 dic');
  assert.equal(formatShippingDate(''), '');
  assert.equal(formatPrice({ monto: 10, moneda: 'PEN' }), 'S/ 10.00');
  assert.equal(turnoOptionLabel({ codigo: 'manana', nombre: 'Mañana', horaCorte: '23:00' }), 'Mañana · corte 23:00');
  assert.equal(dinsidesStateTone('en_ruta'), 'progress');
  assert.equal(dinsidesStateTone('rechazado'), 'problem');
});

test('bandeja como Falabella: Dinsides reemplaza Confirmar/Listo/Imprimir hasta que el pedido sale', () => {
  assert.equal(isDinsidesManaged(order({ fulfillmentStatus: 'pending' }), COMPANIES), true);
  const created = order({ metadata: { dinsides: { codigo: 'K7M2QX', estado: 'registrado' } } });
  assert.equal(isDinsidesManaged(created, COMPANIES), true);
  assert.equal(isDinsidesManaged({ ...created, fulfillmentStatus: 'shipped' }, COMPANIES), true);
  assert.equal(isDinsidesManaged({ ...created, fulfillmentStatus: 'delivered' }, COMPANIES), true);
  assert.equal(isDinsidesManaged(order({ fulfillmentStatus: 'shipped' }), COMPANIES), false);
  assert.equal(isDinsidesManaged(order({ courierSuggestion: { carrier: 'nosotros', reason: 'express' } }), COMPANIES), false);
  assert.equal(isDinsidesManaged(order({ companyId: 9 }), COMPANIES), false);
});

test('línea de tiempo: ordena por fecha y no repite estados consecutivos', () => {
  const timeline = dinsidesTimeline({
    codigo: 'TEST-BP3PCO',
    estado: 'entregado',
    estados: [
      { estado: 'en_ruta', en: '2026-12-07T14:00:00.000Z', fuente: 'simulado' },
      { estado: 'registrado', en: '2026-12-06T20:00:00.000Z', fuente: 'zentofact' },
      { estado: 'en_ruta', en: '2026-12-07T15:00:00.000Z', fuente: 'dinsides' },
      { estado: 'entregado', en: '2026-12-07T19:30:00.000Z', fuente: 'dinsides' },
      { estado: 'desconocido', en: '2026-12-07T20:00:00.000Z', fuente: 'dinsides' },
    ],
  });
  assert.deepEqual(timeline.map((event) => [event.estado, event.fuente]), [
    ['registrado', 'zentofact'],
    ['en_ruta', 'simulado'],
    ['entregado', 'dinsides'],
  ]);
});

test('línea de tiempo: pedidos viejos sin estados usan creadoEn y el estado actual', () => {
  assert.deepEqual(dinsidesTimeline({ codigo: 'K7M2QX', estado: 'en_ruta', creadoEn: '2026-12-06T20:00:00.000Z', estadoEn: '2026-12-07T14:00:00.000Z' }), [
    { estado: 'registrado', en: '2026-12-06T20:00:00.000Z', fuente: 'zentofact' },
    { estado: 'en_ruta', en: '2026-12-07T14:00:00.000Z', fuente: 'zentofact' },
  ]);
  assert.deepEqual(dinsidesTimeline({ codigo: 'K7M2QX', estado: 'registrado', creadoEn: '2026-12-06T20:00:00.000Z', estadoEn: '2026-12-06T20:00:00.000Z' }), [
    { estado: 'registrado', en: '2026-12-06T20:00:00.000Z', fuente: 'zentofact' },
  ]);
  assert.deepEqual(dinsidesTimeline({ codigo: 'K7M2QX', estado: 'anulado', creadoEn: '2026-12-06T20:00:00.000Z', anuladoEn: '2026-12-06T21:00:00.000Z' }).map((event) => event.estado), ['registrado', 'anulado']);
  assert.deepEqual(dinsidesTimeline({ codigo: 'K7M2QX', estado: 'registrado', estados: [] }), []);
  assert.deepEqual(dinsidesTimeline(null), []);
});

test('zona del mapa de cobertura: destino con un punto dentro de la misma zona y su tarifa', async () => {
  const { dinsidesZonePlace, quoteDinsidesShipping } = await import('./dinsides-coverage.ts');
  for (const name of ['Miraflores', 'Callao', 'Huaycán', 'La Molina', 'Chorrillos']) {
    const place = dinsidesZonePlace(name);
    assert.equal(place.district, name);
    const quote = quoteDinsidesShipping(place);
    assert.equal(quote.covered, true);
    assert.equal(quote.zone, name, `${name} cae en su propia zona`);
  }
  assert.equal(dinsidesZonePlace('Callao').province, 'Callao');
  assert.equal(dinsidesZonePlace('Nada'), null);
});

test('el detalle descarta avisos históricos de reparto y conserva errores del envío', () => {
  const errorFor = (error) => dinsidesAutoError(order({ metadata: { dinsidesAuto: { final: true, error } } }));
  assert.equal(errorFor('La tienda no tiene a Dinsides como courier de Lima. Configúralo en Empresas → Canales → tienda → Envío.'), null);
  assert.equal(errorFor('Dinsides solo se crea desde aquí para Lima y Callao.'), null);
  assert.equal(errorFor('Falta distrito para crear el envío.'), 'Falta distrito para crear el envío.');
});

const USER_ID = 'k3J9xQ2mZ7pL0aBcD4eF5gH6iJ7kL8mN';
const cancelledBy = (shipment) => dinsidesCancelledByLabel(dinsidesCancellation({ codigo: 'K7M2QX', estado: 'anulado', ...shipment }));

test('anulado por: envíos con anuladoOrigen', () => {
  assert.equal(dinsidesCancellation({ codigo: 'K7M2QX', estado: 'registrado' }), null);
  assert.equal(dinsidesCancellation(null), null);
  assert.equal(cancelledBy({ anuladoOrigen: 'dinsides', anuladoPor: 'Dinsides' }), 'Dinsides');
  assert.equal(cancelledBy({ anuladoOrigen: 'zentofact', anuladoPor: 'ana@limbo.pe', anuladoPorNombre: 'Ana Pérez' }), 'Ana Pérez, desde Zentofact');
  assert.equal(cancelledBy({ anuladoOrigen: 'zentofact', anuladoPor: USER_ID }), 'Desde Zentofact');
  assert.equal(cancelledBy({ anuladoOrigen: 'zentofact', anuladoPor: 'Dinsides automático', anulacionAutomatica: true }), 'Zentofact, al cancelar el pedido');
  assert.equal(cancelledBy({ anuladoOrigen: 'zentofact', anuladoPor: 'ana@limbo.pe', anuladoPorNombre: 'Ana Pérez', anulacionAutomatica: true }), 'Zentofact, al cancelar el pedido · Ana Pérez');
});

test('anulado por: envíos anteriores se deducen y, sin datos, no se adivina', () => {
  const anulado = (fuente) => [{ estado: 'registrado', en: '2026-12-06T20:00:00.000Z', fuente: 'zentofact' }, { estado: 'anulado', en: '2026-12-06T21:00:00.000Z', fuente }];
  assert.equal(cancelledBy({ anuladoPor: 'Dinsides' }), 'Dinsides');
  assert.equal(cancelledBy({ estados: anulado('dinsides') }), 'Dinsides');
  assert.equal(cancelledBy({ anuladoPor: 'ana@limbo.pe', estados: anulado('zentofact') }), 'ana@limbo.pe, desde Zentofact');
  assert.equal(cancelledBy({ anuladoPor: 'Dinsides automático' }), 'Zentofact, al cancelar el pedido');
  assert.equal(cancelledBy({ estados: anulado('zentofact') }), 'Desde Zentofact');
  assert.equal(cancelledBy({ creadoEn: '2026-12-06T20:00:00.000Z', anuladoEn: '2026-12-06T21:00:00.000Z' }), null);
  assert.equal(cancelledBy({ estados: anulado('simulado') }), null);
});

test('motivo de anulación: solo el nombre, nunca el código', () => {
  const reason = (extra) => dinsidesCancellation({ codigo: 'K7M2QX', estado: 'anulado', motivoAnulacion: 'A-TIENDA', ...extra }).reason;
  assert.equal(reason({ motivoAnulacionNombre: 'Por tienda' }), 'Por tienda');
  assert.equal(reason({}), null);
});

test('pedido cancelado con envío abierto: pendiente, en revisión o sin intento', () => {
  const pending = (anulacion, estado = 'registrado', orderStatus = 'cancelled') => dinsidesPendingCancellation(order({
    orderStatus, metadata: { dinsides: { codigo: 'K7M2QX', estado }, dinsidesAuto: anulacion ? { anulacion } : undefined },
  }));
  assert.deepEqual(pending({ estado: 'pendiente', codigo: 'K7M2QX', error: 'Sin respuesta' }), { status: 'pendiente', error: 'Sin respuesta' });
  assert.deepEqual(pending({ estado: 'revision', codigo: 'K7M2QX', error: null }, 'en_ruta'), { status: 'revision', error: null });
  assert.deepEqual(pending(null), { status: 'sin_intento', error: null });
  assert.deepEqual(pending({ estado: 'revision', codigo: 'OTRO1', error: 'x' }), { status: 'sin_intento', error: null });
  assert.equal(pending(null, 'anulado'), null);
  assert.equal(pending(null, 'entregado'), null);
  assert.equal(pending(null, 'registrado', 'confirmed'), null);
});

test('un pedido cancelado no queda programado si el envío nunca se creó', () => {
  const sale = (overrides) => order({
    channelCode: 'manual', shipping: { type: 'envio', carrier: 'dinsides' },
    metadata: { dinsidesAuto: { programadoPara: '2026-12-06T20:00:00.000Z' } }, ...overrides,
  });
  assert.equal(dinsidesScheduledAt(sale()), '2026-12-06T20:00:00.000Z');
  assert.equal(isDinsidesNeverCreated(sale()), false);
  for (const cancelled of [{ orderStatus: 'cancelled' }, { fulfillmentStatus: 'cancelled' }]) {
    assert.equal(dinsidesScheduledAt(sale(cancelled)), null);
    assert.equal(isDinsidesNeverCreated(sale(cancelled)), true);
  }
});

test('aviso al cancelar el pedido según el estado del envío', () => {
  const notice = (estado) => dinsidesCancelOrderNotice(order({ metadata: { dinsides: { codigo: 'K7M2QX', estado } } }));
  assert.equal(notice('registrado'), 'También se anulará el envío K7M2QX en Dinsides.');
  assert.equal(notice('en_ruta'), 'También se anulará el envío K7M2QX en Dinsides. Ya está en ruta: Dinsides puede no aceptar la anulación.');
  assert.match(notice('en_preparacion'), /Ya está en preparación/);
  assert.equal(notice('anulado'), null);
  assert.equal(notice('entregado'), null);
  assert.equal(dinsidesCancelOrderNotice(order()), null);
});

test('actividad: título y autor de los eventos de Dinsides', () => {
  const view = (type, payload, actor = {}) => {
    const result = dinsidesEventView({ eventType: `order.dinsides_${type}`, payload: { codigo: 'K7M2QX', ...payload }, ...actor });
    return [result.title, result.actor, result.detail];
  };
  assert.deepEqual(view('state', { estado: 'anulado', fuente: 'dinsides' }), ['Envío Dinsides anulado', 'Dinsides', 'K7M2QX']);
  assert.deepEqual(view('state', { estado: 'en_ruta', fuente: 'dinsides' }), ['Envío Dinsides: en ruta', 'Dinsides', 'K7M2QX']);
  assert.deepEqual(view('state', { estado: 'en_ruta', fuente: 'simulado' }, { actorUserId: 'ana@limbo.pe' }), ['Envío Dinsides: en ruta', 'ana@limbo.pe', 'K7M2QX']);
  assert.deepEqual(view('cancelled', { motivo: 'A-TIENDA', motivoNombre: 'Por tienda', origen: 'zentofact', automatico: true }, { actorName: 'Ana Pérez', actorUserId: USER_ID }),
    ['Envío Dinsides anulado', 'Zentofact, al cancelar el pedido · Ana Pérez', 'K7M2QX · Por tienda']);
  assert.deepEqual(view('cancelled', { motivo: 'A-TIENDA' }, { actorUserId: 'Dinsides automático' }), ['Envío Dinsides anulado', 'Zentofact, al cancelar el pedido', 'K7M2QX']);
  assert.deepEqual(view('cancelled', { motivo: 'A-TIENDA' }, { actorUserId: 'ana@limbo.pe' }), ['Envío Dinsides anulado', 'ana@limbo.pe', 'K7M2QX']);
  assert.deepEqual(view('created', {}, { actorUserId: 'Dinsides automático' }), ['Envío Dinsides creado', 'Zentofact, automático', 'K7M2QX']);
  assert.deepEqual(view('linked', {}, { actorUserId: USER_ID }), ['Envío Dinsides asociado', 'Usuario', 'K7M2QX']);
  assert.equal(dinsidesEventView({ eventType: 'order.updated' }), null);
});

test('pedido cancelado con creación sin confirmar: no se afirma que el envío no existe', () => {
  const alta = { en: '2026-12-06T20:00:00.000Z', referencia: 'L-BA7BSD' };
  const manual = { channelCode: 'manual', shipping: { type: 'envio', carrier: 'dinsides' } };
  for (const channel of [{}, manual]) {
    const build = (dinsidesAuto, overrides = {}) => order({ ...channel, orderStatus: 'cancelled', metadata: { dinsidesAuto }, ...overrides });
    const check = (value, expected, refresh) => {
      assert.deepEqual(dinsidesUnconfirmedCreation(value), expected);
      assert.equal(isDinsidesNeverCreated(value), false);
      assert.equal(shouldRefreshDinsides(value), refresh);
    };
    check(build({ altaSinConfirmar: alta }), { status: 'pendiente', referencia: 'L-BA7BSD' }, true);
    check(build({ anulacion: { estado: 'pendiente', codigo: null } }), { status: 'pendiente', referencia: null }, true);
    check(build({ altaSinConfirmar: alta, anulacion: { estado: 'revision', codigo: null } }), { status: 'revision', referencia: 'L-BA7BSD' }, false);
    check(build({ anulacion: { estado: 'revision', codigo: null } }), { status: 'revision', referencia: null }, false);
    assert.equal(dinsidesUnconfirmedCreation(build({ altaSinConfirmar: alta }, { orderStatus: 'confirmed' })), null);
    assert.equal(dinsidesUnconfirmedCreation(build({})), null);
  }
  assert.equal(isDinsidesNeverCreated(order({ ...manual, orderStatus: 'cancelled' })), true);
});

test('creación sin confirmar con un envío anterior: anulado se avisa, vigente no', () => {
  const build = (estado, dinsidesAuto) => order({ orderStatus: 'cancelled', metadata: { dinsides: { codigo: 'K7M2QX', estado }, dinsidesAuto } });
  const alta = { en: '2026-12-06T20:00:00.000Z', referencia: 'L-BA7BSD-2' };
  assert.equal(dinsidesUnconfirmedCreation(build('anulado', { altaSinConfirmar: alta })).status, 'pendiente');
  assert.equal(dinsidesUnconfirmedCreation(build('anulado', { anulacion: { estado: 'revision', codigo: 'K7M2QX' } })), null);
  assert.equal(dinsidesUnconfirmedCreation(build('registrado', { altaSinConfirmar: alta })), null);
});

test('recarga del detalle: sigue mientras la anulación está pendiente y para en revisión', () => {
  const build = (anulacion, orderStatus = 'cancelled') => order({ orderStatus, metadata: { dinsides: { codigo: 'K7M2QX', estado: 'registrado' }, dinsidesAuto: { anulacion } } });
  assert.equal(shouldRefreshDinsides(build({ estado: 'pendiente', codigo: 'K7M2QX' })), true);
  assert.equal(shouldRefreshDinsides(build(null)), true);
  assert.equal(shouldRefreshDinsides(build({ estado: 'revision', codigo: 'K7M2QX' })), false);
  assert.equal(shouldRefreshDinsides(build(null, 'confirmed')), true);
  assert.equal(shouldRefreshDinsides(order()), false);
});
