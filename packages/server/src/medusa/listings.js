// Publicaciones de una Tienda Medusa en Zentofact (pestaña «Publicaciones» del
// producto). Cada variante de la tienda con SKU es una fila de product_listings
// con channel_code='medusa':
//   company_id = empresa de la tienda, channel_account_id = la tienda,
//   seller_sku = SKU de la variante, shop_sku = id de la variante,
//   external_product_id = id del producto de Medusa.
// La variante se asocia al producto de Zentofact por una publicación ya
// existente (la asociación manual manda) o, si no hay, por products.main_sku.
// Una publicación desasociada (status 'unlinked') no se vuelve a asociar sola.
//
// Corre cada 10 min por tienda (worker «medusa-publicaciones») y con
// «Actualizar publicaciones» (POST /catalog/refresh-listing-snapshots).
// Desde Zentofact se puede pasar el producto a borrador o publicarlo.

import { disableMedusaEndpoint, listActiveMedusaAccountIds, loadMedusaConnection } from './accounts.js';
import { MedusaApiError } from './client.js';
import { withAdvisoryLock } from './lock.js';

export const MEDUSA_CHANNEL_CODE = 'medusa';
export const LISTINGS_SYNC_EVERY_MS = 10 * 60_000;
export const LISTINGS_LOOP_EVERY_MS = 60_000;
export const SOLD_OUT_DRAFT_KEY = 'sold_out_draft';
const PAGE = 100;
const SKU_CHUNK = 100;
const PRODUCT_FIELDS = [
  'id', 'title', 'handle', 'status', 'thumbnail', 'metadata',
  'variants.id', 'variants.sku', 'variants.title',
  'variants.prices.amount', 'variants.prices.currency_code',
].join(',');
const INVENTORY_FIELDS = 'id,sku,*location_levels';
const STOREFRONT_PREFIXES = new Set(['app', 'api', 'admin']);

let corePromise;
function loadCore() {
  corePromise ||= import('@zentofact/core');
  return corePromise;
}

function cleanSku(value) {
  return String(value ?? '').trim();
}

/**
 * URL pública de la tienda. Usa settings.storefrontUrl si existe; si no, la
 * deriva del backend quitando un primer label app./api./admin.
 * (https://app.limbo.pe → https://limbo.pe). null si no se puede.
 */
export function medusaStorefrontUrl({ storefrontUrl, backendUrl } = {}) {
  if (storefrontUrl) {
    try {
      const url = new URL(String(storefrontUrl).trim());
      if (url.protocol === 'https:' || url.protocol === 'http:') {
        return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
      }
    } catch { /* se intenta con el backend */ }
  }
  if (!backendUrl) return null;
  try {
    const url = new URL(String(backendUrl).trim());
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    const labels = url.hostname.split('.');
    const isIp = /^\d+(\.\d+){3}$/.test(url.hostname) || url.hostname.includes(':');
    if (!isIp && labels.length > 2 && STOREFRONT_PREFIXES.has(labels[0].toLowerCase())) labels.shift();
    return `${url.protocol}//${labels.join('.')}${url.port ? `:${url.port}` : ''}`;
  } catch {
    return null;
  }
}

/** URL del producto en la tienda: <storefront>/producto/<handle>. */
export function medusaProductUrl(storefrontUrl, handle) {
  const slug = String(handle ?? '').trim();
  if (!storefrontUrl || !slug) return null;
  return `${storefrontUrl}/producto/${encodeURIComponent(slug)}`;
}

/** Precio de la variante en soles (Medusa v2 guarda montos en unidades mayores). */
export function medusaVariantPrice(variant) {
  const prices = (variant?.prices || []).filter((price) => String(price?.currency_code || '').toLowerCase() === 'pen');
  const plain = prices.find((price) => price?.min_quantity == null && price?.max_quantity == null) || prices[0];
  const amount = Number(plain?.amount);
  return plain && Number.isFinite(amount) ? amount : null;
}

/** Disponible en el almacén elegido (stocked − reserved). null si no se sabe. */
export function medusaAvailableAtLocation(item, locationId) {
  if (!item || !locationId) return null;
  const level = (item.location_levels || []).find((entry) => entry.location_id === locationId);
  if (!level) return null;
  const stocked = Number(level.stocked_quantity) || 0;
  const reserved = Number(level.reserved_quantity) || 0;
  return Math.max(0, stocked - reserved);
}

/** Metadata de la publicación según el estado del producto en la tienda. */
export function medusaListingMetadata({ productStatus, quantity = null, soldOutDraft = false, storeName = null, price = null, url = null, handle = null }) {
  const isPublished = productStatus === 'published';
  const metadata = {
    source: 'medusa',
    storeName: storeName || null,
    isPublished,
    isSellable: isPublished && (quantity == null || Number(quantity) > 0),
    status: productStatus || null,
    marketplaceStatus: productStatus || null,
    soldOutDraft: soldOutDraft === true,
    handle: handle || null,
  };
  if (price != null) metadata.price = price;
  if (url) metadata.url = url;
  return metadata;
}

/**
 * Filas de publicación (una por variante con SKU) de un producto de Medusa.
 * Pura. quantityBySku: SKU → disponible en el almacén (o null).
 */
export function medusaListingRows(product, { storeName = null, storefrontUrl = null, quantityBySku = new Map() } = {}) {
  const variants = Array.isArray(product?.variants) ? product.variants : [];
  const productStatus = product?.status || null;
  const soldOutDraft = product?.metadata?.[SOLD_OUT_DRAFT_KEY] === true;
  const url = medusaProductUrl(storefrontUrl, product?.handle);
  const baseTitle = String(product?.title || '').trim();
  const rows = [];
  for (const variant of variants) {
    const sellerSku = cleanSku(variant?.sku);
    if (!sellerSku) continue;
    const quantity = quantityBySku.has(sellerSku) ? quantityBySku.get(sellerSku) : null;
    const variantTitle = String(variant?.title || '').trim();
    const title = variants.length > 1 && variantTitle
      ? `${baseTitle || sellerSku} · ${variantTitle}`
      : (baseTitle || sellerSku);
    rows.push({
      sellerSku,
      shopSku: variant?.id || null,
      externalProductId: product?.id || null,
      title,
      status: productStatus === 'published' ? 'active' : 'inactive',
      marketplaceQuantity: quantity == null ? null : Number(quantity),
      imageUrl: product?.thumbnail || null,
      metadata: medusaListingMetadata({
        productStatus,
        quantity,
        soldOutDraft,
        storeName,
        price: medusaVariantPrice(variant),
        url,
        handle: product?.handle,
      }),
    });
  }
  return rows;
}

/** Cuerpo de POST /admin/products/:id para el switch de publicación. */
export function medusaPublicationBody(visible, currentMetadata = {}) {
  const metadata = currentMetadata && typeof currentMetadata === 'object' && !Array.isArray(currentMetadata)
    ? currentMetadata
    : {};
  // Se borra sold_out_draft (cadena vacía) para que la tienda no vuelva a
  // publicar sola un borrador manual ni despublique uno publicado a mano.
  return { status: visible ? 'published' : 'draft', metadata: { ...metadata, [SOLD_OUT_DRAFT_KEY]: '' } };
}

/** Metadata de las publicaciones tras el switch (se mezcla con la existente). */
export function medusaPublicationListingPatch(visible) {
  const status = visible ? 'published' : 'draft';
  return { isPublished: visible, status, marketplaceStatus: status, soldOutDraft: false, sellabilityReason: visible ? null : 'not_published' };
}

function storeContext(connection) {
  return {
    storeName: connection.settings?.storeName || connection.row?.display_name || null,
    storefrontUrl: medusaStorefrontUrl({
      storefrontUrl: connection.row?.settings?.storefrontUrl,
      backendUrl: connection.endpoint?.url || connection.settings?.backendUrl,
    }),
  };
}

async function quantitiesBySku(connection, skus) {
  const locationId = connection.settings?.stockLocationId;
  const result = new Map();
  if (!locationId || !skus.length) return result;
  for (let start = 0; start < skus.length; start += SKU_CHUNK) {
    const chunk = skus.slice(start, start + SKU_CHUNK);
    const data = await connection.client.listInventoryItems({ sku: chunk, fields: INVENTORY_FIELDS, limit: SKU_CHUNK });
    for (const item of data.inventory_items || []) {
      const sku = cleanSku(item.sku);
      if (sku && !result.has(sku)) result.set(sku, medusaAvailableAtLocation(item, locationId));
    }
  }
  return result;
}

/** Todas las variantes con SKU de la tienda, como filas de publicación. */
export async function listMedusaStoreVariants(connection) {
  const products = [];
  for (let offset = 0; ; offset += PAGE) {
    const data = await connection.client.listProducts({ fields: PRODUCT_FIELDS, order: 'id', limit: PAGE, offset });
    const page = data.products || [];
    products.push(...page);
    if (page.length < PAGE) break;
  }
  const skus = [...new Set(products.flatMap((product) => (product.variants || []).map((variant) => cleanSku(variant?.sku)).filter(Boolean)))];
  const quantityBySku = await quantitiesBySku(connection, skus);
  const context = storeContext(connection);
  const seen = new Set();
  const rows = [];
  for (const product of products) {
    for (const row of medusaListingRows(product, { ...context, quantityBySku })) {
      // Un SKU repetido en la tienda: vale la primera variante.
      if (seen.has(row.sellerSku)) continue;
      seen.add(row.sellerSku);
      rows.push(row);
    }
  }
  return rows;
}

/**
 * Crea/actualiza las publicaciones `medusa` de una tienda. Devuelve un resumen.
 * No toca filas desasociadas ni filas de la misma empresa y SKU que
 * pertenecen a otra tienda.
 */
export async function syncMedusaListings(db, connection, { rows } = {}) {
  const accountId = Number(connection.account.id);
  const companyId = Number(connection.account.companyId ?? connection.row?.company_id);
  const variants = rows || await listMedusaStoreVariants(connection);
  const summary = { scanned: variants.length, created: 0, updated: 0, unmatched: 0, unlinked: 0, conflicts: 0, deactivated: 0 };
  for (let start = 0; start < variants.length; start += 500) {
    const chunk = variants.slice(start, start + 500);
    const skus = chunk.map((row) => row.sellerSku);
    const existing = new Map((await db.query(
      `select id, product_id, status, channel_account_id, seller_sku from product_listings
       where channel_code='medusa' and company_id=$1 and seller_sku = any($2::text[])`,
      [companyId, skus],
    )).rows.map((row) => [row.seller_sku, row]));
    const products = new Map((await db.query(
      `select distinct on (main_sku) id, main_sku from products
       where main_sku = any($1::text[]) and status <> 'archived' order by main_sku, id`,
      [skus],
    )).rows.map((row) => [row.main_sku, Number(row.id)]));
    for (const row of chunk) {
      const current = existing.get(row.sellerSku);
      if (current && current.channel_account_id != null && Number(current.channel_account_id) !== accountId) {
        summary.conflicts += 1;
        continue;
      }
      if (current?.status === 'unlinked') {
        summary.unlinked += 1;
        continue;
      }
      const values = [
        row.shopSku, row.externalProductId, row.title, row.status,
        row.marketplaceQuantity, JSON.stringify(row.metadata),
      ];
      if (current) {
        await db.query(
          `update product_listings set channel_account_id=$1, shop_sku=$2, external_product_id=$3, title=$4,
             status=$5, marketplace_quantity=$6, marketplace_synced_at=now(),
             metadata=coalesce(metadata, '{}'::jsonb) || $7::jsonb, updated_at=now()
           where id=$8 and status <> 'unlinked'`,
          [accountId, ...values, current.id],
        );
        summary.updated += 1;
        continue;
      }
      const productId = products.get(row.sellerSku);
      if (!productId) {
        summary.unmatched += 1;
        continue;
      }
      const inserted = await db.query(
        `insert into product_listings (
           product_id, channel_code, company_id, channel_account_id, seller_sku, shop_sku,
           external_product_id, title, status, marketplace_quantity, marketplace_synced_at, metadata
         ) values ($1, 'medusa', $2, $3, $4, $5, $6, $7, $8, $9, now(), $10)
         on conflict (channel_code, company_id, seller_sku) do nothing`,
        [productId, companyId, accountId, row.sellerSku, ...values],
      );
      if (inserted.rowCount) summary.created += 1;
    }
  }
  // Variantes que ya no están en la tienda: quedan inactivas (no se borran).
  const deactivated = await db.query(
    `update product_listings set status='inactive',
       metadata=coalesce(metadata, '{}'::jsonb) || $3::jsonb, marketplace_synced_at=now(), updated_at=now()
     where channel_code='medusa' and channel_account_id=$1 and status <> 'unlinked'
       and not (seller_sku = any($2::text[]))
       and (status <> 'inactive' or coalesce(metadata->>'isPublished', 'false') <> 'false'
         or coalesce(metadata->>'marketplaceStatus', '') <> 'not_found')`,
    [accountId, variants.map((row) => row.sellerSku), JSON.stringify({
      isPublished: false,
      isSellable: false,
      marketplaceStatus: 'not_found',
      sellabilityReason: 'not_returned_by_medusa',
    })],
  );
  summary.deactivated = deactivated.rowCount || 0;
  return summary;
}

async function listingsSyncDue(db, accountId, now, maxAgeMs) {
  const row = (await db.query(
    'select last_listings_sync_at from medusa_sync_state where channel_account_id=$1',
    [accountId],
  )).rows[0];
  if (!row?.last_listings_sync_at) return true;
  return now.getTime() - new Date(row.last_listings_sync_at).getTime() >= maxAgeMs;
}

/** Una vuelta de publicaciones de una tienda (cada 10 min o forzada). */
export async function syncMedusaListingsAccount(db, accountId, { now = new Date(), force = false, env, fetchImpl } = {}) {
  const outcome = await withAdvisoryLock(db, `medusa-listings:${accountId}`, async () => {
    if (!force && !(await listingsSyncDue(db, accountId, now, LISTINGS_SYNC_EVERY_MS))) return { skipped: 'al día' };
    const connection = await loadMedusaConnection(db, accountId, { env, fetchImpl });
    if (!connection) return { skipped: 'tienda no conectada' };
    try {
      const result = await syncMedusaListings(db, connection);
      await db.query(
        `insert into medusa_sync_state (channel_account_id, last_listings_sync_at) values ($1, $2)
         on conflict (channel_account_id) do update set last_listings_sync_at=excluded.last_listings_sync_at, updated_at=now()`,
        [accountId, now],
      );
      return result;
    } catch (error) {
      if (error instanceof MedusaApiError && (error.status === 401 || error.status === 403)) {
        await disableMedusaEndpoint(db, connection.endpoint.id, error.message);
      }
      console.error('[medusa:publicaciones]', accountId, error?.message || error);
      return { error: String(error?.message || error) };
    }
  });
  return outcome.skipped ? { skipped: 'en curso' } : outcome.result;
}

export async function processMedusaListings({ db, env, fetchImpl, now, force = false } = {}) {
  const pool = db || (await loadCore()).pool;
  const results = {};
  for (const accountId of await listActiveMedusaAccountIds(pool)) {
    try {
      results[accountId] = await syncMedusaListingsAccount(pool, accountId, { env, fetchImpl, now, force });
    } catch (error) {
      console.error('[medusa:publicaciones]', accountId, error?.message || error);
      results[accountId] = { error: String(error?.message || error) };
    }
  }
  return results;
}

/** Resumen para «Actualizar publicaciones» (refreshMarketplaceListingSnapshots). */
export async function refreshMedusaListingSnapshots(input = {}, db, dependencies = {}) {
  const pool = db || (await loadCore()).pool;
  const results = await processMedusaListings({ db: pool, force: true, env: dependencies.env, fetchImpl: dependencies.fetchImpl });
  const summary = { requested: 0, refreshed: 0, missing: [], errors: [], stores: results };
  for (const [accountId, result] of Object.entries(results)) {
    if (result?.error) {
      summary.errors.push({ channelAccountId: Number(accountId), message: result.error });
      continue;
    }
    if (result?.skipped) continue;
    summary.requested += Number(result.scanned || 0);
    summary.refreshed += Number(result.created || 0) + Number(result.updated || 0);
  }
  return summary;
}

class PublicationError extends Error {
  constructor(message, status = 400, code) {
    super(message);
    this.status = status;
    if (code) this.code = code;
  }
}

/**
 * Switch de publicación de una publicación `medusa`: pasa el producto de la
 * tienda a borrador o lo publica (y borra sold_out_draft), y deja en el mismo
 * estado todas las publicaciones de ese producto en Zentofact.
 */
export async function setMedusaProductPublication(db, listing, visible, { env, fetchImpl } = {}) {
  if (!listing.channel_account_id) {
    throw new PublicationError('La publicación no tiene una tienda Medusa asociada. Actualiza las publicaciones.', 400);
  }
  if (!listing.external_product_id) {
    throw new PublicationError('La publicación no tiene el producto de la tienda. Actualiza las publicaciones.', 400);
  }
  const connection = await loadMedusaConnection(db, Number(listing.channel_account_id), { env, fetchImpl });
  if (!connection) throw new PublicationError('La tienda Medusa no está conectada.', 409, 'medusa_store_disconnected');
  const productId = listing.external_product_id;
  try {
    const product = await connection.client.getProduct(productId, 'id,status,metadata');
    if (!product) throw new PublicationError('El producto ya no existe en la tienda.', 404);
    await connection.client.updateProduct(productId, medusaPublicationBody(visible, product.metadata));
  } catch (error) {
    if (error instanceof PublicationError) throw error;
    if (error instanceof MedusaApiError) {
      if (error.status === 401 || error.status === 403) await disableMedusaEndpoint(db, connection.endpoint.id, error.message);
      if (error.status === 404) throw new PublicationError('El producto ya no existe en la tienda.', 404);
      throw new PublicationError(`La tienda no aceptó el cambio: ${error.message}`, 502);
    }
    throw error;
  }
  const updated = await db.query(
    `update product_listings set status=$3,
       metadata=coalesce(metadata, '{}'::jsonb) || $4::jsonb
         || jsonb_build_object('isSellable', $5::boolean and coalesce(marketplace_quantity, 1) > 0),
       marketplace_synced_at=now(), updated_at=now()
     where channel_code='medusa' and channel_account_id=$1 and external_product_id=$2 and status <> 'unlinked'
     returning id`,
    [
      Number(listing.channel_account_id),
      productId,
      visible ? 'active' : 'inactive',
      JSON.stringify(medusaPublicationListingPatch(visible)),
      visible,
    ],
  );
  return {
    queued: false,
    applied: true,
    status: visible ? 'published' : 'draft',
    listingIds: updated.rows.map((row) => Number(row.id)).sort((a, b) => a - b),
  };
}
