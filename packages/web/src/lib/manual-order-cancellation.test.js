import test from 'node:test';
import assert from 'node:assert/strict';
import { canCancelManualOrder, salespersonCancelBlocker } from './manual-order-cancellation.ts';

test('permite cancelar pedidos de tienda activos', () => {
  for (const fulfillmentStatus of ['pending', 'preparing', 'ready_to_ship', 'shipped', 'delivered']) {
    assert.equal(canCancelManualOrder({ channelCode: 'manual', orderStatus: 'confirmed', fulfillmentStatus }), true);
  }
});

test('oculta cancelar para marketplaces y pedidos terminados', () => {
  for (const channelCode of ['falabella', 'ripley', 'mercado_libre']) {
    assert.equal(canCancelManualOrder({ channelCode, orderStatus: 'confirmed', fulfillmentStatus: 'pending' }), false);
  }
  for (const fulfillmentStatus of ['cancelled', 'returned', 'failed']) {
    assert.equal(canCancelManualOrder({ channelCode: 'manual', orderStatus: 'confirmed', fulfillmentStatus }), false);
  }
  for (const orderStatus of ['cancelled', 'failed']) {
    assert.equal(canCancelManualOrder({ channelCode: 'manual', orderStatus, fulfillmentStatus: 'pending' }), false);
  }
});

test('el vendedor cancela su venta solo antes de salir, sin pago ni comprobante', () => {
  const sale = { paymentStatus: 'pending', fulfillmentStatus: 'ready_to_ship', documentStatus: 'not_requested', shipmentState: 'registrado' };
  assert.equal(salespersonCancelBlocker(sale), null);
  assert.equal(salespersonCancelBlocker({ ...sale, shipmentState: undefined }), null);
  assert.match(salespersonCancelBlocker({ ...sale, shipmentState: 'en_preparacion' }), /courier/);
  assert.match(salespersonCancelBlocker({ ...sale, fulfillmentStatus: 'shipped' }), /courier/);
  assert.match(salespersonCancelBlocker({ ...sale, paymentStatus: 'paid' }), /pago/);
  assert.match(salespersonCancelBlocker({ ...sale, documentStatus: 'accepted' }), /comprobante/);
});
