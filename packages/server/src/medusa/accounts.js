// Tiendas Medusa de una empresa (Empresas → Canales → Tiendas Medusa).
// Cada tienda es una cuenta del canal `external` con settings.source='medusa'.
// La URL del backend y la clave secreta (cifrada) viven en su fila de
// integration_endpoints con transport='medusa'. La clave nunca vuelve al
// navegador: solo su prefijo y últimos caracteres.

import { decryptSecret, encryptSecret } from '../integration/crypto.js';
import { normalizeIntegrationAccount } from '../integration/store-orders.js';
import {
  CREDIT_NOTE_POLICIES,
  DEFAULT_STORE_SETTINGS,
  ISSUANCE_MODES,
  documentRequirementForIssuance,
  storeSettings,
} from '../integration/settings.js';
import { UrlGuardError, validateBackendUrl } from '../integration/url-guard.js';
import { isMedusaSyncEnabled } from '../system-config.js';
import { createMedusaClient, MedusaApiError } from './client.js';
import { parseStoreShippingCouriers } from '../shipping-courier.js';

export const MEDUSA_SOURCE = 'medusa';
export const STOCK_SYNC_MODES = ['paused', 'on'];
const REVIVE_WINDOW_DAYS = 7;
// Notas con que push.js da por entregado un evento que la tienda aún no sabía
// recibir; cuando la tienda anuncia la capacidad, esas entregas se reabren.
export const NOTE_NO_DOCUMENTS = 'la tienda no anuncia orderDocuments';
export const NOTE_NO_CONFIRM = 'la tienda no anuncia orderConfirm';

export class MedusaStoreError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'MedusaStoreError';
    this.status = status;
  }
}

export function isMedusaAccount(account) {
  return account?.settings?.source === MEDUSA_SOURCE;
}

export function normalizeCapabilities(raw) {
  return {
    orderDocuments: Number(raw?.orderDocuments) >= 1,
    orderConfirm: Number(raw?.orderConfirm) >= 1,
  };
}

export function medusaSettings(account) {
  const raw = account?.settings || {};
  return {
    ...storeSettings(account),
    backendUrl: raw.backendUrl || null,
    storeName: raw.storeName || null,
    stockSync: STOCK_SYNC_MODES.includes(raw.stockSync) ? raw.stockSync : 'paused',
    stockLocationId: raw.stockLocationId || null,
    stockLocationName: raw.stockLocationName || null,
    capabilities: normalizeCapabilities(raw.capabilities),
    keyHint: raw.keyHint || null,
  };
}

export function keyHint(apiKey) {
  const value = String(apiKey || '');
  return value.length > 8 ? `sk_…${value.slice(-4)}` : 'sk_…';
}

function parseId(value, label) {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw new MedusaStoreError(`${label} inválida.`);
  return id;
}

function parseApiKey(value) {
  const key = String(value || '').trim();
  if (!/^sk_[A-Za-z0-9_-]{8,200}$/.test(key)) {
    throw new MedusaStoreError('Pega la clave secreta de la tienda (empieza con sk_). Créala en la tienda: Configuraciones → Claves API Secretas.');
  }
  return key;
}

async function assertCompany(db, companyId) {
  const company = (await db.query('select id from companies where id=$1', [companyId])).rows[0];
  if (!company) throw new MedusaStoreError('No existe la empresa.', 404);
}

async function withTransaction(pool, fn) {
  if (typeof pool.connect !== 'function') return fn(pool);
  const client = await pool.connect();
  try {
    await client.query('begin');
    const result = await fn(client);
    await client.query('commit');
    return result;
  } catch (error) {
    await client.query('rollback').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

function friendly(error) {
  if (error instanceof MedusaStoreError || error instanceof UrlGuardError) return error;
  if (error instanceof MedusaApiError) {
    if (error.status === 404) return new MedusaStoreError('La URL no responde como el backend de Medusa (404). Revisa la URL del backend.');
    return new MedusaStoreError(error.message, 400);
  }
  return error;
}

/** Valida URL y clave contra la tienda: nombre, almacenes y capacidades. */
export async function probeMedusaStore(input = {}, { env = process.env, fetchImpl, lookup } = {}) {
  const backendUrl = await validateBackendUrl(input.backendUrl, { env, lookup });
  const apiKey = parseApiKey(input.apiKey);
  const client = createMedusaClient({ baseUrl: backendUrl, apiKey, env, lookup, ...(fetchImpl ? { fetchImpl } : {}) });
  try {
    const store = await client.getStore();
    const locations = await client.listStockLocations();
    const capabilities = normalizeCapabilities(await client.getCapabilities());
    return {
      backendUrl,
      apiKey,
      storeName: String(store?.name || new URL(backendUrl).hostname).slice(0, 120),
      defaultLocationId: store?.default_location_id || null,
      locations,
      capabilities,
    };
  } catch (error) {
    throw friendly(error);
  }
}

function probeView(probe) {
  return {
    backendUrl: probe.backendUrl,
    storeName: probe.storeName,
    defaultLocationId: probe.defaultLocationId,
    locations: probe.locations,
    capabilities: probe.capabilities,
  };
}

const ACCOUNT_SQL = `select a.*, ch.code as channel_code from order_channel_accounts a
  join order_channels ch on ch.id=a.channel_id`;

export async function loadMedusaAccount(db, companyId, accountId, { lock = false } = {}) {
  const account = (await db.query(
    `${ACCOUNT_SQL} where a.id=$1 and a.company_id=$2 ${lock ? 'for update of a' : ''}`,
    [parseId(accountId, 'Tienda'), companyId],
  )).rows[0];
  if (!account || account.channel_code !== 'external' || !isMedusaAccount(account)) {
    throw new MedusaStoreError('La tienda no pertenece a esta empresa.', 404);
  }
  return account;
}

async function loadEndpoint(db, accountId) {
  return (await db.query(
    `select * from integration_endpoints where channel_account_id=$1 and transport='medusa' order by id desc limit 1`,
    [accountId],
  )).rows[0] || null;
}

/**
 * Conexión para los workers: cuenta normalizada (la que espera
 * upsertStoreOrder), endpoint y cliente. null si la tienda no está lista.
 */
export async function loadMedusaConnection(db, accountId, { env = process.env, fetchImpl, requireActive = true } = {}) {
  const row = (await db.query(`${ACCOUNT_SQL} where a.id=$1`, [accountId])).rows[0];
  if (!row || !isMedusaAccount(row)) return null;
  const endpoint = await loadEndpoint(db, row.id);
  if (!endpoint) return null;
  if (requireActive && (!row.active || row.settings?.integration !== true || !endpoint.active)) return null;
  const settings = medusaSettings(row);
  const client = createMedusaClient({
    baseUrl: endpoint.url,
    apiKey: decryptSecret(endpoint.secret_encrypted, env),
    env,
    ...(fetchImpl ? { fetchImpl } : {}),
  });
  return { account: normalizeIntegrationAccount(row), row, endpoint, settings, client };
}

/** Cuentas Medusa activas con endpoint activo (para pollers y stock). */
export async function listActiveMedusaAccountIds(db) {
  return (await db.query(
    `select a.id from order_channel_accounts a
     join integration_endpoints e on e.channel_account_id=a.id and e.transport='medusa' and e.active
     where a.active and a.settings->>'integration'='true' and a.settings->>'source'='medusa'
     order by a.id`,
  )).rows.map((row) => Number(row.id));
}

const iso = (value) => (value ? new Date(value).toISOString() : null);

async function describeStore(db, account) {
  const settings = medusaSettings(account);
  const endpoint = await loadEndpoint(db, account.id);
  const sync = (await db.query('select * from medusa_sync_state where channel_account_id=$1', [account.id])).rows[0] || null;
  const errors = endpoint
    ? (await db.query(
        `select d.status, d.last_status_code, d.last_error, d.attempts, d.updated_at, e.type,
           coalesce(o.external_order_number, e.payload->>'orderNumber') as order_number
         from integration_deliveries d
         join integration_events e on e.id=d.event_id
         left join orders o on o.id=e.order_id
         where d.endpoint_id=$1 and (d.status='failed' or (d.status in ('pending', 'disabled') and d.attempts > 0))
           and d.updated_at >= now() - interval '7 days'
         order by d.updated_at desc, d.id desc limit 5`,
        [endpoint.id],
      )).rows
    : [];
  return {
    id: Number(account.id),
    storeName: settings.storeName || account.display_name,
    backendUrl: endpoint?.url || settings.backendUrl,
    active: account.active === true && settings.integration,
    connected: account.active === true && settings.integration && endpoint?.active === true,
    keyHint: settings.keyHint,
    endpoint: endpoint ? { active: endpoint.active, disabledReason: endpoint.disabled_reason } : null,
    issuanceMode: settings.issuanceMode,
    creditNoteOnCancel: settings.creditNoteOnCancel,
    shippingCouriers: settings.shippingCouriers,
    stockSync: settings.stockSync,
    stockLocationId: settings.stockLocationId,
    stockLocationName: settings.stockLocationName,
    capabilities: settings.capabilities,
    createdAt: iso(account.created_at),
    sync: {
      lastPollAt: iso(sync?.last_poll_at),
      lastSuccessAt: iso(sync?.last_success_at),
      lastError: sync?.last_error || null,
      lastErrorAt: iso(sync?.last_error_at),
      lastStockPushAt: iso(sync?.last_stock_push_at),
      lastReconcileAt: iso(sync?.last_reconcile_at),
      stockError: sync?.stock_error || null,
    },
    deliveryErrors: errors.map((row) => ({
      type: row.type,
      orderNumber: row.order_number || null,
      status: row.status,
      statusCode: row.last_status_code,
      error: row.last_error,
      attempts: Number(row.attempts),
      at: iso(row.updated_at),
    })),
  };
}

export async function listMedusaStores(db, companyIdValue) {
  const companyId = parseId(companyIdValue, 'Empresa');
  await assertCompany(db, companyId);
  const accounts = (await db.query(
    `${ACCOUNT_SQL} where ch.code='external' and a.company_id=$1 and a.settings->>'source'='medusa' order by a.id`,
    [companyId],
  )).rows;
  return {
    pollingEnabled: await isMedusaSyncEnabled(db).catch(() => false),
    stores: await Promise.all(accounts.map((account) => describeStore(db, account))),
  };
}

/** Prueba URL + clave antes de guardar (formulario de alta). */
export async function testMedusaCredentials(db, companyIdValue, input = {}, deps = {}) {
  const companyId = parseId(companyIdValue, 'Empresa');
  await assertCompany(db, companyId);
  return probeView(await probeMedusaStore(input, deps));
}

function pickLocation(probe, requested) {
  const id = requested == null || requested === '' ? null : String(requested);
  if (!id) {
    if (probe.locations.length === 1) return probe.locations[0];
    if (!probe.locations.length) return null;
    throw new MedusaStoreError('Elige el almacén de la tienda del que sale el stock.');
  }
  const location = probe.locations.find((entry) => entry.id === id);
  if (!location) throw new MedusaStoreError('El almacén elegido no existe en la tienda.');
  return location;
}

async function reviveDeliveries(db, endpointId) {
  await db.query(
    `update integration_deliveries set status='pending', attempts=0, next_attempt_at=now(), locked_until=null,
       last_error=null, updated_at=now()
     where endpoint_id=$1 and (
       (status='disabled' and created_at >= now() - ($2::int * interval '1 day'))
       or (status='pending' and last_error='integración desactivada')
     )`,
    [endpointId, REVIVE_WINDOW_DAYS],
  );
}

/**
 * Al reconectar (clave rechazada o tienda desconectada) lo ocurrido mientras
 * tanto no tiene entregas: integration_emit_event solo crea filas para
 * endpoints activos y el trigger no emite con la tienda desconectada.
 *  - crea las entregas que faltan para los eventos de la cuenta desde `since`;
 *  - encola una convergencia (order.sync) por pedido con despacho tocado desde
 *    `since`: el push es por estado, repetirlo es seguro.
 * Los comprobantes de una tienda desconectada los publica luego el
 * reconciliador (compara con integration_document_state).
 */
export async function resyncMedusaStore(db, { accountId, endpointId, since }) {
  if (!since) return { deliveries: 0, orders: 0 };
  const deliveries = (await db.query(
    `insert into integration_deliveries (event_id, endpoint_id)
     select e.id, $2 from integration_events e
     where e.channel_account_id=$1 and e.created_at >= $3
     on conflict (event_id, endpoint_id) do nothing`,
    [accountId, endpointId, since],
  )).rowCount;
  const orders = (await db.query(
    `select integration_emit_event(o.channel_account_id, 'order.sync', o.id, o.external_order_id,
       jsonb_build_object('orderNumber', o.external_order_number))
     from orders o
     where o.channel_account_id=$1 and o.updated_at >= $2
       and o.fulfillment_status in ('ready_to_ship', 'shipped', 'delivered') and o.order_status <> 'cancelled'`,
    [accountId, since],
  )).rowCount;
  return { deliveries, orders };
}

/** Reabre lo que se dio por entregado porque la tienda no anunciaba la capacidad. */
export async function reopenCapabilityDeliveries(db, endpointId, before, after) {
  const notes = [];
  if (after?.orderDocuments && !before?.orderDocuments) notes.push(NOTE_NO_DOCUMENTS);
  if (after?.orderConfirm && !before?.orderConfirm) notes.push(NOTE_NO_CONFIRM);
  if (!endpointId || !notes.length) return 0;
  return (await db.query(
    `update integration_deliveries set status='pending', attempts=0, next_attempt_at=now(), locked_until=null,
       last_error=null, delivered_at=null, updated_at=now()
     where endpoint_id=$1 and status='delivered' and last_error = any($2::text[])`,
    [endpointId, notes],
  )).rowCount;
}

function earliest(...dates) {
  const valid = dates.filter(Boolean).map((value) => new Date(value)).filter((date) => !Number.isNaN(date.getTime()));
  return valid.length ? new Date(Math.min(...valid.map((date) => date.getTime()))) : null;
}

/** Alta (o reconexión si la misma URL ya estuvo conectada en la empresa). */
export async function connectMedusaStore(pool, companyIdValue, input = {}, deps = {}) {
  const companyId = parseId(companyIdValue, 'Empresa');
  const issuanceMode = input.issuanceMode ?? 'on_request';
  if (!ISSUANCE_MODES.includes(issuanceMode)) throw new MedusaStoreError('Modo de emisión inválido.');
  const creditNoteOnCancel = input.creditNoteOnCancel ?? 'auto';
  if (!CREDIT_NOTE_POLICIES.includes(creditNoteOnCancel)) throw new MedusaStoreError('Política de nota de crédito inválida.');
  await assertCompany(pool, companyId);
  const probe = await probeMedusaStore(input, deps);
  const location = pickLocation(probe, input.stockLocationId);
  const url = new URL(probe.backendUrl);
  const externalAccountId = `medusa:${url.host}${url.pathname === '/' ? '' : url.pathname}`;
  const env = deps.env || process.env;

  return withTransaction(pool, async (db) => {
    const channel = (await db.query(`select id from order_channels where code='external'`)).rows[0];
    if (!channel) throw new MedusaStoreError('No existe el canal external.', 500);
    const existing = (await db.query(
      `select * from order_channel_accounts where company_id=$1 and channel_id=$2 and external_account_id=$3 for update`,
      [companyId, channel.id, externalAccountId],
    )).rows[0];
    if (existing && existing.active && existing.settings?.integration === true) {
      throw new MedusaStoreError('Esa tienda ya está conectada a la empresa. Usa «Cambiar clave» para actualizarla.', 409);
    }
    const settings = {
      ...DEFAULT_STORE_SETTINGS,
      ...(existing?.settings || {}),
      integration: true,
      source: MEDUSA_SOURCE,
      backendUrl: probe.backendUrl,
      storeName: probe.storeName,
      stockSync: 'paused',
      stockLocationId: location?.id || null,
      stockLocationName: location?.name || null,
      capabilities: probe.capabilities,
      issuanceMode,
      creditNoteOnCancel,
      keyHint: keyHint(probe.apiKey),
    };
    const accountId = existing
      ? Number((await db.query(
          `update order_channel_accounts set settings=$2, document_requirement=$3, display_name=$4, active=true, updated_at=now()
           where id=$1 returning id`,
          [existing.id, JSON.stringify(settings), documentRequirementForIssuance(issuanceMode), probe.storeName],
        )).rows[0].id)
      : Number((await db.query(
          `insert into order_channel_accounts (
             company_id, channel_id, external_account_id, display_name,
             auto_create_orders, document_requirement, document_type_policy, settings, active
           ) values ($1, $2, $3, $4, true, $5, 'automatic', $6, true) returning id`,
          [companyId, channel.id, externalAccountId, probe.storeName, documentRequirementForIssuance(issuanceMode), JSON.stringify(settings)],
        )).rows[0].id);
    const secret = encryptSecret(probe.apiKey, env);
    const endpoint = await loadEndpoint(db, accountId);
    if (endpoint) {
      const wasConnected = existing?.active && existing.settings?.integration === true;
      const since = earliest(
        endpoint.active ? null : (endpoint.disabled_at || endpoint.updated_at),
        wasConnected ? null : existing?.updated_at,
      );
      await db.query(
        `update integration_endpoints set url=$2, secret_encrypted=$3, active=true, disabled_reason=null, disabled_at=null, updated_at=now()
         where id=$1`,
        [endpoint.id, probe.backendUrl, secret],
      );
      await reviveDeliveries(db, endpoint.id);
      await resyncMedusaStore(db, { accountId, endpointId: endpoint.id, since });
      await reopenCapabilityDeliveries(db, endpoint.id, normalizeCapabilities(existing?.settings?.capabilities), probe.capabilities);
    } else {
      await db.query(
        `insert into integration_endpoints (channel_account_id, url, secret_encrypted, transport) values ($1, $2, $3, 'medusa')`,
        [accountId, probe.backendUrl, secret],
      );
    }
    await db.query(
      `insert into medusa_sync_state (channel_account_id) values ($1) on conflict (channel_account_id) do nothing`,
      [accountId],
    );
    return { store: await describeStore(db, await loadMedusaAccount(db, companyId, accountId)) };
  });
}

/** «Probar» de una tienda guardada: usa la clave guardada y refresca nombre y capacidades. */
export async function testMedusaStore(pool, companyIdValue, accountId, deps = {}) {
  const companyId = parseId(companyIdValue, 'Empresa');
  const account = await loadMedusaAccount(pool, companyId, accountId);
  const endpoint = await loadEndpoint(pool, account.id);
  if (!endpoint) throw new MedusaStoreError('La tienda no tiene credenciales guardadas. Vuelve a ingresar la clave.');
  const probe = await probeMedusaStore({
    backendUrl: endpoint.url,
    apiKey: decryptSecret(endpoint.secret_encrypted, deps.env || process.env),
  }, deps);
  await pool.query(
    `update order_channel_accounts set settings = settings || $2::jsonb, display_name=$3, updated_at=now() where id=$1`,
    [account.id, JSON.stringify({ storeName: probe.storeName, capabilities: probe.capabilities }), probe.storeName],
  );
  await reopenCapabilityDeliveries(pool, endpoint.id, medusaSettings(account).capabilities, probe.capabilities);
  return { probe: probeView(probe), store: await describeStore(pool, await loadMedusaAccount(pool, companyId, account.id)) };
}

/**
 * PATCH: emisión, nota de crédito, stock (on/paused), almacén, clave y URL.
 * Cambiar la URL exige volver a ingresar la clave.
 */
export async function updateMedusaStore(pool, companyIdValue, accountId, patch = {}, deps = {}) {
  const companyId = parseId(companyIdValue, 'Empresa');
  const env = deps.env || process.env;
  const current = await loadMedusaAccount(pool, companyId, accountId);
  const currentEndpoint = await loadEndpoint(pool, current.id);
  const wantsUrl = patch.backendUrl !== undefined
    && String(patch.backendUrl || '').trim().replace(/\/+$/, '') !== String(currentEndpoint?.url || '');
  if (wantsUrl && !patch.apiKey) {
    throw new MedusaStoreError('Para cambiar la URL vuelve a ingresar la clave secreta de la tienda.');
  }
  let probe = null;
  if (patch.apiKey !== undefined || patch.stockLocationId !== undefined) {
    probe = await probeMedusaStore({
      backendUrl: wantsUrl ? patch.backendUrl : currentEndpoint?.url,
      apiKey: patch.apiKey !== undefined ? patch.apiKey : decryptSecret(currentEndpoint?.secret_encrypted, env),
    }, deps);
  }

  return withTransaction(pool, async (db) => {
    const account = await loadMedusaAccount(db, companyId, accountId, { lock: true });
    const settings = { ...(account.settings || {}) };
    let documentRequirement = account.document_requirement;
    if (patch.issuanceMode !== undefined) {
      if (!ISSUANCE_MODES.includes(patch.issuanceMode)) throw new MedusaStoreError('Modo de emisión inválido.');
      settings.issuanceMode = patch.issuanceMode;
      documentRequirement = documentRequirementForIssuance(patch.issuanceMode);
    }
    if (patch.creditNoteOnCancel !== undefined) {
      if (!CREDIT_NOTE_POLICIES.includes(patch.creditNoteOnCancel)) throw new MedusaStoreError('Política de nota de crédito inválida.');
      settings.creditNoteOnCancel = patch.creditNoteOnCancel;
    }
    if (patch.shippingCouriers !== undefined) {
      try {
        settings.shippingCouriers = parseStoreShippingCouriers(patch.shippingCouriers);
      } catch (error) {
        throw new MedusaStoreError(error.message);
      }
    }
    if (patch.stockLocationId !== undefined) {
      const location = pickLocation(probe, patch.stockLocationId);
      settings.stockLocationId = location?.id || null;
      settings.stockLocationName = location?.name || null;
    }
    if (patch.stockSync !== undefined) {
      if (!STOCK_SYNC_MODES.includes(patch.stockSync)) throw new MedusaStoreError('Modo de stock inválido.');
      if (patch.stockSync === 'on' && !settings.stockLocationId) {
        throw new MedusaStoreError('Elige el almacén de la tienda antes de activar el stock.');
      }
      settings.stockSync = patch.stockSync;
    }
    if (probe) {
      settings.storeName = probe.storeName;
      settings.capabilities = probe.capabilities;
      settings.backendUrl = probe.backendUrl;
      if (patch.apiKey !== undefined) settings.keyHint = keyHint(probe.apiKey);
    }
    await db.query(
      `update order_channel_accounts set settings=$2, document_requirement=$3, display_name=$4, updated_at=now() where id=$1`,
      [account.id, JSON.stringify(settings), documentRequirement, settings.storeName || account.display_name],
    );
    if (patch.stockSync === 'on' && account.settings?.stockSync !== 'on') {
      // Al activar, la próxima vuelta concilia todo.
      await db.query(
        `insert into medusa_sync_state (channel_account_id, last_reconcile_at) values ($1, null)
         on conflict (channel_account_id) do update set last_reconcile_at=null, updated_at=now()`,
        [account.id],
      );
    }
    const endpointNow = await loadEndpoint(db, account.id);
    if (probe && endpointNow) {
      await reopenCapabilityDeliveries(db, endpointNow.id, medusaSettings(account).capabilities, probe.capabilities);
    }
    if (probe && patch.apiKey !== undefined) {
      const endpoint = endpointNow;
      const secret = encryptSecret(probe.apiKey, env);
      if (endpoint) {
        const since = endpoint.active ? null : (endpoint.disabled_at || endpoint.updated_at);
        await db.query(
          `update integration_endpoints set url=$2, secret_encrypted=$3, active=true, disabled_reason=null, disabled_at=null, updated_at=now()
           where id=$1`,
          [endpoint.id, probe.backendUrl, secret],
        );
        await reviveDeliveries(db, endpoint.id);
        await resyncMedusaStore(db, { accountId: account.id, endpointId: endpoint.id, since });
      } else {
        await db.query(
          `insert into integration_endpoints (channel_account_id, url, secret_encrypted, transport) values ($1, $2, $3, 'medusa')`,
          [account.id, probe.backendUrl, secret],
        );
      }
    }
    return { store: await describeStore(db, await loadMedusaAccount(db, companyId, account.id)) };
  });
}

/** «Desconectar»: la cuenta queda inactiva; lo encolado espera sin gastar intentos. */
export async function disconnectMedusaStore(pool, companyIdValue, accountId) {
  const companyId = parseId(companyIdValue, 'Empresa');
  return withTransaction(pool, async (db) => {
    const account = await loadMedusaAccount(db, companyId, accountId, { lock: true });
    await db.query(
      `update order_channel_accounts set active=false, settings = settings || '{"stockSync":"paused"}'::jsonb, updated_at=now()
       where id=$1`,
      [account.id],
    );
    await db.query('delete from medusa_stock_changes where channel_account_id=$1', [account.id]);
    return { store: await describeStore(db, await loadMedusaAccount(db, companyId, account.id)) };
  });
}

/** Desactiva el endpoint cuando la tienda rechaza la clave (401/403). */
export async function disableMedusaEndpoint(db, endpointId, reason) {
  await db.query(
    `update integration_endpoints set active=false, disabled_reason=$2, disabled_at=now(), updated_at=now() where id=$1 and active`,
    [endpointId, String(reason || 'clave rechazada').slice(0, 200)],
  );
}
