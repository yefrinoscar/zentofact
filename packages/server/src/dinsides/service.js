// Courier Dinsides: cuenta por empresa, alta/anulación/etiqueta de envíos de
// pedidos de tienda web y sincronización de estados. Ver docs/dinsides-courier.md.
//
// - La clave (`dk_live_…`/`dk_test_…`) se guarda cifrada (integration/crypto.js)
//   y nunca vuelve al navegador: solo `keyHint`.
// - El envío vive en orders.metadata.dinsides. La Idempotency-Key es estable
//   por pedido e intento (`zf-dinsides-<id>-<n>`) y la referencia externa es el
//   número público del pedido: un corte o un doble clic no duplica el envío.
// - Zentofact solo llama a Dinsides durante el alta con un lock consultivo por
//   pedido, nunca con la fila de orders bloqueada.

import { decryptSecret, encryptSecret, serverKeyEnv } from '../integration/crypto.js';
import { markStoreOrderStep } from '../integration/store-fulfillment.js';
import { suggestStoreCourier } from '../shipping-courier.js';
import { createDinsidesClient, DinsidesApiError, keyHint, keyMode } from './client.js';
import {
  buildShipmentBody,
  courierBlocker,
  creationBlocker,
  creationKey,
  DINSIDES_CARRIER,
  DINSIDES_ORDER_LOCK,
  hasOpenShipment,
  LABEL_FORMATS,
  limaDateKey,
  nextAttempt,
  OPEN_STATES,
  shipmentState,
  STATE_LABELS,
  stepsForState,
  TURNOS,
} from './shipment.js';

export const STATUS_SYNC_EVERY_MS = 10 * 60_000;
const STATUS_SYNC_DAYS = 30;
const STATUS_SYNC_MAX_PAGES = 20;

export class DinsidesError extends Error {
  constructor(message, status = 400, extra = {}) {
    super(message);
    this.name = 'DinsidesError';
    this.status = status;
    Object.assign(this, extra);
  }
}

let corePromise;
async function defaultPool() {
  corePromise ||= import('@zentofact/core');
  return (await corePromise).pool;
}

function parseId(value, label) {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw new DinsidesError(`${label} inválido.`);
  return id;
}

/** Un error de Dinsides como DinsidesError con su request_id, listo para la UI. */
function friendly(error) {
  if (error instanceof DinsidesError) return error;
  if (error instanceof DinsidesApiError) {
    // Problemas de la cuenta, no del pedido: 424 para que la bandeja avise en vez
    // de abrir el diálogo de corregir datos.
    const ref = error.requestId ? ` (request_id ${error.requestId})` : '';
    if (error.status === 401) {
      return new DinsidesError(`Dinsides rechazó la clave (401). Pide una nueva en Integraciones → API y cámbiala en Empresas → Canales → Dinsides${ref}.`, 424, { requestId: error.requestId, code: 'CLAVE_RECHAZADA' });
    }
    if (error.status === 403) {
      return new DinsidesError(`Dinsides bloqueó la llamada (403): ${error.message}${ref}`, 424, { requestId: error.requestId, code: 'CUENTA_BLOQUEADA' });
    }
    const suffix = error.requestId ? ` (request_id ${error.requestId})` : '';
    return new DinsidesError(`${error.message}${suffix}`, error.status && error.status < 500 ? 400 : 502, {
      requestId: error.requestId,
      code: error.code,
      errores: error.errores,
      retryable: error.retryable,
    });
  }
  return error;
}

// ── Cuenta por empresa ──

function accountFromRow(row) {
  if (!row) return null;
  const cuenta = row.cuenta || {};
  const brand = (cuenta.marcas || []).find((entry) => entry.alias === row.brand_alias) || null;
  const pickup = (brand?.direcciones_recojo || []).find((entry) => entry.alias === row.pickup_alias) || null;
  return {
    companyId: Number(row.company_id),
    mode: row.mode,
    keyHint: row.key_hint,
    brandAlias: row.brand_alias,
    brandName: row.brand_name || brand?.nombre || null,
    pickupAlias: row.pickup_alias,
    pickup: pickup ? { alias: pickup.alias, nombre: pickup.nombre, linea: pickup.linea, distrito: pickup.distrito } : null,
    pickupOptions: (brand?.direcciones_recojo || []).map((entry) => ({
      alias: entry.alias,
      nombre: entry.nombre,
      linea: entry.linea,
      distrito: entry.distrito,
      tieneCobertura: entry.tiene_cobertura !== false,
    })),
    turnos: (brand?.turnos || []).map((entry) => ({ codigo: entry.codigo, nombre: entry.nombre, horaCorte: entry.hora_corte })),
    defaultTurno: row.default_turno,
    districts: Array.isArray(row.districts) ? row.districts : [],
    cancelReasons: Array.isArray(cuenta.motivos_anulacion) ? cuenta.motivos_anulacion : [],
    active: row.active === true,
    autoCreate: row.auto_create !== false,
    autoCreateSince: row.auto_create_since || null,
    lastStatusSyncAt: row.last_status_sync_at || null,
    lastError: row.last_error || null,
    lastErrorAt: row.last_error_at || null,
    updatedAt: row.updated_at || null,
    updatedBy: row.updated_by || null,
  };
}

async function accountRow(db, companyId) {
  return (await db.query('select * from dinsides_accounts where company_id=$1', [companyId])).rows[0] || null;
}

export async function getDinsidesAccount(db, companyIdValue) {
  const companyId = parseId(companyIdValue, 'Empresa');
  return accountFromRow(await accountRow(db, companyId));
}

function clientFor(row, deps = {}) {
  const apiKey = decryptSecret(row.api_key_encrypted, deps.env);
  return (deps.createClient || createDinsidesClient)({ apiKey, fetchImpl: deps.fetchImpl });
}

/**
 * Lee la cuenta en Dinsides con la clave: marca con escritura, dirección de
 * recojo con cobertura, `no_cobrar` activo, distritos y motivos de anulación.
 */
export async function probeDinsides(apiKey, input = {}, deps = {}) {
  const client = (deps.createClient || createDinsidesClient)({ apiKey, fetchImpl: deps.fetchImpl });
  try {
    const [cuenta, distritos, motivos] = await Promise.all([
      client.cuenta(),
      client.distritos(),
      client.motivosAnulacion(),
    ]);
    const writable = (cuenta?.marcas || []).filter((brand) => brand.puede_escribir);
    if (!writable.length) throw new DinsidesError('La cuenta de Dinsides no tiene una marca con permiso para crear envíos.');
    const brand = writable.find((entry) => entry.alias === input.brandAlias) || writable[0];
    const pickups = (brand.direcciones_recojo || []).filter((entry) => entry.tiene_cobertura !== false);
    const pickup = pickups.find((entry) => entry.alias === input.pickupAlias)
      || pickups.find((entry) => entry.predeterminada)
      || pickups[0];
    if (!pickup) throw new DinsidesError('La marca no tiene una dirección de recojo con cobertura en Dinsides.');
    if (!(cuenta.metodos_pago || []).some((method) => method.codigo === 'no_cobrar')) {
      throw new DinsidesError('Pide a Dinsides que active «No cobrar» en la cuenta: limbo.pe cobra antes y el courier no debe cobrar al entregar.');
    }
    const turnos = (brand.turnos || []).map((entry) => entry.codigo);
    const defaultTurno = TURNOS.includes(input.defaultTurno) && turnos.includes(input.defaultTurno)
      ? input.defaultTurno
      : (turnos.find((codigo) => TURNOS.includes(codigo)) || 'manana');
    return {
      mode: cuenta.modo === 'live' ? 'live' : 'test',
      cuenta: { ...cuenta, motivos_anulacion: motivos },
      brand,
      pickup,
      defaultTurno,
      districts: distritos
        .filter((entry) => entry.tiene_cobertura !== false)
        .map((entry) => entry.distrito)
        .sort((left, right) => left.localeCompare(right, 'es')),
    };
  } catch (error) {
    throw friendly(error);
  }
}

/**
 * Conecta o actualiza la cuenta de Dinsides de una empresa. Sin `apiKey` usa
 * la clave guardada (para cambiar recojo o turno, o refrescar catálogos).
 */
export async function saveDinsidesAccount(db, companyIdValue, input = {}, deps = {}) {
  const companyId = parseId(companyIdValue, 'Empresa');
  const company = (await db.query('select id from companies where id=$1', [companyId])).rows[0];
  if (!company) throw new DinsidesError('No existe la empresa.', 404);
  const existing = await accountRow(db, companyId);
  const pasted = String(input.apiKey || '').trim();
  let apiKey = pasted;
  if (!apiKey) {
    if (!existing) throw new DinsidesError('Pega la clave de API de Dinsides (dk_test_… o dk_live_…).');
    apiKey = decryptSecret(existing.api_key_encrypted, deps.env);
  }
  if (!keyMode(apiKey)) {
    throw new DinsidesError('La clave debe empezar con dk_test_ (prueba) o dk_live_ (producción). Cópiala completa desde Integraciones → API en el portal de Dinsides.');
  }
  const probe = await probeDinsides(apiKey, {
    brandAlias: input.brandAlias ?? existing?.brand_alias,
    pickupAlias: input.pickupAlias ?? existing?.pickup_alias,
    defaultTurno: input.defaultTurno ?? existing?.default_turno,
  }, deps);
  const row = (await db.query(
    `insert into dinsides_accounts (company_id, api_key_encrypted, key_hint, mode, brand_alias, brand_name,
       pickup_alias, default_turno, cuenta, districts, active, last_error, last_error_at, updated_at, updated_by)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb, true, null, null, now(), $11)
     on conflict (company_id) do update set
       api_key_encrypted=excluded.api_key_encrypted, key_hint=excluded.key_hint, mode=excluded.mode,
       brand_alias=excluded.brand_alias, brand_name=excluded.brand_name, pickup_alias=excluded.pickup_alias,
       default_turno=excluded.default_turno, cuenta=excluded.cuenta, districts=excluded.districts,
       active=coalesce($12, dinsides_accounts.active), last_error=null, last_error_at=null,
       updated_at=now(), updated_by=excluded.updated_by
     returning *`,
    [
      companyId,
      encryptSecret(apiKey, deps.env),
      keyHint(apiKey),
      probe.mode,
      probe.brand.alias,
      probe.brand.nombre || null,
      probe.pickup.alias,
      probe.defaultTurno,
      JSON.stringify(probe.cuenta),
      JSON.stringify(probe.districts),
      input.actor || null,
      typeof input.active === 'boolean' ? input.active : null,
    ],
  )).rows[0];
  return accountFromRow(row);
}

export async function setDinsidesActive(db, companyIdValue, active, actor = null) {
  return setDinsidesOptions(db, companyIdValue, { active }, actor);
}

/**
 * Pausa Dinsides (`active`) o el envío automático (`autoCreate`). Al volver a
 * activar el automático solo cuenta para los pedidos que llegan desde ahora.
 */
export async function setDinsidesOptions(db, companyIdValue, options = {}, actor = null) {
  const companyId = parseId(companyIdValue, 'Empresa');
  const active = typeof options.active === 'boolean' ? options.active : null;
  const autoCreate = typeof options.autoCreate === 'boolean' ? options.autoCreate : null;
  if (active === null && autoCreate === null) throw new DinsidesError('Indica active o autoCreate.');
  const row = (await db.query(
    `update dinsides_accounts set
       active = coalesce($2, active),
       auto_create_since = case when $3 is true and not auto_create then now() else auto_create_since end,
       auto_create = coalesce($3, auto_create),
       updated_at = now(), updated_by = $4
     where company_id=$1 returning *`,
    [companyId, active, autoCreate, actor],
  )).rows[0];
  if (!row) throw new DinsidesError('La empresa no tiene Dinsides conectado.', 404);
  return accountFromRow(row);
}

export async function deleteDinsidesAccount(db, companyIdValue) {
  const companyId = parseId(companyIdValue, 'Empresa');
  await db.query('delete from dinsides_accounts where company_id=$1', [companyId]);
  return { ok: true };
}

/** Empresas con Dinsides activo, con lo que la Bandeja necesita para el diálogo. */
export async function listDinsidesAccounts(db) {
  const rows = (await db.query('select * from dinsides_accounts where active order by company_id')).rows;
  return rows.map((row) => {
    const account = accountFromRow(row);
    return {
      companyId: account.companyId,
      mode: account.mode,
      brandName: account.brandName,
      pickup: account.pickup,
      turnos: account.turnos,
      defaultTurno: account.defaultTurno,
      districts: account.districts,
      cancelReasons: account.cancelReasons,
    };
  });
}

// ── Envíos de pedidos ──

// Mismo cruce de producto que la bandeja (logistics-inbox ITEMS_SQL): por id,
// por SKU exacto o por código anterior en attributes.excel_codes.
const ORDER_ITEMS_SQL = `
  select oi.description, oi.quantity,
    coalesce(p.shipping_type, psku_exact.shipping_type, psku_alias.shipping_type) as shipping_type
  from order_items oi
  left join products p on p.id=oi.product_id
  left join products psku_exact
    on oi.product_id is null and psku_exact.main_sku = coalesce(nullif(oi.main_sku, ''), nullif(oi.sku, ''))
  left join lateral (
    select alias.shipping_type
    from products alias
    where oi.product_id is null
      and psku_exact.id is null
      and nullif(trim(coalesce(oi.main_sku, oi.sku, '')), '') is not null
      and exists (
        select 1
        from jsonb_array_elements_text(coalesce(alias.attributes->'excel_codes', '[]'::jsonb)) excel_code
        where upper(trim(excel_code)) = upper(trim(coalesce(nullif(oi.main_sku, ''), oi.sku)))
      )
    order by alias.id
    limit 1
  ) psku_alias on true
  where oi.order_id=$1
  order by oi.id`;

async function loadOrder(db, orderId) {
  const order = (await db.query(
    `select o.*, ch.code as channel_code, a.settings as account_settings
     from orders o
     join order_channel_accounts a on a.id=o.channel_account_id
     join order_channels ch on ch.id=a.channel_id
     where o.id=$1`,
    [orderId],
  )).rows[0];
  if (!order) throw new DinsidesError('Pedido no encontrado.', 404);
  const items = (await db.query(ORDER_ITEMS_SQL, [orderId])).rows;
  const suggestion = suggestStoreCourier({
    shipping: order.shipping || {},
    items: items.map((item) => ({ shippingType: item.shipping_type })),
    couriers: order.account_settings?.shippingCouriers,
  });
  return { order, items, suggestion };
}

/** Bloqueos del pedido y de la convención de envío, en ese orden. */
function blockerFor(order, suggestion) {
  const blocker = creationBlocker(order);
  if (blocker) return blocker;
  // En una venta registrada el reparto lo eligió el vendedor: basta con que sea Dinsides.
  if (!usesStoreFulfillment(order)) {
    return String(order.shipping?.carrier || '').toLowerCase() === DINSIDES_CARRIER ? null : 'La venta no sale con Dinsides.';
  }
  return courierBlocker(suggestion);
}

/**
 * Con una clave de producción (dk_live_) crear o anular un envío es real: sale un
 * courier y Dinsides cobra. Fuera de producción eso queda bloqueado salvo que se
 * active DINSIDES_ALLOW_LIVE_WRITES=true a propósito. Leer y validar sí se permite.
 */
export function assertLiveWritesAllowed(row, env = process.env) {
  if (row?.mode !== 'live') return;
  if (serverKeyEnv(env) === 'live' || String(env.DINSIDES_ALLOW_LIVE_WRITES || '').trim().toLowerCase() === 'true') return;
  throw new DinsidesError(
    'La cuenta de Dinsides es de producción: en este entorno no se crean ni anulan envíos reales. Usa una clave dk_test_ o activa DINSIDES_ALLOW_LIVE_WRITES=true si de verdad quieres un envío real.',
    424,
    { code: 'ENVIO_REAL_BLOQUEADO' },
  );
}

function requireManualScheduleElapsed(order, now) {
  const scheduled = order.metadata?.dinsidesAuto?.programadoPara;
  if (order.channel_code === 'manual' && scheduled && Date.parse(scheduled) > now.getTime()) {
    throw new DinsidesError('El envío se crea al terminar los 10 minutos de edición.', 409);
  }
}

async function activeAccountFor(db, order) {
  const row = await accountRow(db, Number(order.company_id));
  if (!row || !row.active) throw new DinsidesError('La empresa del pedido no tiene Dinsides conectado. Conéctalo en Empresas → Canales → Dinsides.');
  return row;
}

function draftFor(order, items, row, options) {
  const account = accountFromRow(row);
  const draft = buildShipmentBody({ order, items, account, options, districts: account.districts });
  const methods = Array.isArray(row.cuenta?.metodos_pago) ? row.cuenta.metodos_pago : null;
  if (draft.body.cobro.metodo !== 'no_cobrar' && methods && !methods.some((method) => method.codigo === draft.body.cobro.metodo)) {
    throw new DinsidesError('La cuenta de Dinsides no tiene activado el cobro contra entrega en efectivo. Actívalo en Dinsides o marca la venta como pagada.', 409, { code: 'COBRO_NO_DISPONIBLE' });
  }
  if (draft.missing.length) {
    throw new DinsidesError(`Falta ${draft.missing.join(', ')} para crear el envío.`, 400, {
      code: 'DATOS_INCOMPLETOS',
      missing: draft.missing,
      inputDistrict: draft.inputDistrict,
    });
  }
  return { account, draft };
}

/** Lo que verá el operador antes de confirmar: validación y precio de Dinsides, sin crear nada. */
export async function previewDinsidesShipment(input = {}, deps = {}) {
  const orderId = parseId(input.orderId, 'Pedido');
  const db = deps.db || await defaultPool();
  const { order, items, suggestion } = await loadOrder(db, orderId);
  const blocker = blockerFor(order, suggestion);
  if (blocker) throw new DinsidesError(blocker, 409);
  const row = await linkAccountFor(db, order);
  const { account, draft } = draftFor(order, items, row, { ...input, now: deps.now?.() });
  try {
    const result = await clientFor(row, deps).validarEnvio(draft.body);
    return {
      orderId,
      mode: account.mode,
      valid: result?.valido === true,
      price: result?.precio || null,
      turno: result?.turno || draft.body.recojo.turno,
      fechaEnvio: result?.fecha_envio || draft.body.fecha_envio,
      requestedFechaEnvio: draft.body.fecha_envio,
      district: draft.district,
      inputDistrict: draft.inputDistrict,
      shipment: summarize(draft.body),
    };
  } catch (error) {
    throw friendly(error);
  }
}

function summarize(body) {
  return {
    referenciaExterna: body.referencia_externa,
    destinatario: body.destinatario,
    direccion: { linea: body.direccion.linea, distrito: body.direccion.distrito },
    tamano: body.tamano,
    contenido: body.contenido,
    observaciones: body.observaciones || null,
    cobro: body.cobro,
    recojo: body.recojo,
  };
}

async function withOrderLock(pool, orderId, fn) {
  const client = typeof pool.connect === 'function' ? await pool.connect() : pool;
  const owns = client !== pool;
  try {
    const locked = (await client.query('select pg_try_advisory_lock(hashtext($1), $2::int) as ok', [DINSIDES_ORDER_LOCK, orderId])).rows[0]?.ok;
    if (!locked) throw new DinsidesError('Ya se está creando o anulando el envío de este pedido. Espera unos segundos.', 409);
    try {
      return await fn(client);
    } finally {
      await client.query('select pg_advisory_unlock(hashtext($1), $2::int)', [DINSIDES_ORDER_LOCK, orderId]).catch(() => {});
    }
  } finally {
    if (owns) client.release();
  }
}

/** Un paso de la línea de tiempo `metadata.dinsides.estados`. */
function timelineEntry(estado, en, fuente) {
  return { estado, en, fuente };
}

function timelineOf(shipment) {
  return Array.isArray(shipment?.estados) ? shipment.estados : [];
}

/**
 * Resumen del envío anterior para `historial`. Si se anuló en Dinsides antes de
 * que la sincronización guardara `anuladoEn`, usa la hora de su paso «anulado».
 */
function historyEntry(previous) {
  let anuladoEn = previous.anuladoEn || null;
  if (!anuladoEn && previous.estado === 'anulado') {
    const step = [...timelineOf(previous)].reverse().find((item) => item?.estado === 'anulado' && item.en);
    anuladoEn = step?.en || previous.estadoEn || null;
  }
  return { codigo: previous.codigo, estado: previous.estado, anuladoEn };
}

async function recordEvent(db, orderId, eventType, idempotencyKey, actor, payload) {
  await db.query(
    `insert into order_events (order_id, event_type, source, actor_user_id, idempotency_key, previous_values, new_values, payload)
     values ($1, $2, 'user', $3, $4, '{}'::jsonb, '{}'::jsonb, $5)
     on conflict (order_id, idempotency_key) do nothing`,
    [orderId, eventType, actor || null, idempotencyKey, JSON.stringify(payload)],
  );
}

/**
 * Crea el envío en Dinsides y lo guarda en el pedido. Repetirlo tras un corte
 * reutiliza la misma Idempotency-Key; si Dinsides ya tiene un envío con la
 * referencia del pedido (REFERENCIA_DUPLICADA), se adopta ese código.
 */
export async function createDinsidesShipment(input = {}, deps = {}) {
  const orderId = parseId(input.orderId, 'Pedido');
  const pool = deps.db || await defaultPool();
  return withOrderLock(pool, orderId, (db) => createShipmentWithLock(db, orderId, input, deps));
}

async function createShipmentWithLock(db, orderId, input, deps) {
  const { order, items, suggestion } = await loadOrder(db, orderId);
  if (order.channel_code === 'manual' && hasOpenShipment(order)) {
    return { ok: true, orderId, shipment: shipmentState(order), fulfillmentStatus: order.fulfillment_status, readyError: null };
  }
  requireManualScheduleElapsed(order, deps.now?.() || new Date());
  const blocker = blockerFor(order, suggestion);
  if (blocker) throw new DinsidesError(blocker, 409);
  const row = await linkAccountFor(db, order);
  assertLiveWritesAllowed(row, deps.env);
  const { account, draft } = draftFor(order, items, row, { ...input, now: deps.now?.() });
  const attempt = nextAttempt(order);
  const idempotencyKey = creationKey(orderId, attempt);
  let created;
  let adopted = false;
  try {
    const response = await clientFor(row, deps).crearEnvio(draft.body, idempotencyKey);
    created = response.data;
  } catch (error) {
    if (error instanceof DinsidesApiError && error.code === 'REFERENCIA_DUPLICADA' && error.codigoExistente) {
      created = { codigo: error.codigoExistente, estado: 'registrado', referencia_externa: draft.body.referencia_externa };
      adopted = true;
    } else {
      throw friendly(error);
    }
  }
  const now = (deps.now?.() || new Date()).toISOString();
  const previous = shipmentState(order);
  const history = Array.isArray(order.metadata?.dinsides?.historial) ? order.metadata.dinsides.historial : [];
  const shipment = {
    codigo: created.codigo,
    estado: created.estado || 'registrado',
    estadoEn: now,
    modo: account.mode,
    referenciaExterna: created.referencia_externa || draft.body.referencia_externa,
    fechaEnvio: created.fecha_envio || draft.body.fecha_envio,
    turno: created.turno ?? draft.body.recojo.turno,
    precio: created.precio || null,
    tamano: draft.body.tamano,
    distrito: draft.body.direccion.distrito,
    recojo: draft.body.recojo.direccion,
    intento: attempt,
    trackingUrl: dinsidesTrackingUrl(created.codigo),
    empresaId: Number(row.company_id),
    cobro: draft.body.cobro,
    adoptado: adopted || undefined,
    creadoEn: now,
    creadoPor: input.actor || null,
    historial: previous ? [...history, historyEntry(previous)] : history,
  };
  // La línea de tiempo empieza de cero con cada envío; el anterior queda en `historial`.
  shipment.estados = [timelineEntry(shipment.estado, now, 'zentofact')];
  await db.query(
    `update orders set
       metadata = metadata || jsonb_build_object('dinsides', $2::jsonb),
       shipping = shipping || jsonb_build_object('carrier', $3::text),
       updated_at = now()
     where id=$1`,
    [orderId, JSON.stringify(shipment), DINSIDES_CARRIER],
  );
  await recordEvent(db, orderId, 'order.dinsides_created', `dinsides.created:${shipment.codigo}`, input.actor, {
    codigo: shipment.codigo,
    modo: shipment.modo,
    fechaEnvio: shipment.fechaEnvio,
    turno: shipment.turno,
    precio: shipment.precio,
    adoptado: adopted,
  });
  // Como «Marcar listo» de Falabella: con el envío creado, el pedido queda
  // listo para enviar (confirma y marca listo; la tienda recibe los avisos).
  let fulfillmentStatus = order.fulfillment_status;
  let readyError = null;
  // La venta registrada ya nace lista para enviar; el despacho de la tienda no aplica.
  if (!usesStoreFulfillment(order)) return { ok: true, orderId, shipment, fulfillmentStatus, readyError };
  try {
    // Confirmar y luego Listo, en orden: así el pedido queda «confirmado» y la
    // tienda recibe los dos avisos, igual que con los botones de la bandeja.
    const markStep = deps.markStep || markStoreOrderStep;
    await markStep({ orderId, step: 'confirm', markedBy: input.actor || null });
    const ready = await markStep({ orderId, step: 'ready', markedBy: input.actor || null });
    fulfillmentStatus = ready?.fulfillmentStatus || fulfillmentStatus;
  } catch (error) {
    // El envío ya existe en Dinsides; el paso se puede marcar después a mano.
    readyError = error?.message || 'No se pudo marcar listo.';
  }
  return { ok: true, orderId, shipment, fulfillmentStatus, readyError };
}

export async function cancelDinsidesShipment(input = {}, deps = {}) {
  const orderId = parseId(input.orderId, 'Pedido');
  const motivo = String(input.motivo || '').trim();
  if (!/^A-[A-Z0-9]{2,20}$/.test(motivo)) throw new DinsidesError('Elige el motivo de anulación.');
  const detalle = String(input.detalle || '').trim().slice(0, 120) || undefined;
  const pool = deps.db || await defaultPool();
  return withOrderLock(pool, orderId, async (db) => {
    const { order } = await loadOrder(db, orderId);
    const shipment = shipmentState(order);
    if (!shipment || shipment.estado === 'anulado') throw new DinsidesError('El pedido no tiene un envío vigente en Dinsides.', 409);
    if (!OPEN_STATES.includes(shipment.estado)) throw new DinsidesError(`El envío está ${shipment.estado}: ya no se puede anular.`, 409);
    const row = await linkAccountFor(db, order);
    assertLiveWritesAllowed(row, deps.env);
    let result;
    try {
      result = (await clientFor(row, deps).anularEnvio(shipment.codigo, detalle ? { motivo, detalle } : { motivo }, `zf-dinsides-anular-${shipment.codigo}`)).data;
    } catch (error) {
      if (error instanceof DinsidesApiError && error.code === 'ESTADO_NO_PERMITE_ANULAR') {
        throw new DinsidesError('Dinsides ya no permite anular este envío (ya salió o ya estaba anulado).', 409, { requestId: error.requestId });
      }
      throw friendly(error);
    }
    const now = (deps.now?.() || new Date()).toISOString();
    const next = {
      ...shipment,
      estado: 'anulado',
      estadoEn: now,
      anuladoEn: result?.anulado_en || now,
      motivoAnulacion: motivo,
      anuladoPor: input.actor || null,
      estados: [...timelineOf(shipment), timelineEntry('anulado', now, 'zentofact')],
    };
    await db.query(
      `update orders set metadata = metadata || jsonb_build_object('dinsides', $2::jsonb), updated_at=now() where id=$1`,
      [orderId, JSON.stringify(next)],
    );
    await recordEvent(db, orderId, 'order.dinsides_cancelled', `dinsides.cancelled:${shipment.codigo}`, input.actor, {
      codigo: shipment.codigo,
      motivo,
    });
    return { ok: true, orderId, shipment: next };
  });
}

/** PDF de la etiqueta de Dinsides. La URL de Dinsides exige la clave: pasa por el API. */
export async function dinsidesLabel(input = {}, deps = {}) {
  const orderId = parseId(input.orderId, 'Pedido');
  const formato = LABEL_FORMATS.includes(input.formato) ? input.formato : 'a4_6';
  const db = deps.db || await defaultPool();
  const { order } = await loadOrder(db, orderId);
  const shipment = shipmentState(order);
  if (!shipment || shipment.estado === 'anulado') throw new DinsidesError('El pedido no tiene un envío vigente en Dinsides.', 404);
  const row = await accountRow(db, Number(order.company_id ?? shipment.empresaId));
  if (!row) throw new DinsidesError('La empresa del pedido no tiene Dinsides conectado.', 404);
  try {
    const buffer = await clientFor(row, deps).etiqueta(shipment.codigo, formato);
    return { buffer, filename: `etiqueta-dinsides-${shipment.codigo}.pdf` };
  } catch (error) {
    throw friendly(error);
  }
}

// ── Asociar un envío creado fuera de Zentofact ──

const TRACKING_URL_BASE = 'https://dinsides.com/seguimiento/';
const CODE_RE = /^[A-Z0-9-]{4,20}$/;

/** Página pública de seguimiento de Dinsides, o null para códigos de prueba (`TEST-…`). */
export function dinsidesTrackingUrl(codigo) {
  const code = String(codigo || '').trim();
  if (!code || /^TEST-/i.test(code)) return null;
  return `${TRACKING_URL_BASE}${encodeURIComponent(code)}`;
}

/**
 * Código de envío de Dinsides a partir de lo que pega el operador: el código
 * («e0fvxw») o el enlace de seguimiento («https://dinsides.com/seguimiento/E0FVXW»).
 */
export function normalizeDinsidesCode(value) {
  let text = String(value ?? '').trim();
  const fromUrl = /\/seguimiento\/([^/?#\s]+)/i.exec(text);
  if (fromUrl) {
    try { text = decodeURIComponent(fromUrl[1]); } catch { text = fromUrl[1]; }
  }
  const code = text.trim().toUpperCase();
  if (!CODE_RE.test(code)) {
    throw new DinsidesError('Escribe el código del envío de Dinsides (por ejemplo, E0FVXW) o pega su enlace de seguimiento.');
  }
  return code;
}

/** Canales cuyos pedidos se asocian a un envío de Dinsides: tienda web y ventas registradas a mano. */
const LINKABLE_CHANNELS = ['external', 'manual'];

/** Usa los pasos y avisos de despacho de la tienda web. */
function usesStoreFulfillment(order) {
  return String(order?.channel_code || 'external') !== 'manual';
}

/**
 * Cuenta de Dinsides para asociar: la de la empresa del pedido o, en una venta
 * manual sin empresa, la única cuenta activa.
 */
async function linkAccountFor(db, order) {
  if (order.company_id != null) return activeAccountFor(db, order);
  const rows = (await db.query('select * from dinsides_accounts where active order by company_id')).rows;
  if (rows.length === 1) return rows[0];
  throw new DinsidesError(
    rows.length
      ? 'El pedido no tiene empresa y hay varias cuentas de Dinsides: asígnale un vendedor antes de asociar.'
      : 'No hay una cuenta de Dinsides conectada. Conéctala en Empresas → Canales → Dinsides.',
    409,
  );
}

function orderReference(order) {
  return String(order?.external_order_number ?? '').trim().replace(/^#/, '').toUpperCase();
}

/**
 * Asocia al pedido un envío que ya existe en Dinsides (creado en su portal):
 * lo lee con GET /envios/{codigo} (solo lectura: no pasa por
 * assertLiveWritesAllowed), guarda su línea de tiempo y avanza el despacho como
 * la sincronización real (en_ruta → Enviado, entregado → Entregado).
 */
export async function linkDinsidesShipment(input = {}, deps = {}) {
  const orderId = parseId(input.orderId, 'Pedido');
  const codigo = normalizeDinsidesCode(input.codigo);
  const pool = deps.db || await defaultPool();
  return withOrderLock(pool, orderId, async (db) => {
    const { order } = await loadOrder(db, orderId);
    requireManualScheduleElapsed(order, deps.now?.() || new Date());
    if (!LINKABLE_CHANNELS.includes(String(order.channel_code))) {
      throw new DinsidesError('Solo los pedidos de la tienda web y las ventas registradas se asocian a un envío de Dinsides.', 409);
    }
    if (order.order_status === 'cancelled' || order.fulfillment_status === 'cancelled') {
      throw new DinsidesError('El pedido está cancelado.', 409);
    }
    const previous = shipmentState(order);
    if (previous && previous.estado !== 'anulado' && previous.codigo !== codigo) {
      throw new DinsidesError(
        `El pedido ya tiene el envío ${previous.codigo} en Dinsides. Anúlalo o desasócialo antes de asociar ${codigo}.`,
        409,
      );
    }
    const row = await linkAccountFor(db, order);
    let remote;
    try {
      remote = await clientFor(row, deps).consultarEnvio(codigo);
    } catch (error) {
      if (error instanceof DinsidesApiError && error.status === 404) {
        const testNote = row.mode === 'test'
          ? ' La cuenta usa una clave de prueba (dk_test_): con ella Dinsides no permite consultar envíos.'
          : '';
        throw new DinsidesError(`No encontramos el envío ${codigo} en la cuenta de Dinsides de la empresa.${testNote}`, 400, {
          code: 'NO_ENCONTRADO',
          requestId: error.requestId,
        });
      }
      throw friendly(error);
    }
    if (!remote || typeof remote !== 'object') {
      throw new DinsidesError(`Dinsides no devolvió los datos del envío ${codigo}.`, 502);
    }
    const estado = String(remote.estado || 'registrado');
    if (estado === 'anulado') throw new DinsidesError(`El envío ${codigo} está anulado en Dinsides: no se puede asociar.`, 409);
    const now = (deps.now?.() || new Date()).toISOString();
    const trackingUrl = dinsidesTrackingUrl(codigo);
    const history = Array.isArray(previous?.historial) ? previous.historial : [];
    const timeline = (Array.isArray(remote.linea_de_tiempo) ? remote.linea_de_tiempo : [])
      .filter((entry) => entry?.estado)
      .map((entry) => timelineEntry(entry.estado, entry.fecha || now, 'dinsides'));
    const shipment = {
      codigo,
      estado,
      estadoEn: now,
      modo: row.mode,
      referenciaExterna: remote.referencia_externa ?? null,
      fechaEnvio: remote.fecha_envio || null,
      turno: null,
      precio: null,
      distrito: remote.direccion?.distrito || null,
      destinatario: remote.destinatario?.nombre || null,
      servicio: remote.servicio || null,
      estados: timeline.length ? timeline : [timelineEntry(estado, now, 'dinsides')],
      asociado: true,
      asociadoEn: now,
      asociadoPor: input.actor || null,
      // Empresa de la cuenta: la venta manual sin empresa la necesita para sincronizar y bajar la etiqueta.
      empresaId: Number(row.company_id),
      trackingUrl,
      intento: nextAttempt(order),
      historial: previous && previous.codigo !== codigo
        ? [...history, historyEntry(previous)]
        : history,
    };
    await db.query(
      `update orders set
         metadata = metadata || jsonb_build_object('dinsides', $2::jsonb),
         shipping = shipping || jsonb_build_object('carrier', $3::text),
         updated_at = now()
       where id=$1`,
      [orderId, JSON.stringify(shipment), DINSIDES_CARRIER],
    );
    await recordEvent(db, orderId, 'order.dinsides_linked', `dinsides.linked:${codigo}:${now}`, input.actor, {
      codigo,
      estado,
      modo: row.mode,
      referenciaExterna: shipment.referenciaExterna,
    });
    // La asociación ya quedó guardada: un error al avanzar se devuelve, no la deshace.
    let advanced = 0;
    let fulfillmentStatus = order.fulfillment_status;
    let advanceError = null;
    const steps = usesStoreFulfillment(order) ? stepsForState(estado, order.fulfillment_status) : [];
    for (const step of steps) {
      try {
        const result = await (deps.markStep || markStoreOrderStep)({
          orderId,
          step,
          carrier: DINSIDES_CARRIER,
          trackingNumber: codigo,
          trackingUrl,
          markedBy: input.actor || 'Dinsides',
        });
        fulfillmentStatus = result?.fulfillmentStatus || fulfillmentStatus;
        advanced += 1;
      } catch (error) {
        advanceError = error?.message || 'No se pudo avanzar el despacho.';
        break;
      }
    }
    const reference = String(remote.referencia_externa || '').trim().replace(/^#/, '').toUpperCase();
    const own = orderReference(order);
    const mismatch = reference && reference !== own && reference !== `ZF-${orderId}`
      ? `La referencia del envío en Dinsides (${remote.referencia_externa}) no coincide con el pedido${own ? ` (${own})` : ''}. Revisa que sea el envío correcto.`
      : null;
    return {
      ok: true,
      orderId,
      shipment,
      advanced,
      fulfillmentStatus,
      ...(advanceError ? { advanceError } : {}),
      ...(mismatch ? { mismatch } : {}),
    };
  });
}

// ── Estados (Dinsides → Zentofact) ──

function daysBefore(key, days) {
  return new Date(Date.parse(`${key}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);
}

/**
 * Lee los envíos de los últimos 30 días de cada cuenta en producción y aplica
 * los cambios de estado: guarda el estado en el pedido y avanza el despacho
 * (en_ruta → Enviado, entregado → Entregado). Las cuentas de prueba se saltan:
 * Dinsides devuelve listas vacías en modo test.
 */
export async function syncDinsidesStatuses(deps = {}) {
  const db = deps.db || await defaultPool();
  const accounts = (await db.query(`select * from dinsides_accounts where active and mode='live'`)).rows;
  const summary = { accounts: accounts.length, updated: 0, advanced: 0, errors: 0 };
  for (const row of accounts) {
    try {
      const result = await syncAccountStatuses(db, row, deps);
      summary.updated += result.updated;
      summary.advanced += result.advanced;
      await db.query('update dinsides_accounts set last_status_sync_at=now(), last_error=null, last_error_at=null where company_id=$1', [row.company_id]);
    } catch (error) {
      summary.errors += 1;
      const message = friendly(error)?.message || String(error);
      await db.query('update dinsides_accounts set last_error=$2, last_error_at=now() where company_id=$1', [row.company_id, message.slice(0, 500)]).catch(() => {});
    }
  }
  return summary;
}

async function syncAccountStatuses(db, row, deps) {
  const client = clientFor(row, deps);
  const today = limaDateKey(deps.now?.() || new Date());
  const states = new Map();
  let cursor;
  for (let page = 0; page < STATUS_SYNC_MAX_PAGES; page += 1) {
    const data = await client.listarEnvios({
      desde: daysBefore(today, STATUS_SYNC_DAYS),
      hasta: today,
      limite: 100,
      cursor,
    });
    for (const entry of data?.datos || []) if (entry?.codigo) states.set(entry.codigo, entry.estado);
    cursor = data?.siguiente_cursor;
    if (!cursor) break;
  }
  if (!states.size) return { updated: 0, advanced: 0 };
  const orders = (await db.query(
    `select o.id, o.fulfillment_status, o.payment_status, o.metadata, ch.code as channel_code
     from orders o
     left join order_channel_accounts a on a.id=o.channel_account_id
     left join order_channels ch on ch.id=a.channel_id
     where coalesce(o.company_id, (o.metadata->'dinsides'->>'empresaId')::int)=$1
       and o.metadata ? 'dinsides' and o.metadata->'dinsides'->>'codigo' = any($2::text[])`,
    [row.company_id, [...states.keys()]],
  )).rows;
  let updated = 0;
  let advanced = 0;
  for (const order of orders) {
    const shipment = shipmentState(order);
    const estado = states.get(shipment.codigo);
    const needsPayment = estado === 'entregado' && order.payment_status === 'pending'
      && order.channel_code === 'manual' && shipment.cobro?.metodo === 'efectivo' && Number(shipment.cobro.monto) > 0;
    if (!estado || (estado === shipment.estado && !needsPayment)) continue;
    // El listado trae solo el estado actual; el detalle trae las horas reales.
    const remoteTimeline = await Promise.resolve()
      .then(() => client.consultarEnvio(shipment.codigo))
      .then((remote) => remote?.linea_de_tiempo)
      .catch(() => null);
    const result = await applyDinsidesState(db, order, estado, 'dinsides', deps, { remoteTimeline });
    updated += 1;
    advanced += result.advanced;
  }
  return { updated, advanced };
}

/**
 * Aplica un estado de Dinsides al pedido: guarda `estado`/`estadoEn`, lo anexa a
 * la línea de tiempo `estados` con su fuente, deja evento y avanza el despacho
 * (en_ruta → Enviado, entregado/recogido → Entregado). Común a la
 * sincronización real y al simulador de modo prueba.
 */
export async function applyDinsidesState(db, order, estado, fuente, deps = {}, { markedBy, actor, remoteTimeline } = {}) {
  const shipment = shipmentState(order);
  const now = (deps.now?.() || new Date()).toISOString();
  // Con la línea de tiempo de Dinsides se guardan sus horas reales (y los estados
  // intermedios que no vimos); sin ella, la hora de la lectura.
  const known = new Set(timelineOf(shipment).map((item) => `${item.estado}|${item.en}`));
  const remote = (Array.isArray(remoteTimeline) ? remoteTimeline : [])
    .filter((item) => item?.estado && item?.fecha)
    .map((item) => timelineEntry(item.estado, item.fecha, fuente));
  const lastRemote = [...remote].reverse().find((item) => item.estado === estado);
  const estadoEn = lastRemote?.en || now;
  const fresh = remote.filter((item) => !known.has(`${item.estado}|${item.en}`));
  const entries = lastRemote ? fresh : [...fresh, timelineEntry(estado, now, fuente)];
  const delivered = order.channel_code === 'manual' && estado === 'entregado';
  const cash = shipment.cobro?.metodo === 'efectivo' ? Number(shipment.cobro.monto) : 0;
  const payment = delivered && cash > 0;
  const applyState = estado !== shipment.estado;
  // Anulado del lado de Dinsides: guarda cuándo (su hora real) y que vino de Dinsides,
  // como hace la anulación desde Zentofact; sin motivo, que la lista no lo trae.
  const cancelled = estado === 'anulado' && !shipment.anuladoEn
    ? { anuladoEn: estadoEn, ...(fuente === 'dinsides' && !shipment.anuladoPor ? { anuladoPor: 'Dinsides' } : {}) }
    : {};
  const patch = applyState ? { estado, estadoEn, ...cancelled } : {};
  const nextFulfillment = delivered ? 'delivered'
    : order.channel_code === 'manual' && estado === 'en_ruta' ? 'shipped' : null;
  const { rows, rowCount } = await db.query(
    `with current as (
       select id, payment_status, order_status, fulfillment_status from orders
       where id=$1 and metadata->'dinsides'->>'codigo'=$4
         and metadata->'dinsides'->>'estado'=$9 for update
     ), updated as (
       update orders o set
         metadata = jsonb_set(o.metadata, '{dinsides}', (o.metadata->'dinsides') || $2::jsonb
           || jsonb_build_object('estados', coalesce(o.metadata->'dinsides'->'estados', '[]'::jsonb) || $3::jsonb))
           || case when $5 and current.payment_status='pending'
                       and current.order_status not in ('cancelled', 'failed')
                       and current.fulfillment_status not in ('cancelled', 'returned', 'failed')
              then jsonb_build_object('paidAt', $6::text, 'receivedBy', 'Dinsides')
              else '{}'::jsonb end,
         payment_status = case when $5 and current.payment_status='pending'
                                  and current.order_status not in ('cancelled', 'failed')
                                  and current.fulfillment_status not in ('cancelled', 'returned', 'failed')
                              then 'paid' else current.payment_status end,
         order_status = case when $8::text='delivered' and current.order_status in ('new', 'confirmed')
                                  and current.fulfillment_status in ('ready_to_ship', 'shipped')
                             then 'completed' else current.order_status end,
         fulfillment_status = case when $8::text is not null and current.order_status in ('new', 'confirmed')
                                      and (current.fulfillment_status='ready_to_ship'
                                           or ($8::text='delivered' and current.fulfillment_status='shipped'))
                                   then $8 else current.fulfillment_status end,
         updated_at=now()
       from current where o.id=current.id
       returning o.id, o.fulfillment_status, o.payment_status, current.payment_status as previous_payment
     ), payment_event as (
       insert into order_events (order_id, event_type, source, idempotency_key, previous_values, new_values, payload)
       select id, 'order.payment_recorded', 'sync', 'dinsides.paid:' || $4,
              '{"paymentStatus":"pending"}', '{"paymentStatus":"paid"}',
              jsonb_build_object('codigo', $4, 'paymentMethod', 'efectivo', 'amount', $7::numeric, 'receivedBy', 'Dinsides')
       from updated where payment_status='paid' and previous_payment='pending'
       on conflict (order_id, idempotency_key) do nothing
     )
     select fulfillment_status from updated`,
    [
      order.id, JSON.stringify(patch), JSON.stringify(applyState ? entries : []),
      shipment.codigo, payment, estadoEn, cash, nextFulfillment, shipment.estado,
    ],
  );
  if (rowCount === 0) return { shipment, advanced: 0, fulfillmentStatus: order.fulfillment_status };
  if (applyState) await recordEvent(db, order.id, 'order.dinsides_state', `dinsides.state:${shipment.codigo}:${estado}:${estadoEn}`, actor || null, {
    codigo: shipment.codigo,
    estado,
    anterior: shipment.estado,
    fuente,
  });
  let advanced = 0;
  let fulfillmentStatus = rows[0]?.fulfillment_status || order.fulfillment_status;
  const trackingUrl = shipment.trackingUrl || dinsidesTrackingUrl(shipment.codigo);
  const steps = usesStoreFulfillment(order) ? stepsForState(estado, order.fulfillment_status) : [];
  for (const step of steps) {
    try {
      const result = await (deps.markStep || markStoreOrderStep)({
        orderId: order.id,
        step,
        carrier: DINSIDES_CARRIER,
        trackingNumber: shipment.codigo,
        ...(trackingUrl ? { trackingUrl } : {}),
        markedBy: markedBy || 'Dinsides',
      });
      fulfillmentStatus = result?.fulfillmentStatus || fulfillmentStatus;
      advanced += 1;
    } catch (error) {
      // Un pedido cancelado o retenido no avanza; el estado queda guardado igual.
      console.warn('[dinsides] no se pudo avanzar el pedido', order.id, step, error?.message);
      break;
    }
  }
  return {
    shipment: applyState ? { ...shipment, ...patch, estados: [...timelineOf(shipment), ...entries] } : shipment,
    advanced,
    fulfillmentStatus,
  };
}

// ── Simulador de estados (solo modo prueba) ──

export const SIMULATED_STATES = ['en_ruta', 'entregado', 'rechazado'];

/**
 * En modo prueba Dinsides nunca devuelve estados: el operador simula «en ruta»,
 * «entregado» o «rechazado» para probar el flujo completo. No llama a Dinsides
 * y avanza el despacho igual que la sincronización real.
 */
export async function simulateDinsidesState(input = {}, deps = {}) {
  const orderId = parseId(input.orderId, 'Pedido');
  const estado = String(input.estado || '').trim();
  if (!SIMULATED_STATES.includes(estado)) {
    throw new DinsidesError('Estado a simular inválido: usa en_ruta, entregado o rechazado.');
  }
  const pool = deps.db || await defaultPool();
  return withOrderLock(pool, orderId, async (db) => {
    const { order } = await loadOrder(db, orderId);
    const shipment = shipmentState(order);
    if (!shipment || shipment.estado === 'anulado') throw new DinsidesError('El pedido no tiene un envío vigente en Dinsides.', 409);
    if (shipment.modo !== 'test' || !String(shipment.codigo).startsWith('TEST-')) {
      throw new DinsidesError('Solo se simula en modo prueba: este envío es real y sus estados llegan desde Dinsides.', 409);
    }
    if (shipment.estado === estado) throw new DinsidesError(`El envío ya está ${STATE_LABELS[estado]?.toLowerCase() || estado}.`, 409);
    const result = await applyDinsidesState(db, order, estado, 'simulado', deps, {
      markedBy: input.actor || 'Dinsides (simulado)',
      actor: input.actor,
    });
    return { ok: true, orderId, ...result };
  });
}

// ── Envío automático ──

export const AUTO_EVERY_MS = 60_000;
export const AUTO_ACTOR = 'Dinsides automático';
const AUTO_MAX_ATTEMPTS = 3;
const AUTO_BATCH = 20;

/** Errores que no se arreglan reintentando: el pedido queda para la bandeja. */
function autoGiveUp(error) {
  return error instanceof DinsidesError && [400, 404, 409, 422].includes(error.status);
}

async function markAuto(db, orderId, patch) {
  await db.query(
    `update orders set metadata = metadata || jsonb_build_object('dinsidesAuto', coalesce(metadata->'dinsidesAuto', '{}'::jsonb) || $2::jsonb), updated_at=now()
     where id=$1`,
    [orderId, JSON.stringify(patch)],
  );
}

/**
 * Crea el envío Dinsides de los pedidos pagados de la tienda web que la
 * convención manda a Dinsides, sin «Marcar listo» (crear ya confirma y marca
 * listo). Solo pedidos que llegaron desde `auto_create_since`, nunca uno que ya
 * tuvo envío (si el operador lo anuló, decide él) y como mucho 3 intentos: un
 * pedido con datos incompletos o fuera de la convención queda en la bandeja.
 */
export async function autoCreateDinsidesShipments(deps = {}) {
  const db = deps.db || await defaultPool();
  const accounts = (await db.query('select company_id, mode, auto_create_since from dinsides_accounts where active and auto_create')).rows;
  const summary = { created: 0, skipped: 0, failed: 0 };
  for (const account of accounts) {
    // Con clave live fuera de producción no se crea nada real (ver assertLiveWritesAllowed).
    try { assertLiveWritesAllowed(account, deps.env); } catch { continue; }
    const candidates = (await db.query(
      `select o.id
       from orders o
       join order_channel_accounts a on a.id=o.channel_account_id
       join order_channels ch on ch.id=a.channel_id
       where o.company_id=$1 and ch.code='external'
         and o.created_at >= $2
         and o.order_status not in ('cancelled')
         and o.fulfillment_status in ('pending', 'preparing')
         and lower(coalesce(o.shipping->>'type', o.metadata->>'delivery', '')) = 'envio'
         and not (o.metadata ? 'dinsides')
         and not (o.metadata ? 'storeCancellationHoldAt')
         and coalesce(o.metadata->'dinsidesAuto'->>'final', 'false') <> 'true'
         and coalesce((o.metadata->'dinsidesAuto'->>'intentos')::int, 0) < $3
       order by o.created_at
       limit $4`,
      [account.company_id, account.auto_create_since, AUTO_MAX_ATTEMPTS, AUTO_BATCH],
    )).rows;
    for (const { id } of candidates) {
      const order = (await db.query(`select metadata->'dinsidesAuto' as auto from orders where id=$1`, [id])).rows[0];
      const intentos = Number(order?.auto?.intentos || 0) + 1;
      const en = (deps.now?.() || new Date()).toISOString();
      try {
        const result = await (deps.create || createDinsidesShipment)({ orderId: id, actor: AUTO_ACTOR }, deps);
        await markAuto(db, id, { intentos, final: true, creadoEn: en, codigo: result.shipment?.codigo || null, error: null });
        summary.created += 1;
      } catch (error) {
        // Otro proceso lo está creando: se vuelve a mirar en la siguiente vuelta sin gastar intento.
        if (error instanceof DinsidesError && error.status === 409 && /Ya se está creando/.test(error.message)) continue;
        // Clave rechazada o envío real bloqueado: es de la cuenta, no del pedido.
        // No gasta intentos; se reintenta cuando se arregle la cuenta.
        if (error instanceof DinsidesError && error.status === 424) { summary.failed += 1; break; }
        const final = autoGiveUp(error) || intentos >= AUTO_MAX_ATTEMPTS;
        await markAuto(db, id, {
          intentos,
          final,
          error: String(error?.message || error).slice(0, 300),
          faltan: Array.isArray(error?.missing) ? error.missing : undefined,
          en,
        });
        if (autoGiveUp(error)) summary.skipped += 1; else summary.failed += 1;
      }
    }
  }
  return summary;
}

export async function createScheduledManualDinsidesShipments(deps = {}) {
  const pool = deps.db || await defaultPool();
  const now = deps.now?.() || new Date();
  const candidates = (await pool.query(
    `select o.id from orders o
     join order_channel_accounts a on a.id=o.channel_account_id
     join order_channels ch on ch.id=a.channel_id
     where ch.code='manual' and o.shipping->>'carrier'='dinsides' and o.shipping->>'type'='envio'
       and o.order_status not in ('cancelled', 'failed')
       and o.fulfillment_status in ('pending', 'preparing', 'ready_to_ship')
       and not (o.metadata ? 'dinsides')
       and (o.metadata->'dinsidesAuto'->>'programadoPara')::timestamptz <= $1::timestamptz
       and coalesce(o.metadata->'dinsidesAuto'->>'final', 'false') <> 'true'
     order by o.metadata->'dinsidesAuto'->>'programadoPara', o.id
     limit $2`,
    [now.toISOString(), AUTO_BATCH],
  )).rows;
  let created = 0;
  for (const { id } of candidates) {
    try {
      await withOrderLock(pool, id, async (db) => {
        const { order } = await loadOrder(db, id);
        const auto = order.metadata?.dinsidesAuto;
        if (!auto?.programadoPara || Date.parse(auto.programadoPara) > now.getTime()
          || auto.final || shipmentState(order) || order.order_status === 'cancelled'
          || order.shipping?.carrier !== DINSIDES_CARRIER || order.shipping?.type !== 'envio') return;
        try {
          await createShipmentWithLock(db, id, { actor: AUTO_ACTOR }, deps);
          created += 1;
        } catch (error) {
          const intentos = (auto.intentos || 0) + 1;
          await markAuto(db, id, {
            intentos,
            final: autoGiveUp(error) || error?.status === 424 || intentos >= AUTO_MAX_ATTEMPTS,
            error: String(error?.message || error).slice(0, 300),
            en: now.toISOString(),
          });
        }
      });
    } catch (error) {
      if (error?.status !== 409) throw error;
    }
  }
  return created;
}

/** Motivo de anulación para pedidos cancelados: «POR TIENDA» si existe, si no el primero. */
export function autoCancelReason(cancelReasons = []) {
  const list = Array.isArray(cancelReasons) ? cancelReasons : [];
  return (list.find((entry) => /tienda/i.test(entry?.nombre || '')) || list[0])?.codigo || null;
}

/**
 * Pedido cancelado con envío todavía `registrado` (Dinsides aún no lo recoge):
 * se anula en Dinsides para que no salga el courier ni se cobre. Si ya lo
 * tiene Dinsides queda para el operador.
 */
export async function autoCancelDinsidesShipments(deps = {}) {
  const db = deps.db || await defaultPool();
  const accounts = (await db.query('select company_id, mode, cuenta from dinsides_accounts where active')).rows;
  const summary = { cancelled: 0, failed: 0 };
  for (const account of accounts) {
    try { assertLiveWritesAllowed(account, deps.env); } catch { continue; }
    const motivo = autoCancelReason(account.cuenta?.motivos_anulacion);
    if (!motivo) continue;
    const orders = (await db.query(
      `select id from orders
       where coalesce(company_id, (metadata->'dinsides'->>'empresaId')::int)=$1
         and (order_status='cancelled' or fulfillment_status='cancelled')
         and metadata->'dinsides'->>'estado' = 'registrado'
         and coalesce(metadata->'dinsidesAuto'->>'anulacionFallida', 'false') <> 'true'
       limit $2`,
      [account.company_id, AUTO_BATCH],
    )).rows;
    for (const { id } of orders) {
      try {
        await (deps.cancel || cancelDinsidesShipment)({ orderId: id, motivo, detalle: 'Pedido cancelado', actor: AUTO_ACTOR }, deps);
        summary.cancelled += 1;
      } catch (error) {
        if (error instanceof DinsidesError && error.status === 409 && /Ya se está/.test(error.message)) continue;
        await markAuto(db, id, { anulacionFallida: true, anulacionError: String(error?.message || error).slice(0, 300) });
        summary.failed += 1;
      }
    }
  }
  return summary;
}

export function dinsidesWorkerLoops() {
  return [
    { name: 'dinsides-estados', intervalMs: STATUS_SYNC_EVERY_MS, work: () => syncDinsidesStatuses() },
    {
      name: 'dinsides-automatico',
      intervalMs: AUTO_EVERY_MS,
      work: async () => {
        const manualCreated = await createScheduledManualDinsidesShipments();
        const result = { manualCreated, ...await autoCreateDinsidesShipments(), ...await autoCancelDinsidesShipments() };
        if (Object.values(result).some(Boolean)) console.log('[dinsides] automático:', JSON.stringify(result));
        return result;
      },
    },
  ];
}
