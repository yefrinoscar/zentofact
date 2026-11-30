// Alta y gestión de la tienda web de una empresa desde el admin
// (Empresas → Canales → Tienda web). Sirve para cualquier tienda que
// implemente docs/store-integration-api-v1.md.
//
// La llave y el secreto del webhook se entregan una sola vez dentro de un
// código de conexión: zfconn_v1_ + base64url(JSON). La tienda lo pega en su
// admin y queda conectada.

import { emitIntegrationEvent } from './events.js';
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

/** Base del API que usará la tienda (sin /api/v1). */
export function publicApiUrl(env = process.env, origin = null) {
  const explicit = String(env.INTEGRATION_PUBLIC_API_URL || '').trim();
  if (explicit) return normalizeBaseUrl(explicit);
  const domain = String(env.RAILWAY_PUBLIC_DOMAIN || '').trim();
  if (domain) return `https://${domain.replace(/^https?:\/\//, '').replace(/\/+$/, '')}`;
  return normalizeBaseUrl(origin);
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

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/** https obligatorio, salvo localhost para pruebas. */
export function validateWebhookUrl(value) {
  const raw = String(value || '').trim();
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new StoreIntegrationError('Escribe la URL completa del webhook de la tienda (https://…/hooks/zentofact).');
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname))) {
    throw new StoreIntegrationError('La URL del webhook debe usar https.');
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
  return {
    apiUrl: publicApiUrl(env, origin),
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
  const webhookUrl = validateWebhookUrl(input.webhookUrl);
  const issuanceMode = input.issuanceMode ?? 'on_request';
  if (!ISSUANCE_MODES.includes(issuanceMode)) throw new StoreIntegrationError('Modo de emisión inválido.');
  const displayName = input.displayName == null ? null : String(input.displayName).trim().slice(0, 120) || null;
  const apiUrl = publicApiUrl(env, origin);
  if (!apiUrl) throw new StoreIntegrationError('Configura INTEGRATION_PUBLIC_API_URL en el API de Zentofact.', 500);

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
  const apiUrl = publicApiUrl(env, origin);
  if (!apiUrl) throw new StoreIntegrationError('Configura INTEGRATION_PUBLIC_API_URL en el API de Zentofact.', 500);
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
export async function updateStoreIntegration(pool, companyIdValue, accountId, patch = {}) {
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

    if (patch.webhookUrl !== undefined) {
      const url = validateWebhookUrl(patch.webhookUrl);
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

/** POST test: emite integration.ping y lo entrega en el acto para mostrar el resultado. */
export async function pingStoreIntegration(pool, companyIdValue, accountId, { fetchImpl } = {}) {
  const companyId = parseCompanyId(companyIdValue);
  const account = await loadAccount(pool, companyId, accountId);
  const endpoint = (await pool.query(
    `select id from integration_endpoints where channel_account_id=$1 and active order by id desc limit 1`,
    [account.id],
  )).rows[0];
  if (!endpoint) throw new StoreIntegrationError('La tienda no tiene un webhook activo.');
  const eventId = await emitIntegrationEvent(pool, {
    accountId: Number(account.id),
    type: 'integration.ping',
    payload: { accountId: Number(account.id) },
  });
  // Se reserva la entrega para que el worker no la envíe en paralelo.
  const delivery = (await pool.query(
    `update integration_deliveries set locked_until=now() + interval '60 seconds', updated_at=now()
     where event_id=$1 and endpoint_id=$2 returning *`,
    [eventId, endpoint.id],
  )).rows[0];
  if (!delivery) return { eventId, delivery: null };
  const result = await deliverOne(pool, delivery, fetchImpl ? { fetchImpl } : {});
  return { eventId, delivery: result, account: await describeAccount(pool, await loadAccount(pool, companyId, account.id)) };
}
