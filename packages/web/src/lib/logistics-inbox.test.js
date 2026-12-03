import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_BANDEJA_URGENCY,
  canMarkFalabellaReady,
  canMarkLogisticsDelivered,
  canMarkLogisticsReady,
  canPrintLogisticsLabel,
  logisticsAddressShort,
  logisticsArrivalLabel,
  logisticsAddressSummary,
  logisticsAddressTitle,
  logisticsItemSku,
  logisticsReadyConfirmCopy,
  logisticsReadyActionLabel,
  logisticsBulkReadyActionLabel,
  logisticsReadySuccessCopy,
  logisticsRipleyLabelSoon,
  RIPLEY_LABEL_SOON_COPY,
  mercadoLibreDispatchCopy,
  mercadoLibreDispatchLabel,
  sellerDispatchesMercadoLibre,
  groupLogisticsByUrgency,
  labelWasPrinted,
  logisticsBulkReadyConfirmCopy,
  applyLogisticsReadyToInbox,
  applyLogisticsDeliveredToInbox,
  logisticsBulkDeliverSummary,
  logisticsBulkReadySummary,
  logisticsDeliverSuccessCopy,
  logisticsChannelClass,
  logisticsChannelLabel,
  logisticsCountLabel,
  logisticsUpdatedClock,
  isActiveLogisticsDeadline,
  openPdfPreviewTab,
  pdfPreviewLoadingHtml,
  pendingDeadlineHelper,
  readyPrintHelper,
  remainingReadyToPrint,
  showPdfInTab,
  updatePdfPreviewProgress,
  logisticsDeadlineLabel,
  logisticsDeliveryLabel,
  logisticsEmptyCopy,
  logisticsFlowCopy,
  logisticsFlowSteps,
  logisticsNextStep,
  logisticsPrintSuccessCopy,
  logisticsQuantityLabel,
  logisticsSkippedNotice,
  logisticsUrgency,
  BANDEJA_DEADLINE_FILTERS,
  bandejaDeadlineFilter,
  formatBandejaDeadlineDate,
  laterBandejaDeadlineDates,
  laterBandejaGroup,
  bandejaDeadlineDateCount,
  BANDEJA_UNDATED_KEY,
  LOGISTICS_STAGES,
  LOGISTICS_URGENCIES,
  productImageCandidates,
  productImageSrc,
  visibleLogisticsChannels,
  canConfirmStoreOrder,
  canMarkStoreDelivered,
  canMarkStoreReady,
  canMarkStoreShipped,
  isOwnStoreChannel,
  logisticsChannelDotClass,
  nextStoreStep,
  STORE_SHIPPING_CARRIERS,
  storeDeliverLabel,
  storeReadyLabel,
  storeShipInputError,
  storeStepSuccessCopy,
} from './logistics-inbox.ts';

test('la bandeja inicia mostrando todos los plazos', () => {
  assert.equal(DEFAULT_BANDEJA_URGENCY, null);
});

test('nombres cortos y colores por canal', () => {
  assert.equal(logisticsChannelLabel('falabella'), 'Falabella');
  assert.equal(logisticsChannelLabel('manual'), 'Tienda');
  assert.equal(logisticsChannelLabel('mercado_libre'), 'Mercado Libre');
  assert.deepEqual(visibleLogisticsChannels({ ripley: false }).map((item) => item.value), ['all', 'falabella', 'mercado_libre', 'limbo', 'reset', 'manual']);
  assert.equal(visibleLogisticsChannels().some((item) => item.value === 'ripley'), true);
  assert.match(logisticsChannelClass('ripley'), /violet/);
  assert.match(logisticsChannelClass('manual'), /teal/);
  assert.equal(logisticsQuantityLabel({ quantity: 6 }), 'x6');
  assert.equal(logisticsQuantityLabel({ quantity: 0 }), 'x1');
});

test('la entrega propia usa Express, no nosotros', () => {
  assert.equal(logisticsDeliveryLabel({ channelCode: 'manual', shipping: { type: 'envio', carrier: 'nosotros' } }), 'Express');
  assert.equal(logisticsDeliveryLabel({ channelCode: 'manual', shipping: { type: 'recojo' } }), 'Recojo');
  assert.equal(logisticsDeliveryLabel({ channelCode: 'falabella', shipping: {} }), 'Marketplace');
});

test('manual imprime siempre; Falabella imprime listo; Ripley confirma pero no imprime; enviados no imprimen', () => {
  assert.equal(canPrintLogisticsLabel({ channelCode: 'manual', fulfillmentStatus: 'pending' }), true);
  assert.equal(canPrintLogisticsLabel({ channelCode: 'manual', fulfillmentStatus: 'shipped' }), false);
  assert.equal(canPrintLogisticsLabel({ channelCode: 'falabella', fulfillmentStatus: 'pending', companyId: 1 }), false);
  assert.equal(canPrintLogisticsLabel({ channelCode: 'falabella', fulfillmentStatus: 'ready_to_ship', companyId: 1 }), true);
  assert.equal(canPrintLogisticsLabel({
    channelCode: 'mercado_libre', fulfillmentStatus: 'pending', companyId: 1, metadata: { shippingId: '900000030' },
  }), false);
  assert.equal(canPrintLogisticsLabel({
    channelCode: 'mercado_libre', fulfillmentStatus: 'ready_to_ship', companyId: 1,
    metadata: { shippingId: '900000031', shippingMode: 'me2', logisticType: 'drop_off', shippingSubstatus: 'ready_to_print' },
  }), true);
  assert.equal(canPrintLogisticsLabel({
    channelCode: 'mercado_libre', fulfillmentStatus: 'ready_to_ship', companyId: 1,
  }), false);
  assert.equal(canPrintLogisticsLabel({ channelCode: 'ripley', fulfillmentStatus: 'ready_to_ship', companyId: 1 }), false);
  assert.equal(canPrintLogisticsLabel({ channelCode: 'mercado_libre', fulfillmentStatus: 'preparing', companyId: 1, metadata: { shippingId: 'S1' } }), false);
  assert.equal(canPrintLogisticsLabel({ channelCode: 'mercado_libre', fulfillmentStatus: 'ready_to_ship', companyId: 1, metadata: { shippingId: 'S1', shippingMode: 'me2', logisticType: 'cross_docking', shippingSubstatus: 'ready_to_print' } }), true);
  assert.equal(canPrintLogisticsLabel({ channelCode: 'mercado_libre', fulfillmentStatus: 'ready_to_ship', companyId: 1, metadata: { shippingId: 'S1', logisticType: 'cross_docking', shippingSubstatus: 'ready_to_print' } }), false);
  assert.equal(canPrintLogisticsLabel({ channelCode: 'mercado_libre', fulfillmentStatus: 'ready_to_ship', companyId: 1, metadata: { shippingId: 'S1', shippingMode: 'me2', logisticType: 'cross_docking', shippingSubstatus: 'waiting_for_label_generation' } }), false);
  assert.equal(canPrintLogisticsLabel({ channelCode: 'mercado_libre', fulfillmentStatus: 'ready_to_ship', companyId: 1, metadata: { shippingId: 'S1', shippingMode: 'me2', logisticType: 'fulfillment', shippingSubstatus: 'ready_to_print' } }), false);
  assert.equal(logisticsRipleyLabelSoon({ channelCode: 'ripley', fulfillmentStatus: 'ready_to_ship', companyId: 1 }), false);
  assert.equal(logisticsRipleyLabelSoon({ channelCode: 'ripley', fulfillmentStatus: 'shipped', companyId: 1 }), false);
  assert.equal(RIPLEY_LABEL_SOON_COPY, 'Muy pronto.');
  assert.equal(canMarkFalabellaReady({
    channelCode: 'falabella', fulfillmentStatus: 'pending', companyId: 3, externalOrderId: 'F-1',
  }), true);
  assert.equal(canMarkFalabellaReady({
    channelCode: 'manual', fulfillmentStatus: 'pending', companyId: 3, externalOrderId: 'M-1',
  }), false);
  assert.equal(canMarkLogisticsReady({
    channelCode: 'ripley', fulfillmentStatus: 'pending', companyId: 2, externalOrderId: 'R-1',
  }), true);
  assert.equal(canMarkLogisticsReady({
    channelCode: 'ripley', fulfillmentStatus: 'preparing', companyId: 2, externalOrderId: 'R-1',
  }), true);
  assert.equal(canMarkLogisticsReady({
    channelCode: 'ripley', fulfillmentStatus: 'ready_to_ship', companyId: 2, externalOrderId: 'R-1',
  }), false);
  assert.equal(canMarkLogisticsReady({
    channelCode: 'mercado_libre', fulfillmentStatus: 'preparing', companyId: 2, externalOrderId: 'ML-1',
  }), false);
  assert.equal(logisticsRipleyLabelSoon({
    channelCode: 'ripley', fulfillmentStatus: 'pending', companyId: 2, externalOrderId: 'R-1',
  }), false);
  assert.equal(logisticsItemSku({ mainSku: 'HOG025', sku: 'S126718' }), 'HOG025');
  assert.equal(logisticsItemSku({ sku: 'HOG025', shopSku: 'S126718' }), 'HOG025');
});

test('la urgencia y el plazo se leen como en la bandeja Falabella', () => {
  const now = new Date('2026-09-02T15:00:00.000Z');
  assert.equal(logisticsUrgency({ promisedShippingAt: null }, now), 'later');
  assert.equal(logisticsUrgency({ promisedShippingAt: '2026-09-01T22:00:00.000Z' }, now), 'overdue');
  assert.equal(logisticsUrgency({ promisedShippingAt: '2026-09-02T14:00:00.000Z' }, now), 'today');
  assert.equal(logisticsUrgency({ promisedShippingAt: '2026-09-02T22:00:00.000Z' }, now), 'today');
  assert.equal(logisticsUrgency({ promisedShippingAt: '2026-09-03T17:00:00.000Z' }, now), 'tomorrow');
  assert.match(logisticsDeadlineLabel({ promisedShippingAt: '2026-09-01T22:00:00.000Z' }, now), /^Venció hace /);
  assert.match(logisticsDeadlineLabel({ promisedShippingAt: '2026-09-02T14:00:00.000Z' }, now), /^Hoy · /);
  assert.match(logisticsDeadlineLabel({ promisedShippingAt: '2026-09-02T22:00:00.000Z' }, now), /^Hoy · /);
  assert.match(logisticsDeadlineLabel({ promisedShippingAt: '2026-09-03T17:00:00.000Z' }, now), /^Mañana · /);
  assert.equal(logisticsDeadlineLabel({ promisedShippingAt: null }, now), 'Sin plazo');
  assert.equal(isActiveLogisticsDeadline({ promisedShippingAt: null }, now), false);
  assert.equal(isActiveLogisticsDeadline({ promisedShippingAt: '2026-09-01T22:00:00.000Z' }, now), true);
  assert.equal(isActiveLogisticsDeadline({ promisedShippingAt: '2026-09-02T14:00:00.000Z' }, now), true);
  assert.equal(isActiveLogisticsDeadline({ promisedShippingAt: '2026-09-02T22:00:00.000Z' }, now), true);
  assert.deepEqual(LOGISTICS_URGENCIES.map((item) => item.label), ['Vencidos', 'Vencen hoy', 'Vencen mañana', 'Próximos']);
  assert.deepEqual(BANDEJA_DEADLINE_FILTERS.map((item) => item.label), ['Vencen hoy', 'Vencen mañana']);
  assert.equal(bandejaDeadlineFilter('overdue'), null);
  assert.equal(bandejaDeadlineFilter('later'), null);
  assert.equal(bandejaDeadlineFilter(null), null);
  assert.equal(bandejaDeadlineFilter('today'), 'today');
  assert.equal(formatBandejaDeadlineDate('2026-09-07', now), '7 de setiembre');
  assert.equal(formatBandejaDeadlineDate('2026-09-08', now), '8 de setiembre');
  assert.deepEqual(
    laterBandejaDeadlineDates([
      { date: '2026-09-01', count: 5 },
      { date: '2026-09-02', count: 3 },
      { date: '2026-09-03', count: 1 },
      { date: '2026-09-07', count: 4 },
      { date: '2026-09-08', count: 2 },
    ], now).map((item) => item.date),
    ['2026-09-07', '2026-09-08'],
  );
  const groups = groupLogisticsByUrgency([
    { id: 1, promisedShippingAt: '2026-09-05T17:00:00.000Z' },
    { id: 2, promisedShippingAt: '2026-09-01T22:00:00.000Z' },
    { id: 3, promisedShippingAt: '2026-09-01T13:00:00.000Z' },
  ], now);
  assert.deepEqual(groups.map((group) => [group.urgency, group.orders.length]), [['overdue', 2], ['later', 1]]);
  assert.deepEqual(LOGISTICS_STAGES.map((item) => item.label), ['Pendientes', 'Listos para enviar', 'Enviados']);
});

test('el siguiente paso depende del canal, el estado y la impresión previa', () => {
  assert.deepEqual(logisticsNextStep({ channelCode: 'manual', fulfillmentStatus: 'pending' }), { kind: 'deliver', label: 'Marcar entregado' });
  assert.deepEqual(
    logisticsNextStep({ channelCode: 'manual', fulfillmentStatus: 'ready_to_ship', labelPrint: { printCount: 2 } }),
    { kind: 'deliver', label: 'Marcar entregado' },
  );
  assert.equal(canMarkLogisticsDelivered({ channelCode: 'manual', fulfillmentStatus: 'pending' }), true);
  assert.equal(canMarkLogisticsDelivered({ channelCode: 'falabella', fulfillmentStatus: 'pending' }), false);
  assert.equal(canPrintLogisticsLabel({ channelCode: 'manual', fulfillmentStatus: 'pending' }), true);
  assert.deepEqual(
    logisticsNextStep({ channelCode: 'falabella', fulfillmentStatus: 'pending', companyId: 1, externalOrderId: 'F-1' }),
    { kind: 'ready', label: 'Marcar listo' },
  );
  assert.deepEqual(logisticsNextStep({ channelCode: 'falabella', fulfillmentStatus: 'shipped', companyId: 1 }), { kind: 'view', label: 'Ver detalle' });
  assert.deepEqual(
    logisticsNextStep({ channelCode: 'mercado_libre', fulfillmentStatus: 'pending', companyId: 1 }),
    { kind: 'wait', label: 'Esperando etiqueta' },
  );
  assert.deepEqual(
    logisticsNextStep({
      channelCode: 'mercado_libre',
      fulfillmentStatus: 'ready_to_ship',
      companyId: 1,
      metadata: { shippingId: '900000031', shippingMode: 'me2', logisticType: 'drop_off', shippingSubstatus: 'ready_to_print' },
    }),
    { kind: 'print', label: 'Imprimir' },
  );
  assert.deepEqual(
    logisticsNextStep({ channelCode: 'ripley', fulfillmentStatus: 'pending', companyId: 1, externalOrderId: 'R-1' }),
    { kind: 'ready', label: 'Agendar recojo' },
  );
  assert.equal(logisticsReadyActionLabel({ channelCode: 'ripley' }), 'Agendar recojo');
  assert.equal(logisticsReadyActionLabel({ channelCode: 'falabella' }), 'Marcar listo');
  assert.equal(logisticsBulkReadyActionLabel([{ channelCode: 'ripley' }, { channelCode: 'ripley' }]), 'Agendar 2 recojos');
  assert.equal(logisticsBulkReadyActionLabel([{ channelCode: 'ripley' }, { channelCode: 'falabella' }]), 'Marcar 2 listos');
  assert.deepEqual(
    logisticsNextStep({ channelCode: 'ripley', fulfillmentStatus: 'ready_to_ship', companyId: 1 }),
    { kind: 'wait', label: 'Gestionar en Ripley' },
  );
  assert.deepEqual(
    logisticsNextStep({ channelCode: 'mercado_libre', fulfillmentStatus: 'preparing', companyId: 1, metadata: { shippingId: 'S1' } }),
    { kind: 'wait', label: 'Esperando etiqueta' },
  );
  assert.deepEqual(
    logisticsNextStep({ channelCode: 'mercado_libre', fulfillmentStatus: 'ready_to_ship', companyId: 1, metadata: { shippingId: 'S1', shippingMode: 'me2', logisticType: 'cross_docking', shippingSubstatus: 'ready_to_print' } }),
    { kind: 'print', label: 'Imprimir' },
  );
  assert.equal(labelWasPrinted({ labelPrint: { printCount: 1 } }), true);
  assert.equal(labelWasPrinted({ labelPrint: null }), false);
});

test('el flujo de despacho marca los pasos completados', () => {
  assert.deepEqual(
    logisticsFlowSteps({ channelCode: 'falabella', fulfillmentStatus: 'ready_to_ship', companyId: 1 }).map((step) => step.state),
    ['done', 'done', 'current'],
  );
  assert.deepEqual(
    logisticsFlowSteps({ channelCode: 'manual', fulfillmentStatus: 'pending', labelPrint: { printCount: 1 } }).map((step) => [step.label, step.state]),
    [['Empacar', 'current'], ['Entregar', 'todo']],
  );
  assert.deepEqual(
    logisticsFlowSteps({ channelCode: 'manual', fulfillmentStatus: 'shipped' }).map((step) => [step.label, step.state]),
    [['Empacar', 'done'], ['Entregar', 'done']],
  );
  assert.deepEqual(
    logisticsFlowSteps({ channelCode: 'ripley', fulfillmentStatus: 'pending', companyId: 1, externalOrderId: 'R-1' }).map((step) => [step.label, step.state]),
    [['Empacar', 'current'], ['Confirmar recojo', 'todo'], ['Etiqueta', 'todo']],
  );
  assert.deepEqual(
    logisticsFlowSteps({ channelCode: 'ripley', fulfillmentStatus: 'ready_to_ship', companyId: 1 }).map((step) => [step.label, step.state]),
    [['Empacar', 'done'], ['Confirmar recojo', 'done'], ['Etiqueta', 'todo']],
  );
});

test('Mercado Libre espera ME2 y luego habilita la etiqueta', () => {
  assert.match(
    logisticsFlowCopy({ channelCode: 'mercado_libre', fulfillmentStatus: 'pending', companyId: 1 }),
    /Espera a que Mercado Envíos/,
  );
  assert.match(
    logisticsFlowCopy({
      channelCode: 'mercado_libre',
      fulfillmentStatus: 'ready_to_ship',
      companyId: 1,
      metadata: {
        shippingId: '900000031',
        shippingMode: 'me2',
        logisticType: 'drop_off',
        shippingSubstatus: 'ready_to_print',
      },
    }),
    /habilitó la etiqueta/,
  );
  assert.deepEqual(
    logisticsFlowSteps({ channelCode: 'mercado_libre', fulfillmentStatus: 'ready_to_ship', companyId: 1 }).map((step) => step.label),
    ['Pedido confirmado', 'Etiqueta ME2', 'Despachar'],
  );
});

test('copy operativa de bandeja', () => {
  assert.equal(logisticsCountLabel('pending', 1), '1 pedido');
  assert.equal(logisticsCountLabel('ready', 2), '2 etiquetas');
  assert.equal(logisticsEmptyCopy('pending'), 'Nada que preparar con estos filtros.');
  assert.equal(logisticsEmptyCopy('ready'), 'No hay pedidos confirmados.');
  assert.equal(remainingReadyToPrint({ readyUnprinted: 3 }), 3);
  assert.equal(remainingReadyToPrint({ readyUnprinted: 0, ready: 27 }), 0);
  assert.equal(remainingReadyToPrint({ ready: 27 }), 27);
  assert.equal(remainingReadyToPrint({}), 0);
  assert.match(logisticsEmptyCopy('pending', 'today'), /Vencen hoy/);
  assert.match(logisticsEmptyCopy('pending', null, '8 de setiembre'), /8 de setiembre/);
  assert.equal(logisticsSkippedNotice([{ id: 1, reason: 'Ripley aún no tiene etiqueta.' }]), 'Ripley aún no tiene etiqueta.');
  assert.equal(logisticsPrintSuccessCopy({ labelCount: 1 }), 'Listo. 1 etiqueta.');
  assert.equal(logisticsPrintSuccessCopy({ labelCount: 3 }), 'Listo. 3 etiquetas.');
  assert.equal(logisticsBulkReadySummary(3, 0), '3 pedidos marcados listos para enviar.');
  assert.equal(logisticsBulkReadySummary(3, 1), '2 marcados; 1 no pudo actualizarse.');
  assert.match(logisticsBulkReadyConfirmCopy([
    { channelCode: 'falabella' },
    { channelCode: 'ripley' },
  ]), /Falabella confirma listo/);
  assert.match(logisticsBulkReadyConfirmCopy([{ channelCode: 'ripley' }]), /recojo en Mirakl/);
  assert.match(
    logisticsReadyConfirmCopy({ channelCode: 'ripley' }),
    /Mirakl/,
  );
  assert.match(
    logisticsReadySuccessCopy({ channelCode: 'ripley', externalOrderNumber: 'RP-10020' }),
    /RP-10020.*confirmado en Ripley/,
  );
  assert.match(
    logisticsReadySuccessCopy({ channelCode: 'falabella', externalOrderNumber: 'PV-10001' }),
    /imprimir la etiqueta/,
  );
});

test('los pedidos sin fecha prometida nunca muestran «null»: van a «Sin plazo» al final', () => {
  const now = new Date('2026-09-02T15:00:00.000Z');
  // El API antiguo mandaba String(null) como fecha del grupo sin plazo.
  const dates = [
    { date: 'null', count: 2 },
    { date: '2026-09-08', count: 1 },
    { date: null, count: 1 },
    { date: BANDEJA_UNDATED_KEY, count: 0 },
    { date: '2026-09-05', count: 3 },
  ];
  const later = laterBandejaDeadlineDates(dates, now);
  assert.deepEqual(later, [
    { date: '2026-09-05', count: 3 },
    { date: '2026-09-08', count: 1 },
    { date: BANDEJA_UNDATED_KEY, count: 3 },
  ]);
  assert.deepEqual(later.map((item) => formatBandejaDeadlineDate(item.date, now)), ['5 de setiembre', '8 de setiembre', 'Sin plazo']);
  assert.equal(formatBandejaDeadlineDate('null', now), 'Sin plazo');
  assert.equal(formatBandejaDeadlineDate(null, now), 'Sin plazo');
  assert.equal(bandejaDeadlineDateCount(dates, BANDEJA_UNDATED_KEY), 3);
  assert.deepEqual(laterBandejaDeadlineDates([{ date: null, count: 0 }], now), []);
  assert.deepEqual(laterBandejaGroup({ promisedShippingAt: null }, now), { key: BANDEJA_UNDATED_KEY, label: 'Sin plazo' });
  assert.deepEqual(laterBandejaGroup({ promisedShippingAt: '2026-09-05T17:00:00.000Z' }, now), { key: '2026-09-05', label: '5 de setiembre' });
});

test('un pedido de tienda con fecha derivada cae en los chips normales de fecha', () => {
  const now = new Date('2026-09-02T15:00:00.000Z');
  // Fecha prometida que el API deriva: siguiente día hábil, mediodía de Lima.
  assert.equal(logisticsUrgency({ channelCode: 'external', promisedShippingAt: '2026-09-03T17:00:00.000Z' }, now), 'tomorrow');
  assert.deepEqual(laterBandejaGroup({ channelCode: 'external', promisedShippingAt: '2026-09-07T17:00:00.000Z' }, now), { key: '2026-09-07', label: '7 de setiembre' });
});

test('marcar listo descuenta del chip «Sin plazo» al pedido sin fecha', () => {
  const inbox = {
    orders: [{ id: 20, promisedShippingAt: null }, { id: 21, promisedShippingAt: null }],
    counts: { pending: 2, ready: 0, readyUnprinted: 0, shipped: 0, dates: [{ date: BANDEJA_UNDATED_KEY, count: 2 }] },
    totalCount: 2,
  };
  assert.deepEqual(applyLogisticsReadyToInbox(inbox, [20]).counts.dates, [{ date: BANDEJA_UNDATED_KEY, count: 1 }]);
  assert.deepEqual(applyLogisticsReadyToInbox(inbox, [20, 21]).counts.dates, []);
});

test('marcar listo saca el pedido de pendientes y lo cuenta en listos', () => {
  const inbox = {
    orders: [
      { id: 10, promisedShippingAt: '2026-09-08T21:00:00.000Z' },
      { id: 11, promisedShippingAt: '2026-09-08T22:00:00.000Z' },
    ],
    counts: {
      pending: 52,
      ready: 3,
      readyUnprinted: 1,
      shipped: 10,
      dates: [{ date: '2026-09-08', count: 2 }],
    },
    totalCount: 52,
  };
  const next = applyLogisticsReadyToInbox(inbox, [10]);
  assert.deepEqual(next.orders.map((order) => order.id), [11]);
  assert.equal(next.counts.pending, 51);
  assert.equal(next.counts.ready, 4);
  assert.equal(next.counts.readyUnprinted, 2);
  assert.equal(next.totalCount, 51);
  assert.deepEqual(next.counts.dates, [{ date: '2026-09-08', count: 1 }]);
  assert.equal(applyLogisticsReadyToInbox(inbox, [99]), inbox);
});

test('marcar entregado saca el pedido propio de la bandeja abierta', () => {
  const inbox = {
    orders: [
      { id: 10, promisedShippingAt: '2026-09-08T21:00:00.000Z', fulfillmentStatus: 'pending' },
      { id: 11, promisedShippingAt: '2026-09-08T22:00:00.000Z', fulfillmentStatus: 'ready_to_ship' },
      { id: 12, promisedShippingAt: '2026-09-08T23:00:00.000Z', fulfillmentStatus: 'ready_to_ship', labelPrint: { printCount: 1 } },
    ],
    counts: {
      pending: 4,
      ready: 3,
      readyUnprinted: 2,
      shipped: 10,
      dates: [{ date: '2026-09-08', count: 2 }],
    },
    totalCount: 7,
  };
  const next = applyLogisticsDeliveredToInbox(inbox, [10, 11]);
  assert.deepEqual(next.orders.map((order) => order.id), [12]);
  assert.equal(next.counts.pending, 3);
  assert.equal(next.counts.ready, 2);
  assert.equal(next.counts.readyUnprinted, 1);
  assert.equal(next.counts.shipped, 12);
  assert.equal(next.totalCount, 5);
  assert.equal(logisticsDeliverSuccessCopy({ externalOrderNumber: 'QNC-10010' }), 'QNC-10010 quedó entregado.');
  assert.equal(logisticsBulkDeliverSummary(2, 0), '2 pedidos marcados como entregados.');
});

test('el filtro de etapa resume plazo y lo que falta imprimir', () => {
  const now = new Date('2026-09-02T15:00:00.000Z');
  const pending = [
    { channelCode: 'falabella', fulfillmentStatus: 'pending', companyId: 1, externalOrderId: 'F-1', promisedShippingAt: '2026-09-02T22:00:00.000Z' },
    { channelCode: 'falabella', fulfillmentStatus: 'pending', companyId: 1, externalOrderId: 'F-2', promisedShippingAt: '2026-09-02T23:00:00.000Z' },
    { channelCode: 'ripley', fulfillmentStatus: 'pending', companyId: 2, promisedShippingAt: '2026-09-03T17:00:00.000Z' },
    { channelCode: 'manual', fulfillmentStatus: 'pending', promisedShippingAt: '2026-09-05T17:00:00.000Z' },
    { channelCode: 'manual', fulfillmentStatus: 'pending', promisedShippingAt: '2026-09-01T22:00:00.000Z' },
  ];
  const ready = [
    { channelCode: 'falabella', fulfillmentStatus: 'ready_to_ship', companyId: 1 },
    { channelCode: 'manual', fulfillmentStatus: 'pending', labelPrint: { printCount: 1 } },
  ];
  assert.equal(pendingDeadlineHelper(pending, now), '1 vencido · 2 hoy · 1 mañana');
  assert.equal(readyPrintHelper(ready), '1 por imprimir');
  assert.equal(readyPrintHelper([{ channelCode: 'manual', fulfillmentStatus: 'pending', labelPrint: { printCount: 2 } }]), 'Ya impresa');
  assert.match(logisticsUpdatedClock(new Date('2026-09-02T15:32:00.000Z')), /10:32/);
});

test('la pestaña de impresión muestra una hoja de etiquetas, no un texto suelto', () => {
  const html = pdfPreviewLoadingHtml(3);
  assert.match(html, /Armando las etiquetas/);
  assert.match(html, /0 de 3/);
  assert.match(html, /class="press"/);
  assert.match(html, /class="head"/);
  assert.match(html, /id="print-progress-bar"/);
  assert.equal(pdfPreviewLoadingHtml(1).includes('0 de 1'), true);
  assert.equal(pdfPreviewLoadingHtml(0).includes('0 etiqueta'), false);
});

test('actualiza la pestaña con la etiqueta y el pedido en curso', () => {
  const nodes = new Map([
    ['print-progress-title', { textContent: '', style: { setProperty() {} } }],
    ['print-progress-detail', { textContent: '', style: { setProperty() {} } }],
    ['print-progress-count', { textContent: '', style: { setProperty() {} } }],
    ['print-progress-bar', { textContent: '', style: { setProperty(name, value) { this[name] = value; } } }],
  ]);
  const preview = {
    closed: false,
    document: {
      title: '',
      getElementById(id) { return nodes.get(id) || null; },
    },
  };
  updatePdfPreviewProgress(preview, { current: 18, total: 64, orderNumber: 'PV-10018' });
  assert.equal(nodes.get('print-progress-title').textContent, 'Armando la etiqueta 18 de 64');
  assert.equal(nodes.get('print-progress-detail').textContent, 'Pedido PV-10018');
  assert.equal(nodes.get('print-progress-count').textContent, '18 de 64');
  assert.equal(nodes.get('print-progress-bar').style['--progress'], '28%');
  assert.equal(preview.document.title, 'Etiqueta 18 de 64');
});

test('el PDF de bandeja se abre en otra pestaña y no se descarga', () => {
  const opened = [];
  const downloads = [];
  const preview = {
    closed: false,
    opener: {},
    location: { href: '', replace(url) { this.href = url; } },
    document: { open() {}, write() {}, close() {} },
  };
  const previousWindow = globalThis.window;
  const previousDocument = globalThis.document;
  const createObjectURL = URL.createObjectURL;
  const revokeObjectURL = URL.revokeObjectURL;
  globalThis.window = {
    open(url, target) {
      opened.push({ url, target });
      return preview;
    },
    setTimeout(fn) { return globalThis.setTimeout(fn, 0); },
  };
  globalThis.document = {
    createElement() {
      return {
        set href(_) {},
        set download(_) { downloads.push('download'); },
        click() { downloads.push('click'); },
      };
    },
  };
  URL.createObjectURL = () => 'blob:pdf';
  URL.revokeObjectURL = () => {};
  try {
    const tab = openPdfPreviewTab();
    assert.equal(tab, preview);
    assert.equal(opened[0]?.url, '');
    assert.equal(opened[0]?.target, '_blank');
    assert.equal(showPdfInTab(tab, Buffer.from('%PDF').toString('base64')), true);
    assert.equal(preview.location.href, 'blob:pdf');
    assert.deepEqual(downloads, []);
  } finally {
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

test('las imágenes de Falabella y Ripley pasan por el proxy del catálogo', () => {
  assert.equal(productImageSrc('https://cdn.example/p.jpg'), 'https://cdn.example/p.jpg');
  assert.match(productImageSrc('', 'ABC123'), /^\/catalog\/image\?url=https%3A%2F%2Fmedia\.falabella\.com/);
  assert.match(
    productImageSrc('https://home.ripley.com.pe/desk.jpg'),
    /^\/catalog\/image\?url=https%3A%2F%2Fhome\.ripley\.com\.pe/,
  );
  assert.equal(productImageSrc('', ''), '');
});

test('conserva la foto del SKU como alternativa cuando falla la URL del pedido', () => {
  assert.deepEqual(
    productImageCandidates('https://media.falabella.com/falabellaPE/antigua_01', 'ABC123'),
    [
      '/catalog/image?url=https%3A%2F%2Fmedia.falabella.com%2FfalabellaPE%2Fantigua_01',
      '/catalog/image?url=https%3A%2F%2Fmedia.falabella.com%2FfalabellaPE%2FABC123_01',
      '/catalog/image?url=https%3A%2F%2Fmedia.falabella.com%2FfalabellaPE%2FABC123_1',
    ],
  );
});

test('el despacho ME2 lo hace el vendedor (drop off y cross docking)', () => {
  assert.equal(sellerDispatchesMercadoLibre('drop_off'), true);
  assert.equal(sellerDispatchesMercadoLibre('xd_drop_off'), true);
  assert.equal(sellerDispatchesMercadoLibre('self_service'), true);
  assert.equal(sellerDispatchesMercadoLibre('cross_docking'), true);
  assert.equal(sellerDispatchesMercadoLibre('fulfillment'), false);
  assert.equal(sellerDispatchesMercadoLibre(null), false);
  assert.match(mercadoLibreDispatchCopy('me2', 'drop_off'), /Tú despachas/);
  assert.match(mercadoLibreDispatchCopy('me2', 'cross_docking'), /punto de Mercado Envíos/);
  assert.match(mercadoLibreDispatchCopy('custom', null), /coordina la entrega/);
  assert.match(mercadoLibreDispatchCopy('me2', 'fulfillment'), /Mercado Envíos/);
});

test('la etiqueta operativa distingue despacho propio de coordinación', () => {
  assert.equal(mercadoLibreDispatchLabel('me2', 'drop_off'), 'Despachas tú');
  assert.equal(mercadoLibreDispatchLabel('custom', null), 'Coordina entrega');
  assert.equal(mercadoLibreDispatchLabel('me2', 'fulfillment'), null);
  assert.equal(mercadoLibreDispatchLabel(null, null), null);
});

test('la fila usa distrito/ciudad y la dirección completa para el tooltip', () => {
  assert.equal(logisticsAddressShort({ city: 'Chorrillos', region: 'Lima Metropolitana' }), 'Chorrillos');
  assert.equal(logisticsAddressShort({ district: 'Ate', city: 'Lima' }), 'Ate');
  assert.equal(
    logisticsAddressTitle({ address: 'Av. La roncadora', city: 'Ate', region: 'Lima Metropolitana' }),
    'Av. La roncadora · Ate · Lima Metropolitana',
  );
  assert.equal(logisticsAddressShort(null), '');
  assert.equal(logisticsAddressTitle({}), '');
});

test('resume la dirección de entrega para la fila de la bandeja', () => {
  assert.equal(
    logisticsAddressSummary({ city: 'Chorrillos', region: 'Lima Metropolitana' }),
    'Chorrillos · Lima Metropolitana',
  );
  assert.equal(
    logisticsAddressSummary({ district: 'Villa El Salvador', city: 'Lima', region: 'Lima' }),
    'Villa El Salvador · Lima',
  );
  assert.equal(logisticsAddressSummary({}), '');
  assert.equal(logisticsAddressSummary(null), '');
});

test('permite imprimir envíos web sin ofrecer etiquetas para recojo o cancelación', () => {
  const delivery = { channelCode: 'external', fulfillmentStatus: 'ready_to_ship', shipping: { type: 'envio' } };
  assert.equal(canPrintLogisticsLabel(delivery), true);
  assert.equal(canPrintLogisticsLabel({ ...delivery, shipping: { type: 'recojo' } }), false);
  assert.equal(canPrintLogisticsLabel({ ...delivery, metadata: { storeCancellationHoldAt: '2026-11-28T00:00:00Z' } }), false);
  assert.equal(canPrintLogisticsLabel({ ...delivery, orderStatus: 'cancelled' }), false);
});

test('marca como Shalom solo los envíos de la tienda por Shaloom', async () => {
  const { isShalomShipment } = await import('./logistics-inbox.ts');
  assert.equal(isShalomShipment({ channelCode: 'manual', shipping: { type: 'envio', carrier: 'shaloom' } }), true);
  assert.equal(isShalomShipment({ channelCode: 'manual', metadata: { delivery: 'envio', shippingCarrier: 'shaloom' } }), true);
  assert.equal(isShalomShipment({ channelCode: 'manual', shipping: { type: 'envio', carrier: 'marvisuar' } }), false);
  assert.equal(isShalomShipment({ channelCode: 'manual', shipping: { type: 'recojo', carrier: 'shaloom' } }), false);
});

test('la tienda propia agrupa venta manual y pedidos web', () => {
  assert.equal(isOwnStoreChannel('manual'), true);
  assert.equal(isOwnStoreChannel('external'), true);
  assert.equal(isOwnStoreChannel('falabella'), false);
  assert.equal(logisticsChannelLabel('external'), 'Tienda');
  assert.equal(logisticsChannelClass('external'), logisticsChannelClass('manual'));
  assert.equal(logisticsChannelDotClass('external'), logisticsChannelDotClass('manual'));
});

test('los pedidos web imprimen guía pero no heredan el entregado manual', () => {
  const order = { channelCode: 'external', fulfillmentStatus: 'pending', shipping: { type: 'envio' } };
  assert.equal(canPrintLogisticsLabel(order), true);
  assert.equal(canMarkLogisticsDelivered(order), false);
  assert.equal(canPrintLogisticsLabel({ ...order, fulfillmentStatus: 'shipped' }), false);
});

test('pasos de despacho de un pedido web con envío', () => {
  const base = { channelCode: 'external', shipping: { type: 'envio' } };
  assert.deepEqual(nextStoreStep({ ...base, fulfillmentStatus: 'pending' }), { step: 'confirm', label: 'Confirmar' });
  assert.deepEqual(nextStoreStep({ ...base, fulfillmentStatus: 'preparing' }), { step: 'ready', label: 'Listo' });
  assert.deepEqual(nextStoreStep({ ...base, fulfillmentStatus: 'ready_to_ship' }), { step: 'ship', label: 'Enviado' });
  assert.deepEqual(nextStoreStep({ ...base, fulfillmentStatus: 'shipped' }), { step: 'deliver', label: 'Entregado' });
  assert.equal(nextStoreStep({ ...base, fulfillmentStatus: 'delivered' }), null);
  assert.equal(nextStoreStep({ ...base, fulfillmentStatus: 'cancelled' }), null);
  assert.equal(canConfirmStoreOrder({ ...base, fulfillmentStatus: 'pending' }), true);
  assert.equal(canMarkStoreReady({ ...base, fulfillmentStatus: 'preparing' }), true);
  assert.equal(canMarkStoreShipped({ ...base, fulfillmentStatus: 'ready_to_ship' }), true);
  assert.equal(canMarkStoreDelivered({ ...base, fulfillmentStatus: 'ready_to_ship' }), false);
});

test('el recojo salta Enviado y usa Listo para recoger / Recogido', () => {
  const base = { channelCode: 'external', shipping: { type: 'recojo' } };
  assert.equal(storeReadyLabel(base), 'Listo para recoger');
  assert.equal(storeDeliverLabel(base), 'Recogido');
  assert.equal(canMarkStoreShipped({ ...base, fulfillmentStatus: 'ready_to_ship' }), false);
  assert.deepEqual(nextStoreStep({ ...base, fulfillmentStatus: 'ready_to_ship' }), { step: 'deliver', label: 'Recogido' });
  assert.equal(storeStepSuccessCopy('ready', { ...base, externalOrderNumber: 'L-1' }), 'L-1 está listo para recoger.');
  assert.deepEqual(logisticsFlowSteps({ ...base, fulfillmentStatus: 'ready_to_ship' }).map((step) => step.label), ['Confirmar', 'Preparar', 'Recoger']);
});

test('los pasos de tienda no aplican a otros canales', () => {
  for (const channelCode of ['manual', 'falabella', 'ripley', 'mercado_libre']) {
    assert.equal(nextStoreStep({ channelCode, fulfillmentStatus: 'pending' }), null);
  }
});

test('la siguiente acción de bandeja de un pedido web es su paso de tienda', () => {
  const order = { channelCode: 'external', fulfillmentStatus: 'shipped', shipping: { type: 'envio' } };
  assert.deepEqual(logisticsNextStep(order), { kind: 'store', step: 'deliver', label: 'Entregado' });
  assert.deepEqual(logisticsNextStep({ ...order, fulfillmentStatus: 'delivered' }), { kind: 'view', label: 'Ver detalle' });
  assert.deepEqual(logisticsNextStep({ ...order, fulfillmentStatus: 'pending' }), { kind: 'store', step: 'confirm', label: 'Confirmar' });
  assert.deepEqual(
    logisticsFlowSteps({ ...order, fulfillmentStatus: 'ready_to_ship' }).map((step) => [step.label, step.state]),
    [['Confirmar', 'done'], ['Preparar', 'done'], ['Enviar', 'current'], ['Entregar', 'todo']],
  );
  assert.match(logisticsFlowCopy({ ...order, fulfillmentStatus: 'pending' }), /Confírmalo/);
  assert.match(logisticsFlowCopy({ ...order, fulfillmentStatus: 'ready_to_ship' }), /seguimiento/);
});

test('el formulario de enviado exige transportista y URL válida', () => {
  assert.deepEqual(STORE_SHIPPING_CARRIERS.map((carrier) => carrier.value), ['shaloom', 'olva', 'marvisuar', 'dinsides', 'nosotros', 'otro']);
  assert.equal(storeShipInputError({ carrier: '', trackingNumber: '', trackingUrl: '' }), 'Elige el transportista.');
  assert.match(storeShipInputError({ carrier: 'olva', trackingNumber: '1', trackingUrl: 'olva.pe/x' }), /http/);
  assert.equal(storeShipInputError({ carrier: 'shaloom', trackingNumber: 'ABC', trackingUrl: 'https://shalom.pe/t/ABC' }), null);
  assert.equal(storeShipInputError({ carrier: 'nosotros', trackingNumber: '', trackingUrl: '' }), null);
});

test('logisticsArrivalLabel muestra cuándo apareció el pedido en hora de Lima', () => {
  const now = new Date('2026-12-03T22:30:00Z'); // 17:30 Lima
  const today = logisticsArrivalLabel('2026-12-03T21:52:00Z', now);
  assert.match(today, /^Llegó 4:52/);
  assert.match(logisticsArrivalLabel('2026-12-03T03:00:00Z', now), /^Llegó ayer · 10:00/);
  assert.match(logisticsArrivalLabel('2026-11-28T15:00:00Z', now), /^Llegó 28 nov/);
  assert.equal(logisticsArrivalLabel(null, now), '');
});
