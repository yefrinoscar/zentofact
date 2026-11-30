import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CONNECTION_CODE_PREFIX,
  decodeConnectionCode,
  encodeConnectionCode,
  normalizePublicApiUrl,
  resolvePublicApiUrl,
  saveStoreIntegrationSettings,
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

test('URL pública del API: guardada, dominio de Railway u origen', () => {
  const railway = { RAILWAY_PUBLIC_DOMAIN: 'zentofact-api.up.railway.app' };
  assert.deepEqual(
    resolvePublicApiUrl({ saved: 'https://api.example.com/api/v1/', env: railway, origin: 'http://127.0.0.1:3010' }),
    { apiUrl: 'https://api.example.com', source: 'saved' },
  );
  assert.deepEqual(resolvePublicApiUrl({ saved: null, env: railway, origin: 'http://127.0.0.1:3010' }), { apiUrl: 'https://zentofact-api.up.railway.app', source: 'railway' });
  assert.deepEqual(resolvePublicApiUrl({ saved: '  ', env: { RAILWAY_PUBLIC_DOMAIN: 'https://x.up.railway.app/' } }), { apiUrl: 'https://x.up.railway.app', source: 'railway' });
  assert.deepEqual(resolvePublicApiUrl({ env: {}, origin: 'http://127.0.0.1:3010/' }), { apiUrl: 'http://127.0.0.1:3010', source: 'request' });
  assert.deepEqual(resolvePublicApiUrl({ env: {}, origin: null }), { apiUrl: '', source: 'request' });
});

test('URL del API para tiendas: valida y normaliza', () => {
  const live = { RAILWAY_ENVIRONMENT_NAME: 'production' };
  const testEnv = { NODE_ENV: 'test' };
  assert.equal(normalizePublicApiUrl(null, live), null);
  assert.equal(normalizePublicApiUrl('', live), null);
  assert.equal(normalizePublicApiUrl('   ', live), null);
  assert.equal(normalizePublicApiUrl(' https://API.example.com/ ', live), 'https://api.example.com');
  assert.equal(normalizePublicApiUrl('https://api.example.com/api/v1/', live), 'https://api.example.com');
  assert.equal(normalizePublicApiUrl('https://example.com/zentofact/', live), 'https://example.com/zentofact');
  assert.equal(normalizePublicApiUrl('https://api.example.com:8443', live), 'https://api.example.com:8443');
  assert.throws(() => normalizePublicApiUrl('api.example.com', live), /URL completa/);
  assert.throws(() => normalizePublicApiUrl('http://api.example.com', live), /https/);
  assert.throws(() => normalizePublicApiUrl('ftp://api.example.com', live), /https/);
  assert.throws(() => normalizePublicApiUrl('https://user:pass@api.example.com', live), /usuario/);
  assert.throws(() => normalizePublicApiUrl('https://api.example.com/?a=1', live), /parámetros/);
  assert.throws(() => normalizePublicApiUrl('https://api.example.com/#x', live), /parámetros/);
  assert.throws(() => normalizePublicApiUrl('https://api.example.com/?', live), /parámetros/);
  assert.throws(() => normalizePublicApiUrl('https://localhost', live), /dominio público/);
  assert.throws(() => normalizePublicApiUrl('https://10.0.0.5', live), /dominio público/);
  assert.throws(() => normalizePublicApiUrl('http://localhost:3010', live), /https/);
  assert.throws(() => normalizePublicApiUrl(42, live), /texto/);
  assert.throws(() => normalizePublicApiUrl(`https://api.example.com/${'a'.repeat(300)}`, live), /larga/);
  // Solo en test: http a localhost/127.0.0.1.
  assert.equal(normalizePublicApiUrl('http://localhost:3010/', testEnv), 'http://localhost:3010');
  assert.equal(normalizePublicApiUrl('http://127.0.0.1:3010/api/v1', testEnv), 'http://127.0.0.1:3010');
  assert.throws(() => normalizePublicApiUrl('http://10.0.0.5:3010', testEnv), /https/);
});

test('guardar la URL del API comprueba /health antes de tocar la BD', async () => {
  const live = { RAILWAY_ENVIRONMENT_NAME: 'production' };
  const db = { query: async () => { throw new Error('no debe consultar la BD'); } };
  const respond = (status, body) => async () => new Response(JSON.stringify(body), { status });
  const calls = [];
  const fetchSpy = async (target, init) => { calls.push({ target, init }); return new Response('nope', { status: 503 }); };
  await assert.rejects(
    saveStoreIntegrationSettings(db, { publicApiUrl: 'https://api.example.com/api/v1' }, { env: live, fetchImpl: fetchSpy }),
    /No se pudo comprobar https:\/\/api\.example\.com\/health/,
  );
  assert.equal(calls[0].target, 'https://api.example.com/health');
  await assert.rejects(
    saveStoreIntegrationSettings(db, { publicApiUrl: 'https://api.example.com' }, { env: live, fetchImpl: respond(200, { ok: true, service: 'otra-cosa' }) }),
    /API de Zentofact/,
  );
  await assert.rejects(
    saveStoreIntegrationSettings(db, { publicApiUrl: 'https://api.example.com' }, { env: live, fetchImpl: async () => { throw new TypeError('fetch failed'); } }),
    /No se pudo comprobar/,
  );
  await assert.rejects(saveStoreIntegrationSettings(db, { publicApiUrl: 'http://api.example.com' }, { env: live }), /https/);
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
