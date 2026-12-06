/** One structured log line: fields first, then the message (the pino call shape). */
export type LogFn = (obj: Record<string, unknown>, msg: string) => void;

/**
 * The log the agent runtime, the coach turn service, the session service and the close jobs write to. The app's pino
 * logger satisfies it; a dependency that needs fewer levels takes a `Pick` of it.
 */
export interface LogPort {
  info: LogFn;
  warn: LogFn;
  error: LogFn;
}
