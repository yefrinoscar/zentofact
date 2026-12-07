import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Eye, EyeOff, Loader2, MoreHorizontal } from 'lucide-react';
import api from '@/lib/api';
import { cn } from '@/lib/utils';
import {
  dinsidesKeyError,
  dinsidesModeLabel,
  turnoOptionLabel,
  type DinsidesAccount,
  type DinsidesSaveInput,
  type DinsidesTurno,
} from '@/lib/dinsides';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';

// Courier Dinsides de la empresa (docs/dinsides-courier.md): clave de API
// cifrada en el servidor, dirección de recojo y turno por defecto. La clave
// nunca vuelve al navegador: solo su pista (dk_test_…abcd).

const errorText = (error: unknown) => (error instanceof Error ? error.message : 'No se pudo completar la operación.');
const selectClass = 'h-9 w-full rounded-md border border-input bg-background px-3 text-sm';

export function useDinsidesAccount(companyId?: number | null) {
  return useQuery({
    queryKey: ['dinsides-account', companyId],
    queryFn: () => api.getDinsidesAccount(companyId as number),
    enabled: Boolean(companyId),
    select: (data) => data.account,
  });
}

export function DinsidesMark() {
  return (
    <span className="grid size-6 shrink-0 place-items-center rounded-[3px] bg-orange-500 text-[10px] font-bold text-white" aria-hidden="true">D</span>
  );
}

function FieldLabel({ htmlFor, children }: { htmlFor: string; children: React.ReactNode }) {
  return <label htmlFor={htmlFor} className="mb-1.5 block text-xs font-medium text-muted-foreground">{children}</label>;
}

function KeyField({ id, value, onChange, disabled }: { id: string; value: string; onChange: (value: string) => void; disabled?: boolean }) {
  const [revealed, setRevealed] = useState(false);
  return (
    <div className="relative">
      <Input
        id={id}
        type={revealed ? 'text' : 'password'}
        value={value}
        autoComplete="off"
        spellCheck={false}
        placeholder="dk_test_… o dk_live_…"
        className="pr-10 font-mono"
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
      <button type="button" onClick={() => setRevealed((current) => !current)} className="absolute inset-y-0 right-0 px-3 text-muted-foreground" aria-label={revealed ? 'Ocultar clave' : 'Mostrar clave'}>
        {revealed ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
      </button>
    </div>
  );
}

function useSaveDinsides(companyId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: DinsidesSaveInput) => api.saveDinsidesAccount(companyId, input),
    onSuccess: (result) => {
      queryClient.setQueryData(['dinsides-account', companyId], { account: result.account });
      void queryClient.invalidateQueries({ queryKey: ['dinsides-inbox-accounts'] });
    },
  });
}

export function DinsidesSection({ companyId }: { companyId: number }) {
  const accountQuery = useDinsidesAccount(companyId);
  if (accountQuery.isLoading) {
    return <p className="inline-flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" />Cargando Dinsides…</p>;
  }
  if (accountQuery.isError) return <p className="text-sm text-destructive">{errorText(accountQuery.error)}</p>;
  const account = accountQuery.data;
  return account ? <DinsidesAccountDetail companyId={companyId} account={account} /> : <ConnectDinsides companyId={companyId} />;
}

function ConnectDinsides({ companyId }: { companyId: number }) {
  const [apiKey, setApiKey] = useState('');
  const [error, setError] = useState<string | null>(null);
  const save = useSaveDinsides(companyId);
  const submit = () => {
    const problem = dinsidesKeyError(apiKey);
    setError(problem);
    if (!problem) save.mutate({ apiKey: apiKey.trim() });
  };
  return (
    <section>
      <div className="pb-2">
        <h3 className="text-base font-semibold">Dinsides</h3>
        <p className="mt-0.5 text-sm text-muted-foreground">Courier para los pedidos de la tienda web a Lima y Callao. Dinsides recoge en tu almacén y no cobra al entregar.</p>
      </div>
      <form className="border-t border-border pt-4" onSubmit={(event) => { event.preventDefault(); submit(); }}>
        <FieldLabel htmlFor={`dinsides-key-${companyId}`}>Clave de API</FieldLabel>
        <KeyField id={`dinsides-key-${companyId}`} value={apiKey} onChange={setApiKey} disabled={save.isPending} />
        <p className="mt-1.5 text-xs text-muted-foreground">
          La emite Dinsides; el titular la copia en dinsides.com → Integraciones → API (se ve una sola vez, dentro de 24 h). Empieza con dk_test_ en prueba.
        </p>
        {(error || save.isError) && <p role="alert" className="mt-2 text-sm text-destructive">{error || errorText(save.error)}</p>}
        <Button type="submit" className="mt-4" disabled={save.isPending}>
          {save.isPending && <Loader2 className="animate-spin" />}Conectar Dinsides
        </Button>
      </form>
    </section>
  );
}

function DinsidesAccountDetail({ companyId, account }: { companyId: number; account: DinsidesAccount }) {
  const queryClient = useQueryClient();
  const save = useSaveDinsides(companyId);
  const [changingKey, setChangingKey] = useState(false);
  const [apiKey, setApiKey] = useState('');
  const [keyError, setKeyError] = useState<string | null>(null);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['dinsides-account', companyId] });
    void queryClient.invalidateQueries({ queryKey: ['dinsides-inbox-accounts'] });
  };
  const toggle = useMutation({ mutationFn: (active: boolean) => api.setDinsidesActive(companyId, active), onSuccess: refresh });
  const toggleAuto = useMutation({ mutationFn: (autoCreate: boolean) => api.setDinsidesAutoCreate(companyId, autoCreate), onSuccess: refresh });
  const remove = useMutation({ mutationFn: () => api.deleteDinsidesAccount(companyId), onSuccess: refresh });
  const busy = save.isPending || toggle.isPending || toggleAuto.isPending || remove.isPending;
  const error = save.error || toggle.error || toggleAuto.error || remove.error;

  const submitKey = () => {
    const problem = dinsidesKeyError(apiKey);
    setKeyError(problem);
    if (problem) return;
    save.mutate({ apiKey: apiKey.trim() }, { onSuccess: () => { setChangingKey(false); setApiKey(''); } });
  };

  return (
    <section>
      <div className="flex flex-col gap-3 pb-2 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-base font-semibold">Dinsides</h3>
            <Badge
              variant="outline"
              className={cn('rounded-md', account.mode === 'live'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300'
                : 'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300')}
            >
              {dinsidesModeLabel(account.mode)}
            </Badge>
            {!account.active && <Badge variant="outline" className="rounded-md">En pausa</Badge>}
          </div>
          <p className="mt-0.5 text-sm text-muted-foreground">
            {account.brandName || account.brandAlias} · <span className="font-mono">{account.keyHint}</span>
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Switch checked={account.active} disabled={busy} onCheckedChange={(checked) => toggle.mutate(checked)} aria-label="Usar Dinsides en la bandeja" />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="ghost" size="icon" className="size-8" aria-label="Más acciones de Dinsides" disabled={busy}><MoreHorizontal /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => save.mutate({})}>Actualizar distritos y turnos</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => { setChangingKey(true); setKeyError(null); }}>Cambiar clave</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem className="text-destructive" onSelect={() => setConfirmDisconnect(true)}>Desconectar</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {changingKey && (
        <form className="border-t border-border pb-5 pt-4" onSubmit={(event) => { event.preventDefault(); submitKey(); }}>
          <FieldLabel htmlFor={`dinsides-new-key-${companyId}`}>Clave nueva</FieldLabel>
          <KeyField id={`dinsides-new-key-${companyId}`} value={apiKey} onChange={setApiKey} disabled={save.isPending} />
          <p className="mt-1.5 text-xs text-muted-foreground">Con dk_live_ los envíos pasan a ser reales. Los envíos ya creados se quedan como están.</p>
          {keyError && <p role="alert" className="mt-2 text-sm text-destructive">{keyError}</p>}
          <div className="mt-3 flex gap-2">
            <Button type="submit" size="sm" disabled={save.isPending}>{save.isPending && <Loader2 className="animate-spin" />}Guardar clave</Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setChangingKey(false)} disabled={save.isPending}>Cancelar</Button>
          </div>
        </form>
      )}

      {confirmDisconnect && (
        <div role="alertdialog" className="border-t border-border pb-5 pt-4">
          <p className="text-sm">¿Desconectar Dinsides? Se borra la clave. Los envíos ya creados siguen en Dinsides y en cada pedido.</p>
          <div className="mt-3 flex gap-2">
            <Button type="button" size="sm" variant="destructive" disabled={remove.isPending} onClick={() => remove.mutate()}>
              {remove.isPending && <Loader2 className="animate-spin" />}Desconectar
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setConfirmDisconnect(false)}>Cancelar</Button>
          </div>
        </div>
      )}

      <div className="flex items-start justify-between gap-4 border-t border-border pb-5 pt-4">
        <div className="min-w-0">
          <p className="text-sm font-medium" id={`dinsides-auto-${companyId}`}>Envío automático</p>
          <p className="mt-0.5 text-sm text-muted-foreground">
            Al entrar un pedido pagado Courier a Lima se crea su envío y queda listo para recoger. Si falta un dato, queda en la bandeja. Un pedido cancelado antes del recojo se anula en Dinsides.
          </p>
        </div>
        <Switch
          checked={account.autoCreate}
          disabled={busy || !account.active}
          onCheckedChange={(checked) => toggleAuto.mutate(checked)}
          aria-labelledby={`dinsides-auto-${companyId}`}
        />
      </div>

      <div className="border-t border-border pb-5 pt-4">
        <p className="mb-3 text-xs font-medium uppercase tracking-wide text-muted-foreground">Recojo</p>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div>
            <FieldLabel htmlFor={`dinsides-pickup-${companyId}`}>Dirección de recojo</FieldLabel>
            <select
              id={`dinsides-pickup-${companyId}`}
              className={selectClass}
              value={account.pickupAlias}
              disabled={busy}
              onChange={(event) => save.mutate({ pickupAlias: event.target.value })}
            >
              {account.pickupOptions.map((option) => (
                <option key={option.alias} value={option.alias} disabled={option.tieneCobertura === false}>
                  {option.nombre} · {option.linea}, {option.distrito}
                </option>
              ))}
            </select>
          </div>
          <div>
            <FieldLabel htmlFor={`dinsides-turno-${companyId}`}>Turno por defecto</FieldLabel>
            <select
              id={`dinsides-turno-${companyId}`}
              className={selectClass}
              value={account.defaultTurno}
              disabled={busy}
              onChange={(event) => save.mutate({ defaultTurno: event.target.value as DinsidesTurno })}
            >
              {account.turnos.map((turno) => <option key={turno.codigo} value={turno.codigo}>{turnoOptionLabel(turno)}</option>)}
            </select>
          </div>
        </div>
        <p className="text-xs text-muted-foreground">Los pedidos se envían sin cobro al cliente (No cobrar): la tienda ya cobró.</p>
      </div>

      <div className="border-t border-border pb-5 pt-4">
        <p className="mb-3 text-xs font-medium uppercase tracking-wide text-muted-foreground">Estado</p>
        <dl className="grid grid-cols-[9rem_1fr] gap-x-3 gap-y-1.5 text-sm">
          <dt className="text-muted-foreground">Qué pedidos</dt>
          <dd>Los de productos Courier a Lima en tiendas con Dinsides de courier de Lima (Canales → tienda → Envío). Express, provincia o pedidos mezclados no.</dd>
          <dt className="text-muted-foreground">Cobertura</dt>
          <dd>{account.districts.length} distritos de Lima y Callao</dd>
          <dt className="text-muted-foreground">Estados de envío</dt>
          <dd>
            {account.mode === 'test'
              ? 'En prueba Dinsides no devuelve estados: los envíos se siguen en la bandeja a mano.'
              : account.lastStatusSyncAt
                ? `Se leen cada 10 min. Última lectura: ${new Date(account.lastStatusSyncAt).toLocaleString('es-PE')}`
                : 'Se leen cada 10 min; aún no hubo lectura.'}
          </dd>
          {account.lastError && <><dt className="text-muted-foreground">Último error</dt><dd className="text-destructive">{account.lastError}</dd></>}
        </dl>
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{errorText(error)}</p>}
      {save.isPending && <p className="inline-flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="size-3 animate-spin" />Consultando Dinsides…</p>}
    </section>
  );
}
