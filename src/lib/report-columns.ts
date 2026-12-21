// A saved layout can hide or reorder any column, including the group label.
const numericColumns = new Set([
  'Calls', 'Answered', 'Talk time', 'Duration', 'Carrier cost', 'Internal charge',
  'VAT', 'Total incl. VAT', 'Margin', 'Peak simultaneous calls', 'Peak occupied channels',
  'Channel capacity', 'Time at ≥80% capacity', 'Calls in interval', 'Channels in interval',
]);

export function isNumericReportColumn(column: string) {
  return numericColumns.has(column);
}

export function fixedReportGrouping(reportType: string, viewMode: string) {
  if (viewMode === 'usage' || viewMode === 'cost') return 'Site, trunk and destination';
  if (reportType === 'trunk_concurrency') return 'Controller and trunk';
  return null;
}
