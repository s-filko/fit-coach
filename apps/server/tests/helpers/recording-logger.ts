/**
 * A logger that records what it is given, per level, for assertions on what a service logged. The one test logger of
 * the agent suites: the coach turn harness, the close jobs and the agent session service take its `logger`.
 */
export interface LogLine {
  obj: Record<string, unknown>;
  msg: string;
}

export interface RecordingLogger {
  logger: {
    info: (obj: Record<string, unknown>, msg: string) => void;
    warn: (obj: Record<string, unknown>, msg: string) => void;
    error: (obj: Record<string, unknown>, msg: string) => void;
  };
  info: LogLine[];
  warn: LogLine[];
  error: LogLine[];
}

export function recordingLogger(): RecordingLogger {
  const info: LogLine[] = [];
  const warn: LogLine[] = [];
  const error: LogLine[] = [];
  return {
    logger: {
      info: (obj, msg) => {
        info.push({ obj, msg });
      },
      warn: (obj, msg) => {
        warn.push({ obj, msg });
      },
      error: (obj, msg) => {
        error.push({ obj, msg });
      },
    },
    info,
    warn,
    error,
  };
}
