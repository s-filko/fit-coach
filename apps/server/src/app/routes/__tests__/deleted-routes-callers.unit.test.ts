/**
 * claude-runtime-r1 T13d (D20): the evidence that no client calls the routes T13d deletes, as a test. Scans every
 * non-test source file of the web app (`apps/webapp/src`) and the bot (`apps/bot`, without `node_modules`) for a
 * request to a deleted path. The positive controls prove the scan reads the clients' real request code, so an empty
 * result cannot come from scanning nothing.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const APPS = path.resolve(__dirname, '../../../../..');
const SOURCE = /\.(ts|tsx|js|jsx|mjs|cjs)$/;
const TEST = /(__tests__|\.test\.|\.spec\.)/;

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist' || entry === 'coverage' || entry.startsWith('.')) {
      continue;
    }
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...sourceFiles(full));
    } else if (SOURCE.test(entry) && !TEST.test(full)) {
      out.push(full);
    }
  }
  return out;
}

const webapp = sourceFiles(path.join(APPS, 'webapp/src')).map(f => ({ f, text: readFileSync(f, 'utf8') }));
const bot = sourceFiles(path.join(APPS, 'bot')).map(f => ({ f, text: readFileSync(f, 'utf8') }));

/** A string / template literal holding a path, then everything up to the end of the call's options. */
const DELETED_WEBAPP_PATHS: Array<[string, RegExp]> = [
  ['POST /session/:id/complete', /\/session\/[^'"`\s]*\/complete\b/],
  ['POST /session/:id/skip', /\/session\/[^'"`\s]*\/skip\b/],
  ['GET /session/:id', /['"`]\/session\/\$\{[^}]+\}['"`]/],
  ['POST /session/:id/exercise', /\/session\/[^'"`\s]*\/exercise\b/],
  ['POST /session/:id/set', /\/session\/[^'"`\s]*\/set['"`?]/],
  ['GET /session/history', /\/session\/history\b/],
  ['POST /session/:id/recommend', /\/recommend\b/],
  ['POST /plan', /['"`]\/plan['"`]\s*,\s*\{[^}]*method\s*:\s*['"`]POST/s],
];
const DELETED_BOT_PATHS: Array<[string, RegExp]> = [
  ['GET /api/bot/user/:id', /\/api\/bot\/user\//],
  ['test.plugin endpoints', /['"`]\/test(-config|-di|-profile-save)?['"`]/],
];

describe('AC-CR1-13d — no client calls a route T13d deletes (D20)', () => {
  it('the scan reads the clients’ request code (positive controls)', () => {
    expect(webapp.length).toBeGreaterThan(0);
    expect(bot.length).toBeGreaterThan(0);
    const all = (files: typeof webapp) => files.map(x => x.text).join('\n');
    expect(all(webapp)).toContain("'/session/active'");
    expect(all(webapp)).toContain("'/session/start'");
    expect(all(webapp)).toMatch(/\/session\/\$\{[^}]+\}\/begin/);
    expect(all(webapp)).toMatch(/\/session\/\$\{[^}]+\}\/plan/);
    expect(all(bot)).toContain("'/api/bot/chat'");
    expect(all(bot)).toContain("'/api/bot/user'");
  });

  it.each(DELETED_WEBAPP_PATHS)('the web app does not call %s', (_name, pattern) => {
    expect(webapp.filter(x => pattern.test(x.text)).map(x => path.relative(APPS, x.f))).toEqual([]);
  });

  it.each(DELETED_BOT_PATHS)('the bot does not call %s', (_name, pattern) => {
    expect(bot.filter(x => pattern.test(x.text)).map(x => path.relative(APPS, x.f))).toEqual([]);
  });
});
