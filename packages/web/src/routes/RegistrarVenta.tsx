import { displayOrderDate, OrderDateDialog } from '../components/OrderDateDialog';
import { OrderRegistrationDatePicker } from '../components/OrderRegistrationDatePicker';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, Banknote, Loader2 } from 'lucide-react';
import api from '../lib/api';
import { usePermissions } from '../hooks/usePermissions';
import { isSalespersonOnly } from '../lib/permissions';
import {
  SALE_STEPS,
  saleReturnPath,
  saleProductCommission,
  saleProfit,
  buildManualSaleOrderPayload,
  firstInvalidSaleStep,
  limaTodayKey,
  parseSellerShippingAmount,
  productPrice,
  productStock,
  remainingSaleStock,
  saleLinesTotal,
  validateSaleStep,
  type BoletaIdentity,
  type CatalogProductForSale,
  type DocumentRequest,
  type ManualSaleInput,
  type PaymentMethod,
  type PaymentRecipient,
  type SaleLine,
  type SaleStepId,
} from '../lib/registrar-venta';
import { OWN_FLEET_CARRIER, quoteOwnFleetShipping, saleTotals } from '../lib/own-fleet-shipping';
import { formatSaleMoney } from '../lib/sale-summary';
import {
  applyOptimisticSale,
  buildOptimisticSale,
  humanizeSaleError,
  type OptimisticHome,
} from '../lib/sale-feedback';
import {
  DEFAULT_MIS_VENTAS_QUERY,
  MIS_VENTAS_QUERY_KEY,
  currentSalesMonth,
  misVentasQueryIncludesDate,
  misVentasHomeKey,
  salesMonthRange,
  showsNewestSaleFirst,
  type MisVentasQuery,
} from '../lib/mis-ventas-presentation';
import { readPaymentProof } from '../lib/payment-proof';
import { SHIPPING_CARRIERS, isSellerPricedShipping, type ShippingCarrier } from '../lib/shipping-carrier';
import { isExpressOnly, saleCourierHint, suggestSaleCourier, type StoreShippingCouriers } from '../lib/product-shipping';
import { DINSIDES_CARRIER, dinsidesAmountInput, quoteDinsidesShipping } from '../lib/dinsides-coverage';
import type { MapPlace } from '../components/PlacePicker';
import {
  SHALOM_CARRIER,
  printShalomLabels,
  resolveShalomLabel,
  type ShalomLabelDraft,
} from '../lib/shalom-label';
import { useOperatorSnackbar } from '../components/OperatorSnackbar';
import { Button } from '../components/ui/button';
import { Label } from '../components/ui/label';
import { ClienteStep, EntregaStep, PagoStep, ProductosStep, VendedorStep } from './registrar-venta/steps';
import { NewSalespersonDialog } from './registrar-venta/NewSalespersonDialog';
import { ResumenStep } from './registrar-venta/resumen';
import { FieldHint, SaleStepper, type StepState } from './registrar-venta/widgets';
import type { PaymentProof, SaleFormView, SalespersonOption } from './registrar-venta/view';

type ChannelAccount = {
  id: number;
  companyId: number;
  channelCode: string;
  active: boolean;
  settings?: { shippingCouriers?: Partial<StoreShippingCouriers> | null } | null;
};

export default function RegistrarVenta() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showSnackbar } = useOperatorSnackbar();
  const { can, isAdmin, user, loading: permissionsLoading } = usePermissions();
  const [searchParams] = useSearchParams();
  const afterSavePath = saleReturnPath(searchParams.get('from'), can('order_management'));

  const [accounts, setAccounts] = useState<ChannelAccount[]>([]);
  const [loadError, setLoadError] = useState('');
  const [selectedSalespersonId, setSelectedSalespersonId] = useState('');
  const [salespersonCreatorOpen, setSalespersonCreatorOpen] = useState(false);
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [documentRequest, setDocumentRequest] = useState<DocumentRequest>('none');
  const [boletaIdentity, setBoletaIdentity] = useState<BoletaIdentity>('dni');
  const [customerDocumentNumber, setCustomerDocumentNumber] = useState('');
  const [legalName, setLegalName] = useState('');
  const [fiscalAddress, setFiscalAddress] = useState('');
  const [search, setSearch] = useState('');
  const [submittedSearch, setSubmittedSearch] = useState('');
  const [lines, setLines] = useState<SaleLine[]>([]);
  const [delivery, setDelivery] = useState<'recojo' | 'envio'>('envio');
  const [deliveryDate, setDeliveryDate] = useState(limaTodayKey);
  const [chosenCarrier, setShippingCarrier] = useState<ShippingCarrier | ''>('');
  const [sellerShippingInput, setSellerShippingInput] = useState('');
  /** Último precio que puso la tarifa de Dinsides. Si el vendedor lo cambió, ya no se pisa. */
  const [autoShippingInput, setAutoShippingInput] = useState('');
  const [dropoffPlace, setDropoffPlace] = useState<MapPlace | null>(null);
  const [shippingNote, setShippingNote] = useState('');
  const [shippingStreet, setShippingStreet] = useState('');
  /** El vendedor eligió el reparto a mano: la sugerencia ya no lo cambia. */
  const [carrierTouched, setCarrierTouched] = useState(false);
  const [collectOnDelivery, setCollectOnDelivery] = useState(true);
  const [shalomLabel, setShalomLabel] = useState<ShalomLabelDraft>({});
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('despues');
  const [receivedBy, setReceivedBy] = useState('');
  const [paidTo, setPaidTo] = useState<PaymentRecipient | ''>('');
  const [paymentProof, setPaymentProof] = useState<PaymentProof | null>(null);
  const [creating, setCreating] = useState(false);
  const [orderDate, setOrderDate] = useState(limaTodayKey);
  const registrationDate = isAdmin ? orderDate : limaTodayKey();
  const [dateConfirmationOpen, setDateConfirmationOpen] = useState(false);

  const [requestedStepId, setRequestedStepId] = useState<SaleStepId | null>(null);
  const [reachedIndex, setReachedIndex] = useState(0);
  const [stepError, setStepError] = useState('');
  const salespersonOnly = isSalespersonOnly(user);
  const steps = salespersonOnly ? SALE_STEPS.filter((step) => step.id !== 'vendedor') : SALE_STEPS;
  const stepIndex = Math.max(0, steps.findIndex(({ id }) => id === requestedStepId));
  const stepId = steps[stepIndex].id;

  useEffect(() => {
    api.listOrderChannelAccounts({ active: true }).then((accountRows) => {
      setAccounts(Array.isArray(accountRows) ? accountRows : []);
    }).catch((error: any) => {
      setLoadError(error?.message || 'No se pudo cargar el canal de venta manual.');
    });
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => setSubmittedSearch(search.trim()), 220);
    return () => window.clearTimeout(timer);
  }, [search]);

  const productsQuery = useQuery({
    queryKey: ['sale-product-search', submittedSearch],
    queryFn: () => api.listCatalogProducts({
      search: submittedSearch || undefined,
      status: 'active',
      sortBy: 'updatedAt',
      sortDir: 'desc',
      limit: 12,
    }),
    enabled: !permissionsLoading && stepId === 'productos',
    staleTime: 15_000,
    placeholderData: (previous) => previous,
  });

  const fleetQuery = useQuery({
    queryKey: ['own-fleet-config'],
    queryFn: api.getOwnFleetConfig,
    staleTime: 30_000,
  });
  const fleetConfig = fleetQuery.data;
  const salespeopleQuery = useQuery({
    queryKey: ['active-salespeople'],
    queryFn: api.listActiveSalespeople,
    enabled: !permissionsLoading && !salespersonOnly,
    staleTime: 30_000,
  });
  const salespeople = (salespeopleQuery.data || []) satisfies SalespersonOption[];
  const salespersonId = salespersonOnly ? String(user?.id || '') : selectedSalespersonId;

  const manualAccount = useMemo(
    () => accounts.find((account) => account.channelCode === 'manual' && account.active) || null,
    [accounts],
  );
  const products = (productsQuery.data?.products || []) as CatalogProductForSale[];
  // Couriers de la tienda web de la misma empresa (Canales → tienda → Envío): Lima y provincia.
  const storeCouriers = (
    accounts.find((account) => account.channelCode === 'external' && account.companyId === manualAccount?.companyId && account.settings?.shippingCouriers)
    || accounts.find((account) => account.channelCode === 'external' && account.settings?.shippingCouriers)
  )?.settings?.shippingCouriers ?? null;
  const suggestCourier = (place: MapPlace | null, method: 'envio' | 'recojo' = delivery) => suggestSaleCourier({
    delivery: method,
    place,
    shippingTypes: lines.map((line) => line.shippingType),
    couriers: storeCouriers,
  });
  const courierSuggestion = suggestCourier(dropoffPlace);
  // Productos solo Express: salen con nuestra movilidad; el reparto no se elige.
  const expressOnly = isExpressOnly(lines.map((line) => line.shippingType));
  const shippingCarrier: ShippingCarrier | '' = delivery === 'envio' && expressOnly ? OWN_FLEET_CARRIER : chosenCarrier;
  const suggestedCarrier = SHIPPING_CARRIERS.some((option) => option.value === courierSuggestion.carrier)
    ? courierSuggestion.carrier as ShippingCarrier
    : null;
  const sellerShippingAmount = parseSellerShippingAmount(sellerShippingInput);
  const shippingQuote = delivery === 'envio' && shippingCarrier === OWN_FLEET_CARRIER
    ? quoteOwnFleetShipping(dropoffPlace, fleetConfig)
    : null;
  const dinsidesQuote = delivery === 'envio' && shippingCarrier === DINSIDES_CARRIER
    ? quoteDinsidesShipping(dropoffPlace)
    : null;
  const totals = saleTotals(
    saleLinesTotal(lines),
    shippingQuote,
    delivery === 'envio' && isSellerPricedShipping(shippingCarrier) ? (sellerShippingAmount ?? 0) : 0,
  );
  const profit = saleProfit(lines);

  const resolvedShalomLabel = resolveShalomLabel(shalomLabel, {
    name: customerName,
    phone: customerPhone,
    dni: documentRequest === 'boleta' && boletaIdentity === 'dni' ? customerDocumentNumber : '',
  });

  const saleInput: ManualSaleInput = {
    channelAccountId: manualAccount?.id,
    salespersonId,
    customerName,
    customerPhone,
    lines,
    delivery,
    deliveryDate,
    shippingCarrier,
    sellerShippingAmount,
    dropoffPlace,
    shippingStreet,
    shippingNote,
    collectOnDelivery,
    shalomLabel: shippingCarrier === SHALOM_CARRIER ? resolvedShalomLabel : null,
    paymentMethod,
    receivedBy,
    paidTo,
    paymentProof,
    documentRequest,
    boletaIdentity,
    customerDocumentNumber,
    legalName,
    fiscalAddress,
  };

  const isLastStep = stepId === 'resumen';
  const blockingStep = firstInvalidSaleStep(saleInput, fleetConfig);
  const blockingMessage = blockingStep ? validateSaleStep(blockingStep, saleInput, fleetConfig) : null;

  /** Pone el courier sugerido mientras el vendedor no haya elegido otro. */
  const applySuggestedCarrier = (place: MapPlace | null, method: 'envio' | 'recojo' = delivery) => {
    if (carrierTouched || method !== 'envio') return;
    const suggestion = suggestCourier(place, method);
    const carrier = SHIPPING_CARRIERS.find((option) => option.value === suggestion.carrier)?.value;
    if (!carrier || carrier === shippingCarrier) return;
    setShippingCarrier(carrier);
    syncDinsidesPrice(carrier, place);
  };

  const goToStep = (next: SaleStepId, error = '') => {
    const nextIndex = steps.findIndex((step) => step.id === next);
    if (nextIndex === -1) return;
    if (next === 'entrega') applySuggestedCarrier(dropoffPlace);
    setStepError(error);
    setRequestedStepId(next);
    setReachedIndex((current) => Math.max(current, nextIndex));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const goNext = () => {
    const error = validateSaleStep(stepId, saleInput, fleetConfig);
    if (error) {
      setStepError(error);
      if (stepId === 'vendedor') {
        document.getElementById('sale-salesperson-heading')?.focus();
      }
      return;
    }
    const next = steps[stepIndex + 1];
    if (next) goToStep(next.id);
  };

  const goBack = () => {
    const previous = steps[stepIndex - 1];
    if (previous) goToStep(previous.id);
  };

  const stepStateOf = (id: SaleStepId): StepState => {
    if (id === stepId) return 'current';
    if (steps.findIndex((step) => step.id === id) > reachedIndex) return 'pending';
    return validateSaleStep(id, saleInput, fleetConfig) ? 'invalid' : 'done';
  };

  const addProduct = (product: CatalogProductForSale) => {
    if (remainingSaleStock(product, lines) <= 0) return;
    const price = productPrice(product);
    const available = productStock(product);
    setStepError('');
    setLines((current) => {
      if (remainingSaleStock(product, current) <= 0) return current;
      const existing = current.find((line) => line.productId === product.id);
      if (existing) {
        return current.map((line) => line.productId === product.id
          ? { ...line, quantity: line.quantity + 1, available }
          : line);
      }
      return [...current, {
        id: `${product.id}-${Date.now()}`,
        productId: product.id,
        sku: String(product.mainSku || '').trim(),
        name: product.name,
        imageUrl: product.imageUrl,
        shopSku: product.listings?.[0]?.shopSku || null,
        catalogPrice: price,
        commissionAmount: product.commissionAmount,
        unitPrice: price,
        quantity: 1,
        available,
        shippingType: product.shippingType ?? null,
      }];
    });
  };

  const attachProof = (file: File | undefined) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      showSnackbar({ message: 'La constancia debe ser una foto o captura.', tone: 'error', duration: 6000 });
      return;
    }
    void readPaymentProof(file)
      .then(setPaymentProof)
      .catch((error: Error) => {
        showSnackbar({
          message: humanizeSaleError(error.message || 'No se pudo adjuntar la constancia.'),
          tone: 'error',
          duration: 6000,
        });
      });
  };

  const registerSale = async (dateConfirmed = false) => {
    if (blockingStep) {
      goToStep(blockingStep, blockingMessage || '');
      return;
    }

    const customDate = isAdmin && orderDate !== limaTodayKey();
    if (customDate && !dateConfirmed) {
      setDateConfirmationOpen(true);
      return;
    }

    let payload;
    try {
      payload = buildManualSaleOrderPayload(saleInput, fleetConfig);
    } catch (error: any) {
      setStepError(humanizeSaleError(error?.message));
      return;
    }

    const { orderedAt: _defaultTimestamp, ...salePayload } = payload;
    const withDinsides = delivery === 'envio' && shippingCarrier === DINSIDES_CARRIER;
    const requestPayload = {
      ...salePayload,
      ...(customDate ? { orderDate, dateConfirmed: true, dateFinalConfirmed: true } : {}),
    };
    const registered = {
      orderDate: customDate ? orderDate : undefined,
      number: payload.externalOrderNumber,
      customer: String(payload.customer?.name || customerName).trim(),
      total: Number(payload.total) || 0,
    };
    const optimisticSale = buildOptimisticSale({
      orderNumber: registered.number,
      customerName: registered.customer,
      total: registered.total,
      commission: saleProductCommission(lines),
      paymentMethod,
      paidTo,
      paymentProof,
      items: lines.map((line) => ({
        name: line.name,
        sku: line.sku,
        quantity: line.quantity,
        imageUrl: line.imageUrl,
      })),
      orderedAt: customDate ? new Date(`${orderDate}T12:00:00-05:00`).toISOString() : payload.orderedAt,
    });
    // Every cached Mis ventas page gets the new numbers; only pages that list newest-first get the row.
    const previousHomes = queryClient.getQueriesData<OptimisticHome>({ queryKey: [MIS_VENTAS_QUERY_KEY] });
    const knownHome = previousHomes.find(([, data]) => data)?.[1];
    const commissionPercent = Number(knownHome?.commissionPercent) || 0;
    const currentRange = salesMonthRange(currentSalesMonth());
    const firstPageKey = misVentasHomeKey({ ...DEFAULT_MIS_VENTAS_QUERY, from: currentRange.from, to: currentRange.to });
    const cachedKeys = new Set(previousHomes.map(([key]) => JSON.stringify(key)));
    if (!cachedKeys.has(JSON.stringify(firstPageKey))) {
      previousHomes.push([firstPageKey, undefined]);
    }
    for (const [key, data] of customDate ? [] : previousHomes) {
      const pageQuery = key[1] as Partial<MisVentasQuery> | undefined;
      const saleTimestamp = optimisticSale.orderedAt || optimisticSale.createdAt;
      const saleDate = limaTodayKey(saleTimestamp ? new Date(saleTimestamp) : new Date());
      if (!misVentasQueryIncludesDate(pageQuery, saleDate)) continue;
      queryClient.setQueryData<OptimisticHome>(key, applyOptimisticSale(
        data ?? { ...knownHome, orders: [], ordersTotal: 0, limit: pageQuery?.limit },
        optimisticSale,
        commissionPercent,
        { prepend: showsNewestSaleFirst(pageQuery) },
      ));
    }

    // Optimistic: show the list with the new sale right away, then confirm in the background.
    setCreating(true);
    navigate(afterSavePath, { replace: true, state: { registered } });

    try {
      await api.createManagedOrder(requestPayload);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: [MIS_VENTAS_QUERY_KEY] }),
        queryClient.invalidateQueries({ queryKey: ['managed-orders'] }),
        queryClient.invalidateQueries({ queryKey: ['managed-order-sales-pulse'] }),
      ]);
      if (withDinsides) {
        showSnackbar({ message: `Venta ${registered.number} registrada. Envío Dinsides programado en 10 minutos.`, tone: 'success', duration: 8000 });
      }
      const savedShalomLabel = payload.shipping.shalom;
      if (savedShalomLabel) {
        // El pedido ya existe: la etiqueta se imprime aquí o luego desde la bandeja.
        showSnackbar({
          message: `Pedido ${registered.number} confirmado. Imprime la etiqueta Shalom.`,
          tone: 'success',
          duration: null,
          action: {
            label: 'Imprimir etiqueta',
            onClick: () => printShalomLabels([{ ...savedShalomLabel, orderNumber: registered.number }]),
          },
        });
      }
    } catch (error: any) {
      for (const [key, data] of customDate ? [] : previousHomes) {
        if (data) queryClient.setQueryData(key, data);
        else queryClient.removeQueries({ queryKey: key, exact: true });
      }
      navigate(afterSavePath, { replace: true, state: { saveFailed: true, saveError: error?.message } });
    } finally {
      setCreating(false);
    }
  };

  const channelMissing = !loadError && accounts.length > 0 && !manualAccount;
  const setupError = loadError
    ? humanizeSaleError(loadError)
    : channelMissing
      ? 'Todavía no hay un canal de venta manual habilitado.'
      : '';
  const submitDisabled = creating || !!loadError || channelMissing;

  const addCreatedSalesperson = async (salesperson: SalespersonOption) => {
    queryClient.setQueryData<SalespersonOption[]>(['active-salespeople'], (current = []) => (
      [...current.filter((option) => option.id !== salesperson.id), salesperson]
        .sort((left, right) => left.name.localeCompare(right.name, 'es'))
    ));
    setSelectedSalespersonId(salesperson.id);
    setStepError('');
    showSnackbar({ message: `${salesperson.name} ya está disponible.`, tone: 'success' });
  };

  /** Pone la tarifa de Dinsides mientras el vendedor no haya escrito otro precio. */
  function syncDinsidesPrice(carrier: ShippingCarrier | '', place: MapPlace | null) {
    if (sellerShippingInput !== '' && sellerShippingInput !== autoShippingInput) return;
    const quote = carrier === DINSIDES_CARRIER ? quoteDinsidesShipping(place) : null;
    const next = quote?.covered ? dinsidesAmountInput(quote.amount) : '';
    setSellerShippingInput(next);
    setAutoShippingInput(next);
  }

  const view: SaleFormView = {
    showSalespersonSelector: !salespersonOnly,
    salespeople,
    salespeopleLoading: salespeopleQuery.isPending,
    salespeopleError: salespeopleQuery.error
      ? humanizeSaleError(
        salespeopleQuery.error instanceof Error
          ? salespeopleQuery.error.message
          : 'No se pudieron cargar los vendedores.',
      )
      : (!salespeopleQuery.isPending && salespeople.length === 0 ? 'No hay vendedores activos.' : ''),
    salespersonId,
    setSalespersonId: (value) => {
      setSelectedSalespersonId(value);
      setStepError('');
    },
    canCreateSalesperson: can('users'),
    openSalespersonCreator: () => setSalespersonCreatorOpen(true),
    customerName,
    setCustomerName: (value) => {
      setCustomerName(value);
      setStepError('');
    },
    customerPhone,
    setCustomerPhone: (value) => {
      setCustomerPhone(value);
      setStepError('');
    },
    documentRequest,
    setDocumentRequest,
    boletaIdentity,
    setBoletaIdentity,
    customerDocumentNumber,
    setCustomerDocumentNumber: (value) => {
      setCustomerDocumentNumber(value);
      setStepError('');
    },
    legalName,
    setLegalName,
    fiscalAddress,
    setFiscalAddress,
    lines,
    setLines,
    updateLine: (id, patch) => {
      setStepError('');
      setLines((current) => current.map((line) => line.id === id ? { ...line, ...patch } : line));
    },
    removeLine: (id) => setLines((current) => current.filter((line) => line.id !== id)),
    delivery,
    setDelivery: (value) => {
      setDelivery(value);
      applySuggestedCarrier(dropoffPlace, value);
    },
    deliveryDate,
    setDeliveryDate: (value) => {
      setDeliveryDate(value);
      setStepError('');
    },
    shippingCarrier,
    expressOnly,
    setShippingCarrier: (value) => {
      setCarrierTouched(Boolean(value) && value !== suggestedCarrier);
      setShippingCarrier(value);
      syncDinsidesPrice(value, dropoffPlace);
      setStepError('');
    },
    sellerShippingInput,
    setSellerShippingInput: (value) => {
      setSellerShippingInput(value);
      setStepError('');
    },
    dropoffPlace,
    setDropoffPlace: (place) => {
      setDropoffPlace(place);
      const suggestion = suggestCourier(place);
      const suggested = SHIPPING_CARRIERS.find((option) => option.value === suggestion.carrier)?.value;
      if (!carrierTouched && suggested && suggested !== shippingCarrier) {
        setShippingCarrier(suggested);
        syncDinsidesPrice(suggested, place);
      } else {
        syncDinsidesPrice(shippingCarrier, place);
      }
      setStepError('');
    },
    dinsidesQuote,
    useDinsidesPrice: (amount) => {
      const next = dinsidesAmountInput(amount);
      setSellerShippingInput(next);
      setAutoShippingInput(next);
      setStepError('');
    },
    shippingNote,
    setShippingNote,
    shippingStreet,
    setShippingStreet: (value) => {
      setShippingStreet(value);
      setStepError('');
    },
    collectOnDelivery,
    setCollectOnDelivery: (value) => {
      setCollectOnDelivery(value);
      if (!value && paymentMethod === 'despues') setPaymentMethod('yape_plin');
      if (!value && !paidTo) setPaidTo('empresa');
      setStepError('');
    },
    courierSuggestion,
    suggestedCarrier,
    courierHint: saleCourierHint(courierSuggestion),
    shalomLabel,
    setShalomLabel,
    paymentMethod,
    setPaymentMethod,
    receivedBy,
    setReceivedBy,
    paidTo,
    setPaidTo,
    paymentProof,
    setPaymentProof,
    attachProof,
    openProductPicker: () => document.getElementById('sale-product-search')?.focus(),
    productSearch: search,
    setProductSearch: setSearch,
    productResults: products,
    productsFetching: productsQuery.isFetching,
    productsSearched: submittedSearch,
    addProduct,
    canAddProduct: (product) => remainingSaleStock(product, lines) > 0,
    storeCouriers,
    fleetOrigin: fleetConfig?.origin ?? null,
    shippingQuote,
    totals,
    goToStep,
    navigate,
  };

  if (permissionsLoading) {
    return <p role="status" className="mx-auto max-w-3xl px-4 py-6 text-sm text-muted-foreground">Cargando formulario…</p>;
  }

  return (
    <>
      {dateConfirmationOpen && (
        <OrderDateDialog
          currentDate={limaTodayKey()}
          initialDate={orderDate}
          pending={creating}
          onClose={() => setDateConfirmationOpen(false)}
          onConfirm={() => {
            setDateConfirmationOpen(false);
            void registerSale(true);
          }}
        />
      )}
      <form
      onSubmit={(event) => {
        event.preventDefault();
        if (isLastStep) {
          void registerSale();
          return;
        }
        goNext();
      }}
      className="mx-auto max-w-3xl pb-[calc(7rem+env(safe-area-inset-bottom))] sm:pb-4 xl:max-w-6xl"
    >
      <div className="space-y-3">
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 sm:grid-cols-[minmax(0,1fr)_auto_auto]">
          <Button
            type="button"
            variant="ghost"
            className="-ml-2 h-9 cursor-pointer justify-self-start px-2 text-muted-foreground hover:text-foreground"
            onClick={() => navigate(afterSavePath)}
          >
            <ArrowLeft /> Volver
          </Button>
          <div className="col-span-2 row-start-2 flex flex-wrap items-center gap-x-2 gap-y-1.5 sm:col-span-1 sm:col-start-2 sm:row-start-1">
            {isAdmin ? (
              <>
                <Label htmlFor="order-date" className="text-xs text-muted-foreground">Fecha de registro</Label>
                <div className="min-w-0 max-w-full">
                  <OrderRegistrationDatePicker id="order-date" value={orderDate} onChange={setOrderDate} />
                </div>
              </>
            ) : (
              <>
                <span className="text-xs text-muted-foreground">Fecha de registro</span>
                <time dateTime={registrationDate} className="text-sm font-medium">{displayOrderDate(registrationDate)}</time>
              </>
            )}
          </div>
          <p className="col-start-2 row-start-1 text-xs text-muted-foreground tabular-nums sm:col-start-3">
            Paso {stepIndex + 1} de {steps.length}
          </p>
        </div>

        <SaleStepper steps={steps} current={stepId} stateOf={stepStateOf} onSelect={goToStep} />

        {setupError && (
          <p className="rounded-md bg-destructive/5 px-3 py-2.5 text-sm font-medium text-destructive ring-1 ring-destructive/20">
            {setupError}
          </p>
        )}

        {stepId === 'cliente' && <ClienteStep view={view} />}
        {stepId === 'vendedor' && <VendedorStep view={view} selectionError={stepError} />}
        {stepId === 'productos' && <ProductosStep view={view} />}
        {stepId === 'entrega' && <EntregaStep view={view} />}
        {stepId === 'pago' && <PagoStep view={view} />}
        {stepId === 'resumen' && (
          <ResumenStep view={view} blockingMessage={blockingMessage} blockingStep={blockingStep} />
        )}

        {stepError && stepId !== 'vendedor' ? (
          <p className="rounded-md bg-destructive/5 px-3 py-2.5 text-sm font-medium text-destructive ring-1 ring-destructive/20">
            {stepError}
          </p>
        ) : null}
      </div>

      <div className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-background/95 px-4 py-3 backdrop-blur supports-[backdrop-filter]:bg-background/90 sm:static sm:z-auto sm:mt-3 sm:rounded-md sm:border sm:border-border sm:bg-card sm:px-4 sm:py-3 sm:backdrop-blur-none">
        <div className="mx-auto flex max-w-3xl items-center gap-3 pb-[env(safe-area-inset-bottom)] xl:max-w-6xl">
          {/* El resumen ya muestra el desglose completo; aquí solo se repite mientras se arma la venta. */}
          {!isLastStep && totals.total > 0 ? (
            <div className="min-w-0 flex-1">
              <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                {totals.shipping > 0 ? `Productos ${formatSaleMoney(totals.products)} · Envío ${formatSaleMoney(totals.shipping)}` : 'Total'}
              </p>
              <p className="truncate text-xl font-semibold tracking-tight tabular-nums">{formatSaleMoney(totals.total)}</p>
              {profit != null ? (
                <p className="truncate text-xs tabular-nums text-emerald-700 dark:text-emerald-400">
                  Ganas {formatSaleMoney(profit)}
                </p>
              ) : null}
            </div>
          ) : (
            <div className="flex-1" aria-hidden="true" />
          )}
          {stepIndex > 0 ? (
            <Button type="button" variant="outline" className="h-11 shrink-0 cursor-pointer sm:h-9" onClick={goBack}>
              Atrás
            </Button>
          ) : null}
          {isLastStep ? (
            <Button type="submit" className="h-11 shrink-0 cursor-pointer sm:h-9" disabled={submitDisabled}>
              {creating ? <Loader2 className="animate-spin motion-reduce:animate-none" /> : <Banknote />}
              {creating ? 'Registrando…' : 'Registrar venta'}
            </Button>
          ) : (
            <Button type="submit" className="h-11 shrink-0 cursor-pointer sm:h-9">
              Continuar <ArrowRight />
            </Button>
          )}
        </div>
      </div>

      </form>
      <NewSalespersonDialog
        open={salespersonCreatorOpen}
        onOpenChange={setSalespersonCreatorOpen}
        onCreated={addCreatedSalesperson}
      />
    </>
  );
}
