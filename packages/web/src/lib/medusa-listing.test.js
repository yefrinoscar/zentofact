import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isMedusaListing,
  isMedusaPublished,
  medusaPrice,
  medusaPublicationPresentation,
  medusaPublicationSuccessMessage,
  medusaPublishCopy,
  medusaStoreName,
  medusaStoreUrl,
  medusaUnpublishCopy,
  publicationWasApplied,
} from './medusa-listing.ts';

const listing = (metadata = {}, overrides = {}) => ({
  channelCode: 'medusa',
  status: 'active',
  marketplaceQuantity: 3,
  metadata: { source: 'medusa', storeName: 'Limbo', ...metadata },
  ...overrides,
});

test('reconoce el canal medusa y el nombre de la tienda', () => {
  assert.equal(isMedusaListing(listing()), true);
  assert.equal(isMedusaListing({ channelCode: 'falabella' }), false);
  assert.equal(medusaStoreName(listing()), 'Limbo');
  assert.equal(medusaStoreName(listing({ storeName: '  ' })), 'Tienda');
});

test('solo acepta URLs http(s) de la tienda', () => {
  assert.equal(medusaStoreUrl(listing({ url: 'https://limbo.pe/producto/polo' })), 'https://limbo.pe/producto/polo');
  assert.equal(medusaStoreUrl(listing({ url: 'javascript:alert(1)' })), null);
  assert.equal(medusaStoreUrl(listing()), null);
});

test('publicado: activo y publicado en Medusa', () => {
  const published = listing({ isPublished: true, marketplaceStatus: 'published' });
  assert.equal(isMedusaPublished(published), true);
  assert.deepEqual(medusaPublicationPresentation(published), { visible: true, label: 'Publicado en Limbo', tone: 'visible' });
  assert.equal(isMedusaPublished(listing({ isPublished: true }, { status: 'inactive' })), false);
  assert.equal(isMedusaPublished(listing({ marketplaceStatus: 'published' })), true);
});

test('borrador automático por falta de stock vs borrador manual', () => {
  assert.deepEqual(
    medusaPublicationPresentation(listing({ isPublished: false, marketplaceStatus: 'draft', soldOutDraft: true })),
    { visible: false, label: 'Borrador automático · sin stock (se publica solo al reponer)', tone: 'warn' },
  );
  assert.deepEqual(
    medusaPublicationPresentation(listing({ isPublished: false, marketplaceStatus: 'draft', soldOutDraft: false })),
    { visible: false, label: 'Borrador', tone: 'muted' },
  );
});

test('otros estados se muestran tal cual', () => {
  assert.equal(medusaPublicationPresentation(listing({ isPublished: false, status: 'proposed' })).label, 'Propuesto');
  assert.equal(medusaPublicationPresentation(listing({ isPublished: false, status: 'rejected' })).tone, 'warn');
  assert.equal(medusaPublicationPresentation(listing({ isPublished: false, status: 'archived_x' })).label, 'Archived_x');
  assert.equal(medusaPublicationPresentation(listing({}, { status: 'inactive' })).label, 'Listing inactivo');
});

test('precio desde metadata.price', () => {
  assert.equal(medusaPrice(listing({ price: 89.9 })), 89.9);
  assert.equal(medusaPrice(listing({ price: '120' })), 120);
  assert.equal(medusaPrice(listing()), null);
});

test('textos de confirmación y resultado', () => {
  assert.equal(medusaUnpublishCopy(listing()).title, 'Pasar a borrador');
  assert.match(medusaUnpublishCopy(listing()).subtitle, /oculto en Limbo \(todas sus variantes\)/);
  assert.equal(medusaPublishCopy(listing()).title, 'Publicar en Limbo');
  assert.equal(medusaPublicationSuccessMessage(listing()), 'Listo: Limbo actualizado.');
});

test('distingue respuesta aplicada (Medusa) de encolada (Falabella)', () => {
  assert.equal(publicationWasApplied({ queued: false, applied: true, status: 'draft', listingIds: [1] }), true);
  assert.equal(publicationWasApplied({ queued: true, jobId: 7, status: 'queued' }), false);
  assert.equal(publicationWasApplied(null), false);
});
