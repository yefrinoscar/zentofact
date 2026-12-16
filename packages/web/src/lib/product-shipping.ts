// Convención de envío (espejo de packages/server/src/shipping-courier.js):
// el Producto dice qué tipo de envío necesita y cada tienda dice con qué
// courier cumple Lima y provincia. El cliente solo ve el plazo.

export type ProductShippingType = 'courier' | 'express';

export const PRODUCT_SHIPPING_TYPES: Array<{ value: ProductShippingType; label: string; hint: string }> = [
  { value: 'courier', label: 'Courier', hint: 'Courier de cada tienda (Dinsides en LIMBO).' },
  { value: 'express', label: 'Express', hint: 'Sale con nuestra movilidad.' },
];

export function productShippingTypeLabel(value?: string | null) {
  return PRODUCT_SHIPPING_TYPES.find((type) => type.value === value)?.label || '';
}

/** Couriers que una tienda puede asignar a Lima o provincia. */
export const STORE_COURIER_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'dinsides', label: 'Dinsides' },
  { value: 'shaloom', label: 'Shalom' },
  { value: 'olva', label: 'Olva' },
  { value: 'marvisuar', label: 'Marvisuar' },
  { value: 'nosotros', label: 'Express' },
];

export type StoreShippingCouriers = { lima: string | null; provincia: string | null };

export type CourierSuggestionReason = 'pickup' | 'provincia' | 'express' | 'courier' | 'mixed' | 'untyped' | 'no_rule';

export type CourierSuggestion = { carrier: string | null; reason: CourierSuggestionReason };

function courierLabel(value?: string | null) {
  return STORE_COURIER_OPTIONS.find((option) => option.value === value)?.label || '';
}

/** Texto bajo el selector de "Marcar enviado": por qué viene ese courier, o por qué no viene ninguno. */
export function courierSuggestionHint(suggestion?: CourierSuggestion | null) {
  if (!suggestion) return null;
  const label = courierLabel(suggestion.carrier);
  switch (suggestion.reason) {
    case 'courier': return `Sugerido: ${label}, el courier de Lima de esta tienda.`;
    case 'express': return 'Sugerido: Express, los productos van con nuestra movilidad.';
    case 'provincia': return `Sugerido: ${label}, el courier a provincia de esta tienda.`;
    case 'mixed': return 'El pedido mezcla productos Courier y Express. Elige el transportista.';
    case 'no_rule': return 'La tienda no tiene courier configurado para este destino.';
    default: return null;
  }
}

/** Todos los productos son Express: solo salen con nuestra movilidad, no hay reparto que elegir. */
export function isExpressOnly(shippingTypes: Array<string | null | undefined>) {
  return shippingTypes.length > 0
    && shippingTypes.every((value) => String(value || '').trim().toLowerCase() === 'express');
}

function isLimaOrCallao(place: { province?: string | null; department?: string | null }) {
  const area = String(place.province || place.department || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  return /\blima\b|callao/.test(area);
}

/**
 * Courier sugerido para una venta registrada, con la misma convención que la
 * tienda web (shipping-courier.js): el tipo de envío de los productos y el
 * destino deciden; la tienda dice con qué courier cumple Lima y provincia.
 */
export function suggestSaleCourier({
  delivery,
  place,
  shippingTypes,
  couriers,
}: {
  delivery: 'envio' | 'recojo';
  place?: { province?: string | null; department?: string | null } | null;
  shippingTypes: Array<string | null | undefined>;
  couriers?: Partial<StoreShippingCouriers> | null;
}): CourierSuggestion {
  if (delivery === 'recojo') return { carrier: null, reason: 'pickup' };
  // Express solo sale con nuestra movilidad, también fuera de Lima.
  if (isExpressOnly(shippingTypes)) return { carrier: 'nosotros', reason: 'express' };
  if (place && !isLimaOrCallao(place)) {
    return couriers?.provincia ? { carrier: couriers.provincia, reason: 'provincia' } : { carrier: null, reason: 'no_rule' };
  }
  const types = new Set(
    shippingTypes
      .map((value) => String(value || '').trim().toLowerCase())
      .filter((value) => value === 'courier' || value === 'express'),
  );
  if (!types.size) return { carrier: null, reason: 'untyped' };
  if (types.size > 1) return { carrier: null, reason: 'mixed' };
  if (types.has('express')) return { carrier: 'nosotros', reason: 'express' };
  return couriers?.lima ? { carrier: couriers.lima, reason: 'courier' } : { carrier: null, reason: 'no_rule' };
}

/** Por qué se sugiere ese courier en «Registrar venta». */
export function saleCourierHint(suggestion: CourierSuggestion) {
  const label = courierLabel(suggestion.carrier);
  switch (suggestion.reason) {
    case 'courier': return `Productos Courier a Lima: sale con ${label}.`;
    case 'express': return 'Productos Express: sale con nuestra movilidad.';
    case 'provincia': return `Destino en provincia: sale con ${label}.`;
    case 'mixed': return 'Mezcla productos Courier y Express: elige el reparto.';
    case 'untyped': return 'Los productos no tienen tipo de envío: elige el reparto.';
    case 'no_rule': return 'La tienda no tiene courier para este destino: elige el reparto.';
    default: return null;
  }
}
