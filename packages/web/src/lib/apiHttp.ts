// Cliente HTTP del frontend web. Vite redirige el API al backend manteniendo
// las cookies bajo el mismo origen del navegador.
import type { DinsidesAccount, DinsidesInboxAccount, DinsidesLinkResult, DinsidesPreview, DinsidesSaveInput, DinsidesShipment, DinsidesShipmentOptions } from './dinsides';
import type { MedusaConnectInput, MedusaProbe, MedusaStockPreview, MedusaStore, MedusaStorePatch, MedusaStoresResponse } from './medusa-stores';
import { ApiError, apiErrorFromResponse } from './api-error';
import { clearClientStorageOnLogout, forceReauthAndReload } from './clearClientStorage';
import type { StoreLabelSelection } from './shalom-label';
import type { OwnFleetConfig, OwnFleetConfigInput } from './own-fleet-shipping';
import {
  parseOperatorNotificationsResponse,
  type OperatorNotificationsResponse,
} from './notifications-presentation';
import type {
  BuyerConversationPayload,
  BuyerMessage,
  BuyerUnreadCounts,
} from './buyer-messages';
import type {
  Car,
  CarExpense,
  CarExpenseFilter,
  CarExpenseInput,
  CarExpensesResponse,
  CarInput,
  CarsResponse,
} from './carros-presentation';
import type {
  EarningsSortBy,
  EarningsSortDir,
  SalespersonEarningSalesResponse,
  SalesProductSuggestionsResponse,
  SalespersonSalesFilter,
  SalespersonSalesResponse,
  SalespersonEarningsResponse,
} from './salesperson-earnings-presentation';
import type {
  SalespersonProductsFilter,
  SalespersonProductsResponse,
} from './catalogo-vendedor';

export type {
  SalespersonProduct,
  SalespersonProductsFilter,
  SalespersonProductsResponse,
} from './catalogo-vendedor';

const BASE = '';
const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
let csrfToken = '';

export type LogisticsPrintRequest = { orderIds: number[]; storeLabel?: StoreLabelSelection };

export type LogisticsPrintProgress = {
  current: number;
  total: number;
  orderNumber?: string | null;
};

export type LogisticsPrintResult = {
  base64?: string;
  filename?: string;
  labelCount?: number;
  skipped?: Array<{ id: number; reason: string }>;
};

export type OrderSyncAccountStatus = {
  channelAccountId: number;
  companyId: number;
  channelCode: string;
  displayName: string;
  enabled: boolean;
  status: string;
  dataUpdatedThrough?: string | null;
  lastAttemptAt?: string | null;
  lastStartedAt?: string | null;
  lastFinishedAt?: string | null;
  lastSuccessfulSyncAt?: string | null;
  lastError?: string | null;
  lastErrorSource?: string | null;
  pagesProcessed?: number;
  ordersReceived?: number;
  ordersUpserted?: number;
  ordersFailed?: number;
  syncIntervalMinutes?: number;
  lastRunId?: number | null;
  lastLogId?: string | null;
};

export type OrderSyncStatusResponse = {
  accounts?: OrderSyncAccountStatus[];
};

export type OrderSyncResult = {
  channelAccountId: number;
  companyId: number;
  channelCode: string;
  companyName?: string;
  displayName?: string;
  status: string;
  runId?: number | null;
  logId?: string | null;
  error?: string;
  errorSource?: string | null;
  pages?: number;
  received?: number;
  upserted?: number;
  failed?: number;
};

export type OrderSyncResponse = {
  results?: OrderSyncResult[];
};

export type OrderSyncSettings = {
  intervalMinutes: number;
  lookbackDays: number;
};

export type ProductAssociationCandidate = {
  id: number;
  productId: number;
  companyId: number;
  companyName: string;
  channelCode: 'falabella' | 'ripley' | 'mercado_libre' | 'medusa';
  /** Cuenta del canal (tienda Medusa); se reenvía al asociar un candidato remoto. */
  channelAccountId?: number | null;
  sellerSku: string;
  shopSku: string | null;
  externalProductId?: string | null;
  title: string | null;
  status: 'active' | 'inactive';
  marketplaceQuantity: number | null;
  metadata: Record<string, unknown>;
  imageUrl: string | null;
  candidateSource: 'catalog' | 'remote';
  association:
    | { kind: 'available' }
    | { kind: 'linked_elsewhere'; productId: number; mainSku: string | null; productName: string | null };
};

/** Falabella encola (202 `queued`); una tienda Medusa aplica en el momento (200 `applied`). */
export type ListingPublicationResponse =
  | { queued: true; applied?: false; jobId?: number | string | null; status?: string }
  | { queued: false; applied: true; status: 'draft' | 'published' | string; listingIds?: number[] };

export type ProductAssociationCandidatesResponse = {
  candidates: ProductAssociationCandidate[];
  totalCount: number;
  limit: number;
  offset: number;
  source: 'marketplaces_live';
  hiddenByAvailabilityCount: number;
};

export type ListingSizeMismatch = {
  productId: number;
  mainSku: string;
  productName: string;
  listingId: number;
  channelCode: string;
  companyId: number;
  companyName: string | null;
  sellerSku: string;
  shopSku: string | null;
  title: string;
  listingSize: string;
  masterSize: string;
};

export type ListingSizeMismatchResponse = {
  items: ListingSizeMismatch[];
  total: number;
};

function rememberCsrfToken(data: any) {
  if (data?.csrfToken && typeof data.csrfToken === 'string') csrfToken = data.csrfToken;
}

function clearCsrfToken() {
  csrfToken = '';
}

/** Sesión inválida o revocada: limpia storage y fuerza login de nuevo. */
function handleUnauthorized(path: string) {
  // No reentrar en el propio logout (evita bucle).
  if (path === '/me/logout') return;
  clearCsrfToken();
  forceReauthAndReload('session-revoked');
}

async function ensureCsrfToken() {
  if (csrfToken) return csrfToken;
  const res = await fetch(`${BASE}/me`, {
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
  });
  const data = await res.json().catch(() => null);
  if (res.status === 401 || res.status === 403) {
    handleUnauthorized('/me');
    throw new Error((data && data.error) || 'Sesión expirada. Inicia sesión de nuevo.');
  }
  if (!res.ok || !data?.csrfToken) throw new Error((data && data.error) || 'No se pudo validar la sesión');
  rememberCsrfToken(data);
  return csrfToken;
}

async function req<T = any>(path: string, init?: RequestInit, attempt = 0): Promise<T> {
  const method = String(init?.method || 'GET').toUpperCase();
  const csrfHeaders = UNSAFE_METHODS.has(method)
    ? { 'x-csrf-token': await ensureCsrfToken() }
    : {};
  const headers = new Headers(init?.headers);
  if (!headers.has('content-type')) headers.set('content-type', 'application/json');
  for (const [key, value] of Object.entries(csrfHeaders)) headers.set(key, value);
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    credentials: 'include',
    headers,
  });
  const text = await res.text();
  let data: any;
  try {
    data = text ? JSON.parse(text) : null;
  } catch (parseError: any) {
    if (!res.ok) throw apiErrorFromResponse(null, res.status, text.trim() || `HTTP ${res.status}`);
    console.error('[REQ JSON PARSE ERROR]', path, res.status, 'response text:', text?.slice(0, 500));
    throw new Error(`Error al parsear respuesta de ${path}: ${parseError?.message}. Response: ${text?.slice(0, 200)}`);
  }
  rememberCsrfToken(data);
  if (res.status === 401) {
    handleUnauthorized(path);
    throw apiErrorFromResponse(data, res.status, 'Sesión expirada. Inicia sesión de nuevo.');
  }
  if (
    res.status === 403
    && attempt === 0
    && UNSAFE_METHODS.has(method)
    && String(data?.error || '').toLowerCase().includes('csrf')
  ) {
    clearCsrfToken();
    return req<T>(path, init, 1);
  }
  if (!res.ok) throw apiErrorFromResponse(data, res.status, `HTTP ${res.status}`);
  return data;
}

// XHR para reportar el progreso real de subida de un adjunto del chat.
function uploadBuyerAttachment(
  orderId: number,
  file: File,
  onProgress?: (percent: number) => void,
): Promise<{ attachmentId: string; name: string; size: number }> {
  return new Promise((resolve, reject) => {
    void (async () => {
      try {
        const token = await ensureCsrfToken();
        const form = new FormData();
        form.append('file', file);
        form.append('filename', file.name);
        const xhr = new XMLHttpRequest();
        xhr.open('POST', `${BASE}/mercado-libre/conversations/${orderId}/attachments`);
        xhr.withCredentials = true;
        xhr.setRequestHeader('x-csrf-token', token);
        xhr.upload.addEventListener('progress', (event) => {
          if (!event.lengthComputable || !event.total) return;
          onProgress?.(Math.min(99, Math.round((event.loaded / event.total) * 100)));
        });
        xhr.addEventListener('load', () => {
          let payload: unknown = null;
          try {
            payload = xhr.responseText ? JSON.parse(xhr.responseText) : null;
          } catch {
            payload = null;
          }
          if (xhr.status >= 200 && xhr.status < 300 && isRecord(payload)
            && typeof payload.attachmentId === 'string') {
            onProgress?.(100);
            resolve(payload as { attachmentId: string; name: string; size: number });
            return;
          }
          if (xhr.status === 401) handleUnauthorized(`/mercado-libre/conversations/${orderId}/attachments`);
          reject(apiErrorFromResponse(isRecord(payload) ? payload : null, xhr.status, `HTTP ${xhr.status}`));
        });
        xhr.addEventListener('error', () => reject(new Error('No se pudo subir el adjunto. Revisa tu conexión.')));
        xhr.send(form);
      } catch (error) {
        reject(error);
      }
    })();
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function logisticsPrintResult(value: unknown): LogisticsPrintResult {
  if (!isRecord(value)) throw new Error('La impresión terminó sin devolver el PDF.');
  const skipped = Array.isArray(value.skipped)
    ? value.skipped.flatMap((entry) => (
      isRecord(entry) && typeof entry.id === 'number' && typeof entry.reason === 'string'
        ? [{ id: entry.id, reason: entry.reason }]
        : []
    ))
    : undefined;
  return {
    base64: typeof value.base64 === 'string' ? value.base64 : undefined,
    filename: typeof value.filename === 'string' ? value.filename : undefined,
    labelCount: typeof value.labelCount === 'number' ? value.labelCount : undefined,
    skipped,
  };
}

async function printLogisticsPackStream(
  data: LogisticsPrintRequest,
  onProgress?: (progress: LogisticsPrintProgress) => void,
  attempt = 0,
): Promise<LogisticsPrintResult> {
  const token = await ensureCsrfToken();
  const path = '/logistics-inbox/print-stream';
  const response = await fetch(`${BASE}${path}`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json', 'x-csrf-token': token },
    body: JSON.stringify(data),
  });
  if (!response.ok || !response.body) {
    const text = await response.text();
    let payload: unknown = null;
    try { payload = text ? JSON.parse(text) : null; } catch { payload = null; }
    if (response.status === 401) handleUnauthorized(path);
    const message = isRecord(payload) && typeof payload.error === 'string' ? payload.error : '';
    if (response.status === 403 && attempt === 0 && message.toLowerCase().includes('csrf')) {
      clearCsrfToken();
      return printLogisticsPackStream(data, onProgress, 1);
    }
    throw apiErrorFromResponse(payload, response.status, text.trim() || `HTTP ${response.status}`);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let result: LogisticsPrintResult | null = null;
  const handleLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    const event: unknown = JSON.parse(trimmed);
    if (!isRecord(event) || typeof event.type !== 'string') return;
    if (event.type === 'progress' && typeof event.current === 'number' && typeof event.total === 'number') {
      onProgress?.({
        current: event.current,
        total: event.total,
        orderNumber: typeof event.orderNumber === 'string' ? event.orderNumber : null,
      });
      return;
    }
    if (event.type === 'result') {
      result = logisticsPrintResult(event.result);
      return;
    }
    if (event.type === 'error') {
      throw new ApiError(
        typeof event.error === 'string' ? event.error : 'No se pudo armar la impresión.',
        { logId: typeof event.logId === 'string' ? event.logId : undefined },
      );
    }
  };

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let lineEnd = buffer.indexOf('\n');
    while (lineEnd >= 0) {
      handleLine(buffer.slice(0, lineEnd));
      buffer = buffer.slice(lineEnd + 1);
      lineEnd = buffer.indexOf('\n');
    }
  }
  buffer += decoder.decode();
  if (buffer) handleLine(buffer);
  if (!result) throw new Error('La impresión terminó sin devolver el PDF.');
  return result;
}
const qs = (o: Record<string, any> = {}) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
};

// Handler de progreso registrado por la UI (via onProgress). El stream de /workflow/process lo alimenta.
let progressHandler: ((data: any) => void) | null = null;

const apiHttp = {
  // Sesión y usuarios
  getMe: () => req('/me'),
  /** Revoca todas las sesiones del usuario en el servidor (todos los dispositivos). */
  logoutAll: () => req('/me/logout', { method: 'POST' }),
  listNotifications: () => req('/notifications').then(parseOperatorNotificationsResponse),
  markNotificationsRead: (input: { ids?: string[]; all?: boolean } = {}) =>
    req<OperatorNotificationsResponse>('/notifications/read', {
      method: 'POST',
      body: JSON.stringify(input),
    }).then(parseOperatorNotificationsResponse),
  dismissNotification: (id: string) =>
    req<OperatorNotificationsResponse>('/notifications/dismiss', {
      method: 'POST',
      body: JSON.stringify({ id }),
    }).then(parseOperatorNotificationsResponse),
  listUsers: () => req('/users'),
  createUser: (data: {
    name: string;
    email: string;
    password: string;
    role?: string;
    roles?: string[];
    permissions: string[];
    rolePermissions?: Record<string, string[] | string | null>;
    active: boolean;
    commissionPercent?: number;
  }) => req<{ id: string; name: string; email: string }>('/users', { method: 'POST', body: JSON.stringify(data) }),
  updateUser: (id: string, data: any) => req(`/users/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  deleteUser: (id: string) => req(`/users/${id}`, { method: 'DELETE' }),
  usersCatalog: () => req('/users/meta/catalog'),

  // Configuración del sistema (solo superadmin)
  getSystemConfig: () => req('/system/config'),
  updateSystemFlag: (
    key: string,
    data: { enabled: boolean; confirm?: string; force?: boolean; reason?: string },
  ) => req(`/system/config/${key}`, { method: 'PUT', body: JSON.stringify(data) }),

  getOwnFleetConfig: () => req<OwnFleetConfig>('/order-management/own-fleet'),
  updateOwnFleetConfig: (data: OwnFleetConfigInput) =>
    req<OwnFleetConfig>('/order-management/own-fleet', { method: 'PUT', body: JSON.stringify(data) }),

  // Dashboard consolidado
  getDashboard: (filter: { from?: string; to?: string; companyId?: number; branchId?: number } = {}) =>
    req(`/dashboard${qs(filter)}`),
  listProductSalesReport: (filter: {
    from?: string;
    to?: string;
    search?: string;
    companyId?: number;
    minGrossSales?: number;
    minFalabellaTake?: number;
    minArrives?: number;
    payout?: 'all' | 'paid' | 'pending';
    sortBy?: string;
    sortDir?: string;
    limit?: number;
    offset?: number;
  } = {}) => req(`/dashboard/product-sales${qs(filter)}`),
  listSalespersonEarnings: (filter: {
    from?: string;
    to?: string;
    search?: string;
    sortBy?: EarningsSortBy;
    sortDir?: EarningsSortDir;
    limit?: number;
    offset?: number;
  } = {}) => req<SalespersonEarningsResponse>(`/dashboard/salesperson-earnings${qs(filter)}`),
  listSalespersonSales: (filter: SalespersonSalesFilter = {}) =>
    req<SalespersonSalesResponse>(`/dashboard/salesperson-earnings/sales${qs(filter)}`),
  suggestSalespersonSaleProducts: (filter: { from?: string; to?: string; search?: string; limit?: number } = {}) =>
    req<SalesProductSuggestionsResponse>(`/dashboard/salesperson-earnings/products${qs(filter)}`),
  listSalespersonEarningSales: (userId: string, filter: { from?: string; to?: string; limit?: number; offset?: number } = {}) =>
    req<SalespersonEarningSalesResponse>(`/dashboard/salesperson-earnings/${encodeURIComponent(userId)}/sales${qs(filter)}`),
  refreshDashboard: () => req('/dashboard/refresh', { method: 'POST' }),
  listSettlementImports: (filter: { limit?: number; offset?: number } = {}) =>
    req(`/pagos/imports${qs(filter)}`),
  listSettlementLines: (filter: { status?: 'matched' | 'unmatched'; importId?: number; limit?: number; offset?: number } = {}) =>
    req(`/pagos/lines${qs(filter)}`),
  listSettlementSales: (filter: {
    search?: string;
    paid?: 'pagado' | 'no-pagado' | 'devolucion-pagado' | 'devolucion-no-pagado' | '';
    orderMonth?: string;
    paidMonth?: string;
    companyId?: number;
    importId?: number;
    limit?: number;
    offset?: number;
  } = {}) =>
    req(`/pagos/sales${qs(filter)}`),
  importSettlementCsv: (data: { filename: string; csv: string; companyId?: number; replace?: boolean }) =>
    req('/pagos/imports', { method: 'POST', body: JSON.stringify(data) }),
  listFalabellaInvoices: (filter: { limit?: number; offset?: number } = {}) =>
    req(`/pagos/invoices${qs(filter)}`),
  getFalabellaInvoice: (id: number) => req(`/pagos/invoices/${id}`),
  importFalabellaInvoice: (data: { filename: string; csv: string; xlsxBase64?: string; replace?: boolean }) =>
    req('/pagos/invoices', { method: 'POST', body: JSON.stringify(data) }),

  // Bandeja consolidada de pedidos
  getOrdersInbox: (filter: { companyId?: number; stage?: string; view?: 'actionable' | 'open' | 'all'; days?: number; search?: string; limit?: number; offset?: number } = {}) =>
    req(`/orders-inbox${qs(filter)}`),
  getOrdersInboxCompanies: () => req('/orders-inbox/companies'),
  syncOrdersInbox: (data: { date?: string } = {}) =>
    req('/orders-inbox/sync', { method: 'POST', body: JSON.stringify(data) }),

  // Pedidos multicanal
  listOrderChannels: () => req('/order-management/channels'),
  listOrderChannelAccounts: (filter: { companyId?: number; channelCode?: string; active?: boolean } = {}) =>
    req(`/order-management/accounts${qs(filter)}`),
  getManagedOrderSyncStatus: (filter: { companyId?: number; channelAccountId?: number } = {}) =>
    req<OrderSyncStatusResponse>(`/order-management/sync-status${qs(filter)}`),
  getOrderSyncSettings: () => req<OrderSyncSettings>('/order-management/sync-settings'),
  updateOrderSyncSettings: (data: Partial<OrderSyncSettings>) =>
    req<OrderSyncSettings>('/order-management/sync-settings', {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  syncManagedOrders: (data: {
    companyId?: number;
    channelAccountId?: number;
    mode?: 'incremental' | 'backfill';
    from?: string;
    to?: string;
    lookbackDays?: number;
  } = {}) => req<OrderSyncResponse>('/order-management/sync', {
    method: 'POST',
    body: JSON.stringify(data),
  }),
  configureOrderChannelAccount: (data: {
    companyId: number;
    channelCode: 'falabella' | 'ripley' | 'mercado_libre';
    externalAccountId: string;
    displayName: string;
    autoCreateOrders: boolean;
    documentRequirement: 'disabled' | 'required';
    documentTypePolicy: 'automatic';
    settings: { autoEmitDocuments: boolean };
    active: boolean;
  }) => req('/order-management/accounts', { method: 'POST', body: JSON.stringify(data) }),
  listLogisticsInbox: (filter: {
    companyId?: number;
    channelCode?: string;
    stage?: 'pending' | 'ready' | 'shipped';
    urgency?: 'overdue' | 'today' | 'tomorrow' | 'later';
    deadline?: string;
    search?: string;
    limit?: number;
    offset?: number;
  } = {}) => req(`/logistics-inbox${qs(filter)}`),
  printLogisticsPack: (
    data: LogisticsPrintRequest,
    onProgress?: (progress: LogisticsPrintProgress) => void,
  ) => printLogisticsPackStream(data, onProgress),
  markLogisticsOrderReady: (data: { orderId: number; pickupDate?: string; warehouseAddress?: string }) =>
    req(`/logistics-inbox/${encodeURIComponent(String(data.orderId))}/ready`, { method: 'POST', body: JSON.stringify(data) }),
  markLogisticsOrderDelivered: (data: { orderId: number }) =>
    req(`/logistics-inbox/${encodeURIComponent(String(data.orderId))}/delivered`, { method: 'POST', body: JSON.stringify(data) }),
  /** Avance de despacho de un pedido de la tienda web (canal external). */
  markStoreOrderStep: (data: {
    orderId: number;
    step: 'confirm' | 'ready' | 'ship' | 'deliver';
    carrier?: string;
    trackingNumber?: string;
    trackingUrl?: string;
  }) => {
    const { orderId, ...body } = data;
    return req<{ ok: boolean; orderId: number; fulfillmentStatus: string; alreadyDone: boolean }>(
      `/logistics-inbox/${encodeURIComponent(String(orderId))}/store-step`,
      { method: 'POST', body: JSON.stringify(body) },
    );
  },
  /** Courier Dinsides desde la bandeja (docs/dinsides-courier.md). */
  listDinsidesInboxAccounts: () => req<{ accounts: DinsidesInboxAccount[] }>('/logistics-inbox/dinsides/accounts'),
  previewDinsidesShipment: (orderId: number, options: DinsidesShipmentOptions = {}) =>
    req<DinsidesPreview>(`/logistics-inbox/${encodeURIComponent(String(orderId))}/dinsides/preview`, { method: 'POST', body: JSON.stringify(options) }),
  createDinsidesShipment: (orderId: number, options: DinsidesShipmentOptions = {}) =>
    req<{ ok: boolean; orderId: number; shipment: DinsidesShipment; fulfillmentStatus?: string; readyError?: string | null }>(`/logistics-inbox/${encodeURIComponent(String(orderId))}/dinsides`, { method: 'POST', body: JSON.stringify(options) }),
  cancelDinsidesShipment: (orderId: number, data: { motivo: string; detalle?: string }) =>
    req<{ ok: boolean; orderId: number; shipment: DinsidesShipment }>(`/logistics-inbox/${encodeURIComponent(String(orderId))}/dinsides/cancel`, { method: 'POST', body: JSON.stringify(data) }),
  /** Asocia un envío creado en el portal de Dinsides (código o enlace de seguimiento). */
  linkDinsidesShipment: (orderId: number, codigo: string) =>
    req<DinsidesLinkResult>(`/logistics-inbox/${encodeURIComponent(String(orderId))}/dinsides/link`, { method: 'POST', body: JSON.stringify({ codigo }) }),
  /** Solo modo prueba: simula un estado de Dinsides y avanza el despacho como la sincronización real. */
  simulateDinsidesState: (orderId: number, estado: 'en_ruta' | 'entregado' | 'rechazado') =>
    req<{ ok: boolean; orderId: number; shipment: DinsidesShipment; advanced: number; fulfillmentStatus?: string }>(`/logistics-inbox/${encodeURIComponent(String(orderId))}/dinsides/simulate`, { method: 'POST', body: JSON.stringify({ estado }) }),
  dinsidesLabel: (orderId: number, formato: 'a4_6' | 'a4_9' | 'ticket' = 'a4_6') =>
    req<{ base64: string; filename: string; mimeType: string }>(`/logistics-inbox/${encodeURIComponent(String(orderId))}/dinsides/label?formato=${formato}`),
  listManagedOrders: (filter: {
    companyId?: number;
    channelAccountId?: number;
    channelCode?: string;
    orderStatus?: string;
    fulfillmentStatus?: string;
    fulfillmentStatuses?: string;
    documentStatus?: string;
    connectedOnly?: boolean;
    includeItems?: boolean;
    from?: string;
    to?: string;
    search?: string;
    limit?: number;
    offset?: number;
  } = {}) => req(`/order-management/orders${qs(filter)}`),
  summarizeManagedOrders: (filter: {
    from?: string;
    to?: string;
    search?: string;
  } = {}) => req(`/order-management/orders-summary${qs(filter)}`),
  listCanceledOrders: (filter: {
    companyId?: number;
    channelCode?: string;
    kind?: 'cancelled' | 'returned';
    approval?: 'pending' | 'approved';
    from?: string;
    to?: string;
    search?: string;
    limit?: number;
    offset?: number;
  } = {}) => req(`/order-management/canceled-orders${qs(filter)}`),
  approveReturnStock: (orderId: number, data: {
    lines?: Array<{ orderItemId: number; stockQuantity: number; mermaQuantity: number }>;
  } = {}) =>
    req(`/order-management/canceled-orders/${orderId}/approve-return`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  getManagedOrderSalesPulse: (filter: { date?: string } = {}) =>
    req(`/order-management/sales-pulse${qs(filter)}`),
  getSalespersonHome: (filter: {
    from?: string;
    to?: string;
    limit?: number;
    offset?: number;
    sortBy?: 'orderedAt' | 'total' | 'commission';
    sortDir?: 'asc' | 'desc';
  } = {}) =>
    req(`/order-management/my-sales${qs(filter)}`),
  listActiveSalespeople: () => req<Array<{ id: string; name: string; roles?: string[] }>>('/order-management/salespeople'),
  listRipleyLogisticsLabels: (companyId: number, filter: { page?: number; limit?: number; orderId?: string; find?: 'printed' | 'printable' | 'error'; sandbox?: boolean } = {}) =>
    req(`/ripley/${companyId}/logistics/labels${qs(filter)}`),
  listRipleyManifestLabels: (companyId: number, filter: { page?: number; limit?: number; orderId?: string; sandbox?: boolean } = {}) =>
    req(`/ripley/${companyId}/logistics/manifest-labels${qs(filter)}`),
  listRipleyManifests: (companyId: number, filter: { page?: number; limit?: number; orderId?: string; sandbox?: boolean } = {}) =>
    req(`/ripley/${companyId}/logistics/manifests${qs(filter)}`),
  editRipleyPackages: (companyId: number, data: { orderId: string; svcOrderId: string; packages: number; sandbox?: boolean }) =>
    req(`/ripley/${companyId}/logistics/packages`, { method: 'POST', body: JSON.stringify(data) }),
  downloadRipleyLabels: (companyId: number, data: { orderId: string; documentIds: string[]; sandbox?: boolean }) =>
    req(`/ripley/${companyId}/logistics/labels/download`, { method: 'POST', body: JSON.stringify(data) }),
  scheduleRipleyManifest: (companyId: number, data: { orderId: string; labelIds: string[]; pickupDate: string; warehouseAddress: string; sandbox?: boolean }) =>
    req(`/ripley/${companyId}/logistics/manifests`, { method: 'POST', body: JSON.stringify(data) }),
  getRipleyManifest: (companyId: number, manifestId: string, filter: { sandbox?: boolean } = {}) =>
    req(`/ripley/${companyId}/logistics/manifests/${encodeURIComponent(manifestId)}${qs(filter)}`),
  downloadRipleyManifest: (companyId: number, manifestId: string, filter: { sandbox?: boolean } = {}) =>
    req(`/ripley/${companyId}/logistics/manifests/${encodeURIComponent(manifestId)}/download${qs(filter)}`),
  detachRipleyManifestLabels: (companyId: number, manifestId: string, data: { labelIds: string[]; sandbox?: boolean }) =>
    req(`/ripley/${companyId}/logistics/manifests/${encodeURIComponent(manifestId)}/labels`, { method: 'PATCH', body: JSON.stringify(data) }),
  updateManagedOrderDate: (id: number, orderDate: string) => req(`/order-management/orders/${id}/date`, { method: 'PATCH', body: JSON.stringify({ orderDate, dateConfirmed: true, dateFinalConfirmed: true }) }),
  getManagedOrder: (id: number) => req(`/order-management/orders/${id}`),
  /** Datos fiscales que carga el operador antes de emitir el comprobante de un pedido web. */
  updateManagedOrderBilling: (id: number, data: {
    kind: 'boleta' | 'factura';
    documentType: '0' | '1' | '4' | '7' | '6';
    documentNumber: string;
    name: string;
    address: string;
  }) => req(`/order-management/orders/${id}/billing`, { method: 'PATCH', body: JSON.stringify(data) }),
  cancelManagedOrder: (id: number) => req(`/order-management/orders/${id}/cancel`, { method: 'POST' }),
  actOnManagedOrderDocument: (id: number, action: string, input: { kind?: 'factura' | 'boleta'; documentId?: number; branchId?: number; serie?: string; client?: { documentType: string; documentNumber: string; name: string; address: string } }) => req(`/order-management/orders/${id}/document/${action}`, { method: 'POST', body: JSON.stringify(input) }),
  updateManagedOrderItemCommission: (orderId: number, itemId: number, commissionAmount: number) =>
    req(`/order-management/orders/${orderId}/items/${itemId}/commission`, {
      method: 'PATCH', body: JSON.stringify({ commissionAmount }),
    }),
  updateManagedOrderPayment: (id: number, data: {
    paymentMethod: string;
    paymentStatus?: string;
    receivedBy?: string;
    paidTo?: string;
    paymentProof?: { name: string; type: string; dataUrl: string } | null;
  }) => req(`/order-management/orders/${id}/payment`, {
    method: 'PATCH',
    body: JSON.stringify(data),
  }),
  updateManagedOrder: (id: number, data: {
    customer?: {
      name?: string;
      phone?: string;
      documentType?: string;
      documentNumber?: string;
      legalName?: string;
    };
    shipping?: {
      type?: 'envio' | 'recojo';
      carrier?: string;
      address?: string;
      district?: string;
      reference?: string;
    };
    deliveryDate?: string;
    shippingAmount?: number;
    items?: Array<{ id: number; quantity: number; unitPrice: number }>;
  }) => req(`/order-management/orders/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(data),
  }),
  createManagedOrder: (data: Record<string, unknown> & { idempotencyKey?: string }) => {
    const idempotencyKey = data.idempotencyKey || `manual-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    return req('/order-management/orders/manual', {
      method: 'POST',
      headers: { 'idempotency-key': idempotencyKey },
      body: JSON.stringify({ ...data, idempotencyKey }),
    });
  },

  // Catálogo canónico e inventario compartido
  listCatalogProducts: (filter: {
    search?: string; status?: string; channelCode?: string;
    companyId?: number; companyIds?: number[];
    profitOwner?: string;
    sellerCoverage?: 'all' | 'none' | 'single' | 'multiple';
    inventoryStatus?: 'all' | 'inStock' | 'lowStock' | 'outOfStock';
    publicationStatus?: 'all' | 'published' | 'unpublished';
    special?: 'none' | 'outOfStock' | 'unpublished' | 'lowStock';
    sortBy?: string; sortDir?: 'asc' | 'desc';
    includeArchived?: boolean; limit?: number; offset?: number;
  } = {}) => req(`/products${qs(filter)}`),
  // Catálogo del vendedor: productos activos con stock, precio y su comisión.
  listSalespersonProducts: (filter: SalespersonProductsFilter = {}) =>
    req<SalespersonProductsResponse>(`/salesperson/products${qs(filter)}`),
  getCatalogSummary: (filter: {
    search?: string; status?: string; channelCode?: string;
    companyId?: number; companyIds?: number[];
    profitOwner?: string;
    sellerCoverage?: 'all' | 'none' | 'single' | 'multiple';
    inventoryStatus?: 'all' | 'inStock' | 'lowStock' | 'outOfStock';
    publicationStatus?: 'all' | 'published' | 'unpublished';
    special?: 'none' | 'outOfStock' | 'unpublished' | 'lowStock';
    includeArchived?: boolean;
  } = {}) => req(`/products/summary${qs(filter)}`),
  listCatalogProfitOwners: () => req<{ items: string[] }>('/products/profit-owners'),
  listCatalogListingSizeMismatches: () => req<ListingSizeMismatchResponse>('/products/listing-size-mismatches'),
  getCatalogProduct: (id: number) => req(`/products/${id}`),
  getCatalogProductActivity: (id: number, filter: { range?: '30' | '90' | '365' | 'all'; kind: 'sales' | 'returns' }) => req(`/products/${id}/activity`, { method: 'POST', body: JSON.stringify(filter) }),
  setCatalogProductReturnIncident: (id: number, orderId: number, condition: 'not_arrived' | 'unusable') =>
    req(`/products/${id}/returns/${orderId}/incident`, { method: 'PUT', body: JSON.stringify({ condition }) }),
  clearCatalogProductReturnIncident: (id: number, orderId: number) =>
    req(`/products/${id}/returns/${orderId}/incident`, { method: 'DELETE' }),
  listTodayProductSales: (filter: {
    date?: string;
    search?: string;
    companyId?: number;
    sortBy?: string;
    sortDir?: string;
    limit?: number;
    offset?: number;
  } = {}) => req(`/catalog/sales/today${qs(filter)}`),
  refreshTodayProductSales: (filter: {
    date?: string;
    search?: string;
    companyId?: number;
    sortBy?: string;
    sortDir?: string;
    limit?: number;
    offset?: number;
  } = {}) => req('/catalog/sales/today/refresh', { method: 'POST', body: JSON.stringify(filter) }),
  createCatalogProduct: (data: any) => req('/products', { method: 'POST', body: JSON.stringify(data) }),
  updateCatalogProduct: (id: number, data: any) => req(`/products/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  uploadCatalogProductImage: (id: number, dataBase64: string) => req(`/products/${id}/image`, { method: 'POST', body: JSON.stringify({ dataBase64 }) }),
  archiveCatalogProduct: (id: number) => req(`/products/${id}/archive`, { method: 'POST', body: '{}' }),
  listProductListings: (id: number) => req(`/products/${id}/listings`),
  listProductAssociationCandidates: (filter: { productId: number; search?: string; companyId?: number; channelCode?: string; channelCodes?: string; availability?: 'recommended' | 'all'; limit?: number; offset?: number }) => req<ProductAssociationCandidatesResponse>(`/product-listings/association-candidates${qs(filter)}`),
  associateProductListing: (data: { listingId: number; productId: number }) => req('/product-listings/link', { method: 'POST', body: JSON.stringify(data) }),
  associateProductListings: (data: { productId: number; listings: Array<Record<string, unknown>> }) => req('/product-listings/link-batch', { method: 'POST', body: JSON.stringify(data) }),
  listRipleyProducts: (companyId: number, filter: { max?: number; offset?: number } = {}) => req(`/ripley/${companyId}/products${qs(filter)}`),
  createProductListing: (id: number, data: any) => req(`/products/${id}/listings`, { method: 'POST', body: JSON.stringify(data) }),
  updateProductListing: (id: number, data: any) => req(`/product-listings/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  updateProductListingSellerStock: (id: number, data: { quantity: number }) => req(`/product-listings/${id}/seller-stock`, { method: 'PATCH', body: JSON.stringify(data) }),
  updateProductListingPublication: (id: number, data: { visible: boolean }) => req<ListingPublicationResponse>(`/product-listings/${id}/publication`, { method: 'PATCH', body: JSON.stringify(data) }),
  unlinkProductListing: (id: number) => req(`/product-listings/${id}/unlink`, { method: 'POST', body: '{}' }),
  applyListingStockToOpenOrders: (id: number) => req(`/product-listings/${id}/apply-stock-to-open-orders`, { method: 'POST', body: '{}' }),
  getProductInventory: (id: number) => req(`/products/${id}/inventory`),
  listProductMovements: (id: number, filter: { limit?: number; offset?: number } = {}) => req(`/products/${id}/movements${qs(filter)}`),
  adjustProductInventory: (id: number, data: any) => req(`/products/${id}/inventory/adjust`, { method: 'POST', body: JSON.stringify(data) }),
  resolveCatalogSku: (data: any) => req('/inventory/resolve-sku', { method: 'POST', body: JSON.stringify(data) }),
  importFalabellaCatalog: (data: { companyId: number; mode: 'listings_only' | 'create_products_from_seller_sku'; limit?: number }) => req('/catalog/import/falabella', { method: 'POST', body: JSON.stringify(data) }),
  syncFalabellaCatalog: () => req('/catalog/sync/falabella', { method: 'POST', body: '{}' }),
  syncRipleyCatalog: (data: { dryRun?: boolean } = {}) => req('/catalog/sync/ripley', { method: 'POST', body: JSON.stringify(data) }),
  syncMercadoLibreCatalog: (data: { dryRun?: boolean; createProductsFromSellerSku?: boolean } = {}) => req('/catalog/sync/mercado-libre', { method: 'POST', body: JSON.stringify(data) }),
  refreshCatalogListingSnapshots: (data: { productId?: number } = {}) => req('/catalog/refresh-listing-snapshots', { method: 'POST', body: JSON.stringify(data) }),
  ripleyApiGetProducts: (companyId: number, filters: { all?: boolean; max?: number; offset?: number; offerStateCodes?: string; sku?: string; productId?: string } = {}) => req(`/ripley/${companyId}/products${qs(filters)}`),
  ripleyApiGetOrders: (companyId: number, filters: { max?: number; offset?: number; orderStateCodes?: string; startUpdateDate?: string; endUpdateDate?: string } = {}) => req(`/ripley/${companyId}/orders${qs(filters)}`),
  listCatalogUnmappedSkus: (filter: { companyId?: number; channelCode?: string; limit?: number } = {}) => req(`/catalog/unmapped-skus${qs(filter)}`),

  listInsumos: (filter: {
    search?: string;
    stock?: string;
    sortBy?: string;
    sortDir?: string;
    limit?: number;
    offset?: number;
  } = {}) => req(`/insumos${qs(filter)}`),
  createInsumo: (data: {
    name: string;
    unit: string;
    iconKey?: string;
    quantityOnHand?: number;
    reorderPoint?: number | null;
    pin: string;
  }) => req('/insumos', { method: 'POST', body: JSON.stringify(data) }),
  updateInsumo: (id: number, data: {
    name?: string;
    unit?: string;
    iconKey?: string;
    reorderPoint?: number | null;
    status?: string;
    pin: string;
  }) => req(`/insumos/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  adjustInsumo: (id: number, data: {
    delta?: number;
    absoluteTarget?: number;
    note?: string;
    pin: string;
  }) => req(`/insumos/${id}/adjust`, { method: 'POST', body: JSON.stringify(data) }),
  listInsumoMovements: (filter: {
    insumoId?: number;
    limit?: number;
    offset?: number;
  } = {}) => req(`/insumos/movements${qs(filter)}`),
  getInsumoAlertEmails: () => req('/insumos/alerts'),
  setInsumoAlertEmails: (emails: string | string[]) => req('/insumos/alerts', {
    method: 'PUT',
    body: JSON.stringify({ emails }),
  }),

  // Carros
  listCars: (filter: { status?: 'active' | 'archived' | 'all' } = {}) => req<CarsResponse>(`/cars${qs(filter)}`),
  getCar: (id: number) => req<Car>(`/cars/${id}`),
  createCar: (data: CarInput) => req<Car>('/cars', { method: 'POST', body: JSON.stringify(data) }),
  updateCar: (id: number, data: Partial<CarInput>) => req<Car>(`/cars/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  listCarExpenses: (carId: number, filter: CarExpenseFilter = {}) => req<CarExpensesResponse>(`/cars/${carId}/expenses${qs(filter)}`),
  createCarExpense: (carId: number, data: CarExpenseInput) => req<CarExpense>(`/cars/${carId}/expenses`, { method: 'POST', body: JSON.stringify(data) }),
  updateCarExpense: (carId: number, expenseId: number, data: Partial<CarExpenseInput>) => req<CarExpense>(`/cars/${carId}/expenses/${expenseId}`, { method: 'PATCH', body: JSON.stringify(data) }),
  deleteCarExpense: (carId: number, expenseId: number) => req<{ ok: true }>(`/cars/${carId}/expenses/${expenseId}`, { method: 'DELETE' }),

  // Empresas
  listCompanies: () => req('/companies'),
  getCompany: (id: number) => req(`/companies/${id}`),
  createCompany: (data: any) => req('/companies', { method: 'POST', body: JSON.stringify(data) }),
  updateCompany: (id: number, data: any) => req(`/companies/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  deleteCompany: (id: number) => req(`/companies/${id}`, { method: 'DELETE' }),
  getMercadoLibreStatus: (companyId?: number) => req(`/integrations/mercado-libre/status${qs({ companyId })}`),
  mercadoLibreConnectUrl: (companyId: number) => `/integrations/mercado-libre/${companyId}/connect`,
  disconnectMercadoLibre: (companyId: number) => req(`/companies/${companyId}/mercado-libre/disconnect`, { method: 'POST' }),
  // Tiendas Medusa (Empresas → Canales)
  getDinsidesAccount: (companyId: number) => req<{ account: DinsidesAccount | null }>(`/companies/${companyId}/dinsides`),
  saveDinsidesAccount: (companyId: number, data: DinsidesSaveInput) =>
    req<{ account: DinsidesAccount }>(`/companies/${companyId}/dinsides`, { method: 'PUT', body: JSON.stringify(data) }),
  setDinsidesActive: (companyId: number, active: boolean) =>
    req<{ account: DinsidesAccount }>(`/companies/${companyId}/dinsides`, { method: 'PATCH', body: JSON.stringify({ active }) }),
  setDinsidesAutoCreate: (companyId: number, autoCreate: boolean) =>
    req<{ account: DinsidesAccount }>(`/companies/${companyId}/dinsides`, { method: 'PATCH', body: JSON.stringify({ autoCreate }) }),
  deleteDinsidesAccount: (companyId: number) => req<{ ok: boolean }>(`/companies/${companyId}/dinsides`, { method: 'DELETE' }),
  listMedusaStores: (companyId: number) => req<MedusaStoresResponse>(`/companies/${companyId}/medusa-stores`),
  testMedusaCredentials: (companyId: number, data: { backendUrl: string; apiKey: string }) =>
    req<MedusaProbe>(`/companies/${companyId}/medusa-stores/test`, { method: 'POST', body: JSON.stringify(data) }),
  connectMedusaStore: (companyId: number, data: MedusaConnectInput) =>
    req<{ store: MedusaStore }>(`/companies/${companyId}/medusa-stores`, { method: 'POST', body: JSON.stringify(data) }),
  updateMedusaStore: (companyId: number, accountId: number, data: MedusaStorePatch) =>
    req<{ store: MedusaStore }>(`/companies/${companyId}/medusa-stores/${accountId}`, { method: 'PATCH', body: JSON.stringify(data) }),
  testMedusaStore: (companyId: number, accountId: number) =>
    req<{ probe: MedusaProbe; store: MedusaStore }>(`/companies/${companyId}/medusa-stores/${accountId}/test`, { method: 'POST' }),
  previewMedusaStock: (companyId: number, accountId: number) =>
    req<MedusaStockPreview>(`/companies/${companyId}/medusa-stores/${accountId}/stock-preview`, { method: 'POST' }),
  disconnectMedusaStore: (companyId: number, accountId: number) =>
    req<{ store: MedusaStore }>(`/companies/${companyId}/medusa-stores/${accountId}/disconnect`, { method: 'POST' }),
  testSunatConnection: (id: number, environment: 'beta' | 'produccion') => req(`/companies/${id}/test-sunat`, { method: 'POST', body: JSON.stringify({ environment }) }),
  // Empresa activa: estado del cliente (localStorage en web)
  getActiveCompanyId: async () => { const v = localStorage.getItem('activeCompanyId'); return v ? Number(v) : null; },
  setActiveCompanyId: async (id: number | null) => { if (id == null) localStorage.removeItem('activeCompanyId'); else localStorage.setItem('activeCompanyId', String(id)); return id; },

  // Sucursales / correlativos
  listBranches: (companyId: number) => req(`/companies/${companyId}/branches`),
  createBranch: (data: any) => req('/branches', { method: 'POST', body: JSON.stringify(data) }),
  updateBranch: (id: number, data: any) => req(`/branches/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  getCorrelatives: (branchId: number) => req(`/branches/${branchId}/correlatives`),

  // Listados
  listBoletas: (filter: any) => req(`/boletas${qs(filter)}`),
  listFacturas: (filter: any) => req(`/facturas${qs(filter)}`),
  getDocumentStats: (filter: { days?: number; fechaDesde?: string; fechaHasta?: string } = {}) =>
    req(`/documentos/stats${qs(filter)}`),
  listCreditNotes: (filter: any) => req(`/credit-notes${qs(filter)}`),
  refreshBoletaStatus: (id: number) => req(`/boletas/${id}/refresh-status`, { method: 'POST' }),
  refreshFacturaStatus: (id: number) => req(`/facturas/${id}/refresh-status`, { method: 'POST' }),

  // Boletas (emitir individual)
  createBoleta: (input: any) => req('/boletas', { method: 'POST', body: JSON.stringify({ input }) }),
  sendBoletaToSunat: (id: number) => req(`/boletas/${id}/send`, { method: 'POST' }),
  reEmitBoleta: (id: number) => req(`/boletas/${id}/reemit`, { method: 'POST' }),
  reEmitCreditNote: (id: number) => req(`/credit-notes/${id}/reemit`, { method: 'POST' }),
  refreshCreditNoteStatus: (id: number) => req(`/credit-notes/${id}/refresh-status`, { method: 'POST' }),

  // Facturas (emitir individual)
  createFactura: (input: any) => req('/facturas', { method: 'POST', body: JSON.stringify({ input }) }),
  sendFacturaToSunat: (id: number) => req(`/facturas/${id}/send`, { method: 'POST' }),
  reEmitFactura: (id: number) => req(`/facturas/${id}/reemit`, { method: 'POST' }),

  // PDFs (base64) y previews (HTML)
  generateBoletaPdf: (id: number) => req(`/boletas/${id}/pdf`),
  generateFacturaPdf: (id: number) => req(`/facturas/${id}/pdf`),
  downloadBoletaXml: (id: number) => req(`/boletas/${id}/xml`),
  downloadFacturaXml: (id: number) => req(`/facturas/${id}/xml`),
  previewAcceptedBoletaHtml: (id: number) => req(`/boletas/${id}/preview`),
  previewAcceptedFacturaHtml: (id: number) => req(`/facturas/${id}/preview`),
  previewCreditNoteHtml: (id: number) => req(`/credit-notes/${id}/preview`),
  previewBoletaHtml: (companyId: number, venta: any) => req('/boletas/preview', { method: 'POST', body: JSON.stringify({ companyId, venta }) }),
  previewFacturaHtml: (companyId: number, venta: any) => req('/facturas/preview', { method: 'POST', body: JSON.stringify({ companyId, venta }) }),

  // Notas de crédito (emitir)
  createAndSendCreditNote: (boletaId: number, options?: any) => req('/credit-notes', { method: 'POST', body: JSON.stringify({ boletaId, options }) }),
  createAndSendCreditNoteFromFactura: (facturaId: number, options?: any) => req('/credit-notes', { method: 'POST', body: JSON.stringify({ facturaId, options }) }),
  createAndSendCreditNotesBatch: (boletaIds: number[], options?: any) => req('/credit-notes/batch', { method: 'POST', body: JSON.stringify({ boletaIds, options }) }),

  // Workflow (emisión en lote)
  validateConfig: (config: any) => req('/workflow/validate-config', { method: 'POST', body: JSON.stringify(config) }),
  validateVentas: (ventas: any) => req('/workflow/validate-ventas', { method: 'POST', body: JSON.stringify(ventas) }),
  processWorkflow: async (config: any, ventas: any) => {
    const token = await ensureCsrfToken();
    const res = await fetch(`${BASE}/workflow/process`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json', 'x-csrf-token': token },
      body: JSON.stringify({ config, ventas }),
    });
    if (!res.ok || !res.body) {
      const text = await res.text();
      let data: any = null;
      try { data = text ? JSON.parse(text) : null; } catch {}
      if (!res.ok) throw new Error((data && data.error) || `HTTP ${res.status}`);
      return data;
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let finalResult: any = null;
    const handleLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let msg: any;
      try { msg = JSON.parse(trimmed); } catch { return; }
      if (msg.type === 'progress') progressHandler?.({ current: msg.current, total: msg.total, status: msg.status });
      else if (msg.type === 'result') finalResult = msg.result;
      else if (msg.type === 'error') throw new Error(msg.error || 'Error en el workflow');
    };
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        handleLine(buffer.slice(0, idx));
        buffer = buffer.slice(idx + 1);
      }
    }
    if (buffer) handleLine(buffer);
    return { success: true, result: finalResult };
  },

  // Falabella
  scanPickingTicket: (code: string) => req(`/falabella/picking/scan${qs({ code })}`),
  falabellaApiGetOrders: (companyId: number, filters: any) => req(`/falabella/${companyId}/orders${qs({ filters: JSON.stringify(filters) })}`),
  falabellaApiGetLocalOrders: (companyId: number, filters: any) => req(`/falabella/${companyId}/orders${qs({ source: 'postgres', filters: JSON.stringify(filters) })}`),
  falabellaApiSyncOrders: (companyId: number, options: { mode?: 'month' | 'incremental'; month?: string } = {}) => req(`/falabella/${companyId}/orders/sync`, { method: 'POST', body: JSON.stringify(options) }),
  falabellaApiSyncStatus: (companyId: number) => req(`/falabella/${companyId}/orders/sync-status`),
  falabellaApiGetProducts: (companyId: number, filters: any) => req(`/falabella/${companyId}/products${qs({ filters: JSON.stringify(filters) })}`),
  falabellaApiCreateProduct: (companyId: number, product: any) => req(`/falabella/${companyId}/products`, { method: 'POST', body: JSON.stringify(product) }),
  falabellaApiGetFeeds: (companyId: number, filters: any) => req(`/falabella/${companyId}/feeds${qs({ filters: JSON.stringify(filters) })}`),
  falabellaApiGetFeedStatus: (companyId: number, feedId: string) => req(`/falabella/${companyId}/feeds/${encodeURIComponent(feedId)}`),
  falabellaApiMonthSummary: (companyId: number, month: string) => req(`/falabella/${companyId}/month-summary${qs({ month })}`),
  falabellaApiGetOrderItems: (companyId: number, orderId: string | number) => req(`/falabella/${companyId}/orders/${orderId}/items`),
  falabellaApiSetReadyToShip: (companyId: number, orderId: string | number) => req(`/falabella/${companyId}/orders/${encodeURIComponent(orderId)}/ready-to-ship`, { method: 'POST', body: '{}' }),
  falabellaApiGetShippingLabel: (companyId: number, orderId: string | number) => req(`/falabella/${companyId}/orders/${encodeURIComponent(orderId)}/shipping-label`),
  falabellaApiGetShippingLabelsA4: (orders: Array<{ companyId: number; orderId: string; orderNumber: string; labelIndex?: number }>) => req('/falabella/shipping-labels/a4', { method: 'POST', body: JSON.stringify({ orders }) }),
  falabellaApiCreateManifests: (orders: Array<{ companyId: number; orderId: string; orderNumber: string }>) => req('/falabella/manifests', { method: 'POST', body: JSON.stringify({ orders }) }),
  falabellaApiCreateManifestJob: (orders: Array<{ companyId: number; orderId: string; orderNumber: string }>) => req('/falabella/manifests/jobs', { method: 'POST', body: JSON.stringify({ orders }) }),
  falabellaApiGetManifestJob: (jobId: string, signal?: AbortSignal) => req(`/falabella/manifests/jobs/${encodeURIComponent(jobId)}`, { signal }),
  falabellaApiListManifests: (orders: Array<{ companyId: number; orderId: string; orderNumber: string }>) => req('/falabella/manifests/list', { method: 'POST', body: JSON.stringify({ orders }) }),
  falabellaApiGetManifestDocument: (companyId: number, manifestId: string) => req('/falabella/manifests/document', { method: 'POST', body: JSON.stringify({ companyId, manifestId }) }),
  falabellaApiGetManifestDocuments: (manifests: Array<{ companyId: number; manifestId: string }>) => req('/falabella/manifests/documents', { method: 'POST', body: JSON.stringify({ manifests }) }),
  falabellaApiListManifestActivity: (limit = 20) => req(`/falabella/manifests/activity${qs({ limit })}`),
  falabellaApiGetManifestActivityScreenshot: (runId: string) => req(`/falabella/manifests/activity/${encodeURIComponent(runId)}/screenshot`),
  falabellaApiBuildBoletaVenta: (companyId: number, order: any) => req(`/falabella/${companyId}/build-boleta-venta`, { method: 'POST', body: JSON.stringify({ order }) }),
  falabellaApiBuildFacturaVenta: (companyId: number, order: any) => req(`/falabella/${companyId}/build-factura-venta`, { method: 'POST', body: JSON.stringify({ order }) }),
  falabellaApiResolveOrderIds: (payload: any) => req(`/falabella/${payload.companyId}/resolve-order-ids`, { method: 'POST', body: JSON.stringify({ entries: payload.entries }) }),
  falabellaApiResolveDocument: (companyId: number, orderNumber: string) => req(`/falabella/${companyId}/resolve-document${qs({ orderNumber })}`),
  falabellaApiUploadInvoicePdf: (payload: any) => req('/falabella/upload-invoice-pdf', { method: 'POST', body: JSON.stringify(payload) }),
  falabellaApiUploadBoletaPdf: (payload: any) => req('/falabella/upload-boleta-pdf', { method: 'POST', body: JSON.stringify(payload) }),

  // Emisión automática
  autoEmitGetConfig: () => req('/auto-emit/config'),
  autoEmitSetCompany: (companyId: number, enabled: boolean) => req(`/auto-emit/config/${companyId}`, { method: 'POST', body: JSON.stringify({ enabled }) }),
  autoEmitJobs: (limit = 50) => req(`/auto-emit/jobs${qs({ limit })}`),
  autoEmitEvents: (limit = 50) => req(`/auto-emit/events${qs({ limit })}`),
  autoEmitRun: (limit = 5) => req(`/auto-emit/run${qs({ limit })}`, { method: 'POST' }),
  autoEmitSetPaused: (paused: boolean) => req('/auto-emit/pause', { method: 'POST', body: JSON.stringify({ paused }) }),
  autoEmitSetCron: (cfg: { enabled?: boolean; intervalMinutes?: number; windowDays?: number }) => req('/auto-emit/cron', { method: 'POST', body: JSON.stringify(cfg) }),
  autoEmitSetAlertEmails: (emails: string | string[]) => req('/auto-emit/alert-emails', { method: 'POST', body: JSON.stringify({ emails }) }),
  autoEmitSetDryRun: (dryRun: boolean) => req('/auto-emit/dry-run', { method: 'POST', body: JSON.stringify({ dryRun }) }),
  autoEmitRetryJob: (id: number) => req(`/auto-emit/jobs/${id}/retry`, { method: 'POST' }),
  autoEmitResolveReviewedJob: (id: number) => req(`/auto-emit/jobs/${id}/resolve`, { method: 'POST' }),
  autoEmitOrderPreview: (id: number) => req(`/auto-emit/jobs/${id}/order-preview`),
  autoEmitGetWebhooks: (companyId: number, ids?: string[]) => req(`/auto-emit/webhooks/${companyId}${qs({ ids: ids?.join(',') })}`),
  /** Crea webhook en Falabella; el servidor arma la URL con secret por empresa (no se envía callback del cliente). */
  autoEmitCreateWebhook: (companyId: number, events: string[]) => req(`/auto-emit/webhooks/${companyId}`, { method: 'POST', body: JSON.stringify({ events }) }),
  autoEmitRotateWebhookSecret: (companyId: number) => req(`/auto-emit/webhooks/${companyId}/rotate-secret`, { method: 'POST' }),
  autoEmitDeleteWebhook: (companyId: number, webhookId: string) => req(`/auto-emit/webhooks/${companyId}/${encodeURIComponent(webhookId)}`, { method: 'DELETE' }),

  // Cola de descuentos de stock
  stockJobsGetConfig: () => req('/catalog/stock-jobs/config'),
  stockJobsList: (params: { status?: string; page?: number; pageSize?: number } = {}) => req(`/catalog/stock-jobs/jobs${qs(params)}`),
  stockJobsSetPaused: (paused: boolean) => req('/catalog/stock-jobs/pause', { method: 'POST', body: JSON.stringify({ paused }) }),
  stockJobsRetry: (id: number) => req(`/catalog/stock-jobs/jobs/${id}/retry`, { method: 'POST' }),
  stockJobsReportIncident: (id: number, note: string) => req(`/catalog/stock-jobs/jobs/${id}/incident`, {
    method: 'POST', body: JSON.stringify({ note }),
  }),
  stockJobsOrderPreview: (id: number) => req(`/catalog/stock-jobs/jobs/${id}/order-preview`),
  stockJobsRun: (limit = 8) => req(`/catalog/stock-jobs/run${qs({ limit })}`, { method: 'POST' }),
  stockJobsUnmatched: () => req('/catalog/stock-jobs/unmatched'),
  stockJobsAssignUnmatched: (orderItemId: number, productId: number) => req(
    `/catalog/stock-jobs/unmatched/${orderItemId}/assign`,
    { method: 'POST', body: JSON.stringify({ productId }) },
  ),
  // Resolución de stock corto: mover unidades desde otro producto maestro.
  stockJobShortage: (id: number, orderItemId?: number | null) => req(
    `/catalog/stock-jobs/jobs/${id}/shortage${qs(orderItemId ? { orderItemId } : {})}`,
  ),
  stockJobsRequeue: (jobIds: number[]) => req(
    '/catalog/stock-jobs/requeue',
    { method: 'POST', body: JSON.stringify({ jobIds }) },
  ),
  stockTransferCandidates: (productId: number, params: { q?: string; limit?: number; offset?: number } = {}) => req(
    `/products/${productId}/inventory/transfer-candidates${qs(params)}`,
  ),
  stockTransferPreview: (body: {
    sourceProductId: number; targetProductId: number; quantity: number;
    stockJobId?: number | null; acknowledgeCommitted?: boolean;
  }) => req('/inventory/transfers/preview', { method: 'POST', body: JSON.stringify(body) }),
  stockTransferCreate: (body: {
    sourceProductId: number; targetProductId: number; quantity: number;
    reasonCode: string; note?: string; stockJobId?: number | null;
    retry?: boolean; acknowledgeCommitted?: boolean;
  }, idempotencyKey: string) => req('/inventory/transfers', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'Idempotency-Key': idempotencyKey },
  }),

  // Conversaciones posventa de Mercado Libre (chat desde la bandeja)
  buyerMessagesUnread: (orderIds: number[]) => req<{ counts: BuyerUnreadCounts }>(
    `/mercado-libre/unread${qs({ orderIds: orderIds.join(',') })}`,
  ),
  buyerMessagesConversation: (orderId: number) => req<BuyerConversationPayload>(
    `/mercado-libre/conversations/${orderId}`,
  ),
  buyerMessagesSend: (orderId: number, body: { text: string; attachmentId?: string }) => req<{ sent: boolean; message: BuyerMessage | null }>(
    `/mercado-libre/conversations/${orderId}/messages`,
    { method: 'POST', body: JSON.stringify(body) },
  ),
  buyerMessagesUploadAttachment: (orderId: number, file: File, onProgress?: (percent: number) => void) => (
    uploadBuyerAttachment(orderId, file, onProgress)
  ),
  buyerMessageAttachmentUrl: (orderId: number, attachmentId: string) => (
    `/mercado-libre/attachments/${orderId}/${encodeURIComponent(attachmentId)}`
  ),

  onProgress: (cb: (data: any) => void) => { progressHandler = cb; },
};

export default apiHttp;
