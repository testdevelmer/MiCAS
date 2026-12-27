import { BarChart, GaugeChart, LineChart, PieChart } from 'echarts/charts';
import {
  GridComponent,
  LegendComponent,
  MarkLineComponent,
  MarkPointComponent,
  TooltipComponent,
} from 'echarts/components';
import * as echarts from 'echarts/core';
import { CanvasRenderer } from 'echarts/renderers';
import { useEffect, useRef } from 'react';

echarts.use([
  BarChart,
  LineChart,
  PieChart,
  GaugeChart,
  GridComponent,
  TooltipComponent,
  LegendComponent,
  MarkLineComponent,
  MarkPointComponent,
  CanvasRenderer,
]);

export interface EChartClickInfo {
  name?: string;
  seriesName?: string;
  dataIndex?: number;
  value?: unknown;
  data?: unknown;
}

interface EChartPanelProps {
  option: echarts.EChartsCoreOption;
  height?: number | string;
  dark?: boolean;
  label?: string;
  className?: string;
  activeSliceIndex?: number | null;
  onChartClick?: (info: EChartClickInfo) => void;
  onSliceHover?: (dataIndex: number | null) => void;
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

export function EChartPanel({
  option,
  height = 280,
  dark = false,
  label,
  className,
  activeSliceIndex = null,
  onChartClick,
  onSliceHover,
}: EChartPanelProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);
  const clickRef = useRef(onChartClick);
  const hoverRef = useRef(onSliceHover);
  const prevActiveRef = useRef<number | null>(null);

  clickRef.current = onChartClick;
  hoverRef.current = onSliceHover;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const chart = echarts.init(el, undefined, { renderer: 'canvas' });
    chartRef.current = chart;

    const handleClick = (params: unknown) => {
      if (clickRef.current && params && typeof params === 'object') {
        const p = params as EChartClickInfo;
        clickRef.current({
          name: p.name,
          seriesName: p.seriesName,
          dataIndex: p.dataIndex,
          value: p.value,
          data: p.data,
        });
      }
    };

    const handleMouseOver = (params: unknown) => {
      if (hoverRef.current && params && typeof params === 'object') {
        const p = params as { dataIndex?: number };
        if (typeof p.dataIndex === 'number') {
          hoverRef.current(p.dataIndex);
        }
      }
    };

    const handleGlobalOut = () => {
      if (hoverRef.current) {
        hoverRef.current(null);
      }
    };

    chart.on('click', handleClick);
    chart.on('mouseover', handleMouseOver);
    chart.on('globalout', handleGlobalOut);

    const observer = new ResizeObserver(() => {
      chart.resize();
    });
    observer.observe(el);

    return () => {
      observer.disconnect();
      chart.off('click', handleClick);
      chart.off('mouseover', handleMouseOver);
      chart.off('globalout', handleGlobalOut);
      chart.dispose();
      chartRef.current = null;
      prevActiveRef.current = null;
    };
  }, [dark]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const reduced = prefersReducedMotion();
    chart.setOption(
      {
        backgroundColor: 'transparent',
        animation: !reduced,
        animationDuration: reduced ? 0 : 420,
        animationDurationUpdate: reduced ? 0 : 240,
        animationEasing: 'cubicOut',
        ...option,
      },
      true
    );
  }, [option, dark]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    if (prevActiveRef.current !== null && prevActiveRef.current !== activeSliceIndex) {
      chart.dispatchAction({ type: 'downplay', seriesIndex: 0, dataIndex: prevActiveRef.current });
    }
    if (activeSliceIndex !== null && activeSliceIndex >= 0) {
      chart.dispatchAction({ type: 'highlight', seriesIndex: 0, dataIndex: activeSliceIndex });
    }
    prevActiveRef.current = activeSliceIndex;
  }, [activeSliceIndex, dark, option]);

  return (
    <div
      ref={containerRef}
      role={label ? 'img' : undefined}
      aria-label={label}
      className={className}
      style={{
        height,
        width: '100%',
        cursor: onChartClick ? 'pointer' : undefined,
      }}
    />
  );
}
