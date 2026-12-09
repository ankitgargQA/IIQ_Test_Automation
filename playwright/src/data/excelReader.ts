import * as XLSX from 'xlsx';

export type RawRow = Record<string, string>;

const workbookCache = new Map<string, XLSX.WorkBook>();

function norm(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

/** Reads a sheet as an array of {header: cell} objects (all values trimmed strings, empty rows dropped). */
export function readSheet(file: string, sheetName: string): RawRow[] {
  let wb = workbookCache.get(file);
  if (!wb) {
    wb = XLSX.readFile(file);
    workbookCache.set(file, wb);
  }
  const ws = wb.Sheets[sheetName];
  if (!ws) {
    throw new Error(`Sheet "${sheetName}" not found in ${file}. Available sheets: ${wb.SheetNames.join(', ')}`);
  }
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, { defval: '', raw: false });
  return rows
    .map((r) => {
      const clean: RawRow = {};
      for (const [k, v] of Object.entries(r)) clean[k.trim()] = String(v ?? '').trim();
      return clean;
    })
    .filter((r) => Object.values(r).some((v) => v !== ''));
}

/**
 * Header-tolerant cell lookup: matches the first column whose normalised header STARTS WITH the
 * normalised alias, so "Preconditions" matches "Preconditions / Data Setup" and
 * "End Date" matches "End Date (T+n = today+n days)".
 */
export function pick(row: RawRow, alias: string): string {
  const wanted = norm(alias);
  const exact = Object.keys(row).find((k) => norm(k) === wanted);
  const key = exact ?? Object.keys(row).find((k) => norm(k).startsWith(wanted));
  return key ? row[key] : '';
}

/** First non-empty value among several possible header names. */
export function pickFirst(row: RawRow, ...aliases: string[]): string {
  for (const alias of aliases) {
    const value = pick(row, alias);
    if (value) return value;
  }
  return '';
}

export function splitList(value: string, separator: RegExp = /;/): string[] {
  return value
    .split(separator)
    .map((s) => s.trim())
    .filter(Boolean);
}
