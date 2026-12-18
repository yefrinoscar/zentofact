import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban, CircleCheck, CircleX, Loader2, MoreHorizontal, PackageCheck, Printer, Truck } from 'lucide-react';
import api from '../lib/api';
import { cn } from '../lib/cn';
import {
  canCancelDinsidesShipment,
  canCreateDinsidesShipment,
  dinsidesAutoError,
  dinsidesReadySuccessCopy,
  dinsidesScheduledAt,
  dinsidesScheduleLabel,
  isManualDinsidesDelivery,
  dinsidesShipmentOf,
  dinsidesStateLabel,
  dinsidesStateTone,
  formatPrice,
  formatShippingDate,
  turnoOptionLabel,
  type DinsidesInboxAccount,
  type DinsidesPreview,
  type DinsidesShipmentOptions,
  type DinsidesTurno,
} from '../lib/dinsides';
import { ApiError } from '../lib/api-error';
import {
  applyLogisticsReadyToInbox,
  openPdfPreviewTab,
  PDF_POPUP_BLOCKED_COPY,
  showPdfInTab,
  type LogisticsInboxSnapshot,
  type LogisticsOrderLike,
} from '../lib/logistics-inbox';
import { useOperatorSnackbar } from './OperatorSnackbar';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './ui/dropdown-menu';

type Order = LogisticsOrderLike & {
  id: number;
  externalOrderNumber?: string | null;
  shipping?: (LogisticsOrderLike['shipping'] & { district?: string | null; address?: string | null }) | null;
};

const errorText = (error: unknown) => (error instanceof Error ? error.message : 'No se pudo completar la operación.');
const selectClass = 'h-9 w-full rounded-md border border-input bg-background px-3 text-sm';

const TONE_CLASS = {
  neutral: 'text-muted-foreground',
  progress: 'text-sky-700 dark:text-sky-300',
  done: 'text-emerald-700 dark:text-emerald-300',
  problem: 'text-destructive',
} as const;

/** Empresas con Dinsides activo; se comparte entre todas las filas de la bandeja. */
export function useDinsidesInboxAccounts() {
  return useQuery({
    queryKey: ['dinsides-inbox-accounts'],
    queryFn: () => api.listDinsidesInboxAccounts(),
    staleTime: 5 * 60_000,
    select: (data) => data.accounts,
  });
}

async function openLabel(orderId: number, showError: (message: string) => void) {
  const preview = openPdfPreviewTab(1);
  try {
    const label = await api.dinsidesLabel(orderId);
    if (!showPdfInTab(preview, label.base64)) showError(PDF_POPUP_BLOCKED_COPY);
  } catch (error) {
    preview?.close();
    showError(errorText(error));
  }
}

type CreatedResult = Awaited<ReturnType<typeof api.createDinsidesShipment>>;

/** Aviso al crear: listo para enviar con acceso directo a la etiqueta. */
function useCreatedNotice(order: Order) {
  const queryClient = useQueryClient();
  const { showSnackbar } = useOperatorSnackbar();
  return (result: CreatedResult) => {
    // Como «Marcar listo» de Falabella: sale de «Por preparar» en el acto y pasa a Confirmado.
    if (!result.readyError && order.channelCode === 'external') {
      queryClient.setQueriesData<LogisticsInboxSnapshot>({ queryKey: ['logistics-inbox'] }, (current) => (
        applyLogisticsReadyToInbox(current, [order.id])
      ));
    }
    void queryClient.invalidateQueries({ queryKey: ['logistics-inbox'] });
    void queryClient.invalidateQueries({ queryKey: ['managed-orders'] });
    showSnackbar({
      message: result.readyError
        ? `Envío Dinsides ${result.shipment.codigo} creado, pero el pedido no quedó listo: ${result.readyError}`
        : order.channelCode === 'manual' ? `Envío Dinsides ${result.shipment.codigo} creado.` : dinsidesReadySuccessCopy(order),
      tone: result.readyError ? 'error' : 'success',
      action: {
        label: 'Imprimir',
        onClick: () => void openLabel(order.id, (message) => showSnackbar({ message, tone: 'error', duration: 8000 })),
      },
    });
  };
}

type SimulatedState = 'en_ruta' | 'entregado' | 'rechazado';
const SIMULATED_LABELS: Record<SimulatedState, string> = { en_ruta: 'En ruta', entregado: 'Entregado', rechazado: 'Rechazado' };

/** Estados que el operador puede simular en modo prueba según el estado actual del envío. */
function simulatableStates(estado: string): SimulatedState[] {
  const states: SimulatedState[] = [];
  if (estado === 'registrado' || estado === 'en_preparacion') states.push('en_ruta');
  if (estado !== 'entregado') states.push('entregado');
  if (estado !== 'rechazado') states.push('rechazado');
  return states;
}

/** Falta o sobra algo que el operador puede corregir en el diálogo (datos, validación de Dinsides). */
function needsReview(error: unknown) {
  return error instanceof ApiError && error.status === 400;
}

/**
 * Despacho con Dinsides de un pedido de la tienda web, como Falabella: «Marcar
 * listo» valida con Dinsides, crea el envío y deja el pedido listo para enviar;
 * después «Imprimir» baja la etiqueta de Dinsides. Enviado y Entregado llegan
 * solos desde Dinsides.
 */
export function DinsidesShipmentControl({ order, disabled = false, size = 'sm', onCreated }: {
  onCreated?: () => void;
  order: Order;
  disabled?: boolean;
  size?: 'sm' | 'lg' | 'default';
}) {
  const accountsQuery = useDinsidesInboxAccounts();
  const { showSnackbar } = useOperatorSnackbar();
  const [createOpen, setCreateOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [labelBusy, setLabelBusy] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const showCreatedNotice = useCreatedNotice(order);
  const notifyCreated = (result: CreatedResult) => {
    showCreatedNotice(result);
    onCreated?.();
  };
  const queryClient = useQueryClient();
  // Solo modo prueba: Dinsides no devuelve estados de envíos TEST-…, se simulan.
  const simulate = useMutation({
    mutationFn: (estado: SimulatedState) => api.simulateDinsidesState(order.id, estado),
    onSuccess: (_result, estado) => {
      void queryClient.invalidateQueries({ queryKey: ['logistics-inbox'] });
      void queryClient.invalidateQueries({ queryKey: ['managed-orders'] });
      showSnackbar({ message: `${order.externalOrderNumber || order.id}: Dinsides marcó ${SIMULATED_LABELS[estado]} (simulado)`, tone: 'success' });
    },
    onError: (error) => showSnackbar({ message: errorText(error), tone: 'error', duration: 8000 }),
  });
  // Con todo completo, «Marcar listo» crea el envío sin preguntar; si falta un
  // dato o Dinsides lo rechaza, abre el diálogo para corregirlo.
  const quickReady = useMutation({
    mutationFn: () => api.createDinsidesShipment(order.id, {}),
    onSuccess: notifyCreated,
    onError: (error) => {
      if (needsReview(error)) {
        setReviewError(errorText(error));
        setCreateOpen(true);
      } else {
        showSnackbar({ message: errorText(error), tone: 'error', duration: 8000 });
      }
    },
  });
  const manual = isManualDinsidesDelivery(order);
  if (order.channelCode !== 'external' && !manual) return null;
  const accounts = accountsQuery.data || [];
  const shipment = dinsidesShipmentOf(order);
  const companyId = shipment?.empresaId ?? order.companyId;
  const account = companyId == null && manual && accounts.length === 1
    ? accounts[0] : accounts.find((entry) => entry.companyId === companyId);
  const companies = new Set(accounts.map((entry) => entry.companyId));
  const showError = (message: string) => showSnackbar({ message, tone: 'error', duration: 8000 });

  if (shipment && shipment.estado !== 'anulado') {
    const tone = dinsidesStateTone(shipment.estado);
    const canCancel = canCancelDinsidesShipment(order) && Boolean(account);
    const simulated = shipment.modo === 'test' ? simulatableStates(shipment.estado) : [];
    const SIMULATED_ICONS = { en_ruta: Truck, entregado: CircleCheck, rechazado: CircleX } as const;
    const printLabel = async () => {
      setLabelBusy(true);
      await openLabel(order.id, showError);
      setLabelBusy(false);
    };
    return (
      <span className="flex w-full flex-col items-end gap-1">
        <span className="text-right text-xs leading-tight" title={`Envío Dinsides ${shipment.codigo}`}>
          {shipment.trackingUrl ? (
            <a
              href={shipment.trackingUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="whitespace-nowrap font-mono font-semibold underline-offset-2 hover:underline"
              title="Ver seguimiento en Dinsides"
            >
              Dinsides {shipment.codigo}
            </a>
          ) : (
            <span className="whitespace-nowrap font-mono font-semibold">Dinsides {shipment.codigo}</span>
          )}
          <span className={cn('block text-[11px]', TONE_CLASS[tone])}>
            {dinsidesStateLabel(shipment)}{shipment.fechaEnvio ? ` · sale ${formatShippingDate(shipment.fechaEnvio)}` : ''}{shipment.modo === 'test' ? ' · prueba' : ''}
          </span>
        </span>
        <span className="flex items-center gap-1">
          <Button type="button" size={size} variant="outline" disabled={labelBusy} onClick={() => void printLabel()}>
            {labelBusy ? <Loader2 className="animate-spin motion-reduce:animate-none" /> : <Printer />}
            Imprimir
          </Button>
          {(canCancel || simulated.length > 0) && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button type="button" size="icon" variant="ghost" className="size-8 shrink-0" disabled={disabled || simulate.isPending} aria-label="Más acciones de Dinsides">
                  {simulate.isPending ? <Loader2 className="animate-spin motion-reduce:animate-none" /> : <MoreHorizontal />}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {canCancel && <DropdownMenuItem onSelect={() => setCancelOpen(true)}><Ban />Anular envío Dinsides</DropdownMenuItem>}
                {canCancel && simulated.length > 0 && <DropdownMenuSeparator />}
                {simulated.length > 0 && (
                  <DropdownMenuGroup>
                    <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Simular (modo prueba)</DropdownMenuLabel>
                    {simulated.map((estado) => {
                      const Icon = SIMULATED_ICONS[estado];
                      return (
                        <DropdownMenuItem key={estado} onSelect={() => simulate.mutate(estado)}>
                          <Icon />{SIMULATED_LABELS[estado]}
                        </DropdownMenuItem>
                      );
                    })}
                  </DropdownMenuGroup>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </span>
        {cancelOpen && account && (
          <CancelDinsidesDialog order={order} account={account} codigo={shipment.codigo} onClose={() => setCancelOpen(false)} />
        )}
      </span>
    );
  }

  const scheduled = dinsidesScheduledAt(order);
  if (scheduled) {
    return (
      <span className="flex min-w-0 flex-col items-end text-right">
        <span className="text-xs font-medium">Dinsides</span>
        <span className="text-xs text-muted-foreground">{dinsidesScheduleLabel(scheduled)}</span>
        <Button size="sm" variant="ghost" asChild><Link to={`/orders?pedido=${order.id}`}>Ver pedido</Link></Button>
      </span>
    );
  }
  const autoError = dinsidesAutoError(order);
  if (manual) {
    return (
      <span className="flex min-w-0 flex-col items-end gap-1 text-right">
        <span className="text-xs font-medium">Dinsides · {autoError ? 'Revisar envío' : 'Sin envío'}</span>
        {autoError && <span className="max-w-56 break-words text-xs text-destructive">{autoError}</span>}
        <Button size={size} variant="outline" asChild><Link to={`/orders?pedido=${order.id}`}>Ver pedido</Link></Button>
      </span>
    );
  }
  if (!account || !canCreateDinsidesShipment(order, companies)) return null;
  return (
    <>
      <Button
        type="button"
        size={size}
        disabled={disabled || quickReady.isPending}
        onClick={() => quickReady.mutate()}
        title={autoError ? `No se creó solo: ${autoError}` : undefined}
      >
        {quickReady.isPending ? <Loader2 className="animate-spin motion-reduce:animate-none" /> : <PackageCheck />}Marcar listo
      </Button>
      {createOpen && (
        <CreateDinsidesDialog
          order={order}
          account={account}
          reason={reviewError}
          onCreated={notifyCreated}
          onClose={() => { setCreateOpen(false); setReviewError(null); }}
        />
      )}
    </>
  );
}

function CreateDinsidesDialog({ order, account, reason, onCreated, onClose }: {
  order: Order;
  account: DinsidesInboxAccount;
  /** Por qué no se pudo marcar listo directo. */
  reason: string | null;
  onCreated: (result: CreatedResult) => void;
  onClose: () => void;
}) {
  const [options, setOptions] = useState<DinsidesShipmentOptions>({ turno: account.defaultTurno, tamano: 'estandar' });
  const [addressDraft, setAddressDraft] = useState(order.shipping?.address || '');

  // Validación y precio de Dinsides para las opciones actuales; vuelve a pedirse al cambiar una.
  const previewQuery = useQuery({
    queryKey: ['dinsides-preview', order.id, options],
    queryFn: () => api.previewDinsidesShipment(order.id, options),
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  const preview: DinsidesPreview | null = previewQuery.data ?? null;
  const previewError = previewQuery.isError ? errorText(previewQuery.error) : null;

  const createMutation = useMutation({
    mutationFn: () => api.createDinsidesShipment(order.id, {
      ...options,
      district: options.district || preview?.district,
      fechaEnvio: options.fechaEnvio || preview?.requestedFechaEnvio,
    }),
    onSuccess: (result) => {
      onClose();
      onCreated(result);
    },
  });

  const change = (patch: DinsidesShipmentOptions) => {
    const next = { ...options, ...patch };
    setOptions(next);
    createMutation.reset();
  };

  const busy = previewQuery.isFetching || createMutation.isPending;
  const moved = preview && preview.fechaEnvio !== preview.requestedFechaEnvio;
  const turnos = account.turnos.length ? account.turnos : [{ codigo: 'manana' as DinsidesTurno, nombre: 'Mañana', horaCorte: '' }, { codigo: 'tarde' as DinsidesTurno, nombre: 'Tarde', horaCorte: '' }];

  return (
    <Dialog open onOpenChange={(open) => !open && !createMutation.isPending && onClose()}>
      <DialogContent className="sm:max-w-lg" showCloseButton={!createMutation.isPending}>
        <DialogHeader>
          <DialogTitle>Revisa el envío Dinsides</DialogTitle>
          <DialogDescription>
            Pedido {order.externalOrderNumber || order.id}. Corrige lo que falta; al marcar listo se crea el envío en Dinsides.
            Dinsides recoge en {account.pickup?.nombre || 'el almacén'}{account.pickup?.distrito ? ` (${account.pickup.distrito})` : ''} y no cobra al entregar.
          </DialogDescription>
        </DialogHeader>
        {reason && (
          <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{reason}</p>
        )}
        {account.mode === 'test' && (
          <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
            Cuenta en modo prueba: Dinsides valida todo, pero el envío es simulado (código TEST-…) y no se recoge.
          </p>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="grid gap-1.5 sm:col-span-2">
            <Label htmlFor={`dinsides-district-${order.id}`}>Distrito</Label>
            <select
              id={`dinsides-district-${order.id}`}
              className={selectClass}
              value={options.district || preview?.district || ''}
              disabled={busy}
              onChange={(event) => change({ district: event.target.value || undefined })}
            >
              <option value="">{order.shipping?.district && !preview?.district ? `Elige el distrito («${order.shipping.district}» no está en Dinsides)` : 'Elige el distrito'}</option>
              {account.districts.map((district) => <option key={district} value={district}>{district}</option>)}
            </select>
          </div>
          <div className="grid gap-1.5 sm:col-span-2">
            <Label htmlFor={`dinsides-address-${order.id}`}>Dirección</Label>
            <Input
              id={`dinsides-address-${order.id}`}
              value={addressDraft}
              maxLength={250}
              disabled={createMutation.isPending}
              onChange={(event) => setAddressDraft(event.target.value)}
              onBlur={() => {
                const next = addressDraft.trim();
                if (next && next !== (options.linea || order.shipping?.address || '')) change({ linea: next });
              }}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={`dinsides-date-${order.id}`}>Fecha de envío</Label>
            <Input
              id={`dinsides-date-${order.id}`}
              type="date"
              value={options.fechaEnvio || preview?.requestedFechaEnvio || ''}
              disabled={busy}
              onChange={(event) => change({ fechaEnvio: event.target.value || undefined })}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={`dinsides-turno-${order.id}`}>Turno de recojo</Label>
            <select
              id={`dinsides-turno-${order.id}`}
              className={selectClass}
              value={options.turno || account.defaultTurno}
              disabled={busy}
              onChange={(event) => change({ turno: event.target.value as DinsidesTurno })}
            >
              {turnos.map((turno) => <option key={turno.codigo} value={turno.codigo}>{turno.horaCorte ? turnoOptionLabel(turno) : turno.nombre}</option>)}
            </select>
          </div>
          <div className="grid gap-1.5 sm:col-span-2">
            <Label htmlFor={`dinsides-size-${order.id}`}>Tamaño</Label>
            <select
              id={`dinsides-size-${order.id}`}
              className={selectClass}
              value={options.tamano || 'estandar'}
              disabled={busy}
              onChange={(event) => change({ tamano: event.target.value as 'estandar' | 'a4' })}
            >
              <option value="estandar">Estándar (paquete)</option>
              <option value="a4">A4 (sobre)</option>
            </select>
          </div>
        </div>

        <div aria-live="polite" className="min-h-24 border-t pt-3 text-sm">
          {previewQuery.isFetching ? (
            <p className="flex items-center gap-2 text-muted-foreground"><Loader2 className="size-4 animate-spin" />Validando con Dinsides…</p>
          ) : previewError && previewError !== reason ? (
            <p role="alert" className="text-destructive">{previewError}</p>
          ) : preview ? (
            <dl className="grid grid-cols-[7rem_1fr] gap-x-3 gap-y-1.5">
              <dt className="text-muted-foreground">Destinatario</dt>
              <dd>{preview.shipment.destinatario.nombre} · {preview.shipment.destinatario.telefono}</dd>
              <dt className="text-muted-foreground">Dirección</dt>
              <dd>{preview.shipment.direccion.linea}, {preview.shipment.direccion.distrito}</dd>
              {preview.shipment.observaciones && <><dt className="text-muted-foreground">Referencia</dt><dd>{preview.shipment.observaciones}</dd></>}
              <dt className="text-muted-foreground">Contenido</dt>
              <dd>{preview.shipment.contenido}</dd>
              <dt className="text-muted-foreground">Sale</dt>
              <dd>
                {formatShippingDate(preview.fechaEnvio)} · turno {preview.turno === 'tarde' ? 'tarde' : 'mañana'}
                {moved && <span className="block text-xs text-amber-700 dark:text-amber-300">Dinsides la movió del {formatShippingDate(preview.requestedFechaEnvio)} por el corte del turno.</span>}
              </dd>
              <dt className="text-muted-foreground">Costo Dinsides</dt>
              <dd className="font-medium tabular-nums">{formatPrice(preview.price)} <span className="font-normal text-muted-foreground">· no cobra al cliente</span></dd>
            </dl>
          ) : null}
          {createMutation.isError && <p role="alert" className="mt-2 text-destructive">{errorText(createMutation.error)}</p>}
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={createMutation.isPending}>Cancelar</Button>
          <Button type="button" disabled={busy || !preview?.valid} onClick={() => createMutation.mutate()}>
            {createMutation.isPending ? <Loader2 className="animate-spin motion-reduce:animate-none" /> : <PackageCheck />}
            Marcar listo
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function CancelDinsidesDialog({ order, account, codigo, onClose }: {
  order: Order;
  account: DinsidesInboxAccount;
  codigo: string;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const { showSnackbar } = useOperatorSnackbar();
  const [motivo, setMotivo] = useState(account.cancelReasons[0]?.codigo || '');
  const mutation = useMutation({
    mutationFn: () => api.cancelDinsidesShipment(order.id, { motivo }),
    onSuccess: () => {
      onClose();
      void queryClient.invalidateQueries({ queryKey: ['logistics-inbox'] });
      showSnackbar({ message: `Envío Dinsides ${codigo} anulado.`, tone: 'success' });
    },
  });
  return (
    <Dialog open onOpenChange={(open) => !open && !mutation.isPending && onClose()}>
      <DialogContent className="sm:max-w-md" showCloseButton={!mutation.isPending}>
        <DialogHeader>
          <DialogTitle>Anular envío Dinsides</DialogTitle>
          <DialogDescription>
            Envío {codigo} del pedido {order.externalOrderNumber || order.id}. Dinsides no lo recogerá; después puedes crear otro.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-1.5">
          <Label htmlFor={`dinsides-reason-${order.id}`}>Motivo</Label>
          <select id={`dinsides-reason-${order.id}`} className={selectClass} value={motivo} disabled={mutation.isPending} onChange={(event) => setMotivo(event.target.value)}>
            {account.cancelReasons.map((reason) => <option key={reason.codigo} value={reason.codigo}>{reason.nombre}</option>)}
          </select>
        </div>
        {mutation.isError && <p role="alert" className="text-sm text-destructive">{errorText(mutation.error)}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={mutation.isPending}>Volver</Button>
          <Button type="button" variant="destructive" disabled={mutation.isPending || !motivo} onClick={() => mutation.mutate()}>
            {mutation.isPending ? <Loader2 className="animate-spin motion-reduce:animate-none" /> : <Ban />}
            Anular envío
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
