import { db } from './db.ts';
import type { ReportFilterInput } from './reports.ts';

export interface TrunkInterval {
  callId: number;
  trunk: string;
  start: number;
  end: number;
}

interface LoadInterval {
  start: string;
  end: string;
  calls: number;
  channels: number;
}

export function measureTrunkLoad(intervals: TrunkInterval[], capacity: number | null) {
  const events: Array<{ at: number; interval: TrunkInterval; delta: number }> = [];
  for (const interval of intervals) {
    if (interval.end <= interval.start) continue;
    events.push({ at: interval.start, interval, delta: 1 }, { at: interval.end, interval, delta: -1 });
  }
  events.sort((a, b) => a.at - b.at || a.delta - b.delta);
  const activeCalls = new Map<number, number>();
  const activeChannels = new Map<string, number>();
  let peakCalls = 0;
  let peakChannels = 0;
  let nearCapacitySec = 0;
  const nearThreshold = capacity ? Math.ceil(capacity * 0.8) : null;
  const busiest: LoadInterval[] = [];
  let start = events[0]?.at;
  let last: LoadInterval | undefined;
  function recordInterval(interval: LoadInterval) {
    busiest.push(interval);
    busiest.sort((a, b) => b.channels - a.channels || b.calls - a.calls || a.start.localeCompare(b.start));
    if (busiest.length > 5) busiest.pop();
  }

  for (const { at, interval, delta } of events) {
    if (at > start) {
      const calls = activeCalls.size;
      const channels = activeChannels.size;
      peakCalls = Math.max(peakCalls, calls);
      peakChannels = Math.max(peakChannels, channels);
      if (nearThreshold !== null && channels >= nearThreshold) nearCapacitySec += (at - start) / 1000;
      if (channels > 0) {
        const from = new Date(start).toISOString();
        const end = new Date(at).toISOString();
        if (last?.end === from && last.calls === calls && last.channels === channels) last.end = end;
        else {
          if (last) recordInterval(last);
          last = { start: from, end, calls, channels };
        }
      }
      start = at;
    }
    const count = (activeCalls.get(interval.callId) ?? 0) + delta;
    if (count) activeCalls.set(interval.callId, count);
    else activeCalls.delete(interval.callId);
    const channel = interval.trunk;
    const channelCount = (activeChannels.get(channel) ?? 0) + delta;
    if (channelCount) activeChannels.set(channel, channelCount);
    else activeChannels.delete(channel);
  }
  if (last) recordInterval(last);
  return { peakCalls, peakChannels, nearCapacitySec: capacity ? nearCapacitySec : null, nearThreshold, busiest };
}

// Use one half-open occupancy window for the chart and the parent-call scope.
// A transfer can use several routes, including one different from its billed route.
export function occupiedLegs(filters: ReportFilterInput) {
  const { startDate, endDate, trunkKey, trunkGroupId, trunkIdentifier } = filters;
  const conditions = [
    "cl.record_type = 'call'", "cl.duration_sec > 0", "TRIM(cl.trunk_number) != ''",
    "COALESCE(tg.trunk_type, 'public') != 'private'", "unixepoch(cl.started_at) IS NOT NULL",
  ];
  const params: unknown[] = [];
  if (startDate) {
    conditions.push("unixepoch(cl.started_at, 'subsec') + cl.duration_sec > unixepoch(?)");
    params.push(startDate);
  }
  if (endDate) {
    conditions.push("unixepoch(cl.started_at) < unixepoch(?) + 86400");
    params.push(endDate);
  }
  if (trunkKey) {
    conditions.push("CASE WHEN tg.id IS NULL THEN 'ID:' || UPPER(TRIM(cl.trunk_number)) ELSE 'TG:' || tg.id END = ?");
    params.push(trunkKey.toUpperCase());
  } else {
    if (trunkGroupId) {
      conditions.push('tg.id = ?');
      params.push(trunkGroupId);
    }
    if (trunkIdentifier?.trim()) {
      conditions.push('UPPER(TRIM(cl.trunk_number)) = ?');
      params.push(trunkIdentifier.trim().toUpperCase());
    }
  }
  const fromSql = `FROM call_legs cl
     LEFT JOIN trunks t ON t.id = (
       SELECT tm.id FROM trunks tm WHERE tm.pbx_id = cl.pbx_id
       AND UPPER(TRIM(tm.trunk_identifier)) = UPPER(TRIM(cl.trunk_number))
       ORDER BY tm.id LIMIT 1
     )
     LEFT JOIN trunk_groups tg ON tg.id = t.trunk_group_id`;
  return { fromSql, whereSql: conditions.join(' AND '), params };
}

export function getTrunkConcurrency(filters: ReportFilterInput, where: { whereSql: string; params: unknown[] }) {
  const { startDate, endDate } = filters;
  const legs = occupiedLegs(filters);
  const from = startDate ? Date.parse(startDate) : -Infinity;
  const until = endDate ? Date.parse(endDate) + 86_400_000 : Infinity;
  const rows = db.prepare(
    `SELECT lc.id as callId, cl.pbx_id as pbxId, p.name as pbxName, cl.started_at as startedAt,
            cl.duration_sec as durationSec, UPPER(TRIM(cl.trunk_number)) as trunk,
            tg.id as groupId, tg.name as groupName, tg.channel_count as capacity,
            cl.call_identifier as callIdentifier, cl.transfer_flag as transferFlag,
            cl.calling_party as callingParty, cl.called_party as calledParty, cl.third_party as thirdParty
     ${legs.fromSql}
     JOIN logical_calls lc ON lc.id = cl.logical_call_id
     JOIN pbx_systems p ON p.id = cl.pbx_id
     LEFT JOIN employees emp ON emp.id = lc.employee_id
     WHERE ${legs.whereSql} AND ${where.whereSql}
     ORDER BY cl.started_at, cl.id`
  ).all(...legs.params, ...where.params) as Array<{
    callId: number; pbxId: number; pbxName: string; startedAt: string; durationSec: number;
    trunk: string; groupId: number | null; groupName: string | null; capacity: number | null;
    callIdentifier: string | null; transferFlag: string | null; thirdParty: string | null;
    callingParty: string; calledParty: string;
  }>;
  const groups = new Map<string, { label: string; capacity: number | null; intervals: TrunkInterval[] }>();
  // Legacy MiVB exports can report consecutive transfers on the same trunk in the same
  // clock minute. Link only when the explicitly reported transfer target matches.
  const previousByTrunk = new Map<string, {
    end: number; target: string | null; transfer: boolean; estimatedCallId: number;
  }>();
  for (const row of rows) {
    const route = row.groupId ? `TG:${row.groupId}` : `ID:${row.trunk}`;
    const normalizedStart = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(row.startedAt)
      ? `${row.startedAt.replace(' ', 'T')}Z`
      : row.startedAt;
    const starting = Date.parse(normalizedStart);
    if (!Number.isFinite(starting)) continue;
    const start = Math.max(from, starting);
    const end = Math.min(until, starting + row.durationSec * 1000);
    if (!(start < end)) continue;
    const key = `${row.pbxId}:${route}`;
    let group = groups.get(key);
    if (!group) {
      group = { label: `${row.pbxName} · ${row.groupName ?? row.trunk}`, capacity: row.capacity || null, intervals: [] };
      groups.set(key, group);
    }
    const trunk = `${row.pbxId}:${row.trunk}`;
    const previous = previousByTrunk.get(trunk);
    const tolerance = /[T ]\d{2}:\d{2}:00/.test(row.startedAt) ? 60_000 : 0;
    const targetMatches = previous?.target && [row.callingParty, row.calledParty].includes(previous.target);
    const callId = !row.callIdentifier && previous?.transfer && targetMatches && starting <= previous.end + tolerance
      ? previous.estimatedCallId : row.callId;
    previousByTrunk.set(trunk, {
      end: starting + row.durationSec * 1000, target: row.thirdParty,
      transfer: !row.callIdentifier && /^[TX]$/i.test(row.transferFlag ?? ''),
      estimatedCallId: callId,
    });
    group.intervals.push({ callId, trunk, start, end });
  }
  return Array.from(groups, ([key, group]) => ({
    key, trunk: group.label, capacity: group.capacity, ...measureTrunkLoad(group.intervals, group.capacity),
  })).sort((a, b) => b.peakCalls - a.peakCalls || a.trunk.localeCompare(b.trunk));
}
