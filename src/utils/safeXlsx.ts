import * as XLSX from 'xlsx';

export const MAX_EXCEL_FILE_BYTES = 25 * 1024 * 1024; // 25 MB safety ceiling against ReDoS / zip-bomb DoS
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Strips prototype-pollution keys from any parsed object/array graph returned by SheetJS.
 */
export function sanitizeSpreadsheetRecord<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeSpreadsheetRecord(item)) as unknown as T;
  }
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    const cleanObj: Record<string, unknown> = Object.create(null);
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (FORBIDDEN_KEYS.has(k)) continue;
      cleanObj[k] = sanitizeSpreadsheetRecord(v);
    }
    return { ...cleanObj } as T;
  }
  return value;
}

/**
 * Validates size ceiling and parses an Excel buffer safely with SheetJS.
 */
export function safeReadXlsxWorkbook(
  data: ArrayBuffer | Uint8Array,
  options?: XLSX.ParsingOptions
): XLSX.WorkBook {
  const byteLength = data instanceof ArrayBuffer ? data.byteLength : data.byteLength;
  if (byteLength > MAX_EXCEL_FILE_BYTES) {
    throw new Error(
      `El archivo Excel supera el tamaño máximo seguro (${Math.round(
        MAX_EXCEL_FILE_BYTES / (1024 * 1024)
      )} MB).`
    );
  }
  const wb = XLSX.read(data, options);
  // Strip any unexpected __proto__/constructor/prototype properties on sheet maps
  if (wb && Array.isArray(wb.SheetNames)) {
    wb.SheetNames = wb.SheetNames.filter((name) => !FORBIDDEN_KEYS.has(name));
  }
  return wb;
}

export function safeSheetToJsonRows<T = Record<string, unknown>>(
  sheet: XLSX.WorkSheet,
  options?: XLSX.Sheet2JSONOpts
): T[] {
  const raw = XLSX.utils.sheet_to_json<T>(sheet, options);
  return raw.map((row) => sanitizeSpreadsheetRecord(row));
}
