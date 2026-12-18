// Convención de envío: el Producto dice qué tipo de envío necesita y cada
// tienda dice con qué courier cumple ese tipo. El cliente solo ve el plazo;
// el courier lo decide Zentofact al despachar.
//
//   Producto.shipping_type   courier | express | null (se elige al despachar)
//   Tienda.shippingCouriers  { lima: <courier>, provincia: <courier> }
//
// express siempre es Envío propio (`nosotros`), también a provincia: no hay
// reparto que elegir. Solo los productos Courier consultan la zona.

export const PRODUCT_SHIPPING_TYPES = ['courier', 'express'];

/** Couriers que una tienda puede asignar a Lima o provincia (valores de STORE_CARRIERS). */
export const STORE_COURIER_OPTIONS = ['dinsides', 'shaloom', 'olva', 'marvisuar', 'nosotros'];

export const OWN_FLEET_CARRIER = 'nosotros';

export function productShippingType(value) {
  if (value === undefined) return undefined;
  if (value === null || String(value).trim() === '') return null;
  const type = String(value).trim().toLowerCase();
  if (!PRODUCT_SHIPPING_TYPES.includes(type)) {
    const error = new Error('shippingType debe ser courier, express o vacío.');
    error.status = 400;
    throw error;
  }
  return type;
}

function courierOrNull(value) {
  const courier = String(value || '').trim().toLowerCase();
  return STORE_COURIER_OPTIONS.includes(courier) ? courier : null;
}

/** Normaliza `settings.shippingCouriers` de una cuenta de tienda. */
export function storeShippingCouriers(raw) {
  const value = raw && typeof raw === 'object' ? raw : {};
  return { lima: courierOrNull(value.lima), provincia: courierOrNull(value.provincia) };
}

/** Valida el patch de couriers de una tienda; lanza con un mensaje para el operador. */
export function parseStoreShippingCouriers(input) {
  const value = input && typeof input === 'object' ? input : {};
  const out = {};
  for (const key of ['lima', 'provincia']) {
    const raw = value[key];
    if (raw === null || raw === undefined || String(raw).trim() === '') {
      out[key] = null;
      continue;
    }
    const courier = courierOrNull(raw);
    if (!courier) throw new Error(`Courier de ${key === 'lima' ? 'Lima' : 'provincia'} inválido.`);
    out[key] = courier;
  }
  return out;
}

function isProvince(shipping = {}) {
  const zone = String(shipping.zone || '').trim().toLowerCase();
  if (zone) return zone === 'provincia';
  const region = String(shipping.region || '').trim().toLowerCase();
  if (!region) return false;
  return /lima[ -]+provincias?/.test(region) || !/lima|callao/.test(region);
}

/**
 * Courier sugerido para despachar un pedido de tienda.
 * Devuelve `{ carrier, reason }`; `carrier` es null cuando no hay regla.
 *   reason: pickup | provincia | express | courier | mixed | untyped | no_rule
 */
export function suggestStoreCourier({ shipping = {}, items = [], couriers = {} } = {}) {
  const rules = storeShippingCouriers(couriers);
  const type = String(shipping?.type || '').trim().toLowerCase();
  if (type === 'recojo') return { carrier: null, reason: 'pickup' };
  // Express solo sale con nuestra movilidad, también fuera de Lima.
  const itemTypes = items.map((item) => String(item?.shippingType || '').trim().toLowerCase());
  if (itemTypes.length && itemTypes.every((value) => value === 'express')) {
    return { carrier: OWN_FLEET_CARRIER, reason: 'express' };
  }
  const hasCourier = itemTypes.includes('courier');
  if (!hasCourier) return { carrier: null, reason: 'untyped' };
  if (itemTypes.includes('express')) return { carrier: null, reason: 'mixed' };
  if (isProvince(shipping || {})) {
    return rules.provincia ? { carrier: rules.provincia, reason: 'provincia' } : { carrier: null, reason: 'no_rule' };
  }
  return rules.lima ? { carrier: rules.lima, reason: 'courier' } : { carrier: null, reason: 'no_rule' };
}

// Resuelve SKU anteriores cuando no hay producto vinculado ni SKU exacto.
export const SHIPPING_ALIAS_JOIN = `left join lateral (
    select alias.main_sku, alias.image_url, alias.shipping_type
    from products alias
    where oi.product_id is null
      and psku_exact.id is null
      and nullif(trim(coalesce(nullif(oi.main_sku, ''), oi.sku, '')), '') is not null
      and exists (
        select 1
        from jsonb_array_elements_text(coalesce(alias.attributes->'excel_codes', '[]'::jsonb)) excel_code
        where upper(trim(excel_code)) = upper(trim(coalesce(nullif(oi.main_sku, ''), oi.sku)))
      )
    order by alias.id
    limit 1
  ) psku_alias on true`;

// El tipo del producto vinculado manda incluso si está vacío. Solo se busca por SKU cuando falta el vínculo.
export const ITEM_SHIPPING_TYPE_SQL = `case when oi.product_id is not null then p.shipping_type
  else coalesce(psku_exact.shipping_type, psku_alias.shipping_type) end`;
