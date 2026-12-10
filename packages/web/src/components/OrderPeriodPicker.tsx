import { useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';
import { RangeCalendar } from './RangeCalendar';
import { useIsMobile } from '../hooks/useIsMobile';
import { cn } from '../lib/cn';
import {
  MANAGED_ORDER_PERIOD_PRESETS,
  managedOrderPeriodIsDay,
  managedOrderPeriodLabel,
  managedOrderRangePeriod,
  resolveManagedOrderPeriod,
} from '../lib/managed-orders-presentation';

/**
 * Periodo de Pedidos: presets (7 días, este mes, mes pasado…), un rango del
 * calendario o todas las fechas. Con un día de la tira elegido queda en reposo.
 */
export default function OrderPeriodPicker({
  value,
  today,
  onChange,
}: {
  value: string;
  today: string;
  onChange: (period: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const isMobile = useIsMobile();
  const isPeriod = !managedOrderPeriodIsDay(value);
  const calendarRange = resolveManagedOrderPeriod(value, today) || { from: `${today.slice(0, 7)}-01`, to: today };

  const commit = (period: string) => {
    onChange(period);
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={isPeriod ? `Periodo: ${managedOrderPeriodLabel(value, today)}` : 'Elegir periodo'}
          className={cn(
            'flex shrink-0 cursor-pointer items-center gap-1.5 self-stretch rounded-lg px-3 text-sm font-semibold whitespace-nowrap transition-colors duration-200',
            isPeriod
              ? 'bg-foreground text-background'
              : 'text-muted-foreground hover:bg-muted hover:text-foreground',
          )}
        >
          {isPeriod ? managedOrderPeriodLabel(value, today) : 'Periodo'}
          <ChevronDown className="size-3.5 opacity-70" aria-hidden="true" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto max-w-[calc(100vw-2rem)] rounded-xl p-2 shadow-lg">
        <div className="flex flex-col gap-2 sm:flex-row">
          <div role="listbox" aria-label="Periodos rápidos" className="flex flex-col gap-0.5 sm:w-44 sm:border-r sm:border-border/60 sm:pr-2">
            {MANAGED_ORDER_PERIOD_PRESETS.map((preset) => {
              const active = value === preset.value;
              return (
                <button
                  key={preset.value}
                  type="button"
                  role="option"
                  aria-selected={active}
                  onClick={() => commit(preset.value)}
                  className={cn(
                    'flex h-8 cursor-pointer items-center justify-between gap-2 rounded-md px-2.5 text-left text-sm transition-colors',
                    active ? 'bg-muted font-medium text-foreground' : 'text-foreground hover:bg-muted',
                  )}
                >
                  {preset.label}
                  {active && <Check className="size-3.5" aria-hidden="true" />}
                </button>
              );
            })}
          </div>
          <RangeCalendar
            value={calendarRange}
            max={today}
            onCommit={(range) => commit(managedOrderRangePeriod(range.from, range.to))}
            numberOfMonths={isMobile ? 1 : 2}
          />
        </div>
      </PopoverContent>
    </Popover>
  );
}
