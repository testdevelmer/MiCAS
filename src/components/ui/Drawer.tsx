import { type ReactNode, useEffect, useRef } from 'react';
import { lockOverlayScroll, unlockOverlayScroll } from './scrollLock.ts';

export type DrawerSize = 'sm' | 'md' | 'lg' | '3xl';

interface DrawerProps {
  open: boolean;
  onClose: () => void;
  side?: 'right' | 'left';
  size?: DrawerSize;
  ariaLabelledBy?: string;
  ariaLabel?: string;
  className?: string;
  panelClassName?: string;
  children: ReactNode;
}

export function Drawer({
  open,
  onClose,
  side = 'right',
  size = '3xl',
  ariaLabelledBy,
  ariaLabel,
  className = '',
  panelClassName = '',
  children,
}: DrawerProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const pointerDownOnBackdropRef = useRef(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open) {
      triggerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      if (!dialog.open) {
        dialog.showModal();
      }
      lockOverlayScroll();
      return () => {
        unlockOverlayScroll();
        if (dialog.open) {
          dialog.close();
        }
        const prev = triggerRef.current;
        if (prev && prev.isConnected) {
          prev.focus({ preventScroll: true });
        }
      };
    }

    if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  if (!open) return null;

  const baseClass = side === 'left' ? 'ui-dialog-drawer-left' : 'ui-dialog-drawer';

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={ariaLabelledBy}
      aria-label={ariaLabelledBy ? undefined : ariaLabel}
      className={`${baseClass} ui-drawer-${size} ${className}`}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onPointerDown={(e) => {
        pointerDownOnBackdropRef.current = e.target === dialogRef.current;
      }}
      onClick={(e) => {
        const startedOnBackdrop = pointerDownOnBackdropRef.current;
        pointerDownOnBackdropRef.current = false;
        if (startedOnBackdrop && e.target === dialogRef.current) {
          onClose();
        }
      }}
    >
      <div className={`ui-dialog-drawer-panel flex flex-col ${panelClassName}`}>
        {children}
      </div>
    </dialog>
  );
}
