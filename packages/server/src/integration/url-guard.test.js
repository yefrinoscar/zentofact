import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertResolvesPublic,
  isInternalHost,
  isPrivateAddress,
  validateBackendUrl,
  validateWebhookUrl,
} from './url-guard.js';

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

const INTERNAL_URLS = [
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
];

test('URL del webhook (live): solo https a hosts públicos', () => {
  assert.equal(validateWebhookUrl('https://tienda.pe/hooks/zentofact', LIVE_ENV), 'https://tienda.pe/hooks/zentofact');
  assert.equal(validateWebhookUrl('https://8.8.8.8/hooks', LIVE_ENV), 'https://8.8.8.8/hooks');
  assert.equal(validateWebhookUrl('https://[2606:4700::1111]/hooks', LIVE_ENV), 'https://[2606:4700::1111]/hooks');
  assert.equal(validateWebhookUrl('https://shop.internal-tools.pe/hooks', LIVE_ENV), 'https://shop.internal-tools.pe/hooks');
  assert.equal(validateWebhookUrl('https://tienda.pe/hooks', { NODE_ENV: 'production' }), 'https://tienda.pe/hooks');
  assert.throws(() => validateWebhookUrl('http://localhost:9000/hooks', LIVE_ENV), /https/);
  for (const url of INTERNAL_URLS) {
    assert.throws(() => validateWebhookUrl(url, LIVE_ENV), /dominio público/, url);
  }
});

test('hosts e IPs internas', () => {
  assert.equal(isInternalHost('tienda.pe'), false);
  assert.equal(isInternalHost('svc.railway.internal'), true);
  assert.equal(isPrivateAddress('10.0.0.1'), true);
  assert.equal(isPrivateAddress('fd00::1'), true);
  assert.equal(isPrivateAddress('::ffff:192.168.0.1'), true);
  assert.equal(isPrivateAddress('104.16.0.1'), false);
  assert.equal(isPrivateAddress('2606:4700::1111'), false);
  assert.equal(isPrivateAddress('no-es-ip'), true);
});

test('URL del backend Medusa: normaliza y rechaza query, fragmento y hosts internos', async () => {
  const lookup = async () => [{ address: '104.16.0.1', family: 4 }];
  assert.equal(await validateBackendUrl(' https://Tienda.example.com/ ', { env: LIVE_ENV, lookup }), 'https://tienda.example.com');
  assert.equal(await validateBackendUrl('https://tienda.example.com/admin/', { env: LIVE_ENV, lookup }), 'https://tienda.example.com');
  assert.equal(await validateBackendUrl('https://tienda.example.com/medusa', { env: LIVE_ENV, lookup }), 'https://tienda.example.com/medusa');
  assert.equal(await validateBackendUrl('http://127.0.0.1:9000', { env: TEST_ENV }), 'http://127.0.0.1:9000');
  await assert.rejects(validateBackendUrl('https://tienda.example.com/?a=1', { env: LIVE_ENV, lookup }), /parámetros/);
  await assert.rejects(validateBackendUrl('https://tienda.example.com/#x', { env: LIVE_ENV, lookup }), /parámetros/);
  await assert.rejects(validateBackendUrl('http://tienda.example.com', { env: LIVE_ENV, lookup }), /https/);
  await assert.rejects(validateBackendUrl('https://10.0.0.1', { env: LIVE_ENV, lookup }), /dominio público/);
  await assert.rejects(validateBackendUrl('tienda', { env: LIVE_ENV, lookup }), /URL completa/);
});

test('DNS en live: un dominio que resuelve a una IP privada se rechaza; en test no se resuelve', async () => {
  const url = new URL('https://rebind.example.com');
  await assert.rejects(
    assertResolvesPublic(url, { env: LIVE_ENV, lookup: async () => [{ address: '104.16.0.1' }, { address: '10.0.0.7' }] }),
    /IP interna/,
  );
  await assert.rejects(
    assertResolvesPublic(url, { env: LIVE_ENV, lookup: async () => { throw new Error('ENOTFOUND'); } }),
    /no se pudo resolver/,
  );
  await assertResolvesPublic(url, { env: LIVE_ENV, lookup: async () => [{ address: '2606:4700::1111' }] });
  let called = false;
  await assertResolvesPublic(url, { env: TEST_ENV, lookup: async () => { called = true; return []; } });
  assert.equal(called, false);
  await assert.rejects(
    validateBackendUrl('https://rebind.example.com', { env: LIVE_ENV, lookup: async () => [{ address: '169.254.169.254' }] }),
    /IP interna/,
  );
});
