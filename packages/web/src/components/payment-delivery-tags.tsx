import type { ReactNode } from 'react';
import { ArrowLeftRight, Banknote, CreditCard, Package, Store, Truck, Zap, type LucideIcon } from 'lucide-react';
import yapeLogo from '../assets/yape.png';
import plinLogo from '../assets/plin.png';
import shalomLogo from '../assets/shalom.png';
import dinsidesLogo from '../assets/dinsides.png';
import { cn } from '../lib/cn';

type Mark =
  | { kind: 'img'; src: string; className?: string }
  | { kind: 'icon'; icon: LucideIcon; tone: string };

const PAYMENT_MARKS: Record<string, Mark[]> = {
  yape_plin: [{ kind: 'img', src: yapeLogo }, { kind: 'img', src: plinLogo }],
  tarjeta: [{ kind: 'icon', icon: CreditCard, tone: 'bg-slate-800 text-white' }],
  efectivo: [{ kind: 'icon', icon: Banknote, tone: 'bg-emerald-600 text-white' }],
  transferencia: [{ kind: 'icon', icon: ArrowLeftRight, tone: 'bg-sky-600 text-white' }],
  contra_entrega: [{ kind: 'icon', icon: Banknote, tone: 'bg-amber-500 text-white' }],
};

function deliveryMark(label: string): Mark {
  const key = label.trim().toLowerCase();
  if (key === 'shalom' || key === 'shaloom') return { kind: 'img', src: shalomLogo };
  if (key === 'dinsides') return { kind: 'img', src: dinsidesLogo, className: 'bg-white ring-1 ring-border' };
  if (key === 'tienda') return { kind: 'icon', icon: Store, tone: 'bg-muted text-foreground/70' };
  if (key === 'express') return { kind: 'icon', icon: Zap, tone: 'bg-muted text-foreground/70' };
  if (key === 'marketplace') return { kind: 'icon', icon: Package, tone: 'bg-muted text-foreground/70' };
  return { kind: 'icon', icon: Truck, tone: 'bg-muted text-foreground/70' };
}

function MarkIcon({ mark, size = 'size-4', round = 'rounded-[4px]', className }: { mark: Mark; size?: string; round?: string; className?: string }) {
  if (mark.kind === 'img') {
    return <img src={mark.src} alt="" aria-hidden="true" className={cn(size, round, 'shrink-0 object-cover', mark.className, className)} />;
  }
  const Icon = mark.icon;
  return (
    <span aria-hidden="true" className={cn(size, round, 'inline-flex shrink-0 items-center justify-center', mark.tone, className)}>
      <Icon className="size-[62%]" strokeWidth={2.4} />
    </span>
  );
}

function Marks({ marks, size, round, overlap }: { marks: Mark[]; size?: string; round?: string; overlap?: boolean }) {
  return (
    <span className={cn('inline-flex shrink-0 items-center', overlap ? '-space-x-1' : 'gap-0.5')}>
      {marks.map((mark, index) => (
        <MarkIcon key={index} mark={mark} size={size} round={round} className={overlap ? 'ring-2 ring-background' : undefined} />
      ))}
    </span>
  );
}

const Muted = ({ children }: { children: ReactNode }) => <span className="truncate text-muted-foreground">{children}</span>;

/** Método de pago y modalidad de entrega de un pedido de tienda propia, con logos reales cuando existen. */
export function PaymentDeliveryCell({ method, methodLabel, delivery }: {
  method?: string | null;
  methodLabel?: string | null;
  delivery?: string | null;
}) {
  const paymentMarks = PAYMENT_MARKS[String(method || '').trim()] || [];
  const deliveryText = delivery && delivery !== '—' ? delivery : '';
  const dMark = deliveryText ? deliveryMark(deliveryText) : null;
  const paymentText = methodLabel || '';
  const title = [paymentText || 'Sin método', deliveryText || 'Sin entrega'].join(' · ');

  const chip = 'inline-flex h-6 max-w-full items-center gap-1.5 rounded-full bg-muted/70 pl-0.5 pr-2.5 text-[12px] font-medium';
  return (
    <div className="flex min-w-0 flex-col items-start gap-1" title={title}>
      <span className={cn(chip, !paymentMarks.length && 'pl-2.5')}>
        {paymentMarks.length > 0 && <Marks marks={paymentMarks} size="size-5" round="rounded-full" overlap />}
        {paymentText ? <span className="truncate">{paymentText}</span> : <Muted>Sin método</Muted>}
      </span>
      <span className={cn(chip, !dMark && 'pl-2.5')}>
        {dMark && <MarkIcon mark={dMark} size="size-5" round="rounded-full" className="ring-2 ring-background" />}
        {deliveryText ? <span className="truncate">{deliveryText}</span> : <Muted>Sin entrega</Muted>}
      </span>
    </div>
  );
}
