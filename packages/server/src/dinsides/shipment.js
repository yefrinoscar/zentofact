// Reglas puras del courier Dinsides: qué pedido se puede enviar, cómo se arma
// el cuerpo de POST /v1/envios y cómo un estado de Dinsides mueve el despacho
// de Zentofact. Sin base de datos ni red: todo se prueba en dinsides.test.js.

export const DINSIDES_CARRIER = 'dinsides';
export const TURNOS = ['manana', 'tarde'];
export const TAMANOS = ['estandar', 'a4'];
export const LABEL_FORMATS = ['a4_6', 'a4_9', 'ticket'];
/** Pasos de despacho desde los que se puede crear el envío (antes de salir del almacén). */
export const CREATABLE_FULFILLMENT = ['pending', 'preparing', 'ready_to_ship'];
/** Estados de Dinsides con el envío vivo (se puede anular o seguir). */
export const OPEN_STATES = ['registrado', 'en_preparacion', 'en_ruta'];

const LIMA_OFFSET_MS = 5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const REFERENCE_RE = /^[\x21-\x7E]{1,80}$/;

// Cómo escriben los compradores algunos distritos → nombre del catálogo de
// Dinsides (sin tildes, minúsculas). «Lima» a secas no se adivina: el operador
// elige el distrito.
const DISTRICT_ALIASES = {
  surco: 'santiago de surco',
  'santiago surco': 'santiago de surco',
  magdalena: 'magdalena del mar',
  cercado: 'cercado de lima',
  'lima cercado': 'cercado de lima',
  smp: 'san martin de porres',
  sjm: 'san juan de miraflores',
  sjl: 'san juan de lurigancho',
  vmt: 'villa maria del triunfo',
  ves: 'villa el salvador',
  'carmen de la legua': 'carmen de la legua reynoso',
  lurigancho: 'lurigancho chosica',
  // Nombre oficial del INEI (checkout de limbo.pe) → nombre del catálogo de Dinsides.
  'santa maria de huachipa': 'huachipa',
};

/** Minúsculas sin tildes ni signos («Breña» → «brena», «Huaycan-Ate» → «huaycan ate»). */
export function foldText(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Distrito del catálogo de Dinsides que corresponde al texto del comprador, o
 * null. Compara sin tildes ni mayúsculas, con alias comunes (Surco, SJL…).
 */
export function matchDistrict(input, districts = []) {
  const folded = foldText(input);
  if (!folded) return null;
  const names = districts.map((entry) => (typeof entry === 'string' ? entry : entry?.distrito)).filter(Boolean);
  const byFold = new Map(names.map((name) => [foldText(name), name]));
  if (byFold.has(folded)) return byFold.get(folded);
  const alias = DISTRICT_ALIASES[folded];
  if (alias && byFold.has(foldText(alias))) return byFold.get(foldText(alias));
  // «Miraflores, Lima» o «Distrito de Miraflores»: probar cada trozo.
  const parts = String(input).split(/[,/-]/).map((part) => foldText(part).replace(/^distrito (de )?/, '')).filter(Boolean);
  for (const part of parts) {
    if (part !== folded && byFold.has(part)) return byFold.get(part);
    const partAlias = DISTRICT_ALIASES[part];
    if (partAlias && byFold.has(foldText(partAlias))) return byFold.get(foldText(partAlias));
  }
  return null;
}

/** Celular peruano de 9 dígitos sin +51; si no tiene esa forma, los dígitos tal cual (Dinsides valida). */
export function normalizePhone(value) {
  let digits = String(value ?? '').replace(/\D+/g, '');
  if (digits.length === 11 && digits.startsWith('51')) digits = digits.slice(2);
  if (digits.length === 13 && digits.startsWith('0051')) digits = digits.slice(4);
  return digits.slice(0, 20) || null;
}

export function limaDateKey(date) {
  const time = date instanceof Date ? date.getTime() : new Date(date).getTime();
  if (!Number.isFinite(time)) return null;
  return new Date(time - LIMA_OFFSET_MS).toISOString().slice(0, 10);
}

function addDays(key, days) {
  return new Date(Date.parse(`${key}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

function isSunday(key) {
  return new Date(`${key}T00:00:00Z`).getUTCDay() === 0;
}

/**
 * Fecha de envío propuesta (YYYY-MM-DD, Lima): la fecha prometida del pedido,
 * nunca antes de hoy y nunca domingo (Dinsides no reparte). Dinsides puede
 * moverla por el corte del turno: la fecha final es la que devuelve validar.
 */
export function proposedShippingDate(promisedShippingAt, now = new Date()) {
  const today = limaDateKey(now);
  const promised = promisedShippingAt ? limaDateKey(promisedShippingAt) : null;
  let key = promised && promised > today ? promised : today;
  while (isSunday(key)) key = addDays(key, 1);
  return key;
}

export function isValidDateKey(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value || '')) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
}

/** `referencia_externa` de Dinsides: el número público del pedido (L-XXXXXX) o ZF-<id>. */
export function shipmentReference(order) {
  const number = String(order?.external_order_number ?? order?.externalOrderNumber ?? '').trim().replace(/^#/, '');
  return REFERENCE_RE.test(number) ? number : `ZF-${order.id}`;
}

function clip(value, max) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, max) : null;
}

/** «2× Polo negro M, 1× Gorra» en hasta 200 caracteres. */
export function contentSummary(items = [], fallback) {
  const text = items
    .filter((item) => Number(item?.quantity) > 0)
    .map((item) => `${Number(item.quantity)}× ${clip(item.description, 80) || 'Producto'}`)
    .join(', ');
  return clip(text || fallback || 'Pedido', 200);
}

function parseLocation(location) {
  const match = /(-?\d{1,2}\.\d{3,})\s*,\s*(-?\d{2,3}\.\d{3,})/.exec(String(location || ''));
  if (!match) return null;
  const lat = Number(match[1]);
  const lng = Number(match[2]);
  if (lat < -18.4 || lat > -0.04 || lng < -81.4 || lng > -68.6) return null;
  return { lat, lng };
}

/** Coordenadas numéricas (venta registrada: `shipping.lat/lng`), solo dentro de Perú. */
function numericPoint(latValue, lngValue) {
  if (latValue == null || lngValue == null || latValue === '' || lngValue === '') return null;
  const lat = Number(latValue);
  const lng = Number(lngValue);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -18.4 || lat > -0.04 || lng < -81.4 || lng > -68.6) return null;
  return { lat, lng };
}

/** Datos de entrega del pedido tal como Dinsides los necesita. */
export function deliveryDetails(order = {}) {
  const shipping = order.shipping || {};
  const customer = order.customer || {};
  return {
    recipient: clip(shipping.recipient || customer.name, 150),
    phone: normalizePhone(shipping.phone || customer.phone),
    address: clip(shipping.address, 250),
    district: clip(shipping.district, 120),
    region: clip(shipping.region, 120),
    zone: shipping.zone || null,
    reference: clip(shipping.reference, 200),
    point: parseLocation(shipping.location) || numericPoint(shipping.lat, shipping.lng),
  };
}

/** Dónde está el envío de Dinsides de un pedido (metadata.dinsides). */
export function shipmentState(order = {}) {
  const meta = order.metadata?.dinsides;
  if (!meta || typeof meta !== 'object' || !meta.codigo) return null;
  return meta;
}

export const DINSIDES_ORDER_LOCK = 'dinsides-order';
const MANUAL_CREATION_DELAY_MS = 10 * 60_000;

export function manualDinsidesSchedule(shipping, current, now = Date.now()) {
  if (shipping.type !== 'envio' || shipping.carrier !== DINSIDES_CARRIER) return null;
  return current || { programadoPara: new Date(now + MANUAL_CREATION_DELAY_MS).toISOString() };
}

export function hasOpenShipment(order = {}) {
  const state = shipmentState(order);
  return Boolean(state && state.estado !== 'anulado');
}

/** Por qué no se puede crear el envío, o null si se puede. */
export function creationBlocker(order = {}) {
  const channel = String(order.channel_code ?? order.channelCode ?? '');
  if (channel !== 'external' && channel !== 'manual') return 'Solo los pedidos de la tienda web y las ventas registradas se envían por Dinsides desde aquí.';
  const status = String(order.order_status ?? order.orderStatus ?? '');
  const fulfillment = String(order.fulfillment_status ?? order.fulfillmentStatus ?? '');
  if (status === 'cancelled' || fulfillment === 'cancelled') return 'El pedido está cancelado.';
  if (order.metadata?.storeCancellationHoldAt) return 'El pedido está retenido mientras se procesa el reembolso.';
  const type = String(order.shipping?.type || order.metadata?.delivery || '').toLowerCase();
  if (type !== 'envio') return 'El pedido es de recojo en tienda: no lleva courier.';
  if (!CREATABLE_FULFILLMENT.includes(fulfillment)) return 'El pedido ya salió del almacén.';
  if (hasOpenShipment(order)) return `El pedido ya tiene el envío ${order.metadata.dinsides.codigo} en Dinsides.`;
  return null;
}

/**
 * Solo se crea en Dinsides lo que la convención de envío manda a Dinsides
 * (shipping-courier.js): productos Courier a Lima en una tienda cuyo courier
 * de Lima es Dinsides. Express, mezclas, sin tipo o provincia no.
 */
export function isDinsidesCourierOrder(suggestion) {
  return suggestion?.carrier === DINSIDES_CARRIER && suggestion?.reason === 'courier';
}

const SUGGESTION_BLOCKERS = {
  pickup: 'El pedido es de recojo en tienda: no lleva courier.',
  express: 'Los productos del pedido son Express: salen con nuestra movilidad, no por Dinsides.',
  mixed: 'El pedido mezcla productos Courier y Express: despáchalo a mano.',
  untyped: 'Los productos del pedido no tienen Tipo de envío. Márcalos como Courier en Productos.',
  provincia: 'Dinsides solo se crea desde aquí para Lima y Callao.',
  no_rule: 'La tienda no tiene a Dinsides como courier de Lima. Configúralo en Empresas → Canales → tienda → Envío.',
};

/** Por qué la convención de envío no manda este pedido a Dinsides, o null. */
export function courierBlocker(suggestion) {
  if (isDinsidesCourierOrder(suggestion)) return null;
  if (suggestion?.reason === 'courier') return 'El courier de Lima de esta tienda no es Dinsides.';
  return SUGGESTION_BLOCKERS[suggestion?.reason] || SUGGESTION_BLOCKERS.untyped;
}

/**
 * Cuerpo de POST /v1/envios para un pedido de tienda web. limbo.pe cobra antes
 * con tarjeta: Dinsides no cobra al entregar (`no_cobrar`, monto 0).
 */
export function buildShipmentBody({ order, items = [], account, options = {}, districts = [] }) {
  const details = deliveryDetails(order);
  const district = matchDistrict(options.district || details.district, districts);
  const turno = TURNOS.includes(options.turno) ? options.turno : account.defaultTurno;
  const tamano = TAMANOS.includes(options.tamano) ? options.tamano : 'estandar';
  const fecha = isValidDateKey(options.fechaEnvio) ? options.fechaEnvio : proposedShippingDate(order.promised_shipping_at, options.now);
  const missing = [];
  if (!details.recipient) missing.push('nombre del destinatario');
  if (!details.phone) missing.push('teléfono');
  if (!(clip(options.linea, 250) || details.address)) missing.push('dirección');
  if (!district) missing.push('distrito de Lima o Callao');
  const linea = clip(options.linea, 250) || details.address;
  const direccion = { linea, distrito: district };
  if (details.point) Object.assign(direccion, details.point);
  const body = {
    marca: account.brandAlias,
    referencia_externa: shipmentReference(order),
    destinatario: { nombre: details.recipient, telefono: details.phone },
    direccion,
    servicio: 'entrega',
    tamano,
    contenido: contentSummary(items, order.shipping?.description),
    cobro: shipmentCollection(order),
    fecha_envio: fecha,
    recojo: { direccion: account.pickupAlias, turno },
  };
  const observaciones = clip(options.observaciones ?? details.reference, 200);
  if (observaciones) body.observaciones = observaciones;
  return { body, missing, district, inputDistrict: details.district };
}

/**
 * Cobro del envío: la tienda web ya cobró con tarjeta (`no_cobrar`). Una venta
 * registrada con «Cobrar al entregar» guarda el monto en
 * `metadata.collectOnDelivery` y Dinsides lo cobra en efectivo.
 */
export function shipmentCollection(order = {}) {
  if (order.payment_status === 'paid') return { monto: 0, metodo: 'no_cobrar' };
  const collect = order.metadata?.collectOnDelivery;
  const amount = Math.round(Number(collect?.amount) * 100) / 100;
  if (collect?.carrier === DINSIDES_CARRIER && Number.isFinite(amount) && amount > 0) {
    return { monto: amount, metodo: 'efectivo' };
  }
  return { monto: 0, metodo: 'no_cobrar' };
}

/** Idempotency-Key estable por pedido e intento: reintentar un corte repite la misma alta. */
export function creationKey(orderId, attempt = 0) {
  return `zf-dinsides-${orderId}-${attempt}`;
}

export function nextAttempt(order = {}) {
  const meta = order.metadata?.dinsides;
  if (!meta || typeof meta !== 'object') return 0;
  return Number(meta.intento ?? 0) + (meta.estado === 'anulado' ? 1 : 0);
}

/**
 * Paso de despacho de Zentofact que corresponde al estado de Dinsides:
 * `en_ruta` → Enviado; `entregado`/`recogido` → Entregado. Los demás no mueven
 * nada (registrado, en_preparacion, rechazado, anulado).
 */
export function stepsForState(estado, fulfillmentStatus) {
  const rank = { pending: 0, preparing: 1, ready_to_ship: 2, shipped: 3, delivered: 4 };
  const current = rank[fulfillmentStatus];
  if (current === undefined) return [];
  // `en_preparacion` llega cuando Dinsides ya tiene el paquete (≈07:00 del día de
  // reparto) y la mitad de los envíos de LIMBO pasa de ahí a `entregado` sin
  // `en_ruta`: para el cliente es «en camino» desde el primero de los dos.
  if (estado === 'en_preparacion' || estado === 'en_ruta') return current < 3 ? ['ship'] : [];
  if (estado === 'entregado' || estado === 'recogido') {
    if (current >= 4) return [];
    return current < 3 ? ['ship', 'deliver'] : ['deliver'];
  }
  return [];
}

export const STATE_LABELS = {
  registrado: 'Registrado',
  en_preparacion: 'En preparación',
  en_ruta: 'En ruta',
  entregado: 'Entregado',
  recogido: 'Recogido',
  rechazado: 'Rechazado',
  anulado: 'Anulado',
};
