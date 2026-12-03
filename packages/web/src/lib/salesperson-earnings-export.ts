// Exportación a Excel de Vendedores. Recorre todas las páginas del servidor con
// los mismos filtros de pantalla y arma un libro con tres hojas: resumen por
// vendedor, pedidos y detalle por producto.
import {
  commissionRuleLabel,
  earningPaymentLabel,
  type EarningsSortBy,
  type EarningsSortDir,
  type SalespersonEarningRow,
  type SalespersonEarningsResponse,
  type SalespersonEarningSale,
  type SalespersonSalesFilter,
  type SalespersonSalesResponse,
} from './salesperson-earnings-presentation.ts';

const EXPORT_PAGE_SIZE = 100;
/** Tope de filas por hoja para no colgar el navegador con periodos enormes. */
export const EXPORT_MAX_ROWS = 10_000;

type Cell = string | number | null;

const LIMA_DATE_TIME = new Intl.DateTimeFormat('es-PE', {
  timeZone: 'America/Lima',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

function exportDate(value: string | null | undefined): string {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : LIMA_DATE_TIME.format(date).replace(',', '');
}

function money(value: number | null | undefined): number {
  return Math.round(Number(value || 0) * 100) / 100;
}

function percent(share: number | null | undefined): Cell {
  if (share == null || !Number.isFinite(share)) return null;
  return Math.round(share * 1000) / 10;
}

export const SUMMARY_HEADER = [
  'Vendedor',
  'Correo',
  'Estado',
  'Ventas',
  'Unidades',
  'Vendido (S/)',
  'Comisión (S/)',
  'Comisión pagada (S/)',
  '% venta',
  'Ticket promedio (S/)',
  '% vendedor',
  'Ventas sin comisión completa',
  'Última venta',
];

export function summaryRows(rows: SalespersonEarningRow[]): Cell[][] {
  return [
    SUMMARY_HEADER,
    ...rows.map((row) => [
      row.name,
      row.email || '',
      row.active ? 'Activo' : 'Inactivo',
      row.ordersCount,
      row.unitsSold,
      money(row.salesTotal),
      money(row.commission),
      money(row.paidCommission),
      percent(row.commissionShare),
      row.averageTicket == null ? null : money(row.averageTicket),
      row.commissionPercent,
      row.incompleteOrders,
      exportDate(row.lastSaleAt),
    ]),
  ];
}

export const ORDERS_HEADER = [
  'Fecha',
  'Pedido',
  'Cliente',
  'Vendedor',
  'Unidades',
  'Productos',
  'Total (S/)',
  'Comisión (S/)',
  'Regla de comisión',
  'Pago',
];

export function orderRows(sales: SalespersonEarningSale[]): Cell[][] {
  return [
    ORDERS_HEADER,
    ...sales.map((sale) => [
      exportDate(sale.soldAt),
      sale.orderNumber,
      sale.customerName || '',
      sale.salespersonName || '',
      sale.units,
      sale.items.map((item) => `${item.name} ×${item.quantity}`).join(', '),
      money(sale.total),
      money(sale.commission),
      commissionRuleLabel(sale.commissionRule),
      earningPaymentLabel(sale.paymentStatus),
    ]),
  ];
}

export const DETAIL_HEADER = [
  'Fecha',
  'Pedido',
  'Vendedor',
  'Producto',
  'SKU',
  'Cantidad',
  'Precio de venta (S/)',
  'Total línea (S/)',
  'Comisión unitaria (S/)',
  'Comisión línea (S/)',
  'Pago',
];

export function detailRows(sales: SalespersonEarningSale[]): Cell[][] {
  const rows: Cell[][] = [DETAIL_HEADER];
  for (const sale of sales) {
    for (const item of sale.items) {
      rows.push([
        exportDate(sale.soldAt),
        sale.orderNumber,
        sale.salespersonName || '',
        item.name,
        item.sku || '',
        item.quantity,
        item.unitPrice == null ? null : money(item.unitPrice),
        item.lineTotal == null ? null : money(item.lineTotal),
        item.unitCommission == null ? null : money(item.unitCommission),
        item.unitCommission == null ? null : money(item.unitCommission * item.quantity),
        earningPaymentLabel(sale.paymentStatus),
      ]);
    }
  }
  return rows;
}

export function exportFilename(range: { from: string; to: string }) {
  return `vendedores_${range.from}_${range.to}.xlsx`;
}

type EarningsFilter = { from?: string; to?: string; search?: string; sortBy?: EarningsSortBy; sortDir?: EarningsSortDir };

type ExportApi = {
  listSalespersonEarnings: (filter: EarningsFilter & { limit: number; offset: number }) => Promise<SalespersonEarningsResponse>;
  listSalespersonSales: (filter: SalespersonSalesFilter) => Promise<SalespersonSalesResponse>;
};

async function fetchAll<T>(
  fetchPage: (offset: number) => Promise<{ items: T[]; totalCount: number }>,
): Promise<{ items: T[]; truncated: boolean }> {
  const items: T[] = [];
  let totalCount = Infinity;
  while (items.length < totalCount && items.length < EXPORT_MAX_ROWS) {
    const page = await fetchPage(items.length);
    totalCount = page.totalCount;
    if (!page.items.length) break;
    items.push(...page.items);
  }
  return { items: items.slice(0, EXPORT_MAX_ROWS), truncated: totalCount > EXPORT_MAX_ROWS };
}

function sheetFromRows(utils: typeof import('xlsx').utils, rows: Cell[][], widths: number[]) {
  const sheet = utils.aoa_to_sheet(rows);
  sheet['!cols'] = widths.map((wch) => ({ wch }));
  if (rows.length > 1) sheet['!autofilter'] = { ref: sheet['!ref'] as string };
  return sheet;
}

/**
 * Descarga el Excel. `summaryFilter` es el filtro de la pestaña Por vendedor y
 * `salesFilter` el de Pedidos (vendedor, producto, pago, regla, búsqueda).
 */
export async function downloadSalespersonEarningsExcel(
  client: ExportApi,
  summaryFilter: EarningsFilter & { from: string; to: string },
  salesFilter: SalespersonSalesFilter,
): Promise<{ salespeople: number; orders: number; truncated: boolean }> {
  const [summary, sales, xlsx] = await Promise.all([
    fetchAll(async (offset) => {
      const page = await client.listSalespersonEarnings({ ...summaryFilter, limit: EXPORT_PAGE_SIZE, offset });
      return { items: page.salespeople, totalCount: page.totalCount };
    }),
    fetchAll(async (offset) => {
      const page = await client.listSalespersonSales({ ...salesFilter, limit: EXPORT_PAGE_SIZE, offset });
      return { items: page.sales, totalCount: page.totalCount };
    }),
    import('xlsx'),
  ]);

  const { utils, writeFile } = xlsx;
  const book = utils.book_new();
  utils.book_append_sheet(book, sheetFromRows(utils, summaryRows(summary.items), [28, 28, 10, 8, 10, 14, 14, 18, 9, 18, 11, 14, 17]), 'Por vendedor');
  utils.book_append_sheet(book, sheetFromRows(utils, orderRows(sales.items), [17, 16, 26, 24, 10, 60, 12, 14, 18, 12]), 'Pedidos');
  utils.book_append_sheet(book, sheetFromRows(utils, detailRows(sales.items), [17, 16, 24, 44, 16, 10, 18, 16, 18, 16, 12]), 'Detalle');
  writeFile(book, exportFilename(summaryFilter), { compression: true });

  return {
    salespeople: summary.items.length,
    orders: sales.items.length,
    truncated: summary.truncated || sales.truncated,
  };
}
