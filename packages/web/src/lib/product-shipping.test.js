import assert from 'node:assert/strict';
import test from 'node:test';
import { isExpressOnly, saleCourierHint, suggestSaleCourier } from './product-shipping.ts';

const couriers = { lima: 'dinsides', provincia: 'shaloom' };
const lima = { province: 'Lima', department: 'Lima' };

test('venta registrada: el courier sale de los productos y el destino, como la tienda web', () => {
  assert.deepEqual(suggestSaleCourier({ delivery: 'envio', place: lima, shippingTypes: ['courier', 'courier'], couriers }), { carrier: 'dinsides', reason: 'courier' });
  assert.deepEqual(suggestSaleCourier({ delivery: 'envio', place: null, shippingTypes: ['courier'], couriers }), { carrier: 'dinsides', reason: 'courier' }, 'sin destino aún, se asume Lima');
  assert.deepEqual(suggestSaleCourier({ delivery: 'envio', place: { province: 'Callao' }, shippingTypes: ['courier'], couriers }).carrier, 'dinsides');
  assert.deepEqual(suggestSaleCourier({ delivery: 'envio', place: lima, shippingTypes: ['express'], couriers }), { carrier: 'nosotros', reason: 'express' });
  assert.deepEqual(suggestSaleCourier({ delivery: 'envio', place: { province: 'Arequipa', department: 'Arequipa' }, shippingTypes: ['express'], couriers }), { carrier: 'nosotros', reason: 'express' }, 'Express solo sale con nuestra movilidad');
  assert.deepEqual(suggestSaleCourier({ delivery: 'envio', place: { province: 'Arequipa', department: 'Arequipa' }, shippingTypes: ['courier'], couriers }), { carrier: 'shaloom', reason: 'provincia' });
  assert.deepEqual(suggestSaleCourier({ delivery: 'envio', place: lima, shippingTypes: ['courier', 'express'], couriers }), { carrier: null, reason: 'mixed' });
  assert.deepEqual(suggestSaleCourier({ delivery: 'envio', place: lima, shippingTypes: [null], couriers }), { carrier: null, reason: 'untyped' });
  assert.deepEqual(suggestSaleCourier({ delivery: 'envio', place: lima, shippingTypes: ['courier'], couriers: null }), { carrier: null, reason: 'no_rule' });
  assert.deepEqual(suggestSaleCourier({ delivery: 'recojo', place: lima, shippingTypes: ['courier'], couriers }), { carrier: null, reason: 'pickup' });
  assert.match(saleCourierHint({ carrier: 'dinsides', reason: 'courier' }), /Courier a Lima: sale con Dinsides/);
});

test('Express fijo: solo cuando todos los productos son Express', () => {
  assert.equal(isExpressOnly(['express', 'Express']), true);
  assert.equal(isExpressOnly(['express', 'courier']), false);
  assert.equal(isExpressOnly(['express', null]), false);
  assert.equal(isExpressOnly([]), false);
});

test('venta a provincia: no asigna reparto a mezclas ni a pedidos sin tipo', () => {
  const suggest = (...shippingTypes) => suggestSaleCourier({
    delivery: 'envio', place: { province: 'Arequipa' }, shippingTypes, couriers,
  });
  assert.deepEqual(suggest('express', 'courier'), { carrier: null, reason: 'mixed' });
  assert.deepEqual(suggest(null), { carrier: null, reason: 'untyped' });
  assert.deepEqual(suggest('express', null), { carrier: null, reason: 'untyped' });
});

test('cambiar el destino a Lima Provincias deja de sugerir Dinsides', () => {
  const suggest = (province, type) => suggestSaleCourier({
    delivery: 'envio', place: { province }, shippingTypes: [type], couriers: { lima: 'dinsides' },
  });
  assert.equal(suggest('Lima', 'courier').carrier, 'dinsides');
  assert.deepEqual(suggest('Lima Provincias', 'courier'), { carrier: null, reason: 'no_rule' });
  assert.deepEqual(suggest('Lima Provincias', 'express'), { carrier: 'nosotros', reason: 'express' });
});
