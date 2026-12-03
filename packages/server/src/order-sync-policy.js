const LIMA_UTC_OFFSET_HOURS = 5;
const OVERLAP_MS = 10 * 60_000;
const SAFETY_LAG_MS = 60_000;
const MAX_BACKFILL_DAYS = 31;
export const DEFAULT_ORDER_SYNC_LOOKBACK_DAYS = 5;
export const DEFAULT_ORDER_SYNC_INTERVAL_MINUTES = 15;
export const MIN_ORDER_SYNC_INTERVAL_MINUTES = 1;
export const MAX_ORDER_SYNC_INTERVAL_MINUTES = 1440;

export function clampOrderSyncLookbackDays(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return DEFAULT_ORDER_SYNC_LOOKBACK_DAYS;
  return Math.min(MAX_BACKFILL_DAYS, Math.max(1, Math.round(parsed)));
}

export function clampOrderSyncIntervalMinutes(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return DEFAULT_ORDER_SYNC_INTERVAL_MINUTES;
  return Math.min(MAX_ORDER_SYNC_INTERVAL_MINUTES, Math.max(MIN_ORDER_SYNC_INTERVAL_MINUTES, Math.round(parsed)));
}

// El scheduler revisa cada 60 s y el intento se marca unos ms después del tick;
// sin margen, "cada 1 min" se volvería cada 2 min.
export const ORDER_SYNC_DUE_TOLERANCE_SECONDS = 15;

// Hora punta de despacho: alrededor del corte de las 17:00 (Lima) los pedidos
// nuevos deben aparecer en la bandeja casi al instante.
export const ORDER_SYNC_RUSH_WINDOW = Object.freeze({
  start: '16:45',
  end: '17:10',
  intervalMinutes: 1,
});

function limaMinuteOfDay(now) {
  const lima = new Date(now.getTime() - LIMA_UTC_OFFSET_HOURS * 60 * 60_000);
  return lima.getUTCHours() * 60 + lima.getUTCMinutes();
}

function clockMinutes(value) {
  const [hours, minutes] = String(value).split(':').map(Number);
  return hours * 60 + minutes;
}

export function isOrderSyncRushHour(now = new Date(), window = ORDER_SYNC_RUSH_WINDOW) {
  const minute = limaMinuteOfDay(validDate(now, 'now'));
  return minute >= clockMinutes(window.start) && minute < clockMinutes(window.end);
}

export function effectiveOrderSyncIntervalMinutes(baseMinutes, now = new Date(), window = ORDER_SYNC_RUSH_WINDOW) {
  const base = clampOrderSyncIntervalMinutes(baseMinutes);
  return isOrderSyncRushHour(now, window) ? Math.min(base, window.intervalMinutes) : base;
}

function validDate(value, field) {
  const date = value instanceof Date ? new Date(value) : new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error(`${field} inválido.`);
  return date;
}

function limaCalendarDate(date) {
  return new Date(date.getTime() - LIMA_UTC_OFFSET_HOURS * 60 * 60_000)
    .toISOString()
    .slice(0, 10);
}

function limaDayStart(value, field) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) {
    throw new Error(`${field} inválido; usa YYYY-MM-DD.`);
  }
  const date = new Date(`${value}T05:00:00.000Z`);
  if (Number.isNaN(date.getTime())) throw new Error(`${field} inválido; usa YYYY-MM-DD.`);
  return date;
}

function lookbackFloor(now, lookbackDays) {
  const today = limaDayStart(limaCalendarDate(now), 'now');
  return new Date(today.getTime() - (clampOrderSyncLookbackDays(lookbackDays) - 1) * 86_400_000);
}

export function resolveLookbackCalendarRange(input = {}) {
  const now = validDate(input.now || new Date(), 'now');
  const to = limaCalendarDate(now);
  const from = limaCalendarDate(lookbackFloor(now, input.lookbackDays));
  return { from, to };
}

export function resolveLookbackBackfillWindow(input = {}) {
  return resolveOrderBackfillWindow(resolveLookbackCalendarRange(input));
}

export function resolveIncrementalOrderWindow(input = {}) {
  const now = validDate(input.now || new Date(), 'now');
  const to = new Date(now.getTime() - SAFETY_LAG_MS);
  const floor = lookbackFloor(now, input.lookbackDays);
  const cursor = input.cursor ? validDate(input.cursor, 'cursor') : null;
  const overlappedCursor = cursor ? new Date(cursor.getTime() - OVERLAP_MS) : floor;
  const from = new Date(Math.max(floor.getTime(), overlappedCursor.getTime()));
  return { from: from.toISOString(), to: to.toISOString() };
}

export function resolveOrderBackfillWindow(input = {}) {
  const from = limaDayStart(input.from, 'from');
  const inclusiveTo = limaDayStart(input.to || input.from, 'to');
  if (inclusiveTo < from) throw new Error('to no puede ser anterior a from.');
  const days = Math.floor((inclusiveTo.getTime() - from.getTime()) / 86_400_000) + 1;
  if (days > MAX_BACKFILL_DAYS) throw new Error('El backfill admite máximo 31 días.');
  return {
    from: from.toISOString(),
    to: new Date(inclusiveTo.getTime() + 86_400_000 - 1).toISOString(),
  };
}

export function limaCalendarDay(now = new Date()) {
  return limaCalendarDate(validDate(now, 'now'));
}

export function resolveRipleyOrderBackfillOptions(input = {}) {
  const from = input.from || '2026-09-01';
  const to = input.to || limaCalendarDay(input.now);
  resolveOrderBackfillWindow({ from, to });
  return { mode: 'backfill', channelCode: 'ripley', from, to };
}
