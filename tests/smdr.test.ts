import { buildSampleCallSet } from '../src/server/smdr/simulator.ts';
import { describe, expect, it } from 'vitest';
import { MIVB_SMDR_GOLDEN_RULES } from '../src/lib/mivbGuidelines.ts';
import { classifyCallLeg, classifyPhilippineNumber, DEFAULT_PH_AREA_CODES } from '../src/server/smdr/classifier.ts';
import { cleanTelnetAndLineEndings, parseSmdrRecord } from '../src/server/smdr/parser.ts';
import { encodeFixedWidthRecord, SMDR_PROFILES } from '../src/server/smdr/profiles.ts';
import { calculateChargeFromRule, rateClassifiedCall } from '../src/server/smdr/rating.ts';
import { parseMoneyToCentavos } from '../src/server/carrier-reconciliation.ts';
import { parseDelimitedRows } from '../src/server/delimited.ts';
import { getCompiledSafeRegex } from '../src/server/regex-safety.ts';
import { measureTrunkLoad } from '../src/server/trunk-concurrency.ts';

describe('Fixed-Width SMDR Parser Engine (All 8 MiVB Formats)', () => {
  it('assigns distinct identifiers to independently emitted simulator legs', () => {
    const now = new Date('2026-12-05T15:00:00Z');
    const identifiers = [...buildSampleCallSet(now), ...buildSampleCallSet(now)]
      .map(({ raw, profile }) => parseSmdrRecord(raw, profile, now).callIdentifier)
      .filter(Boolean);
    expect(identifiers).toHaveLength(12);
    expect(new Set(identifiers).size).toBe(identifiers.length);
  });

  it('parses all 8 documented MiVB fixed-width lengths accurately without splitting whitespace', () => {
    const profileCodes = Object.keys(SMDR_PROFILES);
    expect(new Set(profileCodes.map((code) => SMDR_PROFILES[code].recordLength)).size).toBe(8);

    for (const code of profileCodes) {
      const profile = SMDR_PROFILES[code];
      const isLevel1Or2 = code === 'level1_169' || code === 'level2_207' || code === 'mivb_level2_207';
      const raw = encodeFixedWidthRecord(code, {
        long_call_flag: ' ',
        date: '12/05',
        start_time: isLevel1Or2 ? '14:22:05' : '14:22',
        duration: '00:04:12',
        calling_party: '2001',
        time_to_answer: '003',
        called_party: 'T001',
        completion_status: 'A',
        dialed_digits: '09175550199',
        system_id: '001',
        call_identifier: 'A0001001',
      });
      expect(raw.length).toBe(profile.recordLength);

      const parsed = parseSmdrRecord(raw, code, new Date('2026-12-05T15:00:00Z'));
      expect(parsed.ok).toBe(true);
      expect(parsed.profileCode).toBe(code);
      expect(parsed.callingParty).toBe('2001');
      expect(parsed.calledParty).toBe('T001');
      expect(parsed.dialedDigits).toBe('09175550199');
      expect(parsed.durationSec).toBe(252);
    }
  });

  it('decodes native 90-byte MiVB records using the documented clock, trunk, and transfer columns', () => {
    const columns = Array<string>(90).fill(' ');
    const fields: Array<[number, string]> = [
      [2, '12/05'], [8, '02:22P'], [15, '00:04:12'], [24, '2001'],
      [34, '09175550199'], [60, 'A'], [62, 'T001'], [66, 'T'],
      [68, '2012'], [73, '7890'], [86, '001'],
    ];
    for (const [column, value] of fields) columns.splice(column - 1, value.length, ...value);
    const raw = columns.join('');
    const receivedAt = new Date('2026-12-05T15:00:00Z');

    for (const [record, configured] of [[raw, 'auto'], [raw.trimEnd(), 'standard_90']]) {
      expect(parseSmdrRecord(record, configured, receivedAt)).toMatchObject({
        ok: true,
        profileCode: 'mivb_standard_90',
        startedAtIso: '2026-12-05T14:22:00.000Z',
        durationSec: 252,
        callingParty: '2001',
        calledParty: 'T001',
        dialedDigits: '09175550199',
        trunkNumber: 'T001',
        transferFlag: 'T',
        thirdParty: '2012',
        accountCode: '7890',
        systemId: '001',
      });
    }
    columns.splice(16, 1, '-');
    expect(parseSmdrRecord(columns.join(''), 'auto', receivedAt)).toMatchObject({
      ok: false, profileCode: 'mivb_standard_90', errorCode: 'INVALID_DURATION',
    });
  });

  it('decodes live 207-char MiVB Extended Level 2 internal and outbound captures including trimmed lines and mismatched controller defaults', () => {
    const liveInternalRaw =
      ' 12/14 16:53:02  0000:02:47 1001    0004 3400                      I 3400                                  001'.padEnd(
        207,
        ' '
      );
    expect(liveInternalRaw.length).toBe(207);

    const receivedAt = new Date('2026-12-14T09:00:00Z');
    for (const [record, configured] of [
      [liveInternalRaw, 'auto'],
      [liveInternalRaw, 'mivb_standard_90'],
      [liveInternalRaw, 'level2_207'],
      [liveInternalRaw, 'mivb_level2_207'],
      [liveInternalRaw.trimEnd(), 'auto'],
      [liveInternalRaw.trimEnd(), 'mivb_standard_90'],
    ]) {
      const parsed = parseSmdrRecord(record, configured, receivedAt);
      expect(parsed).toMatchObject({
        ok: true,
        profileCode: 'mivb_level2_207',
        startedAtIso: '2026-12-14T16:53:02.000Z',
        durationSec: 167,
        callingParty: '1001',
        timeToAnswerSec: 4,
        dialedDigits: '3400',
        completionStatus: 'I',
        calledParty: '3400',
        systemId: '001',
      });
    }

    const classified = classifyCallLeg({
      callingParty: '1001',
      calledParty: '3400',
      dialedDigits: '3400',
      ani: null,
      completionStatus: 'I',
      durationSec: 167,
      homeAreaCode: '02',
      trunkAccessCode: '9',
      digitInputMode: 'smdr',
      areaCodes: DEFAULT_PH_AREA_CODES,
    });
    expect(classified).toMatchObject({
      direction: 'INTERNAL',
      destinationType: 'INTERNAL',
      outcome: 'ANSWERED',
    });

    const nativeOutbound = encodeFixedWidthRecord('mivb_level2_207', {
      long_call_flag: ' ',
      date: '12/14',
      start_time: '04:53:02P',
      duration: '0000:05:15',
      calling_party: '1001',
      time_to_answer: '0003',
      dialed_digits: '09175550199',
      completion_status: 'A',
      called_party: 'T001',
      transfer_flag: 'T',
      third_party: '1002',
      account_code: '4455',
      system_id: '001',
      ani: '0288101001',
      dnis: '88102000',
      call_identifier: 'A0010042',
      call_sequence_id: '1',
      associated_call_id: 'A0010041',
      calling_location: 'QC-1',
      called_location: 'PSTN',
    });
    expect(parseSmdrRecord(nativeOutbound, 'auto', receivedAt)).toMatchObject({
      ok: true,
      profileCode: 'mivb_level2_207',
      startedAtIso: '2026-12-14T16:53:02.000Z',
      durationSec: 315,
      callingParty: '1001',
      calledParty: 'T001',
      trunkNumber: 'T001',
      dialedDigits: '09175550199',
      transferFlag: 'T',
      thirdParty: '1002',
      accountCode: '4455',
      systemId: '001',
      ani: '0288101001',
      dnis: '88102000',
      callIdentifier: 'A0010042',
      callSequenceId: '1',
      associatedCallId: 'A0010041',
      callingLocation: 'QC-1',
      calledLocation: 'PSTN',
    });

    const corruptDuration = liveInternalRaw.slice(0, 17) + '0000:--:47' + liveInternalRaw.slice(27);
    expect(parseSmdrRecord(corruptDuration, 'auto', receivedAt)).toMatchObject({
      ok: false,
      profileCode: 'mivb_level2_207',
      errorCode: 'INVALID_DURATION',
    });

    const trimmedCorrupt = corruptDuration.trimEnd();
    expect(parseSmdrRecord(trimmedCorrupt, 'auto', receivedAt)).toMatchObject({
      ok: false,
      profileCode: 'mivb_level2_207',
      errorCode: 'INVALID_DURATION',
    });
  });

  it('parses and classifies all 6 real captured MiVB internal, inbound, and outbound SMDR records', () => {
    const receivedAt = new Date('2026-02-04T14:00:00Z');
    const liveSamples = [
      {
        name: 'Internal call with % long-call flag',
        raw: '%02/04 13:13:16  0000:16:38 7411    0003 7406                      I 7406                                  010',
        expectedParse: {
          callingParty: '7411',
          calledParty: '7406',
          dialedDigits: '7406',
          durationSec: 998,
          timeToAnswerSec: 3,
          longCallFlag: true,
          completionStatus: 'I',
          systemId: '010',
        },
        expectedClass: {
          direction: 'INTERNAL',
          destinationType: 'INTERNAL',
          outcome: 'ANSWERED',
          normalizedDigits: '7406',
        },
      },
      {
        name: 'Inbound mobile call (09151058860 -> 4216 across T1 -> T3 with blank completion)',
        raw: ' 02/04 13:26:52  0000:04:12 T1      0001 09151058860 4216            T3                                    010   09151058860          4216               K0100293 A',
        expectedParse: {
          callingParty: 'T1',
          calledParty: 'T3',
          dialedDigits: '09151058860 4216',
          ani: '09151058860',
          dnis: '4216',
          durationSec: 252,
          timeToAnswerSec: 1,
          completionStatus: 'A',
          callIdentifier: 'K0100293',
          callSequenceId: 'A',
          systemId: '010',
        },
        expectedClass: {
          direction: 'INBOUND',
          destinationType: 'MOBILE',
          outcome: 'ANSWERED',
          normalizedDigits: '09151058860',
        },
      },
      {
        name: 'Outbound local call #1 (8602 -> T1 with 8602 89817000)',
        raw: ' 02/04 13:26:19  0000:03:12 8602         8602 89817000             A T1                                    010   108602                                  I0104333 A ',
        expectedParse: {
          callingParty: '8602',
          calledParty: 'T1',
          dialedDigits: '8602 89817000',
          ani: '108602',
          durationSec: 192,
          completionStatus: 'A',
          callIdentifier: 'I0104333',
          callSequenceId: 'A',
          systemId: '010',
        },
        expectedClass: {
          direction: 'OUTBOUND',
          destinationType: 'LOCAL',
          outcome: 'ANSWERED',
          normalizedDigits: '89817000',
        },
      },
      {
        name: 'Outbound local call #2 (5520 -> T1 with 5520 88027001)',
        raw: ' 02/04 13:23:55  0000:00:09 5520         5520 88027001             A T1                                    010   105520                                  I0104123 A',
        expectedParse: {
          callingParty: '5520',
          calledParty: 'T1',
          dialedDigits: '5520 88027001',
          ani: '105520',
          durationSec: 9,
          completionStatus: 'A',
          callIdentifier: 'I0104123',
          callSequenceId: 'A',
          systemId: '010',
        },
        expectedClass: {
          direction: 'OUTBOUND',
          destinationType: 'LOCAL',
          outcome: 'ANSWERED',
          normalizedDigits: '88027001',
        },
      },
      {
        name: 'Inbound local call (0287141420 -> 4216 across T1 -> T3, blank DNIS column)',
        raw: ' 02/04 13:19:58  0000:03:33 T1           0287141420 4216           A T3                                    010   0287141420                              G0104351 B',
        expectedParse: {
          callingParty: 'T1',
          calledParty: 'T3',
          dialedDigits: '0287141420 4216',
          ani: '0287141420',
          dnis: null,
          durationSec: 213,
          completionStatus: 'A',
          callIdentifier: 'G0104351',
          callSequenceId: 'B',
          systemId: '010',
        },
        expectedClass: {
          direction: 'INBOUND',
          destinationType: 'LOCAL',
          outcome: 'ANSWERED',
          normalizedDigits: '0287141420',
        },
      },
      {
        name: 'Outbound mobile call (8012 -> T3 with 8012 09551932863)',
        raw: ' 02/04 13:26:26  0000:00:02 8012         8012 09551932863          A T3                                    010   108012                                  M0100278 A',
        expectedParse: {
          callingParty: '8012',
          calledParty: 'T3',
          dialedDigits: '8012 09551932863',
          ani: '108012',
          durationSec: 2,
          completionStatus: 'A',
          callIdentifier: 'M0100278',
          callSequenceId: 'A',
          systemId: '010',
        },
        expectedClass: {
          direction: 'OUTBOUND',
          destinationType: 'MOBILE',
          outcome: 'ANSWERED',
          normalizedDigits: '09551932863',
        },
      },
    ];

    for (const sample of liveSamples) {
      for (const variant of [sample.raw, sample.raw.padEnd(207, ' ')]) {
        const parsed = parseSmdrRecord(variant, 'auto', receivedAt);
        expect(parsed.ok, `${sample.name} (len=${variant.length})`).toBe(true);
        expect(parsed.profileCode, sample.name).toBe('mivb_level2_207');
        expect(parsed).toMatchObject(sample.expectedParse);

        const classified = classifyCallLeg({
          callingParty: parsed.callingParty!,
          calledParty: parsed.calledParty!,
          dialedDigits: parsed.dialedDigits ?? null,
          ani: parsed.ani ?? null,
          dnis: parsed.dnis ?? null,
          completionStatus: parsed.completionStatus!,
          durationSec: parsed.durationSec ?? 0,
          homeAreaCode: '02',
          trunkAccessCode: '9',
          digitInputMode: 'smdr',
          areaCodes: DEFAULT_PH_AREA_CODES,
        });
        expect(classified, sample.name).toMatchObject(sample.expectedClass);
      }
    }

    // Tandem trunk-to-trunk transit calls without inbound caller/DID signature still classify as TRANSIT
    const transit = classifyCallLeg({
      callingParty: 'T001',
      calledParty: 'T002',
      dialedDigits: '0321234567',
      ani: '2001',
      dnis: null,
      completionStatus: 'A',
      durationSec: 90,
      homeAreaCode: '02',
      trunkAccessCode: '9',
      digitInputMode: 'smdr',
      areaCodes: DEFAULT_PH_AREA_CODES,
    });
    expect(transit.direction).toBe('TRANSIT');
    expect(transit.destinationType).toBe('TRANSIT');
  });

  it('strips Telnet IAC bytes (RFC 854) and handles Dec/Jan year rollover', () => {
    const raw = encodeFixedWidthRecord('level2_207', {
      date: '12/31',
      start_time: '23:55:10',
      duration: '00:02:00',
      calling_party: '2002',
      called_party: '2006',
      completion_status: 'A',
    });
    const withTelnet = '\xff\xfb\x01' + raw + '\r\n';
    expect(cleanTelnetAndLineEndings(withTelnet).length).toBe(207);

    const parsed = parseSmdrRecord(withTelnet, 'level2_207', new Date('2027-01-01T00:05:00Z'));
    expect(parsed.ok).toBe(true);
    expect(parsed.startedAtIso?.startsWith('2026-12-31')).toBe(true);

    // 2-byte commands (IAC NOP, IAC GA) must not eat the first character of the SMDR line
    expect(cleanTelnetAndLineEndings('\xff\xf1\xff\xf9' + raw)).toBe(raw);
    // 3-byte option negotiation (WILL/WONT/DO/DONT)
    expect(cleanTelnetAndLineEndings('\xff\xfc\x03\xff\xfd\x18\xff\xfe\x1f' + raw)).toBe(raw);
    // Variable-length subnegotiation (IAC SB ... IAC SE), including escaped 0xFF inside payload
    expect(cleanTelnetAndLineEndings('\xff\xfa\x18\x00\xff\xff\xf0\xff\xf0' + raw + '\xff')).toBe(raw);
    // Escaped literal 0xFF (IAC IAC) decodes to a single 0xFF byte
    expect(cleanTelnetAndLineEndings('A\xff\xffB')).toBe('A\xffB');
    // preserveNewlines keeps LF while stripping IAC, NUL, and CR
    expect(cleanTelnetAndLineEndings('\xff\xf1L1\x00\r\n\xff\xfb\x01L2\r\n', true)).toBe('L1\nL2\n');
  });

  it('detects special Time Change & Clock Malfunction records and quarantines unknown formats', () => {
    const tc = parseSmdrRecord('*12/05 14:00 TIME CHANGE', 'level2_207');
    expect(tc.ok).toBe(true);
    expect(tc.recordType).toBe('time_change');

    const cm = parseSmdrRecord('?CLOCK MALFUNCTION', 'level2_207');
    expect(cm.ok).toBe(true);
    expect(cm.recordType).toBe('clock_malfunction');

    const bad = parseSmdrRecord('SHORT_UNKNOWN_LINE_42', 'level2_207');
    expect(bad.ok).toBe(false);
    expect(bad.errorCode).toBe('UNKNOWN_FORMAT_LENGTH');

    const truncated = parseSmdrRecord(
      ' 12/05 16:02:00 00:01:12 2001 0003 T001 A 09175550100   TRUNCATED_TEST_74',
      'auto'
    );
    expect(truncated.ok).toBe(false);
    expect(truncated.errorCode).toBe('UNKNOWN_FORMAT_LENGTH');
  });

  it('rejects impossible calendar dates instead of silently rolling forward into the next month', () => {
    const feb30 = encodeFixedWidthRecord('level2_207', {
      date: '02/30',
      start_time: '10:00:00',
      duration: '00:01:00',
      calling_party: '2001',
      called_party: '2002',
      completion_status: 'A',
    });
    const apr31 = encodeFixedWidthRecord('standard_90', {
      date: '04/31',
      start_time: '10:00',
      duration: '00:01:00',
      calling_party: '2001',
      called_party: '2002',
      completion_status: 'A',
    });
    const feb29 = encodeFixedWidthRecord('level2_207', {
      date: '02/29',
      start_time: '10:00:00',
      duration: '00:01:00',
      calling_party: '2001',
      called_party: '2002',
      completion_status: 'A',
    });

    const rFeb30 = parseSmdrRecord(feb30, 'level2_207', new Date('2026-03-01T12:00:00Z'));
    expect(rFeb30.ok).toBe(false);
    expect(rFeb30.errorCode).toBe('INVALID_TIMESTAMP');
    expect(parseSmdrRecord(feb30, 'auto', new Date('2026-03-01T12:00:00Z')).ok).toBe(false);

    const rApr31 = parseSmdrRecord(apr31, 'standard_90', new Date('2026-05-01T12:00:00Z'));
    expect(rApr31.ok).toBe(false);
    expect(rApr31.errorCode).toBe('INVALID_TIMESTAMP');
    expect(parseSmdrRecord(apr31, 'auto', new Date('2026-05-01T12:00:00Z')).ok).toBe(false);

    const rNonLeapFeb29 = parseSmdrRecord(feb29, 'level2_207', new Date('2026-03-01T12:00:00Z'));
    expect(rNonLeapFeb29.ok).toBe(false);
    expect(rNonLeapFeb29.errorCode).toBe('INVALID_TIMESTAMP');

    const rLeapFeb29 = parseSmdrRecord(feb29, 'auto', new Date('2024-03-01T12:00:00Z'));
    expect(rLeapFeb29.ok).toBe(true);
    expect(rLeapFeb29.startedAtIso?.startsWith('2024-02-29')).toBe(true);
  });

  it.each(['00::12', '00:01:60', '00:99:00', '0x1:00'])('rejects an invalid duration of %s', (duration) => {
    const raw = encodeFixedWidthRecord('level2_207', {
      date: '12/05',
      start_time: '10:00:00',
      duration,
      calling_party: '2001',
      called_party: '2002',
    });
    expect(parseSmdrRecord(raw, 'level2_207').errorCode).toBe('INVALID_DURATION');
  });

  it.each(['00:00A', '13:00P'])('rejects an invalid twelve-hour timestamp of %s', (startTime) => {
    const raw = encodeFixedWidthRecord('level2_207', {
      date: '12/05',
      start_time: startTime,
      duration: '00:01:00',
      calling_party: '2001',
      called_party: '2002',
    });
    expect(parseSmdrRecord(raw, 'level2_207').errorCode).toBe('INVALID_TIMESTAMP');
  });

  it('automatically detects every MiVB SMDR format from standard_90 (90 chars) to level2_207 (207 chars) in auto mode', () => {
    const profileCodes = Object.keys(SMDR_PROFILES);
    for (const code of profileCodes) {
      const isLevel1Or2 = code === 'level1_169' || code === 'level2_207' || code === 'mivb_level2_207';
      const raw = encodeFixedWidthRecord(code, {
        long_call_flag: ' ',
        date: '12/05',
        start_time: isLevel1Or2 ? '14:22:05' : '14:22',
        duration: '00:04:12',
        calling_party: '2001',
        time_to_answer: '003',
        called_party: 'T001',
        completion_status: 'A',
        dialed_digits: '09175550199',
        account_code: '1001',
        system_id: '001',
        ani: '0288102001',
        dnis: '88102000',
        call_identifier: 'A0001001',
        call_sequence_id: '1',
        associated_call_id: 'A0001000',
        network_oli: '0001',
        calling_location: 'LOC-MNL',
        called_location: 'LOC-CEB',
      });

      const autoParsed = parseSmdrRecord(raw, 'auto', new Date('2026-12-05T15:00:00Z'));
      expect(autoParsed.ok).toBe(true);
      expect(autoParsed.profileCode).toBe(code);
      expect(autoParsed.callingParty).toBe('2001');
      expect(autoParsed.calledParty).toBe('T001');
      expect(autoParsed.dialedDigits).toBe('09175550199');
      expect(autoParsed.durationSec).toBe(252);

      // Even if a controller has a different legacy default (e.g. standard_90 vs level2_207), auto-detection adapts
      const mismatchedDefault = code === 'standard_90' ? 'level2_207' : 'standard_90';
      const adapted = parseSmdrRecord(raw, mismatchedDefault, new Date('2026-12-05T15:00:00Z'));
      expect(adapted.ok).toBe(true);
      expect(adapted.profileCode).toBe(code);

      // Trailing-space-trimmed records (as emitted by some terminal servers or log copies) also auto-detect cleanly
      const trimmed = raw.replace(/ +$/, '');
      if (trimmed.length >= 65) {
        const trimmedParsed = parseSmdrRecord(trimmed, 'auto', new Date('2026-12-05T15:00:00Z'));
        expect(trimmedParsed.ok).toBe(true);
        expect(trimmedParsed.callingParty).toBe('2001');
        expect(trimmedParsed.dialedDigits).toBe('09175550199');
      }
    }
  });
});

describe('Philippine Dialing Classification Engine (Section 10.4 Test Suite)', () => {
  const cases: Array<{ home: string; mode: 'user' | 'smdr'; num: string; expected: string }> = [
    { home: '02', mode: 'user', num: '912345678', expected: 'LOCAL' },
    { home: '02', mode: 'user', num: '982446888', expected: 'LOCAL' },
    { home: '02', mode: 'user', num: '90284226888', expected: 'LOCAL' },
    { home: '02', mode: 'user', num: '90321234567', expected: 'NDD' },
    { home: '02', mode: 'user', num: '90361234567', expected: 'NDD' },
    { home: '02', mode: 'user', num: '91234567', expected: 'INVALID' },
    { home: '032', mode: 'user', num: '91234567', expected: 'LOCAL' },
    { home: '032', mode: 'user', num: '90321234567', expected: 'LOCAL' },
    { home: '032', mode: 'user', num: '90284226888', expected: 'NDD' },
    { home: '032', mode: 'user', num: '90361234567', expected: 'NDD' },
    { home: '032', mode: 'user', num: '912345678', expected: 'INVALID' },
    { home: '02', mode: 'user', num: '909989448018', expected: 'MOBILE' },
    { home: '02', mode: 'user', num: '90012121234567', expected: 'IDD' },
    { home: '02', mode: 'user', num: '82446888', expected: 'INVALID' },
    { home: '02', mode: 'user', num: '90998944801', expected: 'INVALID' },
    { home: '02', mode: 'user', num: '90991234567', expected: 'INVALID' },
    // SMDR post-ARS trunk-digit mode without leading trunk access code 9:
    { home: '02', mode: 'smdr', num: '82446888', expected: 'LOCAL' },
    { home: '02', mode: 'smdr', num: '+639175550192', expected: 'MOBILE' },
  ];

  for (const tc of cases) {
    it(`classifies (${tc.home}, ${tc.mode}) '${tc.num}' -> ${tc.expected}`, () => {
      const res = classifyPhilippineNumber({
        homeAreaCode: tc.home,
        trunkAccessCode: '9',
        digitInputMode: tc.mode,
        dialedNumber: tc.num,
        areaCodes: DEFAULT_PH_AREA_CODES,
      });
      expect(res.destinationType).toBe(tc.expected);
    });
  }

  it('includes all 37 official Philippine NTC landline area codes and classifies provincial home locations', () => {
    const expectedCodes = [
      '02',
      '032', '033', '034', '035', '036', '038',
      '042', '043', '044', '045', '046', '047', '048', '049',
      '052', '053', '054', '055', '056',
      '062', '063', '064', '065', '068',
      '072', '074', '075', '077', '078',
      '082', '083', '084', '085', '086', '087', '088',
    ];
    const presentCodes = DEFAULT_PH_AREA_CODES.map((a) => a.areaCode);
    expect(presentCodes).toHaveLength(expectedCodes.length);
    for (const code of expectedCodes) {
      expect(presentCodes).toContain(code);
    }

    // Batangas MiVB (043): local 7-digit and 043-prefixed are LOCAL; Metro Manila (02) is NDD
    expect(
      classifyPhilippineNumber({
        homeAreaCode: '043',
        trunkAccessCode: '9',
        digitInputMode: 'smdr',
        dialedNumber: '7231234',
        areaCodes: DEFAULT_PH_AREA_CODES,
      }).destinationType
    ).toBe('LOCAL');
    expect(
      classifyPhilippineNumber({
        homeAreaCode: '043',
        trunkAccessCode: '9',
        digitInputMode: 'smdr',
        dialedNumber: '0281234567',
        areaCodes: DEFAULT_PH_AREA_CODES,
      }).destinationType
    ).toBe('NDD');

    // GenSan MiVB (083) calling Naga (054) is NDD
    expect(
      classifyPhilippineNumber({
        homeAreaCode: '083',
        trunkAccessCode: '9',
        digitInputMode: 'user',
        dialedNumber: '90544721234',
        areaCodes: DEFAULT_PH_AREA_CODES,
      }).destinationType
    ).toBe('NDD');
  });
});

describe('Decimal Call Rating Engine', () => {
  const samplePatterns = [
    {
      id: 1,
      rateName: 'Local Landline Outbound (Optional)',
      callType: 'LOCAL',
      pattern: '*',
      priority: 50,
      initialChargeCentavos: 200,
      initialIntervalSec: 180,
      subsequentChargeCentavos: 100,
      subsequentIntervalSec: 60,
      subscriberMarkupPct: 15,
      minDurationSec: 0,
      connectionFeeCentavos: 0,
      roundingMode: 'ceil' as const,
      timeBand: 'all',
      taxPercent: 12,
      enabled: true,
    },
    {
      id: 2,
      rateName: 'Domestic NDD Landline',
      callType: 'NDD',
      pattern: '^0[2-8]',
      priority: 100,
      initialChargeCentavos: 510,
      initialIntervalSec: 60,
      subsequentChargeCentavos: 510,
      subsequentIntervalSec: 60,
      subscriberMarkupPct: 15,
      minDurationSec: 0,
      connectionFeeCentavos: 0,
      roundingMode: 'ceil' as const,
      timeBand: 'all',
      taxPercent: 12,
      enabled: true,
    },
    {
      id: 3,
      rateName: 'Philippine Mobile Outbound',
      callType: 'MOBILE',
      pattern: '^09',
      priority: 110,
      initialChargeCentavos: 650,
      initialIntervalSec: 60,
      subsequentChargeCentavos: 650,
      subsequentIntervalSec: 60,
      subscriberMarkupPct: 15,
      minDurationSec: 0,
      connectionFeeCentavos: 0,
      roundingMode: 'ceil' as const,
      timeBand: 'all',
      taxPercent: 12,
      enabled: true,
    },
    {
      id: 4,
      rateName: 'US / Canada IDD',
      callType: 'IDD',
      pattern: '^001',
      priority: 200,
      initialChargeCentavos: 2000,
      initialIntervalSec: 60,
      subsequentChargeCentavos: 2000,
      subsequentIntervalSec: 60,
      subscriberMarkupPct: 15,
      minDurationSec: 0,
      connectionFeeCentavos: 0,
      roundingMode: 'ceil' as const,
      timeBand: 'all',
      taxPercent: 12,
      enabled: true,
    },
  ];

  it('computes initial + ceiling subsequent intervals, subscriber markup, and VAT in integer centavos', () => {
    const res = calculateChargeFromRule({
      durationSec: 135,
      initialChargeCentavos: 600,
      initialIntervalSec: 60,
      subsequentChargeCentavos: 100,
      subsequentIntervalSec: 10,
      connectionFeeCentavos: 0,
      subscriberMarkupPct: 15,
      roundingMode: 'ceil',
      taxPercent: 12,
    });
    // 135 - 60 = 75s -> ceil(75/10) = 8 units -> 600 + 800 = 1400 centavos (₱14.00)
    expect(res.baseCostCentavos).toBe(1400);
    // 1400 * 1.15 = 1610 centavos (₱16.10)
    expect(res.subscriberChargeCentavos).toBe(1610);
    // 1610 * 0.12 = 193 centavos (₱1.93)
    expect(res.taxCentavos).toBe(193);
  });

  it('marks unknown outbound destinations as UNRATED rather than silently applying local rate', () => {
    const trace = rateClassifiedCall({
      direction: 'OUTBOUND',
      destinationType: 'INVALID',
      outcome: 'ANSWERED',
      durationSec: 90,
      normalizedDigits: '09991234',
      patterns: [samplePatterns[0]],
    });
    expect(trace.status).toBe('UNRATED');
    expect(trace.baseSubtotalCentavos).toBe(0);
  });

  it('treats LOCAL outbound calls as FREE when localCallsFree is enabled on the tariff plan', () => {
    const trace = rateClassifiedCall({
      direction: 'OUTBOUND',
      destinationType: 'LOCAL',
      outcome: 'ANSWERED',
      durationSec: 240,
      normalizedDigits: '0282446888',
      patterns: samplePatterns,
      localCallsFree: true,
    });
    expect(trace.status).toBe('FREE');
    expect(trace.baseSubtotalCentavos).toBe(0);
    expect(trace.subscriberChargeCentavos).toBe(0);
    expect(trace.taxCentavos).toBe(0);
  });

  it('bills LOCAL outbound calls when localCallsFree is disabled on the tariff plan', () => {
    const trace = rateClassifiedCall({
      direction: 'OUTBOUND',
      destinationType: 'LOCAL',
      outcome: 'ANSWERED',
      durationSec: 240,
      normalizedDigits: '0282446888',
      patterns: samplePatterns,
      localCallsFree: false,
    });
    expect(trace.status).toBe('RATED');
    expect(trace.matchedRateName).toBe('Local Landline Outbound (Optional)');
    // 240s = 180s (200) + 60s (100) = 300 centavos
    expect(trace.baseSubtotalCentavos).toBe(300);
  });

  it('rates international + and 00 forms using the country profile before the IDD default', () => {
    const fallback = { ...samplePatterns[3], pattern: '^00', priority: 35, rateName: 'Default IDD' };
    const country = { ...fallback, pattern: '^0044', priority: 40, rateName: 'UK' };
    for (const dialedNumber of ['+442071234567', '00442071234567', '+33123456789']) {
      const number = classifyPhilippineNumber({
        homeAreaCode: '02', trunkAccessCode: '9', digitInputMode: 'smdr', dialedNumber, areaCodes: DEFAULT_PH_AREA_CODES,
      });
      const price = rateClassifiedCall({
        direction: 'OUTBOUND', destinationType: number.destinationType, outcome: 'ANSWERED', durationSec: 65,
        normalizedDigits: number.normalizedDigits, patterns: [fallback, country], localCallsFree: true,
      });
      expect(price.matchedRateName).toBe(dialedNumber.startsWith('+33') ? 'Default IDD' : 'UK');
    }
  });

  it('rates outbound NDD, MOBILE, and IDD calls against tariff plan rules', () => {
    const ndd = rateClassifiedCall({
      direction: 'OUTBOUND',
      destinationType: 'NDD',
      outcome: 'ANSWERED',
      durationSec: 120,
      normalizedDigits: '0321234567',
      patterns: samplePatterns,
      localCallsFree: true,
    });
    expect(ndd.status).toBe('RATED');
    expect(ndd.matchedRateName).toBe('Domestic NDD Landline');
    expect(ndd.baseSubtotalCentavos).toBe(1020);

    const mobile = rateClassifiedCall({
      direction: 'OUTBOUND',
      destinationType: 'MOBILE',
      outcome: 'ANSWERED',
      durationSec: 120,
      normalizedDigits: '09175550199',
      patterns: samplePatterns,
      localCallsFree: true,
    });
    expect(mobile.status).toBe('RATED');
    expect(mobile.matchedRateName).toBe('Philippine Mobile Outbound');
    expect(mobile.baseSubtotalCentavos).toBe(1300);

    const idd = rateClassifiedCall({
      direction: 'OUTBOUND',
      destinationType: 'IDD',
      outcome: 'ANSWERED',
      durationSec: 65,
      normalizedDigits: '0012125550100',
      patterns: samplePatterns,
      localCallsFree: true,
    });
    expect(idd.status).toBe('RATED');
    expect(idd.matchedRateName).toBe('US / Canada IDD');
    expect(idd.baseSubtotalCentavos).toBe(4000);
  });
});

describe('MiVoice Business SMDR Options Configuration Guidelines', () => {
  it('defines all 36 official MiVB SMDR option rules with unique field names', () => {
    expect(MIVB_SMDR_GOLDEN_RULES).toHaveLength(36);
    const names = new Set(MIVB_SMDR_GOLDEN_RULES.map((r) => r.field));
    expect(names.size).toBe(36);
    for (const rule of MIVB_SMDR_GOLDEN_RULES) {
      expect(rule.field.trim().length).toBeGreaterThan(0);
      expect(typeof rule.defaultVal).toBe('string');
      expect(typeof rule.requiredVal).toBe('string');
      expect(typeof rule.notes).toBe('string');
    }
  });
});


it('rounds exact half-centavo markup and VAT ties up for fractional percentages', () => {
  const rule = {
    durationSec: 30, initialIntervalSec: 60, subsequentIntervalSec: 60,
    subsequentChargeCentavos: 0, connectionFeeCentavos: 0, roundingMode: 'ceil' as const,
    initialChargeCentavos: 125, subscriberMarkupPct: 29.2, taxPercent: 0,
  };
  expect(calculateChargeFromRule(rule).subscriberChargeCentavos).toBe(162);
  expect(calculateChargeFromRule({ ...rule, subscriberMarkupPct: 29.1999 }).subscriberChargeCentavos).toBe(161);
  expect(calculateChargeFromRule({
    ...rule, initialChargeCentavos: 375, subscriberMarkupPct: 0, taxPercent: 9.2,
  }).taxCentavos).toBe(35);
});

describe('Pass 3 Audit Regression Guards', () => {
  it('refuses to compile unsafe nested-quantifier patterns and caches safe regexes', () => {
    const safe1 = getCompiledSafeRegex('^09');
    const safe2 = getCompiledSafeRegex('^09');
    expect(safe1).toBeInstanceOf(RegExp);
    expect(safe2).toBe(safe1);
    expect(getCompiledSafeRegex('(a+)+')).toBeNull();
    expect(getCompiledSafeRegex('(?=09)09')).toBeNull();

    const fallback = rateClassifiedCall({
      direction: 'OUTBOUND',
      destinationType: 'MOBILE',
      outcome: 'ANSWERED',
      durationSec: 60,
      normalizedDigits: '(a+)+123',
      patterns: [
        {
          id: 901,
          rateName: 'Unsafe Pattern Fallback',
          callType: 'MOBILE',
          pattern: '(a+)+',
          priority: 100,
          initialChargeCentavos: 500,
          initialIntervalSec: 60,
          subsequentChargeCentavos: 500,
          subsequentIntervalSec: 60,
          subscriberMarkupPct: 0,
          minDurationSec: 0,
          connectionFeeCentavos: 0,
          roundingMode: 'ceil',
          timeBand: 'all',
          taxPercent: 0,
          enabled: true,
        },
      ],
    });
    expect(fallback.status).toBe('RATED');
    expect(fallback.matchedPatternId).toBe(901);
  });

  it('classifies whitespace-padded internal extension tokens as INTERNAL', () => {
    const res = classifyCallLeg({
      callingParty: ' 2001 ',
      calledParty: ' 2002 ',
      dialedDigits: null,
      ani: null,
      dnis: null,
      completionStatus: 'A',
      durationSec: 45,
      homeAreaCode: '02',
      trunkAccessCode: '9',
      digitInputMode: 'smdr',
      areaCodes: DEFAULT_PH_AREA_CODES,
    });
    expect(res.direction).toBe('INTERNAL');
    expect(res.destinationType).toBe('INTERNAL');
  });

  it('rejects malformed CSV rows with unexpected characters after a closing quote', () => {
    expect(() => parseDelimitedRows('a,b\n"hello"world,2\n')).toThrow(/unexpected character after closing quote/i);
    expect(parseDelimitedRows('a,b\n"hello" ,2\n')).toHaveLength(2);
    expect(parseDelimitedRows('a,b\n"he""llo",2\n')[1]?.values[0]).toBe('he"llo');
  });

  it('orders simultaneous trunk end/start events deterministically at boundary timestamps', () => {
    const base = Date.parse('2026-12-22T08:00:00Z');
    const load = measureTrunkLoad(
      [
        { callId: 1, trunk: '1:T001', start: base, end: base + 60_000 },
        { callId: 2, trunk: '1:T001', start: base + 60_000, end: base + 120_000 },
      ],
      1
    );
    expect(load.peakCalls).toBe(1);
    expect(load.peakChannels).toBe(1);
    expect(load.nearCapacitySec).toBe(120);
  });

  it('normalizes negative-zero currency strings to +0 centavos', () => {
    expect(Object.is(parseMoneyToCentavos('-0.00'), 0)).toBe(true);
    expect(Object.is(parseMoneyToCentavos('(0.00)'), 0)).toBe(true);
    expect(parseMoneyToCentavos('-12.34')).toBe(-1234);
  });
});


describe('private-to-provider trunk routing', () => {
  const route = {
    callingParty: 'T3', calledParty: 'T001', dialedDigits: '5501 84226888', ani: null,
    completionStatus: 'A', durationSec: 90, homeAreaCode: '02', trunkAccessCode: '9',
    digitInputMode: 'smdr', areaCodes: DEFAULT_PH_AREA_CODES, isPrivateToPublic: true,
  } as const;

  it.each([
    ['5501 84226888', null, null, 'LOCAL', '84226888'],
    ['909175550199', '5501', null, 'MOBILE', '09175550199'],
    [null, '5501', '0321234567', 'NDD', '0321234567'],
    ['5501 0012121234567', '5501', null, 'IDD', '0012121234567'],
  ])('separates the origin from the external destination %s', (dialedDigits, ani, dnis, destinationType, normalizedDigits) => {
    expect(classifyCallLeg({ ...route, dialedDigits, ani, dnis })).toMatchObject({
      direction: 'OUTBOUND', originatingExtension: '5501', destinationType, normalizedDigits,
    });
  });

  it('keeps inbound caller IDs, conflicting fields and ambiguous routes out of outbound billing', () => {
    for (const fields of [
      { isPrivateToPublic: false }, { isPrivateTieTrunk: true }, { ani: '5502' }, { dnis: '2301' },
      { dialedDigits: '5501 2301' }, { dialedDigits: '09175550199 2301', ani: '09175550199' },
      { dialedDigits: '84226888', ani: '84226888' }, { dialedDigits: null, ani: '5501' },
    ]) {
      expect(classifyCallLeg({ ...route, ...fields }).direction).not.toBe('OUTBOUND');
    }
  });
});
