// Tipo de envío Zentofact → metadata de los productos de una tienda Medusa.
// La tienda cobra el envío a Lima según `product.metadata.shipping_type`
// (LIMBO: S/ 10 si todo el carrito es courier, si no S/ 20). Un producto de
// Medusa se cruza con Zentofact por el SKU de sus variantes (= main_sku).
//
// Corre en la vuelta de stock (medusa/stock.js, cada 30 s) cuando algún
// producto de Zentofact cambió desde la última copia, y cada 15 min.

const PAGE = 100;
const PRODUCT_FIELDS = 'id,metadata,variants.sku';
export const SHIPPING_TYPE_METADATA_KEY = 'shipping_type';

function normalizedType(value) {
  const type = String(value ?? '').trim().toLowerCase();
  return type === 'courier' || type === 'express' ? type : null;
}

/**
 * Tipo que le toca a un producto de Medusa según los productos de Zentofact de
 * sus variantes. `undefined` = ninguna variante está en Zentofact (no se toca).
 * Si las variantes no coinciden en el tipo, queda vacío: la tienda cobra la
 * tarifa normal.
 */
export function desiredShippingType(product, typeBySku) {
  const types = (product?.variants || [])
    .map((variant) => String(variant?.sku || '').trim())
    .filter((sku) => sku && typeBySku.has(sku))
    .map((sku) => typeBySku.get(sku));
  if (!types.length) return undefined;
  return types.every((type) => type === types[0]) ? types[0] : null;
}

/** Metadata a escribir, o null si ya está bien. Conserva las demás claves. */
export function shippingTypeMetadata(product, typeBySku) {
  const desired = desiredShippingType(product, typeBySku);
  if (desired === undefined) return null;
  const metadata = product?.metadata && typeof product.metadata === 'object' ? product.metadata : {};
  if (normalizedType(metadata[SHIPPING_TYPE_METADATA_KEY]) === desired) return null;
  return { ...metadata, [SHIPPING_TYPE_METADATA_KEY]: desired ?? '' };
}

async function zentofactShippingTypes(db, skus) {
  if (!skus.length) return new Map();
  const rows = (await db.query(
    `select main_sku, shipping_type from products
     where main_sku = any($1::text[]) and status <> 'archived'`,
    [skus],
  )).rows;
  return new Map(rows.map((row) => [row.main_sku, normalizedType(row.shipping_type)]));
}

/**
 * ¿Toca copiar? Si cambió algún producto de Zentofact desde la última copia, o
 * si pasó `maxAgeMs` (productos nuevos creados en la tienda con un SKU conocido).
 */
export async function shippingTypesDue(db, accountId, { now = new Date(), maxAgeMs = 15 * 60_000 } = {}) {
  const row = (await db.query(
    `select s.last_shipping_type_sync_at as synced_at,
       (select max(updated_at) from products) as changed_at
     from (select 1) one
     left join medusa_sync_state s on s.channel_account_id=$1`,
    [accountId],
  )).rows[0];
  if (!row?.synced_at) return true;
  if (now.getTime() - new Date(row.synced_at).getTime() >= maxAgeMs) return true;
  return Boolean(row.changed_at && new Date(row.changed_at) > new Date(row.synced_at));
}

/** Recorre los productos de la tienda y corrige `metadata.shipping_type`. */
export async function syncMedusaShippingTypes(db, connection) {
  let scanned = 0;
  let updated = 0;
  for (let offset = 0; ; offset += PAGE) {
    const data = await connection.client.listProducts({ fields: PRODUCT_FIELDS, order: 'id', limit: PAGE, offset });
    const products = data.products || [];
    scanned += products.length;
    const skus = [...new Set(products.flatMap((product) => (product.variants || [])
      .map((variant) => String(variant?.sku || '').trim())
      .filter(Boolean)))];
    const typeBySku = await zentofactShippingTypes(db, skus);
    for (const product of products) {
      const metadata = shippingTypeMetadata(product, typeBySku);
      if (!metadata) continue;
      await connection.client.updateProduct(product.id, { metadata });
      updated += 1;
    }
    if (products.length < PAGE) break;
  }
  return { scanned, updated };
}
