import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, Loader2 } from 'lucide-react';
import api from '@/lib/api';
import { cn } from '@/lib/utils';
import { pingMessage, type PingDelivery } from '@/lib/storeIntegrationPresentation';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { usePermissions } from '@/hooks/usePermissions';

// Tienda web conectada por la API de integración v1 (docs/store-integration-api-v1.md).
type IssuanceMode = 'on_request' | 'always';
type CreditNotePolicy = 'auto' | 'manual';
type StoreAccount = {
  id: number;
  displayName: string;
  active: boolean;
  issuanceMode: IssuanceMode;
  creditNoteOnCancel: CreditNotePolicy;
  keys: Array<{ keyId: string; env: string; label: string | null; createdAt: string; lastUsedAt: string | null; revokedAt: string | null }>;
  endpoint: {
    url: string;
    active: boolean;
    disabledReason: string | null;
    lastDelivery: { type: string; status: string; statusCode: number | null; error: string | null; attempts: number; at: string | null } | null;
    failingDeliveries: number;
  } | null;
};
type ApiUrlSource = 'saved' | 'railway' | 'request';
type StoreIntegrations = { apiUrl: string; apiUrlSource: ApiUrlSource; accounts: StoreAccount[] };
type Credentials = { accountId: number; connectionCode: string; account: StoreAccount };

const ISSUANCE_LABEL: Record<IssuanceMode, string> = {
  on_request: 'A pedido (se emite desde la Bandeja)',
  always: 'Siempre (al recibir un pedido pagado)',
};

const dateTime = (value: string | null) =>
  value ? new Date(value).toLocaleString('es-PE', { dateStyle: 'short', timeStyle: 'short' }) : '—';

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

function ConnectionCode({ code, onDone }: { code: string; onDone: () => void }) {
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'manual'>('idle');
  const inputRef = useRef<HTMLInputElement>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopyState('copied');
    } catch {
      inputRef.current?.focus();
      inputRef.current?.select();
      setCopyState('manual');
    }
  };
  const copied = copyState === 'copied';
  return (
    <div className="mt-4 border-l-2 border-amber-400 pl-4">
      <p className="text-sm font-medium">Código de conexión</p>
      <p className="mt-1 text-xs text-muted-foreground">
        Pégalo en el admin de la tienda (Ajustes → Zentofact). Contiene la llave y el secreto: no se vuelve a mostrar.
      </p>
      <div className="mt-2 flex gap-2">
        <Input ref={inputRef} readOnly value={code} className="font-mono text-xs" onFocus={(event) => event.currentTarget.select()} aria-label="Código de conexión" />
        <Button type="button" variant="outline" onClick={() => void copy()}>
          {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
          {copied ? 'Copiado' : 'Copiar'}
        </Button>
      </div>
      {copyState === 'manual' && <p className="mt-1 text-xs text-destructive">No se pudo copiar. Copia manualmente el texto seleccionado.</p>}
      <Button type="button" variant="ghost" size="sm" className="mt-2 px-0 text-xs" onClick={onDone}>Ya lo guardé</Button>
    </div>
  );
}

function ConnectForm({ companyId, onConnected }: { companyId: number; onConnected: (credentials: Credentials) => void }) {
  const [webhookUrl, setWebhookUrl] = useState('');
  const [issuanceMode, setIssuanceMode] = useState<IssuanceMode>('on_request');
  const connect = useMutation({
    mutationFn: () => api.connectStoreIntegration(companyId, { webhookUrl: webhookUrl.trim(), issuanceMode }) as Promise<Credentials>,
    onSuccess: onConnected,
  });
  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-[1fr_260px]">
      <label className="text-sm">
        <span className="mb-1.5 block text-xs font-medium text-muted-foreground">URL del webhook de la tienda</span>
        <Input value={webhookUrl} placeholder="https://<tu-tienda>/hooks/zentofact" onChange={(event) => setWebhookUrl(event.target.value)} inputMode="url" />
      </label>
      <label className="text-sm">
        <span className="mb-1.5 block text-xs font-medium text-muted-foreground">Emisión de comprobantes</span>
        <Select value={issuanceMode} onValueChange={(value) => setIssuanceMode(value as IssuanceMode)}>
          <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="on_request">{ISSUANCE_LABEL.on_request}</SelectItem>
            <SelectItem value="always">{ISSUANCE_LABEL.always}</SelectItem>
          </SelectContent>
        </Select>
      </label>
      <div className="flex items-center gap-3 md:col-span-2">
        <Button type="button" disabled={!webhookUrl.trim() || connect.isPending} onClick={() => connect.mutate()}>
          {connect.isPending && <Loader2 className="size-4 animate-spin" />}
          Conectar tienda
        </Button>
        {connect.error && <p className="text-xs text-destructive">{errorText(connect.error)}</p>}
      </div>
    </div>
  );
}

function ConnectedStore({ companyId, account, onRotated }: { companyId: number; account: StoreAccount; onRotated: (credentials: Credentials) => void }) {
  const queryClient = useQueryClient();
  const [webhookUrl, setWebhookUrl] = useState<string | null>(null);
  const [pingResult, setPingResult] = useState<string | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['store-integration', companyId] });

  const update = useMutation({
    mutationFn: (data: Parameters<typeof api.updateStoreIntegration>[2]) => api.updateStoreIntegration(companyId, account.id, data),
    onSuccess: () => {
      setWebhookUrl(null);
      void refresh();
    },
  });
  const rotate = useMutation({
    mutationFn: () => api.rotateStoreIntegration(companyId, account.id) as Promise<Credentials>,
    onSuccess: (credentials) => {
      onRotated(credentials);
      void refresh();
    },
  });
  const ping = useMutation({
    mutationFn: () => api.testStoreIntegration(companyId, account.id) as Promise<{ delivery: PingDelivery | null }>,
    onSuccess: ({ delivery }) => {
      setPingResult(pingMessage(delivery));
      void refresh();
    },
  });

  const activeKey = account.keys.find((key) => !key.revokedAt);
  const delivery = account.endpoint?.lastDelivery;
  const deliveryOk = delivery?.status === 'delivered';
  const error = update.error || rotate.error || ping.error;
  const busy = update.isPending || rotate.isPending || ping.isPending;
  const urlDraft = webhookUrl ?? account.endpoint?.url ?? '';

  const confirmRotate = () => {
    if (window.confirm('¿Generar un código nuevo? El código y la llave actuales dejan de funcionar hasta que pegues el nuevo en la tienda.')) rotate.mutate();
  };

  return (
    <div>
      <div className="divide-y divide-border border-y border-border">
        <div className="flex items-center justify-between gap-4 py-3">
          <div>
            <p className="text-sm font-medium">Integración activa</p>
            <p className="text-xs text-muted-foreground">Apagada, la API responde 401 a la tienda y no se envían webhooks.</p>
          </div>
          <Switch checked={account.active} disabled={busy} onCheckedChange={(active) => update.mutate({ active })} aria-label="Integración activa" />
        </div>
        <div className="flex flex-col gap-2 py-3 sm:flex-row sm:items-end">
          <label className="flex-1 text-sm">
            <span className="mb-1.5 block text-xs font-medium text-muted-foreground">URL del webhook</span>
            <Input value={urlDraft} onChange={(event) => setWebhookUrl(event.target.value)} inputMode="url" />
          </label>
          {webhookUrl !== null && webhookUrl.trim() !== account.endpoint?.url ? (
            <Button type="button" variant="outline" disabled={busy || !webhookUrl.trim()} onClick={() => update.mutate({ webhookUrl: webhookUrl.trim() })}>Guardar URL</Button>
          ) : account.endpoint && !account.endpoint.active ? (
            <Button type="button" variant="outline" disabled={busy} onClick={() => update.mutate({ webhookUrl: account.endpoint!.url })}>Reactivar webhook</Button>
          ) : null}
        </div>
        <div className="grid grid-cols-1 gap-4 py-3 md:grid-cols-2">
          <label className="text-sm">
            <span className="mb-1.5 block text-xs font-medium text-muted-foreground">Emisión de comprobantes</span>
            <Select value={account.issuanceMode} disabled={busy} onValueChange={(value) => update.mutate({ issuanceMode: value as IssuanceMode })}>
              <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="on_request">{ISSUANCE_LABEL.on_request}</SelectItem>
                <SelectItem value="always">{ISSUANCE_LABEL.always}</SelectItem>
              </SelectContent>
            </Select>
          </label>
          <label className="text-sm">
            <span className="mb-1.5 block text-xs font-medium text-muted-foreground">Nota de crédito al cancelar</span>
            <Select value={account.creditNoteOnCancel} disabled={busy} onValueChange={(value) => update.mutate({ creditNoteOnCancel: value as CreditNotePolicy })}>
              <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="auto">Automática</SelectItem>
                <SelectItem value="manual">Manual</SelectItem>
              </SelectContent>
            </Select>
          </label>
        </div>
        <div className="flex flex-col gap-1 py-3 text-xs text-muted-foreground">
          <p>
            Llave {activeKey ? <span className="font-mono">zf_{activeKey.env}_{activeKey.keyId}_…</span> : 'sin llave activa'}
            {activeKey && ` · último uso ${dateTime(activeKey.lastUsedAt)}`}
          </p>
          <p className={cn(delivery && !deliveryOk && 'text-destructive')}>
            {delivery
              ? `Último webhook ${delivery.type}: ${deliveryOk ? `entregado (${delivery.statusCode})` : `${delivery.error || `HTTP ${delivery.statusCode}`}, intento ${delivery.attempts}`} · ${dateTime(delivery.at)}`
              : 'Aún no se envió ningún webhook.'}
            {account.endpoint && account.endpoint.failingDeliveries > 1 && ` · ${account.endpoint.failingDeliveries} entregas con error`}
          </p>
          {account.endpoint && !account.endpoint.active && <p className="text-destructive">Webhook desactivado{account.endpoint.disabledReason ? `: ${account.endpoint.disabledReason}` : ''}. Reactívalo o guarda una URL nueva.</p>}
        </div>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" disabled={busy || !account.active || !account.endpoint?.active} title={!account.active ? 'Activa la integración para probar el webhook' : undefined} onClick={() => { setPingResult(null); ping.mutate(); }}>
          {ping.isPending && <Loader2 className="size-4 animate-spin" />}
          Probar webhook
        </Button>
        <Button type="button" variant="outline" disabled={busy} onClick={confirmRotate}>
          {rotate.isPending && <Loader2 className="size-4 animate-spin" />}
          Generar nuevo código
        </Button>
        {pingResult && <p className="text-xs text-muted-foreground">{pingResult}</p>}
      </div>
      {error && <p className="mt-3 text-xs text-destructive">{errorText(error)}</p>}
    </div>
  );
}

function PublicApiUrlRow({ apiUrl, source }: { apiUrl: string; source: ApiUrlSource }) {
  const queryClient = useQueryClient();
  const { isAdmin, isSuperadmin } = usePermissions();
  const [draft, setDraft] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (publicApiUrl: string | null) => api.updateStoreIntegrationSettings({ publicApiUrl }),
    onSuccess: () => {
      setDraft(null);
      // La URL es global: refresca la tienda web de todas las empresas.
      void queryClient.invalidateQueries({ queryKey: ['store-integration'] });
    },
  });
  const canEdit = isAdmin || isSuperadmin;
  const editing = draft !== null;
  return (
    <div className="mt-4 border-t border-border pt-3 text-sm">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <p className="text-xs font-medium text-muted-foreground">URL del API para la tienda</p>
          {!editing && (
            <p className="mt-0.5 break-all">
              <span className="font-mono text-xs">{apiUrl || 'sin URL pública'}</span>
              <span className="ml-2 text-xs text-muted-foreground">{source === 'saved' ? 'personalizada' : 'detectada automáticamente'}</span>
            </p>
          )}
        </div>
        {canEdit && !editing && (
          <Button type="button" variant="ghost" size="sm" className="self-start sm:self-auto" onClick={() => { save.reset(); setDraft(apiUrl); }}>Editar</Button>
        )}
      </div>
      {editing && (
        <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:items-center">
          <Input
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder="https://api.tu-dominio.com"
            inputMode="url"
            className="font-mono text-xs sm:flex-1"
            aria-label="URL del API para la tienda"
            autoFocus
          />
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" disabled={save.isPending || !draft.trim()} onClick={() => save.mutate(draft.trim())}>
              {save.isPending && save.variables !== null && <Loader2 className="size-4 animate-spin" />}
              Guardar
            </Button>
            {source === 'saved' && (
              <Button type="button" variant="ghost" disabled={save.isPending} onClick={() => save.mutate(null)}>
                {save.isPending && save.variables === null && <Loader2 className="size-4 animate-spin" />}
                Usar la automática
              </Button>
            )}
            <Button type="button" variant="ghost" disabled={save.isPending} onClick={() => setDraft(null)}>Cancelar</Button>
          </div>
        </div>
      )}
      <p className="mt-1 text-xs text-muted-foreground">
        Va dentro del código de conexión. Cámbiala solo si el API tiene un dominio propio; los códigos ya generados conservan la URL anterior (genera uno nuevo).
      </p>
      {save.error && <p className="mt-1 text-xs text-destructive">{errorText(save.error)}</p>}
    </div>
  );
}

export default function StoreIntegrationSection({ companyId }: { companyId: number }) {
  const queryClient = useQueryClient();
  const [code, setCode] = useState<string | null>(null);
  const query = useQuery({
    queryKey: ['store-integration', companyId],
    queryFn: () => api.listStoreIntegrations(companyId) as Promise<StoreIntegrations>,
  });
  const account = query.data?.accounts[0] ?? null;
  const showCredentials = (credentials: Credentials) => {
    setCode(credentials.connectionCode);
    void queryClient.invalidateQueries({ queryKey: ['store-integration', companyId] });
  };

  return (
    <>
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="font-medium">Tienda web</h3>
            {account && <StatusBadge ok={account.active} label={account.active ? 'Conectada' : 'Desactivada'} />}
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            Recibe los pedidos de una tienda propia (por ejemplo, Medusa) por la API de integración y le envía el despacho, los comprobantes y el stock.
          </p>
        </div>
      </div>
      {query.isLoading && <p className="inline-flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="size-3 animate-spin" /> Cargando</p>}
      {query.error && <p className="text-xs text-destructive">{errorText(query.error)}</p>}
      {query.data && (account
        ? <ConnectedStore key={account.id} companyId={companyId} account={account} onRotated={showCredentials} />
        : <ConnectForm companyId={companyId} onConnected={showCredentials} />)}
      {code && <ConnectionCode code={code} onDone={() => setCode(null)} />}
      {query.data && <PublicApiUrlRow apiUrl={query.data.apiUrl} source={query.data.apiUrlSource} />}
    </>
  );
}
