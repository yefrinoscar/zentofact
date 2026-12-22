import assert from 'node:assert/strict';
import test from 'node:test';
import {
  parseStoreShippingCouriers,
  productShippingType,
  storeShippingCouriers,
  suggestStoreCourier,
} from './shipping-courier.js';

const LIMBO = { lima: 'dinsides', provincia: 'shaloom' };
const RESET = { lima: 'olva', provincia: 'olva' };
const lima = { type: 'envio', zone: 'lima' };

test('un producto Courier sale con el courier de Lima de cada tienda', () => {
  const items = [{ shippingType: 'courier' }];
  assert.deepEqual(suggestStoreCourier({ shipping: lima, items, couriers: LIMBO }), { carrier: 'dinsides', reason: 'courier' });
  assert.deepEqual(suggestStoreCourier({ shipping: lima, items, couriers: RESET }), { carrier: 'olva', reason: 'courier' });
});

test('un producto Express sale con nuestra movilidad en cualquier tienda', () => {
  const items = [{ shippingType: 'express' }, { shippingType: 'express' }];
  assert.deepEqual(suggestStoreCourier({ shipping: lima, items, couriers: RESET }), { carrier: 'nosotros', reason: 'express' });
});

test('Express sale con nuestra movilidad también a provincia', () => {
  const items = [{ shippingType: 'express' }];
  assert.deepEqual(
    suggestStoreCourier({ shipping: { type: 'envio', zone: 'provincia' }, items, couriers: LIMBO }),
    { carrier: 'nosotros', reason: 'express' },
  );
});

test('a provincia manda el courier de provincia de la tienda', () => {
  const items = [{ shippingType: 'courier' }];
  assert.deepEqual(
    suggestStoreCourier({ shipping: { type: 'envio', zone: 'provincia' }, items, couriers: LIMBO }),
    { carrier: 'shaloom', reason: 'provincia' },
  );
  assert.deepEqual(
    suggestStoreCourier({ shipping: { type: 'envio', region: 'Arequipa' }, items, couriers: LIMBO }),
    { carrier: 'shaloom', reason: 'provincia' },
  );
});

test('sin regla, mezcla o productos sin tipo no sugieren courier', () => {
  assert.equal(suggestStoreCourier({ shipping: lima, items: [{ shippingType: 'courier' }, { shippingType: 'express' }], couriers: LIMBO }).reason, 'mixed');
  assert.equal(suggestStoreCourier({ shipping: lima, items: [{ shippingType: null }], couriers: LIMBO }).reason, 'untyped');
  assert.equal(suggestStoreCourier({ shipping: lima, items: [{ shippingType: 'courier' }], couriers: {} }).reason, 'no_rule');
  assert.equal(suggestStoreCourier({ shipping: { type: 'recojo' }, items: [{ shippingType: 'courier' }], couriers: LIMBO }).reason, 'pickup');
});

test('los productos sin tipo no rompen la sugerencia de los que sí tienen', () => {
  const items = [{ shippingType: 'courier' }, { shippingType: null }];
  assert.equal(suggestStoreCourier({ shipping: lima, items, couriers: LIMBO }).carrier, 'dinsides');
});

test('valida el tipo de envío del producto', () => {
  assert.equal(productShippingType('Courier'), 'courier');
  assert.equal(productShippingType(''), null);
  assert.equal(productShippingType(undefined), undefined);
  assert.throws(() => productShippingType('avion'), /shippingType/);
});

test('valida y normaliza los couriers de una tienda', () => {
  assert.deepEqual(parseStoreShippingCouriers({ lima: 'Dinsides', provincia: '' }), { lima: 'dinsides', provincia: null });
  assert.throws(() => parseStoreShippingCouriers({ lima: 'dhl' }), /Lima/);
  assert.deepEqual(storeShippingCouriers({ lima: 'dhl', provincia: 'olva' }), { lima: null, provincia: 'olva' });
  assert.deepEqual(storeShippingCouriers(undefined), { lima: null, provincia: null });
});

test('provincia respeta el tipo de producto antes de elegir transportista', () => {
  const suggest = (...types) => suggestStoreCourier({
    shipping: { type: 'envio', zone: 'provincia' },
    items: types.map(shippingType => ({ shippingType })),
    couriers: LIMBO,
  });
  assert.deepEqual(suggest('express', 'courier'), { carrier: null, reason: 'mixed' });
  assert.deepEqual(suggest(null), { carrier: null, reason: 'untyped' });
  assert.deepEqual(suggest('express', null), { carrier: null, reason: 'untyped' });
  assert.deepEqual(suggest('courier', null), { carrier: 'shaloom', reason: 'provincia' });
});

test('LIMBO con solo Lima configurada: la provincia no hereda Dinsides y Express no necesita regla', () => {
  const suggest = (region, shippingType) => suggestStoreCourier({
    shipping: { type: 'envio', region }, items: [{ shippingType }], couriers: { lima: 'dinsides' },
  });
  assert.deepEqual(suggest('Lima Metropolitana', 'courier'), { carrier: 'dinsides', reason: 'courier' });
  assert.deepEqual(suggest('Lima Provincias', 'courier'), { carrier: null, reason: 'no_rule' });
  assert.deepEqual(suggest('Arequipa', 'express'), { carrier: 'nosotros', reason: 'express' });
});
