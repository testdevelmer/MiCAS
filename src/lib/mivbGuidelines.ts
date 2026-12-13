export interface MivbSmdrOptionRule {
  field: string;
  defaultVal: string;
  requiredVal: string;
  notes: string;
}

export const MIVB_SMDR_GOLDEN_RULES: MivbSmdrOptionRule[] = [
  {
    field: 'Account Code Reporting for Internal Calls',
    defaultVal: 'No',
    requiredVal: 'Yes',
    notes: 'Required for accurate reporting of Account Codes',
  },
  {
    field: 'ANI/DNIS/ISDN/CLASS Number Delivery Reporting',
    defaultVal: 'No',
    requiredVal: 'Yes',
    notes: 'Required to populate and report on the ANI and DNIS SMDR fields',
  },
  {
    field: 'DASS II - Call Charge Information Provided',
    defaultVal: 'No',
    requiredVal: '',
    notes: '',
  },
  {
    field: 'Extended Digit Length',
    defaultVal: 'No',
    requiredVal: 'Yes',
    notes: 'Required for accurate reporting of devices and durations',
  },
  {
    field: 'Extended Time To Answer',
    defaultVal: 'No',
    requiredVal: 'Yes',
    notes: 'Required for accurately reporting on Time To Answer',
  },
  {
    field: 'External Hot Desk User Reporting',
    defaultVal: 'No',
    requiredVal: '',
    notes: '',
  },
  {
    field: 'Location Information Reporting',
    defaultVal: 'No',
    requiredVal: '',
    notes: '',
  },
  {
    field: 'MCD - Report Transfers',
    defaultVal: 'No',
    requiredVal: 'All',
    notes: 'Required for accurate reporting of transfers',
  },
  {
    field: 'Network Format',
    defaultVal: 'No',
    requiredVal: 'Yes',
    notes:
      'This is required in a Network ACD environment. If your configuration includes Path Gateways and Agent Gateways, having this set to "No" will result in all Agent calls showing as Non-ACD',
  },
  {
    field: 'Number of destination address digits to mask',
    defaultVal: '0',
    requiredVal: '',
    notes: '',
  },
  {
    field: 'OLI Node ID Format for Incoming Trunk Calls',
    defaultVal: 'No',
    requiredVal: '',
    notes: '',
  },
  {
    field: 'Path Reporting for Internal ACD2 Calls',
    defaultVal: 'No',
    requiredVal: 'Yes',
    notes: 'Required for accurate reporting of calls made into a Path internally',
  },
  {
    field: 'Report Account Codes',
    defaultVal: 'No',
    requiredVal: 'Yes',
    notes: 'Required for the accurate reporting of Account Codes',
  },
  {
    field: 'Report Attendant Name',
    defaultVal: 'No',
    requiredVal: 'Yes',
    notes: 'Required for accurate reporting of Attendant Consoles',
  },
  {
    field: 'Report Incoming Calls',
    defaultVal: 'No',
    requiredVal: 'Yes',
    notes: 'Required for the accurate reporting of Incoming Calls',
  },
  {
    field: 'Report Internal Calls',
    defaultVal: 'No',
    requiredVal: 'Yes',
    notes: 'Required for the accurate reporting of Internal Calls',
  },
  {
    field: 'Report Internal Unanswered Calls',
    defaultVal: 'No',
    requiredVal: 'No/Yes',
    notes:
      'The majority of customers will not need this set to "Yes", but there are some business cases where depending on the reports being run, this will need to be set to "Yes"',
  },
  {
    field: 'Report Meter Pulses',
    defaultVal: 'No',
    requiredVal: 'No',
    notes:
      "This setting will append 5 '0's' to the digits dialed column of the SMDR record and can cause reporting inaccuracies",
  },
  {
    field: 'Report Outgoing Calls',
    defaultVal: 'No',
    requiredVal: 'Yes',
    notes: 'Required for the accurate reporting of Outbound Calls',
  },
  {
    field: 'SMDR Extended Reporting Level 1',
    defaultVal: 'No',
    requiredVal: 'Yes',
    notes: 'Required for accurate reporting',
  },
  {
    field: 'SMDR Extended Reporting Level 2',
    defaultVal: 'No',
    requiredVal: 'Yes',
    notes: 'Required for accurate reporting',
  },
  {
    field: 'SMDR File Transfer',
    defaultVal: 'No',
    requiredVal: '',
    notes: '',
  },
  {
    field: 'SMDR Meter Unit Per Station',
    defaultVal: 'No',
    requiredVal: 'No',
    notes: "'No' is required as a 'Yes' setting changes the SMDR records and can cause inaccurate reports",
  },
  {
    field: 'SMDR Port Enabled',
    defaultVal: 'No',
    requiredVal: 'Yes',
    notes: '',
  },
  {
    field: 'SMDR Real Time Reporting',
    defaultVal: 'No',
    requiredVal: '',
    notes: '',
  },
  {
    field: 'SMDR Record Transfer',
    defaultVal: 'No',
    requiredVal: 'Yes',
    notes: 'Required for the accurate reporting of Outbound Call Transfers',
  },
  {
    field: 'Standardized Call ID Format',
    defaultVal: 'No',
    requiredVal: 'Yes',
    notes:
      'Required to populate the Call ID and Associated Call ID fields in SMDR. MCX uses these to link records across a clustered PBX environment',
  },
  {
    field: 'Standardized Network OLI',
    defaultVal: 'No',
    requiredVal: 'Yes',
    notes: 'Required for accurate reporting',
  },
  {
    field: 'Suite Services Reporting',
    defaultVal: 'No',
    requiredVal: '',
    notes: '',
  },
  {
    field: 'Suppress Initial SMDR Record with Account Code Entered Timer',
    defaultVal: '5',
    requiredVal: '',
    notes: '',
  },
  {
    field: 'System Identification',
    defaultVal: '0',
    requiredVal: 'Any number from 0 to 999',
    notes: 'This is a required field based on Standardized Network OLI being enabled',
  },
  {
    field: 'Tag Call Identifier',
    defaultVal: '',
    requiredVal: '',
    notes: '',
  },
  {
    field: 'Tag Call Reporting',
    defaultVal: 'No',
    requiredVal: '',
    notes: '',
  },
  {
    field: 'Time Change Reporting',
    defaultVal: 'No',
    requiredVal: 'Yes',
    notes: 'Required to identify time changes by the MiVB',
  },
  {
    field: 'Twenty-four Hour Time Reporting',
    defaultVal: 'No',
    requiredVal: 'Yes',
    notes: 'Required for accurate duration reporting',
  },
  {
    field: 'Two B-Channel Transfer Reporting',
    defaultVal: 'No',
    requiredVal: '',
    notes: '',
  },
];
