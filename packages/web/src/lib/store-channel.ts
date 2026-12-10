/**
 * Tiendas web propias (canal `external`: Medusa o API de tienda). Todas
 * comparten el código de canal; el API calcula `storeBrand` ('limbo' | 'reset')
 * con packages/server/src/store-brand.js. Si una respuesta no lo trae, se
 * deduce igual: nombre de la tienda («Tienda Medusa · Limbo»), empresa
 * vendedora y, solo para Limbo, el código público `L-XXXXXX`.
 */
export type StoreBrand = 'limbo' | 'reset';

export const STORE_BRANDS: Array<{ code: StoreBrand; label: string }> = [
  { code: 'limbo', label: 'limbo.pe' },
  { code: 'reset', label: 'reset.pe' },
];

export type StoreOrderLike = {
  channelCode?: string | null;
  channelName?: string | null;
  channelAccountName?: string | null;
  companyName?: string | null;
  externalOrderNumber?: string | null;
  storeBrand?: string | null;
  metadata?: { paymentMethod?: unknown; paymentProvider?: unknown; collectOnDelivery?: unknown } | null;
};

const LIMBO_WORD = /\blimbo\b/i;
const RESET_WORD = /\breset\b/i;
const LIMBO_COMPANY = /^\s*limbo\b/i;
const LIMBO_ORDER = /^#?L-[0-9A-Z]{6}$/i;

export function isStoreBrand(value?: string | null): value is StoreBrand {
  return value === 'limbo' || value === 'reset';
}

function brandFromText(value: string, limbo = LIMBO_WORD): StoreBrand | null {
  if (limbo.test(value)) return 'limbo';
  if (RESET_WORD.test(value)) return 'reset';
  return null;
}

/** Marca de tienda web del pedido, o null si no es una tienda web conocida. */
export function storeBrandOf(order: StoreOrderLike): StoreBrand | null {
  if (String(order.channelCode || '').trim().toLowerCase() !== 'external') return null;
  if (isStoreBrand(order.storeBrand)) return order.storeBrand;
  const store = brandFromText(`${order.channelName || ''} ${order.channelAccountName || ''}`);
  if (store) return store;
  const company = brandFromText(String(order.companyName || ''), LIMBO_COMPANY);
  if (company) return company;
  return LIMBO_ORDER.test(String(order.externalOrderNumber || '').trim()) ? 'limbo' : null;
}

/** Pedido de la tienda web limbo.pe. */
export function isLimboStoreOrder(order: StoreOrderLike) {
  return storeBrandOf(order) === 'limbo';
}

/** Código con el que el pedido cae en el filtro de canal (limbo / reset para tiendas web). */
export function orderFilterChannel(order: StoreOrderLike) {
  return storeBrandOf(order) || String(order.channelCode || '');
}

const CARD_PROVIDER = /stripe|culqi|izipay|niubiz|openpay|payu|card|tarjeta/i;
const WALLET_PROVIDER = /yape|plin/i;

/** Método a partir del proveedor de pago de Medusa (`pp_stripe_stripe`, `pp_culqi`…), si lo deja claro. */
export function paymentMethodFromProvider(provider?: unknown): string | null {
  const value = String(provider || '').trim();
  if (!value) return null;
  if (WALLET_PROVIDER.test(value)) return 'yape_plin';
  if (CARD_PROVIDER.test(value)) return 'tarjeta';
  return null;
}

/** `metadata.collectOnDelivery` de una venta registrada: el courier cobra al entregar. */
export function isCollectOnDelivery(value: unknown) {
  const collect = value as { carrier?: unknown; amount?: unknown } | null | undefined;
  return Boolean(collect && typeof collect === 'object' && collect.carrier && Number(collect.amount) > 0);
}

/**
 * Método de pago a mostrar: el registrado en el pedido; si no hay, el que se
 * deduce del proveedor de pago; y para limbo.pe, que cobra con tarjeta, `tarjeta`.
 * Mercado Pago (`pp_mercadopago`) admite tarjeta y Yape, así que no decide solo.
 */
export function resolvedPaymentMethod(order: StoreOrderLike): string | null {
  // Venta registrada con «Cobrar al entregar»: queda pendiente, pero el cobro lo hace el courier.
  if (isCollectOnDelivery(order.metadata?.collectOnDelivery)) return 'contra_entrega';
  const recorded = String(order.metadata?.paymentMethod || '').trim();
  if (recorded) return recorded;
  const fromProvider = paymentMethodFromProvider(order.metadata?.paymentProvider);
  if (fromProvider) return fromProvider;
  return isLimboStoreOrder(order) ? 'tarjeta' : null;
}

/** Etiqueta corta de la tienda web (limbo.pe / reset.pe) o null si el pedido no es de una tienda propia. */
export function storeBrandLabel(order: StoreOrderLike): string | null {
  const brand = storeBrandOf(order);
  return brand ? STORE_BRANDS.find((item) => item.code === brand)?.label ?? null : null;
}
