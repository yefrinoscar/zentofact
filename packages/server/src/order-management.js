import { ITEM_SHIPPING_TYPE_SQL, SHIPPING_ALIAS_JOIN, suggestStoreCourier } from './shipping-courier.js';
import { DINSIDES_ORDER_LOCK, hasOpenShipment, manualDinsidesSchedule } from './dinsides/shipment.js';
import { orderDateTimestamp } from './order-date.js';
import { listOrderDocuments } from './order-documents.js';
import { loadOwnFleetConfig } from './own-fleet-config.js';
import { applyOwnFleetShipping, isInPeru, OUT_OF_PERU_MESSAGE } from './own-fleet-shipping.js';
import { createHash, randomUUID } from 'node:crypto';
import { MARKETPLACE_RAW_IMAGE_SQL } from './catalog/item-image.js';
import { stockPhase } from './catalog/stock-phase.js';
import { applyInventoryMovement, applyInventoryPendingReturn } from './catalog/inventory-service.js';
import { STORE_BRAND_SQL, isStoreBrandCode } from './store-brand.js';

export const DOCUMENT_REQUIREMENTS = ['disabled', 'optional', 'required'];
export const DOCUMENT_TYPE_POLICIES = ['automatic', 'boleta', 'factura', 'customer_choice'];
export const ORDER_STATUSES = ['new', 'confirmed', 'completed', 'cancelled', 'failed'];
export const PAYMENT_STATUSES = ['unknown', 'pending', 'paid', 'partially_refunded', 'refunded', 'failed'];
export const FULFILLMENT_STATUSES = [
  'unmapped', 'pending', 'preparing', 'ready_to_ship', 'shipped', 'delivered', 'cancelled', 'returned', 'failed',
];
export const ORDER_ITEMS_STATUSES = ['pending', 'complete', 'error'];
export const DOCUMENT_STATUSES = ['not_requested', 'pending', 'issued', 'accepted', 'rejected', 'cancelled'];
export const MANUAL_SHIPPING_CARRIERS = ['marvisuar', 'shaloom', 'dinsides', 'nosotros'];
const PAYMENT_RECIPIENTS = ['empresa', 'vendedor'];

let corePromise;

function loadCore() {
  corePromise ||= import('@zentofact/core');
  return corePromise;
}

function positiveInt(value, field) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) throw new Error(`${field} inválido.`);
  return parsed;
}

function optionalPositiveInt(value, field) {
  if (value === undefined || value === null || value === '') return null;
  return positiveInt(value, field);
}

function requiredText(value, field, max = 200) {
  const normalized = String(value || '').trim();
  if (!normalized) throw new Error(`${field} es obligatorio.`);
  return normalized.slice(0, max);
}

function optionalText(value, max = 500) {
  const normalized = String(value ?? '').trim();
  return normalized ? normalized.slice(0, max) : null;
}

function enumValue(value, allowed, field, fallback) {
  const normalized = String(value ?? fallback ?? '').trim().toLowerCase();
  if (!allowed.includes(normalized)) throw new Error(`${field} inválido.`);
  return normalized;
}

function channelCode(value) {
  const normalized = requiredText(value, 'channelCode', 50).toLowerCase();
  if (!/^[a-z][a-z0-9_-]{1,49}$/.test(normalized)) throw new Error('channelCode inválido.');
  return normalized;
}

function jsonObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function assertManualEnvioCarrier(shipping, source) {
  if (String(source || '').trim().toLowerCase() !== 'manual') return;
  const type = String(shipping?.type || '').trim().toLowerCase();
  if (type !== 'envio') return;
  const carrier = String(shipping?.carrier || '').trim().toLowerCase();
  if (!MANUAL_SHIPPING_CARRIERS.includes(carrier)) {
    throw new Error('El envío requiere un repartidor: Marvisuar, Shaloom, Dinsides o Express.');
  }
  const lat = Number(shipping?.lat);
  const lng = Number(shipping?.lng);
  if (Number.isFinite(lat) && Number.isFinite(lng) && !isInPeru(lat, lng)) {
    throw new Error(OUT_OF_PERU_MESSAGE);
  }
}

function jsonValue(value, fallback = {}) {
  if (value === undefined) return fallback;
  JSON.stringify(value);
  return value;
}

function titleCaseSeller(value) {
  return String(value || '')
    .toLocaleLowerCase('es')
    .replace(/(^|[\s/-])(\S)/g, (_, sep, char) => sep + char.toLocaleUpperCase('es'));
}

function shortSellerName(row) {
  const candidates = [row.nombre_comercial, row.nombre, row.razon_social]
    .map((value) => String(value || '').trim())
    .filter(Boolean)
    .map((value) => value
      .replace(/^(?:importaciones|inversiones|tiendas|la tienda del)\s+/i, '')
      .replace(/\s+(?:per[uú]|e\.?i\.?r\.?l\.?|s\.?r\.?l\.?|s\.?a\.?c\.?)$/i, '')
      .trim());
  const name = candidates.sort((left, right) => left.length - right.length)[0];
  return name ? titleCaseSeller(name) : `Empresa ${row.company_id}`;
}

function nullableNumber(value, field) {
  if (value === undefined || value === null || value === '') return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new Error(`${field} inválido.`);
  return parsed;
}

function nullableDate(value, field) {
  if (value === undefined || value === null || value === '') return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) throw new Error(`${field} inválido.`);
  return parsed.toISOString();
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function payloadHash(value) {
  return createHash('sha256').update(stableJson(value)).digest('hex');
}

function normalizeAccountRow(row, { includeCredentialReference = false } = {}) {
  if (!row) return null;
  const normalized = {
    id: Number(row.id),
    companyId: Number(row.company_id),
    channelId: Number(row.channel_id),
    channelCode: row.channel_code,
    channelName: row.channel_name,
    externalAccountId: row.external_account_id,
    displayName: row.display_name,
    autoCreateOrders: row.auto_create_orders,
    documentRequirement: row.document_requirement,
    documentTypePolicy: row.document_type_policy,
    hasCredentialReference: Boolean(row.credential_reference),
    settings: row.settings || {},
    active: row.active,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
  if (includeCredentialReference) normalized.credentialReference = row.credential_reference || null;
  return normalized;
}

export function resolveDocumentDecision(input = {}) {
  const requirement = enumValue(
    input.documentRequirement,
    DOCUMENT_REQUIREMENTS,
    'documentRequirement',
    'optional',
  );
  const policy = enumValue(
    input.documentTypePolicy,
    DOCUMENT_TYPE_POLICIES,
    'documentTypePolicy',
    'automatic',
  );
  const requested = input.requestedDocumentType == null
    ? null
    : enumValue(input.requestedDocumentType, ['boleta', 'factura'], 'requestedDocumentType');

  if (requirement === 'disabled') {
    return { enabled: false, required: false, type: null, needsCustomerChoice: false };
  }

  let type = null;
  if (policy === 'boleta' || policy === 'factura') type = policy;
  else if (policy === 'automatic') type = requested || 'boleta';
  else type = requested;

  return {
    enabled: true,
    required: requirement === 'required',
    type,
    needsCustomerChoice: policy === 'customer_choice' && !type,
  };
}

export async function listOrderChannels(db) {
  const target = db || (await loadCore()).pool;
  const result = await target.query(
    `select id, code, name, default_auto_create_orders, capabilities, active, created_at, updated_at
     from order_channels order by name, id`,
  );
  return result.rows.map((row) => ({
    id: Number(row.id),
    code: row.code,
    name: row.name,
    defaultAutoCreateOrders: row.default_auto_create_orders,
    capabilities: row.capabilities || {},
    active: row.active,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));
}

export async function createOrderChannel(input, db) {
  const target = db || (await loadCore()).pool;
  const code = channelCode(input.channelCode || input.code);
  const name = requiredText(input.name, 'name', 120);
  const capabilities = jsonObject(input.capabilities);
  const result = await target.query(
    `insert into order_channels (code, name, default_auto_create_orders, capabilities, active)
     values ($1,$2,$3,$4,$5)
     on conflict (code) do update set
       name=excluded.name,
       default_auto_create_orders=excluded.default_auto_create_orders,
       capabilities=excluded.capabilities,
       active=excluded.active,
       updated_at=now()
     returning id, code, name, default_auto_create_orders, capabilities, active, created_at, updated_at`,
    [code, name, Boolean(input.defaultAutoCreateOrders), JSON.stringify(capabilities), input.active !== false],
  );
  const row = result.rows[0];
  return {
    id: Number(row.id),
    code: row.code,
    name: row.name,
    defaultAutoCreateOrders: row.default_auto_create_orders,
    capabilities: row.capabilities || {},
    active: row.active,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function channelByCode(db, code) {
  const result = await db.query(
    `select id, code, name, default_auto_create_orders, active
     from order_channels where code=$1`,
    [channelCode(code)],
  );
  const row = result.rows[0];
  if (!row || row.active === false) throw new Error('Canal no encontrado o inactivo.');
  return row;
}

const ACCOUNT_RETURNING = `
  id, company_id, channel_id, external_account_id, display_name,
  auto_create_orders, document_requirement, document_type_policy,
  credential_reference, settings, active, created_at, updated_at
`;

async function accountWithChannel(db, accountId, options) {
  const result = await db.query(
    `select a.*, ch.code as channel_code, case when a.settings->>'source' = 'medusa' then 'Tienda Medusa · ' || coalesce(nullif(a.settings->>'storeName', ''), a.display_name) else ch.name end as channel_name
     from order_channel_accounts a
     join order_channels ch on ch.id=a.channel_id
     where a.id=$1`,
    [positiveInt(accountId, 'channelAccountId')],
  );
  return normalizeAccountRow(result.rows[0], options);
}

export async function ensureOrderChannelAccount(input, db) {
  const target = db || (await loadCore()).pool;
  const companyId = positiveInt(input.companyId, 'companyId');
  const channel = await channelByCode(target, input.channelCode);
  const externalAccountId = requiredText(input.externalAccountId || 'default', 'externalAccountId', 200);
  const displayName = requiredText(input.displayName || channel.name, 'displayName', 200);
  const result = await target.query(
    `insert into order_channel_accounts (
       company_id, channel_id, external_account_id, display_name,
       auto_create_orders, document_requirement, document_type_policy, settings
     ) values ($1,$2,$3,$4,$5,$6,$7,$8)
     on conflict (company_id, channel_id, external_account_id) do update set
       display_name=coalesce(nullif(order_channel_accounts.display_name, ''), excluded.display_name),
       updated_at=now()
     returning ${ACCOUNT_RETURNING}`,
    [
      companyId,
      channel.id,
      externalAccountId,
      displayName,
      input.autoCreateOrders ?? channel.default_auto_create_orders,
      enumValue(input.documentRequirement, DOCUMENT_REQUIREMENTS, 'documentRequirement', 'optional'),
      enumValue(input.documentTypePolicy, DOCUMENT_TYPE_POLICIES, 'documentTypePolicy', 'automatic'),
      JSON.stringify(jsonObject(input.settings)),
    ],
  );
  return accountWithChannel(target, result.rows[0].id);
}

export async function configureOrderChannelAccount(input, db) {
  const target = db || (await loadCore()).pool;
  const companyId = positiveInt(input.companyId, 'companyId');
  const channel = await channelByCode(target, input.channelCode);
  const externalAccountId = requiredText(input.externalAccountId || 'default', 'externalAccountId', 200);
  const displayName = requiredText(input.displayName || channel.name, 'displayName', 200);
  const requirement = enumValue(
    input.documentRequirement,
    DOCUMENT_REQUIREMENTS,
    'documentRequirement',
    'optional',
  );
  const typePolicy = enumValue(
    input.documentTypePolicy,
    DOCUMENT_TYPE_POLICIES,
    'documentTypePolicy',
    'automatic',
  );
  const result = await target.query(
    `insert into order_channel_accounts (
       company_id, channel_id, external_account_id, display_name,
       auto_create_orders, document_requirement, document_type_policy,
       credential_reference, settings, active
     ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
     on conflict (company_id, channel_id, external_account_id) do update set
       display_name=excluded.display_name,
       auto_create_orders=excluded.auto_create_orders,
       document_requirement=excluded.document_requirement,
       document_type_policy=excluded.document_type_policy,
       credential_reference=excluded.credential_reference,
       settings=excluded.settings,
       active=excluded.active,
       updated_at=now()
     returning ${ACCOUNT_RETURNING}`,
    [
      companyId,
      channel.id,
      externalAccountId,
      displayName,
      input.autoCreateOrders ?? channel.default_auto_create_orders,
      requirement,
      typePolicy,
      optionalText(input.credentialReference, 500),
      JSON.stringify(jsonObject(input.settings)),
      input.active !== false,
    ],
  );
  return accountWithChannel(target, result.rows[0].id);
}

export async function updateOrderChannelAccount(accountId, input, db) {
  const target = db || (await loadCore()).pool;
  const current = await accountWithChannel(target, accountId, { includeCredentialReference: true });
  if (!current) throw new Error('Cuenta de canal no encontrada.');
  const result = await target.query(
    `update order_channel_accounts set
       display_name=$2,
       auto_create_orders=$3,
       document_requirement=$4,
       document_type_policy=$5,
       credential_reference=$6,
       settings=$7,
       active=$8,
       updated_at=now()
     where id=$1
     returning ${ACCOUNT_RETURNING}`,
    [
      current.id,
      requiredText(input.displayName ?? current.displayName, 'displayName', 200),
      input.autoCreateOrders ?? current.autoCreateOrders,
      enumValue(
        input.documentRequirement,
        DOCUMENT_REQUIREMENTS,
        'documentRequirement',
        current.documentRequirement,
      ),
      enumValue(
        input.documentTypePolicy,
        DOCUMENT_TYPE_POLICIES,
        'documentTypePolicy',
        current.documentTypePolicy,
      ),
      input.credentialReference === undefined
        ? current.credentialReference
        : optionalText(input.credentialReference, 500),
      JSON.stringify(input.settings === undefined ? current.settings : jsonObject(input.settings)),
      input.active ?? current.active,
    ],
  );
  return accountWithChannel(target, result.rows[0].id);
}

export async function listOrderChannelAccounts(filters = {}, db) {
  const target = db || (await loadCore()).pool;
  const values = [];
  const where = [];
  const companyId = optionalPositiveInt(filters.companyId, 'companyId');
  if (companyId) {
    values.push(companyId);
    where.push(`a.company_id=$${values.length}`);
  }
  if (filters.channelCode) {
    values.push(channelCode(filters.channelCode));
    where.push(`ch.code=$${values.length}`);
  }
  if (filters.active !== undefined && filters.active !== '') {
    values.push(String(filters.active).toLowerCase() !== 'false');
    where.push(`a.active=$${values.length}`);
  }
  const result = await target.query(
    `select a.*, ch.code as channel_code, case when a.settings->>'source' = 'medusa' then 'Tienda Medusa · ' || coalesce(nullif(a.settings->>'storeName', ''), a.display_name) else ch.name end as channel_name
     from order_channel_accounts a
     join order_channels ch on ch.id=a.channel_id
     ${where.length ? `where ${where.join(' and ')}` : ''}
     order by a.company_id, ch.name, a.display_name, a.id`,
    values,
  );
  return result.rows.map(normalizeAccountRow);
}

const TRACKED_ORDER_COLUMNS = {
  external_order_number: 'externalOrderNumber',
  order_status: 'orderStatus',
  payment_status: 'paymentStatus',
  fulfillment_status: 'fulfillmentStatus',
  document_status: 'documentStatus',
  provider_status: 'providerStatus',
  items_status: 'itemsStatus',
  items_error: 'itemsError',
  requested_document_type: 'requestedDocumentType',
  currency: 'currency',
  subtotal: 'subtotal',
  shipping_amount: 'shippingAmount',
  discount_amount: 'discountAmount',
  total: 'total',
  customer: 'customer',
  shipping: 'shipping',
  metadata: 'metadata',
  ordered_at: 'orderedAt',
  promised_shipping_at: 'promisedShippingAt',
  provider_updated_at: 'providerUpdatedAt',
  cancelled_at: 'cancelledAt',
  returned_at: 'returnedAt',
};

function comparable(value) {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') return stableJson(value);
  return String(value);
}

function changeSet(previous, current) {
  const before = {};
  const after = {};
  for (const [column, property] of Object.entries(TRACKED_ORDER_COLUMNS)) {
    if (comparable(previous?.[column]) === comparable(current[column])) continue;
    before[property] = previous?.[column] ?? null;
    after[property] = current[column] ?? null;
  }
  return { before, after };
}

function isManualWithoutSeller(input) {
  return String(input.source || '').trim().toLowerCase() === 'manual' && input.companyId == null;
}

function normalizeOrderInput(input, account) {
  const requestedDocumentType = input.requestedDocumentType == null
    ? null
    : enumValue(input.requestedDocumentType, ['boleta', 'factura'], 'requestedDocumentType');
  const decision = resolveDocumentDecision({
    documentRequirement: account.documentRequirement,
    documentTypePolicy: account.documentTypePolicy,
    requestedDocumentType,
  });
  const suppliedDocumentStatus = input.documentStatus == null
    ? null
    : enumValue(input.documentStatus, DOCUMENT_STATUSES, 'documentStatus');
  const documentStatus = account.documentRequirement === 'disabled'
    ? 'not_requested'
    : suppliedDocumentStatus || (decision.required || requestedDocumentType ? 'pending' : 'not_requested');

  return {
    companyId: isManualWithoutSeller(input) ? null : positiveInt(input.companyId ?? account.companyId, 'companyId'),
    channelAccountId: account.id,
    externalOrderId: requiredText(input.externalOrderId, 'externalOrderId', 300),
    externalOrderNumber: requiredText(
      input.externalOrderNumber || input.externalOrderId,
      'externalOrderNumber',
      300,
    ),
    orderStatus: enumValue(input.orderStatus, ORDER_STATUSES, 'orderStatus', 'new'),
    paymentStatus: enumValue(input.paymentStatus, PAYMENT_STATUSES, 'paymentStatus', 'unknown'),
    fulfillmentStatus: enumValue(
      input.fulfillmentStatus,
      FULFILLMENT_STATUSES,
      'fulfillmentStatus',
      'pending',
    ),
    documentStatus,
    providerStatus: optionalText(input.providerStatus, 300),
    itemsStatus: input.itemsComplete === true
      ? 'complete'
      : input.itemsError
        ? 'error'
        : 'pending',
    itemsError: optionalText(input.itemsError, 2000),
    requestedDocumentType: account.documentRequirement === 'disabled' ? null : requestedDocumentType,
    currency: requiredText(input.currency || 'PEN', 'currency', 10).toUpperCase(),
    subtotal: nullableNumber(input.subtotal, 'subtotal'),
    shippingAmount: nullableNumber(input.shippingAmount, 'shippingAmount'),
    discountAmount: nullableNumber(input.discountAmount, 'discountAmount'),
    total: nullableNumber(input.total, 'total'),
    customer: jsonObject(input.customer),
    shipping: jsonObject(input.shipping),
    metadata: jsonObject(input.metadata),
    orderedAt: nullableDate(input.orderedAt, 'orderedAt'),
    promisedShippingAt: nullableDate(input.promisedShippingAt, 'promisedShippingAt'),
    providerUpdatedAt: nullableDate(input.providerUpdatedAt, 'providerUpdatedAt'),
  };
}

function normalizeItem(item, index) {
  const rawProductId = item?.productId ?? item?.metadata?.productId;
  const productIdNumber = Number(rawProductId);
  return {
    externalItemId: requiredText(
      item?.externalItemId || item?.id || `line-${index + 1}`,
      'externalItemId',
      300,
    ),
    sku: optionalText(item?.sku, 300),
    providerSku: optionalText(item?.providerSku, 300),
    description: String(item?.description || '').trim().slice(0, 2000),
    quantity: nullableNumber(item?.quantity ?? 1, 'quantity'),
    unitPrice: nullableNumber(item?.unitPrice, 'unitPrice'),
    discountAmount: nullableNumber(item?.discountAmount, 'discountAmount'),
    taxAmount: nullableNumber(item?.taxAmount, 'taxAmount'),
    total: nullableNumber(item?.total, 'total'),
    providerStatus: optionalText(item?.providerStatus, 300),
    metadata: jsonObject(item?.metadata),
    rawData: jsonValue(item?.rawData, {}),
    productId: Number.isInteger(productIdNumber) && productIdNumber > 0 ? productIdNumber : null,
  };
}

function normalizeOrderRow(row) {
  if (!row) return null;
  const normalized = {
    id: Number(row.id),
    companyId: row.company_id == null ? null : Number(row.company_id),
    channelAccountId: Number(row.channel_account_id),
    channelCode: row.channel_code,
    channelName: row.channel_name,
    channelAccountName: row.channel_account_name,
    storeBrand: row.store_brand || null,
    externalOrderId: row.external_order_id,
    externalOrderNumber: row.external_order_number,
    orderStatus: row.order_status,
    paymentStatus: row.payment_status,
    fulfillmentStatus: row.fulfillment_status,
    documentStatus: row.document_status,
    providerStatus: row.provider_status,
    itemsStatus: row.items_status || 'pending',
    itemsError: row.items_error || null,
    documentRequirement: row.document_requirement,
    documentTypePolicy: row.document_type_policy,
    requestedDocumentType: row.requested_document_type,
    currency: row.currency,
    subtotal: row.subtotal == null ? null : Number(row.subtotal),
    shippingAmount: row.shipping_amount == null ? null : Number(row.shipping_amount),
    discountAmount: row.discount_amount == null ? null : Number(row.discount_amount),
    total: row.total == null ? null : Number(row.total),
    commission: row.commission == null ? null : Number(row.commission),
    customer: row.customer || {},
    shipping: row.shipping || {},
    metadata: row.metadata || {},
    orderedAt: row.ordered_at,
    promisedShippingAt: row.promised_shipping_at,
    providerUpdatedAt: row.provider_updated_at,
    cancelledAt: row.cancelled_at || null,
    returnedAt: row.returned_at || null,
    firstSeenAt: row.first_seen_at,
    lastSeenAt: row.last_seen_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    createdBy: row.created_by || null,
    createdByName: String(row.created_by_name || '').trim() || null,
    createdByRole: String(row.created_by_role || '').trim() || null,
  };
  normalized.documentDecision = resolveDocumentDecision(normalized);
  const items = normalizeOrderListItems(row.items);
  if (items) normalized.items = items;
  return normalized;
}

async function ingestOrderInTransaction(input, db) {
  const account = await accountWithChannel(db, input.channelAccountId);
  if (!account || account.active === false) throw new Error('Cuenta de canal no encontrada o inactiva.');
  if (input.companyId != null && Number(input.companyId) !== account.companyId) {
    throw new Error('La cuenta de canal no pertenece a la empresa indicada.');
  }
  if (input.automatic === true && !account.autoCreateOrders) {
    return { skipped: true, reason: 'auto_create_disabled', channelAccountId: account.id };
  }

  const externalOrderId = requiredText(input.externalOrderId, 'externalOrderId', 300);
  const existingResult = await db.query(
    `select * from orders
     where channel_account_id=$1 and external_order_id=$2
     for update`,
    [account.id, externalOrderId],
  );
  const existing = existingResult.rows[0] || null;
  const policyAccount = existing ? {
    ...account,
    documentRequirement: existing.document_requirement,
    documentTypePolicy: existing.document_type_policy,
  } : account;
  const fleetConfig = await loadOwnFleetConfig(db);
  const order = applyOwnFleetShipping(normalizeOrderInput({
    ...input,
    externalOrderId,
    requestedDocumentType: input.requestedDocumentType ?? existing?.requested_document_type,
  }, policyAccount), fleetConfig);
  assertManualEnvioCarrier(order.shipping, input.source);
  const requestKey = optionalText(input.eventId || input.idempotencyKey, 500);
  if (existing && requestKey) {
    const replay = await db.query(
      'select 1 from order_events where order_id=$1 and idempotency_key=$2 limit 1',
      [existing.id, requestKey],
    );
    if (replay.rows.length) {
      return {
        order: normalizeOrderRow({
          ...existing,
          channel_code: account.channelCode,
          channel_name: account.channelName,
          channel_account_name: account.displayName,
        }),
        created: false,
        changed: false,
        stale: false,
        snapshotInserted: false,
        replayed: true,
      };
    }
  }
  if (!existing && input.source === 'manual' && account.channelCode === 'manual') {
    delete order.metadata.dinsidesAuto;
    delete order.metadata.dinsides;
    const schedule = manualDinsidesSchedule(order.shipping);
    if (schedule) order.metadata.dinsidesAuto = schedule;
  }
  const isStale = Boolean(
    existing?.provider_updated_at
      && order.providerUpdatedAt
      && new Date(order.providerUpdatedAt).getTime() < new Date(existing.provider_updated_at).getTime(),
  );
  const rawPayload = input.rawPayload === undefined ? null : jsonValue(input.rawPayload);
  const snapshotHash = rawPayload === null ? null : payloadHash(rawPayload);
  const creatorUserId = String(input.source || '').trim().toLowerCase() === 'manual'
    ? input.createdByUserId ?? input.actorUserId
    : input.actorUserId;

  let persisted;
  if (isStale) {
    persisted = existing;
  } else {
    const result = await db.query(
      `insert into orders (
         company_id, channel_account_id, external_order_id, external_order_number,
         order_status, payment_status, fulfillment_status, document_status, provider_status,
         document_requirement, document_type_policy, requested_document_type,
         currency, subtotal, shipping_amount, discount_amount, total,
         customer, shipping, metadata, ordered_at, promised_shipping_at, provider_updated_at,
         items_status, items_error, created_by, cancelled_at, returned_at
       ) values (
         $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,
         case when $5::text='cancelled' or $7::text='cancelled'
           then coalesce($23::timestamptz, now())
           else null
         end,
         case when $7::text='returned'
           then coalesce($23::timestamptz, now())
           else null
         end
       )
       on conflict (channel_account_id, external_order_id) do update set
         external_order_number=excluded.external_order_number,
         order_status=excluded.order_status,
         payment_status=excluded.payment_status,
         fulfillment_status=case
           when orders.fulfillment_status='ready_to_ship'
             and excluded.fulfillment_status='preparing'
             and orders.metadata->>'miraklShipmentSource' in ('st11','st26')
             and nullif(orders.metadata->>'miraklShipmentObservedAt', '') is not null
             then orders.fulfillment_status
           else excluded.fulfillment_status
         end,
         document_status=case
           when orders.document_status in ('issued','accepted','rejected','cancelled')
             then orders.document_status
           else excluded.document_status
         end,
         provider_status=excluded.provider_status,
         items_status=case
           when excluded.items_status='complete' then 'complete'
           when orders.items_status='complete' then 'complete'
           else excluded.items_status
         end,
         items_error=case
           when excluded.items_status='complete' or orders.items_status='complete' then null
           else excluded.items_error
         end,
         requested_document_type=coalesce(excluded.requested_document_type, orders.requested_document_type),
         currency=excluded.currency,
         subtotal=coalesce(excluded.subtotal, orders.subtotal),
         shipping_amount=coalesce(excluded.shipping_amount, orders.shipping_amount),
         discount_amount=coalesce(excluded.discount_amount, orders.discount_amount),
         total=coalesce(excluded.total, orders.total),
         customer=orders.customer || excluded.customer,
         shipping=orders.shipping || excluded.shipping,
         metadata=(orders.metadata || excluded.metadata) || case
           when orders.fulfillment_status='ready_to_ship'
             and excluded.fulfillment_status='preparing'
             and orders.metadata->>'miraklShipmentSource' in ('st11','st26')
             and nullif(orders.metadata->>'miraklShipmentObservedAt', '') is not null then
             jsonb_build_object(
               'miraklShipmentStatus', orders.metadata->'miraklShipmentStatus',
               'miraklShipmentSource', orders.metadata->'miraklShipmentSource',
               'miraklShipmentObservedAt', orders.metadata->'miraklShipmentObservedAt',
               'miraklShipmentIds', orders.metadata->'miraklShipmentIds'
             )
           else '{}'::jsonb
         end,
         ordered_at=case when orders.metadata->>'orderDateOverride' is not null
           then orders.ordered_at else coalesce(excluded.ordered_at, orders.ordered_at) end,
         promised_shipping_at=coalesce(excluded.promised_shipping_at, orders.promised_shipping_at),
         provider_updated_at=coalesce(excluded.provider_updated_at, orders.provider_updated_at),
         created_by=coalesce(orders.created_by, excluded.created_by),
         cancelled_at=coalesce(
           orders.cancelled_at,
           case when excluded.order_status='cancelled' or excluded.fulfillment_status='cancelled'
             then coalesce(excluded.provider_updated_at, now())
           end
         ),
         returned_at=coalesce(
           orders.returned_at,
           case when excluded.fulfillment_status='returned'
             then coalesce(excluded.provider_updated_at, now())
           end
         ),
         last_seen_at=now(),
         updated_at=now()
       returning *`,
      [
        order.companyId,
        order.channelAccountId,
        order.externalOrderId,
        order.externalOrderNumber,
        order.orderStatus,
        order.paymentStatus,
        order.fulfillmentStatus,
        order.documentStatus,
        order.providerStatus,
        account.documentRequirement,
        account.documentTypePolicy,
        order.requestedDocumentType,
        order.currency,
        order.subtotal,
        order.shippingAmount,
        order.discountAmount,
        order.total,
        JSON.stringify(order.customer),
        JSON.stringify(order.shipping),
        JSON.stringify(order.metadata),
        order.orderedAt,
        order.promisedShippingAt,
        order.providerUpdatedAt,
        order.itemsStatus,
        order.itemsError,
        optionalText(creatorUserId, 300),
      ],
    );
    persisted = result.rows[0];
  }
  if (!persisted) throw new Error('No se pudo guardar el pedido.');

  let snapshotInserted = false;
  if (rawPayload !== null) {
    const snapshot = await db.query(
      `insert into order_snapshots (
         order_id, payload_hash, raw_payload, provider_updated_at, correlation_id
       ) values ($1,$2,$3,$4,$5)
       on conflict (order_id, payload_hash) do nothing
       returning id`,
      [
        persisted.id,
        snapshotHash,
        JSON.stringify(rawPayload),
        order.providerUpdatedAt,
        optionalText(input.correlationId, 500),
      ],
    );
    snapshotInserted = snapshot.rows.length > 0;
  }

  if (!isStale) {
    const items = Array.isArray(input.items) ? input.items.map(normalizeItem) : [];
    const seenIds = [];
    const upsertedItems = [];
    for (const item of items) {
      seenIds.push(item.externalItemId);
      const itemResult = await db.query(
        `insert into order_items (
           order_id, external_item_id, sku, provider_sku, description, quantity,
           unit_price, discount_amount, tax_amount, total, provider_status, metadata, raw_data,
           product_id
         ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
         on conflict (order_id, external_item_id) do update set
           sku=excluded.sku,
           provider_sku=excluded.provider_sku,
           description=excluded.description,
           quantity=excluded.quantity,
           unit_price=excluded.unit_price,
           discount_amount=excluded.discount_amount,
           tax_amount=excluded.tax_amount,
           total=excluded.total,
           provider_status=excluded.provider_status,
           metadata=order_items.metadata || excluded.metadata,
           raw_data=excluded.raw_data,
           product_id=coalesce(excluded.product_id, order_items.product_id),
           updated_at=now()
         returning id, external_item_id, sku, provider_sku, quantity, provider_status,
           product_id, listing_id, main_sku, stock_state,
           stock_applied_quantity, stock_revision`,
        [
          persisted.id,
          item.externalItemId,
          item.sku,
          item.providerSku,
          item.description,
          item.quantity,
          item.unitPrice,
          item.discountAmount,
          item.taxAmount,
          item.total,
          item.providerStatus,
          JSON.stringify(item.metadata),
          JSON.stringify(item.rawData),
          item.productId,
        ],
      );
      if (itemResult.rows[0]) upsertedItems.push(itemResult.rows[0]);
    }
    let doomedItems = [];
    if (input.itemsComplete === true) {
      if (seenIds.length) {
        doomedItems = (await db.query(
          `select id, external_item_id, sku, provider_sku, quantity, product_id, listing_id,
             main_sku, stock_state, stock_applied_quantity, stock_revision
           from order_items
           where order_id=$1 and not (external_item_id = any($2::text[]))
           for update`,
          [persisted.id, seenIds],
        )).rows;
      } else {
        doomedItems = (await db.query(
          `select id, external_item_id, sku, provider_sku, quantity, product_id, listing_id,
             main_sku, stock_state, stock_applied_quantity, stock_revision
           from order_items where order_id=$1 for update`,
          [persisted.id],
        )).rows;
      }
    }
    await stockPhase({
      db,
      existing,
      persisted,
      account,
      upsertedItems,
      doomedItems,
      source: enumValue(input.source, ['provider', 'webhook', 'sync', 'user', 'system', 'api', 'file', 'manual'], 'source', 'api'),
      actorUserId: optionalText(input.actorUserId, 300),
      enabled: input.catalogInventoryEnabled,
      allowNegative: input.catalogAllowNegative,
    });
    if (input.itemsComplete === true && doomedItems.length) {
      await db.query('delete from order_items where id = any($1::bigint[])', [doomedItems.map((item) => item.id)]);
    }
  }

  const changes = changeSet(existing, persisted);
  const hasChanges = !existing || Object.keys(changes.after).length > 0;
  if (hasChanges || isStale) {
    const eventType = isStale ? 'order.stale_observed' : existing ? 'order.updated' : 'order.created';
    const eventKey = requestKey
      || `${eventType}:${snapshotHash || payloadHash(changes.after)}`;
    await db.query(
      `insert into order_events (
         order_id, event_type, source, actor_user_id, idempotency_key, correlation_id,
         previous_values, new_values, payload, provider_occurred_at
       ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       on conflict (order_id, idempotency_key) do nothing`,
      [
        persisted.id,
        eventType,
        enumValue(input.source, ['provider', 'webhook', 'sync', 'user', 'system', 'api', 'file', 'manual'], 'source', 'api'),
        optionalText(input.actorUserId, 300),
        eventKey,
        optionalText(input.correlationId, 500),
        JSON.stringify(changes.before),
        JSON.stringify(changes.after),
        JSON.stringify(jsonObject(input.eventPayload)),
        nullableDate(input.providerOccurredAt || order.providerUpdatedAt, 'providerOccurredAt'),
      ],
    );
  }

  return {
    order: normalizeOrderRow({
      ...persisted,
      channel_code: account.channelCode,
      channel_name: account.channelName,
      channel_account_name: account.displayName,
    }),
    created: !existing,
    changed: hasChanges,
    stale: isStale,
    snapshotInserted,
  };
}

export async function ingestOrder(input, db) {
  if (input.source === 'manual' && input.metadata?.paymentMethod === 'efectivo'
    && !optionalText(input.metadata.receivedBy, 200)) {
    throw new Error('Escribe el nombre de quien recibió el efectivo.');
  }
  if (db) return ingestOrderInTransaction(input, db);
  const { pool } = await loadCore();
  const client = await pool.connect();
  try {
    await client.query('begin');
    const result = await ingestOrderInTransaction(input, client);
    await client.query('commit');
    return result;
  } catch (error) {
    await client.query('rollback').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Comisión de un Pedido de vendedor: la registrada en cada línea (copiada del catálogo al
 * enlazarla, o corregida a mano) por unidad; si ninguna línea la tiene, el % del vendedor
 * registrado en el Pedido. Cambiar el catálogo o el % del vendedor no altera Pedidos pasados.
 */
export const SALESPERSON_COMMISSION_SQL = `coalesce(
    (select sum(oi.commission_amount * oi.quantity)
     from order_items oi
   where oi.order_id=o.id),
  round(coalesce(o.total, 0) * coalesce(o.salesperson_commission_percent, 0) / 100, 2)
)`;

const ORDER_CREATOR_SELECT = `nullif(trim(creator.name), '') as created_by_name, creator.role as created_by_role`;
const ORDER_CREATOR_JOIN = 'left join "user" creator on creator.id = o.created_by';

const ORDER_LIST_ITEMS_JOIN = `
     left join lateral (
       select coalesce(json_agg(json_build_object(
         'name', nullif(trim(coalesce(p.name, oi.description, '')), ''),
         'sku', nullif(trim(coalesce(p.main_sku, oi.main_sku, oi.sku, '')), ''),
         'quantity', oi.quantity,
         'imageUrl', coalesce(
           nullif(p.image_url, ''),
           nullif(psku.image_url, ''),
           nullif(listing.metadata->'images'->>0, ''),
           nullif(listing.metadata->'images'->0->>'Url', ''),
           nullif(listing.metadata->'images'->0->>'url', ''),
           nullif(listing.metadata->>'imageUrl', ''),
           ${MARKETPLACE_RAW_IMAGE_SQL}
         ),
         'shopSku', coalesce(
           nullif(trim(listing.shop_sku), ''),
           nullif(trim(oi.provider_sku), ''),
           nullif(trim(oi.raw_data->>'ShopSku'), ''),
           nullif(trim(oi.raw_data->>'ShopSKU'), '')
         )
       ) order by oi.id), '[]'::json) as items
       from order_items oi
       left join products p on p.id=oi.product_id
       left join products psku
         on psku.main_sku = coalesce(nullif(oi.main_sku, ''), nullif(oi.sku, ''))
       left join product_listings listing on listing.id = oi.listing_id
       where oi.order_id=o.id
     ) lines on true`;

function parseJsonArray(value) {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function redactListPaymentProof(metadata) {
  const current = metadata && typeof metadata === 'object' ? metadata : {};
  const proof = current.paymentProof;
  if (!proof || typeof proof !== 'object') return current;
  const dataUrl = String(proof.dataUrl || '').trim();
  const { dataUrl: _dataUrl, ...rest } = proof;
  return {
    ...current,
    paymentProof: {
      ...rest,
      hasData: Boolean(dataUrl) || proof.hasData === true,
    },
  };
}

function normalizeOrderListItems(value) {
  if (value == null) return undefined;
  return parseJsonArray(value).map((item) => ({
    name: String(item?.name || '').trim() || null,
    sku: String(item?.sku || '').trim() || null,
    quantity: Number(item?.quantity || 0),
    imageUrl: String(item?.imageUrl || '').trim() || null,
    shopSku: String(item?.shopSku || '').trim() || null,
  }));
}

const ORDER_LIST_SORT_COLUMNS = {
  orderedAt: 'coalesce(o.ordered_at, o.created_at)',
  total: 'o.total',
  commission: SALESPERSON_COMMISSION_SQL,
};

function orderListSort(sortBy, sortDir) {
  const column = ORDER_LIST_SORT_COLUMNS[String(sortBy || '').trim()];
  if (!column) return 'o.ordered_at desc nulls last, o.id desc';
  const direction = String(sortDir || '').trim().toLowerCase() === 'asc' ? 'asc' : 'desc';
  const nulls = direction === 'asc' ? 'nulls first' : 'nulls last';
  return `${column} ${direction} ${nulls}, o.id ${direction}`;
}

function fulfillmentStatusList(value) {
  const raw = Array.isArray(value) ? value : String(value || '').split(',');
  const statuses = [...new Set(raw.map((entry) => String(entry || '').trim()).filter(Boolean))];
  return statuses.map((status) => enumValue(status, FULFILLMENT_STATUSES, 'fulfillmentStatuses'));
}

/** Condiciones compartidas por la lista de pedidos y su resumen por canal/estado. */
function orderListConditions(filters, { includeChannel = true, includeFulfillment = true } = {}) {
  const values = [];
  const where = [];
  const companyId = optionalPositiveInt(filters.companyId, 'companyId');
  const channelAccountId = optionalPositiveInt(filters.channelAccountId, 'channelAccountId');
  const connectedOnly = filters.connectedOnly === true
    || String(filters.connectedOnly || '').toLowerCase() === 'true';
  if (connectedOnly) {
    where.push('c.activo=true');
    where.push('a.active=true');
    where.push(`case ch.code
      when 'falabella' then nullif(trim(c.falabella_api_user_id), '') is not null
        and nullif(trim(c.falabella_api_key), '') is not null
      when 'ripley' then nullif(trim(c.ripley_api_key), '') is not null
      when 'mercado_libre' then nullif(trim(c.mercado_libre_refresh_token), '') is not null
        and nullif(trim(c.mercado_libre_user_id), '') is not null
        and a.external_account_id = trim(c.mercado_libre_user_id)
      else true end`);
  }
  if (companyId) {
    values.push(companyId);
    where.push(`o.company_id=$${values.length}`);
  }
  if (channelAccountId) {
    values.push(channelAccountId);
    where.push(`o.channel_account_id=$${values.length}`);
  }
  if (includeChannel && filters.channelCode) {
    // limbo / reset son tiendas web (canal external) y filtran por su marca.
    const code = channelCode(filters.channelCode);
    values.push(code);
    where.push(isStoreBrandCode(code) ? `${STORE_BRAND_SQL}=$${values.length}` : `ch.code=$${values.length}`);
  }
  if (filters.orderStatus) {
    values.push(enumValue(filters.orderStatus, ORDER_STATUSES, 'orderStatus'));
    where.push(`o.order_status=$${values.length}`);
  }
  if (includeFulfillment && filters.fulfillmentStatus) {
    values.push(enumValue(filters.fulfillmentStatus, FULFILLMENT_STATUSES, 'fulfillmentStatus'));
    where.push(`o.fulfillment_status=$${values.length}`);
  }
  const fulfillmentStatuses = includeFulfillment ? fulfillmentStatusList(filters.fulfillmentStatuses) : [];
  if (fulfillmentStatuses.length) {
    values.push(fulfillmentStatuses);
    where.push(`o.fulfillment_status = any($${values.length}::text[])`);
  }
  if (filters.documentStatus) {
    values.push(enumValue(filters.documentStatus, DOCUMENT_STATUSES, 'documentStatus'));
    where.push(`o.document_status=$${values.length}`);
  }
  if (filters.search) {
    values.push(String(filters.search).trim().slice(0, 120));
    where.push(`(
      o.external_order_id ilike '%' || $${values.length} || '%'
      or o.external_order_number ilike '%' || $${values.length} || '%'
      or coalesce(o.customer->>'name', '') ilike '%' || $${values.length} || '%'
      or coalesce(o.customer->>'documentNumber', '') ilike '%' || $${values.length} || '%'
      or coalesce(creator.name, '') ilike '%' || $${values.length} || '%'
      or exists (select 1 from facturas f where f.company_id=o.company_id and f.order_number=o.external_order_number and f.numero_completo ilike '%' || $${values.length} || '%')
      or exists (select 1 from boletas b where b.company_id=o.company_id and b.order_number=o.external_order_number and b.numero_completo ilike '%' || $${values.length} || '%')
    )`);
  }
  if (filters.createdBy) {
    values.push(requiredText(filters.createdBy, 'createdBy', 300));
    where.push(`o.created_by=$${values.length}`);
  }
  const salesOnly = filters.salesOnly === true || String(filters.salesOnly || '').toLowerCase() === 'true';
  if (salesOnly) {
    where.push(`o.order_status not in ('cancelled', 'failed')`);
    where.push(`o.payment_status not in ('refunded', 'failed')`);
    where.push(`o.fulfillment_status not in ('cancelled', 'returned', 'failed')`);
  }
  for (const [filterName, operator] of [['from', '>='], ['to', '<=']]) {
    const value = String(filters[filterName] || '').trim();
    if (!value) continue;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error(`${filterName} inválido.`);
    values.push(value);
    where.push(`(coalesce(o.ordered_at, o.created_at) at time zone 'America/Lima')::date ${operator} $${values.length}::date`);
  }
  return { values, where, salesOnly };
}

export async function listOrders(filters = {}, db) {
  const target = db || (await loadCore()).pool;
  const { values, where, salesOnly } = orderListConditions(filters);
  const includeItems = filters.includeItems === true
    || String(filters.includeItems || '').toLowerCase() === 'true';
  const withItems = salesOnly || includeItems;
  const limit = Math.min(Math.max(Number(filters.limit || 50), 1), 500);
  const offset = Math.max(Number(filters.offset || 0), 0);
  const orderBy = orderListSort(filters.sortBy, filters.sortDir);
  values.push(limit, offset);
  const result = await target.query(
    `select o.*, ch.code as channel_code, case when a.settings->>'source' = 'medusa' then 'Tienda Medusa · ' || coalesce(nullif(a.settings->>'storeName', ''), a.display_name) else ch.name end as channel_name,
       a.display_name as channel_account_name,
       ${STORE_BRAND_SQL} as store_brand,
       ${ORDER_CREATOR_SELECT},
       ${salesOnly ? `${SALESPERSON_COMMISSION_SQL} as commission,` : ''}
       ${withItems ? 'lines.items,' : ''}
       count(*) over()::int as total_count
     from orders o
     join order_channel_accounts a on a.id=o.channel_account_id
     join order_channels ch on ch.id=a.channel_id
     left join companies c on c.id=o.company_id
     ${ORDER_CREATOR_JOIN}
     ${withItems ? ORDER_LIST_ITEMS_JOIN : ''}
     ${where.length ? `where ${where.join(' and ')}` : ''}
     order by ${orderBy}
     limit $${values.length - 1} offset $${values.length}`,
    values,
  );
  return {
    orders: result.rows.map((row) => {
      const order = normalizeOrderRow(row);
      if (!order) return order;
      return { ...order, metadata: redactListPaymentProof(order.metadata) };
    }),
    totalCount: Number(result.rows[0]?.total_count || 0),
    limit,
    offset,
  };
}

/**
 * Conteos por canal y estado de despacho con los mismos filtros de la lista,
 * sin canal ni estado: alimentan las pestañas y no cambian al elegir una.
 * El monto excluye pedidos cancelados, devueltos o fallidos, igual que el pulso de ventas.
 */
export async function summarizeOrders(filters = {}, db) {
  const target = db || (await loadCore()).pool;
  const { values, where } = orderListConditions(filters, { includeChannel: false, includeFulfillment: false });
  const result = await target.query(
    `select ch.code as channel_code, case when a.settings->>'source' = 'medusa' then 'Tienda Medusa · ' || coalesce(nullif(a.settings->>'storeName', ''), a.display_name) else ch.name end as channel_name, o.fulfillment_status,
       ${STORE_BRAND_SQL} as store_brand,
       count(*)::int as orders_count,
       coalesce(sum(o.total) filter (where o.order_status not in ('cancelled', 'failed')
         and o.payment_status not in ('refunded', 'failed')
         and o.fulfillment_status not in ('cancelled', 'returned', 'failed')), 0)::numeric as sales_total
     from orders o
     join order_channel_accounts a on a.id=o.channel_account_id
     join order_channels ch on ch.id=a.channel_id
     left join companies c on c.id=o.company_id
     ${ORDER_CREATOR_JOIN}
     ${where.length ? `where ${where.join(' and ')}` : ''}
     group by 1, 2, 3, 4`,
    values,
  );
  return {
    groups: result.rows.map((row) => ({
      channelCode: row.channel_code,
      channelName: row.channel_name,
      storeBrand: row.store_brand || null,
      fulfillmentStatus: row.fulfillment_status,
      ordersCount: Number(row.orders_count || 0),
      salesTotal: Number(row.sales_total || 0),
    })),
  };
}

function canceledDocumentKind(row) {
  if (row.factura_id) return 'factura';
  if (row.boleta_id) return 'boleta';
  if (row.requested_document_type === 'factura' || row.requested_document_type === 'boleta') {
    return row.requested_document_type;
  }
  const invoiceRequired = row.metadata && (row.metadata.invoiceRequired === true || row.metadata.invoiceRequired === 'true');
  return invoiceRequired ? 'factura' : 'boleta';
}

function normalizeCanceledOrderRow(row) {
  const documentKind = canceledDocumentKind(row);
  const documentNumber = row.factura_numero || row.boleta_numero || null;
  const kind = row.fulfillment_status === 'returned' || Number(row.return_approval_count || 0) > 0
    ? 'returned'
    : 'cancelled';
  return {
    id: Number(row.id),
    companyId: row.company_id == null ? null : Number(row.company_id),
    companyName: row.company_id == null ? null : shortSellerName(row),
    channelCode: row.channel_code,
    channelName: row.channel_name,
    externalOrderId: row.external_order_id,
    externalOrderNumber: row.external_order_number,
    kind,
    orderStatus: row.order_status,
    fulfillmentStatus: row.fulfillment_status,
    providerStatus: row.provider_status,
    requestedDocumentType: row.requested_document_type,
    currency: row.currency,
    total: row.total == null ? null : Number(row.total),
    orderedAt: row.ordered_at,
    cancelledAt: row.cancelled_at || null,
    returnedAt: row.returned_at || null,
    changedAt: row.changed_at || row.returned_at || row.cancelled_at || null,
    documentKind,
    documentNumber,
    documentStatus: row.factura_estado || row.boleta_estado || null,
    creditNoteNumber: row.credit_note_numero || null,
    creditNoteStatus: row.credit_note_estado || null,
    stockApproval: Number(row.pending_return_count || 0) > 0
      ? 'pending'
      : Number(row.return_approval_count || 0) > 0
        ? 'approved'
        : 'not_required',
    pendingReturnQuantity: Number(row.pending_return_quantity || 0),
    items: (Array.isArray(row.items)
      ? row.items
      : typeof row.items === 'string'
        ? (() => { try { const parsed = JSON.parse(row.items); return Array.isArray(parsed) ? parsed : []; } catch { return []; } })()
        : []
    ).map((item) => ({
      name: String(item?.name || '').trim() || null,
      sku: String(item?.sku || '').trim() || null,
      quantity: Number(item?.quantity || 0),
      imageUrl: String(item?.imageUrl || '').trim() || null,
      shopSku: String(item?.shopSku || '').trim() || null,
      orderItemId: item?.orderItemId == null ? null : Number(item.orderItemId),
      productId: item?.productId == null ? null : Number(item.productId),
      approvalId: item?.approvalId == null ? null : Number(item.approvalId),
      approvalStatus: String(item?.approvalStatus || '').trim() || null,
      stockQuantity: item?.stockQuantity == null || item?.stockQuantity === '' ? null : Number(item.stockQuantity),
      mermaQuantity: item?.mermaQuantity == null || item?.mermaQuantity === '' ? null : Number(item.mermaQuantity),
    })),
  };
}

export async function listCanceledOrders(filters = {}, db) {
  const target = db || (await loadCore()).pool;
  const values = [];
  const kind = String(filters.kind || 'returned').trim().toLowerCase();
  const where = [];
  if (kind === 'returned') {
    where.push(`(o.fulfillment_status='returned' or exists (select 1 from return_stock_approvals rsa where rsa.order_id=o.id))`);
  } else if (kind === 'cancelled') {
    where.push(`(o.order_status='cancelled' or o.fulfillment_status='cancelled')`);
  } else {
    throw new Error('kind inválido.');
  }
  const approval = String(filters.approval || '').trim().toLowerCase();
  if (approval === 'pending') {
    where.push(`exists (select 1 from return_stock_approvals rsa where rsa.order_id=o.id and rsa.status='pending')`);
  } else if (approval === 'approved') {
    where.push(`exists (select 1 from return_stock_approvals rsa where rsa.order_id=o.id and rsa.status='approved')`);
    where.push(`not exists (select 1 from return_stock_approvals rsa where rsa.order_id=o.id and rsa.status='pending')`);
  } else if (approval) {
    throw new Error('approval inválido.');
  }
  const companyId = optionalPositiveInt(filters.companyId, 'companyId');
  if (companyId) {
    values.push(companyId);
    where.push(`o.company_id=$${values.length}`);
  }
  if (filters.channelCode) {
    values.push(channelCode(filters.channelCode));
    where.push(`ch.code=$${values.length}`);
  }
  if (filters.search) {
    values.push(String(filters.search).trim().slice(0, 120));
    where.push(`(
      o.external_order_id ilike '%' || $${values.length} || '%'
      or o.external_order_number ilike '%' || $${values.length} || '%'
      or coalesce(o.customer->>'name', '') ilike '%' || $${values.length} || '%'
      or coalesce(b.numero_completo, '') ilike '%' || $${values.length} || '%'
      or coalesce(f.numero_completo, '') ilike '%' || $${values.length} || '%'
      or coalesce(cn.numero_completo, '') ilike '%' || $${values.length} || '%'
      or exists (
        select 1 from order_items oi
        left join products p on p.id=oi.product_id
        where oi.order_id=o.id
          and (
            coalesce(p.name, oi.description, '') ilike '%' || $${values.length} || '%'
            or coalesce(p.main_sku, oi.main_sku, oi.sku, '') ilike '%' || $${values.length} || '%'
          )
      )
    )`);
  }
  if (filters.createdBy) {
    values.push(requiredText(filters.createdBy, 'createdBy', 300));
    where.push(`o.created_by=$${values.length}`);
  }
  for (const [filterName, operator] of [['from', '>='], ['to', '<=']]) {
    const value = String(filters[filterName] || '').trim();
    if (!value) continue;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error(`${filterName} inválido.`);
    values.push(value);
    where.push(`(coalesce(o.cancelled_at, o.returned_at, o.provider_updated_at, o.updated_at) at time zone 'America/Lima')::date ${operator} $${values.length}::date`);
  }
  const limit = Math.min(Math.max(Number(filters.limit || 50), 1), 500);
  const offset = Math.max(Number(filters.offset || 0), 0);
  values.push(limit, offset);
  const result = await target.query(
    `select o.id, o.company_id, o.external_order_id, o.external_order_number,
       o.order_status, o.fulfillment_status, o.provider_status, o.requested_document_type,
       o.currency, o.total, o.ordered_at, o.cancelled_at, o.returned_at, o.metadata,
       coalesce(
         case when o.fulfillment_status='returned' then o.returned_at end,
         o.cancelled_at,
         o.returned_at,
         o.provider_updated_at,
         o.updated_at
       ) as changed_at,
       ch.code as channel_code, case when a.settings->>'source' = 'medusa' then 'Tienda Medusa · ' || coalesce(nullif(a.settings->>'storeName', ''), a.display_name) else ch.name end as channel_name,
       c.nombre_comercial, c.nombre, c.razon_social,
       b.id as boleta_id, b.numero_completo as boleta_numero, b.estado_sunat as boleta_estado,
       f.id as factura_id, f.numero_completo as factura_numero, f.estado_sunat as factura_estado,
       cn.numero_completo as credit_note_numero, cn.estado_sunat as credit_note_estado,
       rsa.pending_return_count, rsa.return_approval_count, rsa.pending_return_quantity,
       lines.items,
       count(*) over()::int as total_count
     from orders o
     join order_channel_accounts a on a.id=o.channel_account_id
     join order_channels ch on ch.id=a.channel_id
     left join companies c on c.id=o.company_id
     left join lateral (
       select id, numero_completo, estado_sunat
       from boletas
       where company_id=o.company_id
         and order_number in (o.external_order_number, o.external_order_id)
       order by id desc
       limit 1
     ) b on true
     left join lateral (
       select id, numero_completo, estado_sunat
       from facturas
       where company_id=o.company_id
         and order_number in (o.external_order_number, o.external_order_id)
       order by id desc
       limit 1
     ) f on true
     left join lateral (
       select numero_completo, estado_sunat
       from credit_notes
       where company_id=o.company_id
         and (affected_boleta_id=b.id or affected_factura_id=f.id)
       order by id desc
       limit 1
     ) cn on true
     left join lateral (
       select
         count(*) filter (where status='pending')::int as pending_return_count,
         count(*)::int as return_approval_count,
         coalesce(sum(quantity) filter (where status='pending'), 0)::numeric as pending_return_quantity
       from return_stock_approvals
       where order_id=o.id
     ) rsa on true
     left join lateral (
       select coalesce(json_agg(json_build_object(
         'name', nullif(trim(coalesce(p.name, oi.description, '')), ''),
         'sku', nullif(trim(coalesce(p.main_sku, oi.main_sku, oi.sku, '')), ''),
         'quantity', coalesce(rsa.quantity, oi.quantity),
         'imageUrl', coalesce(
           nullif(p.image_url, ''),
           nullif(psku.image_url, ''),
           nullif(listing.metadata->'images'->>0, ''),
           nullif(listing.metadata->'images'->0->>'Url', ''),
           nullif(listing.metadata->'images'->0->>'url', ''),
           nullif(listing.metadata->>'imageUrl', ''),
           ${MARKETPLACE_RAW_IMAGE_SQL}
         ),
         'shopSku', coalesce(
           nullif(trim(listing.shop_sku), ''),
           nullif(trim(oi.provider_sku), ''),
           nullif(trim(oi.raw_data->>'ShopSku'), ''),
           nullif(trim(oi.raw_data->>'ShopSKU'), '')
         ),
         'orderItemId', oi.id,
         'productId', p.id,
         'approvalId', rsa.id,
         'approvalStatus', rsa.status,
         'stockQuantity', rsa.stock_quantity,
         'mermaQuantity', rsa.merma_quantity
       ) order by oi.id), '[]'::json) as items
       from order_items oi
       left join products p on p.id=oi.product_id
       left join products psku
         on psku.main_sku = coalesce(nullif(oi.main_sku, ''), nullif(oi.sku, ''))
       left join product_listings listing on listing.id = oi.listing_id
       left join return_stock_approvals rsa on rsa.order_item_id=oi.id
       where oi.order_id=o.id
         and (
           not exists (select 1 from return_stock_approvals x where x.order_id=o.id)
           or rsa.id is not null
         )
     ) lines on true
     where ${where.join(' and ')}
     order by coalesce(o.cancelled_at, o.returned_at, o.provider_updated_at, o.updated_at) desc nulls last, o.id desc
     limit $${values.length - 1} offset $${values.length}`,
    values,
  );
  return {
    orders: result.rows.map(normalizeCanceledOrderRow),
    totalCount: Number(result.rows[0]?.total_count || 0),
    limit,
    offset,
  };
}

function sameQuantity(left, right) {
  return Math.abs(Number(left) - Number(right)) < 0.00005;
}

function nonNegativeQuantity(value, field) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) throw new Error(`${field} inválido.`);
  return parsed;
}

function parseReturnDecisions(input, pendingRows) {
  const linesInput = Array.isArray(input?.lines) ? input.lines : null;
  if (!linesInput || linesInput.length === 0) {
    return pendingRows.map((row) => ({
      id: Number(row.id),
      orderItemId: Number(row.order_item_id),
      productId: Number(row.product_id),
      quantity: Number(row.quantity),
      stockQuantity: Number(row.quantity),
      mermaQuantity: 0,
      orderNumber: row.external_order_number || null,
    }));
  }
  if (linesInput.length !== pendingRows.length) {
    const error = new Error('Marca todas las líneas de esta devolución.');
    error.status = 400;
    throw error;
  }
  const byItem = new Map(pendingRows.map((row) => [Number(row.order_item_id), row]));
  const seen = new Set();
  return linesInput.map((line) => {
    const orderItemId = positiveInt(line.orderItemId, 'orderItemId');
    if (seen.has(orderItemId)) {
      const error = new Error('Hay una línea repetida.');
      error.status = 400;
      throw error;
    }
    seen.add(orderItemId);
    const row = byItem.get(orderItemId);
    if (!row) {
      const error = new Error('Esa línea no está por aprobar.');
      error.status = 400;
      throw error;
    }
    const quantity = Number(row.quantity);
    const stockQuantity = nonNegativeQuantity(line.stockQuantity, 'stockQuantity');
    const mermaQuantity = nonNegativeQuantity(line.mermaQuantity, 'mermaQuantity');
    if (!sameQuantity(stockQuantity + mermaQuantity, quantity)) {
      const error = new Error('Las unidades a stock y merma deben sumar la cantidad de la línea.');
      error.status = 400;
      throw error;
    }
    return {
      id: Number(row.id),
      orderItemId,
      productId: Number(row.product_id),
      quantity,
      stockQuantity,
      mermaQuantity,
      orderNumber: row.external_order_number || null,
    };
  });
}

export async function approveReturnStock(orderIdInput, actorUserId, db, decisions = {}) {
  const orderId = positiveInt(orderIdInput, 'orderId');
  const reviewer = optionalText(actorUserId, 300);
  const run = async (client) => {
    const pending = await client.query(
      `select rsa.id, rsa.order_item_id, rsa.product_id, rsa.quantity,
              o.external_order_number
         from return_stock_approvals rsa
         join orders o on o.id=rsa.order_id
        where rsa.order_id=$1 and rsa.status='pending'
        for update of rsa`,
      [orderId],
    );
    if (!pending.rows.length) {
      const error = new Error('Esta devolución no tiene stock por aprobar.');
      error.status = 400;
      throw error;
    }
    const lines = parseReturnDecisions(decisions, pending.rows);
    for (const line of lines) {
      await applyInventoryPendingReturn(client, {
        productId: line.productId,
        quantityDelta: -line.quantity,
      });
      if (line.mermaQuantity > 0) {
        const orderRef = line.orderNumber || orderId;
        await applyInventoryMovement(client, {
          productId: line.productId,
          quantityDelta: -line.mermaQuantity,
          movementType: 'adjustment_out',
          reason: `Merma · pedido ${orderRef}`,
          actorUserId: reviewer,
          source: 'return_review',
          orderId,
          orderItemId: line.orderItemId,
          idempotencyKey: `return-merma:order_item:${line.orderItemId}:qty:${line.mermaQuantity}`,
          metadata: {
            orderNumber: line.orderNumber,
            stockQuantity: line.stockQuantity,
            mermaQuantity: line.mermaQuantity,
          },
          allowNegative: true,
        });
      }
      await client.query(
        `update return_stock_approvals
            set status='approved', reviewed_at=now(), reviewed_by=$2,
                stock_quantity=$3, merma_quantity=$4
          where id=$1 and status='pending'`,
        [line.id, reviewer, line.stockQuantity, line.mermaQuantity],
      );
    }
    return {
      orderId,
      approvedLines: lines.length,
      approvedQuantity: lines.reduce((sum, line) => sum + line.stockQuantity, 0),
      mermaQuantity: lines.reduce((sum, line) => sum + line.mermaQuantity, 0),
    };
  };
  if (db) return run(db);
  const { pool } = await loadCore();
  const client = await pool.connect();
  try {
    await client.query('begin');
    const result = await run(client);
    await client.query('commit');
    return result;
  } catch (error) {
    await client.query('rollback').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export async function getSalesPulse(filters = {}, db) {
  const target = db || (await loadCore()).pool;
  const date = String(filters.date || '').trim();
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('date inválida.');

  const [sellerResult, productResult, channelResult, shippingResult] = await Promise.all([
    target.query(
    `select c.id as company_id, c.nombre_comercial, c.nombre, c.razon_social,
       count(o.id)::int as orders_count,
       coalesce(sum(o.total), 0)::numeric as sales_total,
       count(o.id) filter (where o.channel_account_id in (
         select a.id from order_channel_accounts a
         join order_channels ch on ch.id=a.channel_id
         where ch.code='manual'
       ))::int as manual_orders_count,
       max(coalesce(o.ordered_at, o.created_at)) as last_sale_at
     from companies c
     left join orders o on o.company_id=c.id
       and o.order_status not in ('cancelled', 'failed')
       and o.payment_status not in ('refunded', 'failed')
       and o.fulfillment_status not in ('cancelled', 'returned', 'failed')
       and (coalesce(o.ordered_at, o.created_at) at time zone 'America/Lima')::date
         = coalesce(nullif($1, '')::date, (now() at time zone 'America/Lima')::date)
     where c.activo is true
     group by c.id, c.nombre_comercial, c.nombre, c.razon_social
     order by count(o.id) desc, coalesce(sum(o.total), 0) desc, c.nombre`,
    [date],
    ),
    target.query(
      `select coalesce(nullif(oi.main_sku, ''), nullif(oi.sku, ''), nullif(oi.provider_sku, ''), 'Sin SKU') as sku,
         coalesce(nullif(p.name, ''), nullif(oi.description, ''), 'Producto sin nombre') as product_name,
         min(coalesce(
           nullif(p.image_url, ''),
           nullif(psku.image_url, ''),
           nullif(listing.metadata->'images'->>0, ''),
           nullif(listing.metadata->'images'->0->>'Url', ''),
           nullif(listing.metadata->'images'->0->>'url', ''),
           nullif(listing.metadata->>'imageUrl', ''),
           ${MARKETPLACE_RAW_IMAGE_SQL}
         )) as image_url,
         min(coalesce(
           nullif(trim(listing.shop_sku), ''),
           nullif(trim(oi.provider_sku), ''),
           nullif(trim(oi.raw_data->>'ShopSku'), ''),
           nullif(trim(oi.raw_data->>'ShopSKU'), '')
         )) as shop_sku,
         sum(coalesce(oi.quantity, 0))::numeric as units_sold,
         sum(sum(coalesce(oi.quantity, 0))) over()::numeric as total_units_sold,
         count(distinct o.id)::int as orders_count,
         coalesce(sum(coalesce(oi.total, oi.unit_price * oi.quantity, 0)), 0)::numeric as sales_total,
         count(distinct o.company_id)::int as sellers_count,
         array_agg(distinct ch.code order by ch.code) as channel_codes
       from orders o
       join order_items oi on oi.order_id=o.id
       join order_channel_accounts a on a.id=o.channel_account_id
       join order_channels ch on ch.id=a.channel_id
       left join products p on p.id=oi.product_id
       left join products psku
         on psku.main_sku = coalesce(nullif(oi.main_sku, ''), nullif(oi.sku, ''))
       left join product_listings listing on listing.id = oi.listing_id
       where o.order_status not in ('cancelled', 'failed')
         and o.payment_status not in ('refunded', 'failed')
         and o.fulfillment_status not in ('cancelled', 'returned', 'failed')
         and (coalesce(o.ordered_at, o.created_at) at time zone 'America/Lima')::date
           = coalesce(nullif($1, '')::date, (now() at time zone 'America/Lima')::date)
       group by 1, 2
       order by units_sold desc, sales_total desc, product_name
       limit 80`,
      [date],
    ),
    target.query(
      `select ch.code, ch.name,
         count(o.id)::int as orders_count,
         coalesce(sum(o.total), 0)::numeric as sales_total
       from orders o
       join order_channel_accounts a on a.id=o.channel_account_id
       join order_channels ch on ch.id=a.channel_id
       where o.order_status not in ('cancelled', 'failed')
         and o.payment_status not in ('refunded', 'failed')
         and o.fulfillment_status not in ('cancelled', 'returned', 'failed')
         and (coalesce(o.ordered_at, o.created_at) at time zone 'America/Lima')::date
           = coalesce(nullif($1, '')::date, (now() at time zone 'America/Lima')::date)
       group by ch.code, ch.name
       order by orders_count desc, sales_total desc`,
      [date],
    ),
    target.query(
      `select
         coalesce(sum(o.shipping_amount), 0)::numeric as shipping_total,
         coalesce(sum(nullif(o.shipping->>'districtAmount', '')::numeric), 0)::numeric as district_total,
         coalesce(sum(nullif(o.shipping->>'distanceAmount', '')::numeric), 0)::numeric as distance_total,
         count(*) filter (where coalesce(o.shipping_amount, 0) > 0)::int as deliveries
       from orders o
       where o.order_status not in ('cancelled', 'failed')
         and o.payment_status not in ('refunded', 'failed')
         and o.fulfillment_status not in ('cancelled', 'returned', 'failed')
         and lower(coalesce(o.shipping->>'carrier', '')) = 'nosotros'
         and lower(coalesce(o.shipping->>'type', '')) = 'envio'
         and (coalesce(o.ordered_at, o.created_at) at time zone 'America/Lima')::date
           = coalesce(nullif($1, '')::date, (now() at time zone 'America/Lima')::date)`,
      [date],
    ),
  ]);

  const sellers = sellerResult.rows.map((row) => ({
    companyId: Number(row.company_id),
    companyName: shortSellerName(row),
    ordersCount: Number(row.orders_count || 0),
    salesTotal: Number(row.sales_total || 0),
    manualOrdersCount: Number(row.manual_orders_count || 0),
    lastSaleAt: row.last_sale_at || null,
  }));
  const sellersWithSales = sellers.filter((seller) => seller.ordersCount > 0).length;
  const topProducts = productResult.rows.map((row) => ({
    sku: row.sku,
    name: row.product_name,
    imageUrl: row.image_url || null,
    shopSku: row.shop_sku || null,
    unitsSold: Number(row.units_sold || 0),
    ordersCount: Number(row.orders_count || 0),
    salesTotal: Number(row.sales_total || 0),
    sellersCount: Number(row.sellers_count || 0),
    channelCodes: Array.isArray(row.channel_codes) ? row.channel_codes : [],
  }));
  const channels = channelResult.rows.map((row) => ({
    code: row.code,
    name: row.name,
    ordersCount: Number(row.orders_count || 0),
    salesTotal: Number(row.sales_total || 0),
  }));

  const shippingRow = shippingResult.rows[0] || {};
  const ownFleetShipping = {
    total: Number(shippingRow.shipping_total || 0),
    districtTotal: Number(shippingRow.district_total || 0),
    distanceTotal: Number(shippingRow.distance_total || 0),
    deliveries: Number(shippingRow.deliveries || 0),
  };

  return {
    date: date || new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(new Date()),
    ordersCount: sellers.reduce((sum, seller) => sum + seller.ordersCount, 0),
    salesTotal: sellers.reduce((sum, seller) => sum + seller.salesTotal, 0),
    unitsSold: Number(productResult.rows[0]?.total_units_sold || 0),
    sellersWithSales,
    sellersWithoutSales: sellers.length - sellersWithSales,
    sellers,
    topProducts,
    channels,
    ownFleetShipping,
  };
}

/** Pedidos que no cuentan como venta: cancelados, fallidos, reembolsados o devueltos. */
export const SALES_EXCLUSIONS = `
  o.order_status not in ('cancelled', 'failed')
  and o.payment_status not in ('refunded', 'failed')
  and o.fulfillment_status not in ('cancelled', 'returned', 'failed')
`;

function limaDateKey(value = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(value);
}

function addCalendarDays(dateKey, days) {
  const [year, month, day] = dateKey.split('-').map(Number);
  const next = new Date(Date.UTC(year, month - 1, day + days));
  return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}-${String(next.getUTCDate()).padStart(2, '0')}`;
}

function periodStats(orders, total, commissionPercent, commission) {
  const salesTotal = Number(total) || 0;
  return {
    orders: Number(orders) || 0,
    total: salesTotal,
    commission: commission == null ? estimatedCommission(salesTotal, commissionPercent) : Number(commission),
  };
}

export function estimatedCommission(total, percent) {
  const amount = Number(total) || 0;
  const rate = Number(percent) || 0;
  if (amount <= 0 || rate <= 0) return 0;
  return Math.round(amount * rate) / 100;
}

function calendarDays(from, to) {
  const days = [];
  for (let day = from; day <= to && days.length < 400; day = addCalendarDays(day, 1)) days.push(day);
  return days;
}

/** One entry per calendar day in [from, to], zero-filled so charts keep a continuous axis. */
export function fillDailySales(rows, from, to, commissionPercent) {
  const byDate = new Map();
  for (const row of rows || []) {
    const date = String(row.lima_date || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    byDate.set(date, periodStats(row.orders_count, row.sales_total, commissionPercent, row.commission));
  }
  return calendarDays(from, to).map((date) => ({
    date,
    ...(byDate.get(date) || { orders: 0, total: 0, commission: 0 }),
  }));
}

export async function getSalespersonHome(filters = {}, db) {
  const target = db || (await loadCore()).pool;
  const userId = requiredText(filters.userId, 'userId', 300);
  const commissionPercent = Number(filters.commissionPercent) || 0;
  const today = limaDateKey();
  const monthStart = `${today.slice(0, 7)}-01`;
  const from = String(filters.from || '').trim() || monthStart;
  const to = String(filters.to || '').trim() || today;
  if (from && !/^\d{4}-\d{2}-\d{2}$/.test(from)) throw new Error('from inválido.');
  if (to && !/^\d{4}-\d{2}-\d{2}$/.test(to)) throw new Error('to inválido.');
  if (from > to) throw new Error('El rango de fechas es inválido.');

  const [kpi, daily, payments, listed] = await Promise.all([
    target.query(
      `select
         count(*) filter (where d.lima_date = $2::date)::int as today_orders,
         coalesce(sum(o.total) filter (where d.lima_date = $2::date), 0)::numeric as today_total,
         count(*) filter (where d.lima_date >= $3::date)::int as month_orders,
         coalesce(sum(o.total) filter (where d.lima_date >= $3::date), 0)::numeric as month_total,
         coalesce(sum(${SALESPERSON_COMMISSION_SQL}) filter (where d.lima_date = $2::date), 0) as today_commission,
         coalesce(sum(${SALESPERSON_COMMISSION_SQL}) filter (where d.lima_date >= $3::date), 0) as month_commission
       from orders o
       cross join lateral (
         select (coalesce(o.ordered_at, o.created_at) at time zone 'America/Lima')::date as lima_date
       ) d
       where o.created_by=$1
         and ${SALES_EXCLUSIONS}`,
      [userId, today, monthStart],
    ),
    target.query(
      `select to_char(d.lima_date, 'YYYY-MM-DD') as lima_date,
         coalesce(sum(${SALESPERSON_COMMISSION_SQL}), 0) as commission,
         count(*)::int as orders_count,
         coalesce(sum(o.total), 0)::numeric as sales_total
       from orders o
       cross join lateral (
         select (coalesce(o.ordered_at, o.created_at) at time zone 'America/Lima')::date as lima_date
       ) d
       where o.created_by=$1
         and d.lima_date between $2::date and $3::date
         and ${SALES_EXCLUSIONS}
       group by d.lima_date
       order by d.lima_date`,
      [userId, from, to],
    ),
    target.query(
      `select coalesce(nullif(trim(o.metadata->>'paymentMethod'), ''), 'sin_dato') as payment_method,
         count(*)::int as orders_count,
         coalesce(sum(o.total), 0)::numeric as sales_total
       from orders o
       cross join lateral (
         select (coalesce(o.ordered_at, o.created_at) at time zone 'America/Lima')::date as lima_date
       ) d
       where o.created_by=$1
         and d.lima_date between $2::date and $3::date
         and ${SALES_EXCLUSIONS}
       group by 1
       order by sales_total desc`,
      [userId, from, to],
    ),
    listOrders({
      createdBy: userId,
      from,
      to,
      limit: filters.limit || 50,
      offset: filters.offset || 0,
      sortBy: filters.sortBy,
      sortDir: filters.sortDir,
      salesOnly: true,
    }, target),
  ]);
  const row = kpi.rows[0] || {};
  return {
    today: periodStats(row.today_orders, row.today_total, commissionPercent, row.today_commission),
    month: periodStats(row.month_orders, row.month_total, commissionPercent, row.month_commission),
    range: { from, to },
    daily: fillDailySales(daily.rows, from, to, commissionPercent),
    paymentMix: payments.rows.map((mix) => ({
      method: String(mix.payment_method || 'sin_dato'),
      orders: Number(mix.orders_count) || 0,
      total: Number(mix.sales_total) || 0,
    })),
    orders: listed.orders,
    ordersTotal: listed.totalCount,
    limit: listed.limit,
    offset: listed.offset,
    commissionPercent,
  };
}

export async function getOrder(orderId, db) {
  const target = db || (await loadCore()).pool;
  const id = positiveInt(orderId, 'orderId');
  const [orderResult, itemsResult, eventsResult, snapshotsResult] = await Promise.all([
    target.query(
      `select o.*, ch.code as channel_code, case when a.settings->>'source' = 'medusa' then 'Tienda Medusa · ' || coalesce(nullif(a.settings->>'storeName', ''), a.display_name) else ch.name end as channel_name,
         a.display_name as channel_account_name, a.settings->'shippingCouriers' as shipping_couriers,
         ${STORE_BRAND_SQL} as store_brand,
         ${ORDER_CREATOR_SELECT}
       from orders o
       join order_channel_accounts a on a.id=o.channel_account_id
       join order_channels ch on ch.id=a.channel_id
       left join companies c on c.id=o.company_id
       ${ORDER_CREATOR_JOIN}
       where o.id=$1`,
      [id],
    ),
    target.query(
       `select oi.id, oi.external_item_id, oi.sku, oi.provider_sku, oi.description, oi.quantity,
          oi.unit_price, oi.discount_amount, oi.tax_amount, oi.total,
          ${ITEM_SHIPPING_TYPE_SQL} as shipping_type,
          oi.commission_amount,
          oi.provider_status, oi.metadata, oi.raw_data,
          oi.product_id, oi.listing_id, oi.main_sku, oi.stock_state, oi.stock_applied_quantity, oi.stock_revision,
          oi.created_at, oi.updated_at,
          nullif(trim(coalesce(p.name, psku_exact.name, '')), '') as product_name,
          coalesce(
            nullif(p.image_url, ''),
            nullif(psku_exact.image_url, ''),
            nullif(listing.metadata->'images'->>0, ''),
            nullif(listing.metadata->'images'->0->>'Url', ''),
            nullif(listing.metadata->'images'->0->>'url', ''),
            nullif(listing.metadata->>'imageUrl', ''),
            ${MARKETPLACE_RAW_IMAGE_SQL}
          ) as image_url,
          coalesce(
            nullif(trim(listing.shop_sku), ''),
            nullif(trim(oi.provider_sku), ''),
            nullif(trim(oi.raw_data->>'ShopSku'), ''),
            nullif(trim(oi.raw_data->>'ShopSKU'), '')
          ) as shop_sku
        from order_items oi
        left join products p on p.id=oi.product_id
        left join products psku_exact
          on psku_exact.main_sku = coalesce(nullif(oi.main_sku, ''), nullif(oi.sku, ''))
        ${SHIPPING_ALIAS_JOIN}
        left join product_listings listing on listing.id = oi.listing_id
        where oi.order_id=$1 order by oi.id`,
      [id],
    ),
    target.query(
      `select e.id, event_type, source, actor_user_id, e.idempotency_key, correlation_id,
         actor.name as actor_name,
         previous_values, new_values, payload, provider_occurred_at, received_at, e.created_at
       from order_events e left join "user" actor on actor.id=e.actor_user_id
       where order_id=$1 order by e.created_at, e.id`,
      [id],
    ),
    target.query(
      `select id, payload_hash, raw_payload, provider_updated_at, correlation_id, observed_at
       from order_snapshots where order_id=$1 order by observed_at desc, id desc`,
      [id],
    ),
  ]);
  const order = normalizeOrderRow(orderResult.rows[0]);
  if (!order) return null;
  const documents = await listOrderDocuments(order, target);
  const active = documents.find(d => d.kind !== 'credit_note' && !['REEMPLAZADO', 'ANULADO'].includes(d.status));
  const documentStatus = active?.status === 'ACEPTADO' ? 'accepted' : active?.status === 'RECHAZADO' ? 'rejected' : active ? 'issued' : order.documentStatus;
  return {
    ...order,
    courierSuggestion: order.channelCode === 'external' ? suggestStoreCourier({
      shipping: order.shipping,
      items: itemsResult.rows.map((item) => ({ shippingType: item.shipping_type })),
      couriers: orderResult.rows[0].shipping_couriers,
    }) : null,
    documentStatus,
    requestedDocumentType: active?.kind === 'factura' || active?.kind === 'boleta' ? active.kind : order.requestedDocumentType,
    items: itemsResult.rows.map((row) => ({
      id: Number(row.id),
      externalItemId: row.external_item_id,
      sku: row.sku,
      providerSku: row.provider_sku,
      description: row.description,
      productName: row.product_name || null,
      imageUrl: row.image_url || null,
      shopSku: row.shop_sku || null,
      quantity: Number(row.quantity),
      unitPrice: row.unit_price == null ? null : Number(row.unit_price),
      discountAmount: row.discount_amount == null ? null : Number(row.discount_amount),
      taxAmount: row.tax_amount == null ? null : Number(row.tax_amount),
      total: row.total == null ? null : Number(row.total),
      commissionAmount: row.commission_amount == null ? null : Number(row.commission_amount),
      providerStatus: row.provider_status,
      productId: row.product_id == null ? null : Number(row.product_id),
      listingId: row.listing_id == null ? null : Number(row.listing_id),
      mainSku: row.main_sku,
      stockState: row.stock_state,
      stockAppliedQuantity: Number(row.stock_applied_quantity || 0),
      stockRevision: Number(row.stock_revision || 0),
      metadata: row.metadata || {},
      rawData: row.raw_data || {},
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    })),
    events: eventsResult.rows.map((row) => ({
      id: Number(row.id),
      eventType: row.event_type,
      source: row.source,
      actorUserId: row.actor_user_id,
      actorName: row.actor_name,
      idempotencyKey: row.idempotency_key,
      correlationId: row.correlation_id,
      previousValues: row.previous_values || {},
      newValues: row.new_values || {},
      payload: row.payload || {},
      providerOccurredAt: row.provider_occurred_at,
      receivedAt: row.received_at,
      createdAt: row.created_at,
    })),
    documents,
    snapshots: snapshotsResult.rows.map((row) => ({
      id: Number(row.id),
      payloadHash: row.payload_hash,
      rawPayload: row.raw_payload || {},
      providerUpdatedAt: row.provider_updated_at,
      correlationId: row.correlation_id,
      observedAt: row.observed_at,
    })),
  };
}

const RECORDABLE_PAYMENT_METHODS = ['efectivo', 'yape_plin', 'transferencia'];

export async function updateOrderPayment(orderId, input = {}, db) {
  const target = db || (await loadCore()).pool;
  const id = positiveInt(orderId, 'orderId');
  const paymentStatus = enumValue(input.paymentStatus, PAYMENT_STATUSES, 'paymentStatus', 'paid');
  const paymentMethod = requiredText(input.paymentMethod, 'paymentMethod', 50).toLowerCase();
  if (!RECORDABLE_PAYMENT_METHODS.includes(paymentMethod)) {
    throw new Error('paymentMethod inválido.');
  }
  const receivedBy = optionalText(input.receivedBy, 200);
  if (paymentMethod === 'efectivo' && !receivedBy) {
    throw new Error('Escribe el nombre de quien recibió el efectivo.');
  }
  const paidTo = optionalText(input.paidTo, 50);
  if (paidTo && !PAYMENT_RECIPIENTS.includes(paidTo)) {
    throw new Error('paidTo inválido.');
  }
  const paymentProof = input.paymentProof && typeof input.paymentProof === 'object'
    ? input.paymentProof
    : null;

  const current = await target.query(
    `select o.*, ch.code as channel_code, case when a.settings->>'source' = 'medusa' then 'Tienda Medusa · ' || coalesce(nullif(a.settings->>'storeName', ''), a.display_name) else ch.name end as channel_name,
       a.display_name as channel_account_name
     from orders o
     join order_channel_accounts a on a.id=o.channel_account_id
     join order_channels ch on ch.id=a.channel_id
     where o.id=$1`,
    [id],
  );
  const existing = current.rows[0];
  if (!existing) return null;

  const patch = {
    paymentMethod,
    paidAt: new Date().toISOString(),
  };
  if (receivedBy) patch.receivedBy = receivedBy;
  if (paidTo) patch.paidTo = paidTo;
  if (paymentProof) patch.paymentProof = paymentProof;

  const updated = await target.query(
    `update orders
     set payment_status=$2,
         metadata=coalesce(metadata, '{}'::jsonb) || $3::jsonb,
         updated_at=now()
     where id=$1
     returning *`,
    [id, paymentStatus, JSON.stringify(patch)],
  );
  const persisted = updated.rows[0];
  if (!persisted) return null;

  await target.query(
    `insert into order_events (
       order_id, event_type, source, actor_user_id, idempotency_key,
       previous_values, new_values, payload
     ) values ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [
      id,
      'order.payment_recorded',
      'user',
      optionalText(input.actorUserId, 300),
      `order.payment_recorded:${id}:${persisted.updated_at}`,
      JSON.stringify({ paymentStatus: existing.payment_status }),
      JSON.stringify({ paymentStatus, paymentMethod }),
      JSON.stringify({ paymentMethod, receivedBy: receivedBy || null, paidTo: paidTo || null }),
    ],
  );

  return normalizeOrderRow({
    ...persisted,
    channel_code: existing.channel_code,
    channel_name: existing.channel_name,
    channel_account_name: existing.channel_account_name,
  });
}

/** Actualiza la comisión fija de una sola línea, conservando el valor del catálogo. */
export async function updateOrderItemCommission(orderId, itemId, input = {}, db) {
  const target = db || (await loadCore()).pool;
  const id = positiveInt(orderId, 'orderId');
  const lineId = positiveInt(itemId, 'itemId');
  const value = nullableNumber(input.commissionAmount, 'commissionAmount');
  if (value == null || value < 0) throw new Error('La comisión debe ser un monto mayor o igual a cero.');
  const result = await target.query(
    `update order_items set commission_amount=$3, commission_overridden=true, updated_at=now()
     where id=$1 and order_id=$2 returning id`,
    [lineId, id, roundMoney(value)],
  );
  if (!result.rowCount) throw new Error('Producto no encontrado en este pedido.');
  await target.query(
    `insert into order_events (order_id, event_type, source, actor_user_id,
       previous_values, new_values, payload)
     values ($1, 'order.item_commission_updated', 'user', $2, $3::jsonb, $4::jsonb, $5::jsonb)`,
    [id, optionalText(input.actorUserId, 300), JSON.stringify({ itemId: lineId }),
      JSON.stringify({ itemId: lineId, commissionAmount: roundMoney(value) }),
      JSON.stringify({ itemId: lineId, commissionAmount: roundMoney(value) })],
  );
  return getOrder(id, target);
}

const MANUAL_EDIT_CUSTOMER_KEYS = ['name', 'phone', 'documentType', 'documentNumber', 'legalName'];
const MANUAL_EDIT_SHIPPING_TEXT_KEYS = ['address', 'district', 'reference'];
const MANUAL_EDIT_DELIVERY_TYPES = ['envio', 'recojo'];

/** Copia los campos de texto editables sobre el objeto actual; vacío borra la clave. */
function mergedTextObject(current, patch, keys, max = 300) {
  const next = { ...jsonObject(current) };
  for (const key of keys) {
    if (!(key in patch)) continue;
    const raw = patch[key];
    const text = raw == null ? '' : String(raw).trim();
    if (text) next[key] = text.slice(0, max);
    else delete next[key];
  }
  return next;
}

function roundMoney(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.round((parsed + Number.EPSILON) * 100) / 100 : 0;
}

function manualDeliveryDateIso(value) {
  const dateKey = String(value || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) throw new Error('Fecha de entrega inválida.');
  const parsed = new Date(`${dateKey}T12:00:00-05:00`);
  if (Number.isNaN(parsed.getTime())) throw new Error('Fecha de entrega inválida.');
  return parsed.toISOString();
}

/**
 * Corrige una venta manual ya registrada: cliente, entrega, fecha y líneas.
 * Solo aplica a pedidos del canal manual y no toca el comprobante emitido.
 */
export async function updateManualOrder(orderId, input = {}, db) {
  if (db) return updateManualOrderWithDb(orderId, input, db);
  const { pool } = await loadCore();
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query('select pg_advisory_xact_lock(hashtext($1), $2::int)', [DINSIDES_ORDER_LOCK, positiveInt(orderId, 'orderId')]);
    const result = await updateManualOrderWithDb(orderId, input, client);
    await client.query('commit');
    return result;
  } catch (error) {
    await client.query('rollback').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function updateManualOrderWithDb(orderId, input, db) {
  const id = positiveInt(orderId, 'orderId');
  const currentResult = await db.query(
    `select o.*, ch.code as channel_code, case when a.settings->>'source' = 'medusa' then 'Tienda Medusa · ' || coalesce(nullif(a.settings->>'storeName', ''), a.display_name) else ch.name end as channel_name,
       a.display_name as channel_account_name
     from orders o
     join order_channel_accounts a on a.id=o.channel_account_id
     join order_channels ch on ch.id=a.channel_id
     where o.id=$1
     for update`,
    [id],
  );
  const existing = currentResult.rows[0];
  if (!existing) throw new Error('Pedido no encontrado.');
  if (existing.channel_code !== 'manual') {
    throw new Error('Solo se pueden editar ventas manuales.');
  }
  if (
    existing.order_status === 'cancelled'
    || existing.fulfillment_status === 'cancelled'
    || existing.fulfillment_status === 'returned'
  ) {
    throw new Error('No se puede editar un pedido anulado o devuelto.');
  }

  if (hasOpenShipment(existing)) {
    throw Object.assign(new Error('El envío Dinsides ya se creó. Anúlalo para editar la venta.'), { status: 409 });
  }

  const customerPatch = jsonObject(input.customer);
  const shippingPatch = jsonObject(input.shipping);
  const nextCustomer = mergedTextObject(existing.customer, customerPatch, MANUAL_EDIT_CUSTOMER_KEYS);
  const nextShipping = mergedTextObject(existing.shipping, shippingPatch, MANUAL_EDIT_SHIPPING_TEXT_KEYS);
  const nextMetadata = { ...jsonObject(existing.metadata) };

  if ('type' in shippingPatch) {
    nextShipping.type = enumValue(shippingPatch.type, MANUAL_EDIT_DELIVERY_TYPES, 'shipping.type');
    if (nextShipping.type === 'recojo') delete nextShipping.carrier;
  }
  if ('carrier' in shippingPatch) {
    const carrier = String(shippingPatch.carrier || '').trim().toLowerCase();
    if (carrier) nextShipping.carrier = carrier;
    else delete nextShipping.carrier;
  }
  assertManualEnvioCarrier(nextShipping, 'manual');
  if (nextShipping.carrier === 'dinsides') {
    if ('name' in customerPatch && nextCustomer.name !== existing.customer?.name) nextShipping.recipient = nextCustomer.name;
    if ('phone' in customerPatch && nextCustomer.phone !== existing.customer?.phone) nextShipping.phone = nextCustomer.phone;
    if (nextShipping.address !== existing.shipping?.address || nextShipping.district !== existing.shipping?.district) {
      delete nextShipping.lat;
      delete nextShipping.lng;
      delete nextShipping.location;
    }
  }

  let promisedShippingAt = null;
  if (input.deliveryDate !== undefined && input.deliveryDate !== null && input.deliveryDate !== '') {
    const iso = manualDeliveryDateIso(input.deliveryDate);
    promisedShippingAt = iso;
    nextMetadata.deliveryDate = String(input.deliveryDate).trim();
    nextMetadata.shippingCarrier = nextShipping.type === 'envio' ? (nextShipping.carrier || '') : '';
  }

  let subtotal = existing.subtotal == null ? null : Number(existing.subtotal);
  let total = existing.total == null ? null : Number(existing.total);
  const previousShippingAmount = existing.shipping_amount == null ? 0 : Number(existing.shipping_amount);
  const editedShippingAmount = nullableNumber(input.shippingAmount, 'shippingAmount');
  if (editedShippingAmount != null) {
    if (editedShippingAmount < 0) throw new Error('El costo de envío no puede ser negativo.');
    if (nextShipping.type !== 'envio') throw new Error('Solo un envío puede tener costo de envío.');
  }
  const shippingAmount = editedShippingAmount == null ? previousShippingAmount : roundMoney(editedShippingAmount);
  if (shippingAmount !== previousShippingAmount) {
    if (total != null) total = roundMoney(total - previousShippingAmount + shippingAmount);
    // El precio ya no sale de la zona: su desglose dejaría de cuadrar con lo cobrado.
    delete nextShipping.districtAmount;
    delete nextShipping.distanceAmount;
    delete nextShipping.priceZone;
  }
  const items = Array.isArray(input.items) ? input.items : null;
  if (items) {
    if (!items.length) throw new Error('La venta necesita al menos un producto.');
    const rows = (await db.query(
      `select id, quantity, unit_price from order_items where order_id=$1 for update`,
      [id],
    )).rows;
    const byId = new Map(rows.map((row) => [Number(row.id), row]));
    for (const raw of items) {
      const itemId = positiveInt(raw?.id, 'item.id');
      const row = byId.get(itemId);
      if (!row) throw new Error('Una línea del pedido no pertenece a esta venta.');
      const quantity = nullableNumber(raw?.quantity, 'quantity');
      if (quantity == null || quantity <= 0) throw new Error('La cantidad debe ser mayor a cero.');
      const currentPrice = row.unit_price == null ? null : Number(row.unit_price);
      const unitPrice = raw?.unitPrice === undefined
        ? currentPrice
        : nullableNumber(raw.unitPrice, 'unitPrice');
      if (unitPrice == null || unitPrice < 0) throw new Error('El precio no puede ser negativo.');
      await db.query(
        `update order_items
           set quantity=$2, unit_price=$3, total=round($2::numeric * $3::numeric, 2), updated_at=now()
         where id=$1 and order_id=$4`,
        [itemId, quantity, unitPrice, id],
      );
    }
    const sum = (await db.query(
      `select coalesce(sum(unit_price * quantity), 0) as subtotal from order_items where order_id=$1`,
      [id],
    )).rows[0];
    subtotal = roundMoney(sum?.subtotal);
    total = roundMoney(subtotal + shippingAmount);
  }

  if (!nextMetadata.dinsides || existing.shipping?.carrier !== nextShipping.carrier || existing.shipping?.type !== nextShipping.type) {
    // Un alta sin respuesta pudo crear el envío: su marca sobrevive aunque cambie el reparto.
    const altaSinConfirmar = nextMetadata.dinsidesAuto?.altaSinConfirmar;
    const schedule = manualDinsidesSchedule(nextShipping, nextMetadata.dinsidesAuto?.programadoPara && nextMetadata.dinsidesAuto);
    if (schedule || altaSinConfirmar) nextMetadata.dinsidesAuto = { ...schedule, ...(altaSinConfirmar ? { altaSinConfirmar } : {}) };
    else delete nextMetadata.dinsidesAuto;
  }
  if (nextMetadata.collectOnDelivery?.carrier === 'dinsides') {
    if (nextShipping.carrier === 'dinsides') nextMetadata.collectOnDelivery = { ...nextMetadata.collectOnDelivery, amount: total };
    else delete nextMetadata.collectOnDelivery;
  }

  const updated = await db.query(
    `update orders set
       customer=$2::jsonb,
       shipping=$3::jsonb,
       metadata=$4::jsonb,
       subtotal=coalesce($5, subtotal),
       total=coalesce($6, total),
       promised_shipping_at=coalesce($7::timestamptz, promised_shipping_at),
       shipping_amount=coalesce($8, shipping_amount),
       updated_at=now()
     where id=$1
     returning *`,
    [
      id,
      JSON.stringify(nextCustomer),
      JSON.stringify(nextShipping),
      JSON.stringify(nextMetadata),
      subtotal,
      total,
      promisedShippingAt,
      editedShippingAmount == null ? null : shippingAmount,
    ],
  );
  const persisted = updated.rows[0];

  if (items) {
    const account = await accountWithChannel(db, existing.channel_account_id);
    const upsertedItems = (await db.query(
      `select id, external_item_id, sku, provider_sku, quantity, product_id, listing_id,
         main_sku, stock_state, stock_applied_quantity, stock_revision, provider_status
       from order_items
       where order_id=$1 and stock_state <> 'reversed'
       for update`,
      [id],
    )).rows;
    await stockPhase({
      db,
      persisted,
      existing,
      account,
      upsertedItems,
      source: 'manual',
      actorUserId: optionalText(input.actorUserId, 300),
    });
  }

  const changes = changeSet(existing, persisted);
  await db.query(
    `insert into order_events (
       order_id, event_type, source, actor_user_id, idempotency_key,
       previous_values, new_values, payload
     ) values ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [
      id,
      'order.updated',
      'manual',
      optionalText(input.actorUserId, 300),
      // `updated_at` como texto solo llega al segundo: dos ediciones seguidas chocaban en la clave única.
      `order.manual_edit:${id}:${randomUUID()}`,
      JSON.stringify(changes.before),
      JSON.stringify(changes.after),
      JSON.stringify({ reason: 'manual_edit' }),
    ],
  );

  return normalizeOrderRow({
    ...persisted,
    channel_code: existing.channel_code,
    channel_name: existing.channel_name,
    channel_account_name: existing.channel_account_name,
  });
}

export const OWN_STORE_CHANNELS = ['manual', 'external'];

export function isOwnStoreChannel(code) {
  return OWN_STORE_CHANNELS.includes(String(code || '').trim().toLowerCase());
}

async function inOrderTransaction(db, work) {
  if (db) return work(db);
  const { pool } = await loadCore();
  const client = await pool.connect();
  try {
    await client.query('begin');
    const result = await work(client);
    await client.query('commit');
    return result;
  } catch (error) {
    await client.query('rollback').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export async function cancelManualOrder(orderId, input = {}, db) {
  return inOrderTransaction(db, (client) => cancelOwnStoreOrderWithDb(orderId, input, client, {
    channels: ['manual'],
    source: 'manual',
    idempotencyKey: `order.manual_cancel:${positiveInt(orderId, 'orderId')}`,
    payload: { reason: 'manual_cancel' },
    ownerUserId: input.ownerUserId,
  }));
}

/**
 * Lo que un vendedor no cancela por su cuenta, aunque la venta sea suya: el
 * paquete ya salió, hay dinero cobrado o un comprobante. Lo resuelve un operador.
 */
async function assertSalespersonCanCancel(order, db) {
  const shipment = order.metadata?.dinsides;
  if (['shipped', 'delivered'].includes(order.fulfillment_status)
    || (shipment?.codigo && !['registrado', 'anulado'].includes(shipment.estado))) {
    throw new Error('El paquete ya está con el courier. Pide a un operador que cancele la venta.');
  }
  if (order.payment_status !== 'pending') {
    throw new Error('La venta ya tiene un pago registrado. Pide a un operador que la cancele.');
  }
  const documents = await listOrderDocuments({
    id: Number(order.id),
    companyId: order.company_id,
    externalOrderNumber: order.external_order_number,
  }, db);
  if (['issued', 'accepted', 'rejected'].includes(order.document_status)
    || documents.some((doc) => doc.kind !== 'credit_note' && !['REEMPLAZADO', 'ANULADO'].includes(doc.status))) {
    throw new Error('La venta ya tiene un comprobante. Pide a un operador que la cancele.');
  }
}

/**
 * Cancela un Pedido de canal propio (tienda) y reintegra su stock. La tienda
 * externa (canal `external`) cancela por la API; nunca después de despachar.
 */
export async function cancelExternalStoreOrder(orderId, input = {}, db) {
  return inOrderTransaction(db, (client) => cancelOwnStoreOrderWithDb(orderId, input, client, {
    channels: ['external'],
    source: 'api',
    rejectShipped: true,
    idempotencyKey: `order.store_cancel:${positiveInt(orderId, 'orderId')}`,
    payload: { reason: optionalText(input.reason, 100) || 'other', note: optionalText(input.note, 1000) },
  }));
}

export class OrderAlreadyShippedError extends Error {
  constructor() {
    super('El pedido ya salió del almacén; no se puede cancelar.');
    this.name = 'OrderAlreadyShippedError';
    this.code = 'order_already_shipped';
  }
}

async function cancelOwnStoreOrderWithDb(orderId, input, db, options) {
  const id = positiveInt(orderId, 'orderId');
  const existing = (await db.query(
    `select o.*, ch.code as channel_code, case when a.settings->>'source' = 'medusa' then 'Tienda Medusa · ' || coalesce(nullif(a.settings->>'storeName', ''), a.display_name) else ch.name end as channel_name,
       a.display_name as channel_account_name, a.settings->>'source' as channel_account_source
     from orders o
     join order_channel_accounts a on a.id=o.channel_account_id
     join order_channels ch on ch.id=a.channel_id
     where o.id=$1 for update of o`,
    [id],
  )).rows[0];
  if (!existing) return null;
  // Una venta ajena no existe para el vendedor.
  if (options.ownerUserId && existing.created_by !== options.ownerUserId) return null;
  if (!options.channels.includes(existing.channel_code)) {
    // Tienda Medusa: la cancelación y el reembolso son de la tienda; llegan con la lectura de pedidos.
    if (existing.channel_account_source === 'medusa') throw new Error('Cancela y reembolsa en la tienda.');
    throw new Error('Solo se pueden cancelar pedidos de tienda.');
  }
  if (existing.order_status === 'cancelled' || existing.fulfillment_status === 'cancelled') {
    return normalizeOrderRow(existing);
  }
  if (options.rejectShipped && ['shipped', 'delivered'].includes(existing.fulfillment_status)) {
    throw new OrderAlreadyShippedError();
  }
  if (existing.order_status === 'failed' || ['returned', 'failed'].includes(existing.fulfillment_status)) {
    throw new Error('No se puede cancelar un pedido devuelto o fallido.');
  }
  if (options.ownerUserId) await assertSalespersonCanCancel(existing, db);
  const persisted = (await db.query(
    `update orders set order_status='cancelled', fulfillment_status='cancelled',
       cancelled_at=coalesce(cancelled_at, now()), updated_at=now()
     where id=$1 returning *`,
    [id],
  )).rows[0];
  const actorUserId = optionalText(input.actorUserId, 300);
  await stockPhase({
    db, persisted, existing,
    account: await accountWithChannel(db, existing.channel_account_id),
    source: options.source, actorUserId,
  });
  const changes = changeSet(existing, persisted);
  await db.query(
    `insert into order_events (
       order_id, event_type, source, actor_user_id, idempotency_key,
       previous_values, new_values, payload
     ) values ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [id, 'order.cancelled', options.source, actorUserId, options.idempotencyKey,
      JSON.stringify(changes.before), JSON.stringify(changes.after),
      JSON.stringify(options.payload || {})],
  );
  return normalizeOrderRow({
    ...persisted, channel_code: existing.channel_code,
    channel_name: existing.channel_name, channel_account_name: existing.channel_account_name,
  });
}

export async function updateOrderDate(orderId, input = {}, db) {
  const target = db || (await loadCore()).pool;
  const id = positiveInt(orderId, 'orderId');
  const orderedAt = orderDateTimestamp(input.orderDate);
  const result = await target.query(
    `with previous as (
       select id, coalesce(ordered_at, created_at) as ordered_at from orders where id=$1 for update
     ), updated as (
       update orders o set ordered_at=$2::timestamptz,
         metadata=coalesce(o.metadata, '{}'::jsonb) || jsonb_build_object('orderDateOverride', $2::text),
         updated_at=now()
       from previous p where o.id=p.id
       returning o.id, p.ordered_at as previous_date, o.ordered_at as next_date, o.updated_at
     )
     insert into order_events (order_id, event_type, source, actor_user_id, idempotency_key,
       previous_values, new_values, payload)
     select id, 'order.date_changed', 'user', $3,
       'order.date_changed:' || id || ':' || updated_at,
       jsonb_build_object('orderedAt', previous_date), jsonb_build_object('orderedAt', next_date),
       jsonb_build_object('dateConfirmed', true, 'dateFinalConfirmed', true)
     from updated returning order_id`,
    [id, orderedAt, optionalText(input.actorUserId, 300)],
  );
  return result.rows.length ? getOrder(id, target) : null;
}
