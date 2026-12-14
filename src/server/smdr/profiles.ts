export interface SmdrFieldSpec {
  name: string;
  label: string;
  start: number;
  end: number;
  type: 'flag' | 'date' | 'time' | 'duration' | 'party' | 'digits' | 'code' | 'id' | 'text';
  required?: boolean;
}

export interface SmdrProfileDefinition {
  code: string;
  name: string;
  recordLength: number;
  description: string;
  configRequirements: string;
  fields: SmdrFieldSpec[];
}

export const AUTO_DETECT_PROFILE_CODE = 'auto';

export const AUTO_DETECT_PROFILE_META = {
  code: AUTO_DETECT_PROFILE_CODE,
  name: 'Auto-Detect (90–207 chars)',
  recordLength: 0,
  description:
    'Automatically detects incoming MiVoice Business SMDR records using fixed-width layouts from 90 to 207 characters, including Native Standard and trailing-space-trimmed records.',
  configRequirements:
    'Adaptive across Standard (90/112/131), Extended Digit (101/120/139), Level 1 (169), and Level 2 (207)',
};

export const SMDR_PROFILES: Record<string, SmdrProfileDefinition> = {
  standard_90: {
    code: 'standard_90',
    name: 'Standard SMDR (90 chars)',
    recordLength: 90,
    description: 'Legacy 90-character MiVoice Business SMDR record without ANI/DNIS or Standardized Call IDs.',
    configRequirements: 'Extended Digit Length: No | ANI/DNIS: No | Standardized Call ID: No | Extended Reporting L1/L2: No',
    fields: [
      { name: 'long_call_flag', label: 'Long Call Flag', start: 0, end: 1, type: 'flag' },
      { name: 'date', label: 'Date (MM/DD)', start: 1, end: 6, type: 'date', required: true },
      { name: 'start_time', label: 'Start Time (HH:MM)', start: 7, end: 12, type: 'time', required: true },
      { name: 'duration', label: 'Call Duration (HH:MM:SS)', start: 13, end: 21, type: 'duration', required: true },
      { name: 'calling_party', label: 'Calling Party', start: 22, end: 26, type: 'party', required: true },
      { name: 'time_to_answer', label: 'Time to Answer', start: 27, end: 30, type: 'code' },
      { name: 'called_party', label: 'Called Party', start: 31, end: 35, type: 'party', required: true },
      { name: 'completion_status', label: 'Completion / Call Type', start: 36, end: 37, type: 'flag' },
      { name: 'dialed_digits', label: 'Digits Dialed', start: 38, end: 64, type: 'digits' },
      { name: 'transfer_flag', label: 'Transfer / Conf Flag', start: 65, end: 66, type: 'flag' },
      { name: 'third_party', label: 'Third Party', start: 67, end: 71, type: 'party' },
      { name: 'account_code', label: 'Account Code', start: 72, end: 84, type: 'code' },
      { name: 'system_id', label: 'System ID', start: 85, end: 88, type: 'id' },
      { name: 'route_flag', label: 'Route Indicator', start: 88, end: 90, type: 'code' },
    ],
  },
  mivb_standard_90: {
    code: 'mivb_standard_90',
    name: 'MiVB Native Standard (90 chars)',
    recordLength: 90,
    description: 'Native Standard layout from the MiVoice Business Data Interface Specification.',
    configRequirements: 'Standard reporting with Extended Digit Length, Extended Time to Answer, and Meter Pulses disabled.',
    fields: [
      { name: 'long_call_flag', label: 'Long Call Flag', start: 0, end: 1, type: 'flag' },
      { name: 'date', label: 'Date (MM/DD)', start: 1, end: 6, type: 'date', required: true },
      { name: 'start_time', label: 'Start Time (HH:MM with optional P)', start: 7, end: 13, type: 'time', required: true },
      { name: 'duration', label: 'Call Duration (HH:MM:SS)', start: 14, end: 22, type: 'duration', required: true },
      { name: 'calling_party', label: 'Calling Party', start: 23, end: 27, type: 'party' },
      { name: 'attendant_flag', label: 'Attendant Flag', start: 28, end: 29, type: 'flag' },
      { name: 'time_to_answer', label: 'Time to Answer', start: 29, end: 32, type: 'code' },
      { name: 'dialed_digits', label: 'Digits Dialed', start: 33, end: 59, type: 'digits' },
      { name: 'completion_status', label: 'Completion / Call Type', start: 59, end: 60, type: 'flag' },
      { name: 'speed_forward_flag', label: 'Speed Call / Forward Flag', start: 60, end: 61, type: 'flag' },
      { name: 'called_party', label: 'Called Party', start: 61, end: 65, type: 'party' },
      { name: 'transfer_flag', label: 'Transfer / Conf Flag', start: 65, end: 66, type: 'flag' },
      { name: 'third_party', label: 'Third Party', start: 67, end: 71, type: 'party' },
      { name: 'account_code', label: 'Account Code', start: 72, end: 84, type: 'code' },
      { name: 'route_flag', label: 'Route Indicator', start: 84, end: 85, type: 'flag' },
      { name: 'system_id', label: 'System ID', start: 85, end: 88, type: 'id' },
      { name: 'precedence', label: 'Precedence (reserved)', start: 89, end: 90, type: 'code' },
    ],
  },
  extended_101: {
    code: 'extended_101',
    name: 'Extended Digit Length (101 chars)',
    recordLength: 101,
    description: '101-character MiVB SMDR format supporting 7-digit directory numbers and extended time-to-answer.',
    configRequirements: 'Extended Digit Length: Yes | Extended Time To Answer: Yes | ANI/DNIS: No | Call ID: No',
    fields: [
      { name: 'long_call_flag', label: 'Long Call Flag', start: 0, end: 1, type: 'flag' },
      { name: 'date', label: 'Date (MM/DD)', start: 1, end: 6, type: 'date', required: true },
      { name: 'start_time', label: 'Start Time (HH:MM)', start: 7, end: 12, type: 'time', required: true },
      { name: 'duration', label: 'Call Duration', start: 13, end: 23, type: 'duration', required: true },
      { name: 'calling_party', label: 'Calling Party (7-char)', start: 24, end: 31, type: 'party', required: true },
      { name: 'time_to_answer', label: 'Extended Time to Answer', start: 32, end: 36, type: 'code' },
      { name: 'called_party', label: 'Called Party (7-char)', start: 37, end: 44, type: 'party', required: true },
      { name: 'completion_status', label: 'Completion / Call Type', start: 45, end: 46, type: 'flag' },
      { name: 'dialed_digits', label: 'Digits Dialed', start: 47, end: 73, type: 'digits' },
      { name: 'transfer_flag', label: 'Transfer / Conf Flag', start: 74, end: 75, type: 'flag' },
      { name: 'third_party', label: 'Third Party (7-char)', start: 76, end: 83, type: 'party' },
      { name: 'account_code', label: 'Account Code', start: 84, end: 96, type: 'code' },
      { name: 'system_id', label: 'System ID', start: 97, end: 100, type: 'id' },
      { name: 'route_flag', label: 'Route Indicator', start: 100, end: 101, type: 'code' },
    ],
  },
  standard_112: {
    code: 'standard_112',
    name: 'Standard with ANI/DNIS (112 chars)',
    recordLength: 112,
    description: '112-character Standard SMDR record including 10-character ANI and 10-character DNIS fields.',
    configRequirements: 'Extended Digit Length: No | ANI/DNIS Reporting: Yes | Standardized Call ID: No',
    fields: [
      { name: 'long_call_flag', label: 'Long Call Flag', start: 0, end: 1, type: 'flag' },
      { name: 'date', label: 'Date (MM/DD)', start: 1, end: 6, type: 'date', required: true },
      { name: 'start_time', label: 'Start Time (HH:MM)', start: 7, end: 12, type: 'time', required: true },
      { name: 'duration', label: 'Call Duration (HH:MM:SS)', start: 13, end: 21, type: 'duration', required: true },
      { name: 'calling_party', label: 'Calling Party', start: 22, end: 26, type: 'party', required: true },
      { name: 'time_to_answer', label: 'Time to Answer', start: 27, end: 30, type: 'code' },
      { name: 'called_party', label: 'Called Party', start: 31, end: 35, type: 'party', required: true },
      { name: 'completion_status', label: 'Completion / Call Type', start: 36, end: 37, type: 'flag' },
      { name: 'dialed_digits', label: 'Digits Dialed', start: 38, end: 64, type: 'digits' },
      { name: 'transfer_flag', label: 'Transfer / Conf Flag', start: 65, end: 66, type: 'flag' },
      { name: 'third_party', label: 'Third Party', start: 67, end: 71, type: 'party' },
      { name: 'account_code', label: 'Account Code', start: 72, end: 84, type: 'code' },
      { name: 'system_id', label: 'System ID', start: 85, end: 88, type: 'id' },
      { name: 'ani', label: 'ANI / Caller ID', start: 89, end: 99, type: 'digits' },
      { name: 'dnis', label: 'DNIS', start: 100, end: 110, type: 'digits' },
      { name: 'route_flag', label: 'Route Indicator', start: 110, end: 112, type: 'code' },
    ],
  },
  extended_120: {
    code: 'extended_120',
    name: 'Extended Digit + ANI/DNIS (120 chars)',
    recordLength: 120,
    description: '120-character Extended Digit Length record with ANI/DNIS delivery.',
    configRequirements: 'Extended Digit Length: Yes | ANI/DNIS Reporting: Yes | Standardized Call ID: No',
    fields: [
      { name: 'long_call_flag', label: 'Long Call Flag', start: 0, end: 1, type: 'flag' },
      { name: 'date', label: 'Date (MM/DD)', start: 1, end: 6, type: 'date', required: true },
      { name: 'start_time', label: 'Start Time (HH:MM)', start: 7, end: 12, type: 'time', required: true },
      { name: 'duration', label: 'Call Duration', start: 13, end: 23, type: 'duration', required: true },
      { name: 'calling_party', label: 'Calling Party', start: 24, end: 31, type: 'party', required: true },
      { name: 'time_to_answer', label: 'Time to Answer', start: 32, end: 36, type: 'code' },
      { name: 'called_party', label: 'Called Party', start: 37, end: 44, type: 'party', required: true },
      { name: 'completion_status', label: 'Completion / Call Type', start: 45, end: 46, type: 'flag' },
      { name: 'dialed_digits', label: 'Digits Dialed', start: 47, end: 73, type: 'digits' },
      { name: 'transfer_flag', label: 'Transfer / Conf Flag', start: 74, end: 75, type: 'flag' },
      { name: 'third_party', label: 'Third Party', start: 76, end: 83, type: 'party' },
      { name: 'account_code', label: 'Account Code', start: 84, end: 96, type: 'code' },
      { name: 'system_id', label: 'System ID', start: 97, end: 100, type: 'id' },
      { name: 'ani', label: 'ANI / Caller ID', start: 101, end: 110, type: 'digits' },
      { name: 'dnis', label: 'DNIS', start: 111, end: 120, type: 'digits' },
    ],
  },
  standard_131: {
    code: 'standard_131',
    name: 'Standard with Call IDs (131 chars)',
    recordLength: 131,
    description: '131-character Standard SMDR with ANI/DNIS and Standardized Network / Call Identifiers.',
    configRequirements: 'Extended Digit Length: No | ANI/DNIS: Yes | Standardized Call ID: Yes | Extended Reporting: No',
    fields: [
      { name: 'long_call_flag', label: 'Long Call Flag', start: 0, end: 1, type: 'flag' },
      { name: 'date', label: 'Date (MM/DD)', start: 1, end: 6, type: 'date', required: true },
      { name: 'start_time', label: 'Start Time (HH:MM)', start: 7, end: 12, type: 'time', required: true },
      { name: 'duration', label: 'Call Duration (HH:MM:SS)', start: 13, end: 21, type: 'duration', required: true },
      { name: 'calling_party', label: 'Calling Party', start: 22, end: 26, type: 'party', required: true },
      { name: 'time_to_answer', label: 'Time to Answer', start: 27, end: 30, type: 'code' },
      { name: 'called_party', label: 'Called Party', start: 31, end: 35, type: 'party', required: true },
      { name: 'completion_status', label: 'Completion / Call Type', start: 36, end: 37, type: 'flag' },
      { name: 'dialed_digits', label: 'Digits Dialed', start: 38, end: 64, type: 'digits' },
      { name: 'transfer_flag', label: 'Transfer / Conf Flag', start: 65, end: 66, type: 'flag' },
      { name: 'third_party', label: 'Third Party', start: 67, end: 71, type: 'party' },
      { name: 'account_code', label: 'Account Code', start: 72, end: 84, type: 'code' },
      { name: 'system_id', label: 'System ID', start: 85, end: 88, type: 'id' },
      { name: 'ani', label: 'ANI / Caller ID', start: 89, end: 99, type: 'digits' },
      { name: 'dnis', label: 'DNIS', start: 100, end: 110, type: 'digits' },
      { name: 'call_identifier', label: 'Call Identifier', start: 111, end: 119, type: 'id' },
      { name: 'call_sequence_id', label: 'Sequence ID', start: 120, end: 121, type: 'code' },
      { name: 'associated_call_id', label: 'Associated Call ID', start: 122, end: 130, type: 'id' },
      { name: 'route_flag', label: 'Route Indicator', start: 130, end: 131, type: 'code' },
    ],
  },
  extended_139: {
    code: 'extended_139',
    name: 'Extended Digit + Call IDs (139 chars)',
    recordLength: 139,
    description: '139-character Extended Digit Length SMDR with ANI/DNIS and Standardized Call Identifiers.',
    configRequirements: 'Extended Digit Length: Yes | ANI/DNIS: Yes | Standardized Call ID: Yes | Extended Reporting: No',
    fields: [
      { name: 'long_call_flag', label: 'Long Call Flag', start: 0, end: 1, type: 'flag' },
      { name: 'date', label: 'Date (MM/DD)', start: 1, end: 6, type: 'date', required: true },
      { name: 'start_time', label: 'Start Time (HH:MM)', start: 7, end: 12, type: 'time', required: true },
      { name: 'duration', label: 'Call Duration', start: 13, end: 23, type: 'duration', required: true },
      { name: 'calling_party', label: 'Calling Party', start: 24, end: 31, type: 'party', required: true },
      { name: 'time_to_answer', label: 'Time to Answer', start: 32, end: 36, type: 'code' },
      { name: 'called_party', label: 'Called Party', start: 37, end: 44, type: 'party', required: true },
      { name: 'completion_status', label: 'Completion / Call Type', start: 45, end: 46, type: 'flag' },
      { name: 'dialed_digits', label: 'Digits Dialed', start: 47, end: 73, type: 'digits' },
      { name: 'transfer_flag', label: 'Transfer / Conf Flag', start: 74, end: 75, type: 'flag' },
      { name: 'third_party', label: 'Third Party', start: 76, end: 83, type: 'party' },
      { name: 'account_code', label: 'Account Code', start: 84, end: 96, type: 'code' },
      { name: 'system_id', label: 'System ID', start: 97, end: 100, type: 'id' },
      { name: 'ani', label: 'ANI / Caller ID', start: 101, end: 110, type: 'digits' },
      { name: 'dnis', label: 'DNIS', start: 111, end: 120, type: 'digits' },
      { name: 'call_identifier', label: 'Call Identifier', start: 121, end: 129, type: 'id' },
      { name: 'call_sequence_id', label: 'Sequence ID', start: 130, end: 131, type: 'code' },
      { name: 'associated_call_id', label: 'Associated Call ID', start: 131, end: 139, type: 'id' },
    ],
  },
  level1_169: {
    code: 'level1_169',
    name: 'Extended Reporting Level 1 (169 chars)',
    recordLength: 169,
    description: '169-character MiVB Extended Reporting Level 1 with expanded ANI/DNIS (20 chars) and Network OLI.',
    configRequirements: 'Extended Digit Length: Yes | Extended Reporting Level 1: Yes | Standardized Call ID: Yes',
    fields: [
      { name: 'long_call_flag', label: 'Long Call Flag', start: 0, end: 1, type: 'flag' },
      { name: 'date', label: 'Date (MM/DD)', start: 1, end: 6, type: 'date', required: true },
      { name: 'start_time', label: 'Start Time (HH:MM:SS)', start: 7, end: 15, type: 'time', required: true },
      { name: 'duration', label: 'Call Duration (HH:MM:SS)', start: 16, end: 24, type: 'duration', required: true },
      { name: 'calling_party', label: 'Calling Party', start: 25, end: 32, type: 'party', required: true },
      { name: 'time_to_answer', label: 'Extended Time to Answer', start: 33, end: 37, type: 'code' },
      { name: 'called_party', label: 'Called Party', start: 38, end: 45, type: 'party', required: true },
      { name: 'completion_status', label: 'Completion / Call Type', start: 46, end: 47, type: 'flag' },
      { name: 'dialed_digits', label: 'Digits Dialed', start: 48, end: 74, type: 'digits' },
      { name: 'transfer_flag', label: 'Transfer / Conf Flag', start: 75, end: 76, type: 'flag' },
      { name: 'third_party', label: 'Third Party', start: 77, end: 84, type: 'party' },
      { name: 'account_code', label: 'Account Code', start: 85, end: 97, type: 'code' },
      { name: 'system_id', label: 'System ID', start: 98, end: 101, type: 'id' },
      { name: 'ani', label: 'Extended ANI (20-char)', start: 102, end: 122, type: 'digits' },
      { name: 'dnis', label: 'Extended DNIS (20-char)', start: 123, end: 143, type: 'digits' },
      { name: 'call_identifier', label: 'Call Identifier', start: 144, end: 152, type: 'id' },
      { name: 'call_sequence_id', label: 'Sequence ID', start: 153, end: 154, type: 'code' },
      { name: 'associated_call_id', label: 'Associated Call ID', start: 155, end: 163, type: 'id' },
      { name: 'network_oli', label: 'Standardized Network OLI', start: 164, end: 169, type: 'code' },
    ],
  },
  level2_207: {
    code: 'level2_207',
    name: 'Extended Reporting Level 2 (207 chars)',
    recordLength: 207,
    description: 'Preferred 207-character MiVB Extended Reporting Level 1 & 2 profile with second-resolution start time, Call IDs, Network OLI, Location IDs, and External Hot-Desk data.',
    configRequirements: 'Extended Digit Length: Yes | Extended Reporting Level 1 & 2: Yes | Standardized Call ID: Yes | 24-Hr Time: Yes',
    fields: [
      { name: 'long_call_flag', label: 'Long Call Flag', start: 0, end: 1, type: 'flag' },
      { name: 'date', label: 'Date (MM/DD)', start: 1, end: 6, type: 'date', required: true },
      { name: 'start_time', label: 'Start Time (HH:MM:SS)', start: 7, end: 15, type: 'time', required: true },
      { name: 'duration', label: 'Call Duration (HH:MM:SS)', start: 16, end: 24, type: 'duration', required: true },
      { name: 'calling_party', label: 'Calling Party', start: 25, end: 32, type: 'party', required: true },
      { name: 'time_to_answer', label: 'Extended Time to Answer', start: 33, end: 37, type: 'code' },
      { name: 'called_party', label: 'Called Party', start: 38, end: 45, type: 'party', required: true },
      { name: 'completion_status', label: 'Completion / Call Type', start: 46, end: 47, type: 'flag' },
      { name: 'dialed_digits', label: 'Digits Dialed', start: 48, end: 74, type: 'digits' },
      { name: 'transfer_flag', label: 'Transfer / Conf Flag', start: 75, end: 76, type: 'flag' },
      { name: 'third_party', label: 'Third Party', start: 77, end: 84, type: 'party' },
      { name: 'account_code', label: 'Account Code', start: 85, end: 97, type: 'code' },
      { name: 'system_id', label: 'System ID', start: 98, end: 101, type: 'id' },
      { name: 'ani', label: 'Extended ANI (20-char)', start: 102, end: 122, type: 'digits' },
      { name: 'dnis', label: 'Extended DNIS (20-char)', start: 123, end: 143, type: 'digits' },
      { name: 'call_identifier', label: 'Call Identifier', start: 144, end: 152, type: 'id' },
      { name: 'call_sequence_id', label: 'Sequence ID', start: 153, end: 154, type: 'code' },
      { name: 'associated_call_id', label: 'Associated Call ID', start: 155, end: 163, type: 'id' },
      { name: 'network_oli', label: 'Standardized Network OLI', start: 164, end: 169, type: 'code' },
      { name: 'calling_location', label: 'Calling Location ID', start: 170, end: 178, type: 'text' },
      { name: 'called_location', label: 'Called Location ID', start: 179, end: 187, type: 'text' },
      { name: 'hot_desk_calling', label: 'Calling Ext Hot-Desk', start: 188, end: 197, type: 'party' },
      { name: 'hot_desk_called', label: 'Called Ext Hot-Desk', start: 198, end: 207, type: 'party' },
    ],
  },
  mivb_level2_207: {
    code: 'mivb_level2_207',
    name: 'MiVB Native Extended Level 2 (207 chars)',
    recordLength: 207,
    description:
      'Native 207-character MiVoice Business Data Interface Specification layout with Extended Reporting Level 1 & 2, HHHH:MM:SS duration, Digits Dialed before Called Party, Two B-Channel Transfer tags, Hot-Desk extensions, and Location IDs.',
    configRequirements:
      'Extended Digit Length: Yes | Extended Time To Answer: Yes | Extended Reporting L1 & L2: Yes | Standardized Call ID & Network OLI: Yes',
    fields: [
      { name: 'long_call_flag', label: 'Long Call Flag', start: 0, end: 1, type: 'flag' },
      { name: 'date', label: 'Date (MM/DD)', start: 1, end: 6, type: 'date', required: true },
      { name: 'start_time', label: 'Start Time (HH:MM:SS[A/P])', start: 7, end: 16, type: 'time', required: true },
      { name: 'duration', label: 'Call Duration (HHHH:MM:SS)', start: 17, end: 27, type: 'duration', required: true },
      { name: 'calling_party', label: 'Calling Party (7-char)', start: 28, end: 35, type: 'party', required: true },
      { name: 'attendant_flag', label: 'Attendant / Toll Flag', start: 35, end: 36, type: 'flag' },
      { name: 'time_to_answer', label: 'Extended Time to Answer', start: 36, end: 40, type: 'code' },
      { name: 'dialed_digits', label: 'Digits Dialed', start: 41, end: 67, type: 'digits' },
      { name: 'completion_status', label: 'Completion / Call Type', start: 67, end: 68, type: 'flag' },
      { name: 'speed_forward_flag', label: 'Speed Call / Forward Flag', start: 68, end: 69, type: 'flag' },
      { name: 'called_party', label: 'Called Party (7-char)', start: 69, end: 76, type: 'party', required: true },
      { name: 'transfer_flag', label: 'Transfer / Conf Flag', start: 76, end: 77, type: 'flag' },
      { name: 'linked_party', label: 'Linked / Attendant Info', start: 77, end: 85, type: 'text' },
      { name: 'third_party', label: 'Third Party (7-char)', start: 86, end: 93, type: 'party' },
      { name: 'account_code', label: 'Account Code', start: 94, end: 106, type: 'code' },
      { name: 'route_flag', label: 'Route Indicator', start: 106, end: 107, type: 'flag' },
      { name: 'system_id', label: 'System ID', start: 107, end: 110, type: 'id' },
      { name: 'precedence', label: 'Network / OLI Flag', start: 111, end: 112, type: 'flag' },
      { name: 'ani', label: 'Extended ANI (20-char)', start: 113, end: 133, type: 'digits' },
      { name: 'dnis', label: 'DNIS (10-char)', start: 134, end: 144, type: 'digits' },
      { name: 'suite_id', label: 'Suite Identifier', start: 145, end: 152, type: 'id' },
      { name: 'call_identifier', label: 'Call Identifier', start: 153, end: 161, type: 'id' },
      { name: 'call_sequence_id', label: 'Sequence ID', start: 162, end: 163, type: 'code' },
      { name: 'associated_call_id', label: 'Associated Call ID', start: 164, end: 172, type: 'id' },
      { name: 'tbct_indicator', label: 'Two B-Channel Transfer Flag', start: 172, end: 173, type: 'flag' },
      { name: 'tag_id', label: 'CO Tag Identifier', start: 173, end: 179, type: 'id' },
      { name: 'hot_desk_calling', label: 'Calling Ext Hot-Desk', start: 180, end: 187, type: 'party' },
      { name: 'hot_desk_called', label: 'Called Ext Hot-Desk', start: 188, end: 195, type: 'party' },
      { name: 'calling_location', label: 'Calling Location ID', start: 196, end: 201, type: 'text' },
      { name: 'called_location', label: 'Called Location ID', start: 202, end: 207, type: 'text' },
    ],
  },
};

export function encodeFixedWidthRecord(
  profileCode: string,
  values: Record<string, string>
): string {
  const profile = SMDR_PROFILES[profileCode] ?? SMDR_PROFILES.level2_207;
  const buf = Array<string>(profile.recordLength).fill(' ');
  for (const field of profile.fields) {
    const val = (values[field.name] ?? '').slice(0, field.end - field.start);
    for (let i = 0; i < val.length; i++) {
      buf[field.start + i] = val[i];
    }
  }
  return buf.join('');
}

export const RECOMMENDED_MIVB_SMDR_OPTIONS: Array<{
  option: string;
  recommended: string;
  rationale: string;
}> = [
  { option: 'SMDR Port Enabled', recommended: 'Yes', rationale: 'Activates TCP Port 1752 output stream on MiVB controller.' },
  { option: 'SMDR Real Time Reporting', recommended: 'Yes', rationale: 'Streams completed call records directly over TCP without OPS file lag.' },
  { option: 'SMDR File Transfer', recommended: 'No', rationale: 'Avoids duplicate SMDR generation alongside Real Time Reporting.' },
  { option: 'Report Incoming Calls', recommended: 'Yes', rationale: 'Required for complete inbound accounting and DNIS reports.' },
  { option: 'Report Outgoing Calls', recommended: 'Yes', rationale: 'Required for outbound tariff rating and toll fraud monitoring.' },
  { option: 'Report Internal Calls', recommended: 'Yes', rationale: 'Captures station-to-station calls and internal transfer legs.' },
  { option: 'Report Internal Unanswered Calls', recommended: 'Yes', rationale: 'Tracks missed internal calls and ring group overflows.' },
  { option: 'Extended Digit Length', recommended: 'Yes', rationale: 'Supports 7-digit extensions, trunk IDs, and cluster routing.' },
  { option: 'Extended Time To Answer', recommended: 'Yes', rationale: 'Provides 4-digit answer delay precision.' },
  { option: 'SMDR Extended Reporting Level 1', recommended: 'Yes', rationale: 'Enables 20-char ANI/DNIS and second-resolution start time.' },
  { option: 'SMDR Extended Reporting Level 2', recommended: 'Yes', rationale: 'Enables 207-char format with location IDs and hot-desk tracking.' },
  { option: 'ANI/DNIS/ISDN/CLASS Delivery', recommended: 'Yes', rationale: 'Delivers caller ID and DID/DNIS numbers for inbound matching.' },
  { option: 'Standardized Call ID Format', recommended: 'Yes', rationale: 'Required for multi-leg transfer and resilient cluster correlation.' },
  { option: 'Standardized Network OLI', recommended: 'Yes', rationale: 'Identifies network origin across clustered MiVB controllers.' },
  { option: 'Twenty-four Hour Time Reporting', recommended: 'Yes', rationale: 'Eliminates AM/PM ambiguity during midnight rollover.' },
  { option: 'Time Change Reporting', recommended: 'Yes', rationale: 'Emits explicit special records when controller clock is adjusted.' },
  { option: 'Report Account Codes', recommended: 'Yes', rationale: 'Enables project, client matter, and cost-center chargebacks.' },
  { option: 'MCD – Report Transfers', recommended: 'All', rationale: 'Reports every transfer leg for accurate end-to-end call reconstruction.' },
  { option: 'SMDR Record Transfer', recommended: 'Yes', rationale: 'Includes third-party and transfer flags in SMDR output.' },
  { option: 'System Identification', recommended: 'Unique 3-char ID', rationale: 'Distinguishes records across clustered or multi-site controllers.' },
];
