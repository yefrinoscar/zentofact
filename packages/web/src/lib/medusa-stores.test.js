import test from 'node:test';
import assert from 'node:assert/strict';
import {
  capabilitiesText,
  changeKeyLocation,
  deliveryErrorText,
  stockDelta,
  stockSummary,
  storeStatus,
  syncSummary,
} from './medusa-stores.ts';

const sync = { lastPollAt: null, lastSuccessAt: null, lastError: null, lastErrorAt: null, lastStockPushAt: null, lastReconcileAt: null, stockError: null };

test('estado de la tienda: conectada, clave rechazada o desconectada', () => {
  assert.deepEqual(storeStatus({ active: true, connected: true, endpoint: { active: true, disabledReason: null } }), { ok: true, label: 'Conectada' });
  assert.deepEqual(storeStatus({ active: true, connected: false, endpoint: { active: false, disabledReason: '401' } }), { ok: false, label: 'Clave rechazada' });
  assert.deepEqual(storeStatus({ active: false, connected: false, endpoint: null }), { ok: false, label: 'Desconectada' });
});

test('lectura de pedidos y stock', () => {
  assert.match(syncSummary({ sync }, false), /pausada/);
  assert.equal(syncSummary({ sync }, true), 'Todavía no se leyeron pedidos.');
  assert.match(syncSummary({ sync: { ...sync, lastError: 'timeout' } }, true), /error: timeout/);
  assert.match(stockSummary({ stockSync: 'paused', stockLocationName: 'Lima', sync }), /en pausa/);
  assert.match(stockSummary({ stockSync: 'on', stockLocationName: 'Lima', sync }), /activo en Lima/);
  assert.match(stockSummary({ stockSync: 'on', stockLocationName: null, sync: { ...sync, stockError: 'HTTP 500' } }), /error: HTTP 500/);
});

test('errores de entrega y capacidades', () => {
  assert.equal(
    deliveryErrorText({ type: 'order.ready', orderNumber: 'L-ABC', status: 'failed', statusCode: 400, error: 'No stock reservation found', attempts: 1, at: null }),
    'Preparado L-ABC: No stock reservation found (falló)',
  );
  assert.equal(
    deliveryErrorText({ type: 'document.accepted', orderNumber: null, status: 'pending', statusCode: 503, error: null, attempts: 2, at: null }),
    'Comprobante: HTTP 503 (reintento 2)',
  );
  assert.equal(capabilitiesText({ orderDocuments: false, orderConfirm: false }), 'pedidos, despacho, stock');
  assert.equal(capabilitiesText({ orderDocuments: true, orderConfirm: true }), 'pedidos, despacho, stock, comprobantes, confirmación');
  assert.equal(stockDelta({ currentStocked: null, targetStocked: 4 }), 4);
  assert.equal(stockDelta({ currentStocked: 10, targetStocked: 7 }), -3);
});

test('cambiar clave: almacén conservado, a elegir o único', () => {
  const two = [{ id: 'sloc_1', name: 'Lima' }, { id: 'sloc_2', name: 'Cusco' }];
  assert.deepEqual(changeKeyLocation('sloc_1', null, null), { needsLocation: false, selectedLocation: 'sloc_1' });
  assert.deepEqual(changeKeyLocation('sloc_1', two, null), { needsLocation: false, selectedLocation: 'sloc_1' });
  assert.deepEqual(changeKeyLocation(null, two, null), { needsLocation: true, selectedLocation: null });
  assert.deepEqual(changeKeyLocation(null, two, 'sloc_2'), { needsLocation: true, selectedLocation: 'sloc_2' });
  assert.deepEqual(changeKeyLocation('sloc_gone', [two[0]], null), { needsLocation: true, selectedLocation: 'sloc_1' });
  assert.deepEqual(changeKeyLocation(null, [], null), { needsLocation: true, selectedLocation: null });
});
