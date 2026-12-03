import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DETAIL_HEADER,
  ORDERS_HEADER,
  SUMMARY_HEADER,
  detailRows,
  exportFilename,
  orderRows,
  summaryRows,
} from './salesperson-earnings-export.ts';

const sale = {
  orderId: 7,
  orderNumber: 'PED-0007',
  soldAt: '2026-11-30T20:15:00.000Z',
  customerName: 'Ana Díaz',
  total: 150.456,
  commission: 12,
  commissionRule: 'partial',
  linesWithoutCommission: 1,
  salespersonId: 'u1',
  salespersonName: 'Lucía',
  paymentStatus: 'paid',
  fulfillmentStatus: null,
  units: 3,
  items: [
    { name: 'Polo negro', sku: 'PN-1', quantity: 2, unitCommission: 6, unitPrice: 59.9, lineTotal: 110.456 },
    { name: 'Gorra', sku: null, quantity: 1, unitCommission: null },
  ],
};

test('resumen por vendedor con números exportables', () => {
  const rows = summaryRows([{
    userId: 'u1',
    name: 'Lucía',
    email: 'lucia@example.com',
    active: false,
    commissionPercent: 5,
    ordersCount: 1,
    unitsSold: 3,
    salesTotal: 150.456,
    commission: 12,
    paidCommission: 12,
    commissionShare: 0.07976,
    averageTicket: null,
    percentOrders: 0,
    incompleteOrders: 1,
    linesWithoutCommission: 1,
    otherCurrencyOrders: 0,
    lastSaleAt: '2026-11-30T20:15:00.000Z',
  }]);
  assert.deepEqual(rows[0], SUMMARY_HEADER);
  assert.deepEqual(rows[1], ['Lucía', 'lucia@example.com', 'Inactivo', 1, 3, 150.46, 12, 12, 8, null, 5, 1, '30/11/2026 15:15']);
});

test('pedidos con fecha de Lima, productos y regla legible', () => {
  const rows = orderRows([sale]);
  assert.deepEqual(rows[0], ORDERS_HEADER);
  assert.deepEqual(rows[1], [
    '30/11/2026 15:15', 'PED-0007', 'Ana Díaz', 'Lucía', 3,
    'Polo negro ×2, Gorra ×1', 150.46, 12, 'Faltan productos', 'Pagado',
  ]);
});

test('detalle con una fila por producto y comisión de línea', () => {
  const rows = detailRows([sale]);
  assert.deepEqual(rows[0], DETAIL_HEADER);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[1].slice(3), ['Polo negro', 'PN-1', 2, 59.9, 110.46, 6, 12, 'Pagado']);
  assert.deepEqual(rows[2].slice(3), ['Gorra', '', 1, null, null, null, null, 'Pagado']);
});

test('nombre de archivo con el periodo', () => {
  assert.equal(exportFilename({ from: '2026-11-01', to: '2026-11-30' }), 'vendedores_2026-11-01_2026-11-30.xlsx');
});
