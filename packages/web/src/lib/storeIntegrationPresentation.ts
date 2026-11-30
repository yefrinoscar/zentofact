// Textos de la sección Tienda web (Empresas → Canales).

export type PingDelivery = { status: string; statusCode?: number | null; error?: string | null };

export function pingMessage(delivery: PingDelivery | null): string {
  if (!delivery) return 'Evento en cola; se enviará en unos segundos.';
  const reason = delivery.error || (delivery.statusCode ? `HTTP ${delivery.statusCode}` : 'sin respuesta');
  switch (delivery.status) {
    case 'delivered':
      return `La tienda respondió ${delivery.statusCode}.`;
    case 'pending':
      return `La tienda no lo aceptó: ${reason}. Se reintentará.`;
    case 'disabled':
      return `La tienda respondió ${reason}: webhook desactivado. Revisa la URL y reactívalo.`;
    case 'failed':
      return `La tienda no lo aceptó: ${reason}. Reintentos agotados.`;
    case 'postponed':
      return 'La integración está desactivada; el evento se enviará al activarla.';
    default:
      return `Resultado: ${delivery.status}.`;
  }
}
