import { useState, type FormEvent, type ReactNode } from 'react';
import { useMutation } from '@tanstack/react-query';
import { AlertCircle, Ban, CalendarClock, ExternalLink, Hash, Link2, Loader2, MapPin, MessageSquareText, Printer, Receipt, Truck } from 'lucide-react';
import api from '../../lib/api';
import {
  canLinkDinsidesShipment,
  dinsidesAutoError,
  dinsidesCancellation,
  dinsidesCancelledByLabel,
  dinsidesScheduledAt,
  dinsidesScheduleLabel,
  DINSIDES_STATE_LABELS,
  DINSIDES_TURNO_LABELS,
  dinsidesStateTone,
  dinsidesTimeline,
  dinsidesUnconfirmedCreation,
  formatPrice,
  formatShippingDate,
  isDinsidesNeverCreated,
  type DinsidesLinkResult,
  type DinsidesPendingCancellation,
  type DinsidesShipment,
  type DinsidesState,
  type DinsidesUnconfirmedCreation,
} from '../../lib/dinsides';
import { useDinsidesInboxAccounts } from '../DinsidesShipmentControl';
import { openPdfPreviewTab, PDF_POPUP_BLOCKED_COPY, showPdfInTab } from '../../lib/logistics-inbox';
import { Alert, AlertDescription, AlertTitle } from '../ui/alert';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { EmptyValue, PropertyRow, PropertySection, StatusDot, type StatusTone } from './OrderDetailParts';

const TONE: Record<ReturnType<typeof dinsidesStateTone>, StatusTone> = {
  neutral: 'neutral',
  progress: 'info',
  done: 'success',
  problem: 'danger',
};

const limaDateTime = new Intl.DateTimeFormat('es-PE', {
  timeZone: 'America/Lima',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

/** «lun 7 dic · 14:05» en hora de Lima. */
function formatLimaDateTime(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const parts = limaDateTime.formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((item) => item.type === type)?.value || '';
  return `${part('weekday')} ${part('day')} ${part('month')}`.replace(/\./g, '') + ` · ${part('hour')}:${part('minute')}`;
}

function stateLabel(state: DinsidesState) {
  return DINSIDES_STATE_LABELS[state] || state;
}

/** El pedido se canceló sin saber si Dinsides llegó a crear el envío. */
function UnconfirmedCreationNotice({ creation }: { creation: DinsidesUnconfirmedCreation }) {
  if (creation.status === 'pendiente') {
    return <PropertyRow icon={<Truck />} label="Creación">Comprobando en Dinsides si el envío se creó</PropertyRow>;
  }
  return (
    <Alert variant="destructive" className="mx-2 mb-2 w-auto rounded-md">
      <AlertCircle />
      <AlertTitle>No se pudo confirmar si el envío se creó</AlertTitle>
      <AlertDescription className="[&_p:not(:last-child)]:mb-1">
        <p>Revísalo en Dinsides y anúlalo si existe, para que el paquete no salga.</p>
        {creation.referencia && <p>Referencia: {creation.referencia}</p>}
      </AlertDescription>
    </Alert>
  );
}

/**
 * «Envío Dinsides» en el resumen del pedido: código, estado, salida, costo y la
 * línea de tiempo de `metadata.dinsides`. Solo para envíos de Dinsides.
 */
export function DinsidesTrackingSection({
  orderId,
  shipment,
  pendingCancellation,
  unconfirmedCreation,
  orderCancelled,
  renderCode,
  onError,
}: {
  orderId: number;
  shipment: DinsidesShipment;
  /** El pedido se canceló y el envío sigue abierto en Dinsides. */
  pendingCancellation: DinsidesPendingCancellation | null;
  /** El envío guardado está anulado y otro posterior quedó sin confirmar. */
  unconfirmedCreation: DinsidesUnconfirmedCreation | null;
  /** Con el pedido cancelado no se imprime la etiqueta. */
  orderCancelled: boolean;
  /** Muestra el código (el detalle pasa su valor copiable). */
  renderCode: (code: string) => ReactNode;
  onError: (message: string) => void;
}) {
  const [printing, setPrinting] = useState(false);
  const timeline = dinsidesTimeline(shipment);
  const cancelled = shipment.estado === 'anulado';
  const cancellation = dinsidesCancellation(shipment);
  const previous = (shipment.historial || []).filter((item) => item?.codigo);
  const departure = [
    formatShippingDate(shipment.fechaEnvio) ? `Sale ${formatShippingDate(shipment.fechaEnvio)}` : '',
    shipment.turno ? `turno ${DINSIDES_TURNO_LABELS[shipment.turno].toLowerCase()}` : '',
  ].filter(Boolean).join(' · ');

  const printLabel = async () => {
    setPrinting(true);
    const preview = openPdfPreviewTab(1);
    try {
      const label = await api.dinsidesLabel(orderId);
      if (!showPdfInTab(preview, label.base64)) onError(PDF_POPUP_BLOCKED_COPY);
    } catch (error: any) {
      preview?.close();
      onError(error?.message || 'No se pudo bajar la etiqueta de Dinsides.');
    } finally {
      setPrinting(false);
    }
  };

  return (
    <PropertySection
      id="order-dinsides"
      title="Envío Dinsides"
      aside={(
        <>
          {shipment.modo === 'test' && (
            <Badge variant="outline" className="rounded-md border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300">Modo prueba</Badge>
          )}
          {!cancelled && !orderCancelled && (
            <Button type="button" size="sm" variant="outline" onClick={() => void printLabel()} disabled={printing}>
              {printing ? <Loader2 className="animate-spin" data-icon="inline-start" /> : <Printer data-icon="inline-start" />}
              Etiqueta
            </Button>
          )}
        </>
      )}
    >
      {unconfirmedCreation && <UnconfirmedCreationNotice creation={unconfirmedCreation} />}
      {pendingCancellation?.status === 'revision' && (
        <Alert variant="destructive" className="mx-2 mb-2 w-auto rounded-md">
          <AlertCircle />
          <AlertTitle>Dinsides no aceptó la anulación</AlertTitle>
          <AlertDescription className="[&_p:not(:last-child)]:mb-1">
            <p>El pedido está cancelado, pero el envío sigue activo. Comunícate con Dinsides para que el paquete no salga.</p>
            {pendingCancellation.error && <p>Respuesta: {pendingCancellation.error}</p>}
          </AlertDescription>
        </Alert>
      )}
      <PropertyRow icon={<Hash />} label="Código">
        <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
          {renderCode(shipment.codigo)}
          {shipment.asociado && (
            <span className="text-xs text-muted-foreground" title="Creado en el portal de Dinsides y asociado al pedido">
              Asociado{shipment.asociadoEn && formatLimaDateTime(shipment.asociadoEn) ? ` · ${formatLimaDateTime(shipment.asociadoEn)}` : ''}
            </span>
          )}
        </span>
      </PropertyRow>
      <PropertyRow icon={<Truck />} label="Estado">
        <span className="inline-flex items-center gap-2">
          <StatusDot tone={TONE[dinsidesStateTone(shipment.estado)]} className="size-2" />
          <span className="font-medium">{stateLabel(shipment.estado)}</span>
        </span>
      </PropertyRow>
      {pendingCancellation && pendingCancellation.status !== 'revision' && (
        <PropertyRow icon={<Ban />} label="Anulación" align="start">
          {pendingCancellation.status === 'pendiente' ? (
            <>
              Zentofact sigue intentando anular el envío en Dinsides
              {pendingCancellation.error && <span className="block text-xs text-muted-foreground">Último error: {pendingCancellation.error}</span>}
            </>
          ) : 'Anulación en Dinsides pendiente'}
        </PropertyRow>
      )}
      {cancellation && (
        <PropertyRow icon={<Ban />} label="Anulado por" align="start">
          {dinsidesCancelledByLabel(cancellation) || <EmptyValue>Sin dato</EmptyValue>}
          {cancellation.origin === 'dinsides' && (
            <span className="block text-xs text-muted-foreground">Se anuló en Dinsides o desde su panel, no desde Zentofact</span>
          )}
        </PropertyRow>
      )}
      {cancellation?.reason && <PropertyRow icon={<MessageSquareText />} label="Motivo">{cancellation.reason}</PropertyRow>}
      <PropertyRow icon={<CalendarClock />} label="Salida">{departure || <EmptyValue>Sin fecha</EmptyValue>}</PropertyRow>
      <PropertyRow icon={<Receipt />} label="Costo Dinsides">
        {shipment.precio ? <span className="tabular-nums">{formatPrice(shipment.precio)}</span> : <EmptyValue>Sin costo</EmptyValue>}
      </PropertyRow>
      {shipment.distrito && <PropertyRow icon={<MapPin />} label="Distrito">{shipment.distrito}</PropertyRow>}
      {shipment.trackingUrl && (
        <PropertyRow icon={<ExternalLink />} label="Seguimiento">
          <a href={shipment.trackingUrl} target="_blank" rel="noopener noreferrer" className="font-medium underline-offset-2 hover:underline">
            Ver seguimiento en Dinsides
          </a>
        </PropertyRow>
      )}

      {timeline.length > 0 && (
        <ol aria-label="Seguimiento Dinsides" className="mt-2 px-2">
          {timeline.map((event, index) => (
            <li key={`${event.estado}-${event.en}`} className="relative grid grid-cols-[1rem_minmax(0,1fr)_auto] gap-x-3 pb-3 last:pb-0">
              {index < timeline.length - 1 && (
                <span aria-hidden="true" className="absolute top-4 bottom-0 left-[7.5px] w-px bg-border" />
              )}
              <span className="mt-1 grid size-4 place-items-center">
                <StatusDot tone={TONE[dinsidesStateTone(event.estado)]} className="size-2 ring-4 ring-background" />
              </span>
              <span className="text-sm leading-6">
                {stateLabel(event.estado)}
                {event.fuente === 'simulado' && <span className="ml-2 text-xs text-muted-foreground">simulado</span>}
              </span>
              <time dateTime={event.en} className="text-xs leading-6 tabular-nums text-muted-foreground">{formatLimaDateTime(event.en)}</time>
            </li>
          ))}
        </ol>
      )}

      {previous.length > 0 && (
        <p className="mt-2 px-2 text-xs text-muted-foreground">
          {previous.map((item) => `Envío anterior ${item.codigo} anulado`).join(' · ')}
        </p>
      )}
    </PropertySection>
  );
}

type LinkableOrder = Parameters<typeof canLinkDinsidesShipment>[0] & { id: number; externalOrderNumber?: string | null };

/**
 * «Asociar envío Dinsides» en el detalle del pedido: para envíos creados a mano
 * en el portal de Dinsides. Solo aparece si la empresa tiene Dinsides activo y
 * el pedido no tiene envío vigente; el servidor lee el envío y avanza el despacho
 * de la tienda web (en una venta registrada solo guarda el estado).
 */
export function DinsidesLinkSection({
  order,
  onLinked,
}: {
  order: LinkableOrder;
  onLinked: (result: DinsidesLinkResult) => void | Promise<void>;
}) {
  const accounts = useDinsidesInboxAccounts().data;
  const [open, setOpen] = useState(false);
  const [codigo, setCodigo] = useState('');
  const mutation = useMutation({
    mutationFn: (value: string) => api.linkDinsidesShipment(order.id, value),
    onSuccess: async (result) => {
      setOpen(false);
      setCodigo('');
      await onLinked(result);
    },
  });
  const create = useMutation({
    mutationFn: () => api.createDinsidesShipment(order.id),
    onSuccess: async (result) => {
      await onLinked({ ok: true, orderId: result.orderId, shipment: result.shipment, advanced: 0 } as DinsidesLinkResult);
    },
  });
  const companies = new Set((accounts || []).map((account) => account.companyId));
  const scheduled = dinsidesScheduledAt(order);
  if (scheduled) return (
    <PropertySection id="order-dinsides" title="Envío Dinsides">
      <PropertyRow icon={<Truck />} label="Estado">{dinsidesScheduleLabel(scheduled)}</PropertyRow>
    </PropertySection>
  );
  const unconfirmed = dinsidesUnconfirmedCreation(order);
  if (unconfirmed) return (
    <PropertySection id="order-dinsides" title="Envío Dinsides">
      <UnconfirmedCreationNotice creation={unconfirmed} />
    </PropertySection>
  );
  if (isDinsidesNeverCreated(order)) return (
    <PropertySection id="order-dinsides" title="Envío Dinsides">
      <PropertyRow icon={<Truck />} label="Estado">No se creó, el pedido está cancelado</PropertyRow>
    </PropertySection>
  );
  const autoError = dinsidesAutoError(order);
  if (!autoError && !canLinkDinsidesShipment(order, companies)) return null;
  // Venta registrada con reparto Dinsides: el envío se crea desde aquí si no se creó al registrar.
  const canLink = canLinkDinsidesShipment(order, companies);
  const canCreate = canLink && order.channelCode === 'manual' && String(order.shipping?.carrier || '').toLowerCase() === 'dinsides';

  const close = () => {
    if (mutation.isPending) return;
    setOpen(false);
    mutation.reset();
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const value = codigo.trim();
    if (value) mutation.mutate(value);
  };

  return (
    <PropertySection id="order-dinsides" title="Envío Dinsides">
      <PropertyRow icon={<Hash />} label="Código">
        <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
          <EmptyValue>Sin envío</EmptyValue>
          {canCreate ? (
            <Button type="button" size="xs" className="h-6" disabled={create.isPending} onClick={() => create.mutate()}>
              {create.isPending ? <Loader2 className="animate-spin motion-reduce:animate-none" data-icon="inline-start" /> : <Truck data-icon="inline-start" />}
              Crear envío Dinsides
            </Button>
          ) : null}
          {canLink && <Button type="button" size="xs" variant="ghost" className="h-6 text-muted-foreground hover:text-foreground" onClick={() => setOpen(true)}>
            <Link2 data-icon="inline-start" />
            Asociar envío Dinsides
          </Button>}
        </span>
      </PropertyRow>
      {autoError && !create.isError && <p className="px-2 text-sm text-destructive">{autoError}</p>}
      {create.isError ? (
        <p role="alert" className="px-2 text-sm text-destructive">
          {create.error instanceof Error ? create.error.message : 'No se pudo crear el envío en Dinsides.'}
        </p>
      ) : null}

      <Dialog open={open} onOpenChange={(next) => (next ? setOpen(true) : close())}>
        <DialogContent className="sm:max-w-sm" showCloseButton={!mutation.isPending}>
          <form onSubmit={submit} className="grid gap-4">
            <DialogHeader>
              <DialogTitle>Asociar envío Dinsides</DialogTitle>
              <DialogDescription>
                {order.channelCode === 'manual'
                  ? <>Para envíos creados en el portal de Dinsides. Zentofact lee su estado y lo muestra en la venta {order.externalOrderNumber || order.id}.</>
                  : <>Para envíos creados en el portal de Dinsides. Zentofact lee su estado y actualiza el pedido {order.externalOrderNumber || order.id}.</>}
              </DialogDescription>
            </DialogHeader>
            <div className="grid gap-1.5">
              <Label htmlFor={`dinsides-link-${order.id}`}>Código o enlace de seguimiento</Label>
              <Input
                id={`dinsides-link-${order.id}`}
                value={codigo}
                placeholder="E0FVXW"
                autoComplete="off"
                autoFocus
                disabled={mutation.isPending}
                onChange={(event) => setCodigo(event.target.value)}
              />
            </div>
            {mutation.isError && (
              <p role="alert" className="text-sm text-destructive">
                {mutation.error instanceof Error ? mutation.error.message : 'No se pudo asociar el envío.'}
              </p>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={close} disabled={mutation.isPending}>Volver</Button>
              <Button type="submit" disabled={mutation.isPending || !codigo.trim()}>
                {mutation.isPending ? <Loader2 className="animate-spin motion-reduce:animate-none" data-icon="inline-start" /> : <Link2 data-icon="inline-start" />}
                Asociar
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </PropertySection>
  );
}
