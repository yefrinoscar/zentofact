import { useState } from 'react';
import { Loader2, Printer } from 'lucide-react';
import { sellerShortName } from '../lib/seller-name';
import {
  resolveShalomLabel,
  shalomLabelError,
  shalomShippingPayload,
  SHALOM_CARRIER,
  type ShalomLabel,
  type StoreLabelSelection,
} from '../lib/shalom-label';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog';
import { Input } from './ui/input';
import { Label } from './ui/label';

type StoreLabelOrder = {
  id: number;
  externalOrderNumber: string;
  companyName?: string | null;
  customer?: { name?: string; phone?: string };
  shipping?: { carrier?: string; recipient?: string; phone?: string; shalom?: ShalomLabel };
};

const fields: Array<{ name: keyof ShalomLabel; label: string; maxLength: number; inputMode?: 'numeric' | 'tel' }> = [
  { name: 'name', label: 'Nombre del destinatario', maxLength: 200 },
  { name: 'dni', label: 'DNI', maxLength: 8, inputMode: 'numeric' },
  { name: 'phone', label: 'Celular', maxLength: 50, inputMode: 'tel' },
  { name: 'sede', label: 'Sede de destino', maxLength: 180 },
];

export function StoreShippingLabelDialog({
  order,
  onClose,
  onPrint,
  busy,
  submitError,
}: {
  order: StoreLabelOrder;
  onClose: () => void;
  onPrint: (selection: StoreLabelSelection) => void;
  busy: boolean;
  submitError: string | null;
}) {
  const [format, setFormat] = useState<StoreLabelSelection['kind']>(
    order.shipping?.carrier === SHALOM_CARRIER ? 'shalom' : 'dispatch',
  );
  const [details, setDetails] = useState(() => resolveShalomLabel(order.shipping?.shalom ?? {}, {
    name: order.shipping?.recipient || order.customer?.name,
    phone: order.shipping?.phone || order.customer?.phone,
  }));
  const [error, setError] = useState<string | null>(null);
  const formatId = `store-label-${order.id}-format`;
  const company = order.companyName?.trim() ? sellerShortName(order.companyName) : null;

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="sm:max-w-md" showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>Etiqueta de envío</DialogTitle>
          <DialogDescription>Pedido {order.externalOrderNumber}. Pega la etiqueta en el paquete.</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (busy) return;
            const validation = format === 'shalom' ? shalomLabelError(details) : null;
            if (validation) {
              setError(validation);
              return;
            }
            setError(null);
            onPrint(format === 'shalom' ? { kind: 'shalom', details: shalomShippingPayload(details) } : { kind: 'dispatch' });
          }}
        >
          <div className="grid gap-1.5">
            <Label htmlFor={formatId}>Formato</Label>
            <select
              id={formatId}
              className="daisy-select w-full"
              value={format}
              disabled={busy}
              onChange={(event) => {
                setFormat(event.target.value === 'shalom' ? 'shalom' : 'dispatch');
                setError(null);
              }}
            >
              <option value="dispatch">{company ? `Etiqueta propia de ${company}` : 'Etiqueta propia'}</option>
              <option value="shalom">Etiqueta Shalom</option>
            </select>
          </div>
          {format === 'shalom' && fields.map((field) => {
            const id = `store-label-${order.id}-${field.name}`;
            return (
              <div className="grid gap-1.5" key={field.name}>
                <Label htmlFor={id}>{field.label}</Label>
                <Input
                  id={id}
                  value={details[field.name]}
                  disabled={busy}
                  maxLength={field.maxLength}
                  inputMode={field.inputMode}
                  onChange={(event) => {
                    setDetails({ ...details, [field.name]: event.target.value });
                    setError(null);
                  }}
                />
              </div>
            );
          })}
          {(error || submitError) && <p role="alert" className="text-sm text-destructive">{error || submitError}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>Cancelar</Button>
            <Button type="submit" disabled={busy}>{busy ? <Loader2 className="animate-spin" /> : <Printer />}Abrir PDF</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
