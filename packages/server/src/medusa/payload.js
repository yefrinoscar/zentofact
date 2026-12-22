// Pedido del Admin API de Medusa → cuerpo del contrato de tienda
// (docs/store-integration-api-v1.md, PUT /orders/{externalId}), que luego
// ingiere upsertStoreOrder. Funciones puras. La lógica de redondeo y zona
// viene de la integración que tenía Limbo (lib/zentofact/payload.ts).

/**
 * Campos que se piden a GET /admin/orders. El remote query de Medusa solo
 * devuelve lo pedido explícitamente; `items.quantity` vive en el detalle del
 * ítem (`items.detail.quantity`), no en la línea: pedir solo `items.quantity`
 * devuelve ítems sin cantidad.
 */
export const ORDER_FIELDS = [
  'id',
  'display_id',
  'custom_display_id',
  'email',
  'status',
  'is_draft_order',
  'currency_code',
  'created_at',
  'updated_at',
  'canceled_at',
  'total',
  'discount_total',
  'items.id',
  'items.title',
  'items.product_title',
  'items.variant_title',
  'items.variant_sku',
  'items.detail.quantity',
  'items.unit_price',
  'items.total',
  'shipping_address.first_name',
  'shipping_address.last_name',
  'shipping_address.address_1',
  'shipping_address.address_2',
  'shipping_address.city',
  'shipping_address.province',
  'shipping_address.phone',
  'billing_address.first_name',
  'billing_address.last_name',
  'billing_address.phone',
  'shipping_methods.name',
  'shipping_methods.total',
  'shipping_methods.shipping_option_id',
  'payment_collections.status',
  'payment_collections.payments.provider_id',
  'payment_collections.payments.captured_at',
  'payment_collections.payments.created_at',
  'payment_collections.payments.data',
].join(',');

export const PAID_STATUSES = ['captured', 'partially_refunded'];

export const round2 = (value) => Math.round((value + Number.EPSILON) * 100) / 100;
const num = (value) => {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
};
const clean = (value) => (value == null ? '' : String(value).trim());
const orNull = (value) => clean(value) || null;
const iso = (value) => {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
};

/** Pedido pagado según Medusa y no borrador: el único que se ingiere. */
export function isIngestable(order) {
  return Boolean(order) && order.is_draft_order !== true && order.status !== 'canceled'
    && PAID_STATUSES.includes(String(order.payment_status || ''));
}

/** Número visible: `custom_display_id` (código propio de la tienda) o `#display_id`. */
export function medusaOrderNumber(order) {
  const custom = clean(order?.custom_display_id);
  if (custom) return custom;
  return order?.display_id != null ? `#${order.display_id}` : String(order?.id || '');
}

const LIMA_PROVINCES = ['lima', 'lima-metropolitana', 'callao', 'lima-metropolitana-y-callao'];

function slug(value) {
  return clean(value).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, '-');
}

/** Provincia → zona del contrato: Lima Metropolitana y Callao son "lima"; el resto, "provincia". */
export function zoneForProvince(province) {
  const value = slug(province);
  if (!value) return null;
  return LIMA_PROVINCES.includes(value) ? 'lima' : 'provincia';
}

/** Cantidad del ítem: `quantity` (ítem formateado) o `detail.quantity`. */
export function itemQuantity(item) {
  return num(item?.quantity ?? item?.detail?.quantity);
}

/**
 * Totales de línea redondeados a 2 decimales y ajustados para que
 * Σ líneas + envío == total. Las líneas en 0 (regalos) quedan en 0; la
 * diferencia de redondeo va a la línea positiva más grande.
 */
export function balanceLines(lineTotals, shipping, total) {
  const lines = lineTotals.map((value) => Math.max(0, round2(value)));
  const ship = round2(shipping);
  const target = round2(total);
  if (lines.length) {
    const diff = round2(target - ship - lines.reduce((sum, value) => sum + value, 0));
    if (diff !== 0) {
      let index = 0;
      for (let i = 1; i < lines.length; i += 1) if (lines[i] > lines[index]) index = i;
      lines[index] = round2(lines[index] + diff);
    }
  }
  return { lines, shipping: ship, total: target };
}

/** Opción de envío de recojo: su service zone pertenece a un fulfillment set `pickup`. */
export function isPickupShippingOption(option) {
  return option?.service_zone?.fulfillment_set?.type === 'pickup';
}

export function shippingOptionIds(order) {
  return [...new Set((order?.shipping_methods || [])
    .map((method) => method?.shipping_option_id)
    .filter(Boolean))];
}

/** Medusa fulfillment_status → rango comparable con el avance de Zentofact. */
export function medusaFulfillmentRank(status) {
  switch (String(status || '')) {
    case 'partially_fulfilled':
    case 'fulfilled':
      return 2;
    case 'partially_shipped':
    case 'shipped':
      return 3;
    case 'partially_delivered':
    case 'delivered':
      return 4;
    default:
      return 0;
  }
}

export const ZENTOFACT_FULFILLMENT_RANK = { pending: 0, preparing: 1, ready_to_ship: 2, shipped: 3, delivered: 4 };

/**
 * Cuerpo del contrato para upsertStoreOrder. Las líneas con total 0 (regalos,
 * 100 % de descuento) entran igual (upsertStoreOrder las acepta para Tiendas
 * Medusa): reservan y descuentan stock, pero no van al comprobante.
 */
export function buildStoreOrderPayload(order, { pickup = false } = {}) {
  const allItems = (order.items || []).filter((item) => item?.id);
  const methods = (order.shipping_methods || []).filter(Boolean);
  const shippingRaw = methods.reduce((sum, method) => sum + num(method.total), 0);
  const balanced = balanceLines(allItems.map((item) => num(item.total)), shippingRaw, num(order.total));
  const kept = allItems.map((item, index) => ({ item, lineTotal: balanced.lines[index] }));

  const payments = (order.payment_collections || []).flatMap((collection) => collection?.payments || []).filter(Boolean);
  const payment = payments.find((entry) => entry.captured_at) || payments[0];
  const rawReference = payment?.data?.id;
  const reference = typeof rawReference === 'string' || typeof rawReference === 'number' ? String(rawReference) : null;

  const address = order.shipping_address || {};
  const billing = order.billing_address || {};
  const name = [clean(address.first_name), clean(address.last_name)].filter(Boolean).join(' ')
    || [clean(billing.first_name), clean(billing.last_name)].filter(Boolean).join(' ');
  const phone = orNull(address.phone) || orNull(billing.phone);
  const orderedAt = iso(order.created_at) || new Date(0).toISOString();

  return {
    orderNumber: medusaOrderNumber(order),
    orderedAt,
    updatedAt: iso(order.updated_at) || orderedAt,
    currency: clean(order.currency_code).toUpperCase() || 'PEN',
    payment: {
      status: 'paid',
      paidAt: iso(payment?.captured_at) || iso(payment?.created_at) || orderedAt,
      method: null,
      provider: orNull(payment?.provider_id),
      reference,
    },
    customer: { name, email: clean(order.email), phone },
    document: null,
    fulfillment: pickup
      ? { type: 'pickup', zone: null, address: null }
      : {
          type: 'delivery',
          zone: zoneForProvince(address.province),
          address: {
            recipient: name,
            line1: clean(address.address_1),
            line2: orNull(address.address_2),
            district: orNull(address.city),
            department: orNull(address.province)?.toLowerCase() ?? null,
            reference: null,
            phone,
          },
        },
    items: kept.map(({ item, lineTotal }) => {
      const quantity = itemQuantity(item);
      const unitPrice = round2(num(item.unit_price));
      const variant = clean(item.variant_title);
      const title = clean(item.product_title) || clean(item.title);
      return {
        id: item.id,
        sku: orNull(item.variant_sku),
        description: variant && !/^default/i.test(variant) ? `${title} - ${variant}` : title,
        quantity,
        unitPrice,
        discount: Math.max(0, round2(unitPrice * quantity - lineTotal)),
        total: lineTotal,
      };
    }),
    shipping: {
      description: clean(methods[0]?.name) || (pickup ? 'Recojo en tienda' : 'Envío'),
      total: balanced.shipping,
    },
    discountTotal: round2(num(order.discount_total)),
    total: balanced.total,
  };
}
