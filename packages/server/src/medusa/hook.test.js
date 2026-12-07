import test from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { generateWebhookSecret, signWebhook } from '../integration/crypto.js';
import { hookSignatureProblem, registerMedusaHook, requestMedusaPoll } from './hook.js';

const SECRET = generateWebhookSecret();

function signed(body, { secret = SECRET, id = 'msg_1', timestamp = Math.floor(Date.now() / 1000) } = {}) {
  return {
    'webhook-id': id,
    'webhook-timestamp': String(timestamp),
    'webhook-signature': signWebhook(secret, { id, timestamp: String(timestamp), body }),
    'content-type': 'application/json',
  };
}

function appWith(env, polls) {
  const app = new Hono();
  const db = { async query() { return { rows: [] }; } };
  registerMedusaHook(app, { db, env, syncEnabled: async () => true, listAccounts: async () => [4, 5], poll: async (id) => { polls.push(id); return { created: 1 }; } });
  return app;
}

test('firma: válida, ajena, vieja o sin cabeceras', () => {
  const body = '{"event":"order.placed"}';
  const ts = String(Math.floor(Date.now() / 1000));
  const signature = signWebhook(SECRET, { id: 'm', timestamp: ts, body });
  assert.equal(hookSignatureProblem({ secret: SECRET, id: 'm', timestamp: ts, signature, body }), null);
  assert.equal(hookSignatureProblem({ secret: generateWebhookSecret(), id: 'm', timestamp: ts, signature, body }), 'firma inválida');
  assert.equal(hookSignatureProblem({ secret: SECRET, id: 'm', timestamp: ts, signature, body: body + ' ' }), 'firma inválida');
  assert.equal(hookSignatureProblem({ secret: SECRET, id: 'm', timestamp: String(Number(ts) - 600), signature, body }), 'fuera de tiempo');
  assert.equal(hookSignatureProblem({ secret: SECRET, id: 'm', timestamp: ts, signature: null, body }), 'faltan cabeceras');
  assert.equal(hookSignatureProblem({ secret: '', id: 'm', timestamp: ts, signature, body }), 'no configurado');
  assert.equal(hookSignatureProblem({ secret: 'no-es-whsec', id: 'm', timestamp: ts, signature, body }), 'firma inválida');
});

test('ruta: 202 y lee la tienda; firma mala 401; sin secreto 404', async () => {
  const body = '{"event":"order.placed","order_id":"order_1"}';
  const polls = [];
  const app = appWith({ MEDUSA_HOOK_SECRET: SECRET }, polls);
  const ok = await app.request('/hooks/medusa/7', { method: 'POST', body, headers: signed(body) });
  assert.equal(ok.status, 202);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(polls, [7]);
  const bad = await app.request('/hooks/medusa/7', { method: 'POST', body, headers: signed(body, { secret: generateWebhookSecret() }) });
  assert.equal(bad.status, 401);
  const off = await appWith({}, polls).request('/hooks/medusa/7', { method: 'POST', body, headers: signed(body) });
  assert.equal(off.status, 404);
  const junk = await app.request('/hooks/medusa/abc', { method: 'POST', body, headers: signed(body) });
  assert.equal(junk.status, 404);
  assert.deepEqual(polls, [7]);
  const all = await app.request('/hooks/medusa', { method: 'POST', body, headers: signed(body) });
  assert.equal(all.status, 202);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(polls, [7, 4, 5], 'sin id lee todas las tiendas activas');
});

test('lectura: si hay otra en curso reintenta; avisos durante una lectura se juntan en una más', async () => {
  const results = [{ skipped: 'en curso' }, { created: 1 }];
  const calls = [];
  const waits = [];
  const first = await requestMedusaPoll(9, { poll: async (id) => { calls.push(id); return results.shift(); }, wait: async (ms) => { waits.push(ms); } });
  assert.deepEqual(first, { created: 1 });
  assert.deepEqual(calls, [9, 9]);
  assert.deepEqual(waits, [3000]);

  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let count = 0;
  const poll = async () => { count += 1; if (count === 1) await gate; return { created: 0 }; };
  const a = requestMedusaPoll(10, { poll });
  const b = requestMedusaPoll(10, { poll });
  const c = requestMedusaPoll(10, { poll });
  assert.equal(a, b);
  assert.equal(b, c);
  release();
  await a;
  assert.equal(count, 2, 'una lectura más por los avisos que llegaron durante la primera');
});
