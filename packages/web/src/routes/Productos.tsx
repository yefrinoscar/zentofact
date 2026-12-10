import { FormEvent, Fragment, memo, ReactNode, useCallback, useMemo, useRef, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ColumnDef, ExpandedState, flexRender, getCoreRowModel, getExpandedRowModel, useReactTable } from '@tanstack/react-table';
import {
  AlignLeft,
  AlertTriangle,
  BadgeDollarSign,
  BarChart3,
  Boxes,
  ArrowDownWideNarrow,
  ArrowUpDown,
  ArrowUpNarrowWide,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleDollarSign,
  Check,
  CheckCircle2,
  Clock3,
  Copy,
  ExternalLink,
  ImagePlus,
  LayoutList,
  Loader2,
  Maximize2,
  MoreHorizontal,
  PackagePlus,
  Pencil,
  Plus,
  RefreshCw,
  Upload,
  RotateCcw,
  Search,
  ShieldAlert,
  Store,
  Tag,
  Truck,
  UserRound,
  Wallet,
  X,
} from 'lucide-react';
import api from '../lib/api';
import type { ListingSizeMismatch } from '../lib/apiHttp';
import { cn } from '../lib/cn';
import { PRODUCT_SHIPPING_TYPES, productShippingTypeLabel, type ProductShippingType } from '../lib/product-shipping';
import { sellerShortName } from '../lib/seller-name';
import { sellerPublicationRowBorderClass } from '../lib/seller-publication-row';
import {
  UNPUBLISH_CONFIRMATION_TEXT,
  publicationPreviewCopy,
  simulatePublicationPreview,
} from '../lib/publication-preview';
import { marketplaceProductUrl } from '../lib/marketplace-url';
import {
  MEDUSA_STOCK_HINT,
  isMedusaListing,
  isMedusaPublished,
  medusaPublicationPresentation,
  medusaPublicationSuccessMessage,
  medusaPublishCopy,
  medusaStoreName,
  medusaStoreUrl,
  medusaUnpublishCopy,
  publicationWasApplied,
  type MedusaPublicationTone,
} from '../lib/medusa-listing';
import { catalogSalesPace, catalogStockHint, type CatalogSalesPaceTone } from '../lib/catalog-product-pace';
import {
  catalogColumnSortAria,
  catalogColumnSortState,
  nextCatalogColumnSort,
  type CatalogSortColumn,
} from '../lib/catalog-sort';
import {
  eventFromStackedOverlay,
  inventoryAdjustFormFromOnHand,
  inventoryAdjustPayload,
  type InventoryAdjustForm,
} from '../lib/inventory-adjust';
import {
  CatalogFilters,
  CATALOG_SORT_REQUESTS,
  DEFAULT_CATALOG_STATUS,
  type CatalogSort,
  type CatalogStatusFilter,
  type InventoryStatusFilter,
  type PublicationStatusFilter,
  type SellerCoverageFilter,
} from '../components/CatalogFilters';
import { CatalogInventoryKpis, type CatalogInventorySummary } from '../components/CatalogInventoryKpis';
import { DataTablePagination } from '../components/ui/data-table';
import { Input } from '../components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../components/ui/select';
import { Skeleton } from '../components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TablePanel, TableRow } from '../components/ui/table';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '../components/ui/sheet';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../components/ui/dialog';
import { Switch } from '../components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../components/ui/tabs';
import { Button } from '../components/ui/button';
import { Checkbox } from '../components/ui/checkbox';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../components/ui/dropdown-menu';
import falabellaIcon from '../assets/falabella.png';
import { ChannelMark } from '../components/channel-mark';

type Company = {
  id: number;
  nombre?: string | null;
  nombreComercial?: string | null;
  razonSocial?: string | null;
  activo?: boolean;
  hasFalabellaCredentials?: boolean;
  hasRipleyCredentials?: boolean;
};

type Listing = {
  id: number;
  productId: number;
  channelCode: string;
  channelAccountId?: number | null;
  companyId: number;
  companyName?: string;
  sellerSku: string;
  shopSku?: string | null;
  externalProductId?: string | null;
  title?: string | null;
  status: string;
  marketplaceQuantity?: number | null;
  marketplaceSyncedAt?: string | null;
  metadata?: Record<string, unknown>;
  imageUrl?: string | null;
};

type AssociationCandidate = Listing & {
  candidateKey: string;
  candidateSource: 'catalog' | 'remote';
  association:
    | { kind: 'available' }
    | { kind: 'linked_elsewhere'; productId: number; mainSku: string | null; productName: string | null };
};

type AssociationAvailability = 'recommended' | 'all';
type AssociationChannel = 'all' | 'falabella' | 'ripley' | 'mercado_libre' | 'medusa';
type Product = {
  id: number;
  mainSku: string;
  name: string;
  description?: string | null;
  brand?: string | null;
  status: 'active' | 'inactive' | 'archived';
  imageUrl?: string | null;
  referencePrice?: number | null;
  wholesalePrice?: number | null;
  commissionAmount?: number | null;
  profitOwner?: string | null;
  shippingType?: ProductShippingType | null;
  sellerPriceMin?: number | null;
  sellerPriceMax?: number | null;
  sellerStockTotal?: number;
  quantityOnHand: number;
  quantityReserved: number;
  quantityPendingReturn?: number;
  available: number;
  unitsSold7d?: number;
  lastSoldAt?: string | null;
  reorderPoint?: number | null;
  listingsCount?: number;
  sellersCount?: number;
  channels?: string[];
  listings?: Listing[];
  updatedAt?: string;
};

type ProductImagePreview = {
  src: string;
  productName: string;
  sku: string;
};

type Movement = {
  id: number;
  movementType: string;
  quantityDelta: number;
  quantityAfter: number;
  reason?: string | null;
  source: string;
  effectiveAt?: string | null;
  createdAt: string;
  orderId?: number | null;
  orderNumber?: string | null;
  sku?: string | null;
  companyName?: string | null;
  channelCode?: string | null;
};

type ActivityResponse = {
  durationMs: number;
  source: 'falabella_live' | 'local_fallback';
  hydration: {
    candidates: number;
    checked: number;
    hydrated: number;
    resolvedItems: number;
    repairedItems: number;
    failed: number;
    truncated: boolean;
    live: {
      sellersRequested: number;
      sellersSucceeded: number;
      pages: number;
      ordersReceived: number;
      failed: number;
      truncated: boolean;
      incrementalSellers: number;
      bootstrapSellers: number;
      windowDays?: number;
      queriedAt: string;
    };
    coverage: {
      sellers: number;
      orderHeaders: number;
      orderDetails: number;
      complete: boolean;
      liveVerified: boolean;
      liveQueriedAt?: string | null;
      dataUpdatedThrough?: string | null;
      lastSuccessfulSyncAt?: string | null;
    };
  };
};

type SalesSummary = ActivityResponse & {
  range: '30' | '90' | '365' | 'all';
  summary: {
    ordersCount: number;
    unitsSold: number;
    revenue: number;
    averageUnitPrice: number;
    firstSaleAt?: string | null;
    lastSaleAt?: string | null;
  };
  daily: Array<{ day: string; ordersCount: number; unitsSold: number; revenue: number }>;
  sellers: Array<{
    companyId: number;
    companyName?: string | null;
    channelCodes: string[];
    ordersCount: number;
    unitsSold: number;
    revenue: number;
    firstSaleAt?: string | null;
    lastSaleAt?: string | null;
  }>;
  recent: Array<{
    orderId: number;
    orderNumber?: string | null;
    orderedAt?: string | null;
    companyId?: number | null;
    companyName?: string | null;
    quantity: number;
    unitPrice: number;
    total: number;
  }>;
};

type ReturnsSummary = ActivityResponse & {
  range: '30' | '90' | '365' | 'all';
  summary: {
    ordersCount: number;
    sellersCount: number;
    unitsReturned: number;
    amount: number;
  };
  recent: Array<{
    orderId: number;
    orderNumber?: string | null;
    orderedAt?: string | null;
    companyId?: number | null;
    companyName?: string | null;
    quantity: number;
    amount: number;
    restockedQuantity?: number;
    returnCondition?: 'not_arrived' | 'unusable' | null;
    reason?: string | null;
  }>;
};

const PAGE_SIZE = 20;
const ASSOCIATION_PAGE_SIZE = 20;
const SEARCH_DELAY_MS = 300;
const CATALOG_COLUMN_CLASS_NAMES = {
  product: 'w-full sm:w-[38%]',
  price: 'hidden sm:table-cell sm:w-[12%]',
  stock: 'hidden sm:table-cell sm:w-[16%]',
  pace: 'hidden sm:table-cell sm:w-[16%]',
  status: 'hidden whitespace-normal sm:table-cell sm:w-[18%]',
} as const;
const CATALOG_COLUMN_COUNT = 5;
const PACE_TONE_CLASS: Record<CatalogSalesPaceTone, string> = {
  muted: 'text-muted-foreground',
  ok: '',
  warn: 'text-amber-700 dark:text-amber-400',
  danger: 'text-rose-700 dark:text-rose-400',
};

const initialCreate = {
  mainSku: '',
  name: '',
  brand: '',
  description: '',
  referencePrice: '',
  wholesalePrice: '',
  commissionAmount: '',
  profitOwner: '',
  imageUrl: '',
};
const initialAdjust: InventoryAdjustForm = { mode: 'absolute', value: '', reason: '' };
const initialPublishVisual = {
  channelCode: 'falabella',
  companyId: '',
  sellerSku: '',
  price: '',
  images: [] as string[],
};

function companyName(company: Company) {
  return sellerShortName(company.nombreComercial || company.nombre || company.razonSocial || `Empresa ${company.id}`);
}

function suggestedSellerSku(product: Product, company: Company) {
  const sellerCode = companyName(company)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Z0-9]/gi, '')
    .toUpperCase()
    .slice(0, 6) || 'SELLER';
  return `${sellerCode}-${company.id}-${product.mainSku}`.slice(0, 64);
}

function formatNumber(value: unknown, digits = 4) {
  const number = Number(value);
  if (!Number.isFinite(number)) return '—';
  return number.toLocaleString('es-PE', { maximumFractionDigits: digits });
}

function formatMoney(value: unknown) {
  if (value == null || String(value).trim() === '') return '—';
  const number = Number(value);
  if (!Number.isFinite(number)) return '—';
  return new Intl.NumberFormat('es-PE', { style: 'currency', currency: 'PEN' }).format(number);
}

function formatDuration(value: number) {
  return value < 1000 ? `${value} ms` : `${(value / 1000).toFixed(value < 10_000 ? 1 : 0)} s`;
}

function activityCaption(activity: ActivityResponse, ordersLabel: string) {
  const coverage = activity.hydration.coverage;
  const live = activity.hydration.live;
  const reviewed = coverage.complete
    ? `${coverage.orderDetails} ${ordersLabel} revisados`
    : `${coverage.orderDetails} de ${coverage.orderHeaders} ${ordersLabel} revisados`;
  const sourceText = coverage.liveVerified
    ? live.bootstrapSellers > 0
      ? `Falabella consultado ${live.windowDays || 2} días ${formatDate(coverage.liveQueriedAt)}`
      : `Cambios recientes verificados ${formatDate(coverage.liveQueriedAt)}`
    : `verificación en vivo incompleta${coverage.dataUpdatedThrough ? ` · datos locales hasta ${formatDate(coverage.dataUpdatedThrough)}` : ''}`;
  return `${sourceText} · ${reviewed} · ${formatDuration(activity.durationMs)}`;
}

function salesPeriodDays(sales: SalesSummary) {
  if (sales.range !== 'all') return Number(sales.range);
  if (!sales.summary.firstSaleAt) return 1;
  const firstSale = new Date(sales.summary.firstSaleAt).getTime();
  if (!Number.isFinite(firstSale)) return 1;
  return Math.max(1, Math.ceil((Date.now() - firstSale) / 86_400_000));
}

function formatBasePrice(product: Product) {
  if (product.referencePrice != null) return formatMoney(product.referencePrice);
  if (product.sellerPriceMin == null) return '—';
  if (product.sellerPriceMax != null && product.sellerPriceMax !== product.sellerPriceMin) {
    return `${formatMoney(product.sellerPriceMin)} – ${formatMoney(product.sellerPriceMax)}`;
  }
  return formatMoney(product.sellerPriceMin);
}

function CatalogPriceCell({ product, compact = false }: { product: Product; compact?: boolean }) {
  return (
    <span className="block min-w-0">
      <span className={cn(compact ? 'mt-1 block truncate text-xs font-semibold' : 'block text-sm font-medium tabular-nums')}>
        {formatBasePrice(product)}
      </span>
      {product.wholesalePrice != null ? (
        <span className={cn('block tabular-nums text-muted-foreground', compact ? 'mt-0.5 truncate text-[11px]' : 'mt-0.5 text-[11px]')}>
          Por mayor {formatMoney(product.wholesalePrice)}
        </span>
      ) : null}
    </span>
  );
}

function CatalogStockCell({ product, compact = false }: { product: Product; compact?: boolean }) {
  const hint = catalogStockHint(product);
  const empty = Number(product.available) <= 0;
  return (
    <span className="block min-w-0">
      <span className={cn(
        'tabular-nums',
        compact ? 'mt-1 block text-xs font-semibold' : 'block text-lg font-semibold leading-none',
        empty && 'text-rose-700 dark:text-rose-400',
      )}>
        {formatNumber(product.available)}{compact ? ' u' : <> <span className="text-xs font-normal text-muted-foreground">u</span></>}
      </span>
      <span className={cn('block text-muted-foreground', compact ? 'mt-0.5 text-[11px]' : 'mt-1 text-[11px]')}>
        {hint || (empty ? 'sin stock' : 'disponible')}
      </span>
    </span>
  );
}

function CatalogSortGlyph({ active, dir, always }: { active: boolean; dir: 'asc' | 'desc'; always?: boolean }) {
  const Icon = !active ? ArrowUpDown : dir === 'asc' ? ArrowUpNarrowWide : ArrowDownWideNarrow;
  return (
    <Icon
      className={cn(
        'size-3.5 shrink-0 transition-opacity',
        active ? 'text-foreground' : 'text-muted-foreground',
        active || always ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100',
      )}
      aria-hidden="true"
    />
  );
}

function CatalogSortHeader({
  label,
  column,
  sort,
  onSort,
  compact = false,
}: {
  label: string;
  column: CatalogSortColumn;
  sort: CatalogSort;
  onSort: (column: CatalogSortColumn) => void;
  compact?: boolean;
}) {
  const state = catalogColumnSortState(sort);
  const active = state?.column === column;
  const dir = active ? state.dir : 'desc';
  return (
    <button
      type="button"
      className={cn(
        'group inline-flex items-center gap-1 rounded-sm font-medium transition-colors',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        compact ? 'h-8 rounded-md px-2 text-xs hover:bg-muted' : '-ml-1 px-1 text-sm',
        active ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
      )}
      aria-label={catalogColumnSortAria(column, sort)}
      aria-pressed={active}
      title={catalogColumnSortAria(column, sort)}
      onClick={(event) => {
        event.stopPropagation();
        onSort(column);
      }}
    >
      {label}
      <CatalogSortGlyph active={active} dir={dir} always={compact} />
    </button>
  );
}

function CatalogPaceCell({ product, compact = false }: { product: Product; compact?: boolean }) {
  const pace = catalogSalesPace(product);
  return (
    <span className="block min-w-0">
      <span className={cn(
        'tabular-nums',
        compact ? 'mt-1 block text-xs font-semibold' : 'block text-sm font-medium',
        PACE_TONE_CLASS[pace.tone],
      )}>
        {pace.rateLabel}
      </span>
      <span className={cn('block text-muted-foreground', compact ? 'mt-0.5 text-[11px]' : 'mt-1 text-[11px]', pace.tone === 'danger' && PACE_TONE_CLASS.danger, pace.tone === 'warn' && PACE_TONE_CLASS.warn)}>
        {pace.coverLabel}
      </span>
    </span>
  );
}

function formatDate(value?: string | null) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('es-PE');
}

function formatDay(value?: string | null) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString('es-PE', { day: 'numeric', month: 'short', year: 'numeric' });
}

function metadataNumber(listing: Listing, key: string) {
  const value = listing.metadata?.[key];
  if (value == null || String(value).trim() === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function metadataBoolean(listing: Listing, key: string) {
  const value = listing.metadata?.[key];
  return value === true || String(value ?? '').trim().toLowerCase() === 'true' || String(value ?? '').trim() === '1';
}

function metadataStatus(listing: Listing, key: string) {
  return String(listing.metadata?.[key] || '').trim().toLowerCase();
}

function isActivelyPublished(listing: Listing) {
  if (isMedusaListing(listing)) return isMedusaPublished(listing);
  if (String(listing.status).toLowerCase() !== 'active' || !metadataBoolean(listing, 'isPublished')) return false;
  if (listing.metadata?.isSellable === false) return false;
  if (String(listing.channelCode).toLowerCase() !== 'falabella') return true;
  return metadataStatus(listing, 'status') === 'active'
    && metadataStatus(listing, 'marketplaceStatus') === 'active'
    && metadataStatus(listing, 'qcStatus') === 'approved';
}

const MEDUSA_TONE_CLASS: Record<MedusaPublicationTone, string> = {
  visible: 'text-emerald-700 dark:text-emerald-300',
  muted: 'text-muted-foreground',
  warn: 'text-amber-700 dark:text-amber-300',
};

function publicationPresentation(listing: Listing) {
  if (isMedusaListing(listing)) {
    const medusa = medusaPublicationPresentation(listing);
    return { visible: medusa.visible, label: medusa.label, className: MEDUSA_TONE_CLASS[medusa.tone] };
  }
  if (isActivelyPublished(listing)) {
    return { visible: true, label: 'Visible', className: 'text-emerald-700 dark:text-emerald-300' };
  }
  if (String(listing.status).toLowerCase() !== 'active') {
    return { visible: false, label: 'Listing inactivo', className: 'text-muted-foreground' };
  }
  if (listing.metadata?.isSellable === false) {
    return { visible: false, label: sellabilityLabel(listing), className: 'text-amber-700 dark:text-amber-300' };
  }
  if (!metadataBoolean(listing, 'isPublished')) {
    return { visible: false, label: 'No publicada', className: 'text-muted-foreground' };
  }
  if (String(listing.channelCode).toLowerCase() === 'falabella'
    && metadataStatus(listing, 'qcStatus') !== 'approved') {
    return { visible: false, label: 'Pendiente de aprobación', className: 'text-amber-700 dark:text-amber-300' };
  }
  return { visible: false, label: 'No visible', className: 'text-muted-foreground' };
}

function sellabilityLabel(listing: Listing) {
  const reason = String(listing.metadata?.sellabilityReason || '').trim();
  if (reason === 'qc_not_approved') return 'No autorizada';
  if (reason === 'not_published') return 'No publicada';
  if (reason === 'business_unit_not_active') return 'Unidad inactiva';
  if (reason === 'product_not_active') return 'Producto inactivo';
  return 'No vendible';
}

function usableBrand(value?: string | null) {
  const brand = String(value || '').trim();
  return /^(?:generic|gen[eé]rico)$/i.test(brand) ? '' : brand;
}

type ProductEditableField = 'commissionAmount' | 'description' | 'profitOwner' | 'referencePrice' | 'wholesalePrice' | 'name' | 'shippingType';
type ProductFieldPatch = Partial<Pick<Product, 'commissionAmount' | 'description' | 'profitOwner' | 'referencePrice' | 'wholesalePrice' | 'name' | 'shippingType'>>;

type UpdateProductFieldVariables = {
  id: number;
  patch: Record<string, unknown>;
  optimistic: {
    field: ProductEditableField;
    patch: ProductFieldPatch;
  };
};

type CatalogProductsPage = {
  products: Product[];
  totalCount: number;
  summary?: CatalogInventorySummary;
};

function patchProductCaches(
  queryClient: ReturnType<typeof useQueryClient>,
  productId: number,
  patch: ProductFieldPatch,
) {
  queryClient.setQueryData(['catalog-product-detail', productId], (current: Product | undefined) => (
    current?.id === productId ? { ...current, ...patch } : current
  ));
  queryClient.setQueriesData({ queryKey: ['catalog-products'] }, (current: CatalogProductsPage | undefined) => {
    if (!current?.products?.length) return current;
    return {
      ...current,
      products: current.products.map((product) => (
        product.id === productId ? { ...product, ...patch } : product
      )),
    };
  });
}

function listingImageUrl(listing: Listing) {
  if (listing.imageUrl) return listing.imageUrl;
  const images = listing.metadata?.images;
  if (Array.isArray(images)) {
    const first = images.find((image): image is string => typeof image === 'string' && image.startsWith('https://'));
    if (first) return first;
  }
  const candidate = listing.metadata?.imageUrl ?? listing.metadata?.primaryImageUrl;
  return typeof candidate === 'string' && candidate.startsWith('https://') ? candidate : null;
}

export default function Productos() {
  const queryClient = useQueryClient();
  const [offset, setOffset] = useState(0);
  const [search, setSearch] = useState('');
  const [submittedSearch, setSubmittedSearch] = useState('');
  const [status, setStatus] = useState<CatalogStatusFilter>(DEFAULT_CATALOG_STATUS);
  const [inventoryStatus, setInventoryStatus] = useState<InventoryStatusFilter>('all');
  const [publicationStatus, setPublicationStatus] = useState<PublicationStatusFilter>('all');
  const [sellerCoverage, setSellerCoverage] = useState<SellerCoverageFilter>('all');
  const [companyIds, setCompanyIds] = useState<number[]>([]);
  const [profitOwner, setProfitOwner] = useState('all');
  const [sort, setSort] = useState<CatalogSort>('updated_desc');
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [imagePreview, setImagePreview] = useState<ProductImagePreview | null>(null);
  const [productNavigationBusy, setProductNavigationBusy] = useState(false);
  const [detailTab, setDetailTab] = useState<'overview' | 'listings' | 'inventory' | 'sales' | 'returns'>('overview');
  const [salesRange, setSalesRange] = useState<'30' | '90' | '365' | 'all'>('30');
  const [modal, setModal] = useState<'create' | 'adjust' | 'seller_stock' | 'image' | 'associate_listing' | 'publish_visual' | 'unpublish_visual' | 'publish_store' | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const [actionMessage, setActionMessage] = useState('');
  const [fieldError, setFieldError] = useState('');
  const [savingField, setSavingField] = useState<ProductEditableField | null>(null);
  const [savedField, setSavedField] = useState<ProductEditableField | null>(null);
  const [createForm, setCreateForm] = useState(initialCreate);
  const [adjustForm, setAdjustForm] = useState(initialAdjust);
  const [sellerStockListing, setSellerStockListing] = useState<Listing | null>(null);
  const [sellerStockValue, setSellerStockValue] = useState('');
  const [imageUrl, setImageUrl] = useState('');
  const [publishVisual, setPublishVisual] = useState(initialPublishVisual);
  const [publicationBusyListingId, setPublicationBusyListingId] = useState<number | null>(null);
  const [unpublishListing, setUnpublishListing] = useState<Listing | null>(null);
  const [publishStoreListing, setPublishStoreListing] = useState<Listing | null>(null);
  const [unpublishConfirmation, setUnpublishConfirmation] = useState('');
  const [associationProduct, setAssociationProduct] = useState<Product | null>(null);
  const [associationSearch, setAssociationSearch] = useState('');
  const [associationSubmittedSearch, setAssociationSubmittedSearch] = useState('');
  const [associationListingIds, setAssociationListingIds] = useState<string[]>([]);
  const [associationChannel, setAssociationChannel] = useState<AssociationChannel>('all');
  const [associationAvailability, setAssociationAvailability] = useState<AssociationAvailability>('recommended');
  const [associationPage, setAssociationPage] = useState(0);
  const [unlinkListing, setUnlinkListing] = useState<Listing | null>(null);
  const searchTimer = useRef(0);
  const associationSearchTimer = useRef(0);
  const savedFieldTimer = useRef(0);

  const applySearch = (value: string, immediate = false) => {
    setSearch(value);
    window.clearTimeout(searchTimer.current);
    const commit = () => {
      setSelectedId(null);
      setSubmittedSearch(value.trim());
      setOffset(0);
    };
    if (immediate) commit();
    else searchTimer.current = window.setTimeout(commit, SEARCH_DELAY_MS);
  };

  const resetListView = () => {
    setSelectedId(null);
    setOffset(0);
  };

  const applyColumnSort = useCallback((column: CatalogSortColumn) => {
    setSort((current) => nextCatalogColumnSort(current, column));
    resetListView();
  }, []);

  const applyAssociationSearch = (value: string, immediate = false) => {
    setAssociationSearch(value);
    window.clearTimeout(associationSearchTimer.current);
    const commit = () => {
      const normalized = value.trim();
      setAssociationSubmittedSearch(normalized);
      if (normalized && associationAvailability === 'recommended') setAssociationAvailability('all');
      setAssociationListingIds([]);
      setAssociationPage(0);
    };
    if (immediate) commit();
    else associationSearchTimer.current = window.setTimeout(commit, SEARCH_DELAY_MS);
  };

  const productFilters = useMemo(() => ({
    submittedSearch,
    status,
    inventoryStatus,
    publicationStatus,
    sellerCoverage,
    companyIds,
    profitOwner,
    sort,
    offset,
  }), [submittedSearch, status, inventoryStatus, publicationStatus, sellerCoverage, companyIds, profitOwner, sort, offset]);
  const tableResetKey = JSON.stringify({
    submittedSearch,
    status,
    inventoryStatus,
    publicationStatus,
    sellerCoverage,
    companyIds,
    profitOwner,
  });
  const listRequest = useMemo(() => ({
    search: submittedSearch,
    status,
    inventoryStatus,
    publicationStatus,
    sellerCoverage,
    companyIds: companyIds.length ? companyIds : undefined,
    profitOwner: profitOwner === 'all' ? undefined : profitOwner,
    ...CATALOG_SORT_REQUESTS[sort],
    limit: PAGE_SIZE,
  }), [submittedSearch, status, inventoryStatus, publicationStatus, sellerCoverage, companyIds, profitOwner, sort]);
  const productsQuery = useQuery({
    queryKey: ['catalog-products', productFilters],
    queryFn: () => api.listCatalogProducts({
        ...listRequest,
        offset,
      }),
    placeholderData: keepPreviousData,
    staleTime: 30_000,
    retry: 1,
  });
  const summaryFilters = {
    search: submittedSearch,
    status,
    inventoryStatus,
    publicationStatus,
    sellerCoverage,
    companyIds: companyIds.length ? companyIds : undefined,
    profitOwner: profitOwner === 'all' ? undefined : profitOwner,
  };
  const summaryQuery = useQuery({
    queryKey: ['catalog-summary', summaryFilters],
    queryFn: () => api.getCatalogSummary(summaryFilters),
    placeholderData: keepPreviousData,
    staleTime: 30_000,
    retry: 1,
  });
  const companiesQuery = useQuery({
    queryKey: ['catalog-companies'],
    queryFn: () => api.listCompanies(),
    staleTime: 5 * 60_000,
    retry: 1,
  });
  const profitOwnersQuery = useQuery({
    queryKey: ['catalog-profit-owners'],
    queryFn: () => api.listCatalogProfitOwners(),
    staleTime: 60_000,
    retry: 1,
  });
  const listingSizeMismatchQuery = useQuery({
    queryKey: ['catalog-listing-size-mismatches'],
    queryFn: () => api.listCatalogListingSizeMismatches(),
    staleTime: 60_000,
    retry: 1,
  });
  const detailQuery = useQuery({
    queryKey: ['catalog-product-detail', selectedId],
    queryFn: () => api.getCatalogProduct(selectedId!),
    enabled: selectedId != null,
    staleTime: 30_000,
    retry: 1,
  });
  const movementsQuery = useQuery({
    queryKey: ['catalog-product-movements', selectedId],
    queryFn: () => api.listProductMovements(selectedId!, { limit: 100 }),
    enabled: selectedId != null && detailTab === 'inventory',
    staleTime: 30_000,
    retry: 1,
  });
  const salesQuery = useQuery({
    queryKey: ['catalog-product-sales', selectedId, salesRange],
    queryFn: () => api.getCatalogProductActivity(selectedId!, { range: salesRange, kind: 'sales' }),
    enabled: selectedId != null && detailTab === 'sales',
    placeholderData: keepPreviousData,
    staleTime: 30_000,
    retry: 1,
  });
  const returnsQuery = useQuery({
    queryKey: ['catalog-product-returns', selectedId, salesRange],
    queryFn: () => api.getCatalogProductActivity(selectedId!, { range: salesRange, kind: 'returns' }),
    enabled: selectedId != null && detailTab === 'returns',
    placeholderData: keepPreviousData,
    staleTime: 30_000,
    retry: 1,
  });
  const returnIncidentMutation = useMutation({
    mutationFn: ({ orderId, condition }: { orderId: number; condition: 'not_arrived' | 'unusable' | null }) => {
      if (selectedId == null) throw new Error('Selecciona un producto.');
      return condition
        ? api.setCatalogProductReturnIncident(selectedId, orderId, condition)
        : api.clearCatalogProductReturnIncident(selectedId, orderId);
    },
    onSuccess: () => {
      if (selectedId == null) return;
      void queryClient.invalidateQueries({ queryKey: ['catalog-product-returns', selectedId] });
      void queryClient.invalidateQueries({ queryKey: ['catalog-product-detail', selectedId] });
      void queryClient.invalidateQueries({ queryKey: ['catalog-product-movements', selectedId] });
      void queryClient.invalidateQueries({ queryKey: ['catalog-products'] });
      void queryClient.invalidateQueries({ queryKey: ['catalog-summary'] });
    },
    onError: (caught: unknown) => {
      setError(caught instanceof Error ? caught.message : 'No se pudo registrar la devolución.');
    },
  });
  const returnIncidentBusyId = returnIncidentMutation.isPending
    ? returnIncidentMutation.variables?.orderId ?? null
    : null;
  const companies = useMemo(() => ((companiesQuery.data || []) as Company[])
    .filter((company) => company.activo !== false)
    .sort((left, right) => companyName(left).localeCompare(companyName(right), 'es')), [companiesQuery.data]);
  const unlinkedListingsQuery = useQuery({
    queryKey: ['catalog-association-candidates', associationProduct?.id, associationSubmittedSearch, associationChannel, associationAvailability, associationPage],
    queryFn: async () => {
      if (!associationProduct) throw new Error('Selecciona un producto master antes de buscar publicaciones.');
      return api.listProductAssociationCandidates({
        productId: associationProduct.id,
        search: associationSubmittedSearch,
        channelCode: associationChannel === 'all' ? undefined : associationChannel,
        channelCodes: associationChannel === 'all' ? 'falabella,ripley,mercado_libre,medusa' : undefined,
        availability: associationAvailability,
        limit: ASSOCIATION_PAGE_SIZE,
        offset: associationPage * ASSOCIATION_PAGE_SIZE,
      });
    },
    enabled: modal === 'associate_listing',
    staleTime: 15_000,
    retry: 1,
  });
  const companyOptions = useMemo(() => companies.map((company) => ({ id: company.id, name: companyName(company) })), [companies]);
  const products = useMemo(() => (productsQuery.data?.products || []) as Product[], [productsQuery.data?.products]);
  const totalCount = Number(productsQuery.data?.totalCount || 0);
  const inventorySummary = (summaryQuery.data || productsQuery.data?.summary || null) as CatalogInventorySummary | null;
  const detail = detailQuery.data as Product | undefined;
  const movements = (movementsQuery.data?.movements || []) as Movement[];
  const sales = salesQuery.data as SalesSummary | undefined;
  const returns = returnsQuery.data as ReturnsSummary | undefined;
  const unlinkedListings: AssociationCandidate[] = (unlinkedListingsQuery.data?.candidates || []).map((listing) => ({
    ...listing,
    candidateKey: listing.candidateSource === 'catalog'
      ? `listing:${listing.id}`
      : `remote:${listing.channelCode}:${listing.channelAccountId != null ? `${listing.channelAccountId}:` : ''}${listing.companyId}:${listing.sellerSku}`,
  }));
  const associationCandidateTotal = Number(unlinkedListingsQuery.data?.totalCount || 0);
  const hiddenAssociationCandidateTotal = Number(unlinkedListingsQuery.data?.hiddenByAvailabilityCount || 0);
  const hasNextAssociationPage = (associationPage + 1) * ASSOCIATION_PAGE_SIZE < associationCandidateTotal;
  const selectedProduct = detail?.id === selectedId ? detail : products.find((product) => product.id === selectedId) || null;
  const selectedProductRef = useRef<Product | null>(null);
  selectedProductRef.current = selectedProduct;
  const selectedProductIndex = selectedId == null ? -1 : products.findIndex((product) => product.id === selectedId);
  const hasPreviousProduct = selectedProductIndex > 0 || (selectedProductIndex === 0 && offset > 0);
  const hasNextProduct = selectedProductIndex >= 0
    && (selectedProductIndex < products.length - 1 || offset + products.length < totalCount);
  const selectedProductPosition = selectedProductIndex >= 0 ? offset + selectedProductIndex + 1 : null;
  const loading = productsQuery.isPending;
  const detailLoading = detailQuery.isPending && !selectedProduct;
  const queryError = productsQuery.error || companiesQuery.error || detailQuery.error || movementsQuery.error || salesQuery.error || returnsQuery.error;

  const prefetchProductsPage = useCallback((nextOffset: number) => {
    if (nextOffset < 0 || nextOffset >= totalCount) return;
    const nextFilters = { ...productFilters, offset: nextOffset };
    void queryClient.prefetchQuery({
      queryKey: ['catalog-products', nextFilters],
      queryFn: () => api.listCatalogProducts({
        ...listRequest,
        offset: nextOffset,
      }),
      staleTime: 30_000,
    });
  }, [listRequest, productFilters, queryClient, totalCount]);

  const handleCatalogPageChange = useCallback((nextPage: number) => {
    setSelectedId(null);
    setOffset(nextPage * PAGE_SIZE);
  }, []);

  const handleCatalogPrefetch = useCallback((nextPage: number) => {
    prefetchProductsPage(nextPage * PAGE_SIZE);
  }, [prefetchProductsPage]);

  const updateProductField = useMutation({
    mutationFn: ({ id, patch }: UpdateProductFieldVariables) => api.updateCatalogProduct(id, patch),
    onMutate: async ({ id, optimistic }) => {
      setFieldError('');
      setSavedField(null);
      window.clearTimeout(savedFieldTimer.current);
      setSavingField(optimistic.field);
      await queryClient.cancelQueries({ queryKey: ['catalog-product-detail', id] });
      const previousDetail = queryClient.getQueryData<Product>(['catalog-product-detail', id]);
      const previousLists = queryClient.getQueriesData<CatalogProductsPage>({ queryKey: ['catalog-products'] });
      patchProductCaches(queryClient, id, optimistic.patch);
      return { previousDetail, previousLists, id };
    },
    onError: (error, _variables, context) => {
      if (context) {
        if (context.previousDetail) queryClient.setQueryData(['catalog-product-detail', context.id], context.previousDetail);
        context.previousLists.forEach(([key, data]) => queryClient.setQueryData(key, data));
      }
      setFieldError(error instanceof Error ? error.message : 'No se pudo guardar.');
    },
    onSuccess: (_data, variables) => {
      setSavedField(variables.optimistic.field);
      savedFieldTimer.current = window.setTimeout(() => {
        setSavedField((current) => current === variables.optimistic.field ? null : current);
      }, 1800);
    },
    onSettled: (_data, _error, variables) => {
      setSavingField(null);
      void queryClient.invalidateQueries({ queryKey: ['catalog-product-detail', variables.id] });
      void queryClient.invalidateQueries({ queryKey: ['catalog-products'] });
      void queryClient.invalidateQueries({ queryKey: ['catalog-profit-owners'] });
    },
  });

  const reloadAll = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['catalog-products'] }),
      queryClient.invalidateQueries({ queryKey: ['catalog-summary'] }),
      queryClient.invalidateQueries({ queryKey: ['catalog-profit-owners'] }),
      selectedId ? queryClient.invalidateQueries({ queryKey: ['catalog-product-detail', selectedId] }) : Promise.resolve(),
      selectedId ? queryClient.invalidateQueries({ queryKey: ['catalog-product-movements', selectedId] }) : Promise.resolve(),
      selectedId ? queryClient.invalidateQueries({ queryKey: ['catalog-product-sales', selectedId] }) : Promise.resolve(),
      selectedId ? queryClient.invalidateQueries({ queryKey: ['catalog-product-returns', selectedId] }) : Promise.resolve(),
    ]);
  };

  const refreshMarketplaceSnapshots = async () => {
    setRefreshing(true);
    setError('');
    try {
      // Refresca Falabella y Ripley sin crear maestros ni cambiar asociaciones.
      const result = await api.refreshCatalogListingSnapshots();
      if (result.errors?.length) {
        setError(`Se actualizaron ${result.refreshed} publicaciones; ${result.errors.length} seller(s) no respondieron.`);
      }
      await reloadAll();
    } catch (caught: unknown) {
      const message = caught instanceof Error ? caught.message : 'No se pudieron actualizar las publicaciones.';
      setError(message || 'No se pudieron actualizar las publicaciones.');
    } finally {
      setRefreshing(false);
    }
  };

  const openModal = (next: typeof modal) => {
    setActionError('');
    setActionMessage('');
    setModal(next);
  };

  const openAdjust = () => {
    setAdjustForm(inventoryAdjustFormFromOnHand(selectedProductRef.current?.quantityOnHand));
    openModal('adjust');
  };

  const openSellerStock = (listing: Listing) => {
    const sellerQuantity = metadataNumber(listing, 'sellerWarehouseQuantity');
    const fulfillmentQuantity = metadataNumber(listing, 'fulfillmentQuantity') ?? 0;
    const fallbackQuantity = Math.max(0, (listing.marketplaceQuantity ?? 0) - fulfillmentQuantity);
    setSellerStockListing(listing);
    setSellerStockValue(String(sellerQuantity ?? fallbackQuantity));
    openModal('seller_stock');
  };

  const openListingAssociation = (product: Product) => {
    setAssociationProduct(product);
    setAssociationSearch('');
    setAssociationSubmittedSearch('');
    window.clearTimeout(associationSearchTimer.current);
    setAssociationListingIds([]);
    setAssociationChannel('all');
    setAssociationAvailability('recommended');
    setAssociationPage(0);
    openModal('associate_listing');
  };

  const runAction = async (action: () => Promise<any>, success: (result: any) => string, reload = true) => {
    setBusy(true);
    setActionError('');
    try {
      const result = await action();
      setActionMessage(success(result));
      if (reload) await reloadAll();
      return result;
    } catch (caught: any) {
      setActionError(caught?.message || 'No se pudo completar la operación.');
      return null;
    } finally {
      setBusy(false);
    }
  };

  const createProduct = async (event: FormEvent) => {
    event.preventDefault();
    const created = await runAction(() => api.createCatalogProduct({
      ...createForm,
      referencePrice: createForm.referencePrice || null,
      wholesalePrice: createForm.wholesalePrice || null,
      commissionAmount: createForm.commissionAmount || null,
      profitOwner: createForm.profitOwner || null,
    }), (result) => `Producto ${result.mainSku} creado con stock inicial 0.`);
    if (created) {
      setCreateForm(initialCreate);
      setSelectedId(created.id);
    }
  };

  const adjustInventory = async (event: FormEvent) => {
    event.preventDefault();
    if (!selectedId) return;
    let payload: ReturnType<typeof inventoryAdjustPayload>;
    try {
      payload = inventoryAdjustPayload(adjustForm);
    } catch (caught: any) {
      setActionError(caught?.message || 'Revisa la cantidad.');
      return;
    }
    const result = await runAction(() => api.adjustProductInventory(selectedId, payload), (response) => (
      response.noChange ? 'El almacén ya tenía ese valor.' : `En almacén queda en ${formatNumber(response.quantityOnHand)} u.`
    ));
    if (result) {
      setAdjustForm(inventoryAdjustFormFromOnHand(result.quantityOnHand));
      setModal(null);
    }
  };

  const updateSellerStock = async (event: FormEvent) => {
    event.preventDefault();
    if (!sellerStockListing) return;
    const quantity = Number(sellerStockValue);
    if (!Number.isInteger(quantity) || quantity < 0) {
      setActionError('El stock debe ser un entero mayor o igual a 0.');
      return;
    }
    const listing = sellerStockListing;
    const updated = await runAction(
      () => api.updateProductListingSellerStock(listing.id, { quantity }),
      () => 'Actualización enviada. Puedes continuar; te avisaremos cuando esté lista.',
      false,
    );
    if (updated) {
      setModal(null);
      setSellerStockListing(null);
    }
  };

  const updateProductImage = async (event: FormEvent) => {
    event.preventDefault();
    if (!selectedId) return;
    const result = await runAction(
      () => api.updateCatalogProduct(selectedId, { imageUrl: imageUrl.trim() || null }),
      () => imageUrl.trim() ? 'Foto principal actualizada.' : 'Foto principal eliminada.',
    );
    if (result) setModal(null);
  };

  const uploadProductImage = async (file: File | undefined) => {
    if (!file || !selectedId) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      setActionError('La foto debe ser PNG, JPEG o WEBP.');
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      setActionError('La foto pesa más de 8 MB.');
      return;
    }
    const dataBase64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
    const result = await runAction(
      () => api.uploadCatalogProductImage(selectedId, dataBase64),
      () => 'Foto subida y guardada en el sistema.',
    );
    if (result) setModal(null);
  };

  const associateListing = async (event: FormEvent) => {
    event.preventDefault();
    if (!associationProduct || associationListingIds.length === 0) return;
    const selectedListings = unlinkedListings.filter((listing) => listing.candidateKey && associationListingIds.includes(listing.candidateKey));
    const reassignedListings = selectedListings.filter((listing) => listing.association.kind === 'linked_elsewhere');
    if (reassignedListings.length > 0) {
      const currentMasters = [...new Set(reassignedListings.map((listing) => (
        listing.association.kind === 'linked_elsewhere' ? listing.association.mainSku || 'otro master' : ''
      )))].join(', ');
      const confirmed = window.confirm(`Esta acción moverá ${reassignedListings.length} ${reassignedListings.length === 1 ? 'publicación' : 'publicaciones'} de ${currentMasters} a ${associationProduct.mainSku}. ¿Continuar?`);
      if (!confirmed) return;
    }
    const linked = await runAction(
      () => api.associateProductListings({
        productId: associationProduct.id,
        listings: selectedListings.map((listing) => listing.candidateSource === 'remote'
          ? {
              channelCode: listing.channelCode,
              ...(listing.channelAccountId != null ? { channelAccountId: listing.channelAccountId } : {}),
              companyId: listing.companyId,
              sellerSku: listing.sellerSku,
              shopSku: listing.shopSku,
              externalProductId: listing.externalProductId,
              title: listing.title,
              marketplaceQuantity: listing.marketplaceQuantity,
              metadata: { ...listing.metadata, imageUrl: listing.imageUrl },
            }
          : {
              listingId: listing.id,
              ...(listing.association.kind === 'linked_elsewhere' ? { allowReassign: true } : {}),
            }),
      }),
      () => `${selectedListings.length} ${selectedListings.length === 1 ? 'producto asociado' : 'productos asociados'} a ${associationProduct.mainSku}.`,
    );
    if (linked) {
      setAssociationListingIds([]);
      await queryClient.invalidateQueries({ queryKey: ['catalog-association-candidates'] });
      setModal(null);
      setAssociationProduct(null);
    }
  };

  const disassociateListing = async () => {
    if (!unlinkListing) return;
    const listing = unlinkListing;
    const unlinked = await runAction(
      () => api.unlinkProductListing(listing.id),
      () => `${listing.sellerSku} quedó sin asociación.`,
    );
    if (unlinked) {
      setUnlinkListing(null);
      await queryClient.invalidateQueries({ queryKey: ['catalog-association-candidates'] });
    }
  };

  const openProduct = useCallback((productId: number) => {
    setSelectedId(productId);
    setDetailTab('overview');
    setSalesRange('30');
  }, []);

  const openProductImage = useCallback((product: Product) => {
    const src = product.imageUrl?.trim();
    if (!src) return;
    setImagePreview({ src, productName: product.name, sku: product.mainSku });
  }, []);

  const navigateProduct = async (direction: 'previous' | 'next') => {
    if (selectedId == null || productNavigationBusy) return;
    const currentIndex = products.findIndex((product) => product.id === selectedId);
    if (currentIndex < 0) return;
    const adjacent = products[currentIndex + (direction === 'next' ? 1 : -1)];
    if (adjacent) {
      setSelectedId(adjacent.id);
      return;
    }

    const nextOffset = direction === 'next' ? offset + PAGE_SIZE : Math.max(0, offset - PAGE_SIZE);
    if (nextOffset === offset || nextOffset < 0 || nextOffset >= totalCount) return;
    setProductNavigationBusy(true);
    setError('');
    try {
      const nextFilters = { ...productFilters, offset: nextOffset };
      const page = await queryClient.fetchQuery({
        queryKey: ['catalog-products', nextFilters],
        queryFn: () => api.listCatalogProducts({
          ...listRequest,
          offset: nextOffset,
        }),
        staleTime: 30_000,
      });
      const pageProducts = (page?.products || []) as Product[];
      const target = direction === 'next' ? pageProducts[0] : pageProducts.at(-1);
      if (!target) return;
      setOffset(nextOffset);
      setSelectedId(target.id);
    } catch (caught: any) {
      setError(caught?.message || 'No se pudo cargar el producto siguiente.');
    } finally {
      setProductNavigationBusy(false);
    }
  };

  const openPublishVisual = (product: Product) => {
    setSelectedId(product.id);
    setPublishVisual({
      channelCode: 'falabella',
      companyId: '',
      sellerSku: '',
      price: String(product.referencePrice ?? product.sellerPriceMin ?? ''),
      images: product.imageUrl ? [product.imageUrl] : [],
    });
    openModal('publish_visual');
  };

  const togglePublication = (listing: Listing) => {
    if (busy || publicationBusyListingId != null) return;
    if (isActivelyPublished(listing)) {
      setUnpublishListing(listing);
      setUnpublishConfirmation('');
      setActionError('');
      setActionMessage('');
      setModal('unpublish_visual');
      return;
    }
    if (isMedusaListing(listing)) {
      setPublishStoreListing(listing);
      setActionError('');
      setActionMessage('');
      setModal('publish_store');
      return;
    }
    setActionMessage('');
    setPublicationBusyListingId(listing.id);
    void runAction(
      () => api.updateProductListingPublication(listing.id, { visible: true }),
      () => 'Publicación enviada. Puedes continuar; te avisaremos cuando esté lista.',
      false,
    ).finally(() => setPublicationBusyListingId(null));
  };

  const publicationResultMessage = (listing: Listing, result: unknown, queuedMessage: string) => (
    publicationWasApplied(result) ? medusaPublicationSuccessMessage(listing) : queuedMessage
  );

  const submitStorePublish = async (event: FormEvent) => {
    event.preventDefault();
    if (!publishStoreListing) return;
    const listing = publishStoreListing;
    setPublicationBusyListingId(listing.id);
    const updated = await runAction(
      () => api.updateProductListingPublication(listing.id, { visible: true }),
      (result) => publicationResultMessage(listing, result, 'Publicación enviada. Puedes continuar; te avisaremos cuando esté lista.'),
      true,
    ).finally(() => setPublicationBusyListingId(null));
    if (updated) {
      setModal(null);
      setPublishStoreListing(null);
    }
  };

  const submitPublish = (event: FormEvent) => {
    event.preventDefault();
    const seller = companies.find((company) => String(company.id) === publishVisual.companyId);
    const preview = simulatePublicationPreview({
      kind: 'publish',
      sellerName: seller ? companyName(seller) : '',
    });
    setActionError(preview.error || '');
    setActionMessage(preview.message || '');
  };

  const submitUnpublish = async (event: FormEvent) => {
    event.preventDefault();
    if (!unpublishListing) return;
    if (unpublishConfirmation !== UNPUBLISH_CONFIRMATION_TEXT) {
      setActionError('Escribe DESPUBLICAR para confirmar.');
      return;
    }
    const listing = unpublishListing;
    const updated = await runAction(
      () => api.updateProductListingPublication(listing.id, { visible: false }),
      (result) => publicationResultMessage(listing, result, 'Despublicación enviada. Puedes continuar; te avisaremos cuando esté lista.'),
      isMedusaListing(listing),
    );
    if (updated) {
      setModal(null);
      setUnpublishListing(null);
      setUnpublishConfirmation('');
    }
  };

  const publishCopy = publicationPreviewCopy('publish');
  const unpublishCopy = unpublishListing && isMedusaListing(unpublishListing)
    ? medusaUnpublishCopy(unpublishListing)
    : {
        title: 'Confirmar despublicación',
        subtitle: 'El cambio se enviará a Falabella.',
        submit: 'Despublicar',
      };
  const visibleError = error || (queryError instanceof Error ? queryError.message : queryError ? 'No se pudo cargar el catálogo.' : '');
  const visualListingExists = Boolean(selectedProduct?.listings?.some((listing) => (
    listing.channelCode === publishVisual.channelCode
      && String(listing.companyId) === publishVisual.companyId
  )));

  const applyStatus = (next: CatalogStatusFilter) => {
    resetListView();
    setStatus(next);
  };

  const applyInventoryStatus = (next: InventoryStatusFilter) => {
    resetListView();
    setInventoryStatus(next);
  };

  const applyPublicationStatus = (next: PublicationStatusFilter) => {
    resetListView();
    setPublicationStatus(next);
    if (next === 'published' && sellerCoverage === 'none') setSellerCoverage('all');
  };

  const applyCoverage = (next: SellerCoverageFilter) => {
    resetListView();
    setSellerCoverage(next);
    if (next === 'none') {
      setCompanyIds([]);
      if (publicationStatus === 'published') setPublicationStatus('all');
    }
  };

  const applyCompanyIds = (next: number[]) => {
    resetListView();
    setCompanyIds([...next].sort((left, right) => left - right));
    if (next.length && sellerCoverage === 'none') setSellerCoverage('all');
  };

  const clearFilters = () => {
    setStatus(DEFAULT_CATALOG_STATUS);
    setInventoryStatus('all');
    setPublicationStatus('all');
    setSellerCoverage('all');
    setCompanyIds([]);
    setProfitOwner('all');
    resetListView();
  };

  const applyProfitOwner = (next: string) => {
    resetListView();
    setProfitOwner(next);
  };

  const saveCommission = useCallback((raw: string) => {
    if (!selectedId || !selectedProduct) return;
    const trimmed = raw.trim();
    const current = selectedProduct.commissionAmount == null ? '' : String(selectedProduct.commissionAmount);
    if (trimmed === current) return;
    const parsed = trimmed === '' ? null : Number(trimmed);
    if (trimmed !== '' && (parsed == null || !Number.isFinite(parsed) || parsed < 0)) {
      setFieldError('La comisión debe ser un número válido.');
      return;
    }
    updateProductField.mutate({
      id: selectedId,
      patch: { commissionAmount: parsed },
      optimistic: { field: 'commissionAmount', patch: { commissionAmount: parsed } },
    });
  }, [selectedId, selectedProduct, updateProductField]);

  const saveProfitOwner = useCallback((raw: string) => {
    if (!selectedId || !selectedProduct) return;
    const normalized = raw.trim() || null;
    const current = selectedProduct.profitOwner || '';
    if ((normalized || '') === current) return;
    updateProductField.mutate({
      id: selectedId,
      patch: { profitOwner: normalized },
      optimistic: { field: 'profitOwner', patch: { profitOwner: normalized } },
    });
  }, [selectedId, selectedProduct, updateProductField]);

  const saveShippingType = useCallback((raw: string) => {
    if (!selectedId || !selectedProduct) return;
    const next = (raw === 'courier' || raw === 'express' ? raw : null) as ProductShippingType | null;
    if (next === (selectedProduct.shippingType || null)) return;
    updateProductField.mutate({
      id: selectedId,
      patch: { shippingType: next },
      optimistic: { field: 'shippingType', patch: { shippingType: next } },
    });
  }, [selectedId, selectedProduct, updateProductField]);

  const savePrice = useCallback((raw: string) => {
    if (!selectedId || !selectedProduct) return;
    const trimmed = raw.trim();
    const current = selectedProduct.referencePrice == null ? '' : String(selectedProduct.referencePrice);
    if (trimmed === current) return;
    const parsed = trimmed === '' ? null : Number(trimmed);
    if (trimmed !== '' && (parsed == null || !Number.isFinite(parsed) || parsed < 0)) {
      setFieldError('El precio debe ser un número válido.');
      return;
    }
    updateProductField.mutate({
      id: selectedId,
      patch: { referencePrice: parsed },
      optimistic: { field: 'referencePrice', patch: { referencePrice: parsed } },
    });
  }, [selectedId, selectedProduct, updateProductField]);

  const saveWholesalePrice = useCallback((raw: string) => {
    if (!selectedId || !selectedProduct) return;
    const trimmed = raw.trim();
    const current = selectedProduct.wholesalePrice == null ? '' : String(selectedProduct.wholesalePrice);
    if (trimmed === current) return;
    const parsed = trimmed === '' ? null : Number(trimmed);
    if (trimmed !== '' && (parsed == null || !Number.isFinite(parsed) || parsed < 0)) {
      setFieldError('El precio por mayor debe ser un número válido.');
      return;
    }
    updateProductField.mutate({
      id: selectedId,
      patch: { wholesalePrice: parsed },
      optimistic: { field: 'wholesalePrice', patch: { wholesalePrice: parsed } },
    });
  }, [selectedId, selectedProduct, updateProductField]);

  const saveName = useCallback((raw: string) => {
    if (!selectedId || !selectedProduct) return;
    const trimmed = raw.trim();
    if (!trimmed) {
      setFieldError('El nombre no puede quedar vacío.');
      return;
    }
    if (trimmed === selectedProduct.name) return;
    updateProductField.mutate({
      id: selectedId,
      patch: { name: trimmed },
      optimistic: { field: 'name', patch: { name: trimmed } },
    });
  }, [selectedId, selectedProduct, updateProductField]);

  const saveDescription = useCallback((raw: string) => {
    if (!selectedId || !selectedProduct) return;
    const normalized = raw.trim() || null;
    const current = selectedProduct.description || '';
    if ((normalized || '') === current) return;
    updateProductField.mutate({
      id: selectedId,
      patch: { description: normalized },
      optimistic: { field: 'description', patch: { description: normalized } },
    });
  }, [selectedId, selectedProduct, updateProductField]);

  return (
    <div className="space-y-4">
      <ListingSizeNotice
        items={listingSizeMismatchQuery.data?.items || []}
        onOpenProduct={openProduct}
      />
      <CatalogInventoryKpis
        summary={inventorySummary}
        productCount={summaryQuery.data?.scopedTotal ?? (productsQuery.data ? totalCount : null)}
        loading={summaryQuery.isPending}
      />
      <CatalogFilters
        searchControl={<div className="relative min-w-0">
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
            placeholder="Buscar por producto, SKU o marca"
            className="h-11 px-9 sm:h-9"
            aria-label="Buscar por producto, SKU o marca"
          />
          {search && (
            <button
              type="button"
              onClick={() => applySearch('', true)}
              className="absolute right-1 top-1/2 grid h-9 w-9 -translate-y-1/2 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-8 sm:w-8"
              aria-label="Limpiar búsqueda"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>}
        actions={<>
          <Button type="button" variant="outline" size="icon" className="size-11 sm:size-9" onClick={refreshMarketplaceSnapshots} disabled={refreshing} aria-label="Actualizar stock y precios" title="Actualiza stock y precios de las publicaciones. No crea productos ni cambia vínculos.">
            <RefreshCw className={cn(refreshing && 'animate-spin')} />
          </Button>
          <Button type="button" onClick={() => openModal('create')} className="h-11 flex-1 sm:h-9 sm:flex-none">
            <PackagePlus data-icon="inline-start" /> Nuevo producto
          </Button>
        </>}
        status={status}
        inventoryStatus={inventoryStatus}
        publicationStatus={publicationStatus}
        sellerCoverage={sellerCoverage}
        companyIds={companyIds}
        companies={companyOptions}
        profitOwner={profitOwner}
        profitOwners={profitOwnersQuery.data?.items || []}
        onStatusChange={applyStatus}
        onInventoryStatusChange={applyInventoryStatus}
        onPublicationStatusChange={applyPublicationStatus}
        onSellerCoverageChange={applyCoverage}
        onCompanyIdsChange={applyCompanyIds}
        onProfitOwnerChange={applyProfitOwner}
        onClearFilters={clearFilters}
      />

      {visibleError && <Notice tone="error">{visibleError}</Notice>}
      {modal === null && (actionError || actionMessage) && <ActionFeedback error={actionError} message={actionMessage} />}

      <CatalogTable
        key={tableResetKey}
        products={products}
        totalCount={totalCount}
        loading={loading}
        fetching={productsQuery.isFetching}
        pageIndex={Math.floor(offset / PAGE_SIZE)}
        pageSize={PAGE_SIZE}
        sort={sort}
        onSort={applyColumnSort}
        onPageChange={handleCatalogPageChange}
        onPrefetch={handleCatalogPrefetch}
        onOpenProduct={openProduct}
        onOpenImage={openProductImage}
        onAssociateProduct={openListingAssociation}
        onTogglePublication={togglePublication}
        publicationBusyListingId={publicationBusyListingId}
      />

      <ProductDrawer
        open={selectedId != null}
        product={selectedProduct}
        loading={detailLoading}
        tab={detailTab}
        onTabChange={setDetailTab}
        movements={movements}
        movementsLoading={movementsQuery.isFetching}
        sales={sales}
        salesLoading={salesQuery.isFetching}
        returns={returns}
        returnsLoading={returnsQuery.isFetching}
        returnIncidentBusyId={returnIncidentBusyId}
        onSetReturnIncident={(orderId, condition) => returnIncidentMutation.mutate({ orderId, condition })}
        onClearReturnIncident={(orderId) => returnIncidentMutation.mutate({ orderId, condition: null })}
        salesRange={salesRange}
        onSalesRangeChange={setSalesRange}
        hasPreviousProduct={hasPreviousProduct}
        hasNextProduct={hasNextProduct}
        productPosition={selectedProductPosition}
        totalProducts={totalCount}
        productNavigationBusy={productNavigationBusy}
        onPreviousProduct={() => void navigateProduct('previous')}
        onNextProduct={() => void navigateProduct('next')}
        onClose={() => { setSelectedId(null); setDetailTab('overview'); }}
        holdOpen={modal === 'adjust' || modal === 'seller_stock' || modal === 'image' || modal === 'publish_visual' || modal === 'unpublish_visual' || modal === 'publish_store'}
        onOpenImage={openProductImage}
        onAdjust={openAdjust}
        onEditImage={() => {
          setImageUrl(selectedProduct?.imageUrl || '');
          openModal('image');
        }}
        profitOwners={profitOwnersQuery.data?.items || []}
        savingField={savingField}
        savedField={savedField}
        fieldError={fieldError}
        onSaveCommission={saveCommission}
        onSaveProfitOwner={saveProfitOwner}
        onSaveShippingType={saveShippingType}
        onSavePrice={savePrice}
        onSaveWholesalePrice={saveWholesalePrice}
        onSaveName={saveName}
        onSaveDescription={saveDescription}
        onPublish={() => selectedProduct && openPublishVisual(selectedProduct)}
        onAssociate={() => selectedProduct && openListingAssociation(selectedProduct)}
        onDisassociate={setUnlinkListing}
        onTogglePublication={togglePublication}
        publicationBusyListingId={publicationBusyListingId}
        publicationActionError={actionError}
        publicationActionMessage={actionMessage}
        onEditSellerStock={openSellerStock}
      />

      <ProductImageDialog preview={imagePreview} onClose={() => setImagePreview(null)} />

      {modal === 'create' && <Modal title="Nuevo producto" subtitle="Crea el producto; el stock empieza en cero." onClose={() => setModal(null)}><form onSubmit={createProduct} className="space-y-4"><div className="grid gap-3 md:grid-cols-2"><Field label="SKU interno (ej. AG3)" value={createForm.mainSku} onChange={(value) => setCreateForm({ ...createForm, mainSku: value })} required /><Field label="Nombre" value={createForm.name} onChange={(value) => setCreateForm({ ...createForm, name: value })} required /><Field label="Marca" value={createForm.brand} onChange={(value) => setCreateForm({ ...createForm, brand: value })} /><Field label="Precio" type="number" value={createForm.referencePrice} onChange={(value) => setCreateForm({ ...createForm, referencePrice: value })} /><Field label="Precio por mayor" type="number" value={createForm.wholesalePrice} onChange={(value) => setCreateForm({ ...createForm, wholesalePrice: value })} /><Field label="Comisión" type="number" value={createForm.commissionAmount} onChange={(value) => setCreateForm({ ...createForm, commissionAmount: value })} /><Field label="Beneficiario" value={createForm.profitOwner} onChange={(value) => setCreateForm({ ...createForm, profitOwner: value })} list="profit-owner-options" /><Field label="Imagen URL" value={createForm.imageUrl} onChange={(value) => setCreateForm({ ...createForm, imageUrl: value })} className="md:col-span-2" /></div><ProfitOwnerOptions owners={profitOwnersQuery.data?.items || []} /><TextArea label="Descripción" value={createForm.description} onChange={(value) => setCreateForm({ ...createForm, description: value })} /><ActionFeedback error={actionError} message={actionMessage} /><Submit busy={busy}>Crear producto</Submit></form></Modal>}

      {modal === 'adjust' && selectedProduct && (
        <Modal
          title={`Ajustar stock · ${selectedProduct.mainSku}`}
          subtitle={`En almacén ${formatNumber(selectedProduct.quantityOnHand)} u. El ajuste no toca lo reservado.`}
          onClose={() => setModal(null)}
        >
          <form onSubmit={adjustInventory} className="space-y-4">
            <FilterChips
              ariaLabel="Tipo de ajuste"
              value={adjustForm.mode}
              onChange={(mode) => setAdjustForm({
                mode,
                reason: adjustForm.reason,
                value: mode === 'absolute' ? String(selectedProduct.quantityOnHand) : '',
              })}
              options={[
                { value: 'absolute', label: 'Fijar saldo' },
                { value: 'delta', label: 'Sumar o restar' },
              ]}
            />
            <Field
              label={adjustForm.mode === 'absolute' ? 'Nuevo saldo' : 'Cantidad (+ entrada / − salida)'}
              type="number"
              value={adjustForm.value}
              onChange={(value) => setAdjustForm({ ...adjustForm, value })}
              required
              min={adjustForm.mode === 'absolute' ? 0 : undefined}
              autoFocus
            />
            <TextArea label="Motivo" value={adjustForm.reason} onChange={(value) => setAdjustForm({ ...adjustForm, reason: value })} required />
            <ActionFeedback error={actionError} message={actionMessage} />
            <Submit busy={busy}>Registrar ajuste</Submit>
          </form>
        </Modal>
      )}

      {modal === 'seller_stock' && sellerStockListing && (
        <Modal
          title={`Editar stock seller · ${sellerShortName(sellerStockListing.companyName || `Empresa ${sellerStockListing.companyId}`)}`}
          subtitle={`SKU ${sellerStockListing.sellerSku}`}
          onClose={() => { setModal(null); setSellerStockListing(null); }}
        >
          <form onSubmit={updateSellerStock} className="space-y-4">
            <Field
              label="Nuevo stock seller"
              type="number"
              value={sellerStockValue}
              onChange={setSellerStockValue}
              required
              min={0}
              step={1}
              autoFocus
            />
            <ActionFeedback error={actionError} message={actionMessage} />
            <Submit busy={busy}>Guardar stock</Submit>
          </form>
        </Modal>
      )}

      {modal === 'image' && selectedProduct && <Modal title="Foto del producto" subtitle={`${selectedProduct.name} · SKU interno ${selectedProduct.mainSku}`} onClose={() => setModal(null)}><form onSubmit={updateProductImage} className="space-y-4">
        <div className="flex items-center gap-4">
          <div className="grid h-28 w-28 shrink-0 place-items-center overflow-hidden rounded-lg bg-muted">
            {imageUrl.trim() ? <img src={imageUrl.trim()} alt="Vista previa" className="h-full w-full object-contain" /> : <ImagePlus className="h-7 w-7 text-muted-foreground" />}
          </div>
          <div className="min-w-0 flex-1">
            <label className="secondary-button mb-3 inline-flex cursor-pointer items-center gap-2">
              <Upload className="h-4 w-4" />
              Subir foto
              <input type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" disabled={busy} onChange={(event) => { void uploadProductImage(event.target.files?.[0]); event.target.value = ''; }} />
            </label>
            <Field label="O pega la URL de la foto" value={imageUrl} onChange={setImageUrl} />
            <p className="mt-2 text-xs leading-5 text-muted-foreground">La foto se guarda en el sistema; si pegas una URL de Falabella o Ripley se copia automáticamente. No modifica imágenes de publicaciones existentes.</p>
          </div>
        </div>
        <ActionFeedback error={actionError} message={actionMessage} />
        <div className="flex items-center justify-between border-t border-border pt-4">
          <button type="button" onClick={() => setImageUrl('')} className="secondary-button" disabled={!imageUrl}>Quitar foto</button>
          <button type="submit" className="primary-button" disabled={busy}>{busy && <Loader2 className="h-4 w-4 animate-spin" />} Guardar foto</button>
        </div>
      </form></Modal>}

      <Sheet open={modal === 'associate_listing' && associationProduct != null} onOpenChange={(open) => { if (!open) { window.clearTimeout(associationSearchTimer.current); setModal(null); setAssociationProduct(null); setAssociationListingIds([]); } }}>
        <SheetContent className="sm:max-w-2xl">
          <SheetHeader className="border-b border-border px-5 py-4 pr-16">
            <SheetTitle>Asociar productos</SheetTitle>
            <SheetDescription className="truncate">{associationProduct ? `${associationProduct.name} · SKU ${associationProduct.mainSku}` : ''}</SheetDescription>
          </SheetHeader>
          <form onSubmit={associateListing} className="flex min-h-0 flex-1 flex-col">
            <div className="grid grid-cols-2 gap-2 border-b border-border px-5 py-3 sm:grid-cols-[minmax(0,1fr)_10.5rem_11rem]">
              <div className="relative col-span-2 min-w-0 sm:col-span-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={associationSearch}
                  onChange={(event) => applyAssociationSearch(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      applyAssociationSearch(associationSearch, true);
                    }
                  }}
                  placeholder="Buscar nombre o SKU"
                  className="h-10 pl-9"
                  aria-label="Buscar por nombre, SKU o seller"
                  autoFocus
                />
              </div>
              <Select value={associationChannel} onValueChange={(value: AssociationChannel) => { setAssociationChannel(value); setAssociationListingIds([]); setAssociationPage(0); }}><SelectTrigger className="h-10" aria-label="Filtrar por canal"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">Todos los canales</SelectItem><SelectItem value="falabella">Falabella</SelectItem><SelectItem value="ripley">Ripley</SelectItem><SelectItem value="mercado_libre">Mercado Libre</SelectItem><SelectItem value="medusa">Tienda (Medusa)</SelectItem></SelectContent></Select>
              <Select value={associationAvailability} onValueChange={(value: AssociationAvailability) => { setAssociationAvailability(value); setAssociationListingIds([]); setAssociationPage(0); }}><SelectTrigger className="h-10" aria-label="Filtrar por disponibilidad"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="recommended">Activos con stock</SelectItem><SelectItem value="all">Cualquier estado</SelectItem></SelectContent></Select>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto" aria-label="Productos disponibles para asociar">
              {unlinkedListingsQuery.isPending ? (
                <AssociationCandidatesSkeleton
                  search={associationSubmittedSearch}
                  channel={associationChannel}
                />
              )
                : unlinkedListingsQuery.isError ? <div className="px-5 py-10 text-sm text-red-700">No se pudieron cargar los productos de los canales.</div>
                  : unlinkedListings.length === 0 ? <div className="px-5 py-10 text-center"><Store className="mx-auto h-7 w-7 text-muted-foreground" />
                    {hiddenAssociationCandidateTotal > 0
                      ? <><p className="mt-3 text-sm font-medium">Hay {formatNumber(hiddenAssociationCandidateTotal)} productos fuera del filtro</p><p className="mt-1 text-xs text-muted-foreground">Están inactivos o sin stock.</p><Button type="button" variant="outline" size="sm" className="mt-4" onClick={() => { setAssociationAvailability('all'); setAssociationPage(0); }}>Mostrar cualquier estado</Button></>
                      : <><p className="mt-3 text-sm font-medium">No hay productos para estos filtros</p><p className="mt-1 text-xs text-muted-foreground">Prueba otro canal o quita los filtros.</p></>}
                  </div>
                    : unlinkedListings.map((listing) => {
                      const candidateKey = listing.candidateKey || `listing:${listing.id}`;
                      const selected = associationListingIds.includes(candidateKey);
                      const toggle = () => setAssociationListingIds((current) => selected ? current.filter((id) => id !== candidateKey) : [...current, candidateKey]);
                      const candidateImage = listingImageUrl(listing);
                      return <label key={candidateKey} className={cn('flex cursor-pointer items-start gap-3 border-b border-border px-5 py-3 hover:bg-muted/50', selected && 'bg-primary/5')}>
                        <Checkbox checked={selected} onCheckedChange={toggle} aria-label={`Seleccionar ${listing.title || listing.sellerSku}`} className="mt-1" />
                        {candidateImage ? <img src={candidateImage} alt="" className="h-14 w-14 shrink-0 rounded-md bg-muted object-contain" /> : <span className="grid h-14 w-14 shrink-0 place-items-center rounded-md bg-muted"><Boxes className="h-5 w-5 text-muted-foreground" /></span>}
                        <span className="min-w-0 flex-1"><strong className="block line-clamp-2 text-sm leading-5">{listing.title || listing.sellerSku}</strong><span className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground"><span className="font-mono">{listing.sellerSku}</span><span>{sellerShortName(listing.companyName || `Empresa ${listing.companyId}`)}</span><ChannelBadge value={listing.channelCode} listing={listing} /><span>{formatNumber(listing.marketplaceQuantity)} u</span>{listing.association.kind === 'linked_elsewhere' ? <span className="font-medium text-amber-700">Asociado a {listing.association.mainSku || 'otro master'}</span> : null}</span></span>
                      </label>;
                    })}
            </div>
            <div className="border-t border-border bg-background px-5 py-3">
              <ActionFeedback error={actionError} message={actionMessage} />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center"><Button type="button" variant="ghost" size="sm" disabled={associationPage === 0 || busy} onClick={() => { setAssociationPage((page) => Math.max(0, page - 1)); setAssociationListingIds([]); }} aria-label="Página anterior"><ChevronLeft /></Button><span className="min-w-20 text-center text-xs text-muted-foreground">Página {associationPage + 1}</span><Button type="button" variant="ghost" size="sm" disabled={!hasNextAssociationPage || busy} onClick={() => { setAssociationPage((page) => page + 1); setAssociationListingIds([]); }} aria-label="Página siguiente"><ChevronRight /></Button></div>
                <div className="flex items-center gap-3"><span className="text-sm text-muted-foreground">{associationListingIds.length} seleccionados</span><button type="submit" className="primary-button" disabled={associationListingIds.length === 0 || busy}>{busy && <Loader2 className="h-4 w-4 animate-spin" />} Asociar</button></div>
              </div>
            </div>
          </form>
        </SheetContent>
      </Sheet>

      <Dialog open={unlinkListing != null} onOpenChange={(open) => { if (!open) setUnlinkListing(null); }}>
        <DialogContent>
          <DialogHeader><DialogTitle>Desasociar producto</DialogTitle><DialogDescription>{unlinkListing ? `${unlinkListing.title || unlinkListing.sellerSku} dejará de pertenecer al producto master. La publicación no se elimina del canal.` : ''}</DialogDescription></DialogHeader>
          <ActionFeedback error={actionError} message="" />
          <div className="flex justify-end gap-2"><Button variant="outline" onClick={() => setUnlinkListing(null)} disabled={busy}>Cancelar</Button><Button variant="destructive" onClick={() => void disassociateListing()} disabled={busy}>{busy && <Loader2 className="animate-spin" />} Desasociar</Button></div>
        </DialogContent>
      </Dialog>

      {modal === 'publish_visual' && selectedProduct && <Modal title="Nueva publicación" subtitle={`${selectedProduct.name} · ${publishCopy.subtitle}`} onClose={() => setModal(null)}><form onSubmit={submitPublish} className="space-y-5">
        <Notice tone="info">{publishCopy.notice}</Notice>
        <div className="grid gap-3 md:grid-cols-2">
          <label className="label">Canal<Select value={publishVisual.channelCode} onValueChange={(value) => {
            setActionMessage('');
            setPublishVisual((current) => ({ ...current, channelCode: value }));
          }}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="falabella">Falabella</SelectItem><SelectItem value="ripley">Ripley</SelectItem><SelectItem value="mercadolibre">Mercado Libre</SelectItem></SelectContent></Select></label>
          <label className="label">Seller<Select value={publishVisual.companyId} onValueChange={(value) => {
            const company = companies.find((candidate) => String(candidate.id) === value);
            setActionMessage('');
            setPublishVisual((current) => ({
              ...current,
              companyId: value,
              sellerSku: company ? suggestedSellerSku(selectedProduct, company) : '',
              price: current.price || String(selectedProduct.referencePrice ?? selectedProduct.sellerPriceMin ?? ''),
            }));
          }}><SelectTrigger><SelectValue placeholder="Selecciona seller" /></SelectTrigger><SelectContent>{companies.map((company) => <SelectItem key={company.id} value={String(company.id)}>{companyName(company)} · ID {company.id}</SelectItem>)}</SelectContent></Select></label>
          <div>
            <Field label="SKU del seller" value={publishVisual.sellerSku} onChange={(value) => setPublishVisual((current) => ({ ...current, sellerSku: value }))} required />
            <p className="mt-1.5 text-xs text-muted-foreground">Se sugiere usando el seller y su ID de empresa; puedes editarlo.</p>
          </div>
          <div>
            <Field label="Precio de publicación" type="number" value={publishVisual.price} onChange={(value) => setPublishVisual((current) => ({ ...current, price: value }))} required />
            <p className="mt-1.5 text-xs text-muted-foreground">Precio para este seller. No cambia el precio del producto maestro.</p>
          </div>
        </div>
        <div>
          <div className="flex items-center justify-between gap-3">
            <div><p className="text-sm font-medium">Fotos de la publicación</p><p className="mt-0.5 text-xs text-muted-foreground">Puedes usar la foto principal y agregar hasta 6 imágenes para esta vista.</p></div>
            <label className="secondary-button cursor-pointer"><ImagePlus className="h-4 w-4" /> Agregar fotos<input type="file" accept="image/*" multiple className="sr-only" onChange={(event) => {
              const files = Array.from(event.target.files || []).slice(0, Math.max(0, 6 - publishVisual.images.length));
              Promise.all(files.map((file) => new Promise<string>((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(String(reader.result || ''));
                reader.onerror = () => reject(reader.error);
                reader.readAsDataURL(file);
              }))).then((images) => setPublishVisual((current) => ({ ...current, images: [...current.images, ...images].slice(0, 6) }))).catch(() => setActionError('No se pudieron leer las imágenes seleccionadas.'));
              event.target.value = '';
            }} /></label>
          </div>
          {publishVisual.images.length ? <ul className="mt-3 flex flex-wrap gap-2">
            {publishVisual.images.map((image, index) => <li key={`${image.slice(0, 32)}-${index}`} className="group relative h-20 w-20 overflow-hidden rounded-md border border-border bg-muted">
              <img src={image} alt={`Foto ${index + 1}`} className="h-full w-full object-cover" />
              <button type="button" onClick={() => setPublishVisual((current) => ({ ...current, images: current.images.filter((_, imageIndex) => imageIndex !== index) }))} className="absolute right-1 top-1 grid h-6 w-6 place-items-center rounded-md bg-background/90 text-foreground opacity-0 shadow-sm transition-opacity group-hover:opacity-100 group-focus-within:opacity-100" aria-label={`Quitar foto ${index + 1}`}><X className="h-3.5 w-3.5" /></button>
            </li>)}
          </ul> : <div className="mt-3 grid h-20 place-items-center rounded-md border border-dashed border-border text-xs text-muted-foreground">Sin fotos seleccionadas</div>}
        </div>
        {visualListingExists && <Notice tone="info">Este producto ya tiene una publicación asociada para esa empresa y canal.</Notice>}
        <ActionFeedback error={actionError} message={actionMessage} />
        <div className="flex justify-end border-t border-border pt-4"><button disabled={busy || !publishVisual.companyId || !publishVisual.sellerSku.trim() || !(Number(publishVisual.price) > 0) || visualListingExists} className="primary-button" type="submit">{busy && <Loader2 className="h-4 w-4 animate-spin" />}{publishCopy.submit}</button></div>
      </form></Modal>}

      {modal === 'unpublish_visual' && unpublishListing && <Modal title={unpublishCopy.title} subtitle={unpublishCopy.subtitle} onClose={() => { setModal(null); setUnpublishListing(null); setUnpublishConfirmation(''); }}><form onSubmit={submitUnpublish} className="space-y-4">
        <div className="rounded-lg bg-red-50 px-3 py-3 text-sm text-red-800"><ShieldAlert className="mr-2 inline h-4 w-4" />{isMedusaListing(unpublishListing) ? 'Pasar a borrador detiene las ventas en ' : 'Despublicar puede detener ventas en '}<strong>{isMedusaListing(unpublishListing) ? medusaStoreName(unpublishListing) : sellerShortName(unpublishListing.companyName)}</strong>. Requiere confirmación explícita.</div>
        <div className="grid grid-cols-2 gap-3 text-sm"><InfoValue label="Canal" value={isMedusaListing(unpublishListing) ? medusaStoreName(unpublishListing) : channelLabel(unpublishListing.channelCode)} /><InfoValue label="SKU seller" value={unpublishListing.sellerSku} /></div>
        <Field label={`Escribe ${UNPUBLISH_CONFIRMATION_TEXT} para confirmar`} value={unpublishConfirmation} onChange={setUnpublishConfirmation} required />
        <ActionFeedback error={actionError} message={actionMessage} />
        <div className="flex justify-end border-t border-border pt-4"><button disabled={busy || unpublishConfirmation !== UNPUBLISH_CONFIRMATION_TEXT} className="inline-flex h-9 items-center justify-center gap-2 rounded-md bg-red-600 px-4 text-sm font-medium text-white disabled:cursor-not-allowed disabled:opacity-40" type="submit">{busy && <Loader2 className="h-4 w-4 animate-spin" />}{unpublishCopy.submit}</button></div>
      </form></Modal>}

      {modal === 'publish_store' && publishStoreListing && (() => {
        const copy = medusaPublishCopy(publishStoreListing);
        return <Modal title={copy.title} subtitle={copy.subtitle} onClose={() => { setModal(null); setPublishStoreListing(null); }}><form onSubmit={submitStorePublish} className="space-y-4">
          <div className="grid grid-cols-2 gap-3 text-sm"><InfoValue label="Seller" value={sellerShortName(publishStoreListing.companyName || `Empresa ${publishStoreListing.companyId}`)} /><InfoValue label="SKU seller" value={publishStoreListing.sellerSku} /></div>
          <ActionFeedback error={actionError} message={actionMessage} />
          <div className="flex justify-end gap-2 border-t border-border pt-4"><Button type="button" variant="outline" onClick={() => { setModal(null); setPublishStoreListing(null); }} disabled={busy}>Cancelar</Button><Button type="submit" disabled={busy}>{busy && <Loader2 className="animate-spin" />}{copy.submit}</Button></div>
        </form></Modal>;
      })()}
    </div>
  );
}

function CopyableSku({
  sku,
  title = 'Copiar SKU interno',
  copiedTitle,
  className = 'mt-1 inline-flex items-center gap-1.5 font-mono text-xs font-semibold tracking-wide text-muted-foreground hover:text-foreground',
}: {
  sku: string;
  title?: string;
  copiedTitle?: string;
  className?: string;
}) {
  const [copiedSku, setCopiedSku] = useState<string | null>(null);
  const copied = copiedSku === sku;
  return (
    <button
      type="button"
      title={copied ? copiedTitle || title : title}
      aria-label={`Copiar SKU ${sku}`}
      onClick={async (event) => {
        event.stopPropagation();
        await navigator.clipboard.writeText(sku);
        setCopiedSku(sku);
        window.setTimeout(() => setCopiedSku((current) => current === sku ? null : current), 1400);
      }}
      className={className}
    >
      {sku}
      {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
    </button>
  );
}

const CatalogProductIdentity = memo(function CatalogProductIdentity({
  product,
  expanded,
  onToggleExpand,
  onOpenProduct,
  onOpenImage,
}: {
  product: Product;
  expanded: boolean;
  onToggleExpand: (productId: number) => void;
  onOpenProduct: (productId: number) => void;
  onOpenImage: (product: Product) => void;
}) {
  return (
    <div className="grid min-w-0 grid-cols-[2.5rem_3rem_minmax(0,1fr)] items-center gap-x-3 gap-y-3">
      <button
        type="button"
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          onToggleExpand(product.id);
        }}
        className="grid h-10 w-10 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        aria-label={`${expanded ? 'Contraer' : 'Expandir'} publicaciones de ${product.name}`}
        aria-expanded={expanded}
      >
        <ChevronRight className={cn('h-4 w-4 transition-transform', expanded && 'rotate-90')} />
      </button>
      {product.imageUrl
        ? <button
            type="button"
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onOpenImage(product);
            }}
            className="group relative h-12 w-12 shrink-0 cursor-zoom-in overflow-hidden rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
            aria-label={`Ampliar foto de ${product.name}`}
            title="Ampliar foto"
          >
            <img src={product.imageUrl} alt="" loading="lazy" decoding="async" className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-105" />
            <span className="absolute inset-0 grid place-items-center bg-black/45 text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" aria-hidden="true"><Maximize2 className="h-4 w-4" /></span>
          </button>
        : <span className="grid h-12 w-12 shrink-0 place-items-center rounded-lg bg-muted"><Boxes className="h-4 w-4" /></span>}
      <span className="min-w-0 flex-1">
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            onOpenProduct(product.id);
          }}
          className="block w-full text-left hover:underline focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <strong className="block whitespace-normal break-words text-sm leading-5">{product.name}</strong>
        </button>
        <CopyableSku sku={product.mainSku} />
      </span>
      <span className="col-span-3 grid grid-cols-2 gap-x-5 gap-y-2 border-t border-border/60 pt-3 sm:hidden">
        <span className="min-w-0">
          <span className="block text-[10px] font-medium uppercase tracking-wide text-muted-foreground">Precio</span>
          <CatalogPriceCell product={product} compact />
        </span>
        <span className="min-w-0">
          <span className="block text-[10px] font-medium uppercase tracking-wide text-muted-foreground">Stock</span>
          <CatalogStockCell product={product} compact />
        </span>
        <span className="min-w-0">
          <span className="block text-[10px] font-medium uppercase tracking-wide text-muted-foreground">Ritmo</span>
          <CatalogPaceCell product={product} compact />
        </span>
        <span className="flex min-w-0 items-end justify-end">
          <ProductStatusBadge product={product} compact />
        </span>
      </span>
    </div>
  );
});

const CatalogTable = memo(function CatalogTable({
  products,
  totalCount,
  loading,
  fetching,
  pageIndex,
  pageSize,
  sort,
  onSort,
  onPageChange,
  onPrefetch,
  onOpenProduct,
  onOpenImage,
  onAssociateProduct,
  onTogglePublication,
  publicationBusyListingId,
}: {
  products: Product[];
  totalCount: number;
  loading: boolean;
  fetching: boolean;
  pageIndex: number;
  pageSize: number;
  sort: CatalogSort;
  onSort: (column: CatalogSortColumn) => void;
  onPageChange: (nextPage: number) => void;
  onPrefetch: (nextPage: number) => void;
  onOpenProduct: (productId: number) => void;
  onOpenImage: (product: Product) => void;
  onAssociateProduct: (product: Product) => void;
  onTogglePublication: (listing: Listing) => void;
  publicationBusyListingId: number | null;
}) {
  const [expandedRows, setExpandedRows] = useState<ExpandedState>({});
  const toggleExpand = useCallback((productId: number) => {
    const rowId = String(productId);
    setExpandedRows((current) => {
      const next = typeof current === 'object' ? { ...current } : {};
      if (next[rowId]) delete next[rowId];
      else next[rowId] = true;
      return next;
    });
  }, []);

  const columns = useMemo<ColumnDef<Product>[]>(() => [
    {
      id: 'product',
      header: 'Producto',
      cell: ({ row }) => (
        <CatalogProductIdentity
          product={row.original}
          expanded={row.getIsExpanded()}
          onToggleExpand={toggleExpand}
          onOpenProduct={onOpenProduct}
          onOpenImage={onOpenImage}
        />
      ),
    },
    {
      id: 'price',
      header: () => <CatalogSortHeader label="Precio" column="price" sort={sort} onSort={onSort} />,
      cell: ({ row }) => <CatalogPriceCell product={row.original} />,
    },
    {
      id: 'stock',
      header: () => <CatalogSortHeader label="Stock" column="stock" sort={sort} onSort={onSort} />,
      cell: ({ row }) => <CatalogStockCell product={row.original} />,
    },
    {
      id: 'pace',
      header: () => <CatalogSortHeader label="Ritmo" column="pace" sort={sort} onSort={onSort} />,
      cell: ({ row }) => <CatalogPaceCell product={row.original} />,
    },
    {
      id: 'status',
      header: 'Estado del producto',
      cell: ({ row }) => <ProductStatusBadge product={row.original} />,
    },
  ], [onOpenImage, onOpenProduct, onSort, sort, toggleExpand]);

  const table = useReactTable({
    data: products,
    columns,
    getCoreRowModel: getCoreRowModel(),
    getExpandedRowModel: getExpandedRowModel(),
    getRowCanExpand: () => true,
    getRowId: (product) => String(product.id),
    onExpandedChange: setExpandedRows,
    manualPagination: true,
    rowCount: totalCount,
    state: {
      expanded: expandedRows,
      pagination: {
        pageIndex,
        pageSize,
      },
    },
  });

  const sortState = catalogColumnSortState(sort);

  return (
    <TablePanel aria-label="Catálogo de productos">
      <div className="flex gap-1 overflow-x-auto border-b border-border px-3 py-2 sm:hidden">
        <CatalogSortHeader label="Precio" column="price" sort={sort} onSort={onSort} compact />
        <CatalogSortHeader label="Stock" column="stock" sort={sort} onSort={onSort} compact />
        <CatalogSortHeader label="Ritmo" column="pace" sort={sort} onSort={onSort} compact />
      </div>
      {loading ? <CatalogTableSkeleton /> : products.length === 0 ? <EmptyBlock /> : (
        <div className="min-w-0" aria-busy={fetching}>
          <Table className="table-fixed">
            <colgroup>
              <col className="w-full sm:w-[38%]" />
              <col className="hidden sm:table-column sm:w-[12%]" />
              <col className="hidden sm:table-column sm:w-[16%]" />
              <col className="hidden sm:table-column sm:w-[16%]" />
              <col className="hidden sm:table-column sm:w-[18%]" />
            </colgroup>
            <TableHeader>
              {table.getHeaderGroups().map((headerGroup) => <TableRow key={headerGroup.id} className="bg-muted/50 hover:bg-muted/50">
                {headerGroup.headers.map((header) => {
                  const columnId = header.column.id;
                  const sortable = columnId === 'price' || columnId === 'stock' || columnId === 'pace';
                  const ariaSort = sortable && sortState?.column === columnId
                    ? (sortState.dir === 'asc' ? 'ascending' : 'descending')
                    : sortable ? 'none' : undefined;
                  return <TableHead
                    key={header.id}
                    aria-sort={ariaSort}
                    className={cn('min-w-0', CATALOG_COLUMN_CLASS_NAMES[header.column.id as keyof typeof CATALOG_COLUMN_CLASS_NAMES])}
                  >{header.isPlaceholder ? null : flexRender(header.column.columnDef.header, header.getContext())}</TableHead>;
                })}
              </TableRow>)}
            </TableHeader>
            <TableBody>{table.getRowModel().rows.map((row) => <Fragment key={row.id}>
              <TableRow
                className={cn('cursor-pointer align-middle focus-visible:bg-muted/30 focus-visible:outline-none', row.getIsExpanded() && 'border-b-0 bg-muted/20')}
                tabIndex={0}
                onClick={() => onOpenProduct(row.original.id)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    onOpenProduct(row.original.id);
                  }
                }}
              >
                {row.getVisibleCells().map((cell) => <TableCell key={cell.id} className={cn(
                  'min-w-0',
                  CATALOG_COLUMN_CLASS_NAMES[cell.column.id as keyof typeof CATALOG_COLUMN_CLASS_NAMES],
                  cell.column.id === 'product' ? 'whitespace-normal' : 'hidden sm:table-cell',
                )}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</TableCell>)}
              </TableRow>
              {row.getIsExpanded() && <ExpandedProductPublications
                product={row.original}
                listings={row.original.listings}
                onOpenDetail={onOpenProduct}
                onAssociateProduct={onAssociateProduct}
                onTogglePublication={onTogglePublication}
                publicationBusyListingId={publicationBusyListingId}
              />}
            </Fragment>)}</TableBody>
          </Table>
        </div>
      )}
      {totalCount > 0 ? <DataTablePagination
        pageIndex={pageIndex}
        pageSize={pageSize}
        totalCount={totalCount}
        fetching={fetching}
        onPageChange={onPageChange}
        onPrefetch={onPrefetch}
      /> : null}
    </TablePanel>
  );
});

const ExpandedProductPublications = memo(function ExpandedProductPublications({
  product,
  listings: providedListings,
  onOpenDetail,
  onAssociateProduct,
  onTogglePublication,
  publicationBusyListingId,
}: {
  product: Product;
  listings?: Listing[];
  onOpenDetail: (productId: number) => void;
  onAssociateProduct: (product: Product) => void;
  onTogglePublication: (listing: Listing) => void;
  publicationBusyListingId: number | null;
}) {
  const shouldFetch = providedListings === undefined;
  const detailQuery = useQuery({
    queryKey: ['catalog-product-detail', product.id],
    queryFn: () => api.getCatalogProduct(product.id),
    enabled: shouldFetch,
    staleTime: 30_000,
    retry: 1,
  });
  const sourceListings = providedListings ?? ((detailQuery.data as Product | undefined)?.listings || []);
  const listings = useMemo(() => sourceListings.filter((listing) => listing.status !== 'unlinked'), [sourceListings]);

  if (shouldFetch && detailQuery.isPending) return <TableRow className="bg-muted/15 hover:bg-muted/15" onClick={(event) => event.stopPropagation()}>
    <TableCell colSpan={CATALOG_COLUMN_COUNT} className="h-14 py-2 pl-[6.5rem] text-xs text-muted-foreground">
      <span className="inline-flex items-center gap-2"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Cargando publicaciones…</span>
    </TableCell>
  </TableRow>;

  if (shouldFetch && detailQuery.isError) return <TableRow className="bg-red-50/60 hover:bg-red-50/60" onClick={(event) => event.stopPropagation()}>
    <TableCell colSpan={CATALOG_COLUMN_COUNT} className="h-14 py-2 pl-[6.5rem] text-sm text-red-700">No se pudieron cargar las publicaciones.</TableCell>
  </TableRow>;

  return <>
    {listings.length ? listings.map((listing, index) => {
      const sellerName = sellerShortName(listing.companyName || `Empresa ${listing.companyId}`);
      const publication = publicationPresentation(listing);
      const publicationPending = publicationBusyListingId === listing.id;
      const isLast = index === listings.length - 1;
      return <TableRow
        key={listing.id}
        className={cn(
          'bg-muted/15 hover:bg-muted/30',
          sellerPublicationRowBorderClass(isLast),
        )}
        onClick={(event) => event.stopPropagation()}
      >
        <TableCell className="whitespace-normal py-2.5 pr-3 align-middle">
          <div className="min-w-0 pl-[4.5rem]">
            <button
              type="button"
              onClick={() => onOpenDetail(product.id)}
              className="line-clamp-2 text-left text-sm font-medium leading-5 text-foreground hover:underline focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >{listing.title || product.name}</button>
            <span className="mt-1 line-clamp-2 text-xs font-semibold text-foreground" title={listing.companyName || undefined}>{sellerName}</span>
            <div className="mt-1 flex flex-nowrap items-center gap-2 text-xs">
              <CopyableSku
                sku={listing.sellerSku}
                title="Copiar SKU del seller"
                copiedTitle="SKU copiado"
                className="relative inline-flex shrink-0 items-center gap-1 font-mono font-medium tabular-nums text-muted-foreground after:absolute after:-inset-2 hover:text-foreground focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
              <ChannelBadge value={listing.channelCode} listing={listing} />
            </div>
            <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 sm:hidden">
              <div><span className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">Precio</span><SellerPrice listing={listing} /></div>
              <div><span className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">{isMedusaListing(listing) ? 'Stock tienda' : 'Stock seller'}</span><SellerStock listing={listing} /></div>
              <div className="col-span-2 flex items-center justify-between border-t border-border/60 pt-2">
                <span className={cn('inline-flex items-center gap-1.5 text-xs font-medium', publication.className)}>{publicationPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}{publicationPending ? 'Enviando…' : publication.label}</span>
                <Switch
                  checked={publication.visible}
                  onCheckedChange={() => onTogglePublication(listing)}
                  disabled={publicationBusyListingId != null}
                  aria-busy={publicationPending}
                  aria-label={`${publication.visible ? 'Despublicar' : 'Publicar'} ${listing.sellerSku} de ${sellerName}`}
                />
              </div>
            </div>
          </div>
        </TableCell>
        <TableCell className="hidden py-2.5 align-middle sm:table-cell"><SellerPrice listing={listing} /></TableCell>
        <TableCell className="hidden py-2.5 align-middle sm:table-cell"><SellerStock listing={listing} /></TableCell>
        <TableCell className="hidden py-2.5 align-middle sm:table-cell" />
        <TableCell className="hidden py-2.5 align-middle sm:table-cell">
          <div className="flex items-center gap-2">
            <span className={cn('hidden items-center gap-1.5 text-xs font-medium xl:inline-flex', publication.className)}>{publicationPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}{publicationPending ? 'Enviando…' : publication.label}</span>
            <Switch
              checked={publication.visible}
              onCheckedChange={() => onTogglePublication(listing)}
              disabled={publicationBusyListingId != null}
              aria-busy={publicationPending}
              aria-label={`${publication.visible ? 'Despublicar' : 'Publicar'} ${listing.sellerSku} de ${sellerName}`}
            />
          </div>
        </TableCell>
      </TableRow>;
    }) : <TableRow className={cn(sellerPublicationRowBorderClass(false), 'bg-muted/15 hover:bg-muted/15')} onClick={(event) => event.stopPropagation()}>
      <TableCell colSpan={CATALOG_COLUMN_COUNT} className="h-14 py-2 pl-[6.5rem] text-sm text-muted-foreground">Sin publicaciones asociadas.</TableCell>
    </TableRow>}
    <TableRow className={cn(sellerPublicationRowBorderClass(true), 'bg-muted/15 hover:bg-muted/30')} onClick={(event) => event.stopPropagation()}>
      <TableCell colSpan={CATALOG_COLUMN_COUNT} className="h-11 py-0 pl-[6.5rem]">
        <button
          type="button"
          onClick={() => onAssociateProduct(product)}
          className="-ml-2 inline-flex min-h-11 w-full items-center gap-2 rounded-md px-2 text-sm font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Plus className="h-4 w-4 text-muted-foreground" /> Asociar producto
        </button>
      </TableCell>
    </TableRow>
  </>;
});

function ProductDrawer({
  open, product, loading, tab, onTabChange, movements, movementsLoading, sales, salesLoading, returns, returnsLoading,
  returnIncidentBusyId, onSetReturnIncident, onClearReturnIncident,
  salesRange, onSalesRangeChange, hasPreviousProduct, hasNextProduct, productPosition, totalProducts, productNavigationBusy,
  onPreviousProduct, onNextProduct, onClose, holdOpen = false, onOpenImage, onAdjust, onEditImage, onPublish, onAssociate, onTogglePublication,
  onDisassociate, onEditSellerStock, publicationBusyListingId, publicationActionError, publicationActionMessage, profitOwners, savingField, savedField, fieldError, onSaveCommission, onSaveProfitOwner, onSaveShippingType, onSavePrice, onSaveWholesalePrice, onSaveName,
  onSaveDescription,
}: {
  open: boolean;
  product: Product | null;
  loading: boolean;
  tab: 'overview' | 'listings' | 'inventory' | 'sales' | 'returns';
  onTabChange: (tab: 'overview' | 'listings' | 'inventory' | 'sales' | 'returns') => void;
  movements: Movement[];
  movementsLoading: boolean;
  sales?: SalesSummary;
  salesLoading: boolean;
  returns?: ReturnsSummary;
  returnsLoading: boolean;
  returnIncidentBusyId: number | null;
  onSetReturnIncident: (orderId: number, condition: 'not_arrived' | 'unusable') => void;
  onClearReturnIncident: (orderId: number) => void;
  salesRange: '30' | '90' | '365' | 'all';
  onSalesRangeChange: (range: '30' | '90' | '365' | 'all') => void;
  hasPreviousProduct: boolean;
  hasNextProduct: boolean;
  productPosition: number | null;
  totalProducts: number;
  productNavigationBusy: boolean;
  onPreviousProduct: () => void;
  onNextProduct: () => void;
  onClose: () => void;
  holdOpen?: boolean;
  onOpenImage: (product: Product) => void;
  onAdjust: () => void;
  onEditImage: () => void;
  onPublish: () => void;
  onAssociate: () => void;
  onDisassociate: (listing: Listing) => void;
  onTogglePublication: (listing: Listing) => void;
  onEditSellerStock: (listing: Listing) => void;
  publicationBusyListingId: number | null;
  publicationActionError: string;
  publicationActionMessage: string;
  profitOwners: string[];
  savingField: ProductEditableField | null;
  savedField: ProductEditableField | null;
  fieldError: string;
  onSaveCommission: (value: string) => void;
  onSaveProfitOwner: (value: string) => void;
  onSaveShippingType: (value: string) => void;
  onSavePrice: (value: string) => void;
  onSaveWholesalePrice: (value: string) => void;
  onSaveName: (value: string) => void;
  onSaveDescription: (value: string) => void;
}) {
  const [listingFilter, setListingFilter] = useState<'all' | 'visible' | 'hidden'>('all');
  const associatedListings = product?.listings || [];
  const publishedListings = associatedListings.filter(isActivelyPublished);
  const salesPace = product ? catalogSalesPace(product) : null;
  const listingRows = listingFilter === 'visible'
    ? publishedListings
    : listingFilter === 'hidden'
      ? associatedListings.filter((listing) => !isActivelyPublished(listing))
      : associatedListings;

  const notionTabClass = 'h-9 flex-none rounded-lg px-3 text-[13px] font-medium text-muted-foreground shadow-none hover:bg-muted/70 hover:text-foreground data-active:bg-muted! data-active:text-foreground! after:hidden';

  const keepStackedOverlay = (event: Event) => {
    if (eventFromStackedOverlay(event)) event.preventDefault();
  };

  return <Sheet open={open} onOpenChange={(next) => { if (!next && !holdOpen) onClose(); }}>
    <SheetContent
      showCloseButton={false}
      className="gap-0 overflow-hidden border-l border-border/70 bg-background p-0 text-foreground shadow-2xl sm:max-w-[46rem] sm:rounded-none"
      onPointerDownOutside={keepStackedOverlay}
      onFocusOutside={keepStackedOverlay}
      onInteractOutside={keepStackedOverlay}
      onEscapeKeyDown={(event) => {
        if (holdOpen) {
          event.preventDefault();
          return;
        }
        const target = event.target as HTMLElement | null;
        if (target?.closest('input, textarea, select, [contenteditable="true"]')) event.preventDefault();
      }}
    >
      <div className="flex h-12 shrink-0 items-center justify-between border-b border-border/60 px-3">
        <div className="flex min-w-0 items-center gap-2 pl-1 text-xs text-muted-foreground">
          <span className="hidden sm:inline">Catálogo</span>
          <ChevronRight className="hidden size-3 sm:block" aria-hidden="true" />
          <span className="truncate font-mono text-foreground/70">{product?.mainSku || 'Producto'}</span>
          {savingField ? <span className="ml-1 inline-flex items-center gap-1.5" role="status"><Loader2 className="size-3 animate-spin" /> Guardando</span> : null}
          {!savingField && savedField ? <span className="ml-1 inline-flex items-center gap-1.5 text-emerald-700" role="status"><CheckCircle2 className="size-3" /> Guardado</span> : null}
        </div>
        <div className="flex items-center">
          <nav aria-label="Navegación entre productos" className="flex items-center">
            <Button variant="ghost" size="icon-sm" className="size-8 text-muted-foreground" disabled={!hasPreviousProduct || productNavigationBusy} onClick={onPreviousProduct} aria-label="Producto anterior" title="Producto anterior"><ChevronLeft className="size-4" /></Button>
            <span className="min-w-12 px-1 text-center text-xs tabular-nums text-muted-foreground" aria-live="polite">{productPosition ? `${productPosition} / ${totalProducts}` : '—'}</span>
            <Button variant="ghost" size="icon-sm" className="size-8 text-muted-foreground" disabled={!hasNextProduct || productNavigationBusy} onClick={onNextProduct} aria-label="Siguiente producto" title="Siguiente producto">{productNavigationBusy ? <Loader2 className="size-3.5 animate-spin" /> : <ChevronRight className="size-4" />}</Button>
          </nav>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="ghost" size="icon-sm" className="size-8 text-muted-foreground" aria-label="Más acciones" title="Más acciones">
                <MoreHorizontal className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-auto min-w-44">
              <DropdownMenuItem onClick={onAdjust}>Ajustar stock</DropdownMenuItem>
              <DropdownMenuItem onClick={onAssociate}>Asociar producto</DropdownMenuItem>
              <DropdownMenuItem onClick={onPublish}>Nueva publicación</DropdownMenuItem>
              {product?.imageUrl ? <DropdownMenuItem onClick={() => onOpenImage(product)}>Ampliar foto</DropdownMenuItem> : null}
              <DropdownMenuItem onClick={onEditImage}>Cambiar foto</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button type="button" variant="ghost" size="icon-sm" className="size-8 text-muted-foreground" onClick={onClose} aria-label="Cerrar" title="Cerrar">
            <X className="size-4" />
          </Button>
        </div>
      </div>

      <SheetHeader className="space-y-0 px-6 pb-6 pt-7 sm:px-10">
        {product ? (
          <>
            <div className="flex items-start gap-5">
              <div className="relative shrink-0">
                <button
                  type="button"
                  onClick={() => product.imageUrl ? onOpenImage(product) : onEditImage()}
                  className="group grid size-20 place-items-center overflow-hidden rounded-2xl bg-muted text-muted-foreground ring-1 ring-border/60 transition hover:ring-foreground/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  aria-label={product.imageUrl ? `Ampliar foto de ${product.name}` : `Agregar foto a ${product.name}`}
                >
                  {product.imageUrl
                    ? <img src={product.imageUrl} alt="" className="size-full object-contain p-1.5 transition duration-200 group-hover:scale-[1.03]" />
                    : <ImagePlus className="size-6" />}
                </button>
                <button
                  type="button"
                  onClick={onEditImage}
                  className="absolute -bottom-1 -right-1 grid size-7 place-items-center rounded-full border border-border bg-background text-muted-foreground shadow-sm transition hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  aria-label="Cambiar foto"
                  title="Cambiar foto"
                >
                  <Pencil className="size-3.5" />
                </button>
              </div>
              <div className="min-w-0 flex-1 pt-0.5">
                <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <CopyableSku sku={product.mainSku} className="inline-flex items-center gap-1.5 font-mono text-xs text-muted-foreground hover:text-foreground [&_svg]:size-3" />
                  <span aria-hidden="true">·</span>
                  <span className="inline-flex items-center gap-1.5"><span className={cn('size-1.5 rounded-full', product.status === 'active' ? 'bg-emerald-500' : 'bg-muted-foreground')} />{product.status === 'active' ? 'Activo' : product.status === 'archived' ? 'Archivado' : 'Inactivo'}</span>
                </div>
                <ProductTitleField
                  productId={product.id}
                  name={product.name}
                  saving={savingField === 'name'}
                  onSave={onSaveName}
                />
                <p className="mt-2 text-sm text-muted-foreground">{usableBrand(product.brand) || 'Sin marca'} · {associatedListings.length} {associatedListings.length === 1 ? 'publicación' : 'publicaciones'}</p>
              </div>
            </div>
            <div className="mt-6 flex flex-wrap items-center gap-2" aria-label="Acciones del producto">
              <Button type="button" size="sm" onClick={onPublish}><PackagePlus data-icon="inline-start" /> Nueva publicación</Button>
              <Button type="button" variant="outline" size="sm" onClick={onAssociate}><Plus data-icon="inline-start" /> Asociar</Button>
              <Button type="button" variant="ghost" size="sm" onClick={onAdjust}><CircleDollarSign data-icon="inline-start" /> Ajustar stock</Button>
            </div>
          </>
        ) : (
          <SheetTitle>Producto</SheetTitle>
        )}
        <SheetDescription className="sr-only">Ficha del producto</SheetDescription>
      </SheetHeader>

      {!product || loading ? <LoadingBlock /> : <Tabs value={tab} onValueChange={(value) => onTabChange(value as typeof tab)} className="min-h-0 flex-1 gap-0 overflow-hidden">
        <div className="shrink-0 border-b border-border/70 px-4 pb-2 sm:px-8">
          <TabsList variant="line" className="h-10 w-full justify-start gap-1 overflow-x-auto rounded-none bg-transparent p-0">
            <TabsTrigger value="overview" className={notionTabClass}><LayoutList className="size-3.5" /> Resumen</TabsTrigger>
            <TabsTrigger value="listings" className={notionTabClass}><Store className="size-3.5" /> Publicaciones{associatedListings.length ? <span className="ml-0.5 rounded-full bg-background/15 px-1.5 text-[11px] tabular-nums">{associatedListings.length}</span> : null}</TabsTrigger>
            <TabsTrigger value="inventory" className={notionTabClass}><Boxes className="size-3.5" /> Inventario</TabsTrigger>
            <TabsTrigger value="sales" className={notionTabClass}><BarChart3 className="size-3.5" /> Ventas</TabsTrigger>
            <TabsTrigger value="returns" className={notionTabClass}><RotateCcw className="size-3.5" /> Devoluciones</TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="overview" className="flex min-h-0 flex-col overflow-hidden">
          <div className="min-h-0 flex-1 overflow-y-auto px-6 py-6 sm:px-10">
            <ProductProperties
              product={product}
              profitOwners={profitOwners}
              savingField={savingField}
              onSavePrice={onSavePrice}
              onSaveWholesalePrice={onSaveWholesalePrice}
              onAdjust={onAdjust}
              onSaveCommission={onSaveCommission}
              onSaveProfitOwner={onSaveProfitOwner}
              onSaveShippingType={onSaveShippingType}
              onSaveDescription={onSaveDescription}
            />
            {fieldError ? <p className="mt-4 flex items-center gap-2 text-xs text-destructive" role="alert"><AlertTriangle className="size-3.5" />{fieldError}</p> : null}
          </div>
        </TabsContent>

        <TabsContent value="listings" className="min-h-0 overflow-y-auto px-6 py-6 sm:px-10">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <FilterChips
              ariaLabel="Filtrar publicaciones"
              variant="line"
              value={listingFilter}
              onChange={setListingFilter}
              options={[
                { value: 'all', label: 'Todas', count: associatedListings.length },
                { value: 'visible', label: 'Visibles', count: publishedListings.length },
                { value: 'hidden', label: 'Ocultas', count: associatedListings.length - publishedListings.length },
              ]}
            />
            <ProductPublicationActions onAssociate={onAssociate} onPublish={onPublish} />
          </div>
          {(publicationActionError || publicationActionMessage) && <div className="mt-3"><ActionFeedback error={publicationActionError} message={publicationActionMessage} /></div>}
          {!associatedListings.length ? <div className="py-12"><p className="text-sm font-medium">Sin publicaciones asociadas</p><p className="mt-1 text-[13px] text-muted-foreground">Asocia una publicación existente o prepara una nueva.</p></div>
            : !listingRows.length ? <p className="py-10 text-sm text-muted-foreground">{listingFilter === 'visible' ? 'Ninguna está visible.' : 'Ninguna está oculta.'}</p>
            : <div className="mt-2">{listingRows.map((listing) => {
              const publication = publicationPresentation(listing);
              const publicationPending = publicationBusyListingId === listing.id;
              return <article key={listing.id} className="border-b border-border/70 py-4">
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0">
                    <p className="text-sm font-medium">{sellerShortName(listing.companyName || `Empresa ${listing.companyId}`)}</p>
                    <div className="mt-1"><ChannelBadge value={listing.channelCode} listing={listing} /></div>
                    <p className="mt-2 line-clamp-2 text-sm leading-5">{listing.title || product.name}</p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2"><span className={cn('inline-flex items-center gap-1.5 text-[12px]', publication.className)}>{publicationPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}{publicationPending ? 'Enviando…' : publication.label}</span><Switch checked={publication.visible} onCheckedChange={() => onTogglePublication(listing)} disabled={publicationBusyListingId != null} aria-busy={publicationPending} aria-label={`${publication.visible ? 'Despublicar' : 'Publicar'} en ${sellerShortName(listing.companyName)}`} /><ListingActions listing={listing} onDisassociate={onDisassociate} /></div>
                </div>
                <div className="mt-3 grid gap-x-6 gap-y-3 sm:grid-cols-[minmax(0,1fr)_110px_130px]">
                  <dl className="grid min-w-0 grid-cols-2 gap-4">
                    <div><dt className="text-xs text-muted-foreground">SKU del seller</dt><dd className="mt-0.5 truncate font-mono text-[13px]">{listing.sellerSku}</dd></div>
                    <div><dt className="text-xs text-muted-foreground">Shop SKU</dt><dd className="mt-0.5 truncate font-mono text-[13px] text-muted-foreground">{listing.shopSku || '—'}</dd></div>
                  </dl>
                  <div><span className="text-xs text-muted-foreground">Precio</span><SellerPrice listing={listing} /></div>
                  <div><span className="text-xs text-muted-foreground">{isMedusaListing(listing) ? 'Stock tienda' : 'Stock seller'}</span><SellerStock listing={listing} onEdit={isMedusaListing(listing) ? undefined : () => onEditSellerStock(listing)} /></div>
                </div>
              </article>;
            })}</div>}
        </TabsContent>

        <TabsContent value="inventory" className="min-h-0 overflow-y-auto px-6 py-6 sm:px-10">
          <MetricRow columns={4}>
            <Metric label="Stock" value={`${formatNumber(product.available)} u`} hint={catalogStockHint(product) || undefined} />
            <Metric label="Reservado" value={`${formatNumber(product.quantityReserved)} u`} />
            <Metric label="En almacén" value={`${formatNumber(product.quantityOnHand)} u`} />
            <Metric
              label="Ritmo"
              value={salesPace?.rateLabel || 'Sin venta'}
              hint={salesPace?.coverLabel}
            />
          </MetricRow>
          <div className="mt-6 flex items-center justify-between gap-3">
            <div>
              <p className="text-sm font-medium">Movimientos</p>
              <p className="mt-0.5 text-xs text-muted-foreground">Cuándo salió, volvió o se ajustó.</p>
            </div>
            <Button type="button" variant="outline" size="sm" onClick={onAdjust}>
              <CircleDollarSign data-icon="inline-start" /> Ajustar stock
            </Button>
          </div>
          {movementsLoading ? <LoadingBlock /> : movements.length === 0 ? <p className="py-10 text-center text-sm text-muted-foreground">Todavía no hay movimientos registrados.</p> : <div className="mt-3 space-y-1">{movements.map((movement) => <div key={movement.id} className="flex items-start justify-between gap-3 rounded-xl px-3 py-3"><div><p className="text-sm font-medium">{movementLabel(movement.movementType, movement.reason)}</p><p className="mt-1 text-xs text-muted-foreground">{movementCaption(movement)} · {formatDate(movement.effectiveAt || movement.createdAt)}</p></div><div className="text-right"><p className={cn('font-mono text-sm font-semibold', movement.quantityDelta > 0 ? 'text-emerald-600' : 'text-red-600')}>{movement.quantityDelta > 0 ? '+' : ''}{formatNumber(movement.quantityDelta)}</p><small className="text-muted-foreground">saldo {formatNumber(movement.quantityAfter)}</small></div></div>)}</div>}
        </TabsContent>

        <TabsContent value="sales" className="min-h-0 overflow-y-auto px-6 py-6 sm:px-10">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-muted-foreground">{sales ? activityCaption(sales, 'pedidos del periodo') : 'Consulta bajo demanda.'}</p>
            <ActivityRangeChips value={salesRange} onChange={onSalesRangeChange} />
          </div>
          {salesLoading && !sales ? <LoadingBlock /> : !sales ? <LoadingBlock /> : <div className={cn('mt-5 space-y-5', salesLoading && 'opacity-70')}>
            <MetricRow>
              <Metric label="Unidades" value={formatNumber(sales.summary.unitsSold)} />
              <Metric label="Pedidos" value={formatNumber(sales.summary.ordersCount)} />
              <Metric label="Ingresos" value={formatMoney(sales.summary.revenue)} />
              <Metric label="Precio promedio" value={formatMoney(sales.summary.averageUnitPrice)} />
            </MetricRow>
            {sales.summary.ordersCount === 0 ? <div className="py-10 text-center"><BarChart3 className="mx-auto h-8 w-8 text-muted-foreground" /><p className="mt-3 text-sm font-medium">{sales.hydration.coverage.complete ? 'Sin ventas en este periodo' : 'Consulta todavía incompleta'}</p><p className="mt-1 text-xs text-muted-foreground">{sales.hydration.coverage.complete ? 'Se revisaron los pedidos disponibles de los sellers asociados.' : 'Faltan detalles de pedidos por revisar; vuelve a intentarlo.'}</p></div> : <><ProductSellerSales sales={sales} /><ProductSalesTable sales={sales.recent} /></>}
            {sales.hydration?.failed ? <p className="text-xs text-amber-700">No se pudieron consultar {sales.hydration.failed} pedidos; vuelve a intentar para completar el periodo.</p> : null}
          </div>}
        </TabsContent>

        <TabsContent value="returns" className="min-h-0 overflow-y-auto px-6 py-6 sm:px-10">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-muted-foreground">{returns ? activityCaption(returns, 'pedidos devueltos') : 'Consulta bajo demanda.'}</p>
            <ActivityRangeChips value={salesRange} onChange={onSalesRangeChange} />
          </div>
          {returnsLoading && !returns ? <LoadingBlock /> : !returns ? <LoadingBlock /> : <div className={cn('mt-5 space-y-5', returnsLoading && 'opacity-70')}>
            <MetricRow>
              <Metric label="Unidades devueltas" value={formatNumber(returns.summary.unitsReturned)} />
              <Metric label="Pedidos" value={formatNumber(returns.summary.ordersCount)} />
              <Metric label="Monto asociado" value={formatMoney(returns.summary.amount)} />
              <Metric label="Sellers" value={formatNumber(returns.summary.sellersCount)} />
            </MetricRow>
            {returns.summary.ordersCount === 0 ? <div className="py-10 text-center"><RefreshCw className="mx-auto h-8 w-8 text-muted-foreground" /><p className="mt-3 text-sm font-medium">{returns.hydration.coverage.complete ? 'Sin devoluciones en este periodo' : 'Consulta todavía incompleta'}</p><p className="mt-1 text-xs text-muted-foreground">{returns.hydration.coverage.complete ? `Ninguno de los ${returns.hydration.coverage.orderDetails} pedidos devueltos revisados corresponde a este producto.` : 'Faltan detalles de devoluciones por revisar; vuelve a intentarlo.'}</p></div> : <ProductReturnsList returns={returns} returnIncidentBusyId={returnIncidentBusyId} onSetReturnIncident={onSetReturnIncident} onClearReturnIncident={onClearReturnIncident} />}
            {returns.hydration.failed ? <p className="text-xs text-amber-700">No se pudieron consultar {returns.hydration.failed} pedidos; vuelve a intentar para completar el periodo.</p> : null}
          </div>}
        </TabsContent>
      </Tabs>}
    </SheetContent>
  </Sheet>;
}

function ProductSellerSales({ sales }: { sales: SalesSummary }) {
  const leader = sales.sellers[0];
  const totalUnits = sales.summary.unitsSold;
  const periodDays = salesPeriodDays(sales);
  if (!leader) return null;

  return <section aria-labelledby="seller-sales-title">
    <div className="flex items-end justify-between gap-4 px-1">
      <div>
        <h3 id="seller-sales-title" className="text-sm font-medium">Venta por seller</h3>
        <p className="mt-0.5 text-xs text-muted-foreground">Compara qué cuenta mueve más unidades.</p>
      </div>
      <span className="text-xs text-muted-foreground">{formatNumber(periodDays, 0)} días</span>
    </div>
    {sales.sellers.length > 1 && leader.unitsSold > 0 ? <div className="mt-3 border-y border-border/70 bg-muted/35 px-3 py-3">
      <p className="text-sm font-medium">Con poco stock, prioriza {sellerShortName(leader.companyName)}</p>
      <p className="mt-0.5 text-xs text-muted-foreground">Vendió {formatNumber(leader.unitsSold)} u, {formatNumber((leader.unitsSold / totalUnits) * 100, 0)}% del periodo.</p>
    </div> : null}
    <div className="mt-1 divide-y divide-border/70">
      {sales.sellers.map((seller, index) => {
        const share = totalUnits > 0 ? (seller.unitsSold / totalUnits) * 100 : 0;
        const rate = seller.unitsSold / periodDays;
        return <article key={seller.companyId} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-5 gap-y-2 px-1 py-3.5">
          <div className="min-w-0">
            <div className="flex min-w-0 items-center gap-2">
              <span className="w-4 shrink-0 text-xs tabular-nums text-muted-foreground">{index + 1}</span>
              <p className="truncate text-sm font-medium">{sellerShortName(seller.companyName)}</p>
            </div>
            <p className="ml-6 mt-1 text-xs text-muted-foreground">{seller.channelCodes.map(channelLabel).join(' · ') || 'Sin canal'} · {formatNumber(seller.ordersCount)} {seller.ordersCount === 1 ? 'pedido' : 'pedidos'}</p>
            <div className="ml-6 mt-2 h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden="true"><div className="h-full rounded-full bg-foreground/65" style={{ width: `${share}%` }} /></div>
          </div>
          <div className="text-right">
            <p className="text-sm font-semibold tabular-nums">{formatNumber(seller.unitsSold)} u</p>
            <p className="mt-1 text-xs tabular-nums text-muted-foreground">{formatNumber(rate, 1)} u/día · {formatNumber(share, 0)}%</p>
          </div>
        </article>;
      })}
    </div>
  </section>;
}

function ProductSalesTable({ sales }: { sales: SalesSummary['recent'] }) {
  return <section className="space-y-1" aria-labelledby="recent-product-sales-title">
    <h3 id="recent-product-sales-title" className="px-1 text-sm font-medium">Ventas recientes</h3>
    {sales.map((sale) => <article key={sale.orderId} className="flex items-start justify-between gap-4 rounded-xl px-3 py-3">
      <div className="min-w-0">
        <p className="truncate text-sm font-medium tabular-nums">Pedido {sale.orderNumber || sale.orderId}</p>
        <p className="mt-1 text-xs text-muted-foreground">{sellerShortName(sale.companyName)} · {formatDate(sale.orderedAt)}</p>
      </div>
      <div className="shrink-0 text-right">
        <p className="text-sm font-semibold tabular-nums">{formatMoney(sale.total)}</p>
        <p className="text-xs text-muted-foreground">{formatNumber(sale.quantity)} u</p>
      </div>
    </article>)}
  </section>;
}

const RETURN_INCIDENT_LABELS: Record<'not_arrived' | 'unusable', string> = {
  not_arrived: 'Nunca llegó',
  unusable: 'Inusable',
};

function ProductReturnsList({
  returns, returnIncidentBusyId, onSetReturnIncident, onClearReturnIncident,
}: {
  returns: ReturnsSummary;
  returnIncidentBusyId: number | null;
  onSetReturnIncident: (orderId: number, condition: 'not_arrived' | 'unusable') => void;
  onClearReturnIncident: (orderId: number) => void;
}) {
  return <section className="space-y-1" aria-labelledby="recent-product-returns-title">
    <h3 id="recent-product-returns-title" className="px-1 text-sm font-medium">Devoluciones recientes</h3>
    {returns.recent.map((returned) => {
      const restocked = Number(returned.restockedQuantity || 0);
      const busy = returnIncidentBusyId === returned.orderId;
      return <article key={returned.orderId} className="rounded-xl px-3 py-3">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="truncate text-sm font-medium">Pedido {returned.orderNumber || returned.orderId}</p>
            <p className="mt-1 text-xs text-muted-foreground">{sellerShortName(returned.companyName)} · {formatDate(returned.orderedAt)}</p>
            {returned.reason ? <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{returned.reason}</p> : null}
          </div>
          <div className="shrink-0 text-right">
            <p className="text-sm font-semibold">{formatMoney(returned.amount)}</p>
            <p className="text-xs text-muted-foreground">{formatNumber(returned.quantity)} u</p>
          </div>
        </div>
        {restocked > 0 ? <ReturnIncidentActions returned={returned} restocked={restocked} busy={busy} onSet={onSetReturnIncident} onClear={onClearReturnIncident} /> : null}
      </article>;
    })}
  </section>;
}

function ReturnIncidentActions({
  returned, restocked, busy, onSet, onClear,
}: {
  returned: ReturnsSummary['recent'][number];
  restocked: number;
  busy: boolean;
  onSet: (orderId: number, condition: 'not_arrived' | 'unusable') => void;
  onClear: (orderId: number) => void;
}) {
  if (returned.returnCondition) {
    return <div className="mt-2 flex flex-wrap items-center gap-2">
      <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800">
        <AlertTriangle className="size-3" aria-hidden="true" />
        {RETURN_INCIDENT_LABELS[returned.returnCondition]}
      </span>
      <span className="text-xs text-muted-foreground">{formatNumber(restocked)} u fuera del stock</span>
      <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-xs" disabled={busy} onClick={() => onClear(returned.orderId)}>
        {busy ? <Loader2 className="size-3.5 animate-spin" aria-hidden="true" /> : null}
        Volver al stock
      </Button>
    </div>;
  }
  return <div className="mt-2 flex flex-wrap items-center gap-2">
    <span className="text-xs text-muted-foreground">{formatNumber(restocked)} u reintegradas:</span>
    <Button type="button" variant="outline" size="sm" className="h-7 px-2 text-xs" disabled={busy} onClick={() => onSet(returned.orderId, 'not_arrived')}>
      {busy ? <Loader2 className="size-3.5 animate-spin" aria-hidden="true" /> : null}
      Nunca llegó
    </Button>
    <Button type="button" variant="outline" size="sm" className="h-7 px-2 text-xs" disabled={busy} onClick={() => onSet(returned.orderId, 'unusable')}>
      Inusable
    </Button>
  </div>;
}

function ListingActions({ listing, onDisassociate }: { listing: Listing; onDisassociate: (listing: Listing) => void }) {
  return <DropdownMenu><DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={`Acciones de ${listing.sellerSku}`}><MoreHorizontal /></Button></DropdownMenuTrigger><DropdownMenuContent align="end"><DropdownMenuItem variant="destructive" onClick={() => onDisassociate(listing)}>Desasociar producto</DropdownMenuItem></DropdownMenuContent></DropdownMenu>;
}

function CatalogTableSkeleton() {
  return <div className="min-w-0" aria-label="Cargando productos" aria-busy="true">
    <Table className="table-fixed">
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead className={CATALOG_COLUMN_CLASS_NAMES.product}><Skeleton className="h-4 w-20" /></TableHead>
          <TableHead className={CATALOG_COLUMN_CLASS_NAMES.price}><Skeleton className="h-4 w-14" /></TableHead>
          <TableHead className={CATALOG_COLUMN_CLASS_NAMES.stock}><Skeleton className="h-4 w-14" /></TableHead>
          <TableHead className={CATALOG_COLUMN_CLASS_NAMES.pace}><Skeleton className="h-4 w-16" /></TableHead>
          <TableHead className={CATALOG_COLUMN_CLASS_NAMES.status}><Skeleton className="h-4 w-24" /></TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {Array.from({ length: 8 }, (_, row) => <TableRow key={row} className="hover:bg-transparent">
          <TableCell className="whitespace-normal py-4">
            <div className="grid grid-cols-[3rem_minmax(0,1fr)] items-center gap-x-3 gap-y-3">
              <Skeleton className="h-12 w-12 rounded-lg" />
              <div className="min-w-0 space-y-2"><Skeleton className="h-4 w-3/4" /><Skeleton className="h-3 w-24" /></div>
              <div className="col-span-2 grid grid-cols-2 gap-5 border-t border-border/60 pt-3 sm:hidden">
                <Skeleton className="h-8 w-full" />
                <Skeleton className="h-8 w-full" />
                <Skeleton className="h-8 w-full" />
                <Skeleton className="h-7 w-20 rounded-full" />
              </div>
            </div>
          </TableCell>
          <TableCell className="hidden sm:table-cell"><Skeleton className="h-5 w-16" /></TableCell>
          <TableCell className="hidden sm:table-cell"><Skeleton className="h-8 w-24" /></TableCell>
          <TableCell className="hidden sm:table-cell"><Skeleton className="h-8 w-20" /></TableCell>
          <TableCell className="hidden sm:table-cell"><Skeleton className="h-7 w-20 rounded-full" /></TableCell>
        </TableRow>)}
      </TableBody>
    </Table>
  </div>;
}

function associationSearchChannels(channel: AssociationChannel) {
  if (channel === 'falabella') return ['Falabella'];
  if (channel === 'ripley') return ['Ripley'];
  if (channel === 'mercado_libre') return ['Mercado Libre'];
  if (channel === 'medusa') return ['Tienda'];
  return ['Falabella', 'Ripley', 'Mercado Libre', 'Tienda'];
}

function AssociationCandidatesSkeleton({ search, channel }: { search: string; channel: AssociationChannel }) {
  const channels = associationSearchChannels(channel);
  return <div aria-label="Cargando productos" aria-busy="true">
    <div className="flex items-start gap-3 border-b border-border bg-muted/30 px-5 py-4" role="status" aria-live="polite">
      <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin text-primary" />
      <div className="min-w-0">
        <p className="text-sm font-medium text-foreground">
          {search ? `Buscando “${search}”…` : 'Buscando productos…'}
        </p>
        <div className="mt-2 flex flex-wrap gap-2">
          {channels.map((name) => (
            <span key={name} className="inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground">
              <Loader2 className="size-3 animate-spin text-primary" />
              {name} · consultando
            </span>
          ))}
        </div>
        <p className="mt-2 text-xs text-muted-foreground">La primera consulta de cada catálogo puede tardar unos segundos.</p>
      </div>
    </div>
    {Array.from({ length: 6 }, (_, index) => <div key={index} className="flex items-start gap-3 border-b border-border px-5 py-3">
      <Skeleton className="mt-1 h-4 w-4 shrink-0 rounded" />
      <Skeleton className="h-14 w-14 shrink-0 rounded-md" />
      <div className="min-w-0 flex-1 space-y-2 pt-0.5">
        <Skeleton className={cn('h-4', index % 3 === 0 ? 'w-4/5' : index % 3 === 1 ? 'w-2/3' : 'w-3/4')} />
        <div className="flex items-center gap-2">
          <Skeleton className="h-3 w-20" />
          <Skeleton className="h-3 w-16" />
          <Skeleton className="h-6 w-20 rounded-md" />
          <Skeleton className="h-3 w-10" />
        </div>
      </div>
    </div>)}
  </div>;
}

function Metric({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="min-w-0">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 truncate text-xl font-semibold tracking-tight">{value}</p>
      {hint ? <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

function MetricRow({ children, columns = 4 }: { children: ReactNode; columns?: 3 | 4 }) {
  return (
    <div className={cn('grid gap-x-8 gap-y-5', columns === 3 ? 'grid-cols-3' : 'grid-cols-2 md:grid-cols-4')}>
      {children}
    </div>
  );
}

function FilterChips<T extends string>({
  value,
  onChange,
  options,
  ariaLabel,
  variant = 'pill',
}: {
  value: T;
  onChange: (value: T) => void;
  options: { value: T; label: string; count?: number }[];
  ariaLabel: string;
  variant?: 'pill' | 'line';
}) {
  return (
    <div role="tablist" aria-label={ariaLabel} className={cn('flex flex-wrap', variant === 'line' ? 'gap-4' : 'gap-1.5')}>
      {options.map((option) => {
        const selected = value === option.value;
        return (
          <button
            key={option.value}
            type="button"
            role="tab"
            aria-selected={selected}
            onClick={() => onChange(option.value)}
            className={cn(
              variant === 'line'
                ? cn(
                  'inline-flex h-8 items-center gap-1.5 border-b-[1.5px] px-0 text-[13px] transition',
                  selected
                    ? 'border-foreground font-medium text-foreground'
                    : 'border-transparent text-muted-foreground hover:text-foreground',
                )
                : cn(
                  'inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-sm font-medium transition',
                  selected ? 'bg-foreground text-background' : 'bg-muted text-muted-foreground hover:text-foreground',
                ),
            )}
          >
            {option.label}
            {option.count != null ? <span className="tabular-nums opacity-70">{option.count}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

function ActivityRangeChips({
  value,
  onChange,
}: {
  value: '30' | '90' | '365' | 'all';
  onChange: (value: '30' | '90' | '365' | 'all') => void;
}) {
  return (
    <FilterChips
      ariaLabel="Periodo"
      value={value}
      onChange={onChange}
      options={[
        { value: '30', label: '30 días' },
        { value: '90', label: '90 días' },
        { value: '365', label: '12 meses' },
        { value: 'all', label: 'Todo' },
      ]}
    />
  );
}

function InfoValue({ label, value }: { label: string; value: ReactNode }) {
  return <div><p className="text-xs text-muted-foreground">{label}</p><div className="mt-1 text-sm font-medium">{value}</div></div>;
}

function ProductTitleField({
  productId,
  name,
  saving,
  onSave,
}: {
  productId: number;
  name: string;
  saving?: boolean;
  onSave: (value: string) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const cancelledRef = useRef(false);
  const focused = draft !== null;
  const displayed = draft ?? name;
  const titleClass = 'w-full border-0 bg-transparent p-0 text-[32px] font-semibold leading-[1.12] tracking-[-0.035em] text-foreground shadow-none outline-none ring-0 placeholder:text-muted-foreground/50 focus:border-0 focus:outline-none focus:ring-0 focus-visible:outline-none focus-visible:ring-0 sm:text-[36px]';

  return (
    <SheetTitle
      data-slot="sheet-title"
      className="min-w-0 cursor-text text-[32px] font-semibold leading-[1.12] tracking-[-0.035em] text-foreground sm:text-[36px]"
      onClick={() => { if (!focused) setDraft(name); }}
    >
      {focused ? (
        <input
          key={`${productId}-name`}
          className={titleClass}
          value={displayed}
          aria-label="Nombre del producto"
          autoFocus
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => {
            if (!cancelledRef.current && draft !== null && draft !== name) onSave(draft);
            cancelledRef.current = false;
            setDraft(null);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur();
            if (event.key === 'Escape') {
              event.stopPropagation();
              cancelledRef.current = true;
              event.currentTarget.blur();
            }
          }}
        />
      ) : (
        name || 'Producto'
      )}
      {saving ? <Loader2 className="ml-2 inline size-4 animate-spin text-muted-foreground" aria-hidden="true" /> : null}
    </SheetTitle>
  );
}

function ProductPublicationActions({ onAssociate, onPublish }: { onAssociate: () => void; onPublish: () => void }) {
  return (
    <div className="flex shrink-0 items-center gap-4">
      <button type="button" className="text-[13px] text-muted-foreground hover:text-foreground" onClick={onAssociate}>
        Asociar
      </button>
      <button type="button" className="text-[13px] text-muted-foreground hover:text-foreground" onClick={onPublish}>
        Nueva publicación
      </button>
    </div>
  );
}

function ProductProperties({
  product,
  profitOwners,
  savingField,
  onSavePrice,
  onSaveWholesalePrice,
  onAdjust,
  onSaveCommission,
  onSaveProfitOwner,
  onSaveShippingType,
  onSaveDescription,
}: {
  product: Product;
  profitOwners: string[];
  savingField: ProductEditableField | null;
  onSavePrice: (value: string) => void;
  onSaveWholesalePrice: (value: string) => void;
  onAdjust: () => void;
  onSaveCommission: (value: string) => void;
  onSaveProfitOwner: (value: string) => void;
  onSaveShippingType: (value: string) => void;
  onSaveDescription: (value: string) => void;
}) {
  const description = String(product.description || '').trim();
  const listings = product.listings || [];
  const published = listings.filter(isActivelyPublished).length;
  return (
    <div className="space-y-9">
      <section aria-labelledby="product-properties-title">
        <div className="mb-2 flex items-center gap-2">
          <h3 id="product-properties-title" className="text-sm font-semibold">Propiedades</h3>
          <span className="text-xs text-muted-foreground">Haz clic para editar</span>
        </div>
        <div>
          <button
            type="button"
            className={cn(OVERVIEW_ROW_CLASS, 'w-full cursor-text text-left')}
            onClick={onAdjust}
            aria-label="Ajustar stock"
          >
            <span className="flex min-w-0 items-center gap-2 truncate text-sm text-muted-foreground [&_svg]:size-3.5 [&_svg]:shrink-0"><Boxes />Stock</span>
            <span className="min-w-0 text-sm tabular-nums">{formatNumber(product.available)} u</span>
          </button>
          <OverviewRow icon={<Clock3 />} label="Reservado">
            <span className="text-sm tabular-nums">{formatNumber(product.quantityReserved)} u</span>
          </OverviewRow>
          <OverviewRow icon={<BarChart3 />} label="Ritmo">
            <CatalogPaceCell product={product} />
          </OverviewRow>
          <OverviewRow icon={<Store />} label="Sellers">
            <span className="text-sm tabular-nums">{formatNumber(product.sellersCount ?? new Set(listings.map((listing) => listing.companyId)).size)}</span>
          </OverviewRow>
          <OverviewRow icon={<ExternalLink />} label="Publicadas">
            <span className="text-sm tabular-nums">{published} de {listings.length}</span>
          </OverviewRow>
          <OverviewField
            icon={<BadgeDollarSign />}
            label="Precio"
            productId={product.id}
            field="referencePrice"
            value={product.referencePrice == null ? '' : String(product.referencePrice)}
            display={product.referencePrice == null ? '' : formatMoney(product.referencePrice)}
            type="number"
            placeholder="Sin precio"
            saving={savingField === 'referencePrice'}
            onSave={onSavePrice}
          />
          <OverviewField
            icon={<Wallet />}
            label="Por mayor"
            productId={product.id}
            field="wholesalePrice"
            value={product.wholesalePrice == null ? '' : String(product.wholesalePrice)}
            display={product.wholesalePrice == null ? '' : formatMoney(product.wholesalePrice)}
            type="number"
            placeholder="Sin precio"
            saving={savingField === 'wholesalePrice'}
            onSave={onSaveWholesalePrice}
          />
          <OverviewField
            icon={<CircleDollarSign />}
            label="Comisión"
            productId={product.id}
            field="commissionAmount"
            value={product.commissionAmount == null ? '' : String(product.commissionAmount)}
            display={product.commissionAmount == null ? '' : formatMoney(product.commissionAmount)}
            type="number"
            placeholder="Sin comisión"
            saving={savingField === 'commissionAmount'}
            onSave={onSaveCommission}
          />
          <OverviewField
            icon={<UserRound />}
            label="Beneficiario"
            productId={product.id}
            field="profitOwner"
            value={product.profitOwner || ''}
            display={product.profitOwner || ''}
            placeholder="Sin beneficiario"
            list="profit-owner-inline-options"
            saving={savingField === 'profitOwner'}
            onSave={onSaveProfitOwner}
          />
          <ProfitOwnerOptions owners={profitOwners} id="profit-owner-inline-options" />
          <OverviewRow icon={<Truck />} label="Envío">
            <Select
              value={product.shippingType || 'none'}
              disabled={savingField === 'shippingType'}
              onValueChange={(value) => onSaveShippingType(value === 'none' ? '' : value)}
            >
              <SelectTrigger
                aria-label="Tipo de envío"
                className="-ml-3 h-8 w-auto gap-1.5 border-transparent bg-transparent px-3 shadow-none hover:bg-muted data-[placeholder]:text-muted-foreground"
              >
                <SelectValue>{productShippingTypeLabel(product.shippingType) || 'Se elige al despachar'}</SelectValue>
              </SelectTrigger>
              <SelectContent align="start" className="w-80">
                <SelectItem value="none">Se elige al despachar</SelectItem>
                {PRODUCT_SHIPPING_TYPES.map((type) => (
                  <SelectItem key={type.value} value={type.value}>
                    <span className="flex flex-col">
                      <span>{type.label}</span>
                      <span className="text-xs text-muted-foreground">{type.hint}</span>
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </OverviewRow>
          <OverviewRow icon={<Tag />} label="Marca">
            <span className="text-sm">{usableBrand(product.brand) || 'Sin marca'}</span>
          </OverviewRow>
          <OverviewRow icon={<Clock3 />} label="Actualizado">
            <span className="text-sm tabular-nums">{formatDay(product.updatedAt)}</span>
          </OverviewRow>
        </div>
      </section>

      <section aria-labelledby="product-description-title">
        <div className="mb-3 flex items-center gap-2">
          <AlignLeft className="size-4 text-muted-foreground" />
          <h3 id="product-description-title" className="text-sm font-semibold">Descripción</h3>
        </div>
        <InlineDescription
          productId={product.id}
          value={description}
          saving={savingField === 'description'}
          onSave={onSaveDescription}
        />
      </section>
    </div>
  );
}

const OVERVIEW_ROW_CLASS = 'grid min-h-10 grid-cols-[9.5rem_minmax(0,1fr)] items-center gap-x-3 rounded-lg px-2 transition-colors hover:bg-muted/60';

function OverviewRow({
  icon,
  label,
  align = 'center',
  children,
}: {
  icon?: ReactNode;
  label: string;
  align?: 'center' | 'start';
  children: ReactNode;
}) {
  return (
    <div className={cn(OVERVIEW_ROW_CLASS, align === 'start' ? 'items-start py-2' : 'items-center')}>
      <span className="flex min-w-0 items-center gap-2 truncate text-sm text-muted-foreground [&_svg]:size-3.5 [&_svg]:shrink-0">{icon}{label}</span>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

function OverviewField({
  icon,
  label,
  productId,
  field,
  value,
  display,
  onSave,
  type = 'text',
  placeholder,
  list,
  displayClassName,
  saving,
}: {
  icon?: ReactNode;
  label: string;
  productId: number;
  field: string;
  value: string;
  display: string;
  onSave: (value: string) => void;
  type?: string;
  placeholder?: string;
  list?: string;
  displayClassName?: string;
  saving?: boolean;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const cancelledRef = useRef(false);
  const focused = draft !== null;
  const displayed = draft ?? value;

  return (
    <div
      className={cn(OVERVIEW_ROW_CLASS, 'cursor-text items-center')}
      onClick={() => { if (!focused) setDraft(value); }}
    >
      <span className="flex min-w-0 items-center gap-2 truncate text-sm text-muted-foreground [&_svg]:size-3.5 [&_svg]:shrink-0">{icon}{label}</span>
      <div className="flex min-w-0 items-center gap-1">
        {focused ? (
          <input
            key={`${productId}-${field}`}
            className={cn(
              'w-full min-w-0 appearance-none border-0 bg-transparent p-0 text-left text-sm text-foreground shadow-none outline-none ring-0',
              'placeholder:font-normal placeholder:text-muted-foreground/60',
              'focus:border-0 focus:outline-none focus:ring-0 focus-visible:outline-none focus-visible:ring-0',
              'autofill:bg-transparent',
              type === 'number' && '[appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none',
            )}
            type={type}
            inputMode={type === 'number' ? 'decimal' : undefined}
            step={type === 'number' ? 'any' : undefined}
            min={type === 'number' ? '0' : undefined}
            value={displayed}
            placeholder={placeholder}
            list={list}
            autoComplete="off"
            aria-label={label}
            autoFocus
            onChange={(event) => setDraft(event.target.value)}
            onBlur={() => {
              if (!cancelledRef.current && draft !== null && draft !== value) onSave(draft);
              cancelledRef.current = false;
              setDraft(null);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.currentTarget.blur();
              if (event.key === 'Escape') {
                event.stopPropagation();
                cancelledRef.current = true;
                event.currentTarget.blur();
              }
            }}
          />
        ) : display ? (
          <span className={cn('truncate text-left text-sm tabular-nums text-foreground', displayClassName)}>{display}</span>
        ) : (
          <span className="text-sm text-muted-foreground/65">{placeholder || 'Vacío'}</span>
        )}
        {saving ? <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" aria-hidden="true" /> : null}
      </div>
    </div>
  );
}

function InlineDescription({
  productId,
  value,
  saving,
  onSave,
}: {
  productId: number;
  value: string;
  saving: boolean;
  onSave: (value: string) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const cancelledRef = useRef(false);
  const editing = draft !== null;

  if (editing) {
    return (
      <textarea
        key={`${productId}-description`}
        className="min-h-28 w-full resize-none border-0 bg-transparent p-0 text-[15px] leading-7 text-foreground shadow-none outline-none ring-0 placeholder:text-muted-foreground/60 focus:outline-none focus:ring-0 focus-visible:outline-none focus-visible:ring-0"
        value={draft}
        rows={4}
        autoFocus
        aria-label="Descripción"
        placeholder="Describe el producto"
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          if (!cancelledRef.current && draft !== value) onSave(draft);
          cancelledRef.current = false;
          setDraft(null);
        }}
        onKeyDown={(event) => {
          if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') event.currentTarget.blur();
          if (event.key === 'Escape') {
            event.stopPropagation();
            cancelledRef.current = true;
            event.currentTarget.blur();
          }
        }}
      />
    );
  }

  return (
    <button
      type="button"
      onClick={() => setDraft(value)}
      className="group -mx-2 flex min-h-20 w-[calc(100%+1rem)] items-start rounded-lg px-2 py-1 text-left text-[15px] leading-7 transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span className={cn('flex-1', value ? 'text-foreground' : 'text-muted-foreground/65')}>{value || 'Escribe una descripción del producto.'}</span>
      {saving ? <Loader2 className="mt-1.5 size-3.5 animate-spin text-muted-foreground" /> : <Pencil className="mt-1.5 size-3.5 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />}
    </button>
  );
}

function SellerPrice({ listing }: { listing: Listing }) {
  const regularPrice = metadataNumber(listing, 'regularPrice');
  const offerPrice = metadataNumber(listing, 'offerPrice');
  const effectivePrice = metadataNumber(listing, 'effectivePrice') ?? metadataNumber(listing, 'price');
  const offerIsActive = metadataBoolean(listing, 'offerIsActive') && offerPrice != null;
  if (effectivePrice == null && regularPrice == null) return <span className="text-muted-foreground">—</span>;
  return <div>
    <strong className="block text-sm">{formatMoney(effectivePrice ?? regularPrice)}</strong>
    {offerIsActive && regularPrice != null && regularPrice !== offerPrice
      ? <small className="block text-muted-foreground"><span className="line-through">{formatMoney(regularPrice)}</span> · oferta</small>
      : <small className="block text-muted-foreground">precio vigente</small>}
  </div>;
}

function SellerStock({ listing, onEdit }: { listing: Listing; onEdit?: () => void }) {
  if (isMedusaListing(listing)) {
    return <div>
      <strong className="block text-sm">{formatNumber(listing.marketplaceQuantity)} u</strong>
      <small className="block leading-4 text-muted-foreground" title="Zentofact envía el stock disponible a la tienda automáticamente.">{MEDUSA_STOCK_HINT}</small>
    </div>;
  }
  const sellerStock = metadataNumber(listing, 'sellerWarehouseQuantity');
  const fulfillmentStock = metadataNumber(listing, 'fulfillmentQuantity');
  const stockSource = listing.metadata?.stockSource;
  const hasSplitStock = sellerStock != null || fulfillmentStock != null;
  const isSellable = listing.metadata?.isSellable;
  const publiclyUnavailable = listing.metadata?.publicAvailabilityStatus === 'unavailable';
  const contentScore = metadataNumber(listing, 'contentScore');
  const content = <div>
    <strong className="block text-sm">{formatNumber(sellerStock ?? listing.marketplaceQuantity)} u</strong>
    {publiclyUnavailable && <small className="block leading-4 text-amber-700" title="La tienda pública de Falabella no ofrece esta publicación, aunque Seller Center reporte unidades.">
      Sin stock en Falabella
    </small>}
    {isSellable === false && <small className="block leading-4 text-amber-700" title="El stock físico no se ofrece hasta que Falabella autorice la publicación.">
      {sellabilityLabel(listing)}{contentScore != null ? ` · score ${formatNumber(contentScore, 0)}` : ''}
    </small>}
    <small className="block leading-4 text-muted-foreground">
      {hasSplitStock
        ? `FBF ${formatNumber(fulfillmentStock ?? 0)}${stockSource === 'falabella_get_stock_confirmed' ? ' · confirmado' : ''}`
        : 'stock publicado'}
    </small>
  </div>;
  if (!onEdit) return content;
  return <button
    type="button"
    onClick={onEdit}
    className="group -m-1 flex rounded-md p-1 text-left transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    aria-label={`Editar stock seller de ${listing.sellerSku}`}
    title="Editar stock seller"
  >
    {content}
    <Pencil className="ml-1.5 mt-0.5 size-3 shrink-0 text-muted-foreground opacity-60 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" aria-hidden="true" />
  </button>;
}

function ChannelBadge({ value, listing }: { value: string; listing?: Listing }) {
  const normalized = String(value || 'externo').toLowerCase();
  const compact = normalized.replace(/[\s_-]+/g, '');
  if (compact === 'falabella') {
    const href = listing ? marketplaceProductUrl(listing) : null;
    const badgeClassName = 'inline-flex min-h-11 shrink-0 items-center gap-1 overflow-hidden rounded-md bg-muted px-1.5 text-[11px] font-medium text-muted-foreground sm:min-h-6';
    if (!listing || !href) return <span className={badgeClassName} title="Falabella">
      <img src={falabellaIcon} alt="" className="h-3.5 w-3.5 rounded-[3px]" /> Falabella
    </span>;

    return <MarketplaceProductLink href={href} listing={listing} marketplace="Falabella" className={badgeClassName}>
      <img src={falabellaIcon} alt="" className="h-3.5 w-3.5 rounded-[3px]" /> Falabella
    </MarketplaceProductLink>;
  }
  if (compact === 'ripley') {
    const href = listing ? marketplaceProductUrl(listing) : null;
    const badgeClassName = 'inline-flex min-h-11 shrink-0 items-center gap-1 rounded-full bg-fuchsia-50 px-2 py-0.5 text-[11px] font-medium text-fuchsia-700 sm:min-h-6';
    if (!listing || !href) return <span className={badgeClassName} title="Ripley">Ripley</span>;

    return <MarketplaceProductLink href={href} listing={listing} marketplace="Ripley" className={badgeClassName}>
      Ripley
    </MarketplaceProductLink>;
  }
  if (compact === 'medusa') {
    const storeName = medusaStoreName(listing);
    const href = listing ? medusaStoreUrl(listing) : null;
    const badgeClassName = 'inline-flex min-h-11 shrink-0 items-center gap-1 overflow-hidden rounded-md bg-muted px-1.5 text-[11px] font-medium text-muted-foreground sm:min-h-6';
    const mark = <Store className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
    if (!listing || !href) return <span className={badgeClassName} title={storeName}>{mark} {storeName}</span>;

    return <MarketplaceProductLink href={href} listing={listing} marketplace={storeName} className={badgeClassName}>
      {mark} {storeName}
    </MarketplaceProductLink>;
  }
  if (compact === 'mercadolibre') {
    const href = listing ? marketplaceProductUrl(listing) : null;
    const badgeClassName = 'inline-flex min-h-11 shrink-0 items-center gap-1 overflow-hidden rounded-md bg-amber-50 px-1.5 text-[11px] font-medium text-amber-800 sm:min-h-6';
    const mark = <ChannelMark code="mercado_libre" size="xs" />;
    if (!listing || !href) return <span className={badgeClassName} title="Mercado Libre">{mark} Mercado Libre</span>;

    return <MarketplaceProductLink href={href} listing={listing} marketplace="Mercado Libre" className={badgeClassName}>
      {mark} Mercado Libre
    </MarketplaceProductLink>;
  }
  return <span className={cn('inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium bg-slate-100 text-slate-700')}>{channelLabel(normalized)}</span>;
}

function MarketplaceProductLink({ href, listing, marketplace, className, children }: { href: string; listing: Listing; marketplace: string; className: string; children: ReactNode }) {
  return <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(event) => event.stopPropagation()}
      aria-label={`Ver ${listing.title || listing.sellerSku} en ${marketplace}; abre en una pestaña nueva`}
      title={`Ver producto en ${marketplace}`}
      className={cn(
        className,
        'transition-colors duration-200 hover:brightness-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none',
      )}
    >
      {children}
      <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
    </a>;
}

function channelLabel(value: string) {
  const normalized = String(value || '').toLowerCase();
  const compact = normalized.replace(/[\s_-]+/g, '');
  if (compact === 'falabella') return 'Falabella';
  if (compact === 'ripley') return 'Ripley';
  if (compact === 'mercadolibre') return 'Mercado Libre';
  if (compact === 'medusa') return 'Tienda';
  const readable = normalized.replace(/[_-]+/g, ' ').trim();
  return readable ? readable.charAt(0).toUpperCase() + readable.slice(1) : 'Externo';
}

function ProductStatusBadge({ product, compact = false }: { product: Product; compact?: boolean }) {
  const storedStatus = String(product.status || 'inactive').toLowerCase();
  const status = storedStatus === 'active' || storedStatus === 'archived' ? storedStatus : 'inactive';
  const label = status === 'active' ? 'Activo' : status === 'archived' ? 'Archivado' : 'Inactivo';
  const classes = status === 'active'
    ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300'
    : status === 'archived'
      ? 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
      : 'bg-amber-50 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300';
  return <span title="Estado del producto en ZentoFact" className={cn('inline-flex items-center rounded-full text-xs font-medium', compact ? 'gap-1 px-2 py-0.5' : 'gap-1.5 px-2.5 py-1', classes)}><span className="h-2 w-2 rounded-full bg-current" />{label}</span>;
}

function movementLabel(type: string, reason?: string | null) {
  if (type === 'return') return 'Devolución';
  if (type === 'adjustment_out' && /^Merma\b/i.test(String(reason || ''))) return 'Merma';
  if (type === 'sale_reversal') {
    return String(reason || '').startsWith('Cancelación') ? 'Cancelación' : 'Reintegro';
  }
  return ({ sale: 'Venta', sale_adjust: 'Ajuste de venta', adjustment_in: 'Entrada manual', adjustment_out: 'Salida manual', transfer_in: 'Transferencia recibida', transfer_out: 'Transferencia enviada', initial: 'Stock inicial', import: 'Importación' } as Record<string, string>)[type] || type;
}

function movementCaption(movement: Movement) {
  const orderRef = movement.orderNumber || (movement.orderId ? String(movement.orderId) : '');
  const reason = String(movement.reason || '').trim();
  const parts = [
    reason || (orderRef ? `Pedido ${orderRef}` : null),
    movement.companyName ? sellerShortName(movement.companyName) : null,
  ].filter(Boolean);
  if (parts.length) return parts.join(' · ');
  return movement.source || 'sistema';
}

function ProductImageDialog({ preview, onClose }: { preview: ProductImagePreview | null; onClose: () => void }) {
  return <Dialog open={preview !== null} onOpenChange={(nextOpen) => { if (!nextOpen) onClose(); }}>
    <DialogContent
      overlayClassName="z-[90] bg-black/70"
      className="z-[90] max-h-[94vh] gap-0 overflow-hidden bg-zinc-950 p-0 text-white sm:max-w-5xl [&_[data-slot=dialog-close]]:bg-white/10 [&_[data-slot=dialog-close]]:text-white [&_[data-slot=dialog-close]]:hover:bg-white/20"
    >
      {preview ? <>
        <DialogHeader className="sr-only">
          <DialogTitle>Foto de {preview.productName}</DialogTitle>
          <DialogDescription>Vista ampliada del producto con SKU {preview.sku}.</DialogDescription>
        </DialogHeader>
        <figure className="min-h-0">
          <div className="flex min-h-64 items-center justify-center overflow-hidden p-4 sm:min-h-[32rem] sm:p-8">
            <img src={preview.src} alt={preview.productName} className="max-h-[calc(94vh-8rem)] max-w-full object-contain" />
          </div>
          <figcaption className="border-t border-white/10 bg-black/30 px-5 py-4 pr-16">
            <p className="line-clamp-2 text-sm font-medium text-white">{preview.productName}</p>
            <p className="mt-1 font-mono text-xs text-white/60">SKU {preview.sku}</p>
          </figcaption>
        </figure>
      </> : null}
    </DialogContent>
  </Dialog>;
}

function Modal({ title, subtitle, onClose, children, wide = false }: { title: string; subtitle: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const keepSelectOpen = (event: Event) => {
    if (event.target instanceof Element && event.target.closest('[data-slot="select-content"]')) {
      event.preventDefault();
    }
  };
  return <Dialog open onOpenChange={(nextOpen) => { if (!nextOpen) onClose(); }}>
    <DialogContent
      overlayClassName="z-[70]"
      className={cn('z-[70] max-h-[92vh] gap-0 overflow-hidden p-0', wide ? 'sm:max-w-4xl' : 'sm:max-w-xl')}
      onPointerDownOutside={keepSelectOpen}
      onFocusOutside={keepSelectOpen}
      onInteractOutside={keepSelectOpen}
      onKeyDownCapture={(event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
    >
      <DialogHeader className="border-b border-border px-5 py-4 pr-14">
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{subtitle}</DialogDescription>
      </DialogHeader>
      <div className="max-h-[calc(92vh-78px)] overflow-y-auto p-5">{children}</div>
    </DialogContent>
  </Dialog>;
}

function Field({
  label,
  value,
  onChange,
  required,
  type = 'text',
  className,
  list,
  min,
  step,
  autoFocus,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  required?: boolean;
  type?: string;
  className?: string;
  list?: string;
  min?: number | string;
  step?: number | string;
  autoFocus?: boolean;
}) {
  return <label className={cn('label', className)}>{label}{required && ' *'}<input className="field" type={type} step={step ?? (type === 'number' ? 'any' : undefined)} value={value} onChange={(event) => onChange(event.target.value)} onFocus={(event) => { if (type === 'number') event.currentTarget.select(); }} required={required} list={list} min={min} autoFocus={autoFocus} /></label>;
}

function ProfitOwnerOptions({ owners, id = 'profit-owner-options' }: { owners: string[]; id?: string }) {
  return <datalist id={id}>{owners.map((owner) => <option key={owner} value={owner} />)}</datalist>;
}

function TextArea({ label, value, onChange, required }: { label: string; value: string; onChange: (value: string) => void; required?: boolean }) {
  return <label className="label">{label}{required && ' *'}<textarea className="field min-h-24 py-2" value={value} onChange={(event) => onChange(event.target.value)} required={required} /></label>;
}

function Submit({ busy, children }: { busy: boolean; children: ReactNode }) {
  return <div className="flex justify-end border-t border-border pt-4"><button disabled={busy} className="primary-button" type="submit">{busy && <Loader2 className="h-4 w-4 animate-spin" />}{children}</button></div>;
}

function ActionFeedback({ error, message }: { error: string; message: string }) {
  return <>{error && <Notice tone="error">{error}</Notice>}{message && <Notice tone="success">{message}</Notice>}</>;
}

function Notice({ tone, children }: { tone: 'error' | 'success' | 'info'; children: ReactNode }) {
  const classes = tone === 'error' ? 'border-red-200 bg-red-50 text-red-700' : tone === 'success' ? 'border-emerald-200 bg-emerald-50 text-emerald-700' : 'border-sky-200 bg-sky-50 text-sky-700';
  return <div className={cn('flex items-start gap-2 rounded-lg border px-3 py-2 text-sm', classes)}>{tone === 'error' && <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />}{children}</div>;
}

function ListingSizeNotice({
  items,
  onOpenProduct,
}: {
  items: ListingSizeMismatch[];
  onOpenProduct: (id: number) => void;
}) {
  const [open, setOpen] = useState(false);
  if (!items.length) return null;
  const label = items.length === 1
    ? '1 publicación tiene una talla distinta a la de su producto maestro.'
    : `${items.length} publicaciones tienen una talla distinta a la de su producto maestro.`;
  return (
    <div className="rounded-lg border border-amber-200 bg-amber-50 text-amber-800">
      <div className="flex items-center gap-2 px-3 py-2 text-sm">
        <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
        <p className="min-w-0 flex-1">{label}</p>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 shrink-0 px-2 text-xs text-amber-800 hover:bg-amber-100"
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
        >
          {open ? 'Ocultar' : 'Ver detalle'}
          <ChevronDown className={cn('ml-1 size-3.5 transition-transform', open && 'rotate-180')} aria-hidden="true" />
        </Button>
      </div>
      {open ? (
        <ul className="divide-y divide-amber-200/70 border-t border-amber-200/70">
          {items.map((item) => (
            <li key={item.listingId}>
              <button
                type="button"
                onClick={() => onOpenProduct(item.productId)}
                className="flex w-full flex-wrap items-center gap-x-3 gap-y-0.5 px-3 py-2 text-left text-xs transition hover:bg-amber-100/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="font-mono font-medium">{item.mainSku}</span>
                <span className="min-w-0 flex-1 truncate text-amber-700">{item.productName}</span>
                <span className="shrink-0 tabular-nums">Publicación {item.listingSize} · Maestro {item.masterSize}</span>
                <span className="shrink-0 text-amber-700">{sellerShortName(item.companyName)} · {item.channelCode} · {item.sellerSku}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function LoadingBlock() { return <div className="grid min-h-48 place-items-center"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>; }
function EmptyBlock() { return <div className="grid min-h-64 place-items-center p-8 text-center"><div><Boxes className="mx-auto h-8 w-8 text-muted-foreground" /><p className="mt-3 text-sm font-medium">No hay productos para estos filtros.</p><p className="mt-1 text-xs text-muted-foreground">Crea uno o importa listings desde Falabella.</p></div></div>; }
