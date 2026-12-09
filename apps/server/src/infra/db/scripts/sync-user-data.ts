/**
 * Interactive user data sync between environments (local ↔ dev ↔ prod).
 *
 * Transfers workout sessions, conversation history and closed agent sessions
 * for a specific user, identified by Telegram ID in each environment. Skips
 * records already present in the target (idempotent — safe to run multiple
 * times). The copy logic is `sync-user-data.core.ts`; this file is the CLI.
 *
 * Configure environments in sync.config.ts before running.
 *
 * Run: npm run db:sync
 *
 * For dev/prod: open SSH tunnel first:
 *   ssh -L 5433:localhost:5432 filko.dev -N &
 */

import * as readline from 'readline';
import { spawn, type ChildProcess } from 'child_process';
import * as net from 'net';

import { drizzle } from 'drizzle-orm/node-postgres';
import { and, eq } from 'drizzle-orm';
import { Pool } from 'pg';

import * as schema from '@infra/db/schema';

import {
  type AgentSessionsSyncPlan,
  type ConversationSyncPlan,
  executeSyncPlan,
  buildSyncPlan,
  type SessionsSyncPlan,
  type SyncDb,
} from './sync-user-data.core';
import { type EnvConfig, type EnvName, syncConfig } from './sync.config';

// ─── Terminal UI ──────────────────────────────────────────────────────────────

const c = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  cyan: '\x1b[36m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  red: '\x1b[31m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  white: '\x1b[37m',
};

function print(msg: string) {
  process.stdout.write(msg + '\n');
}

function header(msg: string) {
  print(`\n${c.bold}${c.cyan}${msg}${c.reset}`);
}

function info(label: string, value: string) {
  print(`  ${c.dim}${label}:${c.reset} ${value}`);
}

function success(msg: string) {
  print(`  ${c.green}✓${c.reset} ${msg}`);
}

function warn(msg: string) {
  print(`  ${c.yellow}⚠${c.reset}  ${msg}`);
}

function noop(msg: string) {
  print(`  ${c.dim}–${c.reset} ${msg}`);
}

function separator() {
  print(`${c.dim}${'─'.repeat(60)}${c.reset}`);
}

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

function ask(question: string): Promise<string> {
  return new Promise(resolve => rl.question(question, resolve));
}

async function askChoice<T extends string>(
  prompt: string,
  choices: { key: string; label: string; value: T }[],
): Promise<T> {
  print(`\n${c.bold}${prompt}${c.reset}`);
  for (const ch of choices) {
    print(`  ${c.cyan}[${ch.key}]${c.reset} ${ch.label}`);
  }

  while (true) {
    const answer = (await ask(`\n  Your choice: `)).trim().toLowerCase();
    const match = choices.find(ch => ch.key.toLowerCase() === answer);
    if (match) return match.value;
    warn(`Invalid choice "${answer}". Try again.`);
  }
}

async function confirm(prompt: string): Promise<boolean> {
  const answer = (await ask(`\n  ${c.bold}${prompt}${c.reset} ${c.dim}[y/N]${c.reset} `)).trim().toLowerCase();
  return answer === 'y' || answer === 'yes';
}

// ─── SSH Tunnel ───────────────────────────────────────────────────────────────

function isPortOpen(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const socket = net.connect(port, '127.0.0.1');
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
    socket.setTimeout(500, () => {
      socket.destroy();
      resolve(false);
    });
  });
}

async function resolveContainerIp(sshHost: string, containerName: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const proc = spawn(
      'ssh',
      [
        '-o',
        'StrictHostKeyChecking=no',
        sshHost,
        `docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' ${containerName}`,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );

    let out = '';
    proc.stdout?.on('data', (d: Buffer) => {
      out += d.toString();
    });
    proc.on('close', code => {
      const ip = out.trim();
      if (code !== 0 || !ip) {
        reject(new Error(`Cannot resolve IP for container "${containerName}" on ${sshHost}`));
      } else {
        resolve(ip);
      }
    });
  });
}

async function openTunnel(cfg: NonNullable<EnvConfig['ssh']>): Promise<ChildProcess | null> {
  // Check if port is already open (manually opened tunnel)
  const alreadyOpen = await isPortOpen(cfg.localPort);
  if (alreadyOpen) {
    success(`SSH tunnel already active on localhost:${cfg.localPort}`);
    return null;
  }

  // Resolve container IP dynamically — never hardcode
  print(`  Resolving ${cfg.containerName} on ${cfg.host}…`);
  const containerIp = await resolveContainerIp(cfg.host, cfg.containerName);
  success(`Container IP: ${containerIp}`);

  print(`  Opening SSH tunnel → localhost:${cfg.localPort}…`);

  const proc = spawn(
    'ssh',
    [
      '-N',
      '-L',
      `${cfg.localPort}:${containerIp}:${cfg.remotePort}`,
      '-o',
      'StrictHostKeyChecking=no',
      '-o',
      'ExitOnForwardFailure=yes',
      '-o',
      'ServerAliveInterval=10',
      '-o',
      'ServerAliveCountMax=3',
      cfg.host,
    ],
    { stdio: 'ignore', detached: false },
  );

  // Register immediately so signal handlers can kill it if we die before it opens.
  // No detached — child process is tied to this Node process and dies with it.
  activeTunnels.push(proc);

  proc.on('exit', code => {
    const idx = activeTunnels.indexOf(proc);
    if (idx !== -1) activeTunnels.splice(idx, 1);
    if (code !== null && code !== 0) {
      warn(`SSH tunnel exited unexpectedly (code ${code})`);
    }
  });

  // Wait up to 5s for port to become available
  for (let i = 0; i < 10; i++) {
    await new Promise(r => setTimeout(r, 500));
    if (await isPortOpen(cfg.localPort)) {
      success(`SSH tunnel open on localhost:${cfg.localPort}`);
      return proc;
    }
  }

  proc.kill();
  throw new Error(`SSH tunnel to ${cfg.host} failed to open on localhost:${cfg.localPort}`);
}

// ─── DB ───────────────────────────────────────────────────────────────────────

function makeDb(url: string) {
  const pool = new Pool({ connectionString: url });
  return { db: drizzle(pool, { schema }), pool };
}

async function resolveUser(db: SyncDb, telegramId: string, envLabel: string): Promise<string | null> {
  const [account] = await db
    .select({ userId: schema.userAccounts.userId })
    .from(schema.userAccounts)
    .where(and(eq(schema.userAccounts.provider, 'telegram'), eq(schema.userAccounts.providerUserId, telegramId)));

  return account?.userId ?? null;
}

// ─── Display preview ──────────────────────────────────────────────────────────

function displayConversationPreview(preview: ConversationSyncPlan) {
  header('Conversation history preview');

  if (preview.toInsert.length === 0) {
    noop(`All ${preview.sourceTotal} turns already synced — nothing to transfer`);
    return;
  }

  info('Total in source', String(preview.sourceTotal));
  info('Already in target', `${c.dim}${preview.alreadySynced}${c.reset} ${c.dim}(will skip)${c.reset}`);
  info('Will transfer', `${c.green}${preview.toInsert.length} turns${c.reset}`);

  // Show first and last turn date
  const first = preview.toInsert[0];
  const last = preview.toInsert[preview.toInsert.length - 1];
  if (first && last) {
    info('Date range', `${fmt(first.createdAt)} → ${fmt(last.createdAt)}`);
  }

  const byMode = new Map<string, number>();
  for (const t of preview.toInsert) {
    byMode.set(t.mode, (byMode.get(t.mode) ?? 0) + 1);
  }
  info('By mode', [...byMode.entries()].map(([m, n]) => `${m}:${c.green}${n}${c.reset}`).join('  '));
}

function displayAgentSessionsPreview(preview: AgentSessionsSyncPlan) {
  header('Agent sessions preview');

  if (preview.skippedOpen > 0) {
    info(
      'Open in source',
      `${c.dim}${preview.skippedOpen} (never copied: its SDK session file stays in the source)${c.reset}`,
    );
  }
  if (preview.toInsert.length === 0) {
    noop(`All ${preview.sourceTotal - preview.skippedOpen} closed sessions already synced — nothing to transfer`);
    return;
  }
  info('Already in target', `${c.dim}${preview.alreadySynced}${c.reset} ${c.dim}(will skip)${c.reset}`);
  info('Will transfer', `${c.green}${preview.toInsert.length} closed sessions${c.reset}`);
}

function displaySessionsPreview(preview: SessionsSyncPlan) {
  header('Workout sessions preview');

  if (preview.sessionsToInsert.length === 0) {
    noop(`All ${preview.sourceTotal} sessions already synced — nothing to transfer`);
    return;
  }

  info('Total in source', String(preview.sourceTotal));
  info('Already in target', `${c.dim}${preview.alreadySynced}${c.reset} ${c.dim}(will skip)${c.reset}`);
  info(
    'Will transfer',
    `${c.green}${preview.sessionsToInsert.length} sessions, ${preview.exerciseCount} exercises, ${preview.setCount} sets${c.reset}`,
  );

  for (const { session: s, exercises } of preview.sessionDetails) {
    const statusColor = s.status === 'completed' ? c.green : s.status === 'in_progress' ? c.yellow : c.dim;
    print('');
    print(
      `  ${c.bold}${fmt(s.startedAt)}${c.reset}  ` +
        `${statusColor}${s.status}${c.reset}  ` +
        `${c.dim}${s.durationMinutes ? `${s.durationMinutes} min` : '—'}${c.reset}`,
    );

    if (exercises.length === 0) {
      print(`    ${c.dim}(no exercises recorded)${c.reset}`);
    }

    for (const { exerciseName, sets } of exercises) {
      // Compact sets: "10×40 9×40 8×40"
      const setsStr = sets
        .map(st => {
          const d = st.setData as Record<string, unknown>;
          if (d['type'] === 'isometric') {
            const sec = d['durationSeconds'] ?? d['duration'];
            return sec ? `${sec}s` : '?s';
          }
          if (d['type'] === 'cardio_distance') {
            const dist = d['distance'] != null ? `${d['distance']}${d['distanceUnit'] ?? 'km'}` : null;
            const dur =
              d['duration'] != null
                ? Number(d['duration']) > 0
                  ? `${Math.round(Number(d['duration']) / 60)}min`
                  : '?min'
                : null;
            const incline = d['inclinePct'] != null ? `${d['inclinePct']}%` : null;
            return [dist, dur, incline].filter(Boolean).join(' ');
          }
          if (d['type'] === 'cardio_duration') {
            const dur = d['duration'] != null ? `${Math.round(Number(d['duration']) / 60)}min` : '?min';
            return dur;
          }
          const reps = d['reps'] ?? '?';
          const weight = d['weight'];
          return weight && Number(weight) > 0 ? `${reps}×${weight}` : `${reps}`;
        })
        .join('  ');

      print(`    ${c.cyan}•${c.reset} ${exerciseName.padEnd(32)} ` + `${c.dim}${setsStr || '—'}${c.reset}`);
    }
  }
}

function fmt(date: Date | null | undefined): string {
  if (!date) return 'N/A';
  return date.toISOString().replace('T', ' ').slice(0, 16);
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function run(): Promise<void> {
  print(`\n${c.bold}${c.magenta}╔══════════════════════════════════════╗${c.reset}`);
  print(`${c.bold}${c.magenta}║      FitCoach Data Sync Wizard       ║${c.reset}`);
  print(`${c.bold}${c.magenta}╚══════════════════════════════════════╝${c.reset}`);

  const envNames = Object.keys(syncConfig) as EnvName[];

  // ── Step 1: choose direction ───────────────────────────────────────────────
  const sourceEnv = await askChoice<EnvName>(
    'Select SOURCE environment (copy FROM):',
    envNames.map((k, i) => ({ key: String(i + 1), label: syncConfig[k].label, value: k })),
  );

  const targetChoices = envNames.filter(k => k !== sourceEnv);
  const targetEnv = await askChoice<EnvName>(
    'Select TARGET environment (copy TO):',
    targetChoices.map((k, i) => ({ key: String(i + 1), label: syncConfig[k].label, value: k })),
  );

  const srcCfg: EnvConfig = syncConfig[sourceEnv];
  const tgtCfg: EnvConfig = syncConfig[targetEnv];

  separator();
  print(`  ${c.bold}Direction:${c.reset} ${c.cyan}${srcCfg.label}${c.reset} → ${c.green}${tgtCfg.label}${c.reset}`);

  // ── Step 2: open tunnels + connect ────────────────────────────────────────
  header('Connecting to databases…');

  let srcConn: ReturnType<typeof makeDb>;
  let tgtConn: ReturnType<typeof makeDb>;
  const tunnels: ChildProcess[] = [];

  try {
    if (srcCfg.ssh) {
      const t = await openTunnel(srcCfg.ssh);
      if (t) tunnels.push(t);
    }
    if (tgtCfg.ssh) {
      const t = await openTunnel(tgtCfg.ssh);
      if (t) tunnels.push(t);
    }

    srcConn = makeDb(srcCfg.dbUrl);
    tgtConn = makeDb(tgtCfg.dbUrl);
    await srcConn.pool.query('SELECT 1');
    success(`Connected to ${srcCfg.label}`);
    await tgtConn.pool.query('SELECT 1');
    success(`Connected to ${tgtCfg.label}`);
  } catch (err) {
    tunnels.forEach(t => t.kill());
    const msg = err instanceof Error ? err.message : String(err);
    print(`\n  ${c.red}✗ Connection failed: ${msg}${c.reset}`);
    process.exit(1);
  }

  const sourceUserId = await resolveUser(srcConn.db, srcCfg.telegramId, srcCfg.label);
  if (!sourceUserId) {
    print(`\n  ${c.red}✗ No user found in ${srcCfg.label} for Telegram ID: ${srcCfg.telegramId}${c.reset}`);
    print(`  ${c.dim}Check sync.config.ts — telegramId must match user_accounts.provider_user_id${c.reset}`);
    await cleanup(srcConn, tgtConn, tunnels);
    process.exit(1);
  }
  success(`Source user resolved: ${c.dim}${sourceUserId.slice(0, 8)}…${c.reset}`);

  const targetUserId = await resolveUser(tgtConn.db, tgtCfg.telegramId, tgtCfg.label);
  if (!targetUserId) {
    print(`\n  ${c.red}✗ No user found in ${tgtCfg.label} for Telegram ID: ${tgtCfg.telegramId}${c.reset}`);
    print(`  ${c.dim}Check sync.config.ts — user must be registered in the target env (start the bot once)${c.reset}`);
    await cleanup(srcConn, tgtConn, tunnels);
    process.exit(1);
  }
  success(`Target user resolved: ${c.dim}${targetUserId.slice(0, 8)}…${c.reset}`);

  // ── Step 3: build and display the plan ─────────────────────────────────────
  header('Analyzing differences…');

  const plan = await buildSyncPlan(srcConn.db, tgtConn.db, sourceUserId, targetUserId);
  displaySessionsPreview(plan.sessions);
  displayAgentSessionsPreview(plan.agentSessions);
  displayConversationPreview(plan.conversation);

  // ── Step 4: check if there's anything to do ────────────────────────────────
  const nothingToDo =
    plan.conversation.toInsert.length === 0 &&
    plan.sessions.sessionsToInsert.length === 0 &&
    plan.agentSessions.toInsert.length === 0;

  if (nothingToDo) {
    print('');
    separator();
    print(`\n  ${c.green}${c.bold}Everything is already in sync. Nothing to transfer.${c.reset}\n`);
    await cleanup(srcConn, tgtConn, tunnels);
    return;
  }

  // ── Step 5: confirm ────────────────────────────────────────────────────────
  separator();
  const ok = await confirm(`Proceed with sync to ${c.green}${tgtCfg.label}${c.reset}?`);

  if (!ok) {
    print(`\n  ${c.yellow}Aborted.${c.reset}\n`);
    await cleanup(srcConn, tgtConn, tunnels);
    return;
  }

  // ── Step 6: execute ────────────────────────────────────────────────────────
  header('Syncing…');

  await executeSyncPlan(tgtConn.db, plan, targetUserId);
  success(
    `Inserted ${plan.sessions.sessionsToInsert.length} workout sessions (${plan.sessions.sourceExercises.length} exercises, ` +
      `${plan.sessions.sourceSets.length} sets), ${plan.agentSessions.toInsert.length} agent sessions, ` +
      `${plan.conversation.toInsert.length} conversation turns`,
  );

  print('');
  separator();
  print(`\n  ${c.bold}${c.green}Sync complete.${c.reset}\n`);

  await cleanup(srcConn, tgtConn, tunnels);
}

async function cleanup(
  srcConn: ReturnType<typeof makeDb>,
  tgtConn: ReturnType<typeof makeDb>,
  tunnels: ChildProcess[] = [],
): Promise<void> {
  rl.close();
  await srcConn.pool.end();
  await tgtConn.pool.end();
  tunnels.forEach(t => t.kill());
}

// Track all tunnels globally so signal handlers can clean them up
const activeTunnels: ChildProcess[] = [];

function killTunnels() {
  for (const t of activeTunnels) {
    try {
      t.kill();
    } catch {}
  }
  activeTunnels.length = 0;
}

process.on('exit', killTunnels);
process.on('SIGINT', () => {
  killTunnels();
  process.exit(130);
});
process.on('SIGTERM', () => {
  killTunnels();
  process.exit(143);
});
process.on('uncaughtException', err => {
  print(`\n  ${c.red}✗ Unexpected error: ${err.message}${c.reset}\n`);
  killTunnels();
  process.exit(1);
});

run().catch((err: unknown) => {
  const msg = err instanceof Error ? err.message : String(err);
  print(`\n  ${c.red}✗ Unexpected error: ${msg}${c.reset}\n`);
  killTunnels();
  process.exit(1);
});
