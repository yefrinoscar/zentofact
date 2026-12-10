// Cliente del Admin API de Medusa v2 autenticado con una clave API secreta
// (`Authorization: Basic <sk_…>`). Nunca registra el header ni la clave.
// Sin redirecciones (redirect: 'manual'): una 3xx es un error, así una tienda
// no puede desviar la clave a otro host.

import { assertResolvesPublic } from '../integration/url-guard.js';

export const DEFAULT_TIMEOUT_MS = 15_000;

export class MedusaApiError extends Error {
  constructor({ status = null, type = null, message, retryable = false, path = null }) {
    super(message);
    this.name = 'MedusaApiError';
    this.status = status;
    this.type = type;
    this.retryable = retryable;
    this.path = path;
  }
}

/** Errores de red, timeout, 5xx, 409 y 429 se reintentan; 4xx no. */
export function isRetryableStatus(status) {
  return status == null || status >= 500 || status === 409 || status === 429 || status === 408;
}

/**
 * Serializa query params al formato que entiende Medusa (qs): objetos como
 * `a[$gte]=v`, arrays como `a[]=v`.
 */
export function encodeQuery(params = {}) {
  const search = new URLSearchParams();
  const add = (key, value) => {
    if (value === undefined || value === null) return;
    if (Array.isArray(value)) {
      for (const entry of value) add(`${key}[]`, entry);
      return;
    }
    if (typeof value === 'object' && !(value instanceof Date)) {
      for (const [inner, entry] of Object.entries(value)) add(`${key}[${inner}]`, entry);
      return;
    }
    search.append(key, value instanceof Date ? value.toISOString() : String(value));
  };
  for (const [key, value] of Object.entries(params)) add(key, value);
  const text = search.toString();
  return text ? `?${text}` : '';
}

function safeMessage(value) {
  return String(value || '').replace(/sk_[A-Za-z0-9_-]+/g, 'sk_…').slice(0, 500);
}

export function createMedusaClient({
  baseUrl,
  apiKey,
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  env = process.env,
  lookup,
} = {}) {
  const base = String(baseUrl || '').replace(/\/+$/, '');
  if (!base) throw new MedusaApiError({ message: 'Falta la URL del backend.' });
  if (!String(apiKey || '').startsWith('sk_')) throw new MedusaApiError({ status: 401, message: 'Falta la clave secreta de la tienda.' });
  const authorization = `Basic ${apiKey}`;
  let hostChecked = null;

  async function request(method, path, { query, body } = {}) {
    // Re-verifica DNS antes de la primera llamada de este cliente (live).
    hostChecked ||= assertResolvesPublic(new URL(base), { env, label: 'La URL del backend', ...(lookup ? { lookup } : {}) });
    try {
      await hostChecked;
    } catch (error) {
      throw new MedusaApiError({ message: error.message, retryable: false, path });
    }
    const target = `${base}${path}${encodeQuery(query)}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response;
    try {
      response = await fetchImpl(target, {
        method,
        headers: {
          authorization,
          accept: 'application/json',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          'user-agent': 'Zentofact-Medusa/1',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'manual',
        signal: controller.signal,
      });
    } catch (error) {
      const message = error?.name === 'AbortError'
        ? `La tienda no respondió en ${Math.round(timeoutMs / 1000)} s.`
        : `No se pudo conectar con la tienda (${safeMessage(error?.cause?.code || error?.message)}).`;
      throw new MedusaApiError({ message, retryable: true, path });
    } finally {
      clearTimeout(timer);
    }
    const text = await response.text().catch(() => '');
    let data = null;
    if (text) {
      try { data = JSON.parse(text); } catch { data = null; }
    }
    if (response.status >= 300 && response.status < 400) {
      throw new MedusaApiError({
        status: response.status,
        message: `La tienda respondió una redirección (${response.status}). Revisa la URL del backend.`,
        path,
      });
    }
    if (!response.ok) {
      const message = response.status === 401
        ? 'La tienda rechazó la clave secreta (401).'
        : response.status === 403
          ? 'La tienda negó el acceso a la clave (403). Revisa que el flag RBAC de Medusa esté apagado.'
          : safeMessage(data?.message || `HTTP ${response.status}`);
      throw new MedusaApiError({
        status: response.status,
        type: data?.type || null,
        message,
        retryable: isRetryableStatus(response.status),
        path,
      });
    }
    return data ?? {};
  }

  const enc = encodeURIComponent;

  return {
    baseUrl: base,
    request,
    async getStore() {
      const data = await request('GET', '/admin/stores', { query: { limit: 1, fields: 'id,name,default_location_id' } });
      return data.stores?.[0] || null;
    },
    async listStockLocations() {
      const data = await request('GET', '/admin/stock-locations', { query: { limit: 100, fields: 'id,name' } });
      return (data.stock_locations || []).map((location) => ({ id: location.id, name: location.name || location.id }));
    },
    /** null cuando la tienda no expone /admin/integrations/capabilities (404). */
    async getCapabilities() {
      try {
        return await request('GET', '/admin/integrations/capabilities');
      } catch (error) {
        if (error instanceof MedusaApiError && error.status === 404) return null;
        throw error;
      }
    },
    listOrders(query) {
      return request('GET', '/admin/orders', { query });
    },
    async getOrder(id, fields) {
      return (await request('GET', `/admin/orders/${enc(id)}`, { query: fields ? { fields } : undefined })).order;
    },
    async getShippingOption(id) {
      return (await request('GET', `/admin/shipping-options/${enc(id)}`, {
        query: { fields: 'id,name,shipping_profile_id,service_zone.fulfillment_set.type' },
      })).shipping_option;
    },
    createFulfillment(orderId, body) {
      return request('POST', `/admin/orders/${enc(orderId)}/fulfillments`, { body });
    },
    createShipment(orderId, fulfillmentId, body) {
      return request('POST', `/admin/orders/${enc(orderId)}/fulfillments/${enc(fulfillmentId)}/shipments`, { body });
    },
    markDelivered(orderId, fulfillmentId) {
      return request('POST', `/admin/orders/${enc(orderId)}/fulfillments/${enc(fulfillmentId)}/mark-as-delivered`, { body: {} });
    },
    updateOrder(orderId, body) {
      return request('POST', `/admin/orders/${enc(orderId)}`, { body });
    },
    confirmOrder(orderId) {
      return request('POST', `/admin/orders/${enc(orderId)}/confirm`, { body: {} });
    },
    putOrderDocument(orderId, externalId, body) {
      return request('PUT', `/admin/orders/${enc(orderId)}/documents/${enc(externalId)}`, { body });
    },
    listInventoryItems(query) {
      return request('GET', '/admin/inventory-items', { query });
    },
    listProducts(query) {
      return request('GET', '/admin/products', { query });
    },
    async getProduct(id, fields) {
      return (await request('GET', `/admin/products/${enc(id)}`, { query: fields ? { fields } : undefined })).product;
    },
    updateProduct(id, body) {
      return request('POST', `/admin/products/${enc(id)}`, { body });
    },
    listReservations(query) {
      return request('GET', '/admin/reservations', { query });
    },
    batchLocationLevels(body) {
      return request('POST', '/admin/inventory-items/location-levels/batch', { body });
    },
  };
}
