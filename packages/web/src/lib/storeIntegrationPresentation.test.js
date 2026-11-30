import test from 'node:test';
import assert from 'node:assert/strict';
import { pingMessage } from './storeIntegrationPresentation.ts';

test('mensaje del ping según el estado de la entrega', () => {
  assert.match(pingMessage(null), /en cola/);
  assert.equal(pingMessage({ status: 'delivered', statusCode: 200 }), 'La tienda respondió 200.');
  assert.match(pingMessage({ status: 'pending', statusCode: 500, error: 'HTTP 500' }), /HTTP 500.*Se reintentará/);
  assert.match(pingMessage({ status: 'pending', statusCode: null, error: 'ECONNREFUSED' }), /ECONNREFUSED/);
  assert.match(pingMessage({ status: 'disabled', statusCode: 410 }), /HTTP 410: webhook desactivado/);
  assert.match(pingMessage({ status: 'failed', statusCode: 404, error: 'HTTP 404' }), /Reintentos agotados/);
  assert.match(pingMessage({ status: 'postponed' }), /desactivada/);
});
