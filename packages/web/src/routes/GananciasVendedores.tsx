import { useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ColumnDef, flexRender, getCoreRowModel, useReactTable } from '@tanstack/react-table';
import { ArrowDown, ArrowUp, ArrowUpDown, FileSpreadsheet, HandCoins, Loader2, Search, TriangleAlert, X } from 'lucide-react';
import api from '../lib/api';
import { downloadSalespersonEarningsExcel } from '../lib/salesperson-earnings-export';
import { cn } from '../lib/cn';
import DocumentDateRangePicker from '../components/DocumentDateRangePicker';
import { DataTablePagination } from '../components/ui/data-table';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Skeleton } from '../components/ui/skeleton';
import { Tabs, TabsList, TabsTrigger } from '../components/ui/tabs';
import { EMPTY_SALES_FILTERS, SalesFiltersBar, SalesList, type SalesListFilters } from './VendedoresPedidos';
import { Table, TableBody, TableCell, TableHead, TableHeader, TablePanel, TableRow } from '../components/ui/table';
import {
  defaultDocumentDateRange,
  type DocumentDateRange,
} from '../lib/documentDateRange';
import {
  EARNINGS_PAGE_SIZE,
  EARNINGS_QUERY_KEY,
  earningsKpis,
  formatCommissionShare,
  formatEarningCount,
  formatEarningMoney,
  incompleteCommissionLabel,
  nextEarningsSort,
  ordersLabel,
  salespersonSubtitle,
  type EarningsKpi,
  type EarningsSortBy,
  type EarningsSortDir,
  type SalespersonEarningRow,
} from '../lib/salesperson-earnings-presentation';

type ColumnId = 'name' | 'orders' | 'salesTotal' | 'commission' | 'commissionShare' | 'averageTicket';

type TabId = 'summary' | 'orders';

const COLUMN_CLASS: Record<ColumnId, string> = {
  name: 'w-[38%] sm:w-[28%]',
  orders: 'hidden w-[11%] text-right md:table-cell',
  salesTotal: 'w-[31%] text-right sm:w-[16%]',
  commission: 'w-[31%] text-right sm:w-[18%]',
  commissionShare: 'hidden w-[12%] text-right sm:table-cell',
  averageTicket: 'hidden w-[15%] text-right lg:table-cell',
};

export default function GananciasVendedores() {
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<TabId>('summary');
  const [salesFilters, setSalesFilters] = useState<SalesListFilters>(EMPTY_SALES_FILTERS);
  const [ordersOffset, setOrdersOffset] = useState(0);
  const [range, setRange] = useState<DocumentDateRange>(() => defaultDocumentDateRange());
  const [search, setSearch] = useState('');
  const [submittedSearch, setSubmittedSearch] = useState('');
  const [sort, setSort] = useState<{ sortBy: EarningsSortBy; sortDir: EarningsSortDir }>({ sortBy: 'commission', sortDir: 'desc' });
  const [offset, setOffset] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [exportMessage, setExportMessage] = useState<{ tone: 'info' | 'error'; text: string } | null>(null);

  const filter = {
    from: range.from,
    to: range.to,
    search: submittedSearch || undefined,
    sortBy: sort.sortBy,
    sortDir: sort.sortDir,
    limit: EARNINGS_PAGE_SIZE,
    offset,
  };

  const earningsQuery = useQuery({
    queryKey: [EARNINGS_QUERY_KEY, filter],
    queryFn: () => api.listSalespersonEarnings(filter),
    placeholderData: keepPreviousData,
  });

  const applySearch = (value: string, submit = false) => {
    setSearch(value);
    if (submit || value === '') {
      setSubmittedSearch(value.trim());
      setOffset(0);
      setOrdersOffset(0);
    }
  };

  const applyRange = (next: DocumentDateRange) => {
    setRange(next);
    setOffset(0);
    setOrdersOffset(0);
  };

  const applySort = (column: EarningsSortBy) => {
    setSort((current) => nextEarningsSort(current, column));
    setOffset(0);
  };

  // Abrir un vendedor lleva a la pestaña Pedidos filtrada por él.
  const openSalesperson = (row: SalespersonEarningRow) => {
    setSalesFilters({ ...EMPTY_SALES_FILTERS, userId: row.userId });
    setOrdersOffset(0);
    setSearch('');
    setSubmittedSearch('');
    setTab('orders');
  };

  const applySalesFilters = (next: SalesListFilters) => {
    setSalesFilters(next);
    setOrdersOffset(0);
  };

  const changeTab = (next: TabId) => {
    setTab(next);
    setSearch('');
    setSubmittedSearch('');
    setOffset(0);
    setOrdersOffset(0);
  };

  // Exporta todo lo que coincide con fechas, búsqueda y filtros, no solo la página.
  const exportExcel = async () => {
    setExporting(true);
    setExportMessage(null);
    try {
      const result = await downloadSalespersonEarningsExcel(
        api,
        { from: range.from, to: range.to, search: tab === 'summary' ? submittedSearch || undefined : undefined, sortBy: sort.sortBy, sortDir: sort.sortDir },
        {
          from: range.from,
          to: range.to,
          userId: salesFilters.userId || undefined,
          product: salesFilters.product?.key,
          payment: salesFilters.payment || undefined,
          rule: salesFilters.rule || undefined,
          search: tab === 'orders' ? submittedSearch || undefined : undefined,
        },
      );
      if (result.truncated) {
        setExportMessage({ tone: 'info', text: 'El Excel tiene las primeras 10 000 filas. Acorta el periodo para exportar el resto.' });
      }
    } catch (exportError) {
      setExportMessage({
        tone: 'error',
        text: `No se pudo exportar. ${exportError instanceof Error ? exportError.message : ''}`.trim(),
      });
    } finally {
      setExporting(false);
    }
  };

  const prefetchPage = (nextOffset: number) => {
    const next = { ...filter, offset: nextOffset };
    void queryClient.prefetchQuery({
      queryKey: [EARNINGS_QUERY_KEY, next],
      queryFn: () => api.listSalespersonEarnings(next),
    });
  };

  const sortHeader = (column: EarningsSortBy, label: string, className?: string) => (
    <SortHeader
      label={label}
      active={sort.sortBy === column}
      dir={sort.sortDir}
      className={className}
      onClick={() => applySort(column)}
    />
  );

  const columns: ColumnDef<SalespersonEarningRow>[] = [
    {
      id: 'name',
      header: () => sortHeader('name', 'Vendedor'),
      cell: ({ row }) => <SalespersonCell row={row.original} />,
    },
    {
      id: 'orders',
      header: () => sortHeader('orders', 'Ventas', 'justify-end'),
      cell: ({ row }) => (
        <div>
          <span className="font-medium">{formatEarningCount(row.original.ordersCount)}</span>
          <span className="block text-xs text-muted-foreground">{formatEarningCount(row.original.unitsSold)} u</span>
        </div>
      ),
    },
    {
      id: 'salesTotal',
      header: () => sortHeader('salesTotal', 'Vendido', 'justify-end'),
      cell: ({ row }) => <span className="font-medium">{formatEarningMoney(row.original.salesTotal)}</span>,
    },
    {
      id: 'commission',
      header: () => sortHeader('commission', 'Comisión', 'justify-end'),
      cell: ({ row }) => <CommissionCell row={row.original} />,
    },
    {
      id: 'commissionShare',
      header: () => sortHeader('commissionShare', '% venta', 'justify-end'),
      cell: ({ row }) => formatCommissionShare(row.original.commissionShare),
    },
    {
      id: 'averageTicket',
      header: () => <span className="font-medium text-muted-foreground">Ticket promedio</span>,
      cell: ({ row }) => (row.original.averageTicket == null ? '—' : formatEarningMoney(row.original.averageTicket)),
    },
  ];

  const rows = earningsQuery.data?.salespeople ?? [];
  const table = useReactTable({
    data: rows,
    columns,
    getCoreRowModel: getCoreRowModel(),
    manualSorting: true,
    manualPagination: true,
    getRowId: (row) => row.userId,
  });

  const totals = earningsQuery.data?.totals;
  const kpis = earningsKpis(totals);
  const totalCount = earningsQuery.data?.totalCount ?? 0;
  const loading = earningsQuery.isPending && !earningsQuery.data;
  const fetching = earningsQuery.isFetching;
  const error = earningsQuery.error instanceof Error ? earningsQuery.error.message : '';

  const ordersMode = tab === 'orders';

  const summaryTable = (
      <TablePanel aria-label="Ganancias por vendedor" aria-busy={loading || fetching}>
      {loading ? (
        <EarningsTableSkeleton />
      ) : rows.length === 0 ? (
        <div className="px-5 py-12 text-center">
          <HandCoins className="mx-auto h-8 w-8 text-muted-foreground" aria-hidden="true" />
          <p className="mt-3 text-sm font-medium">
            {submittedSearch ? 'Ningún vendedor coincide' : 'No hay vendedores'}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            {submittedSearch
              ? 'Prueba con otro nombre o correo.'
              : 'Crea un usuario con perfil Vendedor en Usuarios.'}
          </p>
        </div>
      ) : (
        <div className={cn('min-w-0 transition-opacity', fetching && 'opacity-70')}>
          <Table className="daisy-table daisy-table-sm table-fixed">
            <TableHeader>
              {table.getHeaderGroups().map((group) => (
                <TableRow key={group.id} className="hover:bg-transparent">
                  {group.headers.map((header) => (
                    <TableHead key={header.id} className={cn('h-9 px-3 text-xs', COLUMN_CLASS[header.column.id as ColumnId])}>
                      {header.isPlaceholder ? null : flexRender(header.column.columnDef.header, header.getContext())}
                    </TableHead>
                  ))}
                </TableRow>
              ))}
            </TableHeader>
            <TableBody>
              {table.getRowModel().rows.map((row) => (
                <TableRow
                  key={row.id}
                  className="cursor-pointer align-middle focus-visible:bg-muted/30 focus-visible:outline-none"
                  tabIndex={0}
                  aria-label={`Ver ventas de ${row.original.name}`}
                  onClick={() => openSalesperson(row.original)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      openSalesperson(row.original);
                    }
                  }}
                >
                  {row.getVisibleCells().map((cell) => (
                    <TableCell
                      key={cell.id}
                      className={cn(
                        'px-3 py-2.5 tabular-nums',
                        COLUMN_CLASS[cell.column.id as ColumnId],
                        (cell.column.id === 'name' || cell.column.id === 'commission') && 'whitespace-normal',
                      )}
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
      {!loading && rows.length > 0 ? (
        <DataTablePagination
          pageIndex={Math.floor(offset / EARNINGS_PAGE_SIZE)}
          pageSize={EARNINGS_PAGE_SIZE}
          totalCount={totalCount}
          fetching={fetching}
          onPageChange={(page) => setOffset(page * EARNINGS_PAGE_SIZE)}
          onPrefetch={(page) => prefetchPage(page * EARNINGS_PAGE_SIZE)}
        />
      ) : null}
    </TablePanel>
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <Tabs value={tab} onValueChange={(value) => changeTab(value as TabId)}>
          <TabsList>
            <TabsTrigger value="summary">Por vendedor</TabsTrigger>
            <TabsTrigger value="orders">Pedidos</TabsTrigger>
          </TabsList>
        </Tabs>
        <div className="relative w-full sm:w-64 lg:w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(event) => applySearch(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                applySearch(search, true);
              }
            }}
            placeholder={ordersMode ? 'Buscar pedido, cliente o vendedor' : 'Buscar vendedor'}
            className="h-11 px-9 sm:h-9"
            aria-label={ordersMode ? 'Buscar pedido, cliente o vendedor' : 'Buscar vendedor por nombre o correo'}
          />
          {search ? (
            <button
              type="button"
              onClick={() => applySearch('', true)}
              className="absolute right-1 top-1/2 grid h-9 w-9 -translate-y-1/2 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
              aria-label="Limpiar búsqueda"
            >
              <X className="h-4 w-4" />
            </button>
          ) : null}
        </div>
        <DocumentDateRangePicker value={range} onChange={applyRange} />
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-11 sm:ml-auto sm:h-9"
          disabled={exporting || loading}
          onClick={() => void exportExcel()}
        >
          {exporting
            ? <Loader2 className="size-4 animate-spin" aria-hidden="true" />
            : <FileSpreadsheet className="size-4" aria-hidden="true" />}
          {exporting ? 'Exportando…' : 'Exportar Excel'}
        </Button>
      </div>
      {exportMessage ? (
        <p role={exportMessage.tone === 'error' ? 'alert' : 'status'} className={cn('text-xs', exportMessage.tone === 'error' ? 'text-destructive' : 'text-muted-foreground')}>
          {exportMessage.text}
        </p>
      ) : null}
      {ordersMode ? (
        <SalesFiltersBar filters={salesFilters} onChange={applySalesFilters} salespeople={rows} range={range} />
      ) : null}

      {error ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-destructive">
          <span>No se pudieron cargar las ganancias. {error}</span>
          <Button type="button" variant="outline" size="sm" onClick={() => void earningsQuery.refetch()}>
            Reintentar
          </Button>
        </div>
      ) : null}

      <EarningsKpis items={kpis} loading={loading} />

      {totals && totals.otherCurrencyOrders > 0 ? (
        <p className="text-xs text-muted-foreground">
          {ordersLabel(totals.otherCurrencyOrders)} en otra moneda no se suman.
        </p>
      ) : null}

      {tab === 'summary' ? summaryTable : (
        <SalesList
          range={range}
          search={submittedSearch}
          filters={salesFilters}
          offset={ordersOffset}
          onOffsetChange={setOrdersOffset}
        />
      )}
    </div>
  );
}

function SortHeader({
  label,
  active,
  dir,
  onClick,
  className,
}: {
  label: string;
  active: boolean;
  dir: EarningsSortDir;
  onClick: () => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      className={cn('inline-flex w-full items-center gap-1 font-medium text-muted-foreground hover:text-foreground', className)}
      aria-label={active
        ? `Ordenar por ${label}. Orden actual: ${dir === 'asc' ? 'menor a mayor' : 'mayor a menor'}.`
        : `Ordenar por ${label}`}
      onClick={onClick}
    >
      {label}
      {active
        ? dir === 'asc'
          ? <ArrowUp className="size-3.5" aria-hidden="true" />
          : <ArrowDown className="size-3.5" aria-hidden="true" />
        : <ArrowUpDown className="size-3.5 opacity-45" aria-hidden="true" />}
    </button>
  );
}

function SalespersonCell({ row }: { row: SalespersonEarningRow }) {
  const subtitle = salespersonSubtitle(row);
  const incomplete = incompleteCommissionLabel(row);
  return (
    <div className="min-w-0">
      <strong className={cn('line-clamp-2 break-words text-[13px] leading-4', !row.active && 'text-muted-foreground')}>
        {row.name}
      </strong>
      {subtitle ? <span className="mt-0.5 block truncate text-xs text-muted-foreground">{subtitle}</span> : null}
      {incomplete ? (
        <span className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-amber-700 dark:text-amber-400">
          <TriangleAlert className="size-3.5 shrink-0" aria-hidden="true" />
          {incomplete}
        </span>
      ) : null}
    </div>
  );
}

function CommissionCell({ row }: { row: SalespersonEarningRow }) {
  if (row.ordersCount === 0) return <span className="text-muted-foreground">Sin ventas</span>;
  return (
    <div>
      <span className="font-semibold">{formatEarningMoney(row.commission)}</span>
      <span className="block text-xs text-muted-foreground">{formatEarningMoney(row.paidCommission)} pagadas</span>
    </div>
  );
}

function EarningsKpis({ items, loading }: { items: EarningsKpi[]; loading: boolean }) {
  const placeholders: EarningsKpi['key'][] = ['commission', 'salesTotal', 'share'];
  return (
    <div className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-3" aria-label="Resumen de ganancias">
      {loading || items.length === 0
        ? placeholders.map((key) => (
          <div key={key} className="min-w-0 space-y-2">
            <Skeleton className="h-8 w-28" />
            <Skeleton className="h-3.5 w-20" />
          </div>
        ))
        : items.map((item) => (
          <div key={item.key} className="min-w-0">
            <span className="block truncate text-2xl font-semibold tabular-nums tracking-tight">{item.value}</span>
            <span className="mt-1 block text-sm font-medium">{item.label}</span>
            <span className="mt-0.5 block text-xs text-muted-foreground">{item.hint}</span>
          </div>
        ))}
    </div>
  );
}

function EarningsTableSkeleton() {
  const columns = Object.keys(COLUMN_CLASS) as ColumnId[];
  return (
    <div className="min-w-0" aria-label="Cargando ganancias" aria-busy="true">
      <Table className="table-fixed">
        <TableBody>
          {Array.from({ length: 5 }, (_, row) => (
            <TableRow key={row} className="hover:bg-transparent">
              {columns.map((column) => (
                <TableCell key={column} className={cn('h-14 px-3 py-2', COLUMN_CLASS[column])}>
                  {column === 'name'
                    ? <div className="space-y-2"><Skeleton className="h-3.5 w-4/5" /><Skeleton className="h-3 w-24" /></div>
                    : <Skeleton className="ml-auto h-4 w-16" />}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
