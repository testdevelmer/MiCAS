let openOverlayCount = 0;
let previousBodyOverflow = '';

export function lockOverlayScroll(): void {
  if (openOverlayCount === 0) {
    previousBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
  }
  openOverlayCount += 1;
}

export function unlockOverlayScroll(): void {
  openOverlayCount = Math.max(0, openOverlayCount - 1);
  if (openOverlayCount === 0) {
    document.body.style.overflow = previousBodyOverflow;
  }
}
