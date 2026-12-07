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
