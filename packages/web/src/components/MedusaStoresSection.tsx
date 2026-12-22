import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, MoreHorizontal } from 'lucide-react';
import api from '@/lib/api';
import { cn } from '@/lib/utils';
import { STORE_COURIER_OPTIONS } from '@/lib/product-shipping';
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
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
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

function CourierSelect({ value, disabled, onChange }: { value: string | null; disabled?: boolean; onChange: (value: string | null) => void }) {
  return (
    <Select value={value || 'none'} disabled={disabled} onValueChange={(next) => onChange(next === 'none' ? null : next)}>
      <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
      <SelectContent>
        <SelectItem value="none">Sin sugerencia</SelectItem>
        {STORE_COURIER_OPTIONS.map((option) => (
          <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** Una sección de la tienda: título a la izquierda, contenido a la derecha. */
function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-2 py-4 md:grid-cols-[9rem_1fr] md:gap-6">
      <p className="text-sm font-medium md:pt-1.5">{title}</p>
      <div className="min-w-0 space-y-3">{children}</div>
    </div>
  );
}

function SettingRow({ title, hint, children }: { title: string; hint?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="min-w-0">
        <p className="text-sm">{title}</p>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </div>
      {children}
    </div>
  );
}

function LocationSelect({ locations, value, onChange }: { locations: MedusaProbe['locations'] | null; value: string | null; onChange: (value: string) => void }) {
  if (locations && !locations.length) {
    return <p className="text-xs text-muted-foreground">La tienda no tiene almacenes. El stock queda sin enviar.</p>;
  }
  return (
    <Select value={value ?? ''} disabled={!locations} onValueChange={onChange}>
      <SelectTrigger className="w-full md:max-w-sm">
        <SelectValue placeholder={locations ? 'Elige un almacén' : 'Prueba la conexión para ver los almacenes'} />
      </SelectTrigger>
      <SelectContent>
        {(locations ?? []).map((location) => <SelectItem key={location.id} value={location.id}>{location.name}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}

export function AddMedusaStoreForm({ companyId, onSaved, onCancel }: { companyId: number; onSaved: (storeId: number) => void; onCancel?: () => void }) {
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
    onSuccess: ({ store }) => {
      void queryClient.invalidateQueries({ queryKey: ['medusa-stores', companyId] });
      onSaved(store.id);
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
  const canSave = Boolean(result) && !connect.isPending && !(result && result.locations.length > 1 && !selectedLocation);

  return (
    <div>
      <p className="text-sm font-semibold">Agregar tienda Medusa</p>
      <p className="mt-0.5 text-xs text-muted-foreground">Lee los pedidos pagados de la tienda y le envía el despacho de la Bandeja, los comprobantes y el stock.</p>
      <div className="mt-2 divide-y divide-border border-t border-border">
        <Section title="Conexión">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <label className="text-sm">
              <FieldLabel>URL del backend</FieldLabel>
              <Input value={backendUrl} placeholder="https://app.mi-tienda.pe" inputMode="url" onChange={(event) => credentialsChanged(setBackendUrl)(event.target.value)} />
            </label>
            <label className="text-sm">
              <FieldLabel>Clave secreta</FieldLabel>
              <Input type="password" autoComplete="off" value={apiKey} placeholder="sk_…" onChange={(event) => credentialsChanged(setApiKey)(event.target.value)} />
            </label>
          </div>
          <p className="text-xs text-muted-foreground">
            La clave se crea en la tienda: Configuraciones → Claves API Secretas → «Zentofact».
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <Button type="button" variant="outline" size="sm" disabled={!backendUrl.trim() || !apiKey.trim() || probe.isPending} onClick={() => probe.mutate()}>
              {probe.isPending && <Loader2 className="size-4 animate-spin" />}
              Probar conexión
            </Button>
            {result && (
              <p className="text-xs">
                <span className="font-medium text-emerald-700 dark:text-emerald-400">{result.storeName} respondió</span>
                <span className="text-muted-foreground"> · {capabilitiesText(result.capabilities)}</span>
              </p>
            )}
            {probe.error && <p className="text-xs text-destructive">{errorText(probe.error)}</p>}
          </div>
        </Section>

        <Section title="Comprobantes">
          <label className="block text-sm md:max-w-sm">
            <FieldLabel>Emisión</FieldLabel>
            <IssuanceSelect value={issuanceMode} onChange={setIssuanceMode} />
          </label>
          {result && !result.capabilities.orderDocuments && (
            <p className="text-xs text-muted-foreground">La tienda no expone la API de documentos: los comprobantes no se le enviarán.</p>
          )}
        </Section>

        <Section title="Stock">
          <label className="block text-sm">
            <FieldLabel>Almacén del que sale el stock</FieldLabel>
            <LocationSelect locations={result?.locations ?? null} value={selectedLocation} onChange={setLocationId} />
          </label>
          <p className="text-xs text-muted-foreground">El envío de stock empieza en pausa. Actívalo después de revisar «Comparar stock».</p>
        </Section>
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-border py-4">
        <Button type="button" disabled={!canSave} onClick={() => connect.mutate(selectedLocation)}>
          {connect.isPending && <Loader2 className="size-4 animate-spin" />}
          Guardar tienda
        </Button>
        {onCancel && <Button type="button" variant="ghost" disabled={connect.isPending} onClick={onCancel}>Cancelar</Button>}
        {!result && <p className="text-xs text-muted-foreground">Prueba la conexión para poder guardar.</p>}
        {connect.error && <p className="text-xs text-destructive">{errorText(connect.error)}</p>}
      </div>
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
    <div className="space-y-3 border-t border-border pt-3">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <label className="text-sm">
          <FieldLabel>URL del backend</FieldLabel>
          <Input value={backendUrl} inputMode="url" onChange={(event) => credentialsChanged(setBackendUrl)(event.target.value)} />
        </label>
        <label className="text-sm">
          <FieldLabel>Clave secreta nueva</FieldLabel>
          <Input type="password" autoComplete="off" value={apiKey} placeholder="sk_…" onChange={(event) => credentialsChanged(setApiKey)(event.target.value)} />
        </label>
      </div>
      {result && needsLocation && result.locations.length > 0 && (
        <label className="block text-sm">
          <FieldLabel>Almacén del que sale el stock</FieldLabel>
          <LocationSelect locations={result.locations} value={selectedLocation} onChange={setLocationId} />
        </label>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {result ? (
          <Button type="button" size="sm" disabled={save.isPending || missingLocation} onClick={() => save.mutate()}>
            {save.isPending && <Loader2 className="size-4 animate-spin" />}
            {store.active ? 'Guardar clave' : 'Conectar'}
          </Button>
        ) : (
          <Button type="button" size="sm" disabled={!apiKey.trim() || !backendUrl.trim() || probe.isPending} onClick={() => probe.mutate()}>
            {probe.isPending && <Loader2 className="size-4 animate-spin" />}
            Probar conexión
          </Button>
        )}
        <Button type="button" variant="ghost" size="sm" disabled={save.isPending} onClick={onDone}>Cancelar</Button>
        {result && <p className="text-xs text-muted-foreground">{result.storeName} respondió.</p>}
      </div>
      {(probe.error || save.error) && <p className="text-xs text-destructive">{errorText(probe.error || save.error)}</p>}
    </div>
  );
}

function StockPreviewTable({ preview }: { preview: MedusaStockPreview }) {
  return (
    <div>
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

export function MedusaStoreDetail({ companyId, store, pollingEnabled }: { companyId: number; store: MedusaStore; pollingEnabled: boolean }) {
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
  const settingsError = update.error;

  const toggleStock = (on: boolean) => {
    if (on && !window.confirm('¿Activar el stock? Zentofact reemplazará el stock de la tienda en el almacén elegido. Revisa antes «Comparar stock».')) return;
    update.mutate({ stockSync: on ? 'on' : 'paused' });
  };
  const confirmDisconnect = () => {
    if (window.confirm(`¿Desconectar ${store.storeName}? Dejan de entrar pedidos y de enviarse despacho, comprobantes y stock.`)) disconnect.mutate();
  };

  return (
    <div>
      <div className="flex items-start justify-between gap-3 pb-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm font-semibold">{store.storeName}</p>
            <StatusBadge ok={status.ok} label={status.label} />
          </div>
          <p className="mt-0.5 break-all font-mono text-xs text-muted-foreground">
            {store.backendUrl}{store.keyHint ? ` · ${store.keyHint}` : ''}
          </p>
        </div>
        {store.active && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="ghost" size="icon" aria-label={`Acciones de ${store.storeName}`}><MoreHorizontal className="size-4" /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem variant="destructive" disabled={busy} onClick={confirmDisconnect}>Desconectar tienda</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>

      <div className="divide-y divide-border border-t border-border">
        <Section title="Conexión">
          <div className="space-y-0.5 text-xs text-muted-foreground">
            <p className={cn(store.sync.lastError && pollingEnabled && 'text-destructive')}>{syncSummary(store, pollingEnabled)}</p>
            <p>Envía a la tienda: {capabilitiesText(store.capabilities)}.</p>
            {store.endpoint && !store.endpoint.active && (
              <p className="text-destructive">{store.endpoint.disabledReason || 'La tienda rechazó la clave.'} Usa «Cambiar clave».</p>
            )}
            {store.deliveryErrors.slice(0, 3).map((item, index) => (
              <p key={`${item.type}-${index}`} className="text-destructive">{deliveryErrorText(item)}</p>
            ))}
          </div>
          {!changingKey && (
            <div className="flex flex-wrap items-center gap-2">
              {store.active && (
                <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => { setTestMessage(null); test.mutate(); }}>
                  {test.isPending && <Loader2 className="size-4 animate-spin" />}
                  Probar conexión
                </Button>
              )}
              <Button type="button" variant={store.active ? 'ghost' : 'default'} size="sm" disabled={busy} onClick={() => setChangingKey(true)}>
                {store.active ? 'Cambiar clave' : 'Volver a conectar'}
              </Button>
              {testMessage && <p className="text-xs text-muted-foreground">{testMessage}</p>}
            </div>
          )}
          {changingKey && <ChangeKeyForm companyId={companyId} store={store} onDone={() => setChangingKey(false)} />}
          {(test.error || disconnect.error) && <p className="text-xs text-destructive">{errorText(test.error || disconnect.error)}</p>}
        </Section>

        {store.active && (
          <Section title="Comprobantes">
            <label className="block text-sm md:max-w-sm">
              <FieldLabel>Emisión</FieldLabel>
              <IssuanceSelect value={store.issuanceMode} disabled={busy} onChange={(issuanceMode) => update.mutate({ issuanceMode })} />
            </label>
            <SettingRow title="Nota de crédito automática" hint="Si la tienda cancela un pedido con comprobante aceptado.">
              <Switch
                checked={store.creditNoteOnCancel === 'auto'}
                disabled={busy}
                onCheckedChange={(auto) => update.mutate({ creditNoteOnCancel: auto ? 'auto' : 'manual' })}
                aria-label="Nota de crédito automática al cancelar en la tienda"
              />
            </SettingRow>
          </Section>
        )}

        {store.active && (
          <Section title="Envío">
            <p className="text-xs text-muted-foreground">
              Los productos Courier usan el transportista del destino. Los Express salen con nuestra movilidad en Lima y provincia.
            </p>
            <div className="grid gap-3 md:grid-cols-2">
              <label className="block text-sm">
                <FieldLabel>Productos Courier en Lima y Callao</FieldLabel>
                <CourierSelect
                  value={store.shippingCouriers?.lima ?? null}
                  disabled={busy}
                  onChange={(lima) => update.mutate({ shippingCouriers: { lima, provincia: store.shippingCouriers?.provincia ?? null } })}
                />
              </label>
              <label className="block text-sm">
                <FieldLabel>Productos Courier en provincia</FieldLabel>
                <CourierSelect
                  value={store.shippingCouriers?.provincia ?? null}
                  disabled={busy}
                  onChange={(provincia) => update.mutate({ shippingCouriers: { lima: store.shippingCouriers?.lima ?? null, provincia } })}
                />
              </label>
            </div>
          </Section>
        )}

        {store.active && (
          <Section title="Stock">
            <SettingRow
              title="Enviar stock"
              hint={<span className={cn(store.stockSync === 'on' && store.sync.stockError && 'text-destructive')}>{stockSummary(store)}</span>}
            >
              <Switch
                checked={store.stockSync === 'on'}
                disabled={busy || !store.stockLocationId}
                onCheckedChange={toggleStock}
                aria-label="Enviar el stock de Zentofact a la tienda"
              />
            </SettingRow>
            <div>
              <Button type="button" variant="outline" size="sm" disabled={preview.isPending || !store.connected || !store.stockLocationId} onClick={() => preview.mutate()}>
                {preview.isPending && <Loader2 className="size-4 animate-spin" />}
                Comparar stock
              </Button>
            </div>
            {preview.data && <StockPreviewTable preview={preview.data} />}
            {preview.error && <p className="text-xs text-destructive">{errorText(preview.error)}</p>}
          </Section>
        )}
      </div>
      {settingsError && <p className="pb-2 text-xs text-destructive">{errorText(settingsError)}</p>}
    </div>
  );
}

/** Tiendas Medusa de la empresa; misma caché que usa el detalle de cada tienda. */
export function useMedusaStores(companyId: number | null | undefined) {
  return useQuery({
    queryKey: ['medusa-stores', companyId],
    queryFn: () => api.listMedusaStores(companyId as number),
    enabled: typeof companyId === 'number',
  });
}

export { storeStatus as medusaStoreStatus };
