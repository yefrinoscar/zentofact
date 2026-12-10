import test from 'node:test';
import assert from 'node:assert/strict';
import {
  medusaAvailableAtLocation,
  medusaListingRows,
  medusaProductUrl,
  medusaPublicationBody,
  medusaPublicationListingPatch,
  medusaStorefrontUrl,
  medusaVariantPrice,
} from './listings.js';
import { updateMarketplacePublication } from '../catalog/marketplace-publication.js';
import { listLiveAssociationCandidates } from '../catalog/association-candidate-service.js';
import { mapCompactListing } from '../catalog/utils.js';

test('URL de la tienda: storefrontUrl manda; si no, el backend sin app./api./admin.', () => {
  assert.equal(medusaStorefrontUrl({ backendUrl: 'https://app.limbo.pe' }), 'https://limbo.pe');
  assert.equal(medusaStorefrontUrl({ backendUrl: 'https://api.limbo.pe/' }), 'https://limbo.pe');
  assert.equal(medusaStorefrontUrl({ backendUrl: 'https://admin.tienda.com.pe' }), 'https://tienda.com.pe');
  assert.equal(medusaStorefrontUrl({ backendUrl: 'https://backend.limbo.pe' }), 'https://backend.limbo.pe');
  // No deja un dominio de primer nivel suelto.
  assert.equal(medusaStorefrontUrl({ backendUrl: 'https://app.pe' }), 'https://app.pe');
  assert.equal(medusaStorefrontUrl({ backendUrl: 'http://127.0.0.1:9000' }), 'http://127.0.0.1:9000');
  assert.equal(medusaStorefrontUrl({ storefrontUrl: 'https://www.limbo.pe/', backendUrl: 'https://app.limbo.pe' }), 'https://www.limbo.pe');
  assert.equal(medusaStorefrontUrl({ storefrontUrl: 'no es url', backendUrl: 'https://app.limbo.pe' }), 'https://limbo.pe');
  assert.equal(medusaStorefrontUrl({}), null);
  assert.equal(medusaStorefrontUrl({ backendUrl: 'ftp://app.limbo.pe' }), null);
  assert.equal(medusaProductUrl('https://limbo.pe', 'polo-rojo'), 'https://limbo.pe/producto/polo-rojo');
  assert.equal(medusaProductUrl('https://limbo.pe', ''), null);
  assert.equal(medusaProductUrl(null, 'polo'), null);
});

test('precio en soles y disponible en el almacén', () => {
  assert.equal(medusaVariantPrice({ prices: [{ amount: 10, currency_code: 'usd' }, { amount: 59.9, currency_code: 'pen' }] }), 59.9);
  assert.equal(medusaVariantPrice({ prices: [{ amount: 40, currency_code: 'PEN', min_quantity: 3 }, { amount: 50, currency_code: 'pen' }] }), 50);
  assert.equal(medusaVariantPrice({ prices: [] }), null);
  assert.equal(medusaVariantPrice({}), null);
  const item = { location_levels: [{ location_id: 'sloc_1', stocked_quantity: 7, reserved_quantity: 2 }, { location_id: 'sloc_2', stocked_quantity: 1, reserved_quantity: 3 }] };
  assert.equal(medusaAvailableAtLocation(item, 'sloc_1'), 5);
  assert.equal(medusaAvailableAtLocation(item, 'sloc_2'), 0);
  assert.equal(medusaAvailableAtLocation(item, 'sloc_9'), null);
  assert.equal(medusaAvailableAtLocation(item, null), null);
});

test('filas de publicación de un producto de Medusa', () => {
  const product = {
    id: 'prod_1',
    title: 'Polo',
    handle: 'polo',
    status: 'draft',
    thumbnail: 'https://cdn/polo.jpg',
    metadata: { sold_out_draft: true },
    variants: [
      { id: 'var_1', sku: ' POLO-R ', title: 'Rojo', prices: [{ amount: 59.9, currency_code: 'pen' }] },
      { id: 'var_2', sku: 'POLO-A', title: 'Azul', prices: [] },
      { id: 'var_3', sku: '', title: 'Sin SKU' },
    ],
  };
  const rows = medusaListingRows(product, {
    storeName: 'Limbo',
    storefrontUrl: 'https://limbo.pe',
    quantityBySku: new Map([['POLO-R', 0]]),
  });
  assert.deepEqual(rows, [
    {
      sellerSku: 'POLO-R',
      shopSku: 'var_1',
      externalProductId: 'prod_1',
      title: 'Polo · Rojo',
      status: 'inactive',
      marketplaceQuantity: 0,
      imageUrl: 'https://cdn/polo.jpg',
      metadata: {
        source: 'medusa', storeName: 'Limbo', isPublished: false, isSellable: false,
        status: 'draft', marketplaceStatus: 'draft', soldOutDraft: true, handle: 'polo',
        price: 59.9, url: 'https://limbo.pe/producto/polo',
      },
    },
    {
      sellerSku: 'POLO-A',
      shopSku: 'var_2',
      externalProductId: 'prod_1',
      title: 'Polo · Azul',
      status: 'inactive',
      marketplaceQuantity: null,
      imageUrl: 'https://cdn/polo.jpg',
      metadata: {
        source: 'medusa', storeName: 'Limbo', isPublished: false, isSellable: false,
        status: 'draft', marketplaceStatus: 'draft', soldOutDraft: true, handle: 'polo',
        url: 'https://limbo.pe/producto/polo',
      },
    },
  ]);

  const [single] = medusaListingRows({ id: 'p', title: 'Taza', status: 'published', variants: [{ id: 'v', sku: 'TAZA', title: 'Default' }] });
  assert.equal(single.title, 'Taza');
  assert.equal(single.status, 'active');
  assert.equal(single.metadata.isPublished, true);
  // Cantidad desconocida: publicada = vendible.
  assert.equal(single.metadata.isSellable, true);
  assert.equal(single.metadata.soldOutDraft, false);
  assert.equal(Object.hasOwn(single.metadata, 'url'), false);
  assert.equal(Object.hasOwn(single.metadata, 'price'), false);
});

test('cuerpo del switch: estado y sold_out_draft borrado conservando la metadata', () => {
  assert.deepEqual(medusaPublicationBody(false, { sold_out_draft: true, shipping_type: 'courier' }), {
    status: 'draft',
    metadata: { sold_out_draft: '', shipping_type: 'courier' },
  });
  assert.deepEqual(medusaPublicationBody(true, null), { status: 'published', metadata: { sold_out_draft: '' } });
  assert.deepEqual(medusaPublicationListingPatch(false), {
    isPublished: false, status: 'draft', marketplaceStatus: 'draft', soldOutDraft: false, sellabilityReason: 'not_published',
  });
  assert.equal(medusaPublicationListingPatch(true).isPublished, true);
});

test('la lista compacta conserva source, storeName y soldOutDraft', () => {
  const listing = mapCompactListing({
    id: 1, product_id: 2, channel_code: 'medusa', company_id: 3, company_name: 'LIMBO', seller_sku: 'S', shop_sku: 'v',
    title: 'Polo', status: 'active', marketplace_quantity: 4,
    metadata: { source: 'medusa', storeName: 'Limbo', soldOutDraft: false, isPublished: true, url: 'https://limbo.pe/producto/polo', otra: 1 },
  });
  assert.deepEqual(listing.metadata, { isPublished: true, url: 'https://limbo.pe/producto/polo', source: 'medusa', storeName: 'Limbo', soldOutDraft: false });
});

function listingDb(listing) {
  return { async query(sql) { return sql.startsWith('select * from product_listings') ? { rows: [listing] } : { rows: [] }; } };
}

test('switch de una publicación Medusa: sin flag de Falabella ni job', async () => {
  const listing = { id: 9, channel_code: 'medusa', channel_account_id: 4, external_product_id: 'prod_1', status: 'active' };
  let call;
  const result = await updateMarketplacePublication(9, { visible: false }, {
    db: listingDb(listing),
    enabled: false,
    enqueue: async () => { throw new Error('no debe encolar'); },
    setMedusaPublication: async (db, row, visible) => {
      call = { row, visible };
      return { queued: false, applied: true, status: 'draft', listingIds: [9] };
    },
  });
  assert.deepEqual(result, { queued: false, applied: true, status: 'draft', listingIds: [9] });
  assert.equal(call.row.id, 9);
  assert.equal(call.visible, false);
  await assert.rejects(
    updateMarketplacePublication(9, { visible: 'x' }, { db: listingDb(listing), setMedusaPublication: async () => ({}) }),
    /visible/,
  );
});

test('switch de Falabella sigue exigiendo el flag; otros canales siguen rechazados', async () => {
  const falabella = { id: 18, channel_code: 'falabella', status: 'active' };
  await assert.rejects(
    updateMarketplacePublication(18, { visible: true }, { db: listingDb(falabella), enabled: false }),
    (error) => error.status === 409 && error.code === 'marketplace_mutation_disabled',
  );
  const ripley = { id: 19, channel_code: 'ripley', status: 'active' };
  await assert.rejects(
    updateMarketplacePublication(19, { visible: true }, { db: listingDb(ripley), enabled: true, enqueue: async () => ({}) }),
    /solo está disponible para publicaciones Falabella/,
  );
});

test('Asociar: candidatas de la Tienda Medusa con su channelAccountId', async () => {
  const result = await listLiveAssociationCandidates({ productId: 5, channelCode: 'medusa' }, {
    db: { async query() { return { rows: [{ id: 30, product_id: 8, channel_code: 'medusa', company_id: 1, seller_sku: 'USADO', status: 'active' }] }; } },
    listCompanies: async () => [{ id: 1, activo: true, nombre: 'LIMBO' }, { id: 2, activo: false, nombre: 'Otra' }],
    falabellaGetProducts: async () => ({}),
    falabellaGetStock: async () => ({}),
    listRipleyProducts: async () => ({}),
    listMedusaStores: async () => [{ id: 4, company_id: 1, settings: { source: 'medusa' } }, { id: 6, company_id: 2, settings: { source: 'medusa' } }],
    listMedusaStoreVariants: async (accountId) => {
      assert.equal(accountId, 4);
      return [
        medusaListingRows({ id: 'prod_1', title: 'Polo', status: 'published', variants: [{ id: 'var_1', sku: 'LIBRE' }] })[0],
        medusaListingRows({ id: 'prod_2', title: 'Usado', status: 'published', variants: [{ id: 'var_2', sku: 'USADO' }] })[0],
      ];
    },
    cache: new Map(),
  });
  assert.equal(result.totalCount, 1);
  const [candidate] = result.candidates;
  assert.equal(candidate.channelCode, 'medusa');
  assert.equal(candidate.channelAccountId, 4);
  assert.equal(candidate.companyId, 1);
  assert.equal(candidate.sellerSku, 'LIBRE');
  assert.equal(candidate.shopSku, 'var_1');
  assert.equal(candidate.externalProductId, 'prod_1');
  assert.equal(candidate.status, 'active');
  assert.equal(candidate.metadata.source, 'medusa');
});

test('Asociar: una tienda caída no bloquea los demás canales', async () => {
  const result = await listLiveAssociationCandidates({ productId: 5, channelCodes: 'ripley,medusa' }, {
    db: { async query() { return { rows: [] }; } },
    listCompanies: async () => [{ id: 1, activo: true, nombre: 'LIMBO', ripleyApiKey: 'k' }],
    falabellaGetProducts: async () => ({}),
    falabellaGetStock: async () => ({}),
    listRipleyProducts: async () => ({ offers: [{ sellerSku: 'R-1', productTitle: 'Ripley', active: true, quantity: 1 }] }),
    listMedusaStores: async () => [{ id: 4, company_id: 1, settings: { source: 'medusa' } }],
    listMedusaStoreVariants: async () => { throw new Error('tienda caída'); },
    cache: new Map(),
  });
  assert.deepEqual(result.candidates.map((candidate) => candidate.sellerSku), ['R-1']);
});
