/** Resolves "T+1", "T-1", "T" (today +/- n days) to YYYY-MM-DD. Other values are returned unchanged. */
export function resolveRelativeDate(value: string | undefined, now: Date = new Date()): string | undefined {
  if (!value) return undefined;
  const match = /^T\s*([+-]\s*\d+)?$/i.exec(value.trim());
  if (!match) return value.trim();
  const offset = match[1] ? parseInt(match[1].replace(/\s+/g, ''), 10) : 0;
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
}
