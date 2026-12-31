import type { CallRecordRow } from '../types/smdr.ts';

export function callLabel(value: string) {
  if (value === 'PRIVATE_TRUNK') return 'Private Trunk';
  if (value === 'INTERNAL') return 'Internal';
  if (value === 'TRANSIT') return 'Transit';
  return value;
}

type CallRoute = Pick<CallRecordRow, 'direction' | 'calling_party' | 'called_party'>;

export function isTrunkToTrunk(call: CallRoute) {
  return call.direction === 'OUTBOUND' && /^[TXC]/i.test(call.calling_party) && /^[TXC]/i.test(call.called_party);
}

export function callDirectionLabel(call: CallRoute) {
  return isTrunkToTrunk(call) ? 'Outbound · Trunk-to-Trunk' : callLabel(call.direction);
}

export function callCategory(call: CallRoute & Pick<CallRecordRow, 'destination_type'>) {
  const { direction, destination_type: destination } = call;
  if (direction === destination || destination === 'PRIVATE_NETWORK') return callLabel(direction);
  return `${callDirectionLabel(call)} / ${callLabel(destination)}`;
}

export type CallParties = CallRoute & Pick<CallRecordRow, 'normalized_number' | 'extension_number' | 'trunk_identifier'>;

// Show the remote extension on the trunk side. Keep the captured parties
// intact on the raw and per-leg views.
export function callingParty(call: CallParties) {
  if (isTrunkToTrunk(call)) return call.extension_number || call.calling_party;
  return call.direction === 'PRIVATE_TRUNK' && call.calling_party === call.trunk_identifier
    ? call.normalized_number || call.calling_party : call.calling_party;
}

export function calledParty(call: CallParties) {
  if (isTrunkToTrunk(call)) return call.normalized_number || call.called_party;
  return call.direction === 'PRIVATE_TRUNK' && call.called_party === call.trunk_identifier
    ? call.normalized_number || call.called_party : call.called_party;
}
