import { type ReactNode, useEffect, useRef } from 'react';
import { lockOverlayScroll, unlockOverlayScroll } from './scrollLock.ts';

export type ModalSize = 'sm' | 'md' | 'lg' | 'xl' | '6xl';

interface ModalProps {
  open: boolean;
  onClose: () => void;
  ariaLabelledBy?: string;
  ariaLabel?: string;
  size?: ModalSize;
  panelClassName?: string;
  children: ReactNode;
}

export function Modal({
  open,
  onClose,
  ariaLabelledBy,
  ariaLabel,
  size = 'md',
  panelClassName = '',
  children,
}: ModalProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const triggerRef = useRef<HTMLElement | null>(null);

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

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={ariaLabelledBy}
      aria-label={ariaLabelledBy ? undefined : ariaLabel}
      className={`ui-dialog-modal ui-modal-${size}`}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === dialogRef.current) {
          onClose();
        }
      }}
    >
      <div className={`ui-dialog-panel glass-panel rounded-[20px] shadow-2xl ${panelClassName}`}>
        {children}
      </div>
    </dialog>
  );
}
