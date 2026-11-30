// Alta y gestión de la tienda web de una empresa desde el admin
// (Empresas → Canales → Tienda web). Sirve para cualquier tienda que
// implemente docs/store-integration-api-v1.md.
//
// La llave y el secreto del webhook se entregan una sola vez dentro de un
// código de conexión: zfconn_v1_ + base64url(JSON). La tienda lo pega en su
// admin y queda conectada.

import { ensureSystemConfigTable } from '../system-config.js';
import { serverKeyEnv } from './crypto.js';
import { deliverOne } from './deliveries.js';
import { provisionIntegration } from './provision.js';
import {
  CREDIT_NOTE_POLICIES,
  ISSUANCE_MODES,
  documentRequirementForIssuance,
  storeSettings,
} from './settings.js';

export const CONNECTION_CODE_PREFIX = 'zfconn_v1_';

export class StoreIntegrationError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'StoreIntegrationError';
    this.status = status;
  }
}

const normalizeBaseUrl = (value) => String(value || '').trim().replace(/\/+$/, '').replace(/\/api\/v1$/, '');

export const STORE_INTEGRATION_SETTINGS_KEY = 'store_integration';

/**
 * Base del API que usará la tienda (sin /api/v1) y de dónde sale:
 * la URL guardada desde el admin, el dominio público que asigna Railway o,
 * en local, el origen de la petición.
 */
export function resolvePublicApiUrl({ saved = null, env = process.env, origin = null } = {}) {
  const explicit = normalizeBaseUrl(saved);
  if (explicit) return { apiUrl: explicit, source: 'saved' };
  const domain = String(env.RAILWAY_PUBLIC_DOMAIN || '').trim().replace(/^https?:\/\//, '').replace(/\/+$/, '');
  if (domain) return { apiUrl: `https://${domain}`, source: 'railway' };
  return { apiUrl: normalizeBaseUrl(origin), source: 'request' };
}

/**
 * Valida la URL del API para tiendas guardada desde el admin. Devuelve la
 * base normalizada (sin barra final ni /api/v1) o null si viene vacía.
 * https a un host público; solo en entorno test se acepta http a localhost.
 */
export function normalizePublicApiUrl(value, env = process.env) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') throw new StoreIntegrationError('La URL del API debe ser texto.');
  const raw = value.trim();
  if (!raw) return null;
  if (raw.length > 300) throw new StoreIntegrationError('La URL del API es demasiado larga.');
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new StoreIntegrationError('Escribe la URL completa del API (https://api.tu-dominio.com).');
  }
  const testEnv = serverKeyEnv(env) === 'test';
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (url.protocol !== 'https:' && !(testEnv && url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(host))) {
    throw new StoreIntegrationError('La URL del API debe usar https.');
  }
  if (!testEnv && isInternalWebhookHost(url.hostname)) {
    throw new StoreIntegrationError('La URL del API debe ser un dominio público; no se aceptan localhost, IPs privadas ni nombres internos.');
  }
  if (url.username || url.password) throw new StoreIntegrationError('La URL del API no puede llevar usuario ni contraseña.');
  if (url.search || url.hash || raw.includes('?') || raw.includes('#')) {
    throw new StoreIntegrationError('La URL del API no puede llevar parámetros (?) ni fragmentos (#).');
  }
  return normalizeBaseUrl(`${url.origin}${url.pathname}`);
}

/** URL del API para tiendas guardada desde el admin (global para la instalación), o null. */
export async function loadSavedPublicApiUrl(db) {
  try {
    const row = (await db.query('select value from system_settings where key=$1', [STORE_INTEGRATION_SETTINGS_KEY])).rows[0];
    return normalizeBaseUrl(row?.value?.publicApiUrl) || null;
  } catch (error) {
    if (error?.code === '42P01') return null; // system_settings aún no existe
    throw error;
  }
}

const MISSING_API_URL = 'Falta la URL del API para la tienda. Guárdala en Empresas → Canales → Tienda web.';

async function publicApiUrlFor(db, { env = process.env, origin = null } = {}) {
  return resolvePublicApiUrl({ saved: await loadSavedPublicApiUrl(db), env, origin });
}

const HEALTH_TIMEOUT_MS = 5_000;

async function assertZentofactHealth(apiUrl, fetchImpl) {
  const target = `${apiUrl}/health`;
  const unreachable = `No se pudo comprobar ${target}: no respondió como el API de Zentofact. Revisa que el dominio apunte a este API.`;
  let response;
  try {
    response = await fetchImpl(target, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) });
  } catch {
    throw new StoreIntegrationError(unreachable);
  }
  const body = response.status === 200 ? await response.json().catch(() => null) : null;
  if (body?.service !== 'zentofact-api') throw new StoreIntegrationError(unreachable);
}

/**
 * PUT: guarda (o borra con null/'') la URL del API para tiendas. Antes de
 * guardar comprueba que ${url}/health responda como el API de Zentofact.
 */
export async function saveStoreIntegrationSettings(db, input = {}, {
  env = process.env,
  origin = null,
  actorId = null,
  fetchImpl = globalThis.fetch,
} = {}) {
  const publicApiUrl = normalizePublicApiUrl(input.publicApiUrl, env);
  if (publicApiUrl) await assertZentofactHealth(publicApiUrl, fetchImpl);
  await ensureSystemConfigTable(db);
  if (publicApiUrl) {
    await db.query(
      `insert into system_settings (key, value, updated_at, updated_by)
       values ($1, $2::jsonb, now(), $3)
       on conflict (key) do update set value=excluded.value, updated_at=now(), updated_by=excluded.updated_by`,
      [STORE_INTEGRATION_SETTINGS_KEY, JSON.stringify({ publicApiUrl }), actorId == null ? null : String(actorId)],
    );
  } else {
    await db.query('delete from system_settings where key=$1', [STORE_INTEGRATION_SETTINGS_KEY]);
  }
  const { apiUrl, source } = await publicApiUrlFor(db, { env, origin });
  return { apiUrl, apiUrlSource: source };
}

export function encodeConnectionCode({ apiUrl, apiKey, webhookSecret, account }) {
  const body = {
    v: 1,
    apiUrl: normalizeBaseUrl(apiUrl),
    apiKey,
    webhookSecret,
    account: { id: Number(account.id), name: account.name || null },
  };
  return CONNECTION_CODE_PREFIX + Buffer.from(JSON.stringify(body), 'utf8').toString('base64url');
}

export function decodeConnectionCode(code) {
  const value = String(code || '').replace(/\s+/g, '');
  if (!value.startsWith(CONNECTION_CODE_PREFIX)) throw new Error('Código de conexión inválido.');
  return JSON.parse(Buffer.from(value.slice(CONNECTION_CODE_PREFIX.length), 'base64url').toString('utf8'));
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
const INTERNAL_SUFFIXES = ['.localhost', '.internal', '.local'];

function ipv4Parts(host) {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return null;
  const parts = host.split('.').map(Number);
  return parts.every((part) => part <= 255) ? parts : null;
}

function privateIpv4([a, b]) {
  return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) || a >= 224;
}

/** IPv6 literal (sin corchetes) de loopback, no especificada, link-local, ULA o IPv4 mapeada privada. */
function privateIpv6(host) {
  const value = host.toLowerCase();
  if (value === '::' || value === '::1') return true;
  const mapped = value.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (mapped) return !ipv4Parts(mapped[1]) || privateIpv4(ipv4Parts(mapped[1]));
  const hexMapped = value.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hexMapped) {
    const hi = parseInt(hexMapped[1], 16);
    return privateIpv4([hi >> 8, hi & 255]);
  }
  const first = parseInt(value.split(':')[0] || '0', 16);
  return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80 || (first & 0xff00) === 0xff00;
}

/** true si el host apunta a la red interna (loopback, privada, link-local, ULA o nombre interno). */
export function isInternalWebhookHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host || LOCAL_HOSTS.has(host) || INTERNAL_SUFFIXES.some((suffix) => host.endsWith(suffix))) return true;
  const v4 = ipv4Parts(host);
  if (v4) return privateIpv4(v4);
  if (host.includes(':')) return privateIpv6(host);
  return false;
}

/**
 * https a un host público. Solo en entorno test (serverKeyEnv) se aceptan
 * localhost/IPs privadas, y http a localhost, para pruebas locales.
 * No resuelve DNS: un dominio público que resuelva a una IP interna no se detecta aquí.
 */
export function validateWebhookUrl(value, env = process.env) {
  const raw = String(value || '').trim();
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new StoreIntegrationError('Escribe la URL completa del webhook de la tienda (https://…/hooks/zentofact).');
  }
  const testEnv = serverKeyEnv(env) === 'test';
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (url.protocol !== 'https:' && !(testEnv && url.protocol === 'http:' && LOCAL_HOSTS.has(host))) {
    throw new StoreIntegrationError('La URL del webhook debe usar https.');
  }
  if (!testEnv && isInternalWebhookHost(url.hostname)) {
    throw new StoreIntegrationError('La URL del webhook debe apuntar a un dominio público de la tienda; no se aceptan localhost, IPs privadas ni nombres internos.');
  }
  if (url.username || url.password) throw new StoreIntegrationError('La URL del webhook no puede llevar usuario ni contraseña.');
  if (raw.length > 500) throw new StoreIntegrationError('La URL del webhook es demasiado larga.');
  return url.toString();
}

function parseCompanyId(value) {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw new StoreIntegrationError('Empresa inválida.');
  return id;
}

async function assertCompany(db, companyId) {
  const company = (await db.query(
    `select id, coalesce(nullif(nombre_comercial, ''), nullif(nombre, ''), razon_social) as name from companies where id=$1`,
    [companyId],
  )).rows[0];
  if (!company) throw new StoreIntegrationError('No existe la empresa.', 404);
  return company;
}

async function loadAccount(db, companyId, accountId, { lock = false } = {}) {
  const id = Number(accountId);
  if (!Number.isInteger(id) || id <= 0) throw new StoreIntegrationError('Tienda inválida.');
  const account = (await db.query(
    `select a.*, ch.code as channel_code from order_channel_accounts a
     join order_channels ch on ch.id=a.channel_id
     where a.id=$1 and a.company_id=$2 ${lock ? 'for update of a' : ''}`,
    [id, companyId],
  )).rows[0];
  if (!account || account.channel_code !== 'external' || !account.settings || !('integration' in account.settings)) {
    throw new StoreIntegrationError('La tienda no pertenece a esta empresa.', 404);
  }
  return account;
}

async function withTransaction(pool, fn) {
  const client = await pool.connect();
  try {
    await client.query('begin');
    // provisionIntegration abre su propia transacción si recibe algo con connect().
    const result = await fn({ query: (...args) => client.query(...args) });
    await client.query('commit');
    return result;
  } catch (error) {
    await client.query('rollback').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

const iso = (value) => (value ? new Date(value).toISOString() : null);

function accountView(account, { keys, endpoint, lastDelivery, failingDeliveries }) {
  const settings = storeSettings(account);
  return {
    id: Number(account.id),
    displayName: account.display_name,
    active: account.active !== false && settings.integration,
    issuanceMode: settings.issuanceMode,
    creditNoteOnCancel: settings.creditNoteOnCancel,
    createdAt: iso(account.created_at),
    keys: keys.map((key) => ({
      keyId: key.key_id,
      env: key.env,
      label: key.label,
      createdAt: iso(key.created_at),
      lastUsedAt: iso(key.last_used_at),
      revokedAt: iso(key.revoked_at),
    })),
    endpoint: endpoint
      ? {
          url: endpoint.url,
          active: endpoint.active,
          disabledReason: endpoint.disabled_reason,
          lastDelivery: lastDelivery
            ? {
                type: lastDelivery.type,
                status: lastDelivery.status,
                statusCode: lastDelivery.last_status_code,
                error: lastDelivery.last_error,
                attempts: Number(lastDelivery.attempts),
                at: iso(lastDelivery.delivered_at || lastDelivery.updated_at),
              }
            : null,
          failingDeliveries,
        }
      : null,
  };
}

async function describeAccount(db, account) {
  const keys = (await db.query(
    `select key_id, env, label, created_at, last_used_at, revoked_at from integration_keys
     where channel_account_id=$1 order by revoked_at is not null, created_at desc limit 20`,
    [account.id],
  )).rows;
  const endpoint = (await db.query(
    `select * from integration_endpoints where channel_account_id=$1 order by active desc, id desc limit 1`,
    [account.id],
  )).rows[0] || null;
  let lastDelivery = null;
  let failingDeliveries = 0;
  if (endpoint) {
    lastDelivery = (await db.query(
      `select d.status, d.last_status_code, d.last_error, d.attempts, d.delivered_at, d.updated_at, e.type
       from integration_deliveries d join integration_events e on e.id=d.event_id
       where d.endpoint_id=$1 and (d.attempts > 0 or d.status <> 'pending')
       order by d.updated_at desc, d.id desc limit 1`,
      [endpoint.id],
    )).rows[0] || null;
    failingDeliveries = Number((await db.query(
      `select count(*)::int as n from integration_deliveries
       where endpoint_id=$1 and (status='failed' or (status='pending' and attempts > 0))`,
      [endpoint.id],
    )).rows[0].n);
  }
  return accountView(account, { keys, endpoint, lastDelivery, failingDeliveries });
}

/** GET: tiendas web (canal external con integración) de la empresa. Nunca devuelve secretos. */
export async function listStoreIntegrations(db, companyIdValue, { env = process.env, origin = null } = {}) {
  const companyId = parseCompanyId(companyIdValue);
  await assertCompany(db, companyId);
  const accounts = (await db.query(
    `select a.* from order_channel_accounts a join order_channels ch on ch.id=a.channel_id
     where ch.code='external' and a.company_id=$1 and a.settings ? 'integration'
     order by a.id`,
    [companyId],
  )).rows;
  const { apiUrl, source } = await publicApiUrlFor(db, { env, origin });
  return {
    apiUrl,
    apiUrlSource: source,
    accounts: await Promise.all(accounts.map((account) => describeAccount(db, account))),
  };
}

async function revokeOtherKeys(db, accountId, keepKeyId) {
  await db.query(
    `update integration_keys set revoked_at=now() where channel_account_id=$1 and key_id<>$2 and revoked_at is null`,
    [accountId, keepKeyId],
  );
}

function credentialsResult(result, account, apiUrl) {
  return {
    accountId: result.accountId,
    connectionCode: encodeConnectionCode({
      apiUrl,
      apiKey: result.apiKey,
      webhookSecret: result.webhookSecret,
      account: { id: result.accountId, name: account.display_name },
    }),
  };
}

/**
 * POST: conecta la tienda web de la empresa (crea la cuenta external si no
 * existe), con llave y endpoint nuevos. Revoca llaves anteriores de la cuenta.
 */
export async function connectStoreIntegration(pool, companyIdValue, input = {}, { env = process.env, origin = null } = {}) {
  const companyId = parseCompanyId(companyIdValue);
  const webhookUrl = validateWebhookUrl(input.webhookUrl, env);
  const issuanceMode = input.issuanceMode ?? 'on_request';
  if (!ISSUANCE_MODES.includes(issuanceMode)) throw new StoreIntegrationError('Modo de emisión inválido.');
  const displayName = input.displayName == null ? null : String(input.displayName).trim().slice(0, 120) || null;
  const { apiUrl } = await publicApiUrlFor(pool, { env, origin });
  if (!apiUrl) throw new StoreIntegrationError(MISSING_API_URL, 500);

  return withTransaction(pool, async (db) => {
    await assertCompany(db, companyId);
    const result = await provisionIntegration(db, {
      createAccount: true,
      companyId,
      webhookUrl,
      issuanceMode,
      displayName,
      label: 'admin',
    }, { env });
    await db.query(`update order_channel_accounts set active=true, updated_at=now() where id=$1`, [result.accountId]);
    if (displayName) {
      await db.query(`update order_channel_accounts set display_name=$2 where id=$1`, [result.accountId, displayName]);
    }
    await revokeOtherKeys(db, result.accountId, result.keyId);
    const account = await loadAccount(db, companyId, result.accountId);
    return { ...credentialsResult(result, account, apiUrl), account: await describeAccount(db, account) };
  });
}

/** POST rotate: llave y secreto nuevos para la misma URL; las llaves anteriores quedan revocadas. */
export async function rotateStoreIntegration(pool, companyIdValue, accountId, { env = process.env, origin = null } = {}) {
  const companyId = parseCompanyId(companyIdValue);
  const { apiUrl } = await publicApiUrlFor(pool, { env, origin });
  if (!apiUrl) throw new StoreIntegrationError(MISSING_API_URL, 500);
  return withTransaction(pool, async (db) => {
    const account = await loadAccount(db, companyId, accountId, { lock: true });
    const endpoint = (await db.query(
      `select url from integration_endpoints where channel_account_id=$1 order by active desc, id desc limit 1`,
      [account.id],
    )).rows[0];
    if (!endpoint) throw new StoreIntegrationError('La tienda no tiene URL de webhook. Conéctala de nuevo.');
    const result = await provisionIntegration(db, {
      accountId: Number(account.id),
      webhookUrl: endpoint.url,
      label: 'admin-rotate',
    }, { env });
    await revokeOtherKeys(db, account.id, result.keyId);
    const updated = await loadAccount(db, companyId, account.id);
    return { ...credentialsResult(result, updated, apiUrl), account: await describeAccount(db, updated) };
  });
}

/** PATCH: emisión, nota de crédito, URL del webhook (conserva el secreto), nombre y activación. */
export async function updateStoreIntegration(pool, companyIdValue, accountId, patch = {}, { env = process.env } = {}) {
  const companyId = parseCompanyId(companyIdValue);
  return withTransaction(pool, async (db) => {
    const account = await loadAccount(db, companyId, accountId, { lock: true });
    const settings = { ...(account.settings || {}) };
    let documentRequirement = account.document_requirement;
    let displayName = account.display_name;

    if (patch.issuanceMode !== undefined) {
      if (!ISSUANCE_MODES.includes(patch.issuanceMode)) throw new StoreIntegrationError('Modo de emisión inválido.');
      settings.issuanceMode = patch.issuanceMode;
      documentRequirement = documentRequirementForIssuance(patch.issuanceMode);
    }
    if (patch.creditNoteOnCancel !== undefined) {
      if (!CREDIT_NOTE_POLICIES.includes(patch.creditNoteOnCancel)) throw new StoreIntegrationError('Política de nota de crédito inválida.');
      settings.creditNoteOnCancel = patch.creditNoteOnCancel;
    }
    if (patch.active !== undefined) {
      if (typeof patch.active !== 'boolean') throw new StoreIntegrationError('active debe ser verdadero o falso.');
      settings.integration = patch.active;
    }
    if (patch.displayName !== undefined) {
      const name = String(patch.displayName || '').trim().slice(0, 120);
      if (!name) throw new StoreIntegrationError('El nombre de la tienda no puede quedar vacío.');
      displayName = name;
    }
    await db.query(
      `update order_channel_accounts set settings=$2, document_requirement=$3, display_name=$4,
         active=case when $5::boolean then true else active end, updated_at=now()
       where id=$1`,
      [account.id, JSON.stringify(settings), documentRequirement, displayName, patch.active === true],
    );
    if (patch.active === true) {
      // Lo pospuesto mientras estuvo apagada sale en la siguiente vuelta del worker.
      await db.query(
        `update integration_deliveries d set next_attempt_at=now(), updated_at=now()
         from integration_endpoints e
         where e.id=d.endpoint_id and e.channel_account_id=$1 and d.status='pending'
           and d.last_error='integración desactivada'`,
        [account.id],
      );
    }

    if (patch.webhookUrl !== undefined) {
      const url = validateWebhookUrl(patch.webhookUrl, env);
      const endpoint = (await db.query(
        `select id from integration_endpoints where channel_account_id=$1 order by active desc, id desc limit 1`,
        [account.id],
      )).rows[0];
      if (!endpoint) throw new StoreIntegrationError('La tienda no tiene webhook. Genera un código nuevo.');
      await db.query(
        `update integration_endpoints set url=$2, active=true, disabled_reason=null, disabled_at=null, updated_at=now() where id=$1`,
        [endpoint.id, url],
      );
    }
    return { account: await describeAccount(db, await loadAccount(db, companyId, account.id)) };
  });
}

/**
 * POST test: emite integration.ping y lo entrega en el acto para mostrar el
 * resultado. El evento y la reserva de la entrega se confirman juntos, así el
 * worker de entregas no puede tomarla antes y enviarla dos veces.
 */
export async function pingStoreIntegration(pool, companyIdValue, accountId, { fetchImpl } = {}) {
  const companyId = parseCompanyId(companyIdValue);
  const client = await pool.connect();
  let eventId;
  let delivery;
  try {
    await client.query('begin');
    const account = await loadAccount(client, companyId, accountId);
    const enabled = (await client.query('select integration_account_enabled($1) as enabled', [account.id])).rows[0].enabled;
    if (!enabled) throw new StoreIntegrationError('La integración está desactivada. Actívala para probar el webhook.');
    const endpoint = (await client.query(
      `select id from integration_endpoints where channel_account_id=$1 and active order by id desc limit 1`,
      [account.id],
    )).rows[0];
    if (!endpoint) throw new StoreIntegrationError('La tienda no tiene un webhook activo.');
    eventId = Number((await client.query(
      'select integration_emit_event($1, $2, null, null, $3::jsonb) as id',
      [account.id, 'integration.ping', JSON.stringify({ accountId: Number(account.id) })],
    )).rows[0].id);
    delivery = (await client.query(
      `update integration_deliveries set locked_until=now() + interval '60 seconds', updated_at=now()
       where event_id=$1 and endpoint_id=$2 and status='pending' and (locked_until is null or locked_until < now())
       returning *`,
      [eventId, endpoint.id],
    )).rows[0] || null;
    await client.query('commit');
  } catch (error) {
    await client.query('rollback').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
  const describe = async () => describeAccount(pool, await loadAccount(pool, companyId, accountId));
  if (!delivery) return { eventId, delivery: null, account: await describe() };
  const result = await deliverOne(pool, delivery, fetchImpl ? { fetchImpl } : {});
  return { eventId, delivery: result, account: await describe() };
}
