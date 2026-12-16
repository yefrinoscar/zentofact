import { useState, type ReactNode } from 'react';
import {
  ArrowLeftRight,
  Banknote,
  Check,
  Clock,
  Copy,
  ExternalLink,
  ImagePlus,
  MapPin,
  Package,
  Plus,
  Loader2,
  Minus,
  Search,
  Store,
  Zap,
  Trash2,
  TriangleAlert,
  Truck,
  User,
  UserPlus,
  Wallet,
  X,
} from 'lucide-react';
import {
  BOLETA_IDENTITIES,
  DOCUMENT_REQUESTS,
  PAYMENT_METHODS,
  PAYMENT_RECIPIENTS,
  needsDigitalPayment,
  clampSaleQuantity,
  limaTodayKey,
  productPrice,
  productStock,
  recipientRequirements,
  saleLineProfit,
  type DocumentRequest,
} from '../../lib/registrar-venta';
import dinsidesLogo from '../../assets/dinsides.png';
import yapeLogo from '../../assets/yape.png';
import plinLogo from '../../assets/plin.png';
import shalomLogo from '../../assets/shalom.png';
import {
  OWN_FLEET_CARRIER,
  OWN_FLEET_COVERAGE_HINT,
  OWN_FLEET_OUT_OF_RANGE_MESSAGE,
} from '../../lib/own-fleet-shipping';
import { SHIPPING_CARRIERS, isSellerPricedShipping } from '../../lib/shipping-carrier';
import {
  DINSIDES_AGENCY_AMOUNT,
  DINSIDES_CARRIER,
  DINSIDES_COVERAGE_URL,
  DINSIDES_MIN_AMOUNT,
  DINSIDES_PACKAGE_LIMIT,
  DINSIDES_ZONE_LIST,
} from '../../lib/dinsides-coverage';
import { SHALOM_CARRIER, resolveShalomLabel, type ShalomLabel } from '../../lib/shalom-label';
import { copyText } from '../../lib/clipboard';
import { formatDistanceKm, formatSaleMoney } from '../../lib/sale-summary';
import {
  pickupHours,
  pickupMapsUrl,
  pickupMessage,
  pickupPoint,
  type PickupPoint,
} from '../../lib/pickup-message';
import { cn } from '../../lib/cn';
import { PlacePicker } from '../../components/PlacePicker';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '../../components/ui/popover';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../components/ui/select';
import { Choice, DeliveryDatePicker, FieldRow, NUMBER_INPUT, OptionCard, ProductPhoto, Question, StepPanel, SuggestedBadge } from './widgets';
import { dinsidesZonePlace, quoteDinsidesShipping, searchDinsidesZones } from '../../lib/dinsides-coverage';
import { DinsidesCoverageMap } from '../../components/DinsidesCoverageMap';
import type { SaleFormView } from './view';

/** Lo que el vendedor le manda al cliente: dónde recoger, a qué hora y el pin. */
function PickupCard({ origin }: { origin?: Partial<PickupPoint> | null }) {
  const point = pickupPoint(origin);
  const message = pickupMessage(point);
  const mapsUrl = pickupMapsUrl(point);
  const [copied, setCopied] = useState(false);

  return (
    <div className="space-y-2 rounded-md bg-muted/50 px-3 py-2.5 ring-1 ring-border">
      <div className="flex items-start gap-2">
        <MapPin className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium leading-5">{point.address}</p>
          <p className="text-xs text-muted-foreground">Recojo de {pickupHours(point)}</p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-border pt-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-8 cursor-pointer"
          onClick={async () => {
            // Si el portapapeles falla, el texto sigue visible abajo para copiarlo a mano.
            if (!(await copyText(message))) return;
            setCopied(true);
            window.setTimeout(() => setCopied(false), 2500);
          }}
        >
          {copied ? <Check className="text-emerald-600" /> : <Copy />}
          {copied ? 'Copiado' : 'Copiar indicaciones'}
        </Button>
        <a
          href={mapsUrl}
          target="_blank"
          rel="noreferrer"
          className="inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-sm text-muted-foreground hover:text-foreground"
        >
          <ExternalLink className="size-3.5" /> Abrir mapa
        </a>
      </div>
      <p className="whitespace-pre-line break-words text-xs leading-5 text-muted-foreground">{message}</p>
    </div>
  );
}

function selectDocument(view: SaleFormView, value: DocumentRequest) {
  view.setDocumentRequest(value);
  if (value === 'factura' && !view.legalName.trim()) view.setLegalName(view.customerName);
  view.setCustomerDocumentNumber('');
}

function DocumentFields({ view }: { view: SaleFormView }) {
  if (view.documentRequest === 'boleta') {
    return (
      <FieldRow label={view.boletaIdentity === 'ce' ? 'CE' : 'DNI'} htmlFor="customer-document">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <Choice
            value={view.boletaIdentity}
            options={BOLETA_IDENTITIES}
            onChange={(value) => {
              view.setBoletaIdentity(value);
              view.setCustomerDocumentNumber('');
            }}
            ariaLabel="Tipo de documento"
          />
          <Input
            id="customer-document"
            value={view.customerDocumentNumber}
            onChange={(event) => {
              const next = view.boletaIdentity === 'dni'
                ? event.target.value.replace(/\D/g, '').slice(0, 8)
                : event.target.value.replace(/[^A-Za-z0-9]/g, '').slice(0, 12);
              view.setCustomerDocumentNumber(next);
            }}
            placeholder={view.boletaIdentity === 'ce' ? '001234567' : '12345678'}
            inputMode={view.boletaIdentity === 'dni' ? 'numeric' : 'text'}
            autoComplete="off"
            className="sm:max-w-56"
          />
        </div>
      </FieldRow>
    );
  }

  if (view.documentRequest === 'factura') {
    return (
      <>
        <FieldRow label="RUC" htmlFor="customer-ruc">
          <Input
            id="customer-ruc"
            value={view.customerDocumentNumber}
            onChange={(event) => view.setCustomerDocumentNumber(event.target.value.replace(/\D/g, '').slice(0, 11))}
            placeholder="20123456789"
            inputMode="numeric"
            autoComplete="off"
          />
        </FieldRow>
        <FieldRow label="Razón social" htmlFor="legal-name">
          <Input
            id="legal-name"
            value={view.legalName}
            onChange={(event) => view.setLegalName(event.target.value)}
            placeholder="Empresa S.A.C."
            autoComplete="organization"
          />
        </FieldRow>
        <FieldRow label="Dirección fiscal" htmlFor="fiscal-address">
          <Input
            id="fiscal-address"
            value={view.fiscalAddress}
            onChange={(event) => view.setFiscalAddress(event.target.value)}
            placeholder="Av. …"
            autoComplete="street-address"
          />
        </FieldRow>
      </>
    );
  }

  return null;
}

function requiredBy(required: boolean) {
  return required ? null : <span className="text-xs font-normal text-muted-foreground">· opcional</span>;
}

/** Destinatario: lo que pide el reparto elegido (Dinsides: nombre, celular y dirección exacta). */
export function ClienteStep({ view }: { view: SaleFormView }) {
  const required = recipientRequirements(view);
  const carrier = COURIER_BRANDS[view.shippingCarrier || '']?.label || 'el courier';
  const envio = view.delivery === 'envio';
  return (
    <StepPanel title="¿Quién lo recibe?" hint={envio ? `Los datos que necesita ${carrier} para entregar.` : 'Quién recoge en tienda.'} icon={User}>
      <div className="grid gap-6 xl:grid-cols-2 xl:items-start">
        <div className="space-y-6">
          <Question title="Datos de contacto">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="customer-name" className="text-xs">Nombre {requiredBy(required.name)}</Label>
                <Input
                  id="customer-name"
                  value={view.customerName}
                  onChange={(event) => view.setCustomerName(event.target.value)}
                  placeholder="Nombre de quien recibe"
                  autoComplete="name"
                  className="h-10"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="customer-phone" className="text-xs">Celular {requiredBy(required.phone)}</Label>
                <Input
                  id="customer-phone"
                  value={view.customerPhone}
                  onChange={(event) => view.setCustomerPhone(event.target.value.replace(/\D/g, '').slice(0, 15))}
                  placeholder="999 999 999"
                  inputMode="numeric"
                  autoComplete="tel"
                  className="h-10 tabular-nums"
                />
              </div>
            </div>
          </Question>

          <Question title="¿Pide comprobante?">
            <Choice
              value={view.documentRequest}
              options={DOCUMENT_REQUESTS}
              onChange={(value) => selectDocument(view, value)}
              ariaLabel="Comprobante"
            />
            {view.documentRequest !== 'none' ? (
              <p className="text-xs text-muted-foreground">Se emite después desde Pedidos.</p>
            ) : null}
            <DocumentFields view={view} />
          </Question>
        </div>
        <div className="space-y-6">
          {required.showStreet ? (
            <Question
              title="¿Dónde exactamente?"
              hint={view.dropoffPlace ? (
                <span className="inline-flex items-center gap-1"><MapPin className="size-3" /> {view.dropoffPlace.label}</span>
              ) : undefined}
            >
              <div className="space-y-3">
                <div className="space-y-1.5">
                  <Label htmlFor="shipping-street" className="text-xs">Calle y número {requiredBy(required.street)}</Label>
                  <Input
                    id="shipping-street"
                    value={view.shippingStreet}
                    onChange={(event) => view.setShippingStreet(event.target.value)}
                    placeholder="Av. Larco 345, Dpto 402"
                    autoComplete="street-address"
                    className="h-10"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="shipping-note" className="text-xs">Referencia {requiredBy(false)}</Label>
                  <Input
                    id="shipping-note"
                    value={view.shippingNote}
                    onChange={(event) => view.setShippingNote(event.target.value)}
                    placeholder="Frente al parque, puerta verde…"
                    className="h-10"
                  />
                </div>
              </div>
            </Question>
          ) : null}
        </div>
      </div>
    </StepPanel>
  );
}

/**
 * Campo numérico con borrador local: deja vaciar el campo mientras se escribe y
 * confirma el valor recién al salir. Sin esto, borrar la cantidad la dejaba
 * pegada en 1 y el precio no se podía reemplazar de corrido.
 */
function EditableNumberInput({
  id,
  value,
  inputMode,
  normalize,
  onChange,
  className,
}: {
  id: string;
  value: number;
  inputMode: 'numeric' | 'decimal';
  normalize: (raw: string) => number;
  onChange: (value: number) => void;
  className?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const decimal = inputMode === 'decimal';
  const shown = draft ?? String(value);

  const commit = (raw: string) => {
    const next = normalize(raw);
    if (Number.isFinite(next) && next !== value) onChange(next);
  };

  return (
    <Input
      id={id}
      type="text"
      inputMode={inputMode}
      autoComplete="off"
      value={shown}
      onChange={(event) => {
        const raw = event.target.value;
        if (decimal ? !/^\d*(?:[.,]\d*)?$/.test(raw) : !/^\d*$/.test(raw)) return;
        setDraft(raw);
        if (raw.trim() !== '') commit(raw);
      }}
      onBlur={() => {
        const raw = draft;
        setDraft(null);
        // Vacío al salir: se restaura el último valor válido en vez de forzar 1 o 0.
        if (raw !== null && raw.trim() !== '') commit(raw);
      }}
      className={className}
    />
  );
}

const COURIER_BRANDS: Record<string, { label: string; logo?: string; icon?: typeof Truck }> = {
  dinsides: { label: 'Dinsides', logo: dinsidesLogo },
  shaloom: { label: 'Shalom', logo: shalomLogo },
  nosotros: { label: 'Express', icon: Zap },
  marvisuar: { label: 'Marvisuar', icon: Truck },
  olva: { label: 'Olva', icon: Truck },
};

/** Con qué courier sale un producto según su tipo de envío y los couriers de la tienda (Lima). */
function productCourier(shippingType: string | null | undefined, couriers: SaleFormView['storeCouriers']) {
  const type = String(shippingType || '').toLowerCase();
  if (type === 'express') return 'nosotros';
  if (type === 'courier') return couriers?.lima || null;
  return null;
}

export function CourierTag({ carrier, className }: { carrier: string | null; className?: string }) {
  const brand = carrier ? COURIER_BRANDS[carrier] : null;
  if (!brand) {
    return (
      <span className={cn('inline-flex h-6 items-center gap-1 rounded-md bg-muted px-2 text-xs text-muted-foreground', className)}>
        <Truck className="size-3" /> Sin courier
      </span>
    );
  }
  const Icon = brand.icon;
  return (
    <span className={cn('inline-flex h-6 items-center gap-1.5 rounded-md bg-background px-1.5 pr-2 text-xs font-medium ring-1 ring-border', className)}>
      {brand.logo
        ? <img src={brand.logo} alt="" className="size-4 rounded-[4px] object-cover" />
        : Icon ? <Icon className="size-3.5 text-muted-foreground" /> : null}
      {brand.label}
    </span>
  );
}

function SalespersonPicker({ view, selectionError }: { view: SaleFormView; selectionError?: string }) {
  const [search, setSearch] = useState('');
  const [showAllOnMobile, setShowAllOnMobile] = useState(false);
  const normalize = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('es').trim();
  const selected = view.salespeople.find((salesperson) => salesperson.id === view.salespersonId);
  const searchable = view.salespeople.length > 3;
  const query = searchable ? normalize(search) : '';
  const matches = query
    ? view.salespeople.filter((salesperson) => normalize(salesperson.name).includes(query))
    : view.salespeople;
  const error = view.salespeopleError || selectionError;

  return (
    <div className="@container min-w-0 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h2 id="sale-salesperson-heading" tabIndex={-1} className="scroll-mt-6 text-sm font-semibold">
            ¿Quién hizo la venta?
          </h2>
          <p className="mt-0.5 wrap-break-word text-xs text-muted-foreground">
            {selected ? <>Asignada a <span className="font-medium text-foreground">{selected.name}</span></> : 'Elige al vendedor de esta venta.'}
          </p>
        </div>
        {view.canCreateSalesperson ? (
          <Button type="button" variant="ghost" size="sm" onClick={view.openSalespersonCreator} className="cursor-pointer">
            <UserPlus /> Nuevo vendedor
          </Button>
        ) : null}
      </div>

      {searchable ? (
        <div className="relative sm:max-w-80">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input
            aria-label="Buscar vendedor por nombre"
            placeholder="Buscar vendedor"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
              event.preventDefault();
              if (matches.length === 1) view.setSalespersonId(matches[0].id);
            }}
            autoComplete="off"
            className="h-10 pr-10 pl-9"
          />
          {search ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Limpiar búsqueda de vendedores"
              className="absolute top-1 right-1 cursor-pointer text-muted-foreground"
              onClick={() => setSearch('')}
            >
              <X />
            </Button>
          ) : null}
        </div>
      ) : null}

      {error ? <p id="sale-salesperson-error" role="alert" className="text-xs text-destructive">{error}</p> : null}

      {view.salespeopleLoading ? (
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" /> Cargando vendedores…
        </p>
      ) : matches.length ? (
        <fieldset
          id="sale-salesperson-options"
          aria-labelledby="sale-salesperson-heading"
          aria-describedby={error ? 'sale-salesperson-error' : undefined}
          className="min-w-0"
        >
          <div className="grid max-h-48 auto-rows-max grid-cols-1 gap-2 overflow-y-auto p-0.5 @min-[23rem]:grid-cols-2 @min-[35rem]:grid-cols-3">
            {matches.map((salesperson, index) => {
              const initials = salesperson.name.trim().split(/\s+/).slice(0, 2)
                .map((part) => Array.from(part)[0]).join('').toLocaleUpperCase('es');
              return (
                <label
                  key={salesperson.id}
                  className={cn(
                    'flex min-h-12 min-w-0 cursor-pointer items-center gap-2.5 rounded-md border border-border px-2.5 py-1.5 hover:bg-muted/50 has-checked:border-primary has-checked:bg-primary/5 has-focus-visible:ring-2 has-focus-visible:ring-ring',
                    !query && !showAllOnMobile && index >= 3 && 'max-sm:hidden',
                  )}
                >
                  <span aria-hidden="true" className="grid size-8 shrink-0 place-items-center rounded-full bg-muted text-xs font-semibold text-muted-foreground">
                    {initials}
                  </span>
                  <span className="min-w-0 flex-1 wrap-break-word text-sm font-medium leading-tight">{salesperson.name}</span>
                  <input
                    type="radio"
                    name="sale-salesperson"
                    value={salesperson.id}
                    checked={salesperson.id === view.salespersonId}
                    onChange={() => view.setSalespersonId(salesperson.id)}
                    className="size-4 shrink-0 cursor-pointer accent-primary"
                  />
                </label>
              );
            })}
          </div>
        </fieldset>
      ) : query ? (
        <p role="status" className="text-sm text-muted-foreground">No se encontraron vendedores.</p>
      ) : null}
      {!query && searchable && !view.salespeopleLoading ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-controls="sale-salesperson-options"
          aria-expanded={showAllOnMobile}
          className="h-9 cursor-pointer text-primary sm:hidden"
          onClick={() => setShowAllOnMobile(!showAllOnMobile)}
        >
          {showAllOnMobile ? 'Ver menos' : `Ver todos los vendedores (${view.salespeople.length})`}
        </Button>
      ) : null}
    </div>
  );
}

export function VendedorStep({ view, selectionError }: { view: SaleFormView; selectionError?: string }) {
  return (
    <section
      aria-labelledby="sale-salesperson-heading"
      className="rounded-md border border-border bg-card px-4 py-4 sm:px-5"
    >
      <SalespersonPicker view={view} selectionError={selectionError} />
    </section>
  );
}

function QuantityStepper({ line, view }: { line: SaleFormView['lines'][number]; view: SaleFormView }) {
  const max = line.available == null ? Infinity : Number(line.available);
  return (
    <div className="inline-flex h-9 items-center rounded-md ring-1 ring-border">
      <button
        type="button"
        className="grid h-9 w-8 cursor-pointer place-items-center text-muted-foreground hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
        aria-label={`Quitar una unidad de ${line.name}`}
        disabled={line.quantity <= 1}
        onClick={() => view.updateLine(line.id, { quantity: line.quantity - 1 })}
      >
        <Minus className="size-3.5" />
      </button>
      <EditableNumberInput
        id={`qty-${line.id}`}
        value={line.quantity}
        inputMode="numeric"
        normalize={(raw) => clampSaleQuantity(raw, line.available)}
        onChange={(quantity) => view.updateLine(line.id, { quantity })}
        className={cn('h-9 w-10 rounded-none border-0 bg-transparent px-0 text-center shadow-none focus-visible:ring-0', NUMBER_INPUT)}
      />
      <button
        type="button"
        className="grid h-9 w-8 cursor-pointer place-items-center text-muted-foreground hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
        aria-label={`Agregar una unidad de ${line.name}`}
        disabled={line.quantity >= max}
        onClick={() => view.updateLine(line.id, { quantity: line.quantity + 1 })}
      >
        <Plus className="size-3.5" />
      </button>
    </div>
  );
}

/** Con qué sale la venta según sus productos: un solo courier, o aviso si se mezclan. */
function CourierSummary({ view }: { view: SaleFormView }) {
  if (!view.lines.length) return null;
  const carriers = [...new Set(view.lines.map((line) => productCourier(line.shippingType, view.storeCouriers)))];
  const single = carriers.length === 1 ? carriers[0] : null;
  if (single) {
    const brand = COURIER_BRANDS[single];
    return (
      <div className="flex items-center gap-3 rounded-md bg-muted/50 px-3 py-2.5 ring-1 ring-border">
        <CourierTag carrier={single} />
        <p className="min-w-0 text-sm">
          {single === OWN_FLEET_CARRIER ? 'Sale con ' : 'En Lima sale con '}<span className="font-medium">{brand?.label}</span>
          {single !== OWN_FLEET_CARRIER && view.storeCouriers?.provincia && COURIER_BRANDS[view.storeCouriers.provincia] ? (
            <span className="text-muted-foreground"> · a provincia, con {COURIER_BRANDS[view.storeCouriers.provincia].label}</span>
          ) : null}
        </p>
      </div>
    );
  }
  return (
    <div className="flex items-start gap-2 rounded-md bg-amber-500/10 px-3 py-2.5 text-sm text-amber-800 ring-1 ring-amber-500/30 dark:text-amber-300">
      <TriangleAlert className="mt-0.5 size-4 shrink-0" />
      <p className="min-w-0">
        {carriers.includes(null)
          ? 'Hay productos sin tipo de envío: el reparto se elige en Entrega.'
          : 'Los productos salen con couriers distintos: el reparto se elige en Entrega.'}
      </p>
    </div>
  );
}

export function ProductosStep({ view }: { view: SaleFormView }) {
  const query = view.productSearch.trim();
  const results = view.productResults;
  return (
    <StepPanel title="¿Qué lleva?" hint="Busca y agrega los productos." icon={Package}>
      <div className="grid gap-6 xl:grid-cols-2 xl:items-start">
        <div>
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              id="sale-product-search"
              value={view.productSearch}
              onChange={(event) => view.setProductSearch(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== 'Enter') return;
                event.preventDefault();
                const first = results.find((product) => view.canAddProduct(product));
                if (first) view.addProduct(first);
              }}
              placeholder="Buscar por nombre o SKU"
              autoComplete="off"
              autoFocus
              className="h-11 bg-background pl-9 text-base sm:text-sm"
            />
            {view.productsFetching ? (
              <Loader2 className="absolute top-1/2 right-3 size-4 -translate-y-1/2 animate-spin text-muted-foreground motion-reduce:animate-none" />
            ) : null}
          </div>
          <p className="mt-2 text-[11px] font-medium tracking-wider text-muted-foreground uppercase">
            {view.productsSearched ? `Resultados para «${view.productsSearched}»` : 'Recientes'}
          </p>
          <ul className="mt-1 max-h-80 xl:max-h-[28rem] divide-y divide-border overflow-y-auto rounded-md ring-1 ring-border">
            {results.map((product) => {
              const available = view.canAddProduct(product);
              const inSale = view.lines.find((line) => line.productId === product.id);
              return (
                <li key={product.id}>
                  <button
                    type="button"
                    disabled={!available}
                    onClick={() => view.addProduct(product)}
                    className="flex w-full cursor-pointer items-center gap-3 px-3 py-2.5 text-left transition-colors hover:bg-muted/60 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <ProductPhoto url={product.imageUrl} shopSku={product.listings?.[0]?.shopSku} sku={product.mainSku} name={product.name} size="sm" />
                    <span className="min-w-0 flex-1">
                      <span className="line-clamp-1 text-sm font-medium">{product.name}</span>
                      <span className="text-xs text-muted-foreground">
                        <span className="font-mono">{product.mainSku}</span>
                        {' · '}
                        {productStock(product) > 0 ? `${productStock(product)} en stock` : 'Sin stock'}
                      </span>
                    </span>
                    <CourierTag carrier={productCourier(product.shippingType, view.storeCouriers)} className="hidden sm:inline-flex" />
                    <span className="w-20 shrink-0 text-right text-sm font-semibold tabular-nums">{formatSaleMoney(productPrice(product))}</span>
                    <span className={cn(
                      'grid size-8 shrink-0 place-items-center rounded-md',
                      inSale ? 'bg-primary text-primary-foreground' : 'bg-muted text-foreground',
                    )}>
                      {inSale ? <span className="text-xs font-semibold tabular-nums">{inSale.quantity}</span> : <Plus className="size-4" />}
                    </span>
                  </button>
                </li>
              );
            })}
            {!results.length && !view.productsFetching ? (
              <li className="px-3 py-6 text-center text-sm text-muted-foreground">
                {query ? 'No hay productos con ese nombre o SKU.' : 'Escribe para buscar en el catálogo.'}
              </li>
            ) : null}
          </ul>
        </div>

        {view.lines.length ? (
          <div className="space-y-3">
            <p className="text-sm font-semibold">
              En la venta <span className="font-normal text-muted-foreground">· {view.lines.reduce((sum, line) => sum + line.quantity, 0)} u</span>
            </p>
            <ul className="divide-y divide-border">
              {view.lines.map((line, index) => {
                const profit = saleLineProfit(line);
                return (
                  <li key={line.id} className={cn('flex flex-wrap items-center gap-x-3 gap-y-2 py-3', index === 0 && 'pt-0')}>
                    <ProductPhoto url={line.imageUrl} shopSku={line.shopSku} sku={line.sku} name={line.name} />
                    <div className="min-w-0 flex-1 basis-48">
                      <p className="line-clamp-2 text-sm font-medium leading-5">{line.name}</p>
                      <div className="mt-1 flex flex-wrap items-center gap-2">
                        <span className="font-mono text-[11px] text-muted-foreground">{line.sku}</span>
                        <CourierTag carrier={productCourier(line.shippingType, view.storeCouriers)} />
                        {profit != null ? (
                          <span className="text-[11px] tabular-nums text-emerald-700 dark:text-emerald-400">Ganas {formatSaleMoney(profit)}</span>
                        ) : null}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <QuantityStepper line={line} view={view} />
                      <span className="text-xs text-muted-foreground">×</span>
                      <EditableNumberInput
                        id={`price-${line.id}`}
                        value={line.unitPrice}
                        inputMode="decimal"
                        normalize={(raw) => Math.max(0, Number(raw.replace(',', '.')) || 0)}
                        onChange={(unitPrice) => view.updateLine(line.id, { unitPrice })}
                        className={cn('h-9 w-24 bg-background text-right tabular-nums', NUMBER_INPUT)}
                      />
                      <p className="w-20 text-right text-sm font-semibold tabular-nums">{formatSaleMoney(line.unitPrice * line.quantity)}</p>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        className="size-9 shrink-0 cursor-pointer text-muted-foreground"
                        aria-label={`Quitar ${line.name}`}
                        onClick={() => view.removeLine(line.id)}
                      >
                        <Trash2 />
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
            <CourierSummary view={view} />
          </div>
        ) : (
          <div className="hidden min-h-40 flex-col items-center justify-center gap-1 rounded-md border border-dashed border-border px-6 text-center xl:flex">
            <Package className="size-5 text-muted-foreground" />
            <p className="text-sm font-medium">Todavía no hay productos</p>
            <p className="text-xs text-muted-foreground">Toca un producto de la lista para agregarlo.</p>
          </div>
        )}
      </div>
    </StepPanel>
  );
}

function DinsidesRatesPopover() {
  const tiers = DINSIDES_ZONE_LIST.reduce<Array<{ amount: number; zones: string[] }>>((acc, zone) => {
    const last = acc[acc.length - 1];
    if (last && last.amount === zone.amount) last.zones.push(zone.name);
    else acc.push({ amount: zone.amount, zones: [zone.name] });
    return acc;
  }, []);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" className="cursor-pointer underline underline-offset-2">
          Ver tarifas
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="max-h-[min(28rem,70vh)] w-80 max-w-[calc(100vw-2rem)] gap-0 overflow-y-auto p-0">
        <div className="border-b px-4 py-3">
          <p className="text-sm font-semibold">Tarifas Dinsides</p>
          <p className="text-xs text-muted-foreground">{DINSIDES_PACKAGE_LIMIT}. Más grande, se cotiza.</p>
        </div>
        <dl className="divide-y">
          {tiers.map((tier) => (
            <div key={tier.amount} className="grid grid-cols-[4rem_1fr] gap-3 px-4 py-2.5">
              <dt className="text-sm font-semibold tabular-nums">{formatSaleMoney(tier.amount)}</dt>
              <dd className="text-xs leading-5 text-muted-foreground">{tier.zones.join(', ')}</dd>
            </div>
          ))}
          <div className="grid grid-cols-[4rem_1fr] gap-3 px-4 py-2.5">
            <dt className="text-sm font-semibold tabular-nums">{formatSaleMoney(DINSIDES_AGENCY_AMOUNT)}</dt>
            <dd className="text-xs leading-5 text-muted-foreground">Envío a agencia Shalom, Olva o Marvisur</dd>
          </div>
        </dl>
        <a
          href={DINSIDES_COVERAGE_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center gap-1.5 border-t px-4 py-2.5 text-xs font-medium text-primary"
        >
          Ver mapa en dinsides.com
          <ExternalLink className="size-3" />
        </a>
      </PopoverContent>
    </Popover>
  );
}

/** Shalom entrega en agencia: el paquete va con una etiqueta impresa con los datos de quien recoge. */
function ShalomLabelFields({ view }: { view: SaleFormView }) {
  const label = resolveShalomLabel(view.shalomLabel, {
    name: view.customerName,
    phone: view.customerPhone,
    dni: view.documentRequest === 'boleta' && view.boletaIdentity === 'dni' ? view.customerDocumentNumber : '',
  });
  const set = (field: keyof ShalomLabel) => (value: string) =>
    view.setShalomLabel((current) => ({ ...current, [field]: value }));

  return (
    <fieldset className="@container min-w-0">
      <legend className="mb-2.5 text-sm font-semibold">Etiqueta Shalom</legend>
      <div className="space-y-3 border-t border-border pt-3">
        <div className="grid gap-3 @min-[20rem]:grid-cols-2">
          <div className="min-w-0 space-y-1 @min-[20rem]:col-span-2">
            <Label htmlFor="shalom-name" className="text-xs">Nombre completo</Label>
            <Input
              id="shalom-name"
              value={label.name}
              onChange={(event) => set('name')(event.target.value)}
              placeholder="Como figura en su DNI"
              autoComplete="off"
              className="bg-background"
            />
          </div>
          <div className="min-w-0 space-y-1">
            <Label htmlFor="shalom-dni" className="text-xs">DNI</Label>
            <Input
              id="shalom-dni"
              value={label.dni}
              onChange={(event) => set('dni')(event.target.value.replace(/\D/g, '').slice(0, 8))}
              placeholder="12345678"
              inputMode="numeric"
              autoComplete="off"
              className={cn('bg-background tabular-nums', NUMBER_INPUT)}
            />
          </div>
          <div className="min-w-0 space-y-1">
            <Label htmlFor="shalom-phone" className="text-xs">Celular</Label>
            <Input
              id="shalom-phone"
              value={label.phone}
              onChange={(event) => set('phone')(event.target.value.replace(/[^\d /]/g, '').slice(0, 40))}
              placeholder="999 999 999 / …"
              inputMode="tel"
              autoComplete="off"
              className="bg-background tabular-nums"
            />
          </div>
          <div className="min-w-0 space-y-1 @min-[20rem]:col-span-2">
            <Label htmlFor="shalom-sede" className="text-xs">Sede</Label>
            <Input
              id="shalom-sede"
              value={label.sede}
              onChange={(event) => set('sede')(event.target.value)}
              placeholder="Ej. Alto Selva Alegre"
              autoComplete="off"
              className="bg-background"
            />
          </div>
        </div>
        <p className="text-xs text-muted-foreground">
          Puedes cambiar estos datos para la etiqueta. Imprímela al confirmar el pedido o desde la bandeja.
        </p>
      </div>
    </fieldset>
  );
}

const CARRIER_DETAILS: Record<string, string> = {
  dinsides: 'A domicilio, Lima y Callao',
  nosotros: 'Nuestra movilidad, Lima',
  shaloom: 'Agencia, provincia',
  marvisuar: 'Agencia, provincia',
};

function CarrierIcon({ carrier }: { carrier: string }) {
  const brand = COURIER_BRANDS[carrier];
  if (brand?.logo) return <img src={brand.logo} alt="" className="size-9 object-cover" />;
  const Icon = brand?.icon || Truck;
  return <Icon className="size-4" />;
}

/** Destino con Dinsides: se elige el distrito en su mapa de cobertura o buscándolo, con su tarifa. */
function DinsidesDestination({ view }: { view: SaleFormView }) {
  const [query, setQuery] = useState('');
  const [mapOpen, setMapOpen] = useState(false);
  const quote = quoteDinsidesShipping(view.dropoffPlace);
  const selected = quote?.covered ? quote.zone : null;
  const matches = query.trim() ? searchDinsidesZones(query).slice(0, 6) : [];
  const choose = (name: string) => {
    const place = dinsidesZonePlace(name);
    if (place) view.setDropoffPlace(place);
    setQuery('');
    setMapOpen(false);
  };
  return (
    <div className="grid gap-4 md:grid-cols-[minmax(0,15rem)_minmax(0,1fr)] md:items-start xl:grid-cols-1">
      <div className="space-y-3">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return;
              event.preventDefault();
              if (matches[0]) choose(matches[0].name);
            }}
            placeholder="Busca el distrito"
            aria-label="Buscar distrito de Dinsides"
            autoComplete="off"
            className="h-10 bg-background pl-9"
          />
        </div>
        {matches.length ? (
          <ul className="divide-y divide-border rounded-md ring-1 ring-border">
            {matches.map((zone) => (
              <li key={zone.name}>
                <button
                  type="button"
                  onClick={() => choose(zone.name)}
                  className="flex w-full cursor-pointer items-center justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-muted/60"
                >
                  <span className="min-w-0 truncate">{zone.name}</span>
                  <span className="shrink-0 font-semibold tabular-nums">{formatSaleMoney(zone.amount)}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : query.trim() ? (
          <p className="text-xs text-muted-foreground">Dinsides no reparte en «{query.trim()}». Para provincia elige Shalom.</p>
        ) : null}
        {selected && quote?.covered ? (
          <div className="rounded-md bg-primary/5 px-3 py-2.5 ring-1 ring-primary/30">
            <div className="flex items-baseline justify-between gap-3">
              <span className="flex min-w-0 items-center gap-1.5 text-sm font-semibold">
                <MapPin className="size-3.5 shrink-0 text-primary" />
                <span className="truncate">{selected}</span>
              </span>
              <span className="shrink-0 text-sm font-semibold tabular-nums">{formatSaleMoney(quote.amount)}</span>
            </div>
            <p className="mt-0.5 text-xs text-muted-foreground">Tarifa regular · {DINSIDES_PACKAGE_LIMIT}</p>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">Lima y Callao desde {formatSaleMoney(DINSIDES_MIN_AMOUNT)}.</p>
        )}
      </div>
      <Button type="button" variant="outline" className="h-11 justify-self-start md:hidden" aria-expanded={mapOpen} aria-controls="sale-coverage-map" onClick={() => setMapOpen(!mapOpen)}>
        <MapPin /> {mapOpen ? 'Ocultar mapa' : 'Ver mapa de cobertura'}
      </Button>
      <div id="sale-coverage-map" className={cn('min-w-0 rounded-md bg-muted/30 p-2 ring-1 ring-border md:block', !mapOpen && 'hidden')}>
        <div className="mx-auto max-w-md">
          <DinsidesCoverageMap selected={selected} onSelect={choose} />
        </div>
      </div>
    </div>
  );
}

export function EntregaStep({ view }: { view: SaleFormView }) {
  const envio = view.delivery === 'envio';
  const dinsidesQuote = quoteDinsidesShipping(view.dropoffPlace);
  const chooseDelivery = (value: 'envio' | 'recojo') => {
    view.setDelivery(value);
    if (value === 'recojo') {
      view.setShippingCarrier('');
      view.setDropoffPlace(null);
      view.setShippingNote('');
      view.setSellerShippingInput('');
    }
  };
  // Lima primero (Dinsides, Express), después agencias; el sugerido siempre arriba.
  const CARRIER_ORDER = ['dinsides', 'nosotros', 'shaloom', 'marvisuar'];
  const orderedCarriers = [...SHIPPING_CARRIERS].sort((left, right) => {
    const rank = (value: string) => (value === view.suggestedCarrier ? -1 : CARRIER_ORDER.indexOf(value));
    return rank(left.value) - rank(right.value);
  });
  const carrierAside = (carrier: string) => {
    if (carrier === DINSIDES_CARRIER && dinsidesQuote?.covered) return formatSaleMoney(dinsidesQuote.amount);
    if (carrier === DINSIDES_CARRIER && !view.dropoffPlace) return <span className="text-xs font-normal text-muted-foreground">desde {formatSaleMoney(DINSIDES_MIN_AMOUNT)}</span>;
    if (carrier === OWN_FLEET_CARRIER && view.shippingCarrier === OWN_FLEET_CARRIER && view.shippingQuote?.charged) {
      return formatSaleMoney(view.shippingQuote.total);
    }
    return null;
  };
  const carrierDescription = (carrier: string) => {
    if (carrier === DINSIDES_CARRIER && dinsidesQuote && !dinsidesQuote.covered) return `Sin tarifa regular para ${dinsidesQuote.district || 'ese destino'}`;
    return CARRIER_DETAILS[carrier];
  };

  return (
    <StepPanel title="¿Cómo le llega?" hint="Elige envío o recojo, con quién sale y a dónde." icon={Truck}>
      <div className="grid gap-6 xl:grid-cols-2 xl:items-start">
        <div className="@container min-w-0 space-y-6">
          <Question title="Entrega">
            <div role="radiogroup" aria-label="Método de entrega" className="grid gap-2 @min-[24rem]:grid-cols-2">
              <OptionCard
                selected={envio}
                onSelect={() => chooseDelivery('envio')}
                icon={<Truck className="size-4" />}
                title="Envío"
                description="Lo llevamos a su dirección"
              />
              <OptionCard
                selected={!envio}
                onSelect={() => chooseDelivery('recojo')}
                icon={<Store className="size-4" />}
                title="Recojo en tienda"
                description="Lo recoge el cliente"
              />
            </div>
          </Question>
          {envio ? (
            <>
              <Question title="¿Con quién sale?" hint={view.courierHint}>
                <div role="radiogroup" aria-label="Reparto" className="grid gap-2 @min-[24rem]:grid-cols-2">
                  {(view.expressOnly ? orderedCarriers.filter((option) => option.value === OWN_FLEET_CARRIER) : orderedCarriers).map((option) => (
                    <OptionCard
                      key={option.value}
                      selected={view.shippingCarrier === option.value}
                      onSelect={() => view.setShippingCarrier(option.value)}
                      icon={<CarrierIcon carrier={option.value} />}
                      title={COURIER_BRANDS[option.value]?.label || option.label}
                      description={carrierDescription(option.value)}
                      aside={carrierAside(option.value)}
                      badge={!view.expressOnly && view.suggestedCarrier === option.value ? <SuggestedBadge /> : null}
                    />
                  ))}
                </div>
                {view.shippingCarrier === OWN_FLEET_CARRIER && view.dropoffPlace && view.shippingQuote && !view.shippingQuote.charged ? (
                  <p className="rounded-md bg-destructive/5 px-3 py-2 text-sm text-destructive ring-1 ring-destructive/20">
                    {OWN_FLEET_OUT_OF_RANGE_MESSAGE}
                  </p>
                ) : null}
                {view.shippingCarrier === DINSIDES_CARRIER && dinsidesQuote && !dinsidesQuote.covered ? (
                  <p className="rounded-md bg-amber-500/10 px-3 py-2 text-sm text-amber-800 ring-1 ring-amber-500/30 dark:text-amber-300">
                    Dinsides no tiene tarifa regular para {dinsidesQuote.district || 'esa dirección'}. Envío a agencia
                    Shalom, Olva o Marvisur: {formatSaleMoney(DINSIDES_AGENCY_AMOUNT)}.
                  </p>
                ) : null}
              </Question>
              {isSellerPricedShipping(view.shippingCarrier) ? (
                <Question
                  title="¿Cuánto cobras por el envío?"
                  hint={view.shippingCarrier === DINSIDES_CARRIER
                    ? <>{dinsidesQuote?.covered ? 'Sale con la tarifa de Dinsides; cámbiala si cobras otro monto.' : 'Elige el destino para ver la tarifa de Dinsides.'} <DinsidesRatesPopover /></>
                    : 'Lo pone el vendedor.'}
                >
                  <div className="relative sm:max-w-40">
                    <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-sm text-muted-foreground">S/</span>
                    <Input
                      id="seller-shipping"
                      aria-label="Cuánto cobras por el envío"
                      type="number"
                      inputMode="decimal"
                      min={0}
                      step="0.01"
                      value={view.sellerShippingInput}
                      onChange={(event) => view.setSellerShippingInput(event.target.value)}
                      placeholder="0.00"
                      className={cn('h-10 bg-background pl-8 tabular-nums', NUMBER_INPUT)}
                    />
                  </div>
                </Question>
              ) : null}
            </>
          ) : null}
          <Question title={envio ? '¿Para cuándo?' : '¿Cuándo recoge?'}>
            <DeliveryDatePicker
              value={view.deliveryDate}
              onChange={view.setDeliveryDate}
              minDateKey={limaTodayKey()}
              ariaLabel={envio ? 'Fecha de entrega' : 'Fecha de recojo'}
            />
          </Question>
        </div>
        <div className="min-w-0 space-y-6">
          {envio ? (
            <>
              <Question title="¿A dónde va?" hint={view.shippingCarrier === DINSIDES_CARRIER ? 'Cobertura de Dinsides en Lima y Callao.' : undefined}>
                {view.shippingCarrier === DINSIDES_CARRIER ? (
                  <DinsidesDestination view={view} />
                ) : (
                  <PlacePicker
                    value={view.dropoffPlace}
                    onChange={view.setDropoffPlace}
                    placeholder="Distrito o ciudad de destino"
                  />
                )}
              </Question>
              {view.shippingCarrier === SHALOM_CARRIER ? <ShalomLabelFields view={view} /> : null}
            </>
          ) : (
            <Question title="Dónde recoge">
              <PickupCard origin={view.fleetOrigin} />
            </Question>
          )}
        </div>
      </div>
    </StepPanel>
  );
}

const PAYMENT_ICONS: Record<string, ReactNode> = {
  efectivo: <Banknote className="size-4 text-emerald-700" />,
  yape_plin: (
    <span className="flex -space-x-1.5">
      <img src={yapeLogo} alt="" className="size-5 rounded-[4px] ring-2 ring-muted" />
      <img src={plinLogo} alt="" className="size-5 rounded-[4px] ring-2 ring-muted" />
    </span>
  ),
  transferencia: <ArrowLeftRight className="size-4 text-sky-700" />,
  despues: <Clock className="size-4" />,
};

const PAYMENT_DETAILS: Record<string, string> = {
  efectivo: 'Ya recibieron el dinero',
  yape_plin: 'Pagó con Yape o Plin',
  transferencia: 'Pagó por transferencia',
  despues: 'Queda pendiente de cobro',
};

export function PagoStep({ view }: { view: SaleFormView }) {
  const dinsides = view.delivery === 'envio' && view.shippingCarrier === DINSIDES_CARRIER;
  const collect = dinsides && view.collectOnDelivery;
  const chooseMethod = (value: (typeof PAYMENT_METHODS)[number]['value']) => {
    view.setPaymentMethod(value);
    if (value === 'efectivo' || value === 'despues') view.setPaymentProof(null);
    if (value !== 'efectivo') view.setReceivedBy('');
    view.setPaidTo(needsDigitalPayment(value) ? (view.paidTo || 'empresa') : '');
  };
  const methods = dinsides ? PAYMENT_METHODS.filter((option) => option.value !== 'despues') : PAYMENT_METHODS;
  const methodQuestion = collect ? null : (
      <Question title={dinsides ? '¿Cómo pagó?' : 'Método de pago'}>
        <div role="radiogroup" aria-label="Método de pago" className="grid gap-2 sm:grid-cols-2">
          {methods.map((option) => (
            <OptionCard
              key={option.value}
              selected={view.paymentMethod === option.value}
              onSelect={() => chooseMethod(option.value)}
              icon={PAYMENT_ICONS[option.value]}
              title={option.value === 'despues' ? 'Paga después' : option.label}
              description={PAYMENT_DETAILS[option.value]}
            />
          ))}
        </div>
      </Question>
  );
  return (
    <StepPanel title="¿Cómo paga?" hint={`Total ${formatSaleMoney(view.totals.total)}`} icon={Wallet}>
      <div className="grid gap-6 xl:grid-cols-2 xl:items-start">
        <div className="space-y-6">
        {dinsides ? (
          <Question title="Cobro">
            <div role="radiogroup" aria-label="Cobro" className="grid gap-2 sm:grid-cols-2 xl:grid-cols-1">
              <OptionCard
                selected={view.collectOnDelivery}
                onSelect={() => view.setCollectOnDelivery(true)}
                icon={<img src={dinsidesLogo} alt="" className="size-9 object-cover" />}
                title="Cobrar al entregar"
                description="Dinsides cobra en efectivo"
                aside={formatSaleMoney(view.totals.total)}
              />
              <OptionCard
                selected={!view.collectOnDelivery}
                onSelect={() => view.setCollectOnDelivery(false)}
                icon={<Check className="size-4" />}
                title="Ya pagó"
                description="Yape, Plin, transferencia o efectivo"
              />
            </div>
            {collect ? (
              <p className="text-xs text-muted-foreground">
                Productos {formatSaleMoney(view.totals.products)}
                {view.totals.shipping > 0 ? ` + envío ${formatSaleMoney(view.totals.shipping)}` : ''}. La venta queda por cobrar hasta que Dinsides la entregue.
              </p>
            ) : null}
          </Question>
        ) : null}
          {dinsides ? null : methodQuestion}
        </div>
        <div className="space-y-6">
          {dinsides ? methodQuestion : null}
        {!collect && view.paymentMethod === 'efectivo' && (
          <Question title="¿Quién recibió el efectivo?">
            <Input
              id="received-by"
              value={view.receivedBy}
              onChange={(event) => view.setReceivedBy(event.target.value)}
              placeholder="Nombre de quien recibió el dinero"
              required
              maxLength={200}
            />
          </Question>
        )}

        {!collect && needsDigitalPayment(view.paymentMethod) && (
          <Question title="¿A quién le pagaron?" hint="A veces pagan al vendedor.">
            <Choice
              value={view.paidTo || 'empresa'}
              options={PAYMENT_RECIPIENTS}
              onChange={view.setPaidTo}
              ariaLabel="A quién pagaron"
            />
                    </Question>
        )}

        {!collect && needsDigitalPayment(view.paymentMethod) && (
          <Question title="Constancia" hint="Foto o captura del pago (opcional).">
            {view.paymentProof ? (
              <div className="flex items-center gap-2">
                <img src={view.paymentProof.dataUrl} alt="" className="size-10 rounded-md object-cover" />
                <span className="min-w-0 flex-1 truncate text-sm">{view.paymentProof.name}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="size-8 cursor-pointer"
                  aria-label="Quitar constancia"
                  onClick={() => view.setPaymentProof(null)}
                >
                  <X />
                </Button>
              </div>
            ) : (
              <label className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-md border border-dashed border-border px-3 text-sm text-muted-foreground transition-colors hover:border-foreground/30 hover:text-foreground">
                <ImagePlus className="size-4" />
                Foto opcional
                <input
                  type="file"
                  accept="image/*"
                  className="sr-only"
                  onChange={(event) => view.attachProof(event.target.files?.[0])}
                />
              </label>
            )}
          </Question>
        )}
        </div>
      </div>
    </StepPanel>
  );
}
