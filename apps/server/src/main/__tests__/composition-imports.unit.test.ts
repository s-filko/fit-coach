/**
 * claude-runtime-r1 T8c (AC-CR1-8c, D12): the composition root and the app layer import nothing of the LangGraph
 * runtime — no `infra/ai/graph` module and no LangChain package, statically or through `import()`. This is the plan's
 * T8c grep over src/main and src/app, kept as a test so it cannot regress.
 *
 * claude-runtime-r1 T13a (AC-CR1-13a): the old runtime is deleted — the plan's T13a grep for the two package families
 * over src, evals and scripts is empty. The patterns are built by concatenation so this file does not match itself.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

const SERVER = path.resolve(__dirname, '../../..');
const SRC = path.join(SERVER, 'src');
const SCANNED_DIRS = ['main', 'app'];
const LANG_CHAIN = ['@lang', 'chain'].join('');
const GRAPH_DIR = ['infra/ai/', 'graph'].join('');
/** T8c: what the composition must not name. */
const FORBIDDEN_IN_COMPOSITION = (line: string): boolean => line.includes(GRAPH_DIR) || line.includes(LANG_CHAIN);
/** T13a: the plan's grep for the two lower-case package names (case-sensitive, as grep is). */
const OLD_RUNTIME = new RegExp([['lang', 'chain'].join(''), ['lang', 'graph'].join('')].join('|'));

function tsFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === 'node_modules' ? [] : tsFiles(full);
    }
    return entry.name.endsWith('.ts') ? [full] : [];
  });
}

function linesMatching(files: string[], root: string, matches: (line: string) => boolean): string[] {
  return files.flatMap(file =>
    fs
      .readFileSync(file, 'utf8')
      .split('\n')
      .map((line, i) => ({ line, at: `${path.relative(root, file)}:${i + 1}` }))
      .filter(({ line }) => matches(line))
      .map(({ at, line }) => `${at}: ${line.trim()}`),
  );
}

describe('AC-CR1-8c — no LangGraph / LangChain in src/main and src/app (T8c)', () => {
  it('scans a non-empty set of files, this one included', () => {
    const files = SCANNED_DIRS.flatMap(d => tsFiles(path.join(SRC, d)));
    expect(files).toContain(__filename);
    expect(files.length).toBeGreaterThan(20);
  });

  it('no line names the graph directory or a LangChain package', () => {
    const files = SCANNED_DIRS.flatMap(d => tsFiles(path.join(SRC, d))).filter(file => file !== __filename);

    expect(linesMatching(files, SRC, FORBIDDEN_IN_COMPOSITION)).toEqual([]);
  });
});

describe('AC-CR1-13a — the old runtime is gone from src, evals and scripts (T13a)', () => {
  it('no line names either package family', () => {
    const files = ['src', 'evals', 'scripts'].flatMap(d => tsFiles(path.join(SERVER, d)));
    expect(files).toContain(__filename);

    expect(linesMatching(files, SERVER, line => OLD_RUNTIME.test(line))).toEqual([]);
  });
});
