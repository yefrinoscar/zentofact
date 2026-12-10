/**
 * Publicaciones de una tienda propia conectada por Medusa (canal `medusa`,
 * p. ej. Limbo / limbo.pe). El estado de publicación vive en el producto de
 * Medusa (`published` | `draft` | `proposed` | `rejected`) y aplica a todas
 * sus variantes. El stock lo empuja Zentofact; no se edita desde la fila.
 */
export type MedusaListingLike = {
  channelCode?: string | null;
  status?: string | null;
  marketplaceQuantity?: number | null;
  metadata?: Record<string, unknown> | null;
};

export type MedusaPublicationTone = 'visible' | 'muted' | 'warn';

export type MedusaPublicationPresentation = {
  visible: boolean;
  label: string;
  tone: MedusaPublicationTone;
};

export const MEDUSA_CHANNEL_CODE = 'medusa';
export const MEDUSA_STOCK_HINT = 'Se sincroniza desde Zentofact';

export function isMedusaChannel(channelCode?: string | null) {
  return String(channelCode || '').trim().toLowerCase() === MEDUSA_CHANNEL_CODE;
}

export function isMedusaListing(listing?: MedusaListingLike | null) {
  return Boolean(listing) && isMedusaChannel(listing?.channelCode);
}

/** Nombre corto de la tienda (metadata.storeName) o «Tienda». */
export function medusaStoreName(listing?: MedusaListingLike | null) {
  const name = String(listing?.metadata?.storeName ?? '').trim();
  return name || 'Tienda';
}

/** URL pública del producto en la tienda, solo si es http(s) válida. */
export function medusaStoreUrl(listing?: MedusaListingLike | null) {
  const candidate = String(listing?.metadata?.url ?? '').trim();
  if (!candidate) return null;
  try {
    const url = new URL(candidate);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}

function truthy(value: unknown) {
  if (value === true) return true;
  const text = String(value ?? '').trim().toLowerCase();
  return text === 'true' || text === '1';
}

/** Estado del producto en Medusa: published | draft | proposed | rejected | ''. */
export function medusaProductStatus(listing?: MedusaListingLike | null) {
  const metadata = listing?.metadata || {};
  return String(metadata.marketplaceStatus ?? metadata.status ?? '').trim().toLowerCase();
}

export function isMedusaPublished(listing?: MedusaListingLike | null) {
  if (!listing || String(listing.status || '').toLowerCase() !== 'active') return false;
  const metadata = listing.metadata || {};
  if ('isPublished' in metadata) return truthy(metadata.isPublished);
  return medusaProductStatus(listing) === 'published';
}

const STATUS_LABELS: Record<string, string> = {
  proposed: 'Propuesto',
  rejected: 'Rechazado',
  published: 'Publicado',
  draft: 'Borrador',
};

export function medusaPublicationPresentation(listing: MedusaListingLike): MedusaPublicationPresentation {
  const storeName = medusaStoreName(listing);
  if (isMedusaPublished(listing)) {
    return { visible: true, label: `Publicado en ${storeName}`, tone: 'visible' };
  }
  if (String(listing.status || '').toLowerCase() !== 'active') {
    return { visible: false, label: 'Listing inactivo', tone: 'muted' };
  }
  const status = medusaProductStatus(listing);
  if (status === 'draft' || status === '' || status === 'published') {
    if (truthy(listing.metadata?.soldOutDraft)) {
      return { visible: false, label: 'Borrador automático · sin stock (se publica solo al reponer)', tone: 'warn' };
    }
    return { visible: false, label: 'Borrador', tone: 'muted' };
  }
  const label = STATUS_LABELS[status] || status.charAt(0).toUpperCase() + status.slice(1);
  return { visible: false, label, tone: status === 'rejected' ? 'warn' : 'muted' };
}

export function medusaPrice(listing?: MedusaListingLike | null) {
  const value = listing?.metadata?.price;
  if (value == null || String(value).trim() === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

export function medusaUnpublishCopy(listing: MedusaListingLike) {
  const storeName = medusaStoreName(listing);
  return {
    title: 'Pasar a borrador',
    subtitle: `El producto quedará oculto en ${storeName} (todas sus variantes). No se volverá a publicar solo al reponer stock.`,
    submit: 'Pasar a borrador',
  };
}

export function medusaPublishCopy(listing: MedusaListingLike) {
  const storeName = medusaStoreName(listing);
  return {
    title: `Publicar en ${storeName}`,
    subtitle: `El producto quedará visible en ${storeName} (todas sus variantes).`,
    submit: 'Publicar',
  };
}

export function medusaPublicationSuccessMessage(listing: MedusaListingLike) {
  return `Listo: ${medusaStoreName(listing)} actualizado.`;
}

/** true cuando el servidor aplicó el cambio en el momento (Medusa) en vez de encolarlo (Falabella). */
export function publicationWasApplied(response: unknown) {
  return Boolean(response && typeof response === 'object' && (response as { applied?: unknown }).applied === true);
}
