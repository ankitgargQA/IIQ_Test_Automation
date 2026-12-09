const seen = new Set<string>();

/** Prints a message once per process (test files are re-loaded by every worker). */
export function warnOnce(message: string): void {
  if (seen.has(message)) return;
  seen.add(message);
  // eslint-disable-next-line no-console
  console.warn(`[framework] ${message}`);
}
