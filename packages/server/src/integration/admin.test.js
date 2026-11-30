import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CONNECTION_CODE_PREFIX,
  decodeConnectionCode,
  encodeConnectionCode,
  publicApiUrl,
  validateWebhookUrl,
} from './admin.js';

test('código de conexión: prefijo, base64url sin relleno y JSON v1', () => {
  const code = encodeConnectionCode({
    apiUrl: 'https://api.zentofact.app/api/v1/',
    apiKey: 'zf_live_abcdef0123456789_secret',
    webhookSecret: 'whsec_c2VjcmV0',
    account: { id: '12', name: 'Tienda web · LIMBO' },
  });
  assert.ok(code.startsWith(CONNECTION_CODE_PREFIX));
  assert.match(code.slice(CONNECTION_CODE_PREFIX.length), /^[A-Za-z0-9_-]+$/);
  assert.deepEqual(decodeConnectionCode(`${code.slice(0, 15)}\n ${code.slice(15)}`), {
    v: 1,
    apiUrl: 'https://api.zentofact.app',
    apiKey: 'zf_live_abcdef0123456789_secret',
    webhookSecret: 'whsec_c2VjcmV0',
    account: { id: 12, name: 'Tienda web · LIMBO' },
  });
});

test('URL pública del API: variable explícita, dominio de Railway u origen', () => {
  assert.equal(publicApiUrl({ INTEGRATION_PUBLIC_API_URL: 'https://api.example.com/api/v1/', RAILWAY_PUBLIC_DOMAIN: 'x.up.railway.app' }), 'https://api.example.com');
  assert.equal(publicApiUrl({ RAILWAY_PUBLIC_DOMAIN: 'zentofact-api.up.railway.app' }), 'https://zentofact-api.up.railway.app');
  assert.equal(publicApiUrl({}, 'http://127.0.0.1:3010/'), 'http://127.0.0.1:3010');
  assert.equal(publicApiUrl({}, null), '');
});

test('URL del webhook: https, o http solo para localhost', () => {
  assert.equal(validateWebhookUrl(' https://tienda.pe/hooks/zentofact '), 'https://tienda.pe/hooks/zentofact');
  assert.equal(validateWebhookUrl('http://localhost:9000/hooks/zentofact'), 'http://localhost:9000/hooks/zentofact');
  assert.throws(() => validateWebhookUrl('http://tienda.pe/hooks/zentofact'), /https/);
  assert.throws(() => validateWebhookUrl('tienda.pe'), /URL completa/);
  assert.throws(() => validateWebhookUrl('https://user:pass@tienda.pe/hook'), /usuario/);
});
