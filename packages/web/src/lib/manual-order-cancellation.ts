/**
 * Por qué un vendedor no puede cancelar su venta, o null si puede. El servidor
 * repite estas reglas (assertSalespersonCanCancel) y decide.
 */
export function salespersonCancelBlocker(sale: {
  paymentStatus?: string | null;
  fulfillmentStatus?: string | null;
  documentStatus?: string | null;
  shipmentState?: string | null;
}): string | null {
  if (['shipped', 'delivered'].includes(sale.fulfillmentStatus || '')
    || (sale.shipmentState && !['registrado', 'anulado'].includes(sale.shipmentState))) return 'El paquete ya está con el courier';
  if (sale.paymentStatus !== 'pending') return 'La venta ya tiene un pago registrado';
  if (['issued', 'accepted', 'rejected'].includes(sale.documentStatus || '')) return 'La venta ya tiene un comprobante';
  return null;
}

export function canCancelManualOrder(order: {
  channelCode: string;
  orderStatus: string;
  fulfillmentStatus: string;
}): boolean {
  return order.channelCode === 'manual'
    && !['cancelled', 'failed'].includes(order.orderStatus)
    && !['cancelled', 'returned', 'failed'].includes(order.fulfillmentStatus);
}
