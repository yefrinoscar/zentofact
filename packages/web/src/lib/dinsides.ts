// Courier Dinsides en la web: tipos del API de Zentofact y reglas de la UI.
// El servidor manda (packages/server/src/dinsides/shipment.js); aquí solo se
// decide qué botón mostrar y cómo se ve el estado. Ver docs/dinsides-courier.md.

export type DinsidesMode = 'test' | 'live';
export type DinsidesTurno = 'manana' | 'tarde';
export type DinsidesState = 'registrado' | 'en_preparacion' | 'en_ruta' | 'entregado' | 'recogido' | 'rechazado' | 'anulado';

export type DinsidesPickup = { alias: string; nombre: string; linea: string; distrito: string; tieneCobertura?: boolean };
export type DinsidesTurnoOption = { codigo: DinsidesTurno; nombre: string; horaCorte: string };
export type DinsidesReason = { codigo: string; nombre: string };

export type DinsidesAccount = {
  companyId: number;
  mode: DinsidesMode;
  keyHint: string;
  brandAlias: string;
  brandName: string | null;
  pickupAlias: string;
  pickup: DinsidesPickup | null;
  pickupOptions: DinsidesPickup[];
  turnos: DinsidesTurnoOption[];
  defaultTurno: DinsidesTurno;
  districts: string[];
  cancelReasons: DinsidesReason[];
  active: boolean;
  /** Crea el envío al entrar el pedido, sin «Marcar listo». */
  autoCreate: boolean;
  autoCreateSince: string | null;
  lastStatusSyncAt: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
  updatedAt: string | null;
  updatedBy: string | null;
};

/** Lo que la Bandeja necesita de cada empresa con Dinsides activo. */
export type DinsidesInboxAccount = Pick<DinsidesAccount, 'companyId' | 'mode' | 'brandName' | 'pickup' | 'turnos' | 'defaultTurno' | 'districts' | 'cancelReasons'>;

export type DinsidesSaveInput = {
  apiKey?: string;
  pickupAlias?: string;
  defaultTurno?: DinsidesTurno;
};

export type DinsidesShipmentOptions = {
  district?: string;
  /** Corrige la dirección del pedido solo para Dinsides (calle, número y referencia, 10+ letras o números). */
  linea?: string;
  turno?: DinsidesTurno;
  tamano?: 'estandar' | 'a4';
  fechaEnvio?: string;
  observaciones?: string;
};

/** Un paso de la línea de tiempo del envío (`metadata.dinsides.estados`). */
export type DinsidesStateEvent = { estado: DinsidesState; en: string; fuente: 'zentofact' | 'dinsides' | 'simulado' };

/** Desde dónde se anuló el envío. */
export type DinsidesCancelOrigin = 'zentofact' | 'dinsides';

/** Envío anterior anulado que quedó en `metadata.dinsides.historial`. */
export type DinsidesPreviousShipment = { codigo: string; estado?: DinsidesState; anuladoEn?: string | null };

export type DinsidesShipment = {
  codigo: string;
  estado: DinsidesState;
  estadoEn?: string;
  modo: DinsidesMode;
  empresaId?: number;
  referenciaExterna: string;
  fechaEnvio: string;
  turno: DinsidesTurno | null;
  precio: { monto: number; moneda: string } | null;
  tamano?: string;
  distrito?: string;
  creadoEn?: string;
  creadoPor?: string | null;
  anuladoEn?: string;
  /** Nombre o correo de quien anuló, «Dinsides automático» o «Dinsides». Sin garantía en envíos viejos. */
  anuladoPor?: string | null;
  anuladoPorNombre?: string | null;
  anuladoOrigen?: DinsidesCancelOrigin;
  /** Zentofact lo anuló porque se canceló el pedido. */
  anulacionAutomatica?: boolean;
  motivoAnulacion?: string | null;
  motivoAnulacionNombre?: string | null;
  estados?: DinsidesStateEvent[];
  historial?: DinsidesPreviousShipment[];
  /** Página pública de seguimiento (https://dinsides.com/seguimiento/<código>); no existe para `TEST-…`. */
  trackingUrl?: string | null;
  /** El envío se creó fuera de Zentofact (portal de Dinsides) y se asoció al pedido. */
  asociado?: boolean;
  asociadoEn?: string;
  destinatario?: string | null;
  servicio?: string | null;
};

/** Respuesta de POST /logistics-inbox/:orderId/dinsides/link. */
export type DinsidesLinkResult = {
  ok: boolean;
  orderId: number;
  shipment: DinsidesShipment;
  advanced: number;
  fulfillmentStatus?: string;
  /** El envío quedó asociado pero el despacho no se pudo avanzar. */
  advanceError?: string;
  /** La referencia del envío en Dinsides no coincide con el número del pedido (aviso, no bloquea). */
  mismatch?: string;
};

export type DinsidesPreview = {
  orderId: number;
  mode: DinsidesMode;
  valid: boolean;
  price: { monto: number; moneda: string } | null;
  turno: DinsidesTurno;
  fechaEnvio: string;
  requestedFechaEnvio: string;
  district: string;
  inputDistrict: string | null;
  shipment: {
    referenciaExterna: string;
    destinatario: { nombre: string; telefono: string };
    direccion: { linea: string; distrito: string };
    tamano: string;
    contenido: string;
    observaciones: string | null;
    cobro: { monto: number; metodo: string };
    recojo: { direccion: string; turno: DinsidesTurno };
  };
};

type OrderLike = {
  companyId?: number | null;
  /** Convención de envío (shipping-courier.js): a quién manda el pedido. */
  courierSuggestion?: { carrier: string | null; reason: string } | null;
  channelCode?: string | null;
  orderStatus?: string | null;
  fulfillmentStatus?: string | null;
  shipping?: { type?: string | null; district?: string | null; carrier?: string | null } | null;
  metadata?: Record<string, unknown> | null;
};

export const DINSIDES_STATE_LABELS: Record<DinsidesState, string> = {
  registrado: 'Registrado',
  en_preparacion: 'En preparación',
  en_ruta: 'En ruta',
  entregado: 'Entregado',
  recogido: 'Recogido',
  rechazado: 'Rechazado',
  anulado: 'Anulado',
};

export const DINSIDES_TURNO_LABELS: Record<DinsidesTurno, string> = { manana: 'Mañana', tarde: 'Tarde' };

const CREATABLE_FULFILLMENT = ['pending', 'preparing', 'ready_to_ship'];
const OPEN_STATES: DinsidesState[] = ['registrado', 'en_preparacion', 'en_ruta'];

/** Envío de Dinsides guardado en el pedido (metadata.dinsides), o null. */
export function dinsidesShipmentOf(order: OrderLike): DinsidesShipment | null {
  const value = order.metadata?.dinsides as DinsidesShipment | undefined;
  return value && typeof value === 'object' && value.codigo ? value : null;
}

/** El envío existe y no está anulado. */
export function hasActiveDinsidesShipment(order: OrderLike) {
  const shipment = dinsidesShipmentOf(order);
  return Boolean(shipment && shipment.estado !== 'anulado');
}

export function isManualDinsidesDelivery(order: OrderLike) {
  return order.channelCode === 'manual'
    && (hasActiveDinsidesShipment(order) || (order.shipping?.type === 'envio' && order.shipping.carrier === 'dinsides'));
}

export function isCancelledOrder(order: OrderLike) {
  return order.orderStatus === 'cancelled' || order.fulfillmentStatus === 'cancelled';
}

type DinsidesAutoMeta = {
  /** Se pidió crear el envío y no llegó la respuesta: puede existir en Dinsides. */
  altaSinConfirmar?: { en?: string; referencia?: string } | null;
  anulacion?: { estado?: string; codigo?: string | null; error?: string | null } | null;
};

function autoMeta(order: OrderLike): DinsidesAutoMeta {
  const auto = order.metadata?.dinsidesAuto;
  return auto && typeof auto === 'object' ? auto as DinsidesAutoMeta : {};
}

export type DinsidesUnconfirmedCreation = { status: 'pendiente' | 'revision'; referencia: string | null };

/** Pedido cancelado sin envío vigente guardado, pero que puede tener uno creado en Dinsides. */
export function dinsidesUnconfirmedCreation(order: OrderLike): DinsidesUnconfirmedCreation | null {
  if (!isCancelledOrder(order) || hasActiveDinsidesShipment(order)) return null;
  const { altaSinConfirmar, anulacion } = autoMeta(order);
  const open = anulacion?.estado === 'pendiente' || anulacion?.estado === 'revision';
  // Con un envío anterior ya anulado, una marca con código habla de ese envío, no del que falta confirmar.
  const marker = open && (!anulacion?.codigo || !dinsidesShipmentOf(order)) ? anulacion : null;
  if (!altaSinConfirmar && !marker) return null;
  return {
    status: marker?.estado === 'revision' ? 'revision' : 'pendiente',
    referencia: altaSinConfirmar?.referencia?.trim() || null,
  };
}

/** Pedido cancelado con reparto Dinsides cuyo envío nunca se creó. */
export function isDinsidesNeverCreated(order: OrderLike) {
  return isCancelledOrder(order) && isManualDinsidesDelivery(order) && !dinsidesShipmentOf(order)
    && !dinsidesUnconfirmedCreation(order);
}

/** El detalle abierto se recarga solo: algo de Dinsides puede cambiar. En revisión ya depende del operador. */
export function shouldRefreshDinsides(order: OrderLike) {
  const unconfirmed = dinsidesUnconfirmedCreation(order);
  if (unconfirmed) return unconfirmed.status === 'pendiente';
  if (dinsidesPendingCancellation(order)?.status === 'revision') return false;
  return Boolean(dinsidesScheduledAt(order)) || hasActiveDinsidesShipment(order);
}

export function dinsidesScheduledAt(order: OrderLike): string | null {
  if (isCancelledOrder(order)) return null;
  if (!isManualDinsidesDelivery(order) || dinsidesShipmentOf(order)) return null;
  const auto = order.metadata?.dinsidesAuto;
  if (!auto || typeof auto !== 'object' || ('final' in auto && auto.final === true)) return null;
  const scheduled = 'programadoPara' in auto ? auto.programadoPara : null;
  return typeof scheduled === 'string' && Number.isFinite(Date.parse(scheduled)) ? scheduled : null;
}

export function dinsidesScheduleLabel(scheduled: string, now = Date.now()) {
  if (Date.parse(scheduled) <= now) return 'Creación en curso';
  const time = new Intl.DateTimeFormat('es-PE', {
    hour: '2-digit', minute: '2-digit', timeZone: 'America/Lima',
  }).format(new Date(scheduled));
  return `Programado · ${time}`;
}

/** La convención de envío manda el pedido a Dinsides: productos Courier a Lima en una tienda con Dinsides de courier de Lima. */
export function isDinsidesCourierOrder(order: OrderLike) {
  return order.courierSuggestion?.carrier === 'dinsides' && order.courierSuggestion?.reason === 'courier';
}

/** Se ofrece «Crear envío Dinsides»: tienda web a domicilio que la convención manda a Dinsides, antes de salir, con cuenta activa y sin envío vigente. */
export function canCreateDinsidesShipment(order: OrderLike, companies: ReadonlySet<number>) {
  if (String(order.channelCode || '') !== 'external') return false;
  if (order.companyId == null || !companies.has(Number(order.companyId))) return false;
  if (order.orderStatus === 'cancelled' || order.fulfillmentStatus === 'cancelled') return false;
  if (String(order.shipping?.type || order.metadata?.delivery || '').toLowerCase() !== 'envio') return false;
  if (!CREATABLE_FULFILLMENT.includes(String(order.fulfillmentStatus || ''))) return false;
  if (!isDinsidesCourierOrder(order)) return false;
  return !hasActiveDinsidesShipment(order);
}

/**
 * Se ofrece «Asociar envío Dinsides»: pedido de tienda web o venta registrada a
 * domicilio, no cancelado, de una empresa con Dinsides activo y sin envío
 * vigente. No exige la convención Courier ni el paso de despacho: el envío ya
 * existe en Dinsides (creado en su portal). Una venta manual sin empresa usa la
 * única cuenta activa, como el servidor.
 */
export function canLinkDinsidesShipment(order: OrderLike, companies: ReadonlySet<number>) {
  const channel = String(order.channelCode || '');
  if (channel === 'manual') {
    if (String(order.shipping?.type || order.metadata?.delivery || '').toLowerCase() !== 'envio') return false;
    if (order.companyId == null ? companies.size !== 1 : !companies.has(Number(order.companyId))) return false;
  } else {
    if (channel !== 'external') return false;
    if (order.companyId == null || !companies.has(Number(order.companyId))) return false;
  }
  if (order.orderStatus === 'cancelled' || order.fulfillmentStatus === 'cancelled') return false;
  return !hasActiveDinsidesShipment(order);
}

/**
 * La bandeja despacha el pedido con Dinsides, como Falabella: un solo «Marcar
 * listo» que crea el envío y después «Imprimir» con la etiqueta de Dinsides.
 * Reemplaza a Confirmar / Listo / Enviado de la tienda mientras el envío no salió.
 */
export function isDinsidesManaged(order: OrderLike, companies: ReadonlySet<number>) {
  if (isManualDinsidesDelivery(order)) return true;
  if (String(order.channelCode || '') !== 'external') return false;
  if (order.companyId == null || !companies.has(Number(order.companyId))) return false;
  const status = String(order.fulfillmentStatus || '');
  // Con el envío ya en Dinsides, su control sigue en Enviados y Entregados: estado,
  // etiqueta y (en modo prueba) simular los estados que Dinsides no devuelve.
  if (hasActiveDinsidesShipment(order)) return [...CREATABLE_FULFILLMENT, 'shipped', 'delivered'].includes(status);
  if (!CREATABLE_FULFILLMENT.includes(status)) return false;
  return canCreateDinsidesShipment(order, companies);
}

export function dinsidesReadySuccessCopy(order: { externalOrderNumber?: string | null }) {
  const number = String(order.externalOrderNumber || '').trim() || 'El pedido';
  return `${number} quedó listo para enviar. Ya puedes imprimir la etiqueta de Dinsides.`;
}

export function canCancelDinsidesShipment(order: OrderLike) {
  const shipment = dinsidesShipmentOf(order);
  return Boolean(shipment && OPEN_STATES.includes(shipment.estado));
}

/** Actor que guarda el servidor cuando el proceso automático crea o anula un envío. */
const AUTO_ACTOR = 'Dinsides automático';

/** Nombre o correo legible; descarta los ids internos de usuario. */
function readableActor(value: unknown): string | null {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text === AUTO_ACTOR || /^\d+$/.test(text) || /^[A-Za-z0-9_-]{16,}$/.test(text)) return null;
  return text;
}

export type DinsidesCancellation = {
  /** null: el registro no dice desde dónde se anuló. */
  origin: DinsidesCancelOrigin | null;
  automatic: boolean;
  actor: string | null;
  reason: string | null;
};

function cancelOrigin(shipment: DinsidesShipment): DinsidesCancelOrigin | null {
  if (shipment.anuladoOrigen === 'dinsides' || shipment.anuladoOrigen === 'zentofact') return shipment.anuladoOrigen;
  // `estados` tal cual: dinsidesTimeline completa la fuente de los envíos viejos y no sirve como prueba.
  const source = Array.isArray(shipment.estados)
    ? shipment.estados.filter((event) => event?.estado === 'anulado').at(-1)?.fuente
    : undefined;
  if (shipment.anuladoPor === 'Dinsides' || source === 'dinsides') return 'dinsides';
  if (shipment.anuladoPor || source === 'zentofact') return 'zentofact';
  return null;
}

/** Desde dónde y por quién se anuló el envío, también en envíos sin `anuladoOrigen`. Null si no está anulado. */
export function dinsidesCancellation(shipment: DinsidesShipment | null | undefined): DinsidesCancellation | null {
  if (shipment?.estado !== 'anulado') return null;
  const origin = cancelOrigin(shipment);
  const ours = origin === 'zentofact';
  return {
    origin,
    automatic: ours && (shipment.anulacionAutomatica === true || shipment.anuladoPor === AUTO_ACTOR),
    actor: ours ? readableActor(shipment.anuladoPorNombre) || readableActor(shipment.anuladoPor) : null,
    reason: shipment.motivoAnulacionNombre?.trim() || null,
  };
}

/** Texto de «Anulado por», o null si no se sabe. */
export function dinsidesCancelledByLabel({ origin, automatic, actor }: Pick<DinsidesCancellation, 'origin' | 'automatic' | 'actor'>) {
  if (origin === 'dinsides') return 'Dinsides';
  if (origin !== 'zentofact') return null;
  if (automatic) return ['Zentofact, al cancelar el pedido', actor].filter(Boolean).join(' · ');
  return actor ? `${actor}, desde Zentofact` : 'Desde Zentofact';
}

export type DinsidesPendingCancellation = { status: 'pendiente' | 'revision' | 'sin_intento'; error: string | null };

/** Pedido cancelado cuyo envío sigue abierto en Dinsides: cómo va la anulación. */
export function dinsidesPendingCancellation(order: OrderLike): DinsidesPendingCancellation | null {
  const shipment = dinsidesShipmentOf(order);
  if (!shipment || !isCancelledOrder(order) || !OPEN_STATES.includes(shipment.estado)) return null;
  const marker = autoMeta(order).anulacion;
  // Una marca de otro envío del mismo pedido no dice nada de este.
  if (!marker || (marker.codigo && marker.codigo !== shipment.codigo)
    || (marker.estado !== 'pendiente' && marker.estado !== 'revision')) return { status: 'sin_intento', error: null };
  return { status: marker.estado, error: typeof marker.error === 'string' && marker.error.trim() ? marker.error.trim() : null };
}

/** Aviso del diálogo «Cancelar pedido» cuando la venta tiene un envío abierto en Dinsides. */
export function dinsidesCancelOrderNotice(order: OrderLike): string | null {
  const shipment = dinsidesShipmentOf(order);
  if (!shipment || !OPEN_STATES.includes(shipment.estado)) return null;
  const notice = `También se anulará el envío ${shipment.codigo} en Dinsides.`;
  if (shipment.estado === 'registrado') return notice;
  return `${notice} Ya está ${DINSIDES_STATE_LABELS[shipment.estado].toLowerCase()}: Dinsides puede no aceptar la anulación.`;
}

type DinsidesOrderEvent = {
  eventType: string;
  actorName?: string | null;
  actorUserId?: string | null;
  payload?: Record<string, unknown> | null;
};

/** Título, autor y detalle de un evento de Dinsides en la actividad del pedido; null si el evento es de otro tipo. */
export function dinsidesEventView(event: DinsidesOrderEvent): { title: string; actor: string; detail: string | null } | null {
  const payload = event.payload || {};
  const text = (key: string) => (typeof payload[key] === 'string' ? (payload[key] as string).trim() : '');
  const user = readableActor(event.actorName) || readableActor(event.actorUserId);
  const automatic = payload.automatico === true || event.actorUserId === AUTO_ACTOR;
  // Un id sin nombre es una persona; sin autor, lo hizo el proceso automático.
  const actor = user || (event.actorUserId && !automatic ? 'Usuario' : 'Zentofact, automático');
  const detail = [text('codigo'), text('motivoNombre')].filter(Boolean).join(' · ') || null;
  switch (event.eventType) {
    case 'order.dinsides_created':
      return { title: 'Envío Dinsides creado', actor, detail };
    case 'order.dinsides_linked':
      return { title: 'Envío Dinsides asociado', actor, detail };
    case 'order.dinsides_cancelled': {
      const by = text('origen') === 'dinsides' ? 'Dinsides'
        : automatic ? dinsidesCancelledByLabel({ origin: 'zentofact', automatic, actor: user }) : null;
      return { title: 'Envío Dinsides anulado', actor: by || actor, detail };
    }
    case 'order.dinsides_state': {
      const state = text('estado') as DinsidesState;
      const label = DINSIDES_STATE_LABELS[state]?.toLowerCase();
      const fromDinsides = text('origen') ? text('origen') === 'dinsides' : text('fuente') === 'dinsides';
      return {
        title: state === 'anulado' ? 'Envío Dinsides anulado' : label ? `Envío Dinsides: ${label}` : 'Estado de Dinsides actualizado',
        actor: fromDinsides ? 'Dinsides' : actor,
        detail,
      };
    }
    default:
      return null;
  }
}

export function dinsidesStateLabel(shipment: DinsidesShipment) {
  return DINSIDES_STATE_LABELS[shipment.estado] || shipment.estado;
}

export function dinsidesStateTone(state: DinsidesState): 'neutral' | 'progress' | 'done' | 'problem' {
  if (state === 'entregado' || state === 'recogido') return 'done';
  if (state === 'en_ruta' || state === 'en_preparacion') return 'progress';
  if (state === 'rechazado' || state === 'anulado') return 'problem';
  return 'neutral';
}

const DINSIDES_STATES = Object.keys(DINSIDES_STATE_LABELS) as DinsidesState[];

function isTimelineEvent(value: unknown): value is DinsidesStateEvent {
  const event = value as DinsidesStateEvent | null;
  return Boolean(event && typeof event === 'object' && DINSIDES_STATES.includes(event.estado)
    && typeof event.en === 'string' && !Number.isNaN(Date.parse(event.en)));
}

/**
 * Línea de tiempo del envío en orden cronológico, sin repetir un estado
 * consecutivo. Pedidos sin `estados` (anteriores a la línea de tiempo) se
 * arman con `creadoEn` (registrado) y el estado actual con `estadoEn`.
 */
export function dinsidesTimeline(shipment: DinsidesShipment | null | undefined): DinsidesStateEvent[] {
  if (!shipment) return [];
  let events: DinsidesStateEvent[] = Array.isArray(shipment.estados) ? shipment.estados.filter(isTimelineEvent) : [];
  if (!events.length) {
    const fallback: DinsidesStateEvent[] = [];
    if (shipment.creadoEn) fallback.push({ estado: 'registrado', en: shipment.creadoEn, fuente: 'zentofact' });
    const currentAt = shipment.estadoEn || (shipment.estado === 'anulado' ? shipment.anuladoEn : undefined);
    if (shipment.estado && currentAt) fallback.push({ estado: shipment.estado, en: currentAt, fuente: 'zentofact' });
    events = fallback.filter(isTimelineEvent);
  }
  const sorted = events
    .map((event, index) => ({ event, index, time: Date.parse(event.en) }))
    .sort((a, b) => a.time - b.time || a.index - b.index)
    .map(({ event }) => event);
  return sorted.filter((event, index) => index === 0 || sorted[index - 1].estado !== event.estado);
}

/** «lun 7 dic» a partir de YYYY-MM-DD, sin depender de la zona del navegador. */
export function formatShippingDate(key: string | null | undefined) {
  if (!key || !/^\d{4}-\d{2}-\d{2}$/.test(key)) return '';
  const date = new Date(`${key}T12:00:00Z`);
  return new Intl.DateTimeFormat('es-PE', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
    .format(date)
    .replace(/\./g, '');
}

export function formatPrice(price: { monto: number; moneda: string } | null | undefined) {
  if (!price) return '';
  const symbol = price.moneda === 'PEN' ? 'S/' : price.moneda;
  return `${symbol} ${Number(price.monto).toFixed(2)}`;
}

/** «Mañana · corte 23:00» para el selector de turno. */
export function turnoOptionLabel(option: DinsidesTurnoOption) {
  return `${option.nombre || DINSIDES_TURNO_LABELS[option.codigo]} · corte ${option.horaCorte}`;
}

export function dinsidesModeLabel(mode: DinsidesMode) {
  return mode === 'live' ? 'Producción' : 'Prueba';
}

/** Valida la clave pegada antes de mandarla: prefijo y largo de Dinsides (64). */
export function dinsidesKeyError(value: string) {
  const key = value.trim();
  if (!key) return 'Pega la clave de API de Dinsides.';
  if (!/^dk_(live|test)_/.test(key)) return 'La clave empieza con dk_test_ (prueba) o dk_live_ (producción).';
  if (/\s/.test(value.trim())) return 'La clave no lleva espacios. Cópiala de nuevo.';
  if (key.length !== 64) return `La clave de Dinsides mide 64 caracteres y esta mide ${key.length}. Cópiala completa con el botón de copiar del portal.`;
  return null;
}

/** Por qué el envío automático no creó el envío de este pedido (queda para «Marcar listo»), o null. */
export function dinsidesAutoError(order: OrderLike): string | null {
  const auto = order?.metadata?.dinsidesAuto;
  if (!auto || typeof auto !== 'object' || !('final' in auto) || auto.final !== true) return null;
  if (!('error' in auto) || typeof auto.error !== 'string') return null;
  const message = auto.error;
  // Pedidos anteriores guardaban la regla de reparto del primer intento como error definitivo.
  if (order.channelCode === 'external' && [
    'La tienda no tiene a Dinsides como courier de Lima.',
    'El courier de Lima de esta tienda no es Dinsides.',
    'Dinsides solo se crea desde aquí para Lima y Callao.',
    'Los productos del pedido son Express:',
    'El pedido mezcla productos Courier y Express:',
    'Los productos del pedido no tienen Tipo de envío.',
  ].some((prefix) => message.startsWith(prefix))) return null;
  return message;
}
