import { useDeferredValue, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { keepPreviousData, skipToken, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  CheckCircle2,
  Loader2,
  PackageCheck,
} from 'lucide-react';
import api from '../lib/api';
import { BandejaOperativa } from './BandejaOperativa';
import { operationalLayout, VISUAL_VARIANTS } from './bandeja-variants';
import { BandejaVersionPicker } from './BandejaVersionPicker';
import { logIdFromUnknown } from '../lib/api-error';
import { sellerShortName } from '../lib/seller-name';
import { useOperatorSnackbar } from '../components/OperatorSnackbar';
import type { LogisticsPrintRequest } from '../lib/apiHttp';
import type { StoreLabelSelection } from '../lib/shalom-label';
import { StoreShippingLabelDialog } from '../components/StoreShippingLabelDialog';
import { WorkLoader } from '../components/WorkLoader';
import OrderDocumentPanel, { type OrderDocumentData } from '../components/OrderDocumentPanel';
import {
  applyLogisticsDeliveredToInbox,
  applyLogisticsReadyToInbox,
  bandejaDeadlineFilter,
  canPrintLogisticsLabel,
  formatBandejaDeadlineDate,
  isStoreApiOrder,
  logisticsBulkDeliverConfirmCopy,
  logisticsBulkDeliverSummary,
  logisticsBulkReadyActionLabel,
  logisticsBulkReadyConfirmCopy,
  logisticsBulkReadySummary,
  logisticsDeliverConfirmCopy,
  logisticsDeliverSuccessCopy,
  logisticsEmptyCopy,
  logisticsPrintSuccessCopy,
  logisticsReadyActionLabel,
  logisticsReadyConfirmCopy,
  logisticsReadySuccessCopy,
  logisticsRipleyLabelSoon,
  logisticsSkippedNotice,
  openPdfPreviewTab,
  PDF_POPUP_BLOCKED_COPY,
  DEFAULT_BANDEJA_URGENCY,
  RIPLEY_LABEL_SOON_COPY,
  showPdfInTab,
  updatePdfPreviewProgress,
  type LogisticsChannel,
  type LogisticsStage,
  type LogisticsUrgency,
} from '../lib/logistics-inbox';
import { logisticsSyncNotice, noticeFromError, type InboxNotice } from '../lib/inbox-notice';
import { CopyableLogId } from '../components/CopyableLogId';
import { BuyerConversationSheet } from '../components/buyer-messages/BuyerConversationSheet';
import { PrototypeSwitcherGroup } from '../components/PrototypeSwitcher';
import { usePermissions } from '../hooks/usePermissions';
import { Button } from '../components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../components/ui/dialog';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '../components/ui/sheet';
import {
  BANDEJA_PROTOTYPE_VARIANTS,
  BANDEJA_STAGE_FILTERS,
  VariantA,
  VariantB,
  VariantC,
  type BandejaView,
  type LogisticsOrder,
} from './bandeja-prototype';

type InboxResponse = {
  orders: LogisticsOrder[];
  channels?: {
    falabella?: boolean;
    ripley?: boolean;
    manual?: boolean;
  };
  counts: {
    pending: number;
    ready: number;
    readyUnprinted?: number;
    shipped: number;
    urgency: Record<LogisticsUrgency, number>;
    dates: Array<{ date: string; count: number }>;
  };
  totalCount: number;
  limit: number;
  offset: number;
};

const INBOX_BATCH_LIMIT = 300;
const EMPTY_URGENCY: Record<LogisticsUrgency, number> = { overdue: 0, today: 0, tomorrow: 0, later: 0 };

function InboxStatusNotice({ notice }: { notice: InboxNotice }) {
  const toneClass = notice.tone === 'error'
    ? 'border-destructive/30 bg-destructive/5 text-destructive'
    : notice.tone === 'warning'
      ? 'border-orange-200 bg-orange-50 text-orange-950'
      : 'border-emerald-200 bg-emerald-50 text-emerald-700';
  const Icon = notice.tone === 'success' ? CheckCircle2 : AlertCircle;
  return (
    <div className={`mb-3 flex items-start gap-2 rounded-md border px-3 py-2 text-sm ${toneClass}`} role="status">
      <Icon className="mt-0.5 size-4 shrink-0" />
      <div className="min-w-0 flex-1">
        <p>{notice.message}</p>
        {notice.refs.length > 0 && (
          <ul className="mt-1.5 space-y-1">
            {notice.refs.map((ref, index) => (
              <li key={`${ref.logId || ref.label || index}`} className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                {ref.label && <span className="text-xs font-medium opacity-80">{ref.label}</span>}
                {ref.logId && <CopyableLogId logId={ref.logId} />}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

export default function BandejaLogistica() {
  const queryClient = useQueryClient();
  const { showSnackbar } = useOperatorSnackbar();
  const [params] = useSearchParams();
  const variant = (params.get('variant') || '1').toUpperCase();
  const layout = operationalLayout(variant);
  const visualVariant = VISUAL_VARIANTS.find((entry) => entry.key === variant);
  const filtro = params.get('filtro') === '2' || params.get('filtro') === '3' ? params.get('filtro')! : '1';
  const { can, canWrite, loading: permissionsLoading } = usePermissions();
  const canDispatch = !permissionsLoading && (canWrite('orders_inbox') || canWrite('order_management'));
  const canSync = !permissionsLoading && can('order_management');
  const canViewDocuments = canSync && (can('boletas') || can('facturas'));

  const [stage, setStage] = useState<LogisticsStage>('pending');
  const [channelCode, setChannelCode] = useState<'all' | LogisticsChannel>('all');
  const [urgency, setUrgency] = useState<LogisticsUrgency | null>(DEFAULT_BANDEJA_URGENCY);
  const [deadlineDate, setDeadlineDate] = useState<string | null>(null);
  const [syncStep, setSyncStep] = useState<'fetching-orders' | 'refreshing-inbox' | null>(null);
  const [searchInput, setSearchInput] = useState('');
  const search = useDeferredValue(searchInput.trim());
  const [labelSelection, setLabelSelection] = useState<Set<number> | null>(null);
  const [storeLabelOrder, setStoreLabelOrder] = useState<LogisticsOrder | null>(null);
  const [readyOrder, setReadyOrder] = useState<LogisticsOrder | null>(null);
  const [bulkReady, setBulkReady] = useState<LogisticsOrder[] | null>(null);
  const [deliverOrder, setDeliverOrder] = useState<LogisticsOrder | null>(null);
  const [bulkDeliver, setBulkDeliver] = useState<LogisticsOrder[] | null>(null);
  const [notice, setNotice] = useState<InboxNotice | null>(null);
  const [conversationOrder, setConversationOrder] = useState<LogisticsOrder | null>(null);
  const [documentOrder, setDocumentOrder] = useState<LogisticsOrder | null>(null);
  const documentsTrigger = useRef<HTMLButtonElement | null>(null);
  const [bulkProgress, setBulkProgress] = useState(0);
  const [busyOrderId, setBusyOrderId] = useState<number | null>(null);
  const printPreviewRef = useRef<Window | null>(null);

  const filterKey = [stage, channelCode, urgency || '', deadlineDate || '', search].join('|');
  const filters = {
    stage,
    channelCode: channelCode === 'all' ? undefined : channelCode,
    urgency: stage === 'shipped' || deadlineDate ? undefined : bandejaDeadlineFilter(urgency) || undefined,
    deadline: stage === 'shipped' ? undefined : deadlineDate || undefined,
    search: search || undefined,
    limit: INBOX_BATCH_LIMIT,
  };

  const inboxQuery = useQuery({
    queryKey: ['logistics-inbox', filters],
    queryFn: () => api.listLogisticsInbox(filters) as Promise<InboxResponse>,
    placeholderData: keepPreviousData,
    staleTime: 15_000,
    refetchInterval: 60_000,
  });
  const documentQuery = useQuery<OrderDocumentData>({
    queryKey: ['order-documents', documentOrder?.id],
    queryFn: documentOrder && canViewDocuments ? () => api.getManagedOrder(documentOrder.id) : skipToken,
  });

  const now = new Date();
  const orders = inboxQuery.data?.orders || [];
  const counts = inboxQuery.data?.counts || { pending: 0, ready: 0, readyUnprinted: 0, shipped: 0, urgency: EMPTY_URGENCY, dates: [] };
  const loading = inboxQuery.isPending && !inboxQuery.data;

  const mercadoLibreOrderIds = orders
    .filter((order) => order.channelCode === 'mercado_libre')
    .map((order) => order.id);
  const unreadQuery = useQuery({
    queryKey: ['buyer-messages-unread', mercadoLibreOrderIds.join(',')],
    queryFn: () => api.buyerMessagesUnread(mercadoLibreOrderIds),
    enabled: mercadoLibreOrderIds.length > 0,
    staleTime: 30_000,
    refetchInterval: 60_000,
  });

  useEffect(() => {
    if (inboxQuery.data?.channels?.ripley === false && channelCode === 'ripley') {
      setChannelCode('all');
    }
  }, [inboxQuery.data?.channels?.ripley, channelCode]);

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['logistics-inbox'] });
  const revealReadyOrders = (orderIds: Iterable<number>) => {
    const ids = [...orderIds];
    if (ids.length) {
      queryClient.setQueriesData<InboxResponse>({ queryKey: ['logistics-inbox'] }, (current) => (
        applyLogisticsReadyToInbox(current, ids)
      ));
    }
    void invalidate();
  };
  const revealDeliveredOrders = (orderIds: Iterable<number>) => {
    const ids = [...orderIds];
    if (ids.length) {
      queryClient.setQueriesData<InboxResponse>({ queryKey: ['logistics-inbox'] }, (current) => (
        applyLogisticsDeliveredToInbox(current, ids)
      ));
    }
    void invalidate();
  };
  const announce = (next: InboxNotice) => {
    showSnackbar({
      message: next.message,
      tone: next.tone === 'success' ? 'success' : 'error',
      duration: next.tone === 'success' ? undefined : 8000,
    });
    setNotice(next.refs.length ? next : null);
  };

  const changeStage = (next: LogisticsStage) => {
    setStage(next);
    setLabelSelection(null);
    if (next === 'shipped') {
      setUrgency(null);
      setDeadlineDate(null);
    } else if (stage === 'shipped') {
      setUrgency(DEFAULT_BANDEJA_URGENCY);
    }
  };

  const closePrintPreview = () => {
    printPreviewRef.current?.close();
    printPreviewRef.current = null;
  };

  const printMutation = useMutation({
    mutationFn: (data: LogisticsPrintRequest) => api.printLogisticsPack(
      data,
      (progress) => updatePdfPreviewProgress(printPreviewRef.current, progress),
    ),
    onSuccess: (result) => {
      const preview = printPreviewRef.current;
      printPreviewRef.current = null;
      if (result?.base64) {
        if (!showPdfInTab(preview, result.base64)) showSnackbar({ message: PDF_POPUP_BLOCKED_COPY, tone: 'error' });
      } else {
        preview?.close();
      }
      const skipped = Array.isArray(result?.skipped) ? result.skipped : [];
      announce({
        tone: skipped.length ? 'warning' : 'success',
        message: skipped.length ? logisticsSkippedNotice(skipped) : logisticsPrintSuccessCopy(result),
        refs: [],
      });
      setLabelSelection(null);
      setStoreLabelOrder(null);
      void invalidate();
    },
    onError: (error) => {
      closePrintPreview();
      announce(noticeFromError(error, 'No se pudo armar la impresión.'));
    },
    onSettled: () => setBusyOrderId(null),
  });

  const printOrders = (targets: LogisticsOrder[], storeLabel?: StoreLabelSelection) => {
    if (printMutation.isPending) return;
    const printable = targets.filter(canPrintLogisticsLabel);
    if (!printable.length) {
      if (targets.some(logisticsRipleyLabelSoon)) showSnackbar({ message: RIPLEY_LABEL_SOON_COPY });
      return;
    }
    if (!storeLabel && printable.length === 1 && isStoreApiOrder(printable[0])) {
      printMutation.reset();
      setStoreLabelOrder(printable[0]);
      return;
    }
    const preview = openPdfPreviewTab(printable.length);
    if (!preview) {
      showSnackbar({ message: PDF_POPUP_BLOCKED_COPY, tone: 'error' });
      return;
    }
    printPreviewRef.current = preview;
    setBusyOrderId(printable.length === 1 ? printable[0].id : null);
    setNotice(null);
    printMutation.mutate({ orderIds: printable.map((order) => order.id), storeLabel });
  };

  const markOrderReady = (order: LogisticsOrder) => {
    if (order.channelCode === 'ripley') {
      return api.markLogisticsOrderReady({
        orderId: order.id,
      });
    }
    return api.falabellaApiSetReadyToShip(order.companyId as number, order.externalOrderId);
  };

  const readyMutation = useMutation({
    mutationFn: markOrderReady,
    onSuccess: (_result, order) => {
      setReadyOrder(null);
      announce({ tone: 'success', message: logisticsReadySuccessCopy(order), refs: [] });
      revealReadyOrders([order.id]);
    },
    onError: (error) => announce(noticeFromError(error, 'No se pudo marcar el pedido como listo para envío.')),
    onSettled: () => setBusyOrderId(null),
  });

  const markReady = (order: LogisticsOrder) => {
    if (!canDispatch || readyMutation.isPending) return;
    setBusyOrderId(order.id);
    setNotice(null);
    readyMutation.mutate(order);
  };

  const bulkReadyMutation = useMutation({
    mutationFn: async (targets: LogisticsOrder[]) => {
      setBulkProgress(0);
      const failed: Array<{ orderNumber: string; logId?: string }> = [];
      const succeeded: number[] = [];
      for (let index = 0; index < targets.length; index += 4) {
        const chunk = targets.slice(index, index + 4);
        const results = await Promise.allSettled(chunk.map((order) => markOrderReady(order)));
        setBulkProgress(Math.min(index + chunk.length, targets.length));
        results.forEach((result, resultIndex) => {
          if (result.status === 'rejected') {
            failed.push({ orderNumber: chunk[resultIndex].externalOrderNumber, logId: logIdFromUnknown(result.reason) });
          } else {
            succeeded.push(chunk[resultIndex].id);
          }
        });
      }
      return { total: targets.length, failed, succeeded };
    },
    onSuccess: ({ total, failed, succeeded }) => {
      setBulkReady(null);
      announce({
        tone: failed.length ? (failed.length === total ? 'error' : 'warning') : 'success',
        message: logisticsBulkReadySummary(total, failed.length),
        refs: failed.map((row) => ({ label: row.orderNumber, logId: row.logId })),
      });
      revealReadyOrders(succeeded);
    },
    onError: (error) => announce(noticeFromError(error, 'No se pudieron actualizar los pedidos.')),
  });

  const deliverMutation = useMutation({
    mutationFn: (order: LogisticsOrder) => api.markLogisticsOrderDelivered({ orderId: order.id }),
    onSuccess: (_result, order) => {
      setDeliverOrder(null);
      announce({ tone: 'success', message: logisticsDeliverSuccessCopy(order), refs: [] });
      revealDeliveredOrders([order.id]);
    },
    onError: (error) => announce(noticeFromError(error, 'No se pudo marcar el pedido como entregado.')),
    onSettled: () => setBusyOrderId(null),
  });

  const markDelivered = (order: LogisticsOrder) => {
    if (!canDispatch || deliverMutation.isPending) return;
    setBusyOrderId(order.id);
    setNotice(null);
    deliverMutation.mutate(order);
  };

  const bulkDeliverMutation = useMutation({
    mutationFn: async (targets: LogisticsOrder[]) => {
      setBulkProgress(0);
      const failed: Array<{ orderNumber: string; logId?: string }> = [];
      const succeeded: number[] = [];
      for (let index = 0; index < targets.length; index += 4) {
        const chunk = targets.slice(index, index + 4);
        const results = await Promise.allSettled(chunk.map((order) => api.markLogisticsOrderDelivered({ orderId: order.id })));
        setBulkProgress(Math.min(index + chunk.length, targets.length));
        results.forEach((result, resultIndex) => {
          if (result.status === 'rejected') {
            failed.push({ orderNumber: chunk[resultIndex].externalOrderNumber, logId: logIdFromUnknown(result.reason) });
          } else {
            succeeded.push(chunk[resultIndex].id);
          }
        });
      }
      return { total: targets.length, failed, succeeded };
    },
    onSuccess: ({ total, failed, succeeded }) => {
      setBulkDeliver(null);
      announce({
        tone: failed.length ? (failed.length === total ? 'error' : 'warning') : 'success',
        message: logisticsBulkDeliverSummary(total, failed.length),
        refs: failed.map((row) => ({ label: row.orderNumber, logId: row.logId })),
      });
      revealDeliveredOrders(succeeded);
    },
    onError: (error) => announce(noticeFromError(error, 'No se pudieron marcar los pedidos como entregados.')),
  });

  const syncMutation = useMutation({
    mutationFn: () => api.syncManagedOrders({ mode: 'incremental' }),
    onMutate: () => setSyncStep('fetching-orders'),
    onSuccess: async (result) => {
      const nameByCompanyId = new Map(
        orders.flatMap((order) => (
          order.companyId != null && order.companyName
            ? [[order.companyId, order.companyName] as const]
            : []
        )),
      );
      announce(logisticsSyncNotice(result, nameByCompanyId));
      setSyncStep('refreshing-inbox');
      await invalidate();
    },
    onError: (error) => announce(noticeFromError(error, 'No se pudieron sincronizar los pedidos.')),
    onSettled: () => setSyncStep(null),
  });

  const refresh = () => {
    setNotice(null);
    if (canSync) syncMutation.mutate();
    else void inboxQuery.refetch();
  };

  const toggleLabel = (order: LogisticsOrder) => {
    if (logisticsRipleyLabelSoon(order)) {
      showSnackbar({ message: RIPLEY_LABEL_SOON_COPY });
      return;
    }
    setLabelSelection((current) => {
      const next = new Set(current || []);
      if (next.has(order.id)) next.delete(order.id);
      else next.add(order.id);
      return next;
    });
  };

  const closeReady = () => {
    if (readyMutation.isPending) return;
    setReadyOrder(null);
  };

  const closeDeliver = () => {
    if (deliverMutation.isPending) return;
    setDeliverOrder(null);
  };

  const view: BandejaView = {
    now,
    stage,
    setStage: changeStage,
    channelCode,
    setChannelCode: (code) => { setChannelCode(code); setLabelSelection(null); },
    channels: inboxQuery.data?.channels,
    urgency,
    deadlineDate,
    setDeadlineDate: (next) => { setDeadlineDate(next); setUrgency(null); setLabelSelection(null); },
    setUrgency: (next) => { setUrgency(bandejaDeadlineFilter(next)); setDeadlineDate(null); setLabelSelection(null); },
    searchInput,
    setSearchInput: (value) => { setSearchInput(value); setLabelSelection(null); },
    orders,
    counts,
    totalCount: inboxQuery.data?.totalCount || 0,
    loading,
    fetching: inboxQuery.isFetching,
    updatedAt: inboxQuery.dataUpdatedAt ? new Date(inboxQuery.dataUpdatedAt) : null,
    notice,
    canDispatch,
    canSync,
    syncing: syncMutation.isPending,
    syncStep,
    refreshing: syncMutation.isPending || inboxQuery.isFetching,
    refresh,
    printing: printMutation.isPending,
    busyOrderId,
    printOrders,
    requestReady: (order) => setReadyOrder(order),
    requestBulkReady: (targets) => setBulkReady(targets),
    requestDeliver: (order) => setDeliverOrder(order),
    requestBulkDeliver: (targets) => setBulkDeliver(targets),
    labelSelection,
    setLabelSelection,
    toggleLabel,
    unreadMessages: unreadQuery.data?.counts || {},
    openConversation: (order) => setConversationOrder(order),
    openDocuments: canViewDocuments ? (order, trigger) => {
      documentsTrigger.current = trigger;
      setDocumentOrder(order);
    } : undefined,
    emptyCopy: logisticsEmptyCopy(
      stage,
      stage === 'shipped' ? null : bandejaDeadlineFilter(urgency),
      deadlineDate ? formatBandejaDeadlineDate(deadlineDate, now) : null,
    ),
  };

  const body = visualVariant ? <figure className="pb-24"><figcaption className="mb-3 text-sm text-muted-foreground">{visualVariant.name} · Propuesta visual con datos ilustrativos. Los controles de la imagen no son interactivos.</figcaption><img src={visualVariant.src} alt={visualVariant.name} className="h-auto w-full rounded-lg border" /></figure>
    : variant === 'A' ? <VariantA view={view} />
    : variant === 'C' ? <VariantC view={view} />
      : variant === 'B' ? <VariantB view={view} />
        : <BandejaOperativa key={layout} resetKey={filterKey} layout={layout} view={view} busy={bulkReadyMutation.isPending || bulkDeliverMutation.isPending} error={inboxQuery.isError} />;

  return (
    <div>
      {notice && <InboxStatusNotice notice={notice} />}
      {body}
      {storeLabelOrder && (
        <StoreShippingLabelDialog
          key={storeLabelOrder.id}
          order={storeLabelOrder}
          onClose={() => setStoreLabelOrder(null)}
          busy={printMutation.isPending}
          submitError={printMutation.isError ? noticeFromError(printMutation.error, 'No se pudo armar la impresión.').message : null}
          onPrint={(selection) => printOrders([storeLabelOrder], selection)}
        />
      )}
      <Sheet open={Boolean(documentOrder) && canViewDocuments} onOpenChange={(open) => !open && setDocumentOrder(null)}>
        <SheetContent
          className="overflow-y-auto"
          onCloseAutoFocus={(event) => {
            if (documentsTrigger.current?.isConnected) {
              event.preventDefault();
              documentsTrigger.current.focus();
            }
          }}
        >
          <SheetHeader className="border-b px-6 py-5 pr-12">
            <SheetTitle>Comprobantes</SheetTitle>
            <SheetDescription>Pedido {documentOrder?.externalOrderNumber}</SheetDescription>
          </SheetHeader>
          <div className="p-6">
            {documentQuery.isPending ? (
              <WorkLoader label="Cargando comprobantes" />
            ) : documentQuery.isError ? (
              <p role="alert" className="text-sm text-destructive">{documentQuery.error.message}</p>
            ) : (
              <OrderDocumentPanel key={documentQuery.data.id} order={documentQuery.data} onUpdated={invalidate} />
            )}
          </div>
        </SheetContent>
      </Sheet>
      {import.meta.env.DEV && !['A', 'B', 'C'].includes(variant) && (
        <BandejaVersionPicker current={visualVariant?.key || layout} />
      )}
      {import.meta.env.DEV && ['A', 'B', 'C'].includes(variant) && (
        <PrototypeSwitcherGroup
          groups={[
            { param: 'variant', current: variant, variants: [...BANDEJA_PROTOTYPE_VARIANTS], listenKeys: false, prefix: 'Tablero' },
            { param: 'filtro', current: filtro, variants: [...BANDEJA_STAGE_FILTERS], listenKeys: true, prefix: 'Filtro' },
          ]}
        />
      )}

      <Dialog open={Boolean(bulkReady)} onOpenChange={(open) => !open && !bulkReadyMutation.isPending && setBulkReady(null)}>
        <DialogContent className="sm:max-w-md" showCloseButton={!bulkReadyMutation.isPending}>
          <DialogHeader>
            <DialogTitle>{bulkReady ? logisticsBulkReadyActionLabel(bulkReady) : 'Preparar pedidos'}</DialogTitle>
            <DialogDescription>
              {bulkReady ? `${bulkReady.length} pedido${bulkReady.length === 1 ? '' : 's'} seleccionado${bulkReady.length === 1 ? '' : 's'}.` : ''}
            </DialogDescription>
          </DialogHeader>
          <div className="rounded-md bg-orange-50 px-3 py-2.5 text-sm text-orange-900">
            Confirma que estos pedidos están empacados. {bulkReady ? logisticsBulkReadyConfirmCopy(bulkReady) : ''}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setBulkReady(null)} disabled={bulkReadyMutation.isPending}>Cancelar</Button>
            <Button onClick={() => bulkReady && bulkReadyMutation.mutate(bulkReady)} disabled={bulkReadyMutation.isPending}>
              {bulkReadyMutation.isPending ? <Loader2 className="animate-spin" /> : <PackageCheck />}
              {bulkReadyMutation.isPending ? `Actualizando ${bulkProgress} de ${bulkReady?.length}…` : bulkReady ? logisticsBulkReadyActionLabel(bulkReady) : 'Confirmar'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(readyOrder)} onOpenChange={(open) => !open && closeReady()}>
        <DialogContent className="sm:max-w-md" showCloseButton={!readyMutation.isPending}>
          {readyOrder && (
            <>
              <DialogHeader>
                <DialogTitle>Confirmar pedido listo para envío</DialogTitle>
                <DialogDescription>Pedido {readyOrder.externalOrderNumber} · {sellerShortName(readyOrder.companyName)}</DialogDescription>
              </DialogHeader>
              <div className="flex gap-3 rounded-md border border-orange-200 bg-orange-50 p-4 text-orange-900">
                <PackageCheck className="mt-0.5 size-5 shrink-0" />
                <div>
                  <p className="font-semibold">Confirma que todo el pedido está empacado</p>
                  <p className="mt-1 text-sm text-orange-800">
                    {logisticsReadyConfirmCopy(readyOrder)}
                    {readyOrder.channelCode === 'ripley' && readyOrder.warehouseAddress
                      ? ` Recojo en ${readyOrder.warehouseAddress}.`
                      : ''}
                  </p>
                </div>
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={closeReady} disabled={readyMutation.isPending}>Cancelar</Button>
                <Button onClick={() => markReady(readyOrder)} disabled={readyMutation.isPending}>
                  {readyMutation.isPending ? <Loader2 className="animate-spin" /> : <PackageCheck />}
                  {readyOrder.channelCode === 'ripley' ? 'Agendar recojo en Ripley' : logisticsReadyActionLabel(readyOrder)}
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(bulkDeliver)} onOpenChange={(open) => !open && !bulkDeliverMutation.isPending && setBulkDeliver(null)}>
        <DialogContent className="sm:max-w-md" showCloseButton={!bulkDeliverMutation.isPending}>
          <DialogHeader>
            <DialogTitle>Marcar {bulkDeliver?.length} entregados</DialogTitle>
            <DialogDescription>
              {bulkDeliver ? logisticsBulkDeliverConfirmCopy(bulkDeliver.length) : ''}
            </DialogDescription>
          </DialogHeader>
          <div className="rounded-md bg-teal-50 px-3 py-2.5 text-sm text-teal-950">
            Estos pedidos propios salen de la bandeja. No se llama a un marketplace.
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setBulkDeliver(null)} disabled={bulkDeliverMutation.isPending}>Cancelar</Button>
            <Button onClick={() => bulkDeliver && bulkDeliverMutation.mutate(bulkDeliver)} disabled={bulkDeliverMutation.isPending}>
              {bulkDeliverMutation.isPending ? <Loader2 className="animate-spin" /> : <PackageCheck />}
              {bulkDeliverMutation.isPending ? `Actualizando ${bulkProgress} de ${bulkDeliver?.length}…` : `Marcar ${bulkDeliver?.length} entregados`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(deliverOrder)} onOpenChange={(open) => !open && closeDeliver()}>
        <DialogContent className="sm:max-w-md" showCloseButton={!deliverMutation.isPending}>
          {deliverOrder && (
            <>
              <DialogHeader>
                <DialogTitle>Confirmar pedido entregado</DialogTitle>
                <DialogDescription>Pedido {deliverOrder.externalOrderNumber} · {sellerShortName(deliverOrder.companyName)}</DialogDescription>
              </DialogHeader>
              <div className="flex gap-3 rounded-md border border-teal-200 bg-teal-50 p-4 text-teal-950">
                <PackageCheck className="mt-0.5 size-5 shrink-0" />
                <div>
                  <p className="font-semibold">El pedido propio ya salió</p>
                  <p className="mt-1 text-sm text-teal-900">{logisticsDeliverConfirmCopy()}</p>
                </div>
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={closeDeliver} disabled={deliverMutation.isPending}>Cancelar</Button>
                <Button onClick={() => markDelivered(deliverOrder)} disabled={deliverMutation.isPending}>
                  {deliverMutation.isPending ? <Loader2 className="animate-spin" /> : <PackageCheck />}
                  Confirmar entregado
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      <BuyerConversationSheet
        order={conversationOrder}
        unread={conversationOrder ? unreadQuery.data?.counts?.[conversationOrder.id] || 0 : 0}
        open={Boolean(conversationOrder)}
        onOpenChange={(open) => {
          if (open) return;
          setConversationOrder(null);
          void queryClient.invalidateQueries({ queryKey: ['buyer-messages-unread'] });
        }}
      />
    </div>
  );
}
