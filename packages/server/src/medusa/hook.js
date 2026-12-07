// Aviso de la tienda Medusa: «hay un pedido pagado, léelo ya».
//
// La tienda (limbo.pe) firma un POST /hooks/medusa/:accountId al colocar un
// pedido o capturar un pago, con Standard Webhooks (webhook-id,
// webhook-timestamp, webhook-signature) y el secreto MEDUSA_HOOK_SECRET
// (whsec_…). El aviso no trae datos del pedido: Zentofact hace en el acto la
// misma lectura que el poller de cada 60 s, que ya decide si está pagado, lo
// crea y dispara el envío Dinsides. El poller sigue siendo la red de seguridad.

import { verifyWebhookSignature } from '../integration/crypto.js';
import { isMedusaSyncEnabled } from '../system-config.js';
import { listActiveMedusaAccountIds } from './accounts.js';
import { pollMedusaAccount } from './poller.js';

const MAX_SKEW_SECONDS = 5 * 60;
const BUSY_RETRY_MS = 3_000;
const BUSY_RETRIES = 5;

const log = (...args) => console.log('[medusa]', ...args);

/** null si la firma es válida; si no, el motivo (sin detalles para el cliente). */
export function hookSignatureProblem({ secret, id, timestamp, signature, body, now = Date.now() }) {
  if (!secret) return 'no configurado';
  if (!id || !timestamp || !signature) return 'faltan cabeceras';
  const seconds = Number(timestamp);
  if (!Number.isFinite(seconds) || Math.abs(now / 1000 - seconds) > MAX_SKEW_SECONDS) return 'fuera de tiempo';
  try {
    if (!verifyWebhookSignature(secret, { id, timestamp, body, header: signature })) return 'firma inválida';
  } catch {
    return 'firma inválida';
  }
  return null;
}

const pending = new Map();

/**
 * Lee la tienda en cuanto se pueda. Si ya hay una lectura en curso (del poller
 * o de otro aviso) pudo empezar antes del pedido: se reintenta en 3 s. Avisos
 * que llegan durante una lectura se juntan en una sola lectura más.
 */
export function requestMedusaPoll(accountId, deps = {}) {
  const key = String(accountId);
  const current = pending.get(key);
  if (current) {
    current.again = true;
    return current.promise;
  }
  const state = { again: false, promise: null };
  const poll = deps.poll || ((id) => pollMedusaAccount(deps.db, id));
  const wait = deps.wait || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  state.promise = (async () => {
    let result = null;
    try {
      for (let round = 0; round < 1 + BUSY_RETRIES; round += 1) {
        state.again = false;
        result = await poll(Number(accountId));
        if (result?.skipped === 'en curso') { await wait(BUSY_RETRY_MS); continue; }
        if (!state.again) break;
      }
      return result;
    } finally {
      pending.delete(key);
    }
  })();
  pending.set(key, state);
  return state.promise;
}

/**
 * Ruta pública POST /hooks/medusa[/:accountId] (sin sesión; la firma es la
 * autorización). Sin id lee todas las tiendas Medusa activas: el secreto es
 * uno solo y el aviso no trae datos, así que no hace falta saber cuál es.
 */
export function registerMedusaHook(app, { db, env = process.env, poll, syncEnabled = isMedusaSyncEnabled, listAccounts = listActiveMedusaAccountIds } = {}) {
  const handler = async (c) => {
    const param = c.req.param('accountId');
    const accountId = param == null ? null : Number(param);
    if (param != null && (!Number.isSafeInteger(accountId) || accountId <= 0)) return c.json({ error: 'No encontrado' }, 404);
    const body = await c.req.text();
    const problem = hookSignatureProblem({
      secret: String(env.MEDUSA_HOOK_SECRET || '').trim(),
      id: c.req.header('webhook-id'),
      timestamp: c.req.header('webhook-timestamp'),
      signature: c.req.header('webhook-signature'),
      body,
    });
    if (problem === 'no configurado') return c.json({ error: 'No encontrado' }, 404);
    if (problem) return c.json({ error: 'Firma inválida' }, 401);
    const pool = db || (await import('@zentofact/core')).pool;
    if (!await syncEnabled(pool)) return c.json({ ok: true, skipped: 'sincronización apagada' }, 202);
    const ids = accountId ? [accountId] : await listAccounts(pool);
    for (const id of ids) {
      requestMedusaPoll(id, { db: pool, poll })
        .then((result) => {
          if (result?.created || result?.error) log(`aviso de la tienda ${id}:`, JSON.stringify(result));
        })
        .catch((error) => log(`aviso de la tienda ${id} falló:`, error?.message || error));
    }
    return c.json({ ok: true }, 202);
  };
  app.post('/hooks/medusa', handler);
  app.post('/hooks/medusa/:accountId', handler);
}
