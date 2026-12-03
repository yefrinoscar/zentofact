// Pestaña "Pedidos" de Vendedores: todos los Pedidos de vendedores del periodo,
// paginados en el servidor. Usa la misma regla de comisión que el resumen por
// vendedor, así las sumas coinciden cuando no hay filtros.
import { useDeferredValue, useId, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ColumnDef, flexRender, getCoreRowModel, useReactTable } from '@tanstack/react-table';
import { Loader2, Package, ReceiptText, X } from 'lucide-react';
import api from '../lib/api';
import { cn } from '../lib/cn';
import { DataTablePagination } from '../components/ui/data-table';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Skeleton } from '../components/ui/skeleton';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TablePanel, TableRow } from '../components/ui/table';
import type { DocumentDateRange } from '../lib/documentDateRange';
import {
  EARNINGS_QUERY_KEY,
  commissionRuleIsIncomplete,
  commissionRuleLabel,
  earningPaymentLabel,
  formatEarningCount,
  formatEarningMoney,
  formatSaleDate,
  ordersLabel,
  type SalesPaymentFilter,
  type SalesProductSuggestion,
  type SalesRuleFilter,
  type SalespersonEarningRow,
  type SalespersonEarningSale,
  type SalespersonSalesFilter,
} from '../lib/salesperson-earnings-presentation';

export const SALES_LIST_PAGE_SIZE = 25;

export type SalesListFilters = {
  userId: string | null;
  product: SalesProductSuggestion | null;
  payment: SalesPaymentFilter | null;
  rule: SalesRuleFilter | null;
};

export const EMPTY_SALES_FILTERS: SalesListFilters = { userId: null, product: null, payment: null, rule: null };

type ColumnId = 'soldAt' | 'order' | 'salesperson' | 'items' | 'total' | 'commission' | 'payment';

const COLUMN_CLASS: Record<ColumnId, string> = {
  soldAt: 'hidden w-[11%] md:table-cell',
  order: 'w-[40%] sm:w-[20%]',
  salesperson: 'hidden w-[14%] lg:table-cell',
  items: 'hidden w-[25%] xl:table-cell',
  total: 'w-[28%] text-right sm:w-[11%]',
  commission: 'w-[32%] text-right sm:w-[13%]',
  payment: 'hidden w-[10%] sm:table-cell',
};

export function SalesFiltersBar({
  filters,
  onChange,
  salespeople,
  range,
}: {
  filters: SalesListFilters;
  onChange: (next: SalesListFilters) => void;
  salespeople: SalespersonEarningRow[];
  range: DocumentDateRange;
}) {
  const active = filters.userId || filters.product || filters.payment || filters.rule;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <ProductCombobox
        range={range}
        value={filters.product}
        onChange={(product) => onChange({ ...filters, product })}
      />
      <Select
        value={filters.userId ?? 'all'}
        onValueChange={(value) => onChange({ ...filters, userId: value === 'all' ? null : value })}
      >
        <SelectTrigger className="h-9 w-[190px]" aria-label="Filtrar por vendedor"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="all">Todos los vendedores</SelectItem>
          {salespeople.map((person) => (
            <SelectItem key={person.userId} value={person.userId}>{person.name}</SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Select
        value={filters.payment ?? 'all'}
        onValueChange={(value) => onChange({ ...filters, payment: value === 'all' ? null : value as SalesPaymentFilter })}
      >
        <SelectTrigger className="h-9 w-[150px]" aria-label="Filtrar por pago"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="all">Todo pago</SelectItem>
          <SelectItem value="paid">Pagado</SelectItem>
          <SelectItem value="pending">Por cobrar</SelectItem>
        </SelectContent>
      </Select>
      <Select
        value={filters.rule ?? 'all'}
        onValueChange={(value) => onChange({ ...filters, rule: value === 'all' ? null : value as SalesRuleFilter })}
      >
        <SelectTrigger className="h-9 w-[180px]" aria-label="Filtrar por comisión"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="all">Toda comisión</SelectItem>
          <SelectItem value="catalog">Por producto</SelectItem>
          <SelectItem value="percent">% del vendedor</SelectItem>
          <SelectItem value="incomplete">Comisión incompleta</SelectItem>
        </SelectContent>
      </Select>
      {active ? (
        <Button type="button" variant="ghost" size="sm" onClick={() => onChange(EMPTY_SALES_FILTERS)}>
          Limpiar
        </Button>
      ) : null}
    </div>
  );
}

/**
 * Autocompletado de producto por nombre o código. Solo sugiere productos que
 * vendieron los vendedores en el periodo, así cada opción devuelve Pedidos.
 */
function ProductCombobox({
  range,
  value,
  onChange,
}: {
  range: DocumentDateRange;
  value: SalesProductSuggestion | null;
  onChange: (product: SalesProductSuggestion | null) => void;
}) {
  const listId = useId();
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const term = useDeferredValue(text.trim());
  const suggestions = useQuery({
    queryKey: [EARNINGS_QUERY_KEY, 'products', range.from, range.to, term],
    queryFn: () => api.suggestSalespersonSaleProducts({ from: range.from, to: range.to, search: term || undefined, limit: 8 }),
    enabled: open,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });
  const options = suggestions.data?.products ?? [];
  const highlighted = Math.min(activeIndex, Math.max(options.length - 1, 0));

  const choose = (product: SalesProductSuggestion) => {
    onChange(product);
    setText('');
    setOpen(false);
  };

  if (value) {
    return (
      <div className="flex h-9 w-full max-w-[280px] items-center gap-2 rounded-md border border-border bg-muted/40 pl-3 pr-1 text-sm sm:w-[280px]">
        <Package className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate" title={value.name}>
          {value.name}
          {value.sku ? <span className="ml-1.5 text-xs text-muted-foreground">{value.sku}</span> : null}
        </span>
        <button
          type="button"
          onClick={() => onChange(null)}
          className="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
          aria-label={`Quitar filtro de producto ${value.name}`}
        >
          <X className="size-4" />
        </button>
      </div>
    );
  }

  return (
    <div className="relative w-full sm:w-[280px]">
      <Package className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
      <Input
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open && options[highlighted] ? `${listId}-${highlighted}` : undefined}
        aria-label="Filtrar por producto: nombre o código"
        placeholder="Producto: nombre o código"
        value={text}
        className="h-9 pl-9 pr-8"
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onChange={(event) => {
          setText(event.target.value);
          setActiveIndex(0);
          setOpen(true);
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown') {
            event.preventDefault();
            setOpen(true);
            setActiveIndex(Math.min(highlighted + 1, options.length - 1));
          } else if (event.key === 'ArrowUp') {
            event.preventDefault();
            setActiveIndex(Math.max(highlighted - 1, 0));
          } else if (event.key === 'Enter' && open && options[highlighted]) {
            event.preventDefault();
            choose(options[highlighted]);
          } else if (event.key === 'Escape') {
            setOpen(false);
          }
        }}
      />
      {suggestions.isFetching ? (
        <Loader2 className="absolute right-3 top-1/2 size-4 -translate-y-1/2 animate-spin text-muted-foreground" aria-hidden="true" />
      ) : null}
      {open ? (
        <ul
          id={listId}
          role="listbox"
          aria-label="Productos vendidos"
          className="absolute left-0 top-full z-50 mt-1 max-h-80 w-full min-w-[300px] overflow-y-auto rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-md"
        >
          {options.length === 0 ? (
            <li className="px-3 py-2 text-xs text-muted-foreground">
              {suggestions.isPending ? 'Buscando…' : term ? `Ningún producto vendido coincide con “${term}”.` : 'Sin productos vendidos en este periodo.'}
            </li>
          ) : options.map((option, index) => (
            <li
              key={option.key}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={index === highlighted}
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => setActiveIndex(index)}
              onClick={() => choose(option)}
              className={cn(
                'flex cursor-pointer items-start justify-between gap-3 rounded-sm px-2.5 py-2',
                index === highlighted && 'bg-accent text-accent-foreground',
              )}
            >
              <span className="min-w-0">
                <span className="line-clamp-2 text-[13px] leading-4"><Highlight text={option.name} term={term} /></span>
                {option.sku ? (
                  <span className="mt-0.5 block font-mono text-[11px] text-muted-foreground"><Highlight text={option.sku} term={term} /></span>
                ) : null}
              </span>
              <span className="shrink-0 text-right text-[11px] tabular-nums text-muted-foreground">
                {ordersLabel(option.ordersCount)}
                <span className="block">{formatEarningCount(option.units)} u</span>
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function Highlight({ text, term }: { text: string; term: string }) {
  const index = term ? text.toLowerCase().indexOf(term.toLowerCase()) : -1;
  if (index < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, index)}
      <mark className="rounded-[2px] bg-amber-200/70 px-0 text-inherit dark:bg-amber-500/30">{text.slice(index, index + term.length)}</mark>
      {text.slice(index + term.length)}
    </>
  );
}

export function SalesList({
  range,
  search,
  filters,
  offset,
  onOffsetChange,
}: {
  range: DocumentDateRange;
  search?: string;
  filters: SalesListFilters;
  offset: number;
  onOffsetChange: (offset: number) => void;
}) {
  const queryClient = useQueryClient();
  const filter: SalespersonSalesFilter = {
    from: range.from,
    to: range.to,
    userId: filters.userId || undefined,
    product: filters.product?.key,
    payment: filters.payment || undefined,
    rule: filters.rule || undefined,
    search: search || undefined,
    limit: SALES_LIST_PAGE_SIZE,
    offset,
  };
  const salesQuery = useQuery({
    queryKey: [EARNINGS_QUERY_KEY, 'all-sales', filter],
    queryFn: () => api.listSalespersonSales(filter),
    placeholderData: keepPreviousData,
  });
  const prefetchPage = (page: number) => {
    const next = { ...filter, offset: page * SALES_LIST_PAGE_SIZE };
    void queryClient.prefetchQuery({
      queryKey: [EARNINGS_QUERY_KEY, 'all-sales', next],
      queryFn: () => api.listSalespersonSales(next),
    });
  };

  const productKey = filters.product?.key ?? null;
  const columns: ColumnDef<SalespersonEarningSale>[] = [
    { id: 'soldAt', header: 'Fecha', cell: ({ row }) => <span className="text-xs text-muted-foreground">{formatSaleDate(row.original.soldAt)}</span> },
    { id: 'order', header: 'Pedido', cell: ({ row }) => <OrderCell sale={row.original} /> },
    { id: 'salesperson', header: 'Vendedor', cell: ({ row }) => <span className="line-clamp-2 text-[13px]">{row.original.salespersonName || '—'}</span> },
    { id: 'items', header: 'Productos', cell: ({ row }) => <ItemsCell sale={row.original} product={filters.product} /> },
    { id: 'total', header: () => <span className="block text-right">Total</span>, cell: ({ row }) => <span className="font-medium">{formatEarningMoney(row.original.total)}</span> },
    { id: 'commission', header: () => <span className="block text-right">Comisión</span>, cell: ({ row }) => <CommissionCell sale={row.original} /> },
    { id: 'payment', header: 'Pago', cell: ({ row }) => <PaymentBadge status={row.original.paymentStatus} /> },
  ];
  const sales = salesQuery.data?.sales ?? [];
  const table = useReactTable({
    data: sales,
    columns,
    getCoreRowModel: getCoreRowModel(),
    manualPagination: true,
    getRowId: (row) => String(row.orderId),
    state: { columnVisibility: { salesperson: !filters.userId } },
  });
  const loading = salesQuery.isPending && !salesQuery.data;
  const fetching = salesQuery.isFetching;
  const error = salesQuery.error instanceof Error ? salesQuery.error.message : '';
  const totals = salesQuery.data?.totals;
  const filtered = Boolean(filters.userId || productKey || filters.payment || filters.rule || search);

  return (
    <TablePanel aria-label="Pedidos de vendedores" aria-busy={loading || fetching}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-border px-3 py-2.5">
        <span className="text-sm font-medium">{filtered ? 'Pedidos filtrados' : 'Todos los pedidos'}</span>
        {totals ? (
          <p className="text-xs tabular-nums text-muted-foreground">
            {ordersLabel(totals.ordersCount)} · <span className="font-medium text-foreground">{formatEarningMoney(totals.salesTotal)}</span> vendido · <span className="font-medium text-foreground">{formatEarningMoney(totals.commission)}</span> comisión
          </p>
        ) : null}
      </div>
      {productKey ? (
        <p className="border-b border-border px-3 py-2 text-xs text-muted-foreground">
          Pedidos que incluyen el producto. El total y la comisión son del pedido completo.
        </p>
      ) : null}
      {error ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 px-3 py-6 text-sm text-destructive">
          <span>No se pudieron cargar los pedidos. {error}</span>
          <Button type="button" variant="outline" size="sm" onClick={() => void salesQuery.refetch()}>Reintentar</Button>
        </div>
      ) : loading ? (
        <div className="space-y-3 px-3 py-4" aria-busy="true" aria-label="Cargando pedidos">
          {Array.from({ length: 6 }, (_, index) => <Skeleton key={index} className="h-9 w-full" />)}
        </div>
      ) : sales.length === 0 ? (
        <div className="px-5 py-12 text-center">
          <ReceiptText className="mx-auto h-8 w-8 text-muted-foreground" aria-hidden="true" />
          <p className="mt-3 text-sm font-medium">{filtered ? 'Ningún pedido coincide' : 'Sin pedidos en este periodo'}</p>
          <p className="mt-1 text-xs text-muted-foreground">Cambia las fechas o quita filtros.</p>
        </div>
      ) : (
        <div className={cn('min-w-0 transition-opacity', fetching && 'opacity-70')}>
          <Table className="daisy-table daisy-table-sm table-fixed">
            <TableHeader>
              {table.getHeaderGroups().map((group) => (
                <TableRow key={group.id} className="hover:bg-transparent">
                  {group.headers.map((head) => (
                    <TableHead key={head.id} className={cn('h-9 px-3 text-xs font-medium text-muted-foreground', COLUMN_CLASS[head.column.id as ColumnId])}>
                      {head.isPlaceholder ? null : flexRender(head.column.columnDef.header, head.getContext())}
                    </TableHead>
                  ))}
                </TableRow>
              ))}
            </TableHeader>
            <TableBody>
              {table.getRowModel().rows.map((row) => (
                <TableRow key={row.id} className="align-top">
                  {row.getVisibleCells().map((cell) => (
                    <TableCell
                      key={cell.id}
                      className={cn('whitespace-normal px-3 py-2.5 tabular-nums', COLUMN_CLASS[cell.column.id as ColumnId])}
                    >
                      {flexRender(cell.column.columnDef.cell, cell.getContext())}
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      {!loading && sales.length > 0 ? (
        <DataTablePagination
          pageIndex={Math.floor(offset / SALES_LIST_PAGE_SIZE)}
          pageSize={SALES_LIST_PAGE_SIZE}
          totalCount={salesQuery.data?.totalCount ?? 0}
          fetching={fetching}
          onPageChange={(page) => onOffsetChange(page * SALES_LIST_PAGE_SIZE)}
          onPrefetch={prefetchPage}
        />
      ) : null}
    </TablePanel>
  );
}

function OrderCell({ sale }: { sale: SalespersonEarningSale }) {
  return (
    <div className="min-w-0">
      <strong className="block truncate text-[13px] leading-4">{sale.orderNumber}</strong>
      <span className="mt-0.5 block truncate text-xs text-muted-foreground">
        {sale.customerName || 'Sin cliente'}
        <span className="md:hidden"> · {formatSaleDate(sale.soldAt)}</span>
      </span>
    </div>
  );
}

function ItemsCell({ sale, product }: { sale: SalespersonEarningSale; product: SalesProductSuggestion | null }) {
  if (!sale.items.length) return <span className="text-xs text-muted-foreground">Sin productos</span>;
  // Con filtro de producto, muestra primero la línea de ese producto.
  const matchIndex = product
    ? sale.items.findIndex((item) => (product.sku && item.sku === product.sku) || item.name === product.name)
    : -1;
  const ordered = matchIndex > 0
    ? [sale.items[matchIndex], ...sale.items.filter((_, index) => index !== matchIndex)]
    : sale.items;
  const [first, ...rest] = ordered;
  return (
    <div className="min-w-0 text-xs">
      <span className={cn('line-clamp-1', matchIndex >= 0 && 'font-medium')}>
        {first.name} <span className="font-normal text-muted-foreground">×{formatEarningCount(first.quantity)}</span>
      </span>
      {rest.length ? <span className="text-muted-foreground">+{rest.length} {rest.length === 1 ? 'producto' : 'productos'}</span> : null}
    </div>
  );
}

function CommissionCell({ sale }: { sale: SalespersonEarningSale }) {
  const incomplete = commissionRuleIsIncomplete(sale.commissionRule);
  return (
    <div>
      <span className={cn('font-semibold', incomplete && 'text-amber-700 dark:text-amber-400')}>{formatEarningMoney(sale.commission)}</span>
      <span className={cn('block text-[11px]', incomplete ? 'text-amber-700 dark:text-amber-400' : 'text-muted-foreground')}>
        {commissionRuleLabel(sale.commissionRule)}
      </span>
    </div>
  );
}

function PaymentBadge({ status }: { status: string }) {
  const paid = status === 'paid';
  return (
    <Badge
      variant="outline"
      className={cn('h-5 rounded-md px-1.5 text-[10px] font-semibold', paid ? 'text-emerald-700 dark:text-emerald-400' : 'text-muted-foreground')}
    >
      {earningPaymentLabel(status)}
    </Badge>
  );
}
