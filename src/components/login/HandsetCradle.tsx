import * as React from 'react';
export function HandsetCradle({
  hovered,
  offHook,
  reducedMotion,
  children,
}: {
  hovered: boolean;
  offHook: boolean;
  reducedMotion: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="absolute inset-0">
      <div
        aria-hidden="true"
        className={`absolute inset-x-0 top-12 bottom-0 rounded-[10px] bg-[#101317] border border-white/[0.06] ${reducedMotion ? '' : 'transition-shadow duration-300'}`}
        style={{
          boxShadow: offHook
            ? 'inset 0 12px 26px rgba(0,0,0,0.92), 0 0 26px color-mix(in srgb, var(--accent-primary, #be123c) 55%, transparent)'
            : hovered
              ? 'inset 0 8px 20px rgba(0,0,0,0.85), 0 0 18px color-mix(in srgb, var(--accent-primary, #be123c) 32%, transparent)'
              : 'inset 0 8px 20px rgba(0,0,0,0.85)',
        }}
      />
      <div className="absolute inset-x-1.5 top-0 bottom-1.5">{children}</div>
    </div>
  );
}
