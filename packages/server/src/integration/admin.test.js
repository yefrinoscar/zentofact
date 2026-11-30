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

const TEST_ENV = { NODE_ENV: 'test' };
const LIVE_ENV = { RAILWAY_ENVIRONMENT_NAME: 'production' };

test('URL del webhook (test): https, o http solo para localhost', () => {
  assert.equal(validateWebhookUrl(' https://tienda.pe/hooks/zentofact ', TEST_ENV), 'https://tienda.pe/hooks/zentofact');
  assert.equal(validateWebhookUrl('http://localhost:9000/hooks/zentofact', TEST_ENV), 'http://localhost:9000/hooks/zentofact');
  assert.equal(validateWebhookUrl('http://127.0.0.1:9000/hooks', TEST_ENV), 'http://127.0.0.1:9000/hooks');
  assert.equal(validateWebhookUrl('http://[::1]:9000/hooks', TEST_ENV), 'http://[::1]:9000/hooks');
  assert.equal(validateWebhookUrl('https://10.0.0.5/hooks', TEST_ENV), 'https://10.0.0.5/hooks');
  assert.throws(() => validateWebhookUrl('http://tienda.pe/hooks/zentofact', TEST_ENV), /https/);
  assert.throws(() => validateWebhookUrl('http://10.0.0.5/hooks', TEST_ENV), /https/);
  assert.throws(() => validateWebhookUrl('tienda.pe', TEST_ENV), /URL completa/);
  assert.throws(() => validateWebhookUrl('https://user:pass@tienda.pe/hook', TEST_ENV), /usuario/);
});

test('URL del webhook (live): solo https a hosts públicos', () => {
  assert.equal(validateWebhookUrl('https://tienda.pe/hooks/zentofact', LIVE_ENV), 'https://tienda.pe/hooks/zentofact');
  assert.equal(validateWebhookUrl('https://8.8.8.8/hooks', LIVE_ENV), 'https://8.8.8.8/hooks');
  assert.equal(validateWebhookUrl('https://[2606:4700::1111]/hooks', LIVE_ENV), 'https://[2606:4700::1111]/hooks');
  assert.equal(validateWebhookUrl('https://shop.internal-tools.pe/hooks', LIVE_ENV), 'https://shop.internal-tools.pe/hooks');
  assert.equal(validateWebhookUrl('https://tienda.pe/hooks', { NODE_ENV: 'production' }), 'https://tienda.pe/hooks');
  assert.throws(() => validateWebhookUrl('http://localhost:9000/hooks', LIVE_ENV), /https/);
  for (const url of [
    'https://localhost/hooks',
    'https://LOCALHOST./hooks',
    'https://api.localhost/hooks',
    'https://zentofact-api.railway.internal/hooks',
    'https://metadata.google.internal/hooks',
    'https://127.0.0.1/hooks',
    'https://127.1.2.3:8443/hooks',
    'https://2130706433/hooks',
    'https://0x7f000001/hooks',
    'https://0.0.0.0/hooks',
    'https://10.1.2.3/hooks',
    'https://172.16.0.1/hooks',
    'https://172.31.255.255/hooks',
    'https://192.168.1.10/hooks',
    'https://169.254.169.254/latest/meta-data',
    'https://100.64.0.1/hooks',
    'https://[::1]/hooks',
    'https://[::]/hooks',
    'https://[fe80::1]/hooks',
    'https://[fd12:3456::1]/hooks',
    'https://[fc00::1]/hooks',
    'https://[::ffff:127.0.0.1]/hooks',
    'https://[::ffff:10.0.0.1]/hooks',
  ]) {
    assert.throws(() => validateWebhookUrl(url, LIVE_ENV), /dominio público/, url);
  }
});
