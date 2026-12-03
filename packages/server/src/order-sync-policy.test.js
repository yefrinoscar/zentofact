import assert from 'node:assert/strict';
import test from 'node:test';
import {
  resolveIncrementalOrderWindow,
  resolveLookbackCalendarRange,
  resolveLookbackBackfillWindow,
  resolveOrderBackfillWindow,
  resolveRipleyOrderBackfillOptions,
} from './order-sync-policy.js';

test('la primera sincronización cubre los cinco días calendario de Lima', () => {
  assert.deepEqual(resolveIncrementalOrderWindow({
    now: '2026-08-21T18:30:00.000Z',
  }), {
    from: '2026-08-17T05:00:00.000Z',
    to: '2026-08-21T18:29:00.000Z',
  });
});

test('el cursor usa diez minutos de solapamiento sin salir de los cinco días', () => {
  assert.deepEqual(resolveIncrementalOrderWindow({
    now: '2026-08-21T18:30:00.000Z',
    cursor: '2026-08-21T18:00:00.000Z',
  }), {
    from: '2026-08-21T17:50:00.000Z',
    to: '2026-08-21T18:29:00.000Z',
  });
  assert.equal(resolveIncrementalOrderWindow({
    now: '2026-08-21T18:30:00.000Z',
    cursor: '2026-08-01T00:00:00.000Z',
  }).from, '2026-08-17T05:00:00.000Z');
});

test('el backfill manual acepta un rango acotado de días de Lima', () => {
  assert.deepEqual(resolveOrderBackfillWindow({ from: '2026-08-01', to: '2026-08-03' }), {
    from: '2026-08-01T05:00:00.000Z',
    to: '2026-08-04T04:59:59.999Z',
  });
  assert.throws(
    () => resolveOrderBackfillWindow({ from: '2026-01-01', to: '2026-08-01' }),
    /máximo 31 días/,
  );
});

test('la ventana incremental acepta más de cinco días calendario', () => {
  assert.deepEqual(resolveIncrementalOrderWindow({
    now: '2026-09-07T18:30:00.000Z',
    lookbackDays: 7,
  }), {
    from: '2026-09-01T05:00:00.000Z',
    to: '2026-09-07T18:29:00.000Z',
  });
});

test('el lookback compartido cubre los mismos días de Lima para ambos canales', () => {
  assert.deepEqual(resolveLookbackCalendarRange({
    now: '2026-09-07T18:00:00.000Z',
    lookbackDays: 7,
  }), {
    from: '2026-09-01',
    to: '2026-09-07',
  });
  assert.deepEqual(resolveLookbackBackfillWindow({
    now: '2026-09-07T18:00:00.000Z',
    lookbackDays: 7,
  }), {
    from: '2026-09-01T05:00:00.000Z',
    to: '2026-09-08T04:59:59.999Z',
  });
});

test('el backfill Ripley por defecto empieza el 1 de septiembre y no toca Falabella', () => {
  assert.deepEqual(resolveRipleyOrderBackfillOptions({ now: '2026-09-07T18:00:00.000Z' }), {
    mode: 'backfill',
    channelCode: 'ripley',
    from: '2026-09-01',
    to: '2026-09-07',
  });
  assert.throws(
    () => resolveRipleyOrderBackfillOptions({ from: '2026-08-01', to: '2026-09-07' }),
    /máximo 31 días/,
  );
});

test('hora punta: de 16:45 a 17:10 (Lima) sincroniza cada minuto', async () => {
  const { effectiveOrderSyncIntervalMinutes, isOrderSyncRushHour } = await import('./order-sync-policy.js');
  // Lima = UTC-5
  assert.equal(effectiveOrderSyncIntervalMinutes(10, new Date('2026-12-03T21:44:59Z')), 10);
  assert.equal(effectiveOrderSyncIntervalMinutes(10, new Date('2026-12-03T21:45:00Z')), 1);
  assert.equal(effectiveOrderSyncIntervalMinutes(10, new Date('2026-12-03T22:00:00Z')), 1);
  assert.equal(effectiveOrderSyncIntervalMinutes(10, new Date('2026-12-03T22:09:59Z')), 1);
  assert.equal(effectiveOrderSyncIntervalMinutes(10, new Date('2026-12-03T22:10:00Z')), 10);
  assert.equal(isOrderSyncRushHour(new Date('2026-12-03T16:50:00Z')), false, '16:50 UTC es 11:50 en Lima');
});

test('hora punta nunca alarga un intervalo base más corto', async () => {
  const { effectiveOrderSyncIntervalMinutes } = await import('./order-sync-policy.js');
  assert.equal(effectiveOrderSyncIntervalMinutes(1, new Date('2026-12-03T15:00:00Z')), 1);
  assert.equal(effectiveOrderSyncIntervalMinutes(undefined, new Date('2026-12-03T15:00:00Z')), 15);
});
