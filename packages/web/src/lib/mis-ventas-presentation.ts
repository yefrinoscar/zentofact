import { needsDigitalPayment, paymentRecipientLabel } from './registrar-venta.ts';
import { paymentProofPreview } from './payment-proof.ts';
import { isCollectOnDelivery } from './store-channel.ts';
import { dinsidesCancelOrderNotice } from './dinsides.ts';
import { salespersonCancelBlocker } from './manual-order-cancellation.ts';

const PAYMENT_METHOD_LABELS: Record<string, string> = {
  despues: 'Después',
  contra_entrega: 'Contra entrega',
  efectivo: 'Efectivo',
  yape_plin: 'Yape / Plin',
  transferencia: 'Transferencia',
};

const DATE_LABEL = new Intl.DateTimeFormat('es-PE', {
  timeZone: 'America/Lima',
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
});

const DAY_LABEL = new Intl.DateTimeFormat('es-PE', {
  timeZone: 'UTC',
  day: 'numeric',
  month: 'short',
});

export const MIS_VENTAS_PAGE_SIZE = 10;

export type SalespersonPeriod = {
  orders: number;
  total: number;
  commission: number;
};

export type SalespersonDay = SalespersonPeriod & { date: string };

export type PaymentMixEntry = {
  method: string;
  orders: number;
  total: number;
};

export type SalespersonHome = {
  today?: SalespersonPeriod;
  month?: SalespersonPeriod;
  range?: { from: string; to: string };
  daily?: SalespersonDay[];
  paymentMix?: PaymentMixEntry[];
  orders?: SalespersonSale[];
  ordersTotal?: number;
  limit?: number;
  offset?: number;
  commissionPercent?: number;
};

export type SalespersonSaleItem = {
  name?: string | null;
  sku?: string | null;
  quantity?: number | null;
  imageUrl?: string | null;
  shopSku?: string | null;
};

export type SalespersonSale = {
  id?: number | null;
  externalOrderNumber?: string | null;
  customer?: { name?: string | null } | null;
  total?: number | null;
  commission?: number | null;
  orderStatus?: string | null;
  paymentStatus?: string | null;
  fulfillmentStatus?: string | null;
  documentStatus?: string | null;
  metadata?: {
    dinsides?: { codigo?: string | null; estado?: string | null } | null;
    paymentMethod?: string | null;
    collectOnDelivery?: { carrier?: string | null; amount?: number | null } | null;
    receivedBy?: string | null;
    paidTo?: string | null;
    paymentProof?: {
      name?: string | null;
      type?: string | null;
      dataUrl?: string | null;
      hasData?: boolean | null;
    } | null;
  } | null;
  orderedAt?: string | null;
  createdAt?: string | null;
  items?: SalespersonSaleItem[] | null;
};

export type SalesSortBy = 'orderedAt' | 'total' | 'commission';
export type SalesSortDir = 'asc' | 'desc';

export type MisVentasQuery = {
  from?: string;
  to?: string;
  limit: number;
  offset: number;
  sortBy: SalesSortBy;
  sortDir: SalesSortDir;
};

export const DEFAULT_MIS_VENTAS_QUERY: MisVentasQuery = {
  limit: MIS_VENTAS_PAGE_SIZE,
  offset: 0,
  sortBy: 'orderedAt',
  sortDir: 'desc',
};

export const MIS_VENTAS_QUERY_KEY = 'salesperson-home';

export function misVentasHomeKey(query: MisVentasQuery) {
  return [MIS_VENTAS_QUERY_KEY, query] as const;
}

/** A freshly registered sale is the newest row, so only the first page sorted by date desc shows it inline. */
export function showsNewestSaleFirst(query: Partial<MisVentasQuery> | null | undefined) {
  return Number(query?.offset || 0) === 0
    && (query?.sortBy || 'orderedAt') === 'orderedAt'
    && (query?.sortDir || 'desc') === 'desc';
}

function periodOrZero(period?: SalespersonPeriod | null): SalespersonPeriod {
  return {
    orders: Number(period?.orders) || 0,
    total: Number(period?.total) || 0,
    commission: Number(period?.commission) || 0,
  };
}

export function estimateCommission(total: number, percent: number) {
  const amount = Number(total) || 0;
  const rate = Number(percent) || 0;
  if (amount <= 0 || rate <= 0) return 0;
  return Math.round(amount * rate) / 100;
}

export function salespersonKpis(home?: SalespersonHome | null) {
  const today = periodOrZero(home?.today);
  const month = periodOrZero(home?.month);
  return [
    { period: 'Hoy', ...today },
    { period: 'Mes', ...month },
  ];
}

/** One-line reminder of how the commission is computed, in operator words. */
export function commissionHint(percent?: number | null) {
  const rate = Number(percent) || 0;
  if (rate <= 0) return 'Sin comisión configurada.';
  const label = Number.isInteger(rate) ? String(rate) : rate.toFixed(1).replace('.', ',');
  return `${label}% de lo vendido.`;
}

export function limaTodayKey(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(now);
}

export function currentSalesMonth(now = new Date()) {
  return limaTodayKey(now).slice(0, 7);
}

function parsedSalesMonth(value: string) {
  const match = /^(\d{4})-(\d{2})$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (year < 1 || month < 1 || month > 12) return null;
  return { year, month };
}

/** Calendar range for a selectable sales month. Current month stops today; future input falls back to current. */
export function salesMonthRange(value: string, now = new Date()) {
  const today = limaTodayKey(now);
  const currentMonth = today.slice(0, 7);
  const month = parsedSalesMonth(value) && value <= currentMonth ? value : currentMonth;
  const parsed = parsedSalesMonth(month);
  if (!parsed) return { month: currentMonth, from: `${currentMonth}-01`, to: today };
  const lastDay = new Date(Date.UTC(parsed.year, parsed.month, 0)).getUTCDate();
  return {
    month,
    from: `${month}-01`,
    to: month === currentMonth ? today : `${month}-${String(lastDay).padStart(2, '0')}`,
  };
}

export function salesMonthLabel(value: string) {
  const parsed = parsedSalesMonth(value);
  if (!parsed) return '';
  return new Intl.DateTimeFormat('es-PE', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(parsed.year, parsed.month - 1, 1)));
}

export function misVentasQueryIncludesDate(
  query: Partial<MisVentasQuery> | null | undefined,
  date: string,
) {
  return (!query?.from || date >= query.from) && (!query?.to || date <= query.to);
}

export function dailySeries(home?: SalespersonHome | null): SalespersonDay[] {
  return (home?.daily || [])
    .filter((day) => /^\d{4}-\d{2}-\d{2}$/.test(String(day?.date || '')))
    .map((day) => ({ date: day.date, ...periodOrZero(day) }));
}

export type ProductivityStats = {
  days: number;
  activeDays: number;
  orders: number;
  total: number;
  commission: number;
  ordersPerActiveDay: number;
  averageTicket: number;
  bestDay: SalespersonDay | null;
};

/** Window totals plus the rhythm numbers a salesperson compares against: days sold, sales per day, ticket. */
export function productivityStats(daily: SalespersonDay[]): ProductivityStats {
  let orders = 0;
  let total = 0;
  let commission = 0;
  let activeDays = 0;
  let bestDay: SalespersonDay | null = null;
  for (const day of daily) {
    orders += day.orders;
    total += day.total;
    commission += day.commission;
    if (day.orders > 0) activeDays += 1;
    if (day.total > 0 && (!bestDay || day.total > bestDay.total)) bestDay = day;
  }
  return {
    days: daily.length,
    activeDays,
    orders,
    total: Math.round(total * 100) / 100,
    commission: Math.round(commission * 100) / 100,
    ordersPerActiveDay: activeDays ? Math.round((orders / activeDays) * 10) / 10 : 0,
    averageTicket: orders ? Math.round((total / orders) * 100) / 100 : 0,
    bestDay,
  };
}

export type PaymentMixSlice = {
  key: string;
  label: string;
  orders: number;
  total: number;
  share: number;
};

export function paymentMixSlices(mix?: PaymentMixEntry[] | null): PaymentMixSlice[] {
  const entries = (mix || [])
    .map((entry) => ({
      key: String(entry?.method || 'sin_dato').trim() || 'sin_dato',
      orders: Number(entry?.orders) || 0,
      total: Number(entry?.total) || 0,
    }))
    .filter((entry) => entry.total > 0 || entry.orders > 0)
    .sort((a, b) => b.total - a.total);
  const sum = entries.reduce((acc, entry) => acc + entry.total, 0);
  return entries.map((entry) => ({
    ...entry,
    label: paymentMethodLabel(entry.key),
    share: sum > 0 ? entry.total / sum : 0,
  }));
}

export function paymentMethodLabel(value?: string | null) {
  const key = String(value || '').trim();
  return PAYMENT_METHOD_LABELS[key] || 'Sin dato';
}

export function saleDateLabel(value?: string | null) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return DATE_LABEL.format(date);
}

/** `2026-08-24` → `24 ago`. Day keys are calendar dates, so format them without a timezone shift. */
export function dayKeyLabel(dateKey?: string | null) {
  const key = String(dateKey || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return '';
  return DAY_LABEL.format(new Date(`${key}T12:00:00.000Z`)).replace('.', '');
}

export function saleProducts(items?: SalespersonSaleItem[] | null) {
  return (items || [])
    .map((item) => ({
      name: String(item?.name || '').trim() || String(item?.sku || '').trim(),
      sku: String(item?.sku || '').trim(),
      quantity: Math.max(1, Math.floor(Number(item?.quantity) || 1)),
      imageUrl: String(item?.imageUrl || '').trim() || null,
      shopSku: String(item?.shopSku || '').trim() || null,
    }))
    .filter((item) => item.name || item.sku);
}

export function saleProductSummary(items?: SalespersonSaleItem[] | null) {
  const lines = saleProducts(items);
  const first = lines[0];
  if (!first) {
    return { name: '', sku: '', imageUrl: null as string | null, shopSku: null as string | null, extraCount: 0 };
  }
  return {
    name: first.name,
    sku: first.sku,
    imageUrl: first.imageUrl,
    shopSku: first.shopSku,
    extraCount: Math.max(lines.length - 1, 0),
  };
}

export function saleProductTitle(product: string, extraCount = 0) {
  const name = String(product || '').trim();
  if (!name) return '';
  if (extraCount <= 0) return name;
  return `${name} y ${extraCount} más`;
}

export function saleMoreProductsLabel(extraCount: number, expanded = false) {
  if (expanded) return 'Ver menos';
  const extra = Math.max(0, Math.floor(Number(extraCount) || 0));
  if (extra <= 0) return '';
  return extra === 1 ? 'Ver 1 más' : `Ver ${extra} más`;
}

export function saleListRow(order: SalespersonSale, commissionPercent = 0) {
  const total = Number(order.total) || 0;
  const products = saleProducts(order.items);
  const product = saleProductSummary(products);
  const method = String(order.metadata?.paymentMethod || '').trim();
  const proof = paymentProofPreview(order.metadata?.paymentProof);
  return {
    id: Number(order.id) || 0,
    number: String(order.externalOrderNumber || '').trim() || '—',
    customer: String(order.customer?.name || '').trim() || 'Sin nombre',
    products,
    product: product.name,
    productTitle: saleProductTitle(product.name, product.extraCount),
    sku: product.sku,
    imageUrl: product.imageUrl,
    shopSku: product.shopSku,
    extraCount: product.extraCount,
    total,
    commission: order.commission ?? estimateCommission(total, commissionPercent),
    payment: paymentMethodLabel(isCollectOnDelivery(order.metadata?.collectOnDelivery) ? 'contra_entrega' : method),
    paymentMethod: method,
    receivedBy: String(order.metadata?.receivedBy || '').trim(),
    paidTo: paymentRecipientLabel(order.metadata?.paidTo),
    paidToValue: String(order.metadata?.paidTo || '').trim(),
    needsProof: needsDigitalPayment(method),
    hasProof: proof.hasProof,
    proofName: proof.name,
    proofUrl: proof.dataUrl,
    date: saleDateLabel(order.orderedAt || order.createdAt),
    cancelBlocker: salespersonCancelBlocker({ ...order, shipmentState: order.metadata?.dinsides?.estado }),
    cancelNotice: dinsidesCancelOrderNotice(order),
  };
}

export function formatSaleMoney(value: number) {
  try {
    return new Intl.NumberFormat('es-PE', { style: 'currency', currency: 'PEN' }).format(Number(value || 0));
  } catch {
    return `S/ ${Number(value || 0).toFixed(2)}`;
  }
}

export function formatCompactMoney(value: number) {
  try {
    return new Intl.NumberFormat('es-PE', {
      style: 'currency',
      currency: 'PEN',
      notation: 'compact',
      maximumFractionDigits: 1,
    }).format(Number(value || 0));
  } catch {
    return formatSaleMoney(value);
  }
}

export function percentLabel(share: number) {
  return `${Math.round((Number(share) || 0) * 100)}%`;
}
