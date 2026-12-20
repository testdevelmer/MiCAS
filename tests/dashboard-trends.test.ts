import { describe, expect, it } from 'vitest';
import { getDashboardTrend } from '../src/lib/dashboard-trends.ts';

describe('dashboard calendar trends', () => {
  const day = {
    calls: 3, totalDurationSec: 120, outbound: 2, inbound: 1, internal: 0, noAnswerCalls: 1, baseCostCentavos: 500, chargeCentavos: 600,
  };
  const range = { startDate: null, endDate: null };

  it('includes the oldest calls and sums monthly traffic and cost over long histories', () => {
    const result = getDashboardTrend({
      range,
      byHour: [],
      byDay: [
        { date: '2024-03-01', ...day },
        { date: '2024-03-03', ...day },
        { date: '2026-12-10', ...day },
      ],
    }, 'day');

    expect(result.interval).toBe('month');
    expect(result.points[0]).toMatchObject({
      label: '2024-03', calls: 6, totalDurationSec: 240, outbound: 4, inbound: 2, noAnswerCalls: 2, baseCostCentavos: 1000, charge: 1200,
    });
    expect(result.points[1]).toMatchObject({ label: '2024-04', calls: 0, totalDurationSec: 0, charge: 0 });
    expect(result.points.at(-1)).toMatchObject({ label: '2026-12', calls: 3, charge: 600 });
    expect(result.points.reduce((sum, point) => sum + point.calls, 0)).toBe(9);
  });

  it('retains daily resolution and fills the selected short range', () => {
    const result = getDashboardTrend({
      range: { startDate: '2026-12-09', endDate: '2026-12-11' },
      byHour: [],
      byDay: [{ date: '2026-12-10', ...day }],
    }, 'day');
    expect(result.interval).toBe('day');
    expect(result.points.map(({ label, calls }) => [label, calls])).toEqual([
      ['2026-12-09', 0], ['2026-12-10', 3], ['2026-12-11', 0],
    ]);
  });
});
