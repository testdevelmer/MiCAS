import type { ReactNode } from 'react';

export interface SegmentedOption<T extends string> {
  id: T;
  label: ReactNode;
}

interface SegmentedControlProps<T extends string> {
  ariaLabel: string;
  items: ReadonlyArray<SegmentedOption<T>>;
  value: T;
  onChange: (id: T) => void;
  className?: string;
}

export function SegmentedControl<T extends string>({
  ariaLabel,
  items,
  value,
  onChange,
  className = '',
}: SegmentedControlProps<T>) {
  return (
    <div role="group" aria-label={ariaLabel} className={`glass-seg ${className}`}>
      {items.map((item) => {
        const active = item.id === value;
        return (
          <button
            key={item.id}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(item.id)}
            className="glass-seg-btn text-slate-700 dark:text-slate-300"
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}
