import { todayInLima } from './documentDateRange.ts';

/**
 * Columnas visibles de la bandeja multicanal. El seller va debajo del número de pedido;
 * pago y entrega van como tags; la dirección vive en el detalle.
 */
export const MANAGED_ORDER_TABLE_COLUMNS = [
  'order',
  'product',
  'customer',
  'payment',
  'status',
  'total',
  'actions',
] as const;

/** Etapas operativas que agrupan los estados de despacho para filtrar la bandeja. */
export const MANAGED_ORDER_STAGES = [
  { value: 'to_prepare', label: 'Por preparar', statuses: ['unmapped', 'pending', 'preparing'] },
  { value: 'ready', label: 'Listos', statuses: ['ready_to_ship'] },
  { value: 'shipped', label: 'Enviados', statuses: ['shipped'] },
  { value: 'delivered', label: 'Entregados', statuses: ['delivered'] },
  { value: 'issues', label: 'Incidencias', statuses: ['cancelled', 'returned', 'failed'] },
] as const;

export type ManagedOrderStage = typeof MANAGED_ORDER_STAGES[number]['value'];

export function managedOrderStageStatuses(stage: string): readonly string[] {
  return MANAGED_ORDER_STAGES.find((entry) => entry.value === stage)?.statuses || [];
}

const CARRIER_LABELS: Record<string, string> = {
  olva: 'Olva',
  marvisuar: 'Marvisuar',
  shaloom: 'Shaloom',
  dinsides: 'Dinsides',
  nosotros: 'Express',
};

export type ManagedOrderDeliveryInput = {
  courierSuggestion?: { carrier: string | null } | null;
  channelCode?: string | null;
  shipping?: {
    type?: string | null;
    carrier?: string | null;
    trackingCode?: string | null;
  } | null;
  metadata?: {
    delivery?: string | null;
    shippingCarrier?: string | null;
    storeFulfillment?: { carrier?: string | null } | null;
  } | null;
};

function carrierLabel(value?: string | null) {
  return CARRIER_LABELS[String(value || '').trim()] || '';
}

export function deliveryLabel(order: ManagedOrderDeliveryInput) {
  const type = order.shipping?.type || order.metadata?.delivery || '';
  if (type === 'recojo') return 'Tienda';
  const assigned = order.metadata?.storeFulfillment?.carrier || order.shipping?.carrier || order.metadata?.shippingCarrier;
  const carrier = carrierLabel(assigned);
  if (carrier) return carrier;
  if (!assigned && order.channelCode === 'external') {
    const suggested = carrierLabel(order.courierSuggestion?.carrier);
    if (suggested) return `${suggested} (sugerido)`;
  }
  if (type === 'envio') return 'Envío';
  if (order.shipping?.trackingCode) return 'Envío';
  if (order.channelCode !== 'manual' && order.channelCode !== 'external') return 'Marketplace';
  return '—';
}

export function deliveryShowsAsTag(label: string) {
  return label !== '—';
}

export const MANAGED_ORDER_LIST_LIMIT = 500;

const EMPTY_ORDER_ROWS: never[] = [];

export function managedOrderListRows<T>(orders: T[] | null | undefined): T[] {
  return Array.isArray(orders) ? orders : EMPTY_ORDER_ROWS;
}

export type ManagedOrderListFilterInput = {
  channelCode: string;
  stage: string;
  date: string;
  search: string;
};

export function managedOrdersDateAfterDayChange(input: {
  selectedDate: string;
  previousToday: string;
  currentToday: string;
}) {
  return input.selectedDate === input.previousToday
    ? input.currentToday
    : input.selectedDate;
}

function trimmedSearch(search: string) {
  return String(search || '').trim();
}

/**
 * Periodo de Pedidos en un solo valor (el `date` de los filtros):
 *  - `YYYY-MM-DD`: un día de la tira;
 *  - una clave de MANAGED_ORDER_PERIOD_PRESETS (se resuelve contra hoy, así
 *    «Este mes» sigue siendo este mes después de medianoche);
 *  - `YYYY-MM-DD..YYYY-MM-DD`: rango elegido en el calendario;
 *  - ALL_ORDER_DATES: todas las fechas.
 */
export const ALL_ORDER_DATES = 'all';

export const MANAGED_ORDER_PERIOD_PRESETS = [
  { value: 'last_7', label: 'Últimos 7 días' },
  { value: 'this_month', label: 'Este mes' },
  { value: 'last_month', label: 'Mes pasado' },
  { value: 'last_30', label: 'Últimos 30 días' },
  { value: 'last_90', label: 'Últimos 90 días' },
  { value: ALL_ORDER_DATES, label: 'Todas las fechas' },
] as const;

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

function shiftDays(key: string, days: number) {
  const date = new Date(`${key}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function lastMonthRange(today: string) {
  const [year, month] = today.split('-').map(Number);
  const firstOfThis = new Date(Date.UTC(year, month - 1, 1, 12));
  const lastOfPrev = new Date(firstOfThis.getTime() - 86_400_000).toISOString().slice(0, 10);
  return { from: `${lastOfPrev.slice(0, 7)}-01`, to: lastOfPrev };
}

/** Un día de la tira (no un rango, preset ni «todas»). */
export function managedOrderPeriodIsDay(period: string) {
  return DATE_KEY.test(period);
}

export function managedOrderRangePeriod(from: string, to: string) {
  return from === to ? from : `${from}..${to}`;
}

/** Rango del periodo en días de Lima; null = todas las fechas. */
export function resolveManagedOrderPeriod(period: string, today: string): { from: string; to: string } | null {
  if (period === ALL_ORDER_DATES) return null;
  if (DATE_KEY.test(period)) return { from: period, to: period };
  const custom = /^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/.exec(period);
  if (custom) return custom[1] <= custom[2] ? { from: custom[1], to: custom[2] } : { from: custom[2], to: custom[1] };
  switch (period) {
    case 'last_7': return { from: shiftDays(today, -6), to: today };
    case 'this_month': return { from: `${today.slice(0, 7)}-01`, to: today };
    case 'last_month': return lastMonthRange(today);
    case 'last_30': return { from: shiftDays(today, -29), to: today };
    case 'last_90': return { from: shiftDays(today, -89), to: today };
    default: return { from: today, to: today };
  }
}

const SHORT_DAY = new Intl.DateTimeFormat('es-PE', { day: 'numeric', month: 'short', timeZone: 'UTC' });

/** Etiqueta del botón de periodo: nombre del preset o rango corto. */
export function managedOrderPeriodLabel(period: string, today: string) {
  const preset = MANAGED_ORDER_PERIOD_PRESETS.find((entry) => entry.value === period);
  if (preset) return preset.label;
  const range = resolveManagedOrderPeriod(period, today);
  if (!range) return 'Todas las fechas';
  const fmt = (key: string) => SHORT_DAY.format(new Date(`${key}T12:00:00Z`)).replace(/\./g, '');
  if (range.from === range.to) return range.from === today ? 'Hoy' : fmt(range.from);
  return `${fmt(range.from)} – ${fmt(range.to)}`;
}

/** La lista abarca más de un día: un periodo largo o una búsqueda. Cada fila muestra su fecha. */
export function managedOrderListIgnoresDate(input: Pick<ManagedOrderListFilterInput, 'date' | 'search'>) {
  return !managedOrderPeriodIsDay(input.date) || managedOrderSearchIgnoresDate(input.search);
}

/** Pie de la tabla: avisa cuando la lista muestra solo los más recientes. */
export function managedOrdersFooterLabel(shown: number, total: number) {
  const noun = total === 1 ? 'pedido' : 'pedidos';
  return total > shown ? `${shown} más recientes de ${total} ${noun}` : `${total} ${noun}`;
}

/** Una búsqueda localiza pedidos en cualquier día; si no, manda el periodo (día, rango o todas las fechas). */
export function buildManagedOrderListFilters(input: ManagedOrderListFilterInput & { today?: string }) {
  const statuses = managedOrderStageStatuses(input.stage);
  return {
    channelCode: input.channelCode === 'all' ? undefined : input.channelCode,
    fulfillmentStatuses: statuses.length ? statuses.join(',') : undefined,
    ...buildManagedOrderSummaryFilters(input),
    includeItems: true,
    limit: MANAGED_ORDER_LIST_LIMIT,
    offset: 0,
  };
}

/** El resumen usa el mismo periodo y búsqueda que la lista, sin canal ni etapa. */
export function buildManagedOrderSummaryFilters(
  input: Pick<ManagedOrderListFilterInput, 'date' | 'search'> & { today?: string },
) {
  const search = trimmedSearch(input.search);
  const range = search ? null : resolveManagedOrderPeriod(input.date, input.today || todayInLima());
  return {
    ...(range ? { from: range.from, to: range.to } : {}),
    search: search || undefined,
  };
}

export type ManagedOrderSummaryGroup = {
  channelCode: string;
  channelName?: string | null;
  /** Tienda web (limbo / reset) del canal external: cuenta en su propia pestaña. */
  storeBrand?: string | null;
  fulfillmentStatus: string;
  ordersCount: number;
  salesTotal: number;
};

export type ManagedOrderChannelTab = {
  code: string;
  label: string;
  ordersCount: number;
  salesTotal: number;
  /** Participación en el monto vendido del período, de 0 a 100. */
  share: number;
};

/** Pestaña a la que suma un grupo: la tienda web (limbo / reset) o el código del canal. */
function summaryGroupChannel(group: ManagedOrderSummaryGroup) {
  return group.storeBrand || group.channelCode;
}

/** Pestañas de canal: Todos primero y luego cada canal del catálogo, aunque no tenga pedidos. */
export function managedOrderChannelTabs(
  groups: ManagedOrderSummaryGroup[],
  catalog: Array<{ code: string; name: string }>,
): ManagedOrderChannelTab[] {
  const totals = new Map<string, { ordersCount: number; salesTotal: number }>();
  for (const group of groups) {
    const code = summaryGroupChannel(group);
    const current = totals.get(code) || { ordersCount: 0, salesTotal: 0 };
    current.ordersCount += Number(group.ordersCount) || 0;
    current.salesTotal += Number(group.salesTotal) || 0;
    totals.set(code, current);
  }
  const allSales = [...totals.values()].reduce((sum, entry) => sum + entry.salesTotal, 0);
  const allOrders = [...totals.values()].reduce((sum, entry) => sum + entry.ordersCount, 0);
  const share = (sales: number) => (allSales > 0 ? Math.round((sales / allSales) * 100) : 0);
  const known = new Set(catalog.map((channel) => channel.code));
  const extra = groups
    .filter((group) => !known.has(summaryGroupChannel(group)))
    .map((group) => ({ code: summaryGroupChannel(group), name: group.channelName || group.channelCode }))
    .filter((channel, index, list) => list.findIndex((entry) => entry.code === channel.code) === index);
  return [
    { code: 'all', label: 'Todos', ordersCount: allOrders, salesTotal: allSales, share: allSales > 0 ? 100 : 0 },
    ...[...catalog, ...extra].map((channel) => {
      const entry = totals.get(channel.code) || { ordersCount: 0, salesTotal: 0 };
      return { code: channel.code, label: channel.name, ...entry, share: share(entry.salesTotal) };
    }),
  ];
}

/** Conteo de pedidos por etapa dentro del canal elegido. */
export function managedOrderStageCounts(groups: ManagedOrderSummaryGroup[], channelCode: string) {
  const counts: Record<string, number> = { all: 0 };
  for (const stage of MANAGED_ORDER_STAGES) counts[stage.value] = 0;
  for (const group of groups) {
    if (channelCode !== 'all' && summaryGroupChannel(group) !== channelCode) continue;
    const count = Number(group.ordersCount) || 0;
    counts.all += count;
    const stage = MANAGED_ORDER_STAGES.find((entry) => (entry.statuses as readonly string[]).includes(group.fulfillmentStatus));
    if (stage) counts[stage.value] += count;
  }
  return counts;
}

export function managedOrderSearchIgnoresDate(search: string) {
  return Boolean(trimmedSearch(search));
}

export function managedOrdersTableLabel(dateLabel: string, search: string) {
  const query = trimmedSearch(search);
  if (query) return `Pedidos con ${query}`;
  return `Pedidos de ${dateLabel}`;
}

export function managedOrdersEmptyTitle(search: string) {
  return trimmedSearch(search)
    ? 'No hay pedidos con esa búsqueda'
    : 'No hay pedidos para estos filtros';
}

export function managedOrdersEmptyHint(search: string) {
  return trimmedSearch(search)
    ? 'La búsqueda ignora la fecha. Prueba otro dato.'
    : 'Prueba otra búsqueda o registra una venta manual.';
}

export function managedOrdersSearchHelper(search: string) {
  return trimmedSearch(search) ? 'Busca en todos los días.' : '';
}

export type ManagedOrderSellerInput = {
  companyId?: number | null;
  channelCode?: string | null;
  createdByName?: string | null;
  createdByRole?: string | null;
};

function salespersonName(order: ManagedOrderSellerInput) {
  return String(order.createdByName || '').trim();
}

/** Venta de vendedor: su nombre. Pedido de marketplace: el seller. */
export function isSalespersonOrder(order: ManagedOrderSellerInput) {
  return order.channelCode === 'manual' || order.createdByRole === 'vendedor';
}

export function sellerCellShowsPerson(order: ManagedOrderSellerInput) {
  return isSalespersonOrder(order) && Boolean(salespersonName(order));
}

export function sellerCellLabel(
  order: ManagedOrderSellerInput,
  companyById: Map<number, string>,
) {
  const name = salespersonName(order);
  if (sellerCellShowsPerson(order)) return name;
  if (order.companyId == null) return '';
  return companyById.get(order.companyId) || `Empresa ${order.companyId}`;
}
