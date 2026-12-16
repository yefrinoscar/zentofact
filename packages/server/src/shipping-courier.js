// Convención de envío: el Producto dice qué tipo de envío necesita y cada
// tienda dice con qué courier cumple ese tipo. El cliente solo ve el plazo;
// el courier lo decide Zentofact al despachar.
//
//   Producto.shipping_type   courier | express | null (se elige al despachar)
//   Tienda.shippingCouriers  { lima: <courier>, provincia: <courier> }
//
// express siempre es Envío propio (`nosotros`), también a provincia: no hay
// reparto que elegir. El resto sale a provincia con el courier de provincia.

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
  return !/lima|callao/.test(region);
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
  if (isProvince(shipping || {})) {
    return rules.provincia ? { carrier: rules.provincia, reason: 'provincia' } : { carrier: null, reason: 'no_rule' };
  }
  const types = new Set(
    items
      .map((item) => String(item?.shippingType || '').trim().toLowerCase())
      .filter((value) => PRODUCT_SHIPPING_TYPES.includes(value)),
  );
  if (!types.size) return { carrier: null, reason: 'untyped' };
  if (types.size > 1) return { carrier: null, reason: 'mixed' };
  if (types.has('express')) return { carrier: OWN_FLEET_CARRIER, reason: 'express' };
  return rules.lima ? { carrier: rules.lima, reason: 'courier' } : { carrier: null, reason: 'no_rule' };
}
