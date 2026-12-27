import { describe, expect, it } from 'vitest';
import { getCollectorGuidance } from '../src/components/SmdrLiveVerification.tsx';
import { parseServerUtcDate } from '../src/lib/date.ts';
import type { SmdrLiveController } from '../src/types/smdr.ts';

function makeController(overrides: Partial<SmdrLiveController> = {}): SmdrLiveController {
  return {
    id: 1,
    name: 'Main MiVB',
    status: 'connected',
    collection_enabled: 1,
    parser_profile: 'MITEL_MIVB_EXT_140',
    last_connected_at: '2026-12-26T10:00:00.000Z',
    last_tcp_record_at: '2026-12-26 10:05:00',
    ...overrides,
  };
}

describe('Audit Pass 33 regressions', () => {
  it('parseServerUtcDate interprets naive SQLite UTC strings as UTC regardless of host timezone', () => {
    const naive = parseServerUtcDate('2026-12-26 10:05:00');
    const isoUtc = parseServerUtcDate('2026-12-26T10:05:00.000Z');
    expect(naive).not.toBeNull();
    expect(isoUtc).not.toBeNull();
    expect(naive!.toISOString()).toBe('2026-12-26T10:05:00.000Z');
    expect(naive!.getTime()).toBe(isoUtc!.getTime());
    expect(parseServerUtcDate('not-a-timestamp')).toBeNull();
  });

  it('getCollectorGuidance compares naive SQLite record timestamps and ISO connection timestamps in UTC', () => {
    const activeAfterConnect = getCollectorGuidance(
      makeController({
        last_connected_at: '2026-12-26T10:00:00.000Z',
        last_tcp_record_at: '2026-12-26 10:05:00',
      }),
    );
    expect(activeAfterConnect).toContain('If a completed call is missing');

    const staleBeforeConnect = getCollectorGuidance(
      makeController({
        last_connected_at: '2026-12-26T10:00:00.000Z',
        last_tcp_record_at: '2026-12-26 09:59:59',
      }),
    );
    expect(staleBeforeConnect).toContain('Waiting for a record on this connection');

    const invalidRecordTs = getCollectorGuidance(
      makeController({
        last_connected_at: '2026-12-26T10:00:00.000Z',
        last_tcp_record_at: 'invalid-date',
      }),
    );
    expect(invalidRecordTs).toContain('Waiting for a record on this connection');
  });
});
