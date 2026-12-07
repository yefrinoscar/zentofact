import { stableHash } from './crypto.js';
import { ANONYMOUS_BOLETA_MAX } from './fiscal-id.js';
import { storeShippingCouriers } from '../shipping-courier.js';

// Política de la cuenta de tienda (order_channel_accounts.settings).
export const DEFAULT_STORE_SETTINGS = Object.freeze({
  integration: true,
  allowNegative: true,
  skuFallback: true,
  issuanceMode: 'on_request',
  creditNoteOnCancel: 'auto',
  boletaIdRequired: false,
  // Plazo de despacho de la tienda: días hábiles (lun–sáb, hora Lima) después
  // de la compra; solo el domingo no cuenta. La tienda no manda fecha prometida; Zentofact la deriva.
  shipByBusinessDays: 1,
});

export const MAX_SHIP_BY_BUSINESS_DAYS = 30;

export const ISSUANCE_MODES = ['on_request', 'always'];
export const CREDIT_NOTE_POLICIES = ['auto', 'manual'];

// Modo de emisión → document_requirement existente.
export function documentRequirementForIssuance(mode) {
  return mode === 'always' ? 'required' : 'optional';
}

export function storeSettings(account) {
  const raw = account?.settings && typeof account.settings === 'object' ? account.settings : {};
  const issuanceMode = ISSUANCE_MODES.includes(raw.issuanceMode)
    ? raw.issuanceMode
    : account?.documentRequirement === 'required' || account?.document_requirement === 'required'
      ? 'always'
      : 'on_request';
  return {
    integration: raw.integration === true,
    allowNegative: raw.allowNegative !== false,
    skuFallback: raw.skuFallback !== false,
    issuanceMode,
    creditNoteOnCancel: CREDIT_NOTE_POLICIES.includes(raw.creditNoteOnCancel) ? raw.creditNoteOnCancel : 'auto',
    boletaIdRequired: raw.boletaIdRequired === true,
    shipByBusinessDays: shipByBusinessDays(raw.shipByBusinessDays),
    // Courier con el que la tienda cumple cada destino (ver shipping-courier.js).
    shippingCouriers: storeShippingCouriers(raw.shippingCouriers),
    series: {
      boleta: String(raw.series?.boleta || 'B001').toUpperCase(),
      factura: String(raw.series?.factura || 'F001').toUpperCase(),
    },
  };
}

function shipByBusinessDays(value) {
  const days = Number(value);
  if (!Number.isInteger(days) || days < 0) return DEFAULT_STORE_SETTINGS.shipByBusinessDays;
  return Math.min(days, MAX_SHIP_BY_BUSINESS_DAYS);
}

const LIMA_OFFSET_MS = 5 * 60 * 60 * 1000;
// Corte de Dinsides: lo comprado antes de las 3:00 a. m. (Lima) se registra en
// Dinsides para entregarse ese mismo día; desde las 3:00 a. m. pasa al
// siguiente día de despacho. Se implementa contando la compra como del día
// anterior y sumando un día de despacho.
const ORDER_CUTOFF_MS = 3 * 60 * 60 * 1000;
const NOON_MS = 12 * 60 * 60 * 1000;

/**
 * Fecha prometida de despacho de un pedido de tienda: el N-ésimo día hábil
 * (lun–sáb en Lima; el domingo no se despacha) después de la fecha de compra,
 * a mediodía de Lima. Una compra antes de las 3:00 a. m. se entrega ese mismo
 * día (si no es domingo); desde las 3:00 a. m., al siguiente día de despacho.
 * Sin fecha de compra válida devuelve null.
 */
export function storePromisedShippingAt(orderedAt, businessDays = DEFAULT_STORE_SETTINGS.shipByBusinessDays) {
  const ordered = orderedAt ? new Date(orderedAt) : null;
  if (!ordered || Number.isNaN(ordered.getTime())) return null;
  const lima = new Date(ordered.getTime() - LIMA_OFFSET_MS - ORDER_CUTOFF_MS);
  const day = new Date(Date.UTC(lima.getUTCFullYear(), lima.getUTCMonth(), lima.getUTCDate()));
  let remaining = shipByBusinessDays(businessDays);
  while (remaining > 0) {
    day.setUTCDate(day.getUTCDate() + 1);
    const weekday = day.getUTCDay();
    if (weekday !== 0) remaining -= 1;
  }
  return new Date(day.getTime() + NOON_MS + LIMA_OFFSET_MS).toISOString();
}

export function buildPolicy(account) {
  const settings = storeSettings(account);
  const policy = {
    issuance: { mode: settings.issuanceMode },
    documentTypes: ['boleta', 'factura'],
    boletaIdRequired: settings.boletaIdRequired,
    anonymousMaxAmount: ANONYMOUS_BOLETA_MAX,
    creditNoteOnCancel: settings.creditNoteOnCancel,
    series: settings.series,
  };
  const updatedAt = account?.updatedAt || account?.updated_at;
  const stamp = updatedAt ? new Date(updatedAt).toISOString().replace(/\.\d{3}Z$/, 'Z') : 'initial';
  return { version: `${stamp}#${stableHash(policy).slice(0, 8)}`, ...policy };
}
