import net from 'net';
import { randomInt } from 'node:crypto';
import { encodeFixedWidthRecord } from './profiles.ts';

const parsedSimulatorPort = Number(process.env.SMDR_SIMULATOR_PORT || 11752);
export const SIMULATOR_PORT =
  Number.isInteger(parsedSimulatorPort) && parsedSimulatorPort >= 0 && parsedSimulatorPort <= 65535
    ? parsedSimulatorPort
    : 11752;

const clients = new Set<net.Socket>();
const pendingFragments = new Map<net.Socket, { tail: string; timer: ReturnType<typeof setTimeout> }>();

function flushFragment(socket: net.Socket) {
  const pending = pendingFragments.get(socket);
  if (!pending) return;
  clearTimeout(pending.timer);
  pendingFragments.delete(socket);
  if (!socket.destroyed) socket.write(pending.tail);
}
let server: net.Server | null = null;
let sequenceCounter = randomInt(10_000_000);

function nextCallIdentifier(): string {
  sequenceCounter = (sequenceCounter + 1) % 10_000_000;
  return `A${String(sequenceCounter).padStart(7, '0')}`;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatDuration(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return `${pad2(h)}:${pad2(m)}:${pad2(s)}`;
}

export function buildSampleCallSet(now = new Date()): Array<{ profile: string; raw: string; note: string }> {
  const mmdd = `${pad2(now.getUTCMonth() + 1)}/${pad2(now.getUTCDate())}`;
  const hhmmss = `${pad2(now.getUTCHours())}:${pad2(now.getUTCMinutes())}:${pad2(now.getUTCSeconds())}`;
  const hhmm = `${pad2(now.getUTCHours())}:${pad2(now.getUTCMinutes())}`;
  const callId1 = nextCallIdentifier();
  const callId2 = nextCallIdentifier();

  return [
    {
      profile: 'level2_207',
      note: 'Outbound Mobile Call (Manila HQ -> Mobile)',
      raw: encodeFixedWidthRecord('level2_207', {
        long_call_flag: ' ',
        date: mmdd,
        start_time: hhmmss,
        duration: formatDuration(205),
        calling_party: '2001',
        time_to_answer: '0004',
        called_party: 'T001',
        completion_status: 'A',
        dialed_digits: '09175550192',
        transfer_flag: ' ',
        third_party: '',
        account_code: '1001',
        system_id: '001',
        ani: '0288102001',
        dnis: '',
        call_identifier: callId1,
        call_sequence_id: '1',
        associated_call_id: '',
        network_oli: '0001',
        calling_location: 'MNL-HQ-F4',
        called_location: 'PSTN-MOB',
      }),
    },
    {
      profile: 'level2_207',
      note: 'Outbound Local Manila 8-digit Call',
      raw: encodeFixedWidthRecord('level2_207', {
        long_call_flag: ' ',
        date: mmdd,
        start_time: hhmmss,
        duration: formatDuration(94),
        calling_party: '2002',
        time_to_answer: '0003',
        called_party: 'T002',
        completion_status: 'A',
        dialed_digits: '0284226888',
        transfer_flag: ' ',
        account_code: '2001',
        system_id: '001',
        ani: '0288102002',
        call_identifier: nextCallIdentifier(),
        call_sequence_id: '1',
        network_oli: '0001',
        calling_location: 'MNL-HQ-F2',
      }),
    },
    {
      profile: 'level2_207',
      note: 'Outbound NDD Call (Manila -> Cebu)',
      raw: encodeFixedWidthRecord('level2_207', {
        long_call_flag: ' ',
        date: mmdd,
        start_time: hhmmss,
        duration: formatDuration(278),
        calling_party: '2004',
        time_to_answer: '0005',
        called_party: 'T001',
        completion_status: 'A',
        dialed_digits: '0321234567',
        system_id: '001',
        ani: '0288102004',
        call_identifier: nextCallIdentifier(),
        call_sequence_id: '1',
        network_oli: '0001',
      }),
    },
    {
      profile: 'level2_207',
      note: 'Outbound IDD Call (Manila -> New York USA)',
      raw: encodeFixedWidthRecord('level2_207', {
        long_call_flag: '%',
        date: mmdd,
        start_time: hhmmss,
        duration: formatDuration(485),
        calling_party: '2005',
        time_to_answer: '0006',
        called_party: 'T003',
        completion_status: 'A',
        dialed_digits: '0012125550188',
        account_code: '1001',
        system_id: '001',
        ani: '0288102005',
        call_identifier: nextCallIdentifier(),
        call_sequence_id: '1',
        network_oli: '0001',
      }),
    },
    {
      profile: 'level2_207',
      note: 'Inbound Call Leg 1 (Answered by Reception Ext 2001, then Transferred)',
      raw: encodeFixedWidthRecord('level2_207', {
        long_call_flag: ' ',
        date: mmdd,
        start_time: hhmmss,
        duration: formatDuration(22),
        calling_party: 'T001',
        time_to_answer: '0004',
        called_party: '2001',
        completion_status: 'A',
        dialed_digits: '',
        transfer_flag: 'T',
        third_party: '2003',
        system_id: '001',
        ani: '09171234567',
        dnis: '88102000',
        call_identifier: callId2,
        call_sequence_id: '1',
        associated_call_id: callId2,
        network_oli: '0001',
      }),
    },
    {
      profile: 'level2_207',
      note: 'Inbound Call Leg 2 (Transferred to Sales Ext 2003)',
      raw: encodeFixedWidthRecord('level2_207', {
        long_call_flag: ' ',
        date: mmdd,
        start_time: hhmmss,
        duration: formatDuration(168),
        calling_party: '2001',
        time_to_answer: '0002',
        called_party: '2003',
        completion_status: 'A',
        transfer_flag: 'T',
        third_party: 'T001',
        system_id: '001',
        ani: '09171234567',
        dnis: '88102000',
        call_identifier: nextCallIdentifier(),
        call_sequence_id: '2',
        associated_call_id: callId2,
        network_oli: '0001',
      }),
    },
    {
      profile: 'standard_90',
      note: 'Legacy 90-char Internal Station Call',
      raw: encodeFixedWidthRecord('standard_90', {
        long_call_flag: ' ',
        date: mmdd,
        start_time: hhmm,
        duration: formatDuration(64),
        calling_party: '2002',
        time_to_answer: '003',
        called_party: '2006',
        completion_status: 'A',
        system_id: '001',
      }),
    },
  ];
}

export function startSmdrSimulator(): Promise<number> {
  if (server) return Promise.resolve(SIMULATOR_PORT);
  return new Promise((resolve) => {
    const srv = net.createServer((socket) => {
      clients.add(socket);
      const cleanupSocket = () => {
        clients.delete(socket);
        const pending = pendingFragments.get(socket);
        if (pending) clearTimeout(pending.timer);
        pendingFragments.delete(socket);
      };
      socket.on('close', cleanupSocket);
      socket.on('error', cleanupSocket);
    });
    const onStartupError = (err: Error) => {
      console.warn(`[SMDR Simulator] Unable to bind 127.0.0.1:${SIMULATOR_PORT}: ${err.message}`);
      if (server === srv) server = null;
      resolve(SIMULATOR_PORT);
    };
    srv.once('error', onStartupError);
    server = srv;
    srv.listen(SIMULATOR_PORT, '127.0.0.1', () => {
      srv.removeListener('error', onStartupError);
      srv.on('error', (err) => {
        console.warn('[SMDR Simulator] Socket server error:', err.message);
      });
      resolve(SIMULATOR_PORT);
    });
  });
}

export function stopSmdrSimulator(): void {
  for (const s of clients) s.destroy();
  clients.clear();
  for (const pending of pendingFragments.values()) clearTimeout(pending.timer);
  pendingFragments.clear();
  if (server) {
    server.close();
    server = null;
  }
}

export function emitSimulatedBurst(fragmented = false): { sentCount: number; activeSockets: number; records: string[] } {
  const sampleSet = buildSampleCallSet(new Date());
  const records = sampleSet.map((s) => s.raw);
  const payload = records.join('\r\n') + '\r\n';

  let activeSockets = 0;
  for (const socket of clients) {
    if (!socket.destroyed) {
      activeSockets++;
      flushFragment(socket);
      if (fragmented) {
        // Deliberately split across arbitrary byte boundaries to test TCP stream reassembly
        const mid = Math.floor(payload.length / 2);
        socket.write(payload.slice(0, mid));
        const timer = setTimeout(() => flushFragment(socket), 45);
        timer.unref();
        pendingFragments.set(socket, {
          tail: payload.slice(mid),
          timer,
        });
      } else {
        socket.write(payload);
      }
    }
  }

  return { sentCount: records.length, activeSockets, records };
}

export function getSimulatorStatus(): { listening: boolean; port: number; connectedClients: number } {
  return {
    listening: Boolean(server?.listening),
    port: SIMULATOR_PORT,
    connectedClients: clients.size,
  };
}
