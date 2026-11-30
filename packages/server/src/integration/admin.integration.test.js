// Integración con PostgreSQL real: alta de la tienda web desde el admin.
// Ejecuta con INTEGRATION_TEST_DATABASE_URL=postgresql://... (crea y borra un schema propio).
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';

const baseUrl = process.env.INTEGRATION_TEST_DATABASE_URL;
const schema = `store_admin_test_${process.pid}_${Date.now()}`;

test('PostgreSQL real: conectar, rotar, editar, desactivar y probar la tienda web', {
  skip: !baseUrl && 'define INTEGRATION_TEST_DATABASE_URL para ejecutar la integración',
  timeout: 120_000,
}, async (t) => {
  const admin = new pg.Pool({ connectionString: baseUrl, max: 2 });
  await admin.query(`create schema ${schema}`);
  const url = new URL(baseUrl);
  url.searchParams.set('options', `-c search_path=${schema},public`);
  process.env.DATABASE_URL_POSTGRES = url.toString();
  process.env.INTEGRATION_ENCRYPTION_KEY = 'clave-de-prueba-para-integracion-123';
  process.env.NODE_ENV = 'test';
  delete process.env.RAILWAY_ENVIRONMENT_NAME;
  delete process.env.RAILWAY_ENVIRONMENT;
  delete process.env.RAILWAY_PUBLIC_DOMAIN;
  process.env.INTEGRATION_PUBLIC_API_URL = 'https://api.zentofact.test';

  const core = await import('@zentofact/core');
  const db = core.pool;
  try {
    await core.runMigrations(db);
    const adminApi = await import('./admin.js');
    const { createIntegrationApp } = await import('./app.js');
    const { verifyWebhookSignature, decryptSecret } = await import('./crypto.js');
    const app = createIntegrationApp();
    const policy = (token) => app.request('/policy', { headers: { authorization: `Bearer ${token}` } });

    const company = (await db.query(
      `insert into companies (nombre, ruc, razon_social, nombre_comercial) values ('LIMBO', '20100070970', 'LIMBO SAC', 'LIMBO') returning id`,
    )).rows[0];
    const other = (await db.query(
      `insert into companies (nombre, ruc, razon_social) values ('OTRA', '20100070970', 'OTRA SAC') returning id`,
    )).rows[0];

    let first;
    await t.test('sin tienda: lista vacía con la URL pública', async () => {
      const listed = await adminApi.listStoreIntegrations(db, company.id);
      assert.deepEqual(listed, { apiUrl: 'https://api.zentofact.test', accounts: [] });
      await assert.rejects(adminApi.listStoreIntegrations(db, 999999), /No existe la empresa/);
    });

    await t.test('conectar valida la URL y entrega un código que autentica', async () => {
      await assert.rejects(adminApi.connectStoreIntegration(db, company.id, { webhookUrl: 'http://tienda.pe/hooks' }), /https/);
      first = await adminApi.connectStoreIntegration(db, company.id, {
        webhookUrl: 'https://tienda.pe/hooks/zentofact',
        issuanceMode: 'on_request',
      });
      const code = adminApi.decodeConnectionCode(first.connectionCode);
      assert.equal(code.v, 1);
      assert.equal(code.apiUrl, 'https://api.zentofact.test');
      assert.match(code.apiKey, /^zf_test_[a-z0-9]+_[a-z0-9]+$/);
      assert.match(code.webhookSecret, /^whsec_/);
      assert.deepEqual(code.account, { id: first.accountId, name: 'Tienda web · LIMBO' });
      assert.equal((await policy(code.apiKey)).status, 200);

      assert.equal(first.account.active, true);
      assert.equal(first.account.endpoint.url, 'https://tienda.pe/hooks/zentofact');
      assert.equal(first.account.keys.length, 1);
      assert.equal(first.account.keys[0].label, 'admin');
      assert.ok(!JSON.stringify(first.account).includes(code.apiKey.split('_')[3]));

      const listed = await adminApi.listStoreIntegrations(db, company.id);
      assert.equal(listed.accounts.length, 1);
      assert.equal(JSON.stringify(listed).includes(code.webhookSecret), false);
    });

    await t.test('otra empresa no ve ni toca la tienda', async () => {
      assert.deepEqual((await adminApi.listStoreIntegrations(db, other.id)).accounts, []);
      await assert.rejects(adminApi.updateStoreIntegration(db, other.id, first.accountId, { active: false }), /no pertenece/);
      await assert.rejects(adminApi.rotateStoreIntegration(db, other.id, first.accountId), /no pertenece/);
      await assert.rejects(adminApi.pingStoreIntegration(db, other.id, first.accountId), /no pertenece/);
    });

    await t.test('rotar revoca la llave anterior y cambia el secreto', async () => {
      const before = adminApi.decodeConnectionCode(first.connectionCode);
      const rotated = await adminApi.rotateStoreIntegration(db, company.id, first.accountId);
      const after = adminApi.decodeConnectionCode(rotated.connectionCode);
      assert.notEqual(after.apiKey, before.apiKey);
      assert.notEqual(after.webhookSecret, before.webhookSecret);
      assert.equal((await policy(before.apiKey)).status, 401);
      assert.equal((await policy(after.apiKey)).status, 200);
      assert.equal(rotated.account.endpoint.url, 'https://tienda.pe/hooks/zentofact');
      assert.equal(rotated.account.keys.filter((key) => !key.revokedAt).length, 1);
      first = rotated;
    });

    await t.test('editar la URL conserva el secreto; emisión y nota de crédito', async () => {
      const secretBefore = (await db.query(
        `select secret_encrypted from integration_endpoints where channel_account_id=$1 and active`, [first.accountId],
      )).rows[0].secret_encrypted;
      const { account } = await adminApi.updateStoreIntegration(db, company.id, first.accountId, {
        webhookUrl: 'https://backend.tienda.pe/hooks/zentofact',
        issuanceMode: 'always',
        creditNoteOnCancel: 'manual',
      });
      assert.equal(account.endpoint.url, 'https://backend.tienda.pe/hooks/zentofact');
      assert.equal(account.issuanceMode, 'always');
      assert.equal(account.creditNoteOnCancel, 'manual');
      const row = (await db.query(
        `select e.secret_encrypted, a.document_requirement from integration_endpoints e
         join order_channel_accounts a on a.id=e.channel_account_id where e.channel_account_id=$1 and e.active`,
        [first.accountId],
      )).rows[0];
      assert.equal(row.secret_encrypted, secretBefore);
      assert.equal(row.document_requirement, 'required');
      const body = await (await policy(adminApi.decodeConnectionCode(first.connectionCode).apiKey)).json();
      assert.equal(body.issuance.mode, 'always');
      assert.equal(body.creditNoteOnCancel, 'manual');
      await assert.rejects(adminApi.updateStoreIntegration(db, company.id, first.accountId, { issuanceMode: 'nunca' }), /inválido/);
    });

    await t.test('desactivar responde 401 a la tienda; reactivar la recupera', async () => {
      const apiKey = adminApi.decodeConnectionCode(first.connectionCode).apiKey;
      const off = await adminApi.updateStoreIntegration(db, company.id, first.accountId, { active: false });
      assert.equal(off.account.active, false);
      assert.equal((await policy(apiKey)).status, 401);
      const on = await adminApi.updateStoreIntegration(db, company.id, first.accountId, { active: true });
      assert.equal(on.account.active, true);
      assert.equal((await policy(apiKey)).status, 200);
    });

    await t.test('probar webhook firma integration.ping y muestra la entrega', async () => {
      const secret = adminApi.decodeConnectionCode(first.connectionCode).webhookSecret;
      const calls = [];
      const fetchImpl = async (target, init) => {
        calls.push({ target, init });
        return new Response('{}', { status: 200 });
      };
      const result = await adminApi.pingStoreIntegration(db, company.id, first.accountId, { fetchImpl });
      assert.equal(result.delivery.status, 'delivered');
      assert.equal(calls.length, 1);
      assert.equal(calls[0].target, 'https://backend.tienda.pe/hooks/zentofact');
      const body = JSON.parse(calls[0].init.body);
      assert.equal(body.type, 'integration.ping');
      assert.equal(body.data.accountId, first.accountId);
      assert.equal(body.data.externalId, undefined);
      assert.ok(verifyWebhookSignature(secret, {
        id: calls[0].init.headers['webhook-id'],
        timestamp: calls[0].init.headers['webhook-timestamp'],
        body: calls[0].init.body,
        header: calls[0].init.headers['webhook-signature'],
      }));
      assert.equal(result.account.endpoint.lastDelivery.type, 'integration.ping');
      assert.equal(result.account.endpoint.lastDelivery.status, 'delivered');

      const failing = await adminApi.pingStoreIntegration(db, company.id, first.accountId, {
        fetchImpl: async () => new Response('nope', { status: 404 }),
      });
      assert.equal(failing.delivery.status, 'pending');
      assert.equal(failing.delivery.statusCode, 404);
      assert.equal(failing.account.endpoint.failingDeliveries, 1);
      assert.ok(decryptSecret);
    });

    await t.test('reconectar reutiliza la cuenta y deja una sola llave activa', async () => {
      const again = await adminApi.connectStoreIntegration(db, company.id, { webhookUrl: 'https://tienda.pe/hooks/zentofact' });
      assert.equal(again.accountId, first.accountId);
      assert.equal(again.account.keys.filter((key) => !key.revokedAt).length, 1);
      assert.equal((await adminApi.listStoreIntegrations(db, company.id)).accounts.length, 1);
    });
  } finally {
    await db.end().catch(() => {});
    await admin.query(`drop schema if exists ${schema} cascade`);
    await admin.end();
  }
});
