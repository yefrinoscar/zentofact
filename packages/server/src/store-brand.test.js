import test from 'node:test';
import assert from 'node:assert/strict';
import { STORE_BRAND_SQL, isStoreBrandCode, storeBrandOf } from './store-brand.js';

test('reconoce limbo.pe por el nombre de la tienda Medusa', () => {
  assert.equal(storeBrandOf({ channelCode: 'external', storeName: 'Limbo' }), 'limbo');
  assert.equal(storeBrandOf({ channelCode: 'external', channelAccountName: 'limbo.pe' }), 'limbo');
});

test('reconoce reset.pe y no la confunde con Limbo aunque la empresa sea la misma', () => {
  assert.equal(storeBrandOf({ channelCode: 'external', storeName: 'Reset' }), 'reset');
  assert.equal(storeBrandOf({ channelCode: 'external', storeName: 'reset.pe', nombreComercial: 'LIMBO' }), 'reset');
});

test('sin nombre de tienda usa la empresa y luego el código L-XXXXXX', () => {
  assert.equal(storeBrandOf({ channelCode: 'external', nombreComercial: 'LIMBO' }), 'limbo');
  assert.equal(storeBrandOf({ channelCode: 'external', razonSocial: 'RESET STORE S.A.C.' }), 'reset');
  assert.equal(storeBrandOf({ channelCode: 'external', externalOrderNumber: 'L-P6D75Y' }), 'limbo');
  assert.equal(storeBrandOf({ channelCode: 'external', storeName: 'Otra', externalOrderNumber: 'QNC1' }), null);
});

test('solo aplica a pedidos de tienda web', () => {
  assert.equal(storeBrandOf({ channelCode: 'manual', storeName: 'Limbo' }), null);
  assert.equal(storeBrandOf({ channelCode: 'falabella', nombreComercial: 'LIMBO' }), null);
});

test('los filtros virtuales de tienda son limbo y reset', () => {
  assert.equal(isStoreBrandCode('limbo'), true);
  assert.equal(isStoreBrandCode('RESET'), true);
  assert.equal(isStoreBrandCode('external'), false);
  assert.match(STORE_BRAND_SQL, /ch\.code = 'external'/);
  assert.match(STORE_BRAND_SQL, /'\\mlimbo\\M'/);
});
