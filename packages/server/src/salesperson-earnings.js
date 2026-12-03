// Ganancias de vendedores: la comisión que ganó cada usuario con perfil
// Vendedor por los Pedidos que registró. Usa exactamente la misma regla de
// comisión y las mismas exclusiones que "Mis ventas", para que el monto que ve
// el administrador coincida con el que ve cada vendedor.
//
// No es utilidad del negocio: el catálogo no guarda costo de compra, así que
// aquí no se descuentan costos de producto, envío ni cobros del canal.
import { SALES_EXCLUSIONS, SALESPERSON_COMMISSION_SQL } from './order-management.js';

export const EARNINGS_CURRENCY = 'PEN';
export const EARNINGS_SORT_FIELDS = ['commission', 'salesTotal', 'orders', 'commissionShare', 'name'];
export const COMMISSION_RULES = ['catalog', 'percent', 'partial', 'missing'];
const MAX_RANGE_DAYS = 366;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

let corePromise;
function loadCore() {
  corePromise ||= import('@zentofact/core');
  return corePromise;
}

function inputError(message) {
  return Object.assign(new Error(message), { status: 400 });
}

function limaDateKey(value = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(value);
}

function isDateKey(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function daysBetween(from, to) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
}

function boundedInt(value, fallback, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(Math.max(Math.trunc(number), min), max);
}

function money(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

/** Periodo en días calendario de Lima. Por defecto, el mes en curso. */
export function parseEarningsRange(input = {}, today = limaDateKey()) {
  const from = String(input.from || '').trim() || `${today.slice(0, 7)}-01`;
  const to = String(input.to || '').trim() || today;
  if (!isDateKey(from)) throw inputError('Fecha inicial inválida.');
  if (!isDateKey(to)) throw inputError('Fecha final inválida.');
  if (from > to) throw inputError('La fecha inicial debe ser anterior a la final.');
  if (daysBetween(from, to) > MAX_RANGE_DAYS) throw inputError('Elige un periodo de hasta un año.');
  return { from, to };
}

export function parseEarningsFilters(input = {}, today) {
  const { from, to } = parseEarningsRange(input, today);
  const sortBy = String(input.sortBy || '').trim() || 'commission';
  if (!EARNINGS_SORT_FIELDS.includes(sortBy)) throw inputError('sortBy inválido.');
  const rawDir = String(input.sortDir || '').trim().toLowerCase();
  if (rawDir && rawDir !== 'asc' && rawDir !== 'desc') throw inputError('sortDir inválido.');
  const sortDir = rawDir || (sortBy === 'name' ? 'asc' : 'desc');
  return {
    from,
    to,
    search: String(input.search || '').trim().slice(0, 120),
    sortBy,
    sortDir,
    limit: boundedInt(input.limit, DEFAULT_LIMIT, 1, MAX_LIMIT),
    offset: boundedInt(input.offset, 0, 0, 1_000_000),
  };
}

export function commissionShare(commission, salesTotal) {
  const sales = Number(salesTotal) || 0;
  if (sales <= 0) return null;
  return (Number(commission) || 0) / sales;
}

const SORT_SQL = {
  commission: 'p.commission',
  salesTotal: 'p.sales_total',
  orders: 'p.orders_count',
  commissionShare: 'p.commission / nullif(p.sales_total, 0)',
  name: 'lower(p.name)',
};

// Mismo criterio que listActiveSalespeople, pero incluye inactivos: un
// vendedor dado de baja conserva la comisión de lo que vendió en el periodo.
const SALESPEOPLE_SQL = `
  select u.id, coalesce(nullif(trim(u.name), ''), u.email, u.id) as name, u.email,
    coalesce(u.active, true) as active,
    coalesce(u.commission_percent, 0)::numeric as commission_percent
  from "user" u
  where (
    exists (select 1 from user_roles r where r.user_id = u.id and r.role = 'vendedor')
    or (u.role = 'vendedor' and not exists (select 1 from user_roles r where r.user_id = u.id))
  )`;

const ORDER_DATE_SQL = `(coalesce(o.ordered_at, o.created_at) at time zone 'America/Lima')::date`;

// Regla de comisión por Pedido, con la misma precedencia que SALESPERSON_COMMISSION_SQL:
// catalog = todas las líneas tienen comisión registrada (copiada del Producto al enlazarla
// o corregida en la línea); partial = algunas líneas no la tienen y suman 0; percent =
// ninguna la tiene y se usa el % del vendedor registrado en el Pedido; missing = no hay
// ninguna comisión y el Pedido suma 0.
// Una fila por Pedido vendido en soles dentro del periodo. `lines` cuenta las
// líneas que SALESPERSON_COMMISSION_SQL sí suma (con comisión registrada en la línea).
function salesCte({ fromParam, toParam, userParam = null }) {
  return `
  salespeople as (${SALESPEOPLE_SQL}),
  sales as (
    select o.id, o.created_by, s.name as salesperson_name, o.payment_status,
      coalesce(o.total, 0)::numeric as total,
      coalesce(o.ordered_at, o.created_at) as sold_at,
      (${SALESPERSON_COMMISSION_SQL})::numeric as commission,
      lines.lines_count, lines.priced_lines, lines.units,
      case
        when lines.priced_lines > 0 and lines.priced_lines < lines.lines_count then 'partial'
        when lines.priced_lines > 0 then 'catalog'
        when coalesce(o.salesperson_commission_percent, 0) > 0 then 'percent'
        else 'missing'
      end as commission_rule
    from orders o
    join salespeople s on s.id = o.created_by
    cross join lateral (
      select count(*)::int as lines_count,
        count(*) filter (
          where oi.commission_amount is not null
        )::int as priced_lines,
        coalesce(sum(oi.quantity), 0)::numeric as units
      from order_items oi
      where oi.order_id = o.id
    ) lines
    where ${SALES_EXCLUSIONS}
      and o.currency = '${EARNINGS_CURRENCY}'
      and ${ORDER_DATE_SQL} between ${fromParam}::date and ${toParam}::date
      ${userParam ? `and o.created_by = ${userParam}` : ''}
  )`;
}

function normalizeSalespersonRow(row) {
  const salesTotal = money(row.sales_total);
  const commission = money(row.commission);
  return {
    userId: String(row.id),
    name: String(row.name || '').trim() || 'Vendedor sin nombre',
    email: row.email || null,
    active: row.active !== false,
    commissionPercent: Number(row.commission_percent) || 0,
    ordersCount: Number(row.orders_count) || 0,
    unitsSold: Number(row.units) || 0,
    salesTotal,
    commission,
    paidCommission: money(row.paid_commission),
    commissionShare: commissionShare(commission, salesTotal),
    averageTicket: Number(row.orders_count) > 0 ? money(salesTotal / Number(row.orders_count)) : null,
    percentOrders: Number(row.percent_orders) || 0,
    incompleteOrders: Number(row.incomplete_orders) || 0,
    linesWithoutCommission: Number(row.lines_without_commission) || 0,
    otherCurrencyOrders: Number(row.other_currency_orders) || 0,
    lastSaleAt: row.last_sale_at ? new Date(row.last_sale_at).toISOString() : null,
  };
}

export function summarizeEarnings(rows = []) {
  const totals = rows.reduce((acc, row) => ({
    salespeople: acc.salespeople + 1,
    withSales: acc.withSales + (row.ordersCount > 0 ? 1 : 0),
    ordersCount: acc.ordersCount + row.ordersCount,
    unitsSold: acc.unitsSold + row.unitsSold,
    salesTotal: acc.salesTotal + row.salesTotal,
    commission: acc.commission + row.commission,
    paidCommission: acc.paidCommission + row.paidCommission,
    incompleteOrders: acc.incompleteOrders + row.incompleteOrders,
    linesWithoutCommission: acc.linesWithoutCommission + row.linesWithoutCommission,
    percentOrders: acc.percentOrders + row.percentOrders,
    otherCurrencyOrders: acc.otherCurrencyOrders + row.otherCurrencyOrders,
  }), {
    salespeople: 0, withSales: 0, ordersCount: 0, unitsSold: 0, salesTotal: 0, commission: 0,
    paidCommission: 0, incompleteOrders: 0, linesWithoutCommission: 0, percentOrders: 0, otherCurrencyOrders: 0,
  });
  return {
    ...totals,
    salesTotal: money(totals.salesTotal),
    commission: money(totals.commission),
    paidCommission: money(totals.paidCommission),
    commissionShare: commissionShare(totals.commission, totals.salesTotal),
  };
}

/**
 * Una fila por vendedor con ventas, comisión y avisos de comisión incompleta.
 * Muestra a todo vendedor activo (aunque no venda) y a los inactivos con ventas.
 */
export async function listSalespersonEarnings(input = {}, db) {
  const target = db || (await loadCore()).pool;
  const filters = parseEarningsFilters(input);
  const values = [filters.from, filters.to];
  let searchSql = '';
  if (filters.search) {
    values.push(filters.search);
    searchSql = `and (p.name ilike '%' || $${values.length} || '%' or coalesce(p.email, '') ilike '%' || $${values.length} || '%')`;
  }
  const baseSql = `
    with ${salesCte({ fromParam: '$1', toParam: '$2' })},
    other_currency as (
      select o.created_by, count(*)::int as orders_count
      from orders o
      join salespeople s on s.id = o.created_by
      where ${SALES_EXCLUSIONS}
        and o.currency <> '${EARNINGS_CURRENCY}'
        and ${ORDER_DATE_SQL} between $1::date and $2::date
      group by o.created_by
    ),
    per_person as (
      select s.id, s.name, s.email, s.active, s.commission_percent,
        count(sa.id)::int as orders_count,
        coalesce(sum(sa.units), 0)::numeric as units,
        coalesce(sum(sa.total), 0)::numeric as sales_total,
        coalesce(sum(sa.commission), 0)::numeric as commission,
        coalesce(sum(sa.commission) filter (where sa.payment_status = 'paid'), 0)::numeric as paid_commission,
        count(sa.id) filter (where sa.commission_rule = 'percent')::int as percent_orders,
        count(sa.id) filter (where sa.commission_rule in ('partial', 'missing'))::int as incomplete_orders,
        coalesce(sum(sa.lines_count - sa.priced_lines)
          filter (where sa.commission_rule in ('partial', 'missing')), 0)::int as lines_without_commission,
        max(sa.sold_at) as last_sale_at,
        coalesce(max(oc.orders_count), 0)::int as other_currency_orders
      from salespeople s
      left join sales sa on sa.created_by = s.id
      left join other_currency oc on oc.created_by = s.id
      group by s.id, s.name, s.email, s.active, s.commission_percent
    ),
    visible as (
      select p.* from per_person p
      where (p.active or p.orders_count > 0 or p.other_currency_orders > 0)
      ${searchSql}
    )`;
  const direction = filters.sortDir === 'asc' ? 'asc' : 'desc';
  const nulls = direction === 'asc' ? 'nulls first' : 'nulls last';
  const pageValues = [...values, filters.limit, filters.offset];
  const [page, all] = await Promise.all([
    target.query(
      `${baseSql}
       select p.*, count(*) over()::int as total_count
       from visible p
       order by ${SORT_SQL[filters.sortBy]} ${direction} ${nulls}, lower(p.name) asc, p.id asc
       limit $${pageValues.length - 1} offset $${pageValues.length}`,
      pageValues,
    ),
    target.query(`${baseSql} select p.* from visible p`, values),
  ]);
  return {
    range: { from: filters.from, to: filters.to },
    currency: EARNINGS_CURRENCY,
    salespeople: page.rows.map(normalizeSalespersonRow),
    totals: summarizeEarnings(all.rows.map(normalizeSalespersonRow)),
    totalCount: Number(page.rows[0]?.total_count ?? all.rows.length) || 0,
    limit: filters.limit,
    offset: filters.offset,
    sortBy: filters.sortBy,
    sortDir: filters.sortDir,
  };
}

function normalizeSaleItems(value) {
  const list = Array.isArray(value) ? value : (() => {
    try { return JSON.parse(value || '[]'); } catch { return []; }
  })();
  return list.map((item) => ({
    name: String(item?.name || '').trim() || 'Producto sin nombre',
    sku: item?.sku ? String(item.sku) : null,
    quantity: Number(item?.quantity) || 0,
    unitCommission: item?.unitCommission == null ? null : Number(item.unitCommission),
    unitPrice: item?.unitPrice == null ? null : Number(item.unitPrice),
    lineTotal: item?.lineTotal == null ? null : Number(item.lineTotal),
  }));
}

const SALE_ITEMS_LATERAL = `
     cross join lateral (
       select coalesce(json_agg(json_build_object(
         'name', coalesce(nullif(trim(p.name), ''), nullif(trim(oi.description), '')),
         'sku', coalesce(nullif(trim(p.main_sku), ''), nullif(trim(oi.main_sku), ''), nullif(trim(oi.sku), '')),
         'quantity', oi.quantity,
         'unitCommission', oi.commission_amount,
         'unitPrice', oi.unit_price,
         'lineTotal', coalesce(oi.total, oi.unit_price * oi.quantity)
       ) order by oi.id), '[]'::json) as items
       from order_items oi
       left join products p on p.id = oi.product_id
       where oi.order_id = sa.id
     ) items`;

function normalizeSaleRow(row) {
  return {
    orderId: Number(row.id),
    orderNumber: row.external_order_number || String(row.id),
    soldAt: row.sold_at ? new Date(row.sold_at).toISOString() : null,
    salespersonId: row.created_by ? String(row.created_by) : null,
    salespersonName: String(row.salesperson_name || '').trim() || null,
    customerName: row.customer_name || null,
    total: money(row.total),
    commission: money(row.commission),
    commissionRule: COMMISSION_RULES.includes(row.commission_rule) ? row.commission_rule : 'missing',
    linesWithoutCommission: Math.max(0, (Number(row.lines_count) || 0) - (Number(row.priced_lines) || 0)),
    paymentStatus: row.payment_status || 'unknown',
    fulfillmentStatus: row.fulfillment_status || null,
    units: Number(row.units) || 0,
    items: normalizeSaleItems(row.items),
  };
}

export const SALES_SORT_FIELDS = ['soldAt', 'total', 'commission'];
const SALES_SORT_SQL = {
  soldAt: 'sa.sold_at',
  total: 'sa.total',
  commission: 'sa.commission',
};
const MAX_PRODUCT_SUGGESTIONS = 10;

// Clave de producto de una línea: el Producto enlazado o, si la línea no está
// enlazada, su SKU. Así también se filtran ventas de productos sin enlazar.
const ITEM_PRODUCT_KEY_SQL = `case when oi.product_id is not null then 'p:' || oi.product_id
  else 's:' || coalesce(nullif(trim(oi.main_sku), ''), nullif(trim(oi.sku), '')) end`;

export function parseProductKey(value) {
  const key = String(value || '').trim();
  if (!key) return null;
  if (/^p:\d{1,18}$/.test(key) || /^s:.{1,200}$/.test(key)) return key;
  throw inputError('Producto inválido.');
}
const PAYMENT_FILTERS = ['paid', 'pending'];
const RULE_FILTERS = ['catalog', 'percent', 'incomplete'];

export function parseSalesFilters(input = {}, today) {
  const { from, to } = parseEarningsRange(input, today);
  const sortBy = String(input.sortBy || '').trim() || 'soldAt';
  if (!SALES_SORT_FIELDS.includes(sortBy)) throw inputError('sortBy inválido.');
  const rawDir = String(input.sortDir || '').trim().toLowerCase();
  if (rawDir && rawDir !== 'asc' && rawDir !== 'desc') throw inputError('sortDir inválido.');
  const payment = String(input.payment || '').trim();
  if (payment && !PAYMENT_FILTERS.includes(payment)) throw inputError('payment inválido.');
  const rule = String(input.rule || '').trim();
  if (rule && !RULE_FILTERS.includes(rule)) throw inputError('rule inválido.');
  const userId = String(input.userId || '').trim();
  if (userId.length > 300) throw inputError('Vendedor inválido.');
  return {
    from,
    to,
    userId: userId || null,
    product: parseProductKey(input.product),
    search: String(input.search || '').trim().slice(0, 120),
    payment: payment || null,
    rule: rule || null,
    sortBy,
    sortDir: rawDir || 'desc',
    limit: boundedInt(input.limit, DEFAULT_LIMIT, 1, MAX_LIMIT),
    offset: boundedInt(input.offset, 0, 0, 1_000_000),
  };
}

/**
 * Todos los Pedidos de vendedores del periodo, con la misma regla y exclusiones
 * que el resumen por vendedor: sin filtros, la suma coincide con sus totales.
 * El filtro de producto deja los Pedidos que incluyen ese producto, con su
 * total y comisión completos.
 */
export async function listSalespersonSales(input = {}, db) {
  const target = db || (await loadCore()).pool;
  const filters = parseSalesFilters(input);
  const values = [filters.from, filters.to];
  const where = [];
  if (filters.userId) {
    values.push(filters.userId);
    where.push(`sa.created_by = $${values.length}`);
  }
  if (filters.search) {
    values.push(filters.search);
    const n = values.length;
    where.push(`(o.external_order_number ilike '%' || $${n} || '%'
      or coalesce(o.customer->>'name', '') ilike '%' || $${n} || '%'
      or sa.salesperson_name ilike '%' || $${n} || '%')`);
  }
  if (filters.product) {
    values.push(filters.product);
    where.push(`exists (select 1 from order_items oi where oi.order_id = sa.id and ${ITEM_PRODUCT_KEY_SQL} = $${values.length})`);
  }
  if (filters.payment === 'paid') where.push(`sa.payment_status = 'paid'`);
  if (filters.payment === 'pending') where.push(`coalesce(sa.payment_status, '') <> 'paid'`);
  if (filters.rule === 'incomplete') where.push(`sa.commission_rule in ('partial', 'missing')`);
  else if (filters.rule) where.push(`sa.commission_rule = '${filters.rule}'`);
  const direction = filters.sortDir === 'asc' ? 'asc' : 'desc';
  const order = `${SALES_SORT_SQL[filters.sortBy]} ${direction} nulls last, sa.id desc`;
  const pageValues = [...values, filters.limit, filters.offset];
  const result = await target.query(
    `with ${salesCte({ fromParam: '$1', toParam: '$2' })},
     filtered as (
       select sa.* from sales sa
       join orders o on o.id = sa.id
       ${where.length ? `where ${where.join(' and ')}` : ''}
     ),
     totals as (
       select count(*)::int as orders_count, coalesce(sum(total), 0)::numeric as sales_total,
         coalesce(sum(commission), 0)::numeric as commission,
         coalesce(sum(commission) filter (where payment_status = 'paid'), 0)::numeric as paid_commission
       from filtered
     )
     select sa.*, o.external_order_number, o.fulfillment_status,
       nullif(trim(o.customer->>'name'), '') as customer_name,
       items.items,
       (select row_to_json(totals) from totals) as totals
     from filtered sa
     join orders o on o.id = sa.id
     ${SALE_ITEMS_LATERAL}
     order by ${order}
     limit $${pageValues.length - 1} offset $${pageValues.length}`,
    pageValues,
  );
  let totalsRow = result.rows[0]?.totals;
  if (!totalsRow) {
    const empty = await target.query(
      `with ${salesCte({ fromParam: '$1', toParam: '$2' })},
       filtered as (select sa.* from sales sa join orders o on o.id = sa.id ${where.length ? `where ${where.join(' and ')}` : ''})
       select count(*)::int as orders_count from filtered`,
      values,
    );
    totalsRow = { orders_count: empty.rows[0]?.orders_count || 0, sales_total: 0, commission: 0, paid_commission: 0 };
  }
  return {
    range: { from: filters.from, to: filters.to },
    currency: EARNINGS_CURRENCY,
    sales: result.rows.map(normalizeSaleRow),
    totals: {
      ordersCount: Number(totalsRow.orders_count) || 0,
      salesTotal: money(totalsRow.sales_total),
      commission: money(totalsRow.commission),
      paidCommission: money(totalsRow.paid_commission),
    },
    totalCount: Number(totalsRow.orders_count) || 0,
    limit: filters.limit,
    offset: filters.offset,
    sortBy: filters.sortBy,
    sortDir: filters.sortDir,
  };
}

/**
 * Sugerencias para el filtro de producto: solo productos vendidos por vendedores
 * en el periodo, buscados por nombre o código (SKU). Los más vendidos primero.
 */
export async function suggestSalespersonSaleProducts(input = {}, db) {
  const target = db || (await loadCore()).pool;
  const { from, to } = parseEarningsRange(input);
  const search = String(input.search || '').trim().slice(0, 120);
  const limit = boundedInt(input.limit, 8, 1, MAX_PRODUCT_SUGGESTIONS);
  const values = [from, to, limit];
  let searchSql = '';
  if (search) {
    values.push(search);
    const n = values.length;
    searchSql = `where (line.name ilike '%' || $${n} || '%' or coalesce(line.sku, '') ilike '%' || $${n} || '%')`;
  }
  const result = await target.query(
    `with ${salesCte({ fromParam: '$1', toParam: '$2' })},
     line as (
       select ${ITEM_PRODUCT_KEY_SQL} as key,
         coalesce(nullif(trim(p.name), ''), nullif(trim(oi.description), ''), 'Producto sin nombre') as name,
         coalesce(nullif(trim(p.main_sku), ''), nullif(trim(oi.main_sku), ''), nullif(trim(oi.sku), '')) as sku,
         oi.order_id, coalesce(oi.quantity, 0)::numeric as quantity
       from sales sa
       join order_items oi on oi.order_id = sa.id
       left join products p on p.id = oi.product_id
       where oi.product_id is not null
         or coalesce(nullif(trim(oi.main_sku), ''), nullif(trim(oi.sku), '')) is not null
     )
     select line.key, max(line.name) as name, max(line.sku) as sku,
       count(distinct line.order_id)::int as orders_count, sum(line.quantity)::numeric as units
     from line
     ${searchSql}
     group by line.key
     order by count(distinct line.order_id) desc, max(line.name) asc
     limit $3`,
    values,
  );
  return {
    products: result.rows.map((row) => ({
      key: String(row.key),
      name: String(row.name || '').trim() || 'Producto sin nombre',
      sku: row.sku ? String(row.sku) : null,
      ordersCount: Number(row.orders_count) || 0,
      units: Number(row.units) || 0,
    })),
  };
}

/** Ventas de un vendedor en el periodo, con la comisión y la regla de cada Pedido. */
export async function listSalespersonEarningSales(userId, input = {}, db) {
  const target = db || (await loadCore()).pool;
  const id = String(userId || '').trim();
  if (!id || id.length > 300) throw inputError('Vendedor inválido.');
  const { from, to } = parseEarningsRange(input);
  const limit = boundedInt(input.limit, DEFAULT_LIMIT, 1, MAX_LIMIT);
  const offset = boundedInt(input.offset, 0, 0, 1_000_000);
  const person = await target.query(`${SALESPEOPLE_SQL} and u.id = $1`, [id]);
  if (!person.rows[0]) {
    throw Object.assign(new Error('Vendedor no encontrado.'), { status: 404 });
  }
  const result = await target.query(
    `with ${salesCte({ fromParam: '$2', toParam: '$3', userParam: '$1' })}
     select sa.*, o.external_order_number, o.fulfillment_status,
       nullif(trim(o.customer->>'name'), '') as customer_name,
       items.items,
       count(*) over()::int as total_count
     from sales sa
     join orders o on o.id = sa.id
     ${SALE_ITEMS_LATERAL}
     order by sa.sold_at desc, sa.id desc
     limit $4 offset $5`,
    [id, from, to, limit, offset],
  );
  const salesperson = normalizeSalespersonRow({ ...person.rows[0], orders_count: 0 });
  return {
    salesperson: {
      userId: salesperson.userId,
      name: salesperson.name,
      email: salesperson.email,
      active: salesperson.active,
      commissionPercent: salesperson.commissionPercent,
    },
    range: { from, to },
    currency: EARNINGS_CURRENCY,
    sales: result.rows.map(normalizeSaleRow),
    totalCount: Number(result.rows[0]?.total_count || 0),
    limit,
    offset,
  };
}
