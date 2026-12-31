import type { CallRecordRow } from '../types/smdr.ts';

export function callLabel(value: string) {
  if (value === 'PRIVATE_TRUNK') return 'Private Trunk';
  if (value === 'INTERNAL') return 'Internal';
  if (value === 'TRANSIT') return 'Transit';
  return value;
}

export function callCategory(direction: string, destination: string) {
  if (direction === destination || destination === 'PRIVATE_NETWORK') return callLabel(direction);
  return `${callLabel(direction)} / ${callLabel(destination)}`;
}

// Show the remote extension on the trunk side. Keep the captured parties
// intact on the raw and per-leg views.
export function callingParty(call: CallRecordRow) {
  return call.direction === 'PRIVATE_TRUNK' && call.calling_party === call.trunk_identifier
    ? call.normalized_number || call.calling_party : call.calling_party;
}

export function calledParty(call: CallRecordRow) {
  return call.direction === 'PRIVATE_TRUNK' && call.called_party === call.trunk_identifier
    ? call.normalized_number || call.called_party : call.called_party;
}
