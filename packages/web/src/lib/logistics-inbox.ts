import { isManualDinsidesDelivery } from './dinsides.ts';
import type { CourierSuggestion } from './product-shipping';

export type LogisticsStage = 'pending' | 'ready' | 'shipped';
/** limbo / reset filtran las tiendas web (canal external) por marca; manual es la venta en tienda. */
export type LogisticsChannel = 'falabella' | 'ripley' | 'mercado_libre' | 'limbo' | 'reset' | 'manual';

/** Canales propios de la tienda: venta manual y pedidos que llegan por API desde la web. */
export const OWN_STORE_CHANNELS = ['manual', 'external'] as const;

export function isOwnStoreChannel(code?: string | null) {
  return (OWN_STORE_CHANNELS as readonly string[]).includes(String(code || '').trim().toLowerCase());
}

/** Pedido de la tienda web (canal `external`): el avance de despacho lo marca Zentofact. */
export function isStoreApiOrder(order: { channelCode?: string | null }) {
  return String(order.channelCode || '').trim().toLowerCase() === 'external';
}
/** Pedido de una Tienda Medusa: el API arma el canal como «Tienda Medusa · {tienda}». */
export function isMedusaChannelName(name?: string | null) {
  return String(name || '').startsWith('Tienda Medusa');
}

export type LogisticsUrgency = 'overdue' | 'today' | 'tomorrow' | 'later';

export const DEFAULT_BANDEJA_URGENCY: LogisticsUrgency | null = null;

export type LogisticsOrderLike = {
  channelCode?: string | null;
  fulfillmentStatus?: string | null;
  orderStatus?: string | null;
  companyId?: number | null;
  externalOrderId?: string | null;
  promisedShippingAt?: string | null;
  shipping?: { type?: string | null; carrier?: string | null; trackingCode?: string | null } | null;
  metadata?: {
    delivery?: string | null;
    shippingCarrier?: string | null;
    shippingId?: string | null;
    logisticType?: string | null;
    shippingMode?: string | null;
    shippingSubstatus?: string | null;
    storeFulfillment?: StoreFulfillment | null;
    storeCancellationHoldAt?: string | null;
  } | null;
  labelPrint?: { printCount?: number | null; lastPrintedAt?: string | null } | null;
  /** Courier sugerido por la convención de envío (solo tiendas web). */
  courierSuggestion?: CourierSuggestion | null;
};

export type StoreFulfillment = {
  confirmedAt?: string | null;
  readyAt?: string | null;
  shippedAt?: string | null;
  deliveredAt?: string | null;
  carrier?: string | null;
  trackingNumber?: string | null;
  trackingUrl?: string | null;
};

export const LOGISTICS_CHANNELS: Array<{ value: 'all' | LogisticsChannel; label: string }> = [
  { value: 'all', label: 'Todos' },
  { value: 'falabella', label: 'Falabella' },
  { value: 'ripley', label: 'Ripley' },
  { value: 'mercado_libre', label: 'Mercado Libre' },
  { value: 'limbo', label: 'limbo.pe' },
  { value: 'reset', label: 'reset.pe' },
  { value: 'manual', label: 'Tienda' },
];

export type LogisticsEnabledChannels = {
  falabella?: boolean;
  ripley?: boolean;
  mercado_libre?: boolean;
  limbo?: boolean;
  reset?: boolean;
  manual?: boolean;
};

export function visibleLogisticsChannels(enabled?: LogisticsEnabledChannels | null) {
  return LOGISTICS_CHANNELS.filter((channel) => (
    channel.value === 'all' || enabled?.[channel.value] !== false
  ));
}

export const LOGISTICS_STAGES: Array<{
  value: LogisticsStage;
  label: string;
  description: string;
  badgeClass: string;
}> = [
  { value: 'pending', label: 'Pendientes', description: 'Por preparar', badgeClass: 'bg-orange-100 text-orange-800' },
  { value: 'ready', label: 'Listos para enviar', description: 'Etiqueta disponible', badgeClass: 'bg-indigo-100 text-indigo-800' },
  { value: 'shipped', label: 'Enviados', description: 'Últimos 7 días', badgeClass: 'bg-emerald-100 text-emerald-800' },
];

export const LOGISTICS_URGENCIES: Array<{
  value: LogisticsUrgency;
  label: string;
  description: string;
  dotClass: string;
  railClass: string;
  textClass: string;
  pillClass: string;
}> = [
  { value: 'overdue', label: 'Vencidos', description: 'Fuera de plazo', dotClass: 'bg-rose-500', railClass: 'border-l-rose-500', textClass: 'text-rose-700', pillClass: 'bg-rose-600 text-white' },
  { value: 'today', label: 'Vencen hoy', description: 'Prioridad inmediata', dotClass: 'bg-orange-400', railClass: 'border-l-orange-400', textClass: 'text-orange-700', pillClass: 'bg-orange-100 text-orange-800' },
  { value: 'tomorrow', label: 'Vencen mañana', description: 'Preparar con anticipación', dotClass: 'bg-indigo-400', railClass: 'border-l-indigo-400', textClass: 'text-indigo-700', pillClass: 'bg-indigo-50 text-indigo-700' },
  { value: 'later', label: 'Próximos', description: 'Después de mañana', dotClass: 'bg-slate-300', railClass: 'border-l-slate-300', textClass: 'text-slate-600', pillClass: 'bg-slate-100 text-slate-600' },
];

export const BANDEJA_DEADLINE_FILTERS = LOGISTICS_URGENCIES.filter((item) => (
  item.value === 'today' || item.value === 'tomorrow'
));

export function bandejaDeadlineFilter(urgency: LogisticsUrgency | null): 'today' | 'tomorrow' | null {
  if (urgency === 'today' || urgency === 'tomorrow') return urgency;
  return null;
}

export type BandejaDeadlineDateCount = { date: string | null; count: number };

/** Clave del filtro de plazo para pedidos propios sin fecha prometida (igual que el API). */
export const BANDEJA_UNDATED_KEY = 'sin-plazo';
export const BANDEJA_UNDATED_LABEL = 'Sin plazo';
const DEADLINE_DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

/** Normaliza la clave de plazo: una fecha YYYY-MM-DD o «sin plazo» (null, 'null', vacío). */
export function bandejaDeadlineKey(key?: string | null) {
  const text = String(key ?? '').trim();
  return DEADLINE_DATE_KEY.test(text) ? text : BANDEJA_UNDATED_KEY;
}

function orderDeadlineKey(order: LogisticsOrderLike) {
  const deadline = parseLogisticsDate(order.promisedShippingAt);
  return deadline ? limaDeadlineKey(deadline) : BANDEJA_UNDATED_KEY;
}

export function limaDeadlineKey(date: Date) {
  return limaDateKey(date);
}

export function formatBandejaDeadlineDate(key: string | null | undefined, now: Date) {
  const normalized = bandejaDeadlineKey(key);
  if (normalized === BANDEJA_UNDATED_KEY) return BANDEJA_UNDATED_LABEL;
  const [year, month, day] = normalized.split('-').map(Number);
  if (!year || !month || !day) return BANDEJA_UNDATED_LABEL;
  const label = new Intl.DateTimeFormat('es-PE', {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'long',
    ...(year === Number(limaDateKey(now).slice(0, 4)) ? {} : { year: 'numeric' as const }),
  }).format(new Date(Date.UTC(year, month - 1, day, 12)));
  return label.replace('septiembre', 'setiembre');
}

// Fechas posteriores a mañana en orden, y al final «Sin plazo» si queda algún pedido sin fecha.
export function laterBandejaDeadlineDates(dates: BandejaDeadlineDateCount[], now: Date): Array<{ date: string; count: number }> {
  const tomorrow = limaDateKey(new Date(now.getTime() + 24 * 60 * 60 * 1000));
  const later = new Map<string, number>();
  for (const item of dates) {
    const key = bandejaDeadlineKey(item.date);
    const count = Number(item.count) || 0;
    if (count <= 0 || (key !== BANDEJA_UNDATED_KEY && key <= tomorrow)) continue;
    later.set(key, (later.get(key) || 0) + count);
  }
  return [...later.entries()]
    .map(([date, count]) => ({ date, count }))
    .sort((left, right) => (
      left.date === BANDEJA_UNDATED_KEY ? 1 : right.date === BANDEJA_UNDATED_KEY ? -1 : left.date.localeCompare(right.date)
    ));
}

export function bandejaDeadlineDateCount(dates: BandejaDeadlineDateCount[], key: string) {
  const target = bandejaDeadlineKey(key);
  return dates.reduce((total, item) => total + (bandejaDeadlineKey(item.date) === target ? Number(item.count) || 0 : 0), 0);
}

/** Grupo de la lista para un pedido «Próximos»: su fecha, o «Sin plazo» si no tiene. */
export function laterBandejaGroup(order: LogisticsOrderLike, now: Date) {
  const key = orderDeadlineKey(order);
  return { key, label: formatBandejaDeadlineDate(key, now) };
}

// Agrupa la página visible por urgencia en el orden operativo (vencidos primero).
export function groupLogisticsByUrgency<T extends LogisticsOrderLike>(orders: T[], now: Date) {
  const buckets = new Map<LogisticsUrgency, T[]>(LOGISTICS_URGENCIES.map((item) => [item.value, []]));
  for (const order of orders) buckets.get(logisticsUrgency(order, now))!.push(order);
  return LOGISTICS_URGENCIES
    .map((item) => ({ urgency: item.value, orders: buckets.get(item.value)! }))
    .filter((group) => group.orders.length > 0);
}

const LIMA = 'America/Lima';

const CHANNEL_LABELS: Record<string, string> = {
  falabella: 'Falabella',
  ripley: 'Ripley',
  mercado_libre: 'Mercado Libre',
  manual: 'Tienda',
  external: 'Tienda',
};

const CARRIER_LABELS: Record<string, string> = {
  marvisuar: 'Marvisuar',
  shaloom: 'Shaloom',
  dinsides: 'Dinsides',
  nosotros: 'Express',
  olva: 'Olva',
  otro: 'Otro',
};

export function logisticsChannelLabel(code?: string | null) {
  return CHANNEL_LABELS[String(code || '').trim().toLowerCase()] || String(code || 'Canal');
}

export function logisticsChannelClass(code?: string | null) {
  const value = String(code || '').trim().toLowerCase();
  if (value === 'falabella') return 'border-lime-200 bg-lime-50 text-lime-800';
  if (value === 'ripley') return 'border-violet-200 bg-violet-50 text-violet-800';
  if (value === 'mercado_libre') return 'border-amber-200 bg-amber-50 text-amber-800';
  if (isOwnStoreChannel(value)) return 'border-teal-200 bg-teal-50 text-teal-800';
  return 'border-slate-200 bg-slate-100 text-slate-700';
}

export function logisticsChannelDotClass(code?: string | null) {
  const value = String(code || '').trim().toLowerCase();
  if (value === 'falabella') return 'bg-lime-500';
  if (value === 'ripley') return 'bg-violet-500';
  if (value === 'mercado_libre') return 'bg-amber-500';
  if (isOwnStoreChannel(value)) return 'bg-teal-500';
  return 'bg-slate-400';
}

export function logisticsQuantityLabel(item: { quantity?: number | null }) {
  const quantity = Math.max(1, Number(item.quantity) || 1);
  return `x${quantity}`;
}

/** Pedidos de la tienda que salen por agencia Shalom: llevan tag y etiqueta propia. */
export function isShalomShipment(order: LogisticsOrderLike) {
  const type = String(order.shipping?.type || order.metadata?.delivery || '').trim().toLowerCase();
  const carrier = String(order.shipping?.carrier || order.metadata?.shippingCarrier || '').trim().toLowerCase();
  return type !== 'recojo' && carrier === 'shaloom';
}

export function logisticsDeliveryLabel(order: LogisticsOrderLike) {
  const type = String(order.shipping?.type || order.metadata?.delivery || '').trim().toLowerCase();
  if (type === 'recojo') return 'Recojo';
  const carrier = CARRIER_LABELS[String(order.shipping?.carrier || order.metadata?.shippingCarrier || '').trim().toLowerCase()];
  if (carrier) return carrier;
  if (type === 'envio' || order.shipping?.trackingCode) return 'Envío';
  if (order.channelCode === 'falabella' || order.channelCode === 'ripley' || order.channelCode === 'mercado_libre') return 'Marketplace';
  return '—';
}

export const RIPLEY_LABEL_SOON_COPY = 'Muy pronto.';

function logisticsPrintableStatus(order: LogisticsOrderLike) {
  const status = String(order.fulfillmentStatus || '');
  if (status === 'cancelled' || status === 'failed' || status === 'returned') return false;
  if (status === 'shipped' || status === 'delivered') return false;
  return true;
}

export function logisticsRipleyLabelSoon(order: LogisticsOrderLike) {
  return false;
}

export function canPrintLogisticsLabel(order: LogisticsOrderLike) {
  const channel = String(order.channelCode || '');
  const status = String(order.fulfillmentStatus || '');
  if (!logisticsPrintableStatus(order)) return false;
  if (isStoreApiOrder(order)) {
    return (order.shipping?.type ?? order.metadata?.delivery) === 'envio'
      && order.orderStatus !== 'cancelled'
      && !order.metadata?.storeCancellationHoldAt
      && ['pending', 'preparing', 'ready_to_ship'].includes(status);
  }
  if (isOwnStoreChannel(channel)) return true;
  if (channel === 'falabella') return status === 'ready_to_ship' && order.companyId != null;
  if (channel === 'mercado_libre') {
    const shippingId = String(order.metadata?.shippingId || '').trim();
    const shippingMode = String(order.metadata?.shippingMode || '').trim().toLowerCase();
    const logisticType = String(order.metadata?.logisticType || '').trim().toLowerCase();
    const substatus = String(order.metadata?.shippingSubstatus || '').trim().toLowerCase();
    return status === 'ready_to_ship' && order.companyId != null && Boolean(shippingId)
      && shippingMode === 'me2'
      && ['cross_docking', 'drop_off', 'xd_drop_off', 'self_service'].includes(logisticType)
      && ['ready_to_print', 'printed', 'ready_for_dropoff', 'ready_for_pickup'].includes(substatus);
  }
  return false;
}

const MERCADO_LIBRE_SELLER_DISPATCH_TYPES = new Set(['drop_off', 'xd_drop_off', 'self_service', 'cross_docking']);

/** ME2: el vendedor lleva el paquete al punto de entrega (drop off / cross docking). */
export function sellerDispatchesMercadoLibre(logisticType?: string | null) {
  return MERCADO_LIBRE_SELLER_DISPATCH_TYPES.has(String(logisticType || '').trim().toLowerCase());
}

/**
 * Etiqueta operativa para la fila: ME2 con drop off se despacha en el punto de
 * entrega; el envío personalizado se coordina con el comprador (suele escribir).
 */
export function mercadoLibreDispatchLabel(
  shippingMode?: string | null,
  logisticType?: string | null,
): 'Despachas tú' | 'Coordina entrega' | null {
  if (sellerDispatchesMercadoLibre(logisticType)) return 'Despachas tú';
  if (String(shippingMode || '').trim().toLowerCase() === 'custom') return 'Coordina entrega';
  return null;
}

/** Distrito o ciudad, para la línea corta de la fila. */
export function logisticsAddressShort(
  shipping?: { district?: string | null; city?: string | null } | null,
) {
  return String(shipping?.district || shipping?.city || '').trim();
}

/** Dirección completa para el tooltip de la fila. */
export function logisticsAddressTitle(
  shipping?: { address?: string | null; district?: string | null; city?: string | null; region?: string | null } | null,
) {
  return [shipping?.address, shipping?.district || shipping?.city, shipping?.region]
    .map((value) => String(value || '').trim())
    .filter(Boolean)
    .join(' · ');
}

export function mercadoLibreDispatchCopy(shippingMode?: string | null, logisticType?: string | null) {
  const type = String(logisticType || '').trim().toLowerCase();
  if (type === 'cross_docking') return 'Tú despachas: deja el paquete en el punto de Mercado Envíos.';
  if (MERCADO_LIBRE_SELLER_DISPATCH_TYPES.has(type)) return 'Tú despachas: lleva el paquete al punto de entrega.';
  if (String(shippingMode || '').trim().toLowerCase() === 'custom') {
    return 'Envío personalizado: coordina la entrega con el comprador.';
  }
  return 'Despacho por Mercado Envíos.';
}

/** Línea corta de entrega para filas: distrito/ciudad · región. */
export function logisticsAddressSummary(
  shipping?: { district?: string | null; city?: string | null; region?: string | null } | null,
) {
  return [shipping?.district || shipping?.city, shipping?.region]
    .map((value) => String(value || '').trim())
    .filter(Boolean)
    .join(' · ');
}

export function canMarkLogisticsReady(order: LogisticsOrderLike) {  const channel = String(order.channelCode || '');
  if (channel !== 'falabella' && channel !== 'ripley') return false;
  return order.companyId != null
    && Boolean(order.externalOrderId)
    && (order.fulfillmentStatus === 'pending' || order.fulfillmentStatus === 'preparing');
}

export function canMarkLogisticsDelivered(order: LogisticsOrderLike) {
  if (String(order.channelCode || '') !== 'manual' || isManualDinsidesDelivery(order)) return false;
  const status = String(order.fulfillmentStatus || '');
  return status === 'pending' || status === 'preparing' || status === 'ready_to_ship';
}

export function isStorePickup(order: LogisticsOrderLike) {
  return String(order.shipping?.type || order.metadata?.delivery || '').trim().toLowerCase() === 'recojo';
}

/** Pedido web nuevo: el operador lo confirma antes de prepararlo. */
export function canConfirmStoreOrder(order: LogisticsOrderLike) {
  return isStoreApiOrder(order) && String(order.fulfillmentStatus || '') === 'pending';
}

/** Un solo paso, como «Marcar listo» de Falabella: confirma y deja el pedido listo para enviar. */
export function canMarkStoreReady(order: LogisticsOrderLike) {
  const status = String(order.fulfillmentStatus || '');
  return isStoreApiOrder(order) && (status === 'pending' || status === 'preparing');
}

/** Solo los envíos pasan por "Enviado"; el recojo va de listo a recogido. */
export function canMarkStoreShipped(order: LogisticsOrderLike) {
  return isStoreApiOrder(order) && !isStorePickup(order) && String(order.fulfillmentStatus || '') === 'ready_to_ship';
}

export function canMarkStoreDelivered(order: LogisticsOrderLike) {
  if (!isStoreApiOrder(order)) return false;
  const status = String(order.fulfillmentStatus || '');
  return isStorePickup(order) ? status === 'ready_to_ship' : status === 'shipped';
}

export type StoreStep = 'confirm' | 'ready' | 'ship' | 'deliver';

export function storeReadyLabel(order: LogisticsOrderLike) {
  return isStorePickup(order) ? 'Listo para recoger' : 'Marcar listo';
}

export function storeDeliverLabel(order: LogisticsOrderLike) {
  return isStorePickup(order) ? 'Recogido' : 'Entregado';
}

/** Siguiente paso del pedido web, o null si no queda ninguno en Zentofact. */
export function nextStoreStep(order: LogisticsOrderLike): { step: StoreStep; label: string } | null {
  if (canMarkStoreReady(order)) return { step: 'ready', label: storeReadyLabel(order) };
  if (canMarkStoreShipped(order)) return { step: 'ship', label: 'Enviado' };
  if (canMarkStoreDelivered(order)) return { step: 'deliver', label: storeDeliverLabel(order) };
  return null;
}

export function storeStepSuccessCopy(step: StoreStep, order: LogisticsOrderLike & { externalOrderNumber?: string | null }) {
  const number = String(order.externalOrderNumber || '').trim() || 'El pedido';
  if (step === 'confirm') return `${number} quedó confirmado.`;
  if (step === 'ready') return isStorePickup(order) ? `${number} está listo para recoger.` : `${number} está listo para enviar.`;
  if (step === 'ship') return `${number} quedó enviado.`;
  return isStorePickup(order) ? `${number} quedó recogido.` : `${number} quedó entregado.`;
}

export const STORE_SHIPPING_CARRIERS: Array<{ value: string; label: string }> = [
  { value: 'shaloom', label: 'Shalom' },
  { value: 'olva', label: 'Olva' },
  { value: 'marvisuar', label: 'Marvisuar' },
  { value: 'dinsides', label: 'Dinsides' },
  { value: 'nosotros', label: 'Express' },
  { value: 'otro', label: 'Otro' },
];

export type StoreShipInput = { carrier: string; trackingNumber: string; trackingUrl: string };

/** Valida el formulario de "Enviado". Devuelve el mensaje de error o null. */
export function storeShipInputError(input: StoreShipInput) {
  if (!STORE_SHIPPING_CARRIERS.some((carrier) => carrier.value === input.carrier)) return 'Elige el transportista.';
  const url = String(input.trackingUrl || '').trim();
  if (url && !/^https?:\/\/\S+$/i.test(url)) return 'La URL de seguimiento debe empezar con http:// o https://.';
  if (String(input.trackingNumber || '').trim().length > 120) return 'El número de seguimiento es muy largo.';
  return null;
}

export function canMarkFalabellaReady(order: LogisticsOrderLike) {
  return order.channelCode === 'falabella' && canMarkLogisticsReady(order);
}

export function logisticsItemSku(item: { mainSku?: string | null; sku?: string | null }) {
  return String(item.mainSku || item.sku || '').trim() || null;
}

export function labelWasPrinted(order: LogisticsOrderLike) {
  return Number(order.labelPrint?.printCount || 0) > 0;
}

export function labelPrintTooltip(order: LogisticsOrderLike) {
  if (!labelWasPrinted(order)) return 'Esta etiqueta todavía no ha sido impresa.';
  const count = Number(order.labelPrint?.printCount || 0);
  const when = order.labelPrint?.lastPrintedAt ? ` el ${formatLogisticsDateTime(order.labelPrint.lastPrintedAt)}` : '';
  return `Etiqueta impresa${when}. ${count === 1 ? 'Se imprimió 1 vez.' : `Se imprimió ${count} veces.`}`;
}

export function parseLogisticsDate(value?: string | null) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function limaDateKey(date: Date) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: LIMA, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

export function formatLogisticsDateTime(value?: string | null) {
  const date = parseLogisticsDate(value);
  if (!date) return 'Sin fecha';
  return new Intl.DateTimeFormat('es-PE', {
    timeZone: LIMA,
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function formatLogisticsTime(value?: string | null) {
  const date = parseLogisticsDate(value);
  if (!date) return '';
  return new Intl.DateTimeFormat('es-PE', { timeZone: LIMA, hour: 'numeric', minute: '2-digit' }).format(date);
}

export function logisticsUrgency(order: LogisticsOrderLike, now: Date): LogisticsUrgency {
  const deadline = parseLogisticsDate(order.promisedShippingAt);
  if (!deadline) return 'later';
  const deadlineDay = limaDateKey(deadline);
  const today = limaDateKey(now);
  if (deadlineDay < today) return 'overdue';
  if (deadlineDay === today) return 'today';
  if (deadlineDay === limaDateKey(new Date(now.getTime() + 24 * 60 * 60 * 1000))) return 'tomorrow';
  return 'later';
}

export function isActiveLogisticsDeadline(order: LogisticsOrderLike, _now?: Date) {
  return Boolean(parseLogisticsDate(order.promisedShippingAt));
}

export function logisticsElapsedLabel(value: string | null | undefined, now: Date) {
  const date = parseLogisticsDate(value);
  if (!date) return '';
  const minutes = Math.max(0, Math.floor((now.getTime() - date.getTime()) / 60_000));
  if (minutes < 60) return `hace ${Math.max(1, minutes)} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `hace ${hours} h`;
  const days = Math.floor(hours / 24);
  return `hace ${days} día${days === 1 ? '' : 's'}`;
}

export function logisticsDeadlineLabel(order: LogisticsOrderLike, now: Date) {
  const deadline = parseLogisticsDate(order.promisedShippingAt);
  if (!deadline) return BANDEJA_UNDATED_LABEL;
  const urgency = logisticsUrgency(order, now);
  if (urgency === 'overdue') {
    const minutes = Math.max(1, Math.floor((now.getTime() - deadline.getTime()) / 60_000));
    if (minutes < 60) return `Venció hace ${minutes} min`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `Venció hace ${hours} h`;
    const days = Math.floor(hours / 24);
    return `Venció hace ${days} día${days === 1 ? '' : 's'}`;
  }
  if (urgency === 'today') return `Hoy · ${formatLogisticsTime(order.promisedShippingAt)}`;
  if (urgency === 'tomorrow') return `Mañana · ${formatLogisticsTime(order.promisedShippingAt)}`;
  return formatLogisticsDateTime(order.promisedShippingAt);
}

// Hora en que el pedido apareció por primera vez en Zentofact (sync o webhook),
// con el mismo formato que el plazo: "Hoy · 3:25 p. m." o "2 dic., 3:25 p. m.".
export function logisticsArrivalLabel(value: string | null | undefined, now: Date) {
  const date = parseLogisticsDate(value);
  if (!date) return '';
  if (limaDateKey(date) === limaDateKey(now)) return `Hoy · ${formatLogisticsTime(value)}`;
  return formatLogisticsDateTime(value);
}

export function logisticsUrgencyMeta(urgency: LogisticsUrgency) {
  return LOGISTICS_URGENCIES.find((item) => item.value === urgency) || LOGISTICS_URGENCIES[3];
}

export type LogisticsNextStep =
  | { kind: 'print'; label: 'Imprimir' | 'Reimprimir' }
  | { kind: 'soon'; label: 'Imprimir' }
  | { kind: 'ready'; label: 'Marcar listo' | 'Agendar recojo' }
  | { kind: 'deliver'; label: 'Marcar entregado' }
  | { kind: 'store'; step: StoreStep; label: string }
  | { kind: 'wait'; label: string }
  | { kind: 'view'; label: 'Ver detalle' };

export function logisticsNextStep(order: LogisticsOrderLike): LogisticsNextStep {
  const status = String(order.fulfillmentStatus || '');
  if (status === 'delivered' || (status === 'shipped' && !canMarkStoreDelivered(order))) return { kind: 'view', label: 'Ver detalle' };
  if (canMarkLogisticsDelivered(order)) return { kind: 'deliver', label: 'Marcar entregado' };
  const store = nextStoreStep(order);
  if (store) return { kind: 'store', step: store.step, label: store.label };
  if (canMarkLogisticsReady(order)) return { kind: 'ready', label: logisticsReadyActionLabel(order) };
  if (logisticsRipleyLabelSoon(order)) return { kind: 'soon', label: 'Imprimir' };
  if (canPrintLogisticsLabel(order)) return { kind: 'print', label: labelWasPrinted(order) ? 'Reimprimir' : 'Imprimir' };
  if (order.channelCode === 'falabella') return { kind: 'wait', label: 'Sin seller' };
  if (order.channelCode === 'ripley') return { kind: 'wait', label: 'Gestionar en Ripley' };
  if (order.channelCode === 'mercado_libre') return { kind: 'wait', label: order.companyId == null ? 'Sin seller' : 'Esperando etiqueta' };
  return { kind: 'view', label: 'Ver detalle' };
}

export function logisticsReadyActionLabel(order: LogisticsOrderLike) {
  return order.channelCode === 'ripley' ? 'Agendar recojo' : 'Marcar listo';
}

export function logisticsBulkReadyActionLabel(orders: LogisticsOrderLike[]) {
  const count = orders.length;
  if (count > 0 && orders.every((order) => order.channelCode === 'ripley')) {
    return `Agendar ${count} ${count === 1 ? 'recojo' : 'recojos'}`;
  }
  return `Marcar ${count} ${count === 1 ? 'listo' : 'listos'}`;
}

export type LogisticsFlowStep = { label: string; state: 'done' | 'current' | 'todo' };

export function logisticsFlowSteps(order: LogisticsOrderLike): LogisticsFlowStep[] {
  const status = String(order.fulfillmentStatus || '');
  const shipped = status === 'shipped' || status === 'delivered';
  if (order.channelCode === 'falabella') {
    const ready = status === 'ready_to_ship' || shipped;
    return [
      { label: 'Empacar', state: ready ? 'done' : 'current' },
      { label: 'Marcar listo', state: ready ? 'done' : 'todo' },
      { label: 'Etiqueta', state: shipped ? 'done' : ready ? 'current' : 'todo' },
    ];
  }
  if (order.channelCode === 'ripley') {
    const ready = status === 'ready_to_ship' || shipped;
    return [
      { label: 'Empacar', state: ready ? 'done' : 'current' },
      { label: 'Confirmar recojo', state: ready ? 'done' : 'todo' },
      { label: 'Etiqueta', state: shipped ? 'done' : 'todo' },
    ];
  }
  if (order.channelCode === 'mercado_libre') {
    const ready = status === 'ready_to_ship' || shipped;
    const printed = labelWasPrinted(order);
    return [
      { label: 'Pedido confirmado', state: 'done' },
      { label: 'Etiqueta ME2', state: shipped || printed ? 'done' : ready ? 'current' : 'todo' },
      { label: 'Despachar', state: shipped ? 'done' : printed ? 'current' : 'todo' },
    ];
  }
  if (isStoreApiOrder(order)) {
    const storeSequence = ['pending', 'preparing', 'ready_to_ship', 'shipped', 'delivered'];
    const at = storeSequence.indexOf(status);
    const stateFor = (index: number): LogisticsFlowStep['state'] => (at > index ? 'done' : at === index ? 'current' : 'todo');
    const steps: LogisticsFlowStep[] = [
      { label: 'Confirmar', state: stateFor(0) },
      { label: 'Preparar', state: stateFor(1) },
    ];
    if (isStorePickup(order)) {
      steps.push({ label: 'Recoger', state: status === 'delivered' ? 'done' : at >= 2 ? 'current' : 'todo' });
    } else {
      steps.push({ label: 'Enviar', state: stateFor(2) });
      steps.push({ label: 'Entregar', state: status === 'delivered' ? 'done' : status === 'shipped' ? 'current' : 'todo' });
    }
    return steps;
  }
  return [
    { label: 'Empacar', state: shipped ? 'done' : 'current' },
    { label: 'Entregar', state: shipped ? 'done' : 'todo' },
  ];
}

export function logisticsFlowCopy(order: LogisticsOrderLike) {
  const status = String(order.fulfillmentStatus || '');
  if (!isStoreApiOrder(order) && (status === 'shipped' || status === 'delivered')) return 'El pedido ya salió del almacén. No hace falta volver a imprimir.';
  if (order.channelCode === 'falabella') {
    if (canPrintLogisticsLabel(order)) return 'Falabella confirmó el pedido como listo. Imprime la etiqueta.';
    if (canMarkFalabellaReady(order)) return 'Empaca todos los productos y confirma que está listo para habilitar la etiqueta de Falabella.';
    return 'Este pedido no tiene seller asociado; revísalo en Todos los pedidos.';
  }
  if (order.channelCode === 'ripley') {
    if (canMarkLogisticsReady(order)) {
      return 'Empaca todos los productos y confirma en Mirakl que el pedido está listo para recojo. La etiqueta se obtiene en Seller Center.';
    }
    return 'El pedido ya está confirmado en Mirakl. La etiqueta se obtiene en Seller Center.';
  }
  if (order.channelCode === 'mercado_libre') {
    if (canPrintLogisticsLabel(order)) return 'Mercado Envíos habilitó la etiqueta. Imprímela y pégala en el bulto.';
    return 'Mercado Libre confirma el pago automáticamente. Espera a que Mercado Envíos habilite la etiqueta.';
  }
  if (isStoreApiOrder(order)) {
    if (canMarkStoreReady(order)) {
      return isStorePickup(order)
        ? 'Empaca el pedido y márcalo listo para recoger: la tienda avisa al cliente.'
        : 'Empaca el pedido y márcalo listo. Si necesitas guía, puedes imprimirla.';
    }
    if (canMarkStoreShipped(order)) return 'Entrega el bulto al transportista y registra el número de seguimiento.';
    if (canMarkStoreDelivered(order)) {
      return isStorePickup(order) ? 'Marca recogido cuando el cliente se lleve el pedido.' : 'Marca entregado cuando el cliente reciba el pedido.';
    }
    if (status === 'delivered') return 'El pedido ya se entregó.';
  }
  if (status === 'shipped' || status === 'delivered') return 'El pedido ya salió del almacén. No hace falta volver a imprimir.';
  if (canMarkLogisticsDelivered(order)) {
    return 'Empaca el pedido y márcalo entregado cuando salga de la bodega.';
  }
  if (labelWasPrinted(order)) return 'La etiqueta ya se imprimió. Pega la etiqueta y entrega el bulto al repartidor o al cliente.';
  return 'Empaca los productos. Si necesitas guía, puedes imprimirla.';
}

export function logisticsCountLabel(stage: LogisticsStage, count: number) {
  if (stage === 'pending') return `${count} pedido${count === 1 ? '' : 's'}`;
  return `${count} etiqueta${count === 1 ? '' : 's'}`;
}

export function pendingDeadlineHelper(orders: LogisticsOrderLike[], now: Date) {
  let overdue = 0;
  let today = 0;
  let tomorrow = 0;
  let later = 0;
  for (const order of orders) {
    if (!isActiveLogisticsDeadline(order, now)) continue;
    const urgency = logisticsUrgency(order, now);
    if (urgency === 'overdue') overdue += 1;
    else if (urgency === 'today') today += 1;
    else if (urgency === 'tomorrow') tomorrow += 1;
    else later += 1;
  }
  const parts: string[] = [];
  if (overdue) parts.push(`${overdue} vencido${overdue === 1 ? '' : 's'}`);
  if (today) parts.push(`${today} hoy`);
  if (tomorrow) parts.push(`${tomorrow} mañana`);
  if (!parts.length && later) parts.push(`${later} próximo${later === 1 ? '' : 's'}`);
  return parts.join(' · ') || 'Nada por preparar';
}

export function readyPrintHelper(orders: LogisticsOrderLike[]) {
  const toPrint = orders.filter((order) => canPrintLogisticsLabel(order) && !labelWasPrinted(order)).length;
  const printed = orders.filter(labelWasPrinted).length;
  if (toPrint) return `${toPrint} por imprimir`;
  if (printed) return printed === 1 ? 'Ya impresa' : 'Ya impresas';
  return 'Nada por enviar';
}

export function logisticsUpdatedClock(updatedAt?: Date | null) {
  if (!updatedAt) return '';
  return new Intl.DateTimeFormat('es-PE', {
    timeZone: LIMA,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(updatedAt);
}

export function logisticsEmptyCopy(stage: LogisticsStage, urgency?: LogisticsUrgency | null, deadlineLabel?: string | null) {
  if (deadlineLabel && stage !== 'shipped') {
    return `Ningún pedido el ${deadlineLabel}. Quita el filtro de fecha para ver el resto.`;
  }
  if (urgency && stage !== 'shipped') {
    const meta = logisticsUrgencyMeta(urgency);
    return `Ningún pedido en “${meta.label}”. Quita el filtro de prioridad para ver el resto.`;
  }
  if (stage === 'pending') return 'Nada que preparar con estos filtros.';
  if (stage === 'ready') return 'No hay pedidos confirmados.';
  return 'No hay envíos recientes.';
}

export function remainingReadyToPrint(counts: { readyUnprinted?: number | null; ready?: number | null }) {
  if (counts.readyUnprinted == null) return Math.max(0, Number(counts.ready || 0));
  return Math.max(0, Number(counts.readyUnprinted) || 0);
}

export function logisticsSkippedNotice(skipped: Array<{ id: number; reason: string }>) {
  if (!skipped.length) return '';
  if (skipped.length === 1) return skipped[0].reason;
  return `${skipped.length} pedidos no se imprimieron.`;
}

export function logisticsPrintSuccessCopy(result: { labelCount?: number }) {
  const labels = Number(result.labelCount || 0);
  const labelCopy = `${labels} etiqueta${labels === 1 ? '' : 's'}`;
  return `Listo. ${labelCopy}.`;
}

export function logisticsBulkReadySummary(total: number, failed: number) {
  if (!failed) return `${total} pedido${total === 1 ? '' : 's'} marcado${total === 1 ? '' : 's'} listo${total === 1 ? '' : 's'} para enviar.`;
  const ok = total - failed;
  return `${ok} marcado${ok === 1 ? '' : 's'}; ${failed} no pudo${failed === 1 ? '' : 'ieron'} actualizarse.`;
}

export type LogisticsInboxSnapshot = {
  orders: Array<{
    id: number;
    promisedShippingAt?: string | null;
    fulfillmentStatus?: string | null;
    labelPrint?: { printCount?: number | null } | null;
  }>;
  counts: {
    pending: number;
    ready: number;
    readyUnprinted?: number;
    shipped: number;
    dates?: BandejaDeadlineDateCount[];
  };
  totalCount: number;
};

// Quita de pendientes los pedidos que ya se marcaron listos, como en la bandeja Falabella.
export function applyLogisticsReadyToInbox<T extends LogisticsInboxSnapshot>(
  inbox: T | undefined,
  orderIds: Iterable<number>,
): T | undefined {
  if (!inbox) return inbox;
  const ids = new Set(orderIds);
  if (!ids.size) return inbox;
  const remaining = inbox.orders.filter((order) => !ids.has(order.id));
  const removed = inbox.orders.filter((order) => ids.has(order.id));
  if (!removed.length) return inbox;
  const dates = (inbox.counts.dates || []).map((item) => ({ ...item }));
  for (const order of removed) {
    const key = orderDeadlineKey(order);
    const item = dates.find((row) => bandejaDeadlineKey(row.date) === key);
    if (item) item.count = Math.max(0, item.count - 1);
  }
  return {
    ...inbox,
    orders: remaining,
    totalCount: Math.max(0, Number(inbox.totalCount) - removed.length),
    counts: {
      ...inbox.counts,
      pending: Math.max(0, Number(inbox.counts.pending) - removed.length),
      ready: Number(inbox.counts.ready) + removed.length,
      readyUnprinted: Number(inbox.counts.readyUnprinted || 0) + removed.length,
      dates: dates.filter((item) => item.count > 0),
    },
  };
}

export function applyLogisticsDeliveredToInbox<T extends LogisticsInboxSnapshot>(
  inbox: T | undefined,
  orderIds: Iterable<number>,
): T | undefined {
  if (!inbox) return inbox;
  const ids = new Set(orderIds);
  if (!ids.size) return inbox;
  const remaining = inbox.orders.filter((order) => !ids.has(order.id));
  const removed = inbox.orders.filter((order) => ids.has(order.id));
  if (!removed.length) return inbox;
  const dates = (inbox.counts.dates || []).map((item) => ({ ...item }));
  let pendingRemoved = 0;
  let readyRemoved = 0;
  let readyUnprintedRemoved = 0;
  for (const order of removed) {
    if (String(order.fulfillmentStatus || '') === 'ready_to_ship') {
      readyRemoved += 1;
      if (!labelWasPrinted(order)) readyUnprintedRemoved += 1;
    } else pendingRemoved += 1;
    const key = orderDeadlineKey(order);
    const item = dates.find((row) => bandejaDeadlineKey(row.date) === key);
    if (item) item.count = Math.max(0, item.count - 1);
  }
  return {
    ...inbox,
    orders: remaining,
    totalCount: Math.max(0, Number(inbox.totalCount) - removed.length),
    counts: {
      ...inbox.counts,
      pending: Math.max(0, Number(inbox.counts.pending) - pendingRemoved),
      ready: Math.max(0, Number(inbox.counts.ready) - readyRemoved),
      readyUnprinted: Math.max(0, Number(inbox.counts.readyUnprinted || 0) - readyUnprintedRemoved),
      shipped: Number(inbox.counts.shipped || 0) + removed.length,
      dates: dates.filter((item) => item.count > 0),
    },
  };
}

export function logisticsDeliverConfirmCopy() {
  return 'Confirmas que este pedido propio ya se entregó. Sale de la bandeja.';
}

export function logisticsDeliverSuccessCopy(order: LogisticsOrderLike & { externalOrderNumber?: string | null }) {
  const number = String(order.externalOrderNumber || '').trim() || 'El pedido';
  return `${number} quedó entregado.`;
}

export function logisticsBulkDeliverConfirmCopy(count: number) {
  return `Confirma que ${count === 1 ? 'este pedido propio ya se entregó' : `estos ${count} pedidos propios ya se entregaron`}.`;
}

export function logisticsBulkDeliverSummary(total: number, failed: number) {
  if (!failed) return `${total} pedido${total === 1 ? '' : 's'} marcado${total === 1 ? '' : 's'} como entregado${total === 1 ? '' : 's'}.`;
  const ok = total - failed;
  return `${ok} entregado${ok === 1 ? '' : 's'}; ${failed} no pudo${failed === 1 ? '' : 'ieron'} actualizarse.`;
}

export function logisticsReadyConfirmCopy(order: LogisticsOrderLike) {
  if (order.channelCode === 'ripley') {
    return 'Mirakl confirmará el pedido como listo para recojo en Ripley.';
  }
  return 'Falabella dejará este pedido en listo para enviar y descontará el stock.';
}

export function logisticsReadySuccessCopy(order: LogisticsOrderLike & { externalOrderNumber?: string | null }) {
  const number = String(order.externalOrderNumber || '').trim() || 'El pedido';
  if (order.channelCode === 'ripley') {
    return `${number} quedó confirmado en Ripley y listo para recojo.`;
  }
  return `${number} quedó listo para enviar. Ya puedes imprimir la etiqueta.`;
}

export function logisticsBulkReadyConfirmCopy(orders: LogisticsOrderLike[]) {
  const ripley = orders.filter((order) => order.channelCode === 'ripley').length;
  const falabella = orders.filter((order) => order.channelCode === 'falabella').length;
  if (ripley && falabella) return 'Falabella confirma listo. Ripley confirma el recojo en Mirakl.';
  if (ripley) return 'Ripley confirma estos pedidos como listos para recojo en Mirakl.';
  return 'Falabella descontará el stock y habilitará las etiquetas.';
}

const MARKETPLACE_IMAGE_HOST = /(^|\.)(falabella\.com|ripley\.com(\.pe)?|mirakl\.net|mirakl\.com)$/i;

export function isMarketplaceImageHost(hostname: string) {
  return MARKETPLACE_IMAGE_HOST.test(hostname);
}

export function productImageSrc(url?: string | null, shopSku?: string | null) {
  const sku = String(shopSku || '').trim();
  const fallback = sku && /^[A-Za-z0-9_-]+$/.test(sku) ? `https://media.falabella.com/falabellaPE/${sku}_01` : '';
  const value = String(url || '').trim() || fallback;
  if (!value) return '';
  try {
    const parsed = new URL(value);
    if (parsed.protocol === 'https:' && isMarketplaceImageHost(parsed.hostname)) {
      return `/catalog/image?url=${encodeURIComponent(value)}`;
    }
  } catch {
    return value;
  }
  return value;
}

export function productImageCandidates(url?: string | null, shopSku?: string | null) {
  const sku = String(shopSku || '').trim();
  const falabellaVariants = sku && /^[A-Za-z0-9_-]+$/.test(sku)
    ? [
        `https://media.falabella.com/falabellaPE/${sku}_01`,
        `https://media.falabella.com/falabellaPE/${sku}_1`,
      ]
    : [];
  return [...new Set([
    productImageSrc(url),
    ...falabellaVariants.map((imageUrl) => productImageSrc(imageUrl)),
  ].filter(Boolean))];
}

export const PDF_POPUP_BLOCKED_COPY = 'Permite las ventanas emergentes para ver el PDF.';

export function pdfPreviewLoadingHtml(labelCount = 0) {
  const count = Number.isFinite(labelCount) ? Math.max(0, Math.floor(labelCount)) : 0;
  const countLabel = count === 1 ? '1 etiqueta' : count > 1 ? `${count} etiquetas` : '';
  const bars = [2, 1, 3, 1, 1, 2, 1, 4, 1, 2, 1, 1, 3, 2, 1, 2, 1, 4, 1, 1, 2, 3, 1, 2, 1, 1, 3, 1]
    .map((width) => `<i style="width:${width}px"></i>`)
    .join('');
  return `<!doctype html>
<html lang="es">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Armando las etiquetas</title>
    <style>
      * { box-sizing: border-box; }
      html, body { height: 100%; }
      body {
        margin: 0;
        min-height: 100dvh;
        display: grid;
        place-items: center;
        background: #f5f5f4;
        color: #1c1917;
        font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      }
      main {
        width: min(92vw, 420px);
        padding: 44px 36px 32px;
        border: 1px solid #e7e5e4;
        border-radius: 20px;
        background: #fff;
        box-shadow: 0 24px 60px rgba(28, 25, 23, .10);
        text-align: center;
      }
      .press {
        position: relative;
        width: 112px;
        height: 148px;
        margin: 0 auto 28px;
      }
      .ghost {
        position: absolute;
        inset: 8px 6px -8px;
        border-radius: 10px;
        background: #fff;
        border: 1px solid #e7e5e4;
        transform: rotate(4deg);
      }
      .ghost:first-child { transform: rotate(-5deg); inset: 10px 8px -6px; background: #fafaf9; }
      .label {
        position: absolute;
        inset: 0;
        overflow: hidden;
        border-radius: 10px;
        background: #fff;
        border: 1px solid #d6d3d1;
        box-shadow: 0 10px 24px rgba(28, 25, 23, .10);
        animation: feed 2.4s cubic-bezier(0.23, 1, 0.32, 1) infinite;
      }
      .band {
        height: 18px;
        background: #132238;
      }
      .pad { padding: 10px 12px 12px; }
      .barcode {
        display: flex;
        align-items: stretch;
        justify-content: space-between;
        height: 42px;
        margin-bottom: 12px;
      }
      .barcode i { display: block; height: 100%; background: #132238; border-radius: 0.5px; }
      .lines { display: grid; gap: 7px; }
      .lines b {
        display: block;
        height: 6px;
        border-radius: 3px;
        background: #e7e5e4;
      }
      .lines b:nth-child(1) { width: 82%; }
      .lines b:nth-child(2) { width: 64%; }
      .lines b:nth-child(3) { width: 46%; }
      .mask {
        position: absolute;
        inset: 0;
        background: #fff;
        animation: wipe 2.4s linear infinite;
      }
      .head {
        position: absolute;
        top: 0;
        left: -10px;
        right: -10px;
        height: 2px;
        background: #2864F0;
        box-shadow: 0 0 12px 2px rgba(40, 100, 240, .45);
      }
      h1 { margin: 0; font-size: 22px; line-height: 1.2; letter-spacing: -.02em; font-weight: 650; }
      p { margin: 10px auto 0; max-width: 280px; color: #78716c; font-size: 14px; line-height: 1.5; }
      .progress {
        width: min(100%, 280px);
        height: 5px;
        margin: 20px auto 0;
        overflow: hidden;
        border-radius: 999px;
        background: #e7e5e4;
      }
      .progress span {
        display: block;
        width: var(--progress, 0%);
        height: 100%;
        border-radius: inherit;
        background: #2864f0;
        transition: width 240ms cubic-bezier(0.23, 1, 0.32, 1);
      }
      .count {
        display: ${countLabel ? 'inline-flex' : 'none'};
        min-width: 74px;
        justify-content: center;
        margin-top: 14px;
        padding: 6px 11px;
        border-radius: 999px;
        background: #f5f5f4;
        color: #57534e;
        font-size: 12px;
        font-weight: 650;
      }
      @keyframes feed {
        0% { opacity: 0; transform: translateY(12px); }
        12% { opacity: 1; transform: translateY(0); }
        78% { opacity: 1; transform: translateY(0); }
        92% { opacity: 0; transform: translateY(-10px); }
        100% { opacity: 0; transform: translateY(12px); }
      }
      @keyframes wipe {
        0%, 12% { transform: translateY(0); }
        70% { transform: translateY(100%); }
        100% { transform: translateY(100%); }
      }
      @media (prefers-reduced-motion: reduce) {
        .label, .mask { animation: none; }
        .progress span { transition: none; }
        .label { opacity: 1; transform: none; }
        .mask { transform: translateY(100%); }
      }
    </style>
  </head>
  <body>
    <main role="status" aria-live="polite">
      <div class="press" aria-hidden="true">
        <div class="ghost"></div>
        <div class="ghost"></div>
        <div class="label">
          <div class="band"></div>
          <div class="pad">
            <div class="barcode">${bars}</div>
            <div class="lines"><b></b><b></b><b></b></div>
          </div>
          <div class="mask"><div class="head"></div></div>
        </div>
      </div>
      <h1 id="print-progress-title">Armando las etiquetas</h1>
      <p id="print-progress-detail">Preparando el archivo de impresión.</p>
      <div class="progress" aria-hidden="true"><span id="print-progress-bar"></span></div>
      <span class="count" id="print-progress-count">${countLabel ? `0 de ${count}` : ''}</span>
    </main>
  </body>
</html>`;
}

export function openPdfPreviewTab(labelCount = 0) {
  const preview = window.open('', '_blank');
  if (!preview) return null;
  preview.opener = null;
  preview.document.open();
  preview.document.write(pdfPreviewLoadingHtml(labelCount));
  preview.document.close();
  return preview;
}

export function updatePdfPreviewProgress(
  preview: Window | null,
  progress: { current: number; total: number; orderNumber?: string | null },
) {
  if (!preview || preview.closed) return;
  const total = Math.max(1, Math.floor(progress.total));
  const current = Math.min(total, Math.max(1, Math.floor(progress.current)));
  try {
    const title = preview.document.getElementById('print-progress-title');
    const detail = preview.document.getElementById('print-progress-detail');
    const count = preview.document.getElementById('print-progress-count');
    const bar = preview.document.getElementById('print-progress-bar');
    if (title) title.textContent = total === 1 ? 'Armando la etiqueta' : `Armando la etiqueta ${current} de ${total}`;
    if (detail) detail.textContent = progress.orderNumber
      ? `Pedido ${progress.orderNumber}`
      : 'Preparando el archivo de impresión.';
    if (count) count.textContent = `${current} de ${total}`;
    bar?.style.setProperty('--progress', `${Math.round((current / total) * 100)}%`);
    preview.document.title = total === 1 ? 'Armando la etiqueta' : `Etiqueta ${current} de ${total}`;
  } catch {
    // La pestaña puede cerrarse o navegar al PDF mientras llega el último evento.
  }
}

export function pdfObjectUrlFromBase64(base64: string) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
}

export function showPdfInTab(preview: Window | null, base64: string) {
  const url = pdfObjectUrlFromBase64(base64);
  if (preview && !preview.closed) {
    preview.location.replace(url);
    window.setTimeout(() => URL.revokeObjectURL(url), 5 * 60_000);
    return true;
  }
  const next = window.open(url, '_blank');
  if (next) next.opener = null;
  window.setTimeout(() => URL.revokeObjectURL(url), 5 * 60_000);
  return Boolean(next);
}
