import { useMemo, useState } from 'react';
import { EChartPanel } from '../EChartPanel.tsx';
import { getChartTheme, rgbaFromHex, type ChartThemeTokens } from '../../lib/chart-theme.ts';
import type { UiThemeSettings } from '../../types/smdr.ts';

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

export interface SparkPoint {
  label: string;
  value: number;
}

export function InteractiveSparkline({
  points,
  color,
  dark,
  height = 46,
  formatValue = (v) => v.toLocaleString(),
  label,
}: {
  points: SparkPoint[];
  color: string;
  dark: boolean;
  height?: number;
  formatValue?: (v: number) => string;
  label?: string;
}) {
  const theme = useMemo(() => getChartTheme(dark), [dark]);

  const option = useMemo(() => {
    const safePoints = points.length === 1 ? [points[0], points[0]] : points;
    return {
      tooltip: {
        ...theme.tooltip,
        trigger: 'axis',
        confine: true,
        padding: [6, 9],
        axisPointer: {
          type: 'line',
          lineStyle: { color: rgbaFromHex(color, 0.45), width: 1, type: 'dashed' },
        },
        formatter: (params: unknown) => {
          const item = Array.isArray(params) ? params[0] : params;
          if (!item || typeof item !== 'object') return '';
          const p = item as { axisValueLabel?: string; value?: number };
          const val = typeof p.value === 'number' ? p.value : Number(p.value ?? 0);
          return `<div style="font-size:11px;line-height:1.4">
            <div style="color:${theme.muted}">${escapeHtml(String(p.axisValueLabel ?? ''))}</div>
            <div style="font-family:'JetBrains Mono',monospace;font-weight:700;color:${theme.ink}">${escapeHtml(formatValue(val))}</div>
          </div>`;
        },
      },
      grid: { top: 5, right: 3, bottom: 3, left: 3 },
      xAxis: {
        type: 'category',
        boundaryGap: false,
        show: false,
        data: safePoints.map((pt) => pt.label),
      },
      yAxis: {
        type: 'value',
        show: false,
        min: (value: { min: number }) =>
          value.min < 0 ? value.min * 1.15 : value.min > 0 ? Math.max(0, value.min * 0.85) : 0,
        max: (value: { max: number }) => (value.max <= 0 ? 1 : value.max * 1.08),
      },
      series: [
        {
          type: 'line',
          smooth: 0.38,
          showSymbol: false,
          symbol: 'circle',
          symbolSize: 6,
          lineStyle: { width: 2, color },
          itemStyle: { color, borderWidth: 2, borderColor: theme.cardBg },
          areaStyle: {
            color: {
              type: 'linear',
              x: 0,
              y: 0,
              x2: 0,
              y2: 1,
              colorStops: [
                { offset: 0, color: rgbaFromHex(color, dark ? 0.34 : 0.24) },
                { offset: 1, color: rgbaFromHex(color, 0.01) },
              ],
            },
          },
          data: safePoints.map((pt) => pt.value),
        },
      ],
    };
  }, [points, color, dark, theme, formatValue]);

  if (!points.length) {
    return <div style={{ height: `${height}px` }} aria-hidden="true" />;
  }

  return <EChartPanel option={option} height={height} dark={dark} label={label} />;
}

export interface DonutSliceItem {
  id: string;
  label: string;
  value: number;
  color: string;
  disabled?: boolean;
  formattedValue?: string;
}

export function SegmentedDonutBreakdown({
  items,
  totalLabel,
  totalDisplay,
  dark,
  accentHue = 'burgundy',
  chartHeight = 168,
  formatItemValue = (v) => v.toLocaleString(),
  onSelect,
  ariaLabel,
}: {
  items: DonutSliceItem[];
  totalLabel: string;
  totalDisplay: string;
  dark: boolean;
  accentHue?: UiThemeSettings['accentHue'];
  chartHeight?: number;
  formatItemValue?: (v: number) => string;
  onSelect?: (item: DonutSliceItem) => void;
  ariaLabel: string;
}) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const theme = useMemo(() => getChartTheme(dark, accentHue), [dark, accentHue]);

  const activeItems = useMemo(() => items.filter((item) => item.value > 0), [items]);
  const totalSum = useMemo(() => activeItems.reduce((sum, item) => sum + item.value, 0), [activeItems]);

  const hoveredItem = hoveredIdx !== null ? activeItems[hoveredIdx] ?? null : null;
  const centerValue = hoveredItem
    ? hoveredItem.formattedValue ?? formatItemValue(hoveredItem.value)
    : totalDisplay;
  const centerSubtitle = hoveredItem
    ? `${hoveredItem.label} · ${totalSum > 0 ? Math.round((hoveredItem.value * 100) / totalSum) : 0}%`
    : totalLabel;

  const option = useMemo(() => {
    return {
      color: activeItems.map((i) => i.color),
      tooltip: {
        ...theme.tooltip,
        trigger: 'item',
        confine: true,
        formatter: (params: unknown) => {
          const p = params as { name?: string; value?: number; percent?: number; color?: string };
          const val = typeof p.value === 'number' ? p.value : Number(p.value ?? 0);
          return `<div style="display:flex;align-items:center;gap:8px;font-size:12px">
            <span style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${escapeHtml(String(p.color ?? theme.accent))}"></span>
            <div>
              <div style="font-weight:600;color:${theme.ink}">${escapeHtml(String(p.name ?? ''))}</div>
              <div style="font-family:'JetBrains Mono',monospace;color:${theme.muted}">
                ${escapeHtml(formatItemValue(val))} <strong style="color:${theme.ink}">(${Math.round(p.percent ?? 0)}%)</strong>
              </div>
            </div>
          </div>`;
        },
      },
      series: [
        {
          type: 'pie',
          radius: ['65%', '86%'],
          center: ['50%', '50%'],
          startAngle: 90,
          padAngle: activeItems.length > 1 ? 3 : 0,
          avoidLabelOverlap: false,
          label: { show: false },
          itemStyle: {
            borderRadius: 6,
            borderWidth: 0,
          },
          emphasis: {
            scale: true,
            scaleSize: 5,
            itemStyle: {
              shadowBlur: 14,
              shadowColor: dark ? 'rgba(0,0,0,0.55)' : 'rgba(15,23,42,0.16)',
            },
          },
          data: activeItems.map((item) => ({
            name: item.label,
            value: item.value,
            itemStyle: { color: item.color },
          })),
        },
      ],
    };
  }, [activeItems, theme, dark, formatItemValue]);

  return (
    <div className="dash-donut-split">
      <div className="dash-donut-canvas">
        {activeItems.length > 0 ? (
          <EChartPanel
            option={option}
            height={chartHeight}
            dark={dark}
            label={ariaLabel}
            activeSliceIndex={hoveredIdx}
            onSliceHover={setHoveredIdx}
            onChartClick={(info) => {
              if (!onSelect || typeof info.dataIndex !== 'number') return;
              const slice = activeItems[info.dataIndex];
              if (slice && !slice.disabled) onSelect(slice);
            }}
          />
        ) : (
          <div className="dash-donut-empty-ring" aria-hidden="true" />
        )}
        <div className="dash-donut-center">
          <strong>{centerValue}</strong>
          <span className="truncate max-w-[104px]">{centerSubtitle}</span>
        </div>
      </div>

      <div className="dash-donut-legend" role="list">
        {items.map((item) => {
          const activeIndex = activeItems.findIndex((a) => a.id === item.id);
          const pct = totalSum > 0 ? Math.round((item.value * 100) / totalSum) : 0;
          const isHighlighted = hoveredIdx !== null && hoveredIdx === activeIndex;
          const isDimmed = hoveredIdx !== null && hoveredIdx !== activeIndex;
          return (
            <button
              key={item.id}
              type="button"
              disabled={item.disabled || (!onSelect && item.value === 0)}
              data-highlighted={isHighlighted ? 'true' : undefined}
              data-dimmed={isDimmed ? 'true' : undefined}
              onMouseEnter={() => {
                if (activeIndex >= 0) setHoveredIdx(activeIndex);
              }}
              onMouseLeave={() => setHoveredIdx(null)}
              onClick={() => {
                if (onSelect && !item.disabled) onSelect(item);
              }}
              className="dash-donut-row"
            >
              <span className="dash-donut-row-label">
                <i style={{ background: item.color }} />
                <span className="truncate">{item.label}</span>
              </span>
              <span className="dash-donut-row-val">
                <strong>{item.formattedValue ?? formatItemValue(item.value)}</strong>
                <small>{pct}%</small>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function TelemetryGauge({
  value,
  label,
  statusColor,
  dark,
  accentHue = 'burgundy',
  height = 172,
  ariaLabel,
}: {
  value: number;
  label: string;
  statusColor?: string;
  dark: boolean;
  accentHue?: UiThemeSettings['accentHue'];
  height?: number;
  ariaLabel: string;
}) {
  const theme = useMemo(() => getChartTheme(dark, accentHue), [dark, accentHue]);
  const clamped = Math.max(0, Math.min(100, Math.round(value * 10) / 10));
  const arcColor =
    statusColor ??
    (clamped >= 85 ? theme.good : clamped >= 60 ? theme.warn : theme.danger);

  const option = useMemo(() => {
    return {
      series: [
        {
          type: 'gauge',
          startAngle: 205,
          endAngle: -25,
          min: 0,
          max: 100,
          radius: '94%',
          center: ['50%', '60%'],
          splitNumber: 4,
          progress: {
            show: true,
            roundCap: true,
            width: 11,
            itemStyle: {
              color: {
                type: 'linear',
                x: 0,
                y: 0,
                x2: 1,
                y2: 0,
                colorStops: [
                  { offset: 0, color: rgbaFromHex(arcColor, 0.72) },
                  { offset: 1, color: arcColor },
                ],
              },
              shadowBlur: dark ? 14 : 6,
              shadowColor: rgbaFromHex(arcColor, 0.35),
            },
          },
          axisLine: {
            roundCap: true,
            lineStyle: {
              width: 11,
              color: [[1, theme.trackBg]],
            },
          },
          pointer: {
            show: true,
            length: '48%',
            width: 3,
            offsetCenter: [0, '-8%'],
            itemStyle: {
              color: theme.ink,
            },
          },
          anchor: {
            show: true,
            showAbove: true,
            size: 8,
            itemStyle: {
              borderWidth: 2,
              borderColor: arcColor,
              color: theme.cardBg,
            },
          },
          axisTick: {
            distance: -19,
            length: 4,
            splitNumber: 5,
            lineStyle: { color: theme.axisLine, width: 1 },
          },
          splitLine: {
            distance: -21,
            length: 7,
            lineStyle: { color: theme.axisLabel, width: 1.5 },
          },
          axisLabel: { show: false },
          title: {
            show: true,
            offsetCenter: [0, '42%'],
            color: theme.muted,
            fontSize: 11,
            fontWeight: 500,
          },
          detail: {
            valueAnimation: true,
            offsetCenter: [0, '18%'],
            fontSize: 23,
            fontWeight: 750,
            fontFamily: '"Plus Jakarta Sans", sans-serif',
            color: theme.ink,
            formatter: (val: number) => `${Number.isFinite(val) ? Math.round(val) : 0}%`,
          },
          data: [{ value: clamped, name: label }],
        },
      ],
    };
  }, [clamped, label, arcColor, dark, theme]);

  return <EChartPanel option={option} height={height} dark={dark} label={ariaLabel} />;
}

export interface HorizontalBarItem {
  id: string;
  label: string;
  value: number;
  secondary?: string;
  color?: string;
}

export function HorizontalAttributionChart({
  items,
  dark,
  accentHue = 'burgundy',
  height = 246,
  formatValue = (v) => v.toLocaleString(),
  targetValue,
  targetLabel = 'Avg',
  onSelect,
  ariaLabel,
}: {
  items: HorizontalBarItem[];
  dark: boolean;
  accentHue?: UiThemeSettings['accentHue'];
  height?: number;
  formatValue?: (v: number) => string;
  targetValue?: number;
  targetLabel?: string;
  onSelect?: (item: HorizontalBarItem) => void;
  ariaLabel: string;
}) {
  const theme = useMemo(() => getChartTheme(dark, accentHue), [dark, accentHue]);

  const option = useMemo(() => {
    const visible = items.slice(0, 7).reverse();
    const maxVal = Math.max(1, targetValue ?? 0, ...visible.map((i) => i.value));

    return {
      tooltip: {
        ...theme.tooltip,
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        confine: true,
        formatter: (params: unknown) => {
          const item = Array.isArray(params) ? params[0] : params;
          if (!item || typeof item !== 'object') return '';
          const p = item as { dataIndex?: number };
          const row = typeof p.dataIndex === 'number' ? visible[p.dataIndex] : null;
          if (!row) return '';
          return `<div style="font-size:12px;line-height:1.45">
            <div style="font-weight:650;color:${theme.ink}">${escapeHtml(row.label)}</div>
            <div style="font-family:'JetBrains Mono',monospace;font-weight:700;color:${row.color ?? theme.accent}">
              ${escapeHtml(formatValue(row.value))}
            </div>
            ${row.secondary ? `<div style="color:${theme.muted};font-size:11px">${escapeHtml(row.secondary)}</div>` : ''}
          </div>`;
        },
      },
      grid: { top: targetValue ? 20 : 8, right: 86, bottom: 8, left: 6, containLabel: true },
      xAxis: {
        type: 'value',
        max: Math.ceil(maxVal * 1.12),
        show: false,
      },
      yAxis: {
        type: 'category',
        data: visible.map((i) => i.label),
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: {
          color: theme.ink,
          fontSize: 11.5,
          fontWeight: 500,
          width: 110,
          overflow: 'truncate',
        },
      },
      series: [
        {
          type: 'bar',
          barWidth: 11,
          showBackground: true,
          backgroundStyle: {
            color: theme.trackBg,
            borderRadius: 6,
          },
          label: {
            show: true,
            position: 'right',
            distance: 8,
            color: theme.ink,
            fontFamily: '"JetBrains Mono", monospace',
            fontSize: 11,
            fontWeight: 600,
            formatter: (params: unknown) => {
              const p = params as { value?: number };
              const val = typeof p.value === 'number' ? p.value : Number(p.value ?? 0);
              return formatValue(val);
            },
          },
          data: visible.map((item, idx) => {
            const barColor = item.color ?? theme.series[idx % theme.series.length];
            return {
              value: item.value,
              itemStyle: {
                borderRadius: [0, 6, 6, 0],
                color: {
                  type: 'linear',
                  x: 0,
                  y: 0,
                  x2: 1,
                  y2: 0,
                  colorStops: [
                    { offset: 0, color: rgbaFromHex(barColor, 0.72) },
                    { offset: 1, color: barColor },
                  ],
                },
              },
            };
          }),
          ...(targetValue && targetValue > 0
            ? {
                markLine: {
                  symbol: 'none',
                  silent: true,
                  lineStyle: { color: theme.muted, type: 'dashed', width: 1.2 },
                  label: {
                    show: true,
                    position: 'insideEndTop',
                    formatter: `${targetLabel} ${formatValue(targetValue)}`,
                    color: theme.muted,
                    fontSize: 10,
                    fontFamily: '"JetBrains Mono", monospace',
                  },
                  data: [{ xAxis: targetValue }],
                },
              }
            : {}),
        },
      ],
    };
  }, [items, theme, formatValue, targetValue, targetLabel]);

  const visible = useMemo(() => items.slice(0, 7).reverse(), [items]);

  return (
    <EChartPanel
      option={option}
      height={height}
      dark={dark}
      label={ariaLabel}
      onChartClick={(info) => {
        if (!onSelect || typeof info.dataIndex !== 'number') return;
        const row = visible[info.dataIndex];
        if (row) onSelect(row);
      }}
    />
  );
}

export function buildTrendOverlaySeries(values: number[]): number[] {
  // Smooth 3-point centered/trailing rolling average for benchmark overlay line
  return values.map((_, idx) => {
    const start = Math.max(0, idx - 2);
    const slice = values.slice(start, idx + 1);
    const avg = slice.reduce((a, b) => a + b, 0) / slice.length;
    return Math.round(avg * 10) / 10;
  });
}

export function formatChartTooltipHtml(
  theme: ChartThemeTokens,
  title: string,
  rows: Array<{ name: string; value: string; color: string }>
): string {
  const rowHtml = rows
    .map(
      (r) => `<div style="display:flex;align-items:center;justify-content:space-between;gap:14px;margin-top:3px">
        <span style="display:inline-flex;align-items:center;gap:6px;color:${theme.muted}">
          <span style="width:7px;height:7px;border-radius:2px;background:${escapeHtml(r.color)}"></span>
          ${escapeHtml(r.name)}
        </span>
        <strong style="font-family:'JetBrains Mono',monospace;color:${theme.ink}">${escapeHtml(r.value)}</strong>
      </div>`
    )
    .join('');

  return `<div style="font-size:12px;min-width:150px">
    <div style="font-weight:700;color:${theme.ink};margin-bottom:4px;border-bottom:1px solid ${theme.axisLine};padding-bottom:4px">${escapeHtml(title)}</div>
    ${rowHtml}
  </div>`;
}
