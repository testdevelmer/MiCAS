import { motion } from 'motion/react';

interface CoiledCableProps {
  offHook: boolean;
  hovered: boolean;
  reducedMotion: boolean;
}

/**
 * Realistic curved spring cord connecting the bottom strain-relief boot of the
 * left-side handset to the lower-left bezel entry port of the IP phone chassis.
 */
export function CoiledCable({ offHook, hovered, reducedMotion }: CoiledCableProps) {
  // Subtle lift offsets stretch/flex the cord smoothly when hovered or off-hook
  const liftY = offHook ? -12 : hovered ? -6 : 0;
  const liftX = offHook ? -6 : hovered ? -2 : 0;

  // Build 14 overlapping coil loops along a natural hanging catenary arc
  const loopCount = 14;
  const startX = 112 + liftX;
  const startY = 8 + liftY;
  const endX = 154;
  const endY = 66;

  const coils = Array.from({ length: loopCount }, (_, i) => {
    const t = i / (loopCount - 1);
    // Quadratic bezier catenary midpoint pulls down cleanly like gravity-draped cord
    const ctrlX = 76 + liftX * 0.5;
    const ctrlY = 92 + liftY * 0.3;
    const x =
      (1 - t) * (1 - t) * startX + 2 * (1 - t) * t * ctrlX + t * t * endX;
    const y =
      (1 - t) * (1 - t) * startY + 2 * (1 - t) * t * ctrlY + t * t * endY;

    // Tangent angle so each coil ring aligns perpendicular to cord flow
    const dx = 2 * (1 - t) * (ctrlX - startX) + 2 * t * (endX - ctrlX);
    const dy = 2 * (1 - t) * (ctrlY - startY) + 2 * t * (endY - ctrlY);
    const deg = (Math.atan2(dy, dx) * 180) / Math.PI;

    return { x, y, deg, idx: i };
  });

  return (
    <motion.svg
      aria-hidden="true"
      viewBox="0 0 210 108"
      className="w-[170px] sm:w-[195px] h-[88px] sm:h-[98px] overflow-visible pointer-events-none select-none"
      animate={
        reducedMotion
          ? undefined
          : {
              y: offHook ? -3 : hovered ? -1.5 : 0,
            }
      }
      transition={{ type: 'spring', stiffness: 260, damping: 24 }}
    >
      <defs>
        <linearGradient id="coil-shell" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#3B424D" />
          <stop offset="45%" stopColor="#1E2329" />
          <stop offset="100%" stopColor="#0D1014" />
        </linearGradient>
        <linearGradient id="coil-spec" x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stopColor="#7C8797" stopOpacity="0.65" />
          <stop offset="100%" stopColor="#14181E" stopOpacity="0" />
        </linearGradient>
        <filter id="coil-shadow" x="-20%" y="-20%" width="150%" height="160%">
          <feDropShadow dx="0" dy="6" stdDeviation="4" floodColor="#090D12" floodOpacity="0.34" />
        </filter>
      </defs>

      <g filter="url(#coil-shadow)">
        {/* Subtle chassis jack grommet */}
        <rect
          x="148"
          y="58"
          width="14"
          height="14"
          rx="4"
          fill="#12161B"
          stroke="#2E353F"
          strokeWidth="1"
        />

        {/* Coiled loops rendered sequentially for crisp overlapping 3D rings */}
        {coils.map((c) => (
          <g
            key={c.idx}
            transform={`translate(${c.x.toFixed(1)}, ${c.y.toFixed(1)}) rotate(${c.deg.toFixed(1)})`}
          >
            <ellipse
              cx="0"
              cy="0"
              rx="6.2"
              ry="11.2"
              fill="none"
              stroke="url(#coil-shell)"
              strokeWidth="5.8"
            />
            <ellipse
              cx="-1.1"
              cy="-1.6"
              rx="4.8"
              ry="9.4"
              fill="none"
              stroke="url(#coil-spec)"
              strokeWidth="1.6"
            />
          </g>
        ))}

        {/* Strain-relief boot attaching up into the handset base */}
        <motion.g
          animate={reducedMotion ? undefined : { x: liftX, y: liftY }}
          transition={{ type: 'spring', stiffness: 280, damping: 24 }}
        >
          <rect
            x="106"
            y="-4"
            width="12"
            height="17"
            rx="3.5"
            fill="#1A1F25"
            stroke="#363E49"
            strokeWidth="1"
          />
          <line x1="108" y1="2" x2="116" y2="2" stroke="#0C0F13" strokeWidth="1.2" />
          <line x1="108" y1="6" x2="116" y2="6" stroke="#0C0F13" strokeWidth="1.2" />
          <line x1="108" y1="10" x2="116" y2="10" stroke="#0C0F13" strokeWidth="1.2" />
        </motion.g>
      </g>
    </motion.svg>
  );
}
