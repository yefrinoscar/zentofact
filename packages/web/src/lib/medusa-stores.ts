import type { StoreShippingCouriers } from './product-shipping';

// Tiendas Medusa (Empresas → Canales): tipos del API y textos de la sección.

export type IssuanceMode = 'on_request' | 'always';
export type CreditNotePolicy = 'auto' | 'manual';
export type StockSyncMode = 'paused' | 'on';

export type MedusaLocation = { id: string; name: string };
export type MedusaCapabilities = { orderDocuments: boolean; orderConfirm: boolean };

export type MedusaProbe = {
  backendUrl: string;
  storeName: string;
  defaultLocationId: string | null;
  locations: MedusaLocation[];
  capabilities: MedusaCapabilities;
};

export type MedusaDeliveryError = {
  type: string;
  orderNumber: string | null;
  status: string;
  statusCode: number | null;
  error: string | null;
  attempts: number;
  at: string | null;
};

export type MedusaStore = {
  id: number;
  storeName: string;
  backendUrl: string;
  active: boolean;
  connected: boolean;
  keyHint: string | null;
  endpoint: { active: boolean; disabledReason: string | null } | null;
  issuanceMode: IssuanceMode;
  creditNoteOnCancel: CreditNotePolicy;
  shippingCouriers?: StoreShippingCouriers;
  stockSync: StockSyncMode;
  stockLocationId: string | null;
  stockLocationName: string | null;
  capabilities: MedusaCapabilities;
  createdAt: string | null;
  sync: {
    lastPollAt: string | null;
    lastSuccessAt: string | null;
    lastError: string | null;
    lastErrorAt: string | null;
    lastStockPushAt: string | null;
    lastReconcileAt: string | null;
    stockError: string | null;
  };
  deliveryErrors: MedusaDeliveryError[];
};

export type MedusaStoresResponse = { pollingEnabled: boolean; stores: MedusaStore[] };

export type MedusaConnectInput = {
  backendUrl: string;
  apiKey: string;
  stockLocationId?: string | null;
  issuanceMode?: IssuanceMode;
  creditNoteOnCancel?: CreditNotePolicy;
};

export type MedusaStorePatch = {
  issuanceMode?: IssuanceMode;
  shippingCouriers?: StoreShippingCouriers;
  creditNoteOnCancel?: CreditNotePolicy;
  stockSync?: StockSyncMode;
  stockLocationId?: string | null;
  apiKey?: string;
  backendUrl?: string;
};

export type MedusaStockPreviewRow = {
  sku: string;
  zentofact: number;
  foreignReserved: number;
  medusaReserved: number;
  currentStocked: number | null;
  targetStocked: number;
};

export type MedusaStockPreview = {
  locationId: string | null;
  locationName: string | null;
  scanned: number;
  matched: number;
  differences: number;
  rows: MedusaStockPreviewRow[];
};

export const ISSUANCE_LABEL: Record<IssuanceMode, string> = {
  on_request: 'A pedido (se emite desde Pedidos)',
  always: 'Siempre (al recibir un pedido pagado)',
};

const EVENT_LABEL: Record<string, string> = {
  'order.confirmed': 'Confirmación',
  'order.ready': 'Preparado',
  'order.shipped': 'Envío',
  'order.delivered': 'Entrega',
  'document.accepted': 'Comprobante',
  'document.voided': 'Anulación',
  'order.sync': 'Reenvío del despacho',
};

export function formatDateTime(value: string | null) {
  return value ? new Date(value).toLocaleString('es-PE', { dateStyle: 'short', timeStyle: 'short' }) : '—';
}

/** Estado corto de la tienda para la fila. */
export function storeStatus(store: Pick<MedusaStore, 'active' | 'connected' | 'endpoint'>): { ok: boolean; label: string } {
  if (!store.active) return { ok: false, label: 'Desconectada' };
  if (!store.connected) return { ok: false, label: store.endpoint ? 'Clave rechazada' : 'Sin clave' };
  return { ok: true, label: 'Conectada' };
}

/** Línea de lectura de pedidos. */
export function syncSummary(store: Pick<MedusaStore, 'sync'>, pollingEnabled: boolean) {
  if (!pollingEnabled) return 'Lectura de pedidos pausada en Configuración del sistema (Tiendas Medusa).';
  const { lastSuccessAt, lastPollAt, lastError } = store.sync;
  if (lastError) return `Última lectura con error: ${lastError}`;
  if (lastSuccessAt) return `Pedidos leídos ${formatDateTime(lastSuccessAt)}`;
  if (lastPollAt) return `Última lectura ${formatDateTime(lastPollAt)}`;
  return 'Todavía no se leyeron pedidos.';
}

/** Línea de stock. */
export function stockSummary(store: Pick<MedusaStore, 'stockSync' | 'stockLocationName' | 'sync'>) {
  if (store.stockSync !== 'on') return 'Stock en pausa: la tienda conserva su stock.';
  if (store.sync.stockError) return `Stock con error: ${store.sync.stockError}`;
  const place = store.stockLocationName ? ` en ${store.stockLocationName}` : '';
  return store.sync.lastStockPushAt
    ? `Stock enviado${place} ${formatDateTime(store.sync.lastStockPushAt)}`
    : `Stock activo${place}; se envía en la próxima vuelta.`;
}

export function deliveryErrorText(error: MedusaDeliveryError) {
  const what = EVENT_LABEL[error.type] || error.type;
  const order = error.orderNumber ? ` ${error.orderNumber}` : '';
  const reason = error.error || (error.statusCode ? `HTTP ${error.statusCode}` : 'sin respuesta');
  const state = error.status === 'failed' ? 'falló' : error.status === 'disabled' ? 'detenido' : `reintento ${error.attempts}`;
  return `${what}${order}: ${reason} (${state})`;
}

export function capabilitiesText(capabilities: MedusaCapabilities) {
  const parts = ['pedidos', 'despacho', 'stock'];
  if (capabilities.orderDocuments) parts.push('comprobantes');
  if (capabilities.orderConfirm) parts.push('confirmación');
  return parts.join(', ');
}

/** Diferencia (objetivo − actual) para la tabla de «Comparar stock». */
export function stockDelta(row: Pick<MedusaStockPreviewRow, 'currentStocked' | 'targetStocked'>) {
  return row.targetStocked - (row.currentStocked ?? 0);
}

/**
 * Almacén al cambiar la clave o volver a conectar: se conserva el de la
 * tienda si sigue existiendo; si no había (o ya no existe) hay que elegir uno,
 * salvo que la tienda tenga uno solo.
 */
export function changeKeyLocation(
  current: string | null,
  locations: MedusaLocation[] | null,
  picked: string | null,
): { needsLocation: boolean; selectedLocation: string | null } {
  if (!locations) return { needsLocation: false, selectedLocation: current };
  const needsLocation = !current || !locations.some((location) => location.id === current);
  if (!needsLocation) return { needsLocation, selectedLocation: current };
  if (picked && locations.some((location) => location.id === picked)) return { needsLocation, selectedLocation: picked };
  return { needsLocation, selectedLocation: locations.length === 1 ? locations[0].id : null };
}
