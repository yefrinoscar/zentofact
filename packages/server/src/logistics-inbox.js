import { PDFDocument } from 'pdf-lib';
import { RipleyApiClient } from '@zentofact/ripley-api';
import { composeA4ShippingLabelSheet } from './shipping-label-sheet.js';
import { buildManualLabelSheet, shalomLabelData } from './manual-shipping-label.js';
import { createLogId } from './error-log.js';
import { MARKETPLACE_RAW_IMAGE_SQL, marketplaceItemImageUrl } from './catalog/item-image.js';
import { enqueueStockJob } from './catalog/stock-jobs.js';
import { shouldListenStockOrder } from './catalog/stock-commitment.js';
import { closeStaleMarketplaceFulfillment } from './close-stale-marketplace-orders.js';
import { enqueueRipleyStockJob, remapPersistedRipleyReadyOrders } from './order-adapters/ripley.js';
import { isRipleySyncEnabled } from './system-config.js';
import { providerFetch } from './provider-request.js';
import { ripleyApiUrl } from './ripley-api-url.js';
import { STORE_BRAND_SQL, isStoreBrandCode } from './store-brand.js';
import { suggestStoreCourier } from './shipping-courier.js';
import { DINSIDES_CARRIER, hasOpenShipment } from './dinsides/shipment.js';

const STAGES = new Set(['pending', 'ready', 'shipped']);
const CHANNELS = new Set(['falabella', 'ripley', 'mercado_libre', 'manual']);
// Filtros de tienda web (limbo.pe, reset.pe): canal external separado por marca.
const FILTER_CHANNELS = new Set([...CHANNELS, 'limbo', 'reset']);
// «Tienda» en el filtro: ventas manuales y pedidos web que no son de una marca conocida.
const TIENDA_FILTER_SQL = `(ch.code = 'manual' or (ch.code = 'external' and ${STORE_BRAND_SQL} is null))`;
// Canales propios de la tienda: venta manual y pedidos de la tienda web (API).
// En la bandeja se muestran juntos como "Tienda".
export const OWN_STORE_CHANNELS = ['manual', 'external'];
const OWN_STORE_SQL = `ch.code in ('manual', 'external')`;
const WEB_DELIVERY_LABEL_SQL = `(
  ch.code = 'external'
  and coalesce(o.shipping->>'type', o.metadata->>'delivery') = 'envio'
  and o.order_status <> 'cancelled'
  and o.fulfillment_status in ('pending', 'preparing', 'ready_to_ship')
  and nullif(o.metadata->>'storeCancellationHoldAt', '') is null
)`;
const SHIPPED_WINDOW_SQL = `(
  (ch.code = 'external' and a.settings->>'integration' = 'true' and o.fulfillment_status = 'shipped')
  or coalesce(o.updated_at, o.ordered_at, o.created_at) >= now() - interval '7 days'
)`;

export function isOwnStoreChannel(code) {
  return OWN_STORE_CHANNELS.includes(String(code || '').trim().toLowerCase());
}
const URGENCIES = new Set(['overdue', 'today', 'tomorrow', 'later']);
const LIMA = 'America/Lima';
const OPEN_STATUSES = new Set(['pending', 'preparing', 'ready_to_ship', 'shipped', 'delivered']);
const MAX_PRINT = 300;

let corePromise;
function loadCore() {
  corePromise ||= import('@zentofact/core');
  return corePromise;
}

function positiveInt(value, fallback, max) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) return fallback;
  return Math.min(parsed, max);
}

export function logisticsStage(fulfillmentStatus) {
  const status = String(fulfillmentStatus || '').trim().toLowerCase();
  if (status === 'pending' || status === 'preparing') return 'pending';
  if (status === 'ready_to_ship') return 'ready';
  if (status === 'shipped' || status === 'delivered') return 'shipped';
  return 'other';
}

export function parseLogisticsInboxFilters(input = {}) {
  const companyId = input.companyId === undefined || input.companyId === null || input.companyId === ''
    ? null
    : positiveInt(input.companyId, null, Number.MAX_SAFE_INTEGER);
  if (input.companyId !== undefined && input.companyId !== null && input.companyId !== '' && !companyId) {
    throw new Error('Tienda inválida.');
  }

  const stage = String(input.stage || 'pending').trim().toLowerCase();
  if (!STAGES.has(stage)) throw new Error('Etapa de pedido inválida.');

  const channelCode = String(input.channelCode || '').trim().toLowerCase();
  if (channelCode && !FILTER_CHANNELS.has(channelCode)) throw new Error('Canal inválido.');

  const urgency = String(input.urgency || '').trim().toLowerCase();
  if (urgency && !URGENCIES.has(urgency)) throw new Error('Prioridad inválida.');

  return {
    companyId,
    stage,
    channelCode: channelCode || null,
    urgency: urgency || null,
    deadline: parseDeadlineDate(input.deadline),
    search: String(input.search || '').trim().slice(0, 120),
    limit: positiveInt(input.limit, 80, 300),
    offset: Math.max(Number.isInteger(Number(input.offset)) ? Number(input.offset) : 0, 0),
  };
}

// Clave del filtro de plazo para pedidos propios sin fecha prometida.
export const UNDATED_DEADLINE_KEY = 'sin-plazo';

function parseDeadlineDate(value) {
  const text = String(value || '').trim();
  if (!text) return null;
  if (text === UNDATED_DEADLINE_KEY) return text;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw new Error('Fecha inválida.');
  const [year, month, day] = text.split('-').map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (parsed.getUTCFullYear() !== year || parsed.getUTCMonth() !== month - 1 || parsed.getUTCDate() !== day) {
    throw new Error('Fecha inválida.');
  }
  return text;
}

function fulfillmentFilter(stage) {
  if (stage === 'pending') return ['pending', 'preparing'];
  if (stage === 'ready') return ['ready_to_ship'];
  return ['shipped', 'delivered'];
}

function itemImage(row) {
  return marketplaceItemImageUrl(row.raw_data || {}, {
    imageUrl: row.image_url,
    metaImageUrl: row.metadata?.imageUrl,
  });
}

function normalizeItem(row) {
  const mainSku = String(row.main_sku || '').trim() || null;
  return {
    id: Number(row.id),
    sku: mainSku || row.sku || row.provider_sku || null,
    mainSku,
    providerSku: row.provider_sku || null,
    shopSku: row.shop_sku || null,
    description: row.description || row.product_name || 'Producto',
    quantity: Number(row.quantity) || 1,
    imageUrl: itemImage(row),
    shippingType: row.shipping_type || null,
  };
}

// Registro de impresión: la bandeja propia manda; las etiquetas Falabella
// impresas desde /pedidos cuentan como respaldo.
function normalizeLabelPrint(row) {
  if (row.label_print && typeof row.label_print === 'object' && row.label_print.print_count != null) {
    return {
      printCount: Number(row.label_print.print_count) || 0,
      lastPrintedAt: row.label_print.last_printed_at || null,
    };
  }
  const prints = Array.isArray(row.label_prints) ? row.label_prints : [];
  if (!prints.length) return null;
  return {
    printCount: prints.reduce((total, print) => total + (Number(print.printCount) || 0), 0),
    lastPrintedAt: prints
      .map((print) => print.lastPrintedAt)
      .filter(Boolean)
      .sort()
      .pop() || null,
  };
}

export function urgencyForDeadline(value, now = new Date()) {
  if (!value) return 'later';
  const deadline = new Date(value);
  if (Number.isNaN(deadline.getTime())) return 'later';
  const dayOf = (date) => new Intl.DateTimeFormat('en-CA', { timeZone: LIMA, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
  const deadlineDay = dayOf(deadline);
  const today = dayOf(now);
  if (deadlineDay < today) return 'overdue';
  if (deadlineDay === today) return 'today';
  if (deadlineDay === dayOf(new Date(now.getTime() + 24 * 60 * 60 * 1000))) return 'tomorrow';
  return 'later';
}

// Los marketplaces mandan una línea por unidad; el operador quiere ver
// "Bastón x6", no seis filas iguales.
export function groupLogisticsItems(items) {
  const groups = new Map();
  for (const item of items) {
    const key = String(item.mainSku || item.sku || item.description || item.id).trim().toLowerCase();
    const existing = groups.get(key);
    if (existing) {
      existing.quantity += item.quantity;
      existing.lineCount += 1;
      if (!existing.imageUrl && item.imageUrl) existing.imageUrl = item.imageUrl;
      if (!existing.shopSku && item.shopSku) existing.shopSku = item.shopSku;
      if (!existing.mainSku && item.mainSku) existing.mainSku = item.mainSku;
      continue;
    }
    groups.set(key, { ...item, lineCount: 1 });
  }
  return [...groups.values()];
}

function normalizeInboxOrder(row) {
  const items = groupLogisticsItems(Array.isArray(row.items) ? row.items.map(normalizeItem) : []);
  return {
    id: Number(row.id),
    companyId: row.company_id == null ? null : Number(row.company_id),
    companyName: row.company_name || 'Tienda',
    channelCode: row.channel_code,
    channelName: row.channel_name,
    channelAccountName: row.channel_account_name,
    storeBrand: row.store_brand || null,
    externalOrderId: row.external_order_id,
    externalOrderNumber: row.external_order_number,
    orderStatus: row.order_status,
    fulfillmentStatus: row.fulfillment_status,
    stage: logisticsStage(row.fulfillment_status),
    urgency: urgencyForDeadline(row.promised_shipping_at),
    providerStatus: row.provider_status,
    currency: row.currency || 'PEN',
    total: row.total == null ? null : Number(row.total),
    customer: row.customer || {},
    shipping: row.shipping || {},
    metadata: row.metadata || {},
    orderedAt: row.ordered_at,
    promisedShippingAt: row.promised_shipping_at,
    createdAt: row.created_at,
    firstSeenAt: row.first_seen_at || row.created_at || null,
    updatedAt: row.updated_at,
    itemsCount: items.reduce((total, item) => total + item.quantity, 0),
    items,
    warehouseAddress: String(row.warehouse_address || '').trim() || null,
    hasRipleySvcCredentials: row.has_ripley_svc_credentials === true,
    labelPrints: Array.isArray(row.label_prints) ? row.label_prints : [],
    labelPrint: normalizeLabelPrint(row),
    courierSuggestion: row.channel_code === 'external'
      ? suggestStoreCourier({
        shipping: row.shipping || {},
        items,
        couriers: row.account_settings?.shippingCouriers,
      })
      : null,
  };
}

const LIMA_DEADLINE_DATE = `(o.promised_shipping_at at time zone '${LIMA}')::date`;
const LIMA_TODAY_DATE = `(now() at time zone '${LIMA}')::date`;

const URGENCY_SQL = {
  overdue: `o.promised_shipping_at is not null and ${LIMA_DEADLINE_DATE} < ${LIMA_TODAY_DATE}`,
  today: `o.promised_shipping_at is not null and ${LIMA_DEADLINE_DATE} = ${LIMA_TODAY_DATE}`,
  tomorrow: `o.promised_shipping_at is not null and ${LIMA_DEADLINE_DATE} = ${LIMA_TODAY_DATE} + 1`,
  later: `o.promised_shipping_at is not null and ${LIMA_DEADLINE_DATE} > ${LIMA_TODAY_DATE} + 1`,
};

const DATED_UPCOMING_SQL = `o.promised_shipping_at is not null and ${LIMA_DEADLINE_DATE} >= ${LIMA_TODAY_DATE}`;
const MANUAL_UNDATED_SQL = `${OWN_STORE_SQL} and o.promised_shipping_at is null`;
const WORKING_QUEUE_SQL = `((${DATED_UPCOMING_SQL}) or (${MANUAL_UNDATED_SQL}))`;
const LATER_OR_UNDATED_SQL = `((${URGENCY_SQL.later}) or (${MANUAL_UNDATED_SQL}))`;
const CLOSED_CHANNEL_STATUS_SQL = `'(^|\\|)(shipped|delivered|canceled|cancelled|returned|failed)(\\||$)'`;
const MARKETPLACE_ALREADY_SENT_SQL = `(
  lower(coalesce(o.provider_status, '')) ~ ${CLOSED_CHANNEL_STATUS_SQL}
  or (
    ch.code = 'falabella'
    and exists (
      select 1 from falabella_orders fo
      where fo.company_id = o.company_id
        and fo.order_id = o.external_order_id
        and lower(coalesce(fo.status, '')) ~ ${CLOSED_CHANNEL_STATUS_SQL}
    )
  )
  or (
    ch.code = 'ripley'
    and lower(replace(coalesce(o.provider_status, ''), '-', '_'))
      ~ '(^|\\|)(shipped|delivered|to_collect|collected|closed|received|canceled|cancelled|returned)(\\||$)'
  )
)`;
const OPEN_UNSENT_SQL = `o.fulfillment_status in ('pending', 'preparing', 'ready_to_ship') and not (${MARKETPLACE_ALREADY_SENT_SQL})`;

export async function countOpenOverdueOrders(db) {
  const target = db || (await loadCore()).pool;
  const result = await target.query(
    `select count(*)::int as count,
            min(o.promised_shipping_at) as oldest_at
     from orders o
     join order_channel_accounts a on a.id=o.channel_account_id
     join order_channels ch on ch.id=a.channel_id
     where o.order_status not in ('cancelled', 'failed')
       and o.fulfillment_status not in ('cancelled', 'returned', 'failed')
       and ${OPEN_UNSENT_SQL}
       and ${URGENCY_SQL.overdue}`,
  );
  const row = result.rows[0] || {};
  return {
    count: Number(row.count || 0),
    oldestAt: row.oldest_at || null,
  };
}

function whereClause(filters, values, { forStage, ignoreDeadline } = {}) {
  const where = [
    `o.order_status not in ('cancelled', 'failed')`,
    `o.fulfillment_status not in ('cancelled', 'returned', 'failed')`,
  ];
  if (filters.companyId) {
    values.push(filters.companyId);
    where.push(`o.company_id=$${values.length}`);
  }
  if (filters.channelCode === 'manual') {
    where.push(TIENDA_FILTER_SQL);
  } else if (isStoreBrandCode(filters.channelCode)) {
    values.push(filters.channelCode);
    where.push(`${STORE_BRAND_SQL}=$${values.length}`);
  } else if (filters.channelCode) {
    values.push(filters.channelCode);
    where.push(`ch.code=$${values.length}`);
  }
  if (filters.ripleyEnabled === false) {
    where.push(`ch.code <> 'ripley'`);
  }
  if (filters.search) {
    values.push(filters.search);
    where.push(`(
      o.external_order_id ilike '%' || $${values.length} || '%'
      or o.external_order_number ilike '%' || $${values.length} || '%'
      or coalesce(o.customer->>'name', '') ilike '%' || $${values.length} || '%'
      or coalesce(o.customer->>'phone', '') ilike '%' || $${values.length} || '%'
      or exists (
        select 1 from order_items oi
        where oi.order_id=o.id
          and (
            coalesce(oi.sku, '') ilike '%' || $${values.length} || '%'
            or coalesce(oi.main_sku, '') ilike '%' || $${values.length} || '%'
            or coalesce(oi.description, '') ilike '%' || $${values.length} || '%'
          )
      )
    )`);
  }
  if (forStage) {
    values.push(fulfillmentFilter(forStage));
    where.push(`o.fulfillment_status = any($${values.length}::text[])`);
    if (forStage === 'shipped') {
      where.push(SHIPPED_WINDOW_SQL);
    } else {
      where.push(`not (${MARKETPLACE_ALREADY_SENT_SQL})`);
      if (ignoreDeadline) {
        where.push(WORKING_QUEUE_SQL);
      } else if (filters.urgency === 'overdue') {
        where.push(`(${URGENCY_SQL.overdue})`);
      } else if (filters.deadline === UNDATED_DEADLINE_KEY) {
        where.push(`(${MANUAL_UNDATED_SQL})`);
      } else if (filters.deadline) {
        values.push(filters.deadline);
        where.push(`(o.promised_shipping_at at time zone '${LIMA}')::date = $${values.length}::date`);
      } else if (filters.urgency) {
        where.push(`(${URGENCY_SQL[filters.urgency]})`);
      } else {
        where.push(WORKING_QUEUE_SQL);
      }
    }
  }
  return where;
}

const ITEMS_SQL = `coalesce((
  select jsonb_agg(jsonb_build_object(
    'id', oi.id,
    'sku', nullif(trim(coalesce(p.main_sku, psku_exact.main_sku, psku_alias.main_sku, oi.main_sku, oi.sku, oi.provider_sku, '')), ''),
    'main_sku', nullif(trim(coalesce(p.main_sku, psku_exact.main_sku, psku_alias.main_sku, oi.main_sku, '')), ''),
    'provider_sku', oi.provider_sku,
    'shop_sku', coalesce(
      nullif(trim(listing.shop_sku), ''),
      nullif(trim(oi.raw_data->>'ShopSku'), ''),
      nullif(trim(oi.raw_data->>'ShopSKU'), '')
    ),
    'description', oi.description,
    'product_name', p.name,
    'shipping_type', coalesce(p.shipping_type, psku_exact.shipping_type, psku_alias.shipping_type),
    'quantity', oi.quantity,
    'image_url', coalesce(
      nullif(p.image_url, ''),
      nullif(psku_exact.image_url, ''),
      nullif(psku_alias.image_url, ''),
      nullif(listing.metadata->'images'->>0, ''),
      nullif(listing.metadata->'images'->0->>'Url', ''),
      nullif(listing.metadata->'images'->0->>'url', ''),
      nullif(listing.metadata->>'imageUrl', ''),
      ${MARKETPLACE_RAW_IMAGE_SQL}
    ),
    'raw_data', oi.raw_data,
    'metadata', oi.metadata
  ) order by oi.id)
  from order_items oi
  left join products p on p.id=oi.product_id
  left join products psku_exact
    on psku_exact.main_sku = coalesce(nullif(oi.main_sku, ''), nullif(oi.sku, ''))
  left join lateral (
    -- Las tiendas web (limbo.pe) a veces mandan el código anterior del
    -- producto; el catálogo guarda esos alias en attributes.excel_codes.
    select alias.main_sku, alias.image_url, alias.shipping_type
    from products alias
    where oi.product_id is null
      and psku_exact.id is null
      and nullif(trim(coalesce(oi.main_sku, oi.sku, '')), '') is not null
      and exists (
        select 1
        from jsonb_array_elements_text(coalesce(alias.attributes->'excel_codes', '[]'::jsonb)) excel_code
        where upper(trim(excel_code)) = upper(trim(coalesce(nullif(oi.main_sku, ''), oi.sku)))
      )
    order by alias.id
    limit 1
  ) psku_alias on true
  left join product_listings listing on listing.id = oi.listing_id
  where oi.order_id=o.id
), '[]'::jsonb) as items`;

const LABEL_PRINT_SQL = `(
  select jsonb_build_object(
    'print_count', lp.print_count,
    'last_printed_at', lp.last_printed_at
  )
  from logistics_label_prints lp
  where lp.order_id=o.id
) as label_print`;

const LABEL_PRINT_COUNT_SQL = `coalesce(
  (select lp.print_count from logistics_label_prints lp where lp.order_id = o.id),
  (
    select sum(prints.print_count)::int
    from falabella_label_prints prints
    where prints.company_id = o.company_id
      and prints.order_id = o.external_order_id
  ),
  0
)`;
const PRINTABLE_READY_SQL = `(
  ch.code = 'manual'
  or ${WEB_DELIVERY_LABEL_SQL}
  or (ch.code = 'falabella' and o.company_id is not null)
  or (
    ch.code = 'mercado_libre'
    and o.company_id is not null
    and nullif(trim(o.metadata->>'shippingId'), '') is not null
    and lower(coalesce(o.metadata->>'shippingMode', '')) = 'me2'
    and lower(coalesce(o.metadata->>'logisticType', '')) in ('cross_docking', 'drop_off', 'xd_drop_off', 'self_service')
    and lower(coalesce(o.metadata->>'shippingSubstatus', '')) in ('ready_to_print', 'printed', 'ready_for_dropoff', 'ready_for_pickup')
  )
)`;

export async function listLogisticsInbox(filtersInput = {}, db, options = {}) {
  const filters = parseLogisticsInboxFilters(filtersInput);
  const target = db || (await loadCore()).pool;
  const ripleyEnabled = Object.hasOwn(options, 'ripleyEnabled')
    ? options.ripleyEnabled === true
    : await isRipleySyncEnabled(target);
  if (!ripleyEnabled) filters.ripleyEnabled = false;
  await closeStaleMarketplaceFulfillment(target);
  if (ripleyEnabled) await remapPersistedRipleyReadyOrders(target);

  const countValues = [];
  const countWhere = whereClause(filters, countValues);
  const countResult = await target.query(
    `select
       count(*) filter (where o.fulfillment_status in ('pending', 'preparing') and ${WORKING_QUEUE_SQL} and not (${MARKETPLACE_ALREADY_SENT_SQL}))::int as pending_count,
       count(*) filter (where o.fulfillment_status = 'ready_to_ship' and ${WORKING_QUEUE_SQL} and not (${MARKETPLACE_ALREADY_SENT_SQL}))::int as ready_count,
       count(*) filter (
         where o.fulfillment_status = 'ready_to_ship'
           and ${WORKING_QUEUE_SQL}
           and not (${MARKETPLACE_ALREADY_SENT_SQL})
           and ${PRINTABLE_READY_SQL}
           and ${LABEL_PRINT_COUNT_SQL} = 0
       )::int as ready_unprinted_count,
       count(*) filter (
         where o.fulfillment_status in ('shipped', 'delivered')
           and ${SHIPPED_WINDOW_SQL}
       )::int as shipped_count,
       count(*) filter (where ${OPEN_UNSENT_SQL} and ${URGENCY_SQL.overdue})::int as overdue_count,
       count(*) filter (where ${OPEN_UNSENT_SQL} and ${URGENCY_SQL.today})::int as today_count,
       count(*) filter (where ${OPEN_UNSENT_SQL} and ${URGENCY_SQL.tomorrow})::int as tomorrow_count,
       count(*) filter (where ${OPEN_UNSENT_SQL} and ${LATER_OR_UNDATED_SQL})::int as later_count
     from orders o
     join order_channel_accounts a on a.id=o.channel_account_id
     join order_channels ch on ch.id=a.channel_id
     left join companies c on c.id=o.company_id
     where ${countWhere.join(' and ')}`,
    countValues,
  );

  const listValues = [];
  const listWhere = whereClause(filters, listValues, { forStage: filters.stage });
  listValues.push(filters.limit, filters.offset);
  const listResult = await target.query(
    `select o.id, o.company_id, o.channel_account_id, o.external_order_id, o.external_order_number,
       o.order_status, o.fulfillment_status, o.provider_status, o.currency, o.total,
       o.customer, o.shipping, o.metadata, o.ordered_at, o.promised_shipping_at,
       o.created_at, o.updated_at, o.first_seen_at,
       ch.code as channel_code, case when a.settings->>'source' = 'medusa' then 'Tienda Medusa · ' || coalesce(nullif(a.settings->>'storeName', ''), a.display_name) else ch.name end as channel_name,
       a.display_name as channel_account_name,
       a.settings as account_settings,
       ${STORE_BRAND_SQL} as store_brand,
       coalesce(nullif(c.nombre_comercial, ''), nullif(c.nombre, ''), c.razon_social, 'Tienda') as company_name,
       nullif(trim(c.direccion), '') as warehouse_address,
       (nullif(trim(c.ripley_svc_username), '') is not null
         and nullif(trim(c.ripley_svc_password), '') is not null) as has_ripley_svc_credentials,
       ${ITEMS_SQL},
       coalesce((
         select jsonb_agg(jsonb_build_object(
           'labelIndex', prints.label_index,
           'printCount', prints.print_count,
           'lastPrintedAt', prints.last_printed_at
         ) order by prints.label_index)
         from falabella_label_prints prints
         where prints.company_id=o.company_id and prints.order_id=o.external_order_id
       ), '[]'::jsonb) as label_prints,
       ${LABEL_PRINT_SQL},
       count(*) over()::int as total_count
     from orders o
     join order_channel_accounts a on a.id=o.channel_account_id
     join order_channels ch on ch.id=a.channel_id
     left join companies c on c.id=o.company_id
     where ${listWhere.join(' and ')}
     order by
       coalesce(o.promised_shipping_at, o.ordered_at, o.created_at) asc,
       o.id asc
     limit $${listValues.length - 1} offset $${listValues.length}`,
    listValues,
  );

  const dateValues = [];
  const dateWhere = filters.stage === 'shipped'
    ? []
    : whereClause(filters, dateValues, { forStage: filters.stage, ignoreDeadline: true });
  const dateResult = filters.stage === 'shipped'
    ? { rows: [] }
    : await target.query(
      `select to_char((o.promised_shipping_at at time zone '${LIMA}')::date, 'YYYY-MM-DD') as date,
              count(*)::int as count
       from orders o
       join order_channel_accounts a on a.id=o.channel_account_id
       join order_channels ch on ch.id=a.channel_id
       left join companies c on c.id=o.company_id
       where ${dateWhere.join(' and ')}
       group by 1
       order by 1`,
      dateValues,
    );

  const counts = countResult.rows[0] || {};
  return {
    orders: listResult.rows.map(normalizeInboxOrder),
    channels: {
      falabella: true,
      ripley: ripleyEnabled,
      mercado_libre: true,
      limbo: true,
      reset: true,
      manual: true,
    },
    counts: {
      pending: Number(counts.pending_count || 0),
      ready: Number(counts.ready_count || 0),
      readyUnprinted: Number(counts.ready_unprinted_count || 0),
      shipped: Number(counts.shipped_count || 0),
      urgency: {
        overdue: Number(counts.overdue_count || 0),
        today: Number(counts.today_count || 0),
        tomorrow: Number(counts.tomorrow_count || 0),
        later: Number(counts.later_count || 0),
      },
      dates: (dateResult.rows || []).map((row) => ({
        date: row.date == null ? UNDATED_DEADLINE_KEY : String(row.date),
        count: Number(row.count || 0),
      })),
    },
    totalCount: Number(listResult.rows[0]?.total_count || 0),
    limit: filters.limit,
    offset: filters.offset,
    stage: filters.stage,
  };
}

function decodePdf(value) {
  if (!value) return null;
  let buffer = null;
  if (Buffer.isBuffer(value)) buffer = value;
  else if (value instanceof Uint8Array) buffer = Buffer.from(value);
  else {
    const text = String(value);
    const base64 = text.includes(',') ? text.split(',').pop() : text;
    if (!base64) return null;
    buffer = Buffer.from(base64, 'base64');
  }
  if (!buffer?.length) return null;
  const header = buffer.subarray(0, 8).toString('utf8');
  if (!header.includes('%PDF')) return null;
  return buffer;
}

async function mergePdfBuffers(buffers) {
  const output = await PDFDocument.create();
  for (const buffer of buffers) {
    const source = await PDFDocument.load(buffer);
    const pages = await output.copyPages(source, source.getPageIndices());
    pages.forEach((page) => output.addPage(page));
  }
  return output.save();
}

export function parsePrintSelection(input = {}) {
  const ids = [...new Set(
    (Array.isArray(input.orderIds) ? input.orderIds : [])
      .map((value) => Number(value))
      .filter((value) => Number.isInteger(value) && value > 0),
  )];
  if (!ids.length) throw new Error('Selecciona al menos un pedido para imprimir.');
  if (ids.length > MAX_PRINT) throw new Error(`Puedes imprimir hasta ${MAX_PRINT} pedidos por vez.`);
  return { orderIds: ids };
}

function webDeliveryLabelError(order) {
  if (order.shipping?.type !== 'envio' && !(order.shipping?.type == null && order.metadata?.delivery === 'envio')) {
    return 'Los pedidos de recojo no necesitan etiqueta de envío.';
  }
  if (order.orderStatus === 'cancelled' || order.metadata?.storeCancellationHoldAt
    || !['pending', 'preparing', 'ready_to_ship'].includes(order.fulfillmentStatus)) {
    return 'Este pedido ya no está disponible para preparar su etiqueta.';
  }
  return null;
}

function parseStoreLabel(value) {
  if (value?.kind === 'dispatch') return { kind: 'dispatch' };
  if (value?.kind !== 'shalom' || !value.details) throw new Error('Selecciona el formato de la etiqueta.');
  const clean = (field) => typeof value.details[field] === 'string' ? value.details[field].trim() : '';
  const details = { name: clean('name'), dni: clean('dni'), phone: clean('phone'), sede: clean('sede') };
  if (!details.name || !/^\d{8}$/.test(details.dni) || !details.phone || !details.sede) {
    throw new Error('Completa nombre, DNI de 8 dígitos, celular y sede para la etiqueta Shalom.');
  }
  if (details.name.length > 200 || details.phone.length > 50 || details.sede.length > 180) {
    throw new Error('Revisa la longitud del nombre, celular y sede de Shalom.');
  }
  return { kind: 'shalom', details };
}

async function saveStoreLabel(db, orderId, selection) {
  const result = await db.query(
    `update orders o
     set shipping = case when $2::jsonb is not null then o.shipping || $2::jsonb
       when o.shipping->>'carrier' = 'shaloom' then o.shipping - 'carrier' - 'shalom'
       else o.shipping - 'shalom' end,
       updated_at=now()
     from order_channel_accounts a join order_channels ch on ch.id=a.channel_id
     where o.id=$1 and a.id=o.channel_account_id and ${WEB_DELIVERY_LABEL_SQL}
     returning o.shipping`,
    [orderId, selection.kind === 'shalom' ? JSON.stringify({ carrier: 'shaloom', shalom: selection.details }) : null],
  );
  if (!result.rows.length) throw new Error('El pedido ya no está disponible para preparar su etiqueta.');
  return result.rows[0].shipping;
}

async function loadPrintOrders(orderIds, db) {
  const result = await db.query(
    `select o.id, o.company_id, o.channel_account_id, o.external_order_id, o.external_order_number,
       o.order_status, o.fulfillment_status, o.provider_status, o.currency, o.total,
       o.customer, o.shipping, o.metadata, o.ordered_at, o.promised_shipping_at,
       o.created_at, o.updated_at, o.first_seen_at,
       ch.code as channel_code, case when a.settings->>'source' = 'medusa' then 'Tienda Medusa · ' || coalesce(nullif(a.settings->>'storeName', ''), a.display_name) else ch.name end as channel_name,
       a.display_name as channel_account_name,
       a.settings as account_settings,
       ${STORE_BRAND_SQL} as store_brand,
       coalesce(nullif(c.nombre_comercial, ''), nullif(c.nombre, ''), c.razon_social, 'Tienda') as company_name,
       nullif(trim(c.direccion), '') as warehouse_address,
       (nullif(trim(c.ripley_svc_username), '') is not null
         and nullif(trim(c.ripley_svc_password), '') is not null) as has_ripley_svc_credentials,
       ${ITEMS_SQL}
     from orders o
     join order_channel_accounts a on a.id=o.channel_account_id
     join order_channels ch on ch.id=a.channel_id
     left join companies c on c.id=o.company_id
     where o.id = any($1::int[])
     order by coalesce(o.promised_shipping_at, o.ordered_at, o.created_at) asc, o.id asc`,
    [orderIds],
  );
  const found = result.rows.map(normalizeInboxOrder);
  if (found.length !== orderIds.length) {
    throw new Error('Uno o más pedidos ya no están disponibles.');
  }
  return found;
}

async function recordLabelPrints(db, orderIds, printedBy) {
  await db.query(
    `insert into logistics_label_prints (order_id, print_count, first_printed_at, last_printed_at, last_printed_by)
     select id, 1, now(), now(), $2 from unnest($1::bigint[]) as ids(id)
     on conflict (order_id) do update set
       print_count = logistics_label_prints.print_count + 1,
       last_printed_at = now(),
       last_printed_by = excluded.last_printed_by`,
    [orderIds, printedBy ? String(printedBy).slice(0, 120) : null],
  );
}

function svcPayload(value) {
  const root = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  return root.data && typeof root.data === 'object' && !Array.isArray(root.data) ? root.data : root;
}

function uniqueTexts(values) {
  return [...new Set((Array.isArray(values) ? values : []).map((value) => String(value || '').trim()).filter(Boolean))];
}

function objectMetadata(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  if (typeof value !== 'string' || !value.trim()) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function svcDownloadIdBatches(labels) {
  const documentIds = uniqueTexts(labels.map((label) => label?.document_id || label?.documentId));
  const internalIds = uniqueTexts(labels.map((label) => label?._id || label?.id));
  const batches = [];
  if (documentIds.length) batches.push(documentIds);
  if (internalIds.length && internalIds.join('\0') !== documentIds.join('\0')) batches.push(internalIds);
  return batches;
}

function svcLabels(payload) {
  const data = svcPayload(payload);
  const root = payload && typeof payload === 'object' ? payload : {};
  if (Array.isArray(data.labels)) return data.labels;
  if (Array.isArray(root.labels)) return root.labels;
  return [];
}

function labelsForOrder(payload, orderId) {
  const wanted = String(orderId || '').trim();
  const labels = svcLabels(payload);
  if (!wanted) return labels;
  const matching = labels.filter((label) => {
    const labelOrder = String(
      label?.order_id || label?.orderId || label?.order_data?.order_id || '',
    ).trim();
    return !labelOrder || labelOrder === wanted;
  });
  return matching.length ? matching : labels;
}

function svcPdfValue(value, keys = ['labels_generated', 'pdf', 'base64', 'document']) {
  if (typeof value === 'string' && value.trim()) return value;
  if (!value || typeof value !== 'object') return null;
  for (const key of keys) {
    if (typeof value[key] === 'string' && value[key].trim()) return value[key];
  }
  if (value.data && value.data !== value) return svcPdfValue(value.data, keys);
  return null;
}

export function ripleyOrderLookupIds(order = {}) {
  const metadata = objectMetadata(order.metadata);
  return uniqueTexts([
    order.externalOrderId,
    order.externalOrderNumber,
    metadata.commercialId,
    metadata.ripleySvc?.orderId,
  ]);
}

function isRipleyAuthFailure(reason) {
  return /credenciales|HTTP 401|HTTP 403|Authorization Basic|Invalid authentication|CredentialsSignin/i.test(String(reason || ''));
}

function printFailureMessage(skipped) {
  if (skipped.length === 1) return skipped[0].reason;
  if (skipped.length) return skipped.map((entry) => entry.reason).filter(Boolean).join(' ');
  return 'No hay nada para imprimir en esta selección.';
}

function summarizePrintOrders(orders) {
  return orders.map((order) => ({
    id: order.id,
    channel: order.channelCode,
    companyId: order.companyId || null,
    companyName: order.companyName || null,
    externalOrderId: order.externalOrderId || null,
    externalOrderNumber: order.externalOrderNumber || null,
  }));
}

function throwPrintFailure(skipped, extra = {}, dependencies = {}) {
  const logId = (dependencies.createLogId || createLogId)();
  const details = { skipped, ...extra };
  const write = dependencies.log || console.error;
  write(JSON.stringify({ event: 'logistics.print.failed', logId, ...details }));
  const error = new Error(printFailureMessage(skipped));
  error.logId = logId;
  error.details = details;
  throw error;
}

async function listRipleyLabelsForId(order, orderId, listLabels) {
  const listed = await listLabels({
    companyId: order.companyId,
    orderId,
  });
  const labels = labelsForOrder(listed, orderId);
  if (labels.length) return labels;
  const found = await listLabels({
    companyId: order.companyId,
    find: orderId,
  });
  return labelsForOrder(found, orderId);
}

async function downloadRipleyOrderLabel(order, listLabels, downloadLabels) {
  const lookupIds = ripleyOrderLookupIds(order);
  if (!lookupIds.length) {
    const error = new Error('El pedido Ripley no tiene número para buscar la etiqueta.');
    error.details = { lookupIds };
    throw error;
  }
  const attempts = [];
  let lastEmpty = `Ripley no tiene etiqueta oficial para ${lookupIds[0]} (busqué ${lookupIds.join(', ')}).`;
  for (const orderId of lookupIds) {
    try {
      const labels = await listRipleyLabelsForId(order, orderId, listLabels);
      const batches = svcDownloadIdBatches(labels);
      if (!batches.length) {
        attempts.push({ orderId, labels: 0, reason: 'lista vacía' });
        continue;
      }
      for (const documentIds of batches) {
        try {
          const downloaded = await downloadLabels({
            companyId: order.companyId,
            documentIds,
            orderId,
          });
          const buffer = decodePdf(svcPdfValue(downloaded));
          if (buffer?.length) return { buffer, labelCount: documentIds.length };
          attempts.push({ orderId, documentIds, reason: 'La etiqueta Ripley llegó vacía.' });
        } catch (error) {
          const reason = error.message || 'No se pudo bajar la etiqueta Ripley.';
          attempts.push({ orderId, documentIds, reason, ripleyAuth: error.details?.ripleyAuth });
          if (isRipleyAuthFailure(reason)) {
            error.details = { ...(error.details || {}), lookupIds, attempts };
            throw error;
          }
          lastEmpty = reason;
        }
      }
    } catch (error) {
      const reason = error.message || lastEmpty;
      if (!error.details?.attempts) attempts.push({ orderId, reason, ripleyAuth: error.details?.ripleyAuth });
      if (isRipleyAuthFailure(reason)) {
        error.details = { ...(error.details || {}), lookupIds, attempts };
        throw error;
      }
      lastEmpty = reason;
    }
  }
  const error = new Error(lastEmpty);
  error.details = { lookupIds, attempts };
  throw error;
}

export async function printLogisticsPack(input = {}, dependencies = {}) {
  const selection = parsePrintSelection(input);
  const core = dependencies.db ? null : await loadCore();
  const db = dependencies.db || core.pool;
  const orders = await loadPrintOrders(selection.orderIds, db);
  if (input.storeLabel != null) {
    const order = orders[0];
    if (orders.length !== 1 || order.channelCode !== 'external') {
      throw new Error('Selecciona un solo pedido de la tienda web para configurar su etiqueta.');
    }
    const reason = webDeliveryLabelError(order);
    if (reason) throw new Error(reason);
    const selection = parseStoreLabel(input.storeLabel);
    if (selection.kind === 'shalom' || order.shipping?.carrier === 'shaloom') {
      order.shipping = await saveStoreLabel(db, order.id, selection);
    }
  }
  if (orders.some((order) => order.channelCode === 'ripley')) {
    throw new Error('La impresión de pedidos Ripley está deshabilitada.');
  }
  const skipped = [];
  const pdfParts = [];
  let labelCount = 0;
  let progressCurrent = 0;
  const reportProgress = async (order) => {
    progressCurrent += 1;
    if (typeof dependencies.onProgress === 'function') {
      await dependencies.onProgress({
        current: progressCurrent,
        total: orders.length,
        orderNumber: order.externalOrderNumber || null,
      });
    }
  };

  const falabella = orders.filter((order) => order.channelCode === 'falabella');
  if (falabella.length) {
    const getLabel = dependencies.getFalabellaLabel;
    if (!getLabel) throw new Error('No hay generador de etiquetas Falabella.');
    const buffers = [];
    for (const order of falabella) {
      await reportProgress(order);
      if (!order.companyId) {
        skipped.push({ id: order.id, reason: 'El pedido Falabella no tiene seller.' });
        continue;
      }
      try {
        const label = await getLabel({
          companyId: order.companyId,
          orderId: order.externalOrderId,
          orderNumber: order.externalOrderNumber,
        });
        const buffer = decodePdf(label?.base64 || label?.pdf || label);
        if (!buffer?.length) throw new Error('La etiqueta llegó vacía.');
        buffers.push(buffer);
        labelCount += 1;
      } catch (error) {
        skipped.push({ id: order.id, reason: error.message || 'No se pudo bajar la etiqueta Falabella.' });
      }
    }
    if (buffers.length) pdfParts.push(await composeA4ShippingLabelSheet(buffers));
  }

  const mercadoLibre = orders.filter((order) => order.channelCode === 'mercado_libre');
  if (mercadoLibre.length) {
    const getLabel = dependencies.getMercadoLibreLabel;
    if (!getLabel) throw new Error('No hay generador de etiquetas Mercado Libre.');
    const buffers = [];
    const seenShipments = new Set();
    for (const order of mercadoLibre) {
      await reportProgress(order);
      const shippingId = String(order.metadata?.shippingId || '').trim();
      const shippingMode = String(order.metadata?.shippingMode || '').trim().toLowerCase();
      const logisticType = String(order.metadata?.logisticType || '').trim().toLowerCase();
      const substatus = String(order.metadata?.shippingSubstatus || '').trim().toLowerCase();
      if (!order.companyId) {
        skipped.push({ id: order.id, reason: 'El pedido Mercado Libre no tiene seller.' });
        continue;
      }
      if (order.fulfillmentStatus !== 'ready_to_ship') {
        skipped.push({ id: order.id, reason: 'Mercado Envíos todavía no habilitó el despacho.' });
        continue;
      }
      if (!shippingId) {
        skipped.push({ id: order.id, reason: 'Mercado Envíos todavía no asignó el envío.' });
        continue;
      }
      if (shippingMode !== 'me2') {
        skipped.push({ id: order.id, reason: 'Este envío no usa Mercado Envíos 2.' });
        continue;
      }
      if (!['cross_docking', 'drop_off', 'xd_drop_off', 'self_service'].includes(logisticType)) {
        skipped.push({ id: order.id, reason: 'Este envío no usa una etiqueta ME2 imprimible por el seller.' });
        continue;
      }
      if (!['ready_to_print', 'printed', 'ready_for_dropoff', 'ready_for_pickup'].includes(substatus)) {
        skipped.push({ id: order.id, reason: 'Mercado Envíos todavía está generando la etiqueta.' });
        continue;
      }
      if (seenShipments.has(shippingId)) continue;
      try {
        const label = await getLabel({ companyId: order.companyId, shippingId });
        const buffer = decodePdf(label?.base64 || label?.pdf || label);
        if (!buffer?.length) throw new Error('La etiqueta Mercado Libre llegó vacía.');
        seenShipments.add(shippingId);
        buffers.push(buffer);
        labelCount += 1;
      } catch (error) {
        skipped.push({ id: order.id, reason: error.message || 'No se pudo bajar la etiqueta Mercado Libre.' });
      }
    }
    if (buffers.length) {
      // Mercado Libre entrega dos páginas: la etiqueta y una hoja de
      // identificación. Solo se imprime la etiqueta (página 1).
      pdfParts.push(await composeA4ShippingLabelSheet(
        buffers,
        buffers.map(() => [1]),
        [],
        { channel: 'mercado_libre' },
      ));
    }
  }

  const ownOrders = [];
  for (const order of orders.filter((entry) => isOwnStoreChannel(entry.channelCode))) {
    await reportProgress(order);
    const reason = order.channelCode === 'external' ? webDeliveryLabelError(order) : null;
    if (reason) {
      skipped.push({ id: order.id, reason });
      continue;
    }
    if (order.channelCode === 'external' && order.shipping?.carrier === 'shaloom' && !shalomLabelData(order)) {
      skipped.push({ id: order.id, reason: 'Completa los datos de la sede Shalom antes de imprimir.' });
      continue;
    }
    ownOrders.push(order);
  }
  if (ownOrders.length) {
    pdfParts.push(await buildManualLabelSheet(ownOrders));
    labelCount += ownOrders.length;
  }

  const unknown = orders.filter((order) => !CHANNELS.has(order.channelCode) && !isOwnStoreChannel(order.channelCode));
  for (const order of unknown) {
    await reportProgress(order);
    skipped.push({ id: order.id, reason: `Canal ${order.channelCode} aún no imprime etiqueta.` });
  }

  if (!pdfParts.length) {
    throwPrintFailure(skipped, {
      orderIds: selection.orderIds,
      labelCount,
      pdfPartCount: pdfParts.length,
      orders: summarizePrintOrders(orders),
    }, dependencies);
  }

  const printable = orders.filter((order) => {
    const skip = skipped.find((entry) => entry.id === order.id);
    if (!skip) return CHANNELS.has(order.channelCode) || isOwnStoreChannel(order.channelCode);
    return skip.printed === true;
  });
  if (!pdfParts.length) {
    throwPrintFailure(skipped, {
      orderIds: selection.orderIds,
      labelCount,
      pdfPartCount: pdfParts.length,
      orders: summarizePrintOrders(orders),
    }, dependencies);
  }

  const bytes = await mergePdfBuffers(pdfParts);
  if (printable.length && dependencies.recordPrints !== false) {
    await recordLabelPrints(db, printable.map((order) => order.id), input.printedBy);
  }
  const date = new Date().toISOString().slice(0, 10);
  return {
    ok: true,
    mimeType: 'application/pdf',
    base64: Buffer.from(bytes).toString('base64'),
    filename: `bandeja-${date}.pdf`,
    orderCount: printable.length,
    labelCount,
    skipped,
  };
}

function ripleyShipmentStatus(value) {
  return text(value).toUpperCase().replace(/[ -]+/g, '_');
}

function isRipleyShipmentReady(value) {
  return ripleyShipmentStatus(value) === 'READY_FOR_PICK_UP';
}

function ripleyMiraklClient(order, dependencies) {
  if (dependencies.miraklClient) return dependencies.miraklClient;
  const apiKey = text(order.ripleyApiKey);
  if (!apiKey) throw new Error('Falta la API key de Mirakl para este seller Ripley.');
  return new RipleyApiClient({
    baseUrl: ripleyApiUrl(),
    apiKey,
    shopId: order.ripleyShopId || undefined,
    fetchImpl: providerFetch(fetch),
  });
}

async function persistRipleyMiraklReady(db, order, shipments, source) {
  const metadata = {
    ...objectMetadata(order.metadata),
    miraklShipmentStatus: 'READY_FOR_PICK_UP',
    miraklShipmentSource: source,
    miraklShipmentObservedAt: new Date().toISOString(),
    miraklShipmentIds: shipments.map((shipment) => text(shipment.id)),
  };
  const result = await db.query(
    `update orders
     set fulfillment_status = 'ready_to_ship',
         order_status = 'confirmed',
         metadata = $2::jsonb,
         updated_at = now()
     where id = $1
       and fulfillment_status in ('pending', 'preparing')
     returning id, fulfillment_status, metadata`,
    [order.id, JSON.stringify(metadata)],
  );
  if (!result.rows[0]) throw new Error('El pedido ya no está en preparación.');
  return result.rows[0];
}

export async function scheduleRipleyInboxReady(order, input = {}, dependencies = {}) {
  if (!order?.companyId) throw new Error('El pedido Ripley no tiene seller.');
  const lookupIds = ripleyOrderLookupIds(order);
  if (!lookupIds.length) throw new Error('El pedido Ripley no tiene número para validar en Mirakl.');
  const client = ripleyMiraklClient(order, dependencies);
  const current = await client.listAllShipments({ orderIds: lookupIds });
  const actionable = current.filter((shipment) => (
    ripleyShipmentStatus(shipment.status) === 'SHIPPING' || isRipleyShipmentReady(shipment.status)
  ));
  if (!actionable.length) throw new Error('Mirakl no devolvió un shipment disponible para este pedido.');
  const pendingIds = actionable
    .filter((shipment) => !isRipleyShipmentReady(shipment.status))
    .map((shipment) => shipment.id);
  let confirmedIds = [];
  if (pendingIds.length) {
    const validated = await client.validateShipmentsReadyForPickup(pendingIds);
    if (validated.errors.length) {
      throw new Error(validated.errors.map((error) => error.message).join(' '));
    }
    const missing = pendingIds.filter((id) => !validated.successIds.includes(id));
    if (missing.length) throw new Error('Mirakl no confirmó todos los shipments como listos para recojo.');
    confirmedIds = validated.successIds;
  }
  const ready = actionable.filter((shipment) => (
    isRipleyShipmentReady(shipment.status) || confirmedIds.includes(shipment.id)
  ));
  const alreadyReady = pendingIds.length === 0;
  const persisted = await persistRipleyMiraklReady(
    dependencies.db,
    order,
    ready,
    alreadyReady ? 'st11' : 'st26',
  );
  await enqueueRipleyStockJob({
    id: order.id,
    companyId: order.companyId,
    externalOrderId: order.externalOrderId,
    externalOrderNumber: order.externalOrderNumber,
    fulfillmentStatus: 'ready_to_ship',
    orderedAt: order.orderedAt,
  }, { source: 'user' }, dependencies.db, dependencies.enqueue);
  return {
    ok: true,
    alreadyReady,
    orderId: Number(persisted.id),
    shipmentIds: ready.map((shipment) => shipment.id),
  };
}

function text(value) {
  return String(value ?? '').trim();
}

export async function markLogisticsOrderReady(input = {}, dependencies = {}) {
  const orderId = Number(input.orderId);
  if (!Number.isInteger(orderId) || orderId <= 0) throw new Error('Pedido inválido.');
  const core = dependencies.db ? null : await loadCore();
  const db = dependencies.db || core.pool;
  const result = await db.query(
    `select o.id, o.company_id, o.external_order_id, o.external_order_number,
            o.fulfillment_status, o.ordered_at, o.metadata,
            ch.code as channel_code,
            c.ripley_api_key, c.ripley_shop_id
     from orders o
     join order_channel_accounts a on a.id = o.channel_account_id
     join order_channels ch on ch.id = a.channel_id
     left join companies c on c.id = o.company_id
     where o.id = $1`,
    [orderId],
  );
  const row = result.rows[0];
  if (!row) throw new Error('Pedido no encontrado.');
  if (row.channel_code !== 'ripley') {
    throw new Error('Solo los pedidos Ripley se confirman mediante Mirakl aquí.');
  }
  if (row.fulfillment_status === 'ready_to_ship') {
    return { ok: true, alreadyReady: true, orderId: Number(row.id), shipmentIds: [] };
  }
  if (row.fulfillment_status !== 'pending' && row.fulfillment_status !== 'preparing') {
    throw new Error('Este pedido ya no se puede marcar como listo.');
  }
  return scheduleRipleyInboxReady({
    id: Number(row.id),
    companyId: row.company_id == null ? null : Number(row.company_id),
    externalOrderId: row.external_order_id,
    externalOrderNumber: row.external_order_number,
    fulfillmentStatus: row.fulfillment_status,
    orderedAt: row.ordered_at,
    metadata: row.metadata || {},
    ripleyApiKey: row.ripley_api_key,
    ripleyShopId: row.ripley_shop_id,
  }, input, { ...dependencies, db });
}

export async function markLogisticsOrderDelivered(input = {}, dependencies = {}) {
  const orderId = Number(input.orderId);
  if (!Number.isInteger(orderId) || orderId <= 0) throw new Error('Pedido inválido.');
  const core = dependencies.db ? null : await loadCore();
  const db = dependencies.db || core.pool;
  const result = await db.query(
    `select o.id, o.company_id, o.external_order_id, o.external_order_number,
            o.fulfillment_status, o.ordered_at, o.shipping, o.metadata,
            ch.code as channel_code
     from orders o
     join order_channel_accounts a on a.id = o.channel_account_id
     join order_channels ch on ch.id = a.channel_id
     where o.id = $1`,
    [orderId],
  );
  const row = result.rows[0];
  if (!row) throw new Error('Pedido no encontrado.');
  if (row.channel_code !== 'manual') {
    throw new Error('Solo los pedidos propios se marcan como entregados aquí.');
  }
  if (hasOpenShipment(row) || (row.shipping?.type === 'envio' && row.shipping.carrier === DINSIDES_CARRIER)) {
    throw new Error('Dinsides confirma la entrega de este pedido.');
  }
  const status = String(row.fulfillment_status || '');
  if (status === 'delivered' || status === 'shipped') {
    return { ok: true, alreadyDelivered: true, orderId: Number(row.id) };
  }
  if (status !== 'pending' && status !== 'preparing' && status !== 'ready_to_ship') {
    throw new Error('Este pedido ya no se puede marcar como entregado.');
  }
  // El cambio de estado y su job de stock se confirman juntos.
  const ownsClient = typeof db.connect === 'function' && typeof db.totalCount === 'number';
  const client = ownsClient ? await db.connect() : db;
  let order;
  try {
    if (ownsClient) await client.query('begin');
    const persisted = await client.query(
      `update orders
       set fulfillment_status = 'delivered',
           order_status = 'completed',
           updated_at = now()
       where id = $1
         and fulfillment_status in ('pending', 'preparing', 'ready_to_ship')
       returning id, company_id, external_order_id, external_order_number, fulfillment_status, ordered_at`,
      [orderId],
    );
    order = persisted.rows[0];
    if (!order) throw new Error('El pedido ya no está disponible.');
    if (shouldListenStockOrder({ status: 'delivered', orderedAt: order.ordered_at })) {
      const enqueue = dependencies.enqueue || enqueueStockJob;
      await enqueue({
        orderId: Number(order.id),
        companyId: order.company_id == null ? null : Number(order.company_id),
        externalOrderId: order.external_order_id,
        orderNumber: order.external_order_number,
        source: 'user',
      }, client);
    }
    if (ownsClient) await client.query('commit');
  } catch (error) {
    if (ownsClient) await client.query('rollback').catch(() => {});
    throw error;
  } finally {
    if (ownsClient) client.release();
  }
  return { ok: true, alreadyDelivered: false, orderId: Number(order.id) };
}

export async function printLogisticsPackWithDefaults(input = {}, dependencies = {}) {
  const core = dependencies.core || await loadCore();
  const ripleyLogistics = dependencies.ripleyLogistics || await import('./ripley-logistics.js');
  return printLogisticsPack(input, {
    db: dependencies.db || core.pool,
    getFalabellaLabel: dependencies.getFalabellaLabel || (({ companyId, orderId }) => (
      core.falabellaGetShippingLabel({ companyId, orderId, recordPrint: false })
    )),
    getMercadoLibreLabel: dependencies.getMercadoLibreLabel || (async ({ companyId, shippingId }) => {
      const company = await core.getCompany(Number(companyId));
      if (!company) throw new Error('No está la empresa de este pedido.');
      const tokens = await import('./mercado-libre-tokens.js');
      const client = await tokens.mercadoLibreClientForCompany(company, dependencies);
      return client.getShipmentLabels([String(shippingId)], 'pdf');
    }),
    listRipleyLabels: dependencies.listRipleyLabels || (({ companyId, orderId, find }) => (
      ripleyLogistics.listRipleySvcLabels(companyId, { orderId, find, limit: 25 })
    )),
    downloadRipleyLabels: dependencies.downloadRipleyLabels || (({ companyId, documentIds, orderId }) => (
      ripleyLogistics.downloadRipleySvcLabels(companyId, { documentIds, orderId })
    )),
    onProgress: dependencies.onProgress,
  });
}

export { OPEN_STATUSES };
