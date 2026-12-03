// Tiendas web propias (canal `external`: Medusa o API de tienda). Todas
// comparten el código de canal, así que la tienda concreta se reconoce, en
// este orden, por el nombre de la tienda en la cuenta (`settings.storeName`,
// que la cuenta Medusa toma del store: «Limbo»), el nombre visible de la
// cuenta, la empresa vendedora y, solo para Limbo, el código público `L-XXXXXX`.
// El front replica la misma regla en packages/web/src/lib/store-channel.ts.

/** Filtros de tienda web; el valor viaja como `channelCode` virtual. */
export const STORE_BRANDS = ['limbo', 'reset'];

export function isStoreBrandCode(value) {
  return STORE_BRANDS.includes(String(value || '').trim().toLowerCase());
}

const LIMBO_WORD = /\blimbo\b/i;
const RESET_WORD = /\breset\b/i;
const LIMBO_COMPANY = /^\s*limbo\b/i;
const LIMBO_ORDER = /^#?L-[0-9A-Z]{6}$/i;

function brandFromText(value, limbo = LIMBO_WORD) {
  const text = String(value || '');
  if (limbo.test(text)) return 'limbo';
  if (RESET_WORD.test(text)) return 'reset';
  return null;
}

/** Equivalente en JS de STORE_BRAND_SQL, para filas ya cargadas. */
export function storeBrandOf(order = {}) {
  if (String(order.channelCode || '').trim().toLowerCase() !== 'external') return null;
  const store = brandFromText([order.storeName, order.channelAccountName].filter(Boolean).join(' '));
  if (store) return store;
  for (const name of [order.nombreComercial, order.nombre, order.razonSocial, order.companyName]) {
    const brand = brandFromText(name, LIMBO_COMPANY);
    if (brand) return brand;
  }
  return LIMBO_ORDER.test(String(order.externalOrderNumber || '').trim()) ? 'limbo' : null;
}

const STORE_TEXT = `concat_ws(' ', a.settings->>'storeName', a.display_name)`;
const companyMatches = (pattern) => ['c.nombre_comercial', 'c.nombre', 'c.razon_social']
  .map((column) => `coalesce(${column}, '') ~* '${pattern}'`)
  .join(' or ');

/**
 * Marca de tienda web ('limbo' | 'reset' | null) de un pedido. Requiere los
 * alias `o` (orders), `a` (order_channel_accounts), `ch` (order_channels) y
 * `c` (companies, left join).
 */
export const STORE_BRAND_SQL = `(case when ch.code = 'external' then coalesce(
    case when ${STORE_TEXT} ~* '\\mlimbo\\M' then 'limbo'
         when ${STORE_TEXT} ~* '\\mreset\\M' then 'reset' end,
    case when ${companyMatches('^\\s*limbo\\M')} then 'limbo'
         when ${companyMatches('\\mreset\\M')} then 'reset' end,
    case when coalesce(o.external_order_number, '') ~* '^#?L-[0-9A-Z]{6}$' then 'limbo' end
  ) end)`;
