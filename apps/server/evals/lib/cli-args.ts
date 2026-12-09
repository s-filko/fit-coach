/**
 * Shared CLI plumbing of the eval entry points (export.ts, the live harness, the judge) and the server scripts
 * (print-agent-context).
 */

/**
 * The value after `name` in `argv`, or undefined when the flag is absent. A flag that is present without a value (last
 * argument, or followed by another `--flag`) throws: it is never read as absent.
 */
export function flagValue(argv: readonly string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  if (index < 0) {
    return undefined;
  }
  const value = argv[index + 1];
  if (value === undefined || value.startsWith('--')) {
    throw new Error(`${name} needs a value`);
  }
  return value;
}

/** The value after `flag` in `process.argv`, or `fallback` when the flag is absent; a flag without a value throws. */
export function argValue(flag: string, fallback: string): string {
  return flagValue(process.argv, flag) ?? fallback;
}

/** Closes the app's DB pool (dynamic import: no pool is opened where none was used). */
export async function closePool(): Promise<void> {
  const { pool } = await import('@infra/db/drizzle');
  await pool.end();
}
