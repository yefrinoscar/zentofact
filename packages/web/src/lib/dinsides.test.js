import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canCancelDinsidesShipment,
  canCreateDinsidesShipment,
  canLinkDinsidesShipment,
  dinsidesKeyError,
  dinsidesAutoError,
  dinsidesShipmentOf,
  dinsidesStateTone,
  dinsidesTimeline,
  formatPrice,
  formatShippingDate,
  isDinsidesManaged,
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
