export type ExportFormat = 'xlsx' | 'pdf' | 'csv';

export interface ExportResultsOptions {
  roundId: string;
  format: ExportFormat;
}

export interface ExportEvaluationsOptions {
  roundId?: string;
  roomId?: string;
  format: ExportFormat;
  includeCriteria?: boolean;
}

export interface ExportSubmissionsOptions {
  roundId?: string;
  roomId?: string;
  format: ExportFormat;
  includeHistory?: boolean;
}

export interface ExportOverviewOptions {
  eventId?: string;
  format: 'xlsx' | 'pdf';
}

/**
 * Sanitizes cell values to prevent spreadsheet formula injection.
 * If a cell string starts with '=', '+', '-', '@', '\t', or '\r',
 * it is prefixed with a single quote (') so that spreadsheet applications
 * strictly treat the value as plain text.
 */
export function sanitizeCellValue(val: unknown): string | number | boolean {
  if (val === null || val === undefined) return '';
  if (typeof val === 'number') return isNaN(val) ? '' : val;
  if (typeof val === 'boolean') return val;

  const str = String(val);
  const formulaTriggers = ['=', '+', '-', '@', '\t', '\r'];
  if (
    str.length > 0 &&
    (formulaTriggers.includes(str[0]) ||
      (str.trimStart().length > 0 && formulaTriggers.includes(str.trimStart()[0])))
  ) {
    return "'" + str;
  }
  return str;
}
