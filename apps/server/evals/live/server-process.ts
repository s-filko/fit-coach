/**
 * The server under test as a child process (claude-runtime-r1 T10a): `src/index.ts` started with `.env.test`'s
 * values, the live database, a free port, the real subscription token and a fresh agent config directory.
 *
 * The child's environment is built from scratch (PATH, HOME, TMPDIR, LANG of this process, nothing else) and sets
 * every key of the server's config schema explicitly — a value, the schema's default, or empty for an optional key —
 * so a developer `.env` that `bootstrap` also loads (dotenv never overrides) cannot change the configuration under
 * test.
 *
 * The token is read from a file, passed only in the child's environment and scrubbed from the server log; it is never
 * printed, logged or written to the report.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { createWriteStream, existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';

import dotenv from 'dotenv';

import { EnvSchema } from '@config/index';

export interface AgentSettings {
  model: string;
  effort: string;
  maxTurns: number;
  jobModel: string;
}

/** Waiters for a busy user give up after this long, so two parallel posts answer 409 while the first still runs. */
export const LIVE_RUN_MUTEX_WAIT_MS = 1000;

/** The variables a child process inherits from this one. */
const INHERITED = ['PATH', 'HOME', 'TMPDIR', 'LANG'] as const;

export function loadEnvFile(path: string): Record<string, string> {
  if (!existsSync(path)) {
    throw new Error(`Env file not found: ${path}`);
  }
  return dotenv.parse(readFileSync(path));
}

/** The subscription token from its file; throws when the file is missing or empty. The value is never logged. */
export function readToken(path: string): string {
  if (!existsSync(path)) {
    throw new Error(`Token file not found: ${path} (create it with the output of \`claude setup-token\`)`);
  }
  const token = readFileSync(path, 'utf8').trim();
  if (token === '') {
    throw new Error(`Token file is empty: ${path}`);
  }
  return token;
}

export function inheritedEnv(source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of INHERITED) {
    const value = source[key];
    if (value !== undefined) {
      out[key] = value;
    }
  }
  return out;
}

/** The schema's default for a key, or undefined when the key has none. */
export function schemaDefault(key: keyof typeof EnvSchema.shape): string | undefined {
  const parsed = EnvSchema.shape[key].safeParse(undefined);
  return parsed.success && parsed.data !== undefined ? String(parsed.data) : undefined;
}

export interface ServerEnvInput {
  /** `.env.test`'s values. */
  fileEnv: Record<string, string>;
  dbName: string;
  port: number;
  token: string;
  configDir: string;
  agent: AgentSettings;
  inherited: Record<string, string>;
}

/** The child's whole environment. Pure. */
export function buildServerEnv(input: ServerEnvInput): Record<string, string> {
  const overrides: Record<string, string> = {
    DB_NAME: input.dbName,
    PORT: String(input.port),
    HOST: '127.0.0.1',
    CLAUDE_CODE_OAUTH_TOKEN: input.token,
    COACH_AGENT_CONFIG_DIR: input.configDir,
    COACH_AGENT_MODEL: input.agent.model,
    COACH_AGENT_EFFORT: input.agent.effort,
    COACH_AGENT_MAX_TURNS: String(input.agent.maxTurns),
    COACH_AGENT_JOB_MODEL: input.agent.jobModel,
    LLM_RUN_MUTEX_WAIT_MS: String(LIVE_RUN_MUTEX_WAIT_MS),
  };
  const env: Record<string, string> = { ...input.inherited };
  for (const key of Object.keys(EnvSchema.shape) as Array<keyof typeof EnvSchema.shape>) {
    const value = overrides[key] ?? input.fileEnv[key] ?? schemaDefault(key);
    if (value === undefined) {
      if (!EnvSchema.shape[key].safeParse(undefined).success) {
        throw new Error(`${key} is required by the server config and is not in the env file`);
      }
      env[key] = '';
      continue;
    }
    env[key] = value;
  }
  return env;
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const address = srv.address();
      srv.close(() =>
        typeof address === 'object' && address !== null ? resolve(address.port) : reject(new Error('no port')),
      );
    });
  });
}

export interface RunningServer {
  baseUrl: string;
  stop(): Promise<void>;
}

/** Replaces every occurrence of the secret in a chunk of output. */
export function scrub(text: string, secret: string): string {
  return secret === '' ? text : text.split(secret).join('[token]');
}

async function waitForHealth(baseUrl: string, child: ChildProcess, timeoutMs: number, logPath: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`The server exited with code ${child.exitCode} before it was healthy; see ${logPath}`);
    }
    try {
      const res = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(2000) });
      if (res.status === 200) {
        return;
      }
    } catch {
      // not listening yet
    }
    await new Promise(r => setTimeout(r, 500));
  }
  throw new Error(`The server was not healthy within ${timeoutMs / 1000} s; see ${logPath}`);
}

/** Starts `src/index.ts` with the given environment; resolves once `/health` answers 200. */
export async function startServer(opts: {
  serverRoot: string;
  env: Record<string, string>;
  port: number;
  logPath: string;
  token: string;
  healthTimeoutMs?: number;
}): Promise<RunningServer> {
  const log = createWriteStream(opts.logPath, { flags: 'a' });
  const child = spawn(join(opts.serverRoot, 'node_modules', '.bin', 'tsx'), ['src/index.ts'], {
    cwd: opts.serverRoot,
    env: opts.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const pipe = (chunk: Buffer): void => {
    log.write(scrub(chunk.toString('utf8'), opts.token));
  };
  child.stdout.on('data', pipe);
  child.stderr.on('data', pipe);
  const baseUrl = `http://127.0.0.1:${opts.port}`;
  const stop = async (): Promise<void> => {
    if (child.exitCode === null) {
      const exited = new Promise<void>(resolve => child.once('exit', () => resolve()));
      child.kill('SIGTERM');
      const timer = setTimeout(() => child.kill('SIGKILL'), 10_000);
      await exited;
      clearTimeout(timer);
    }
    await new Promise<void>(resolve => log.end(resolve));
  };
  try {
    await waitForHealth(baseUrl, child, opts.healthTimeoutMs ?? 120_000, opts.logPath);
  } catch (err) {
    await stop();
    throw err;
  }
  return { baseUrl, stop };
}
