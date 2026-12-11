import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isLimboStoreOrder,
  orderFilterChannel,
  paymentMethodFromProvider,
  resolvedPaymentMethod,
  storeBrandOf,
} from './store-channel.ts';

const limbo = { channelCode: 'external', channelName: 'Tienda Medusa · Limbo', externalOrderNumber: 'L-P6D75Y' };

test('usa la marca que calcula el API', () => {
  assert.equal(storeBrandOf({ channelCode: 'external', storeBrand: 'reset' }), 'reset');
  assert.equal(storeBrandOf({ channelCode: 'external', storeBrand: 'limbo', channelName: 'Tienda Medusa · Reset' }), 'limbo');
});

test('sin storeBrand reconoce la tienda por nombre, empresa o código L-', () => {
  assert.equal(storeBrandOf(limbo), 'limbo');
  assert.equal(storeBrandOf({ channelCode: 'external', channelName: 'Tienda Medusa · reset.pe', companyName: 'LIMBO' }), 'reset');
  assert.equal(storeBrandOf({ channelCode: 'external', companyName: 'LIMBO' }), 'limbo');
  assert.equal(storeBrandOf({ channelCode: 'external', externalOrderNumber: '#l-p6d75y' }), 'limbo');
  assert.equal(storeBrandOf({ channelCode: 'external', channelName: 'Tienda Medusa · Otra' }), null);
});

test('las ventas manuales y los marketplaces no son tienda web', () => {
  assert.equal(storeBrandOf({ channelCode: 'manual', companyName: 'LIMBO', externalOrderNumber: 'L-P6D75Y' }), null);
  assert.equal(isLimboStoreOrder({ channelCode: 'falabella', companyName: 'LIMBO' }), false);
  assert.equal(orderFilterChannel({ channelCode: 'manual' }), 'manual');
  assert.equal(orderFilterChannel(limbo), 'limbo');
});

test('el proveedor de pago define el método cuando es inequívoco', () => {
  assert.equal(paymentMethodFromProvider('pp_stripe_stripe'), 'tarjeta');
  assert.equal(paymentMethodFromProvider('pp_culqi_card'), 'tarjeta');
  assert.equal(paymentMethodFromProvider('pp_yape'), 'yape_plin');
  assert.equal(paymentMethodFromProvider('pp_mercadopago'), null);
  assert.equal(paymentMethodFromProvider(''), null);
});

test('método de pago: registrado, luego proveedor, luego tarjeta solo en limbo.pe', () => {
  assert.equal(resolvedPaymentMethod({ ...limbo, metadata: { paymentMethod: 'yape_plin' } }), 'yape_plin');
  assert.equal(resolvedPaymentMethod({ channelCode: 'external', metadata: { paymentProvider: 'pp_stripe_stripe' } }), 'tarjeta');
  assert.equal(resolvedPaymentMethod({ ...limbo, metadata: { paymentProvider: 'pp_mercadopago' } }), 'tarjeta');
  assert.equal(resolvedPaymentMethod({ channelCode: 'external', storeBrand: 'reset', metadata: {} }), null);
  assert.equal(resolvedPaymentMethod({ channelCode: 'manual', metadata: {} }), null);
});

test('venta con cobro contra entrega: el método se muestra como contra entrega', async () => {
  const { resolvedPaymentMethod, isCollectOnDelivery } = await import('./store-channel.ts');
  const order = { channelCode: 'manual', metadata: { paymentMethod: 'despues', collectOnDelivery: { carrier: 'dinsides', amount: 89.9 } } };
  assert.equal(resolvedPaymentMethod(order), 'contra_entrega');
  assert.equal(resolvedPaymentMethod({ channelCode: 'manual', metadata: { paymentMethod: 'despues' } }), 'despues');
  assert.equal(isCollectOnDelivery({ carrier: 'dinsides', amount: 0 }), false);
});
