import { type KeyboardEvent, type ReactNode, useRef } from 'react';

export interface TabOption<T extends string> {
  id: T;
  label: ReactNode;
}

export function getTabId(prefix: string, id: string): string {
  return `${prefix}-tab-${id}`;
}

export function getTabPanelId(prefix: string, id: string): string {
  return `${prefix}-panel-${id}`;
}

export function tabPanelProps(prefix: string, id: string) {
  return { role: 'tabpanel', id: getTabPanelId(prefix, id), 'aria-labelledby': getTabId(prefix, id) };
}

interface TabsProps<T extends string> {
  idPrefix: string;
  ariaLabel: string;
  items: ReadonlyArray<TabOption<T>>;
  value: T;
  onChange: (id: T) => void;
  className?: string;
}

export function Tabs<T extends string>({
  idPrefix,
  ariaLabel,
  items,
  value,
  onChange,
  className = '',
}: TabsProps<T>) {
  const buttonRefs = useRef<Array<HTMLButtonElement | null>>([]);

  function handleKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const currentIndex = items.findIndex((item) => item.id === value);
    if (currentIndex === -1 || items.length === 0) return;

    let nextIndex = -1;
    if (e.key === 'ArrowRight') {
      nextIndex = (currentIndex + 1) % items.length;
    } else if (e.key === 'ArrowLeft') {
      nextIndex = (currentIndex - 1 + items.length) % items.length;
    } else if (e.key === 'Home') {
      nextIndex = 0;
    } else if (e.key === 'End') {
      nextIndex = items.length - 1;
    }

    if (nextIndex !== -1) {
      e.preventDefault();
      const next = items[nextIndex];
      onChange(next.id);
      buttonRefs.current[nextIndex]?.focus();
    }
  }

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      onKeyDown={handleKeyDown}
      className={`glass-seg ${className}`}
    >
      {items.map((item, idx) => {
        const active = item.id === value;
        return (
          <button
            key={item.id}
            ref={(el) => {
              buttonRefs.current[idx] = el;
            }}
            id={getTabId(idPrefix, item.id)}
            type="button"
            role="tab"
            aria-selected={active}
            aria-controls={active ? getTabPanelId(idPrefix, item.id) : undefined}
            tabIndex={active ? 0 : -1}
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
