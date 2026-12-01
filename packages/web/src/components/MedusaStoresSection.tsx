import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, MoreHorizontal, Plus } from 'lucide-react';
import api from '@/lib/api';
import { cn } from '@/lib/utils';
import {
  capabilitiesText,
  changeKeyLocation,
  deliveryErrorText,
  ISSUANCE_LABEL,
  stockDelta,
  stockSummary,
  storeStatus,
  syncSummary,
  type IssuanceMode,
  type MedusaProbe,
  type MedusaStockPreview,
  type MedusaStore,
} from '@/lib/medusa-stores';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

// Tiendas Medusa conectadas con URL del backend + clave API secreta
// (docs/medusa-channel.md). La clave nunca vuelve al navegador.

const errorText = (error: unknown) => (error instanceof Error ? error.message : 'No se pudo completar la operación.');

function StatusBadge({ ok, label }: { ok: boolean; label: string }) {
  return (
    <Badge
      variant="outline"
      className={cn(
        'rounded-md',
        ok
          ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300'
          : 'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300',
      )}
    >
      {label}
    </Badge>
  );
}

function FieldLabel({ children }: { children: React.ReactNode }) {
  return <span className="mb-1.5 block text-xs font-medium text-muted-foreground">{children}</span>;
}

function IssuanceSelect({ value, disabled, onChange }: { value: IssuanceMode; disabled?: boolean; onChange: (value: IssuanceMode) => void }) {
  return (
    <Select value={value} disabled={disabled} onValueChange={(next) => onChange(next as IssuanceMode)}>
      <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
      <SelectContent>
        <SelectItem value="on_request">{ISSUANCE_LABEL.on_request}</SelectItem>
        <SelectItem value="always">{ISSUANCE_LABEL.always}</SelectItem>
      </SelectContent>
    </Select>
  );
}

function AddStoreForm({ companyId, onDone }: { companyId: number; onDone: () => void }) {
  const queryClient = useQueryClient();
  const [backendUrl, setBackendUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [locationId, setLocationId] = useState<string | null>(null);
  const [issuanceMode, setIssuanceMode] = useState<IssuanceMode>('on_request');
  const probe = useMutation({
    mutationFn: () => api.testMedusaCredentials(companyId, { backendUrl: backendUrl.trim(), apiKey: apiKey.trim() }),
  });
  const connect = useMutation({
    mutationFn: (stockLocationId: string | null) => api.connectMedusaStore(companyId, {
      backendUrl: backendUrl.trim(),
      apiKey: apiKey.trim(),
      stockLocationId,
      issuanceMode,
    }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['medusa-stores', companyId] });
      onDone();
    },
  });
  const result: MedusaProbe | undefined = probe.data;
  // Si la tienda tiene un solo almacén se elige solo.
  const selectedLocation = locationId ?? (result?.locations.length === 1 ? result.locations[0].id : null);
  const credentialsChanged = (setter: (value: string) => void) => (value: string) => {
    setter(value);
    if (probe.data || probe.error) probe.reset();
    setLocationId(null);
  };

  return (
    <div className="border-y border-border py-4">
      <p className="text-sm font-medium">Agregar tienda</p>
      <p className="mt-1 text-xs text-muted-foreground">
        En la tienda: Configuraciones → Claves API Secretas → crea «Zentofact» y copia la clave (sk_…).
      </p>
      <div className="mt-3 grid grid-cols-1 gap-4 md:grid-cols-2">
        <label className="text-sm">
          <FieldLabel>URL del backend</FieldLabel>
          <Input value={backendUrl} placeholder="https://mi-tienda-medusa.up.railway.app" inputMode="url" onChange={(event) => credentialsChanged(setBackendUrl)(event.target.value)} />
        </label>
        <label className="text-sm">
          <FieldLabel>Clave secreta</FieldLabel>
          <Input type="password" autoComplete="off" value={apiKey} placeholder="sk_…" onChange={(event) => credentialsChanged(setApiKey)(event.target.value)} />
        </label>
      </div>
      {result ? (
        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
          <p className="text-sm md:col-span-2">
            <span className="font-medium">{result.storeName}</span>
            <span className="text-muted-foreground"> · {capabilitiesText(result.capabilities)}</span>
          </p>
          <label className="text-sm">
            <FieldLabel>Almacén del que sale el stock</FieldLabel>
            {result.locations.length ? (
              <Select value={selectedLocation ?? ''} onValueChange={setLocationId}>
                <SelectTrigger className="w-full"><SelectValue placeholder="Elige un almacén" /></SelectTrigger>
                <SelectContent>
                  {result.locations.map((location) => <SelectItem key={location.id} value={location.id}>{location.name}</SelectItem>)}
                </SelectContent>
              </Select>
            ) : (
              <p className="text-xs text-muted-foreground">La tienda no tiene almacenes. El stock queda sin enviar.</p>
            )}
          </label>
          <label className="text-sm">
            <FieldLabel>Emisión de comprobantes</FieldLabel>
            <IssuanceSelect value={issuanceMode} onChange={setIssuanceMode} />
          </label>
          {!result.capabilities.orderDocuments && (
            <p className="text-xs text-muted-foreground md:col-span-2">
              La tienda no expone la API de documentos: los comprobantes no se le enviarán (docs/order-documents-api-v1.md).
            </p>
          )}
        </div>
      ) : null}
      <div className="mt-4 flex flex-wrap items-center gap-2">
        {result ? (
          <Button
            type="button"
            disabled={connect.isPending || (result.locations.length > 1 && !selectedLocation)}
            onClick={() => connect.mutate(selectedLocation)}
          >
            {connect.isPending && <Loader2 className="size-4 animate-spin" />}
            Guardar tienda
          </Button>
        ) : (
          <Button type="button" disabled={!backendUrl.trim() || !apiKey.trim() || probe.isPending} onClick={() => probe.mutate()}>
            {probe.isPending && <Loader2 className="size-4 animate-spin" />}
            Probar
          </Button>
        )}
        <Button type="button" variant="ghost" disabled={connect.isPending} onClick={onDone}>Cancelar</Button>
        {result && <p className="text-xs text-muted-foreground">El stock queda en pausa hasta que lo revises con «Comparar stock».</p>}
      </div>
      {(probe.error || connect.error) && <p className="mt-2 text-xs text-destructive">{errorText(probe.error || connect.error)}</p>}
    </div>
  );
}

/**
 * Cambiar clave / volver a conectar. Primero prueba la clave: si la tienda no
 * tenía almacén (o el suyo ya no existe) y ahora tiene varios, hay que elegir.
 */
function ChangeKeyForm({ companyId, store, onDone }: { companyId: number; store: MedusaStore; onDone: () => void }) {
  const queryClient = useQueryClient();
  const [backendUrl, setBackendUrl] = useState(store.backendUrl);
  const [apiKey, setApiKey] = useState('');
  const [locationId, setLocationId] = useState<string | null>(null);
  const probe = useMutation({
    mutationFn: () => api.testMedusaCredentials(companyId, { backendUrl: backendUrl.trim(), apiKey: apiKey.trim() }),
  });
  const result: MedusaProbe | undefined = probe.data;
  const { needsLocation, selectedLocation } = changeKeyLocation(store.stockLocationId, result?.locations ?? null, locationId);
  const save = useMutation({
    // Desconectada: se vuelve a conectar con la misma configuración.
    mutationFn: () => (store.active
      ? api.updateMedusaStore(companyId, store.id, {
          apiKey: apiKey.trim(),
          backendUrl: backendUrl.trim(),
          ...(needsLocation && selectedLocation ? { stockLocationId: selectedLocation } : {}),
        })
      : api.connectMedusaStore(companyId, {
          backendUrl: backendUrl.trim(),
          apiKey: apiKey.trim(),
          stockLocationId: selectedLocation,
          issuanceMode: store.issuanceMode,
          creditNoteOnCancel: store.creditNoteOnCancel,
        })),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['medusa-stores', companyId] });
      onDone();
    },
  });
  const credentialsChanged = (setter: (value: string) => void) => (value: string) => {
    setter(value);
    if (probe.data || probe.error) probe.reset();
    setLocationId(null);
  };
  const missingLocation = needsLocation && (result?.locations.length ?? 0) > 1 && !selectedLocation;
  return (
    <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-[1fr_1fr_auto] md:items-end">
      <label className="text-sm">
        <FieldLabel>URL del backend</FieldLabel>
        <Input value={backendUrl} inputMode="url" onChange={(event) => credentialsChanged(setBackendUrl)(event.target.value)} />
      </label>
      <label className="text-sm">
        <FieldLabel>Clave secreta nueva</FieldLabel>
        <Input type="password" autoComplete="off" value={apiKey} placeholder="sk_…" onChange={(event) => credentialsChanged(setApiKey)(event.target.value)} />
      </label>
      <div className="flex gap-2">
        {result ? (
          <Button type="button" disabled={save.isPending || missingLocation} onClick={() => save.mutate()}>
            {save.isPending && <Loader2 className="size-4 animate-spin" />}
            {store.active ? 'Guardar' : 'Conectar'}
          </Button>
        ) : (
          <Button type="button" disabled={!apiKey.trim() || !backendUrl.trim() || probe.isPending} onClick={() => probe.mutate()}>
            {probe.isPending && <Loader2 className="size-4 animate-spin" />}
            Probar
          </Button>
        )}
        <Button type="button" variant="ghost" disabled={save.isPending} onClick={onDone}>Cancelar</Button>
      </div>
      {result && needsLocation && result.locations.length > 0 && (
        <label className="text-sm md:col-span-2">
          <FieldLabel>Almacén del que sale el stock</FieldLabel>
          <Select value={selectedLocation ?? ''} onValueChange={setLocationId}>
            <SelectTrigger className="w-full"><SelectValue placeholder="Elige un almacén" /></SelectTrigger>
            <SelectContent>
              {result.locations.map((location) => <SelectItem key={location.id} value={location.id}>{location.name}</SelectItem>)}
            </SelectContent>
          </Select>
        </label>
      )}
      {(probe.error || save.error) && <p className="text-xs text-destructive md:col-span-3">{errorText(probe.error || save.error)}</p>}
    </div>
  );
}

function StockPreviewTable({ preview }: { preview: MedusaStockPreview }) {
  return (
    <div className="mt-3">
      <p className="text-xs text-muted-foreground">
        {preview.matched} de {preview.scanned} productos de la tienda coinciden por SKU
        {preview.locationName ? ` · almacén ${preview.locationName}` : ''} · {preview.differences === 0 ? 'sin diferencias' : `${preview.differences} con diferencia`}.
      </p>
      {preview.rows.length > 0 && (
        <div className="mt-2 max-h-80 overflow-auto border-y border-border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>SKU</TableHead>
                <TableHead className="text-right">Zentofact</TableHead>
                <TableHead className="text-right" title="Reservas de pedidos que Zentofact aún no recibió">Reservas ajenas</TableHead>
                <TableHead className="text-right">Reservado tienda</TableHead>
                <TableHead className="text-right">En tienda</TableHead>
                <TableHead className="text-right">Quedará</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {preview.rows.map((row) => {
                const delta = stockDelta(row);
                return (
                  <TableRow key={row.sku}>
                    <TableCell className="font-mono text-xs">{row.sku}</TableCell>
                    <TableCell className="text-right tabular-nums">{row.zentofact}</TableCell>
                    <TableCell className="text-right tabular-nums">{row.foreignReserved}</TableCell>
                    <TableCell className="text-right tabular-nums">{row.medusaReserved}</TableCell>
                    <TableCell className="text-right tabular-nums">{row.currentStocked ?? '—'}</TableCell>
                    <TableCell className={cn('text-right tabular-nums font-medium', delta < 0 ? 'text-destructive' : 'text-emerald-700 dark:text-emerald-400')}>
                      {row.targetStocked} ({delta > 0 ? '+' : ''}{delta})
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
      {preview.differences > preview.rows.length && <p className="mt-1 text-xs text-muted-foreground">Se muestran las primeras {preview.rows.length}.</p>}
    </div>
  );
}

function StoreRow({ companyId, store, pollingEnabled }: { companyId: number; store: MedusaStore; pollingEnabled: boolean }) {
  const queryClient = useQueryClient();
  const [changingKey, setChangingKey] = useState(false);
  const [testMessage, setTestMessage] = useState<string | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['medusa-stores', companyId] });
  const update = useMutation({
    mutationFn: (patch: Parameters<typeof api.updateMedusaStore>[2]) => api.updateMedusaStore(companyId, store.id, patch),
    onSuccess: () => { void refresh(); },
  });
  const test = useMutation({
    mutationFn: () => api.testMedusaStore(companyId, store.id),
    onSuccess: ({ probe }) => {
      setTestMessage(`${probe.storeName} respondió · ${capabilitiesText(probe.capabilities)}.`);
      void refresh();
    },
  });
  const preview = useMutation({ mutationFn: () => api.previewMedusaStock(companyId, store.id) });
  const disconnect = useMutation({
    mutationFn: () => api.disconnectMedusaStore(companyId, store.id),
    onSuccess: () => { void refresh(); },
  });
  const status = storeStatus(store);
  const busy = update.isPending || test.isPending || disconnect.isPending;
  const error = update.error || test.error || disconnect.error || preview.error;

  const toggleStock = (on: boolean) => {
    if (on && !window.confirm('¿Activar el stock? Zentofact reemplazará el stock de la tienda en el almacén elegido. Revisa antes «Comparar stock».')) return;
    update.mutate({ stockSync: on ? 'on' : 'paused' });
  };
  const confirmDisconnect = () => {
    if (window.confirm(`¿Desconectar ${store.storeName}? Dejan de entrar pedidos y de enviarse despacho, comprobantes y stock.`)) disconnect.mutate();
  };

  return (
    <div className="py-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm font-medium">{store.storeName}</p>
            <StatusBadge ok={status.ok} label={status.label} />
          </div>
          <p className="mt-0.5 break-all font-mono text-xs text-muted-foreground">
            {store.backendUrl}{store.keyHint ? ` · ${store.keyHint}` : ''}
          </p>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost" size="icon" aria-label={`Acciones de ${store.storeName}`}><MoreHorizontal className="size-4" /></Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={() => setChangingKey(true)}>{store.active ? 'Cambiar clave' : 'Volver a conectar'}</DropdownMenuItem>
            {store.active && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" disabled={busy} onClick={confirmDisconnect}>Desconectar</DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <div className="mt-2 space-y-0.5 text-xs text-muted-foreground">
        <p className={cn(store.sync.lastError && pollingEnabled && 'text-destructive')}>{syncSummary(store, pollingEnabled)}</p>
        <p className={cn(store.stockSync === 'on' && store.sync.stockError && 'text-destructive')}>{stockSummary(store)}</p>
        <p>Envía a la tienda: {capabilitiesText(store.capabilities)}.</p>
        {store.endpoint && !store.endpoint.active && (
          <p className="text-destructive">{store.endpoint.disabledReason || 'La tienda rechazó la clave.'} Usa «Cambiar clave».</p>
        )}
        {store.deliveryErrors.slice(0, 3).map((item, index) => (
          <p key={`${item.type}-${index}`} className="text-destructive">{deliveryErrorText(item)}</p>
        ))}
      </div>

      {store.active && (
        <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-3">
          <label className="text-sm md:col-span-1">
            <FieldLabel>Emisión de comprobantes</FieldLabel>
            <IssuanceSelect value={store.issuanceMode} disabled={busy} onChange={(issuanceMode) => update.mutate({ issuanceMode })} />
          </label>
          <div className="flex items-center justify-between gap-3 md:pt-5">
            <span className="text-sm">Nota de crédito automática</span>
            <Switch
              checked={store.creditNoteOnCancel === 'auto'}
              disabled={busy}
              onCheckedChange={(auto) => update.mutate({ creditNoteOnCancel: auto ? 'auto' : 'manual' })}
              aria-label="Nota de crédito automática al cancelar en la tienda"
            />
          </div>
          <div className="flex items-center justify-between gap-3 md:pt-5">
            <span className="text-sm">Enviar stock</span>
            <Switch
              checked={store.stockSync === 'on'}
              disabled={busy || !store.stockLocationId}
              onCheckedChange={toggleStock}
              aria-label="Enviar el stock de Zentofact a la tienda"
            />
          </div>
        </div>
      )}

      {changingKey && <ChangeKeyForm companyId={companyId} store={store} onDone={() => setChangingKey(false)} />}

      {store.active && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button type="button" variant="outline" size="sm" disabled={preview.isPending || !store.connected || !store.stockLocationId} onClick={() => preview.mutate()}>
            {preview.isPending && <Loader2 className="size-4 animate-spin" />}
            Comparar stock
          </Button>
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => { setTestMessage(null); test.mutate(); }}>
            {test.isPending && <Loader2 className="size-4 animate-spin" />}
            Probar
          </Button>
          {testMessage && <p className="text-xs text-muted-foreground">{testMessage}</p>}
        </div>
      )}
      {preview.data && <StockPreviewTable preview={preview.data} />}
      {error && <p className="mt-2 text-xs text-destructive">{errorText(error)}</p>}
    </div>
  );
}

export default function MedusaStoresSection({ companyId }: { companyId: number }) {
  const [adding, setAdding] = useState(false);
  const query = useQuery({
    queryKey: ['medusa-stores', companyId],
    queryFn: () => api.listMedusaStores(companyId),
  });
  const stores = query.data?.stores ?? [];
  return (
    <>
      <div className="mb-3 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h3 className="font-medium">Tiendas Medusa</h3>
          <p className="mt-1 text-sm text-muted-foreground">
            Lee los pedidos pagados de la tienda y le envía el despacho de la Bandeja, los comprobantes y el stock.
          </p>
        </div>
        {!adding && (
          <Button type="button" variant="outline" onClick={() => setAdding(true)}>
            <Plus className="size-4" />
            Agregar tienda
          </Button>
        )}
      </div>
      {query.isLoading && <p className="inline-flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="size-3 animate-spin" /> Cargando</p>}
      {query.error && <p className="text-xs text-destructive">{errorText(query.error)}</p>}
      {adding && <AddStoreForm companyId={companyId} onDone={() => setAdding(false)} />}
      {query.data && !stores.length && !adding && <p className="text-sm text-muted-foreground">Sin tiendas conectadas.</p>}
      {stores.length > 0 && (
        <div className="divide-y divide-border border-y border-border">
          {stores.map((store) => (
            <StoreRow key={store.id} companyId={companyId} store={store} pollingEnabled={query.data?.pollingEnabled ?? false} />
          ))}
        </div>
      )}
    </>
  );
}
