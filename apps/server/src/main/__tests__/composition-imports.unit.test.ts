/**
 * claude-runtime-r1 T8c (AC-CR1-8c, D12): the composition root and the app layer import nothing of the LangGraph
 * runtime — no `infra/ai/graph` module and no `@langchain/*` package, statically or through `import()`. This is the
 * plan's `grep -rn "infra/ai/graph\|@langchain" src/main src/app` check, kept as a test so it cannot regress.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

const SRC = path.resolve(__dirname, '../..');
const SCANNED_DIRS = ['main', 'app'];
const FORBIDDEN = /infra\/ai\/graph|@langchain/;

function tsFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return tsFiles(full);
    }
    return entry.name.endsWith('.ts') ? [full] : [];
  });
}

describe('no LangGraph / LangChain in src/main and src/app (T8c)', () => {
  it('scans a non-empty set of files, this one included', () => {
    const files = SCANNED_DIRS.flatMap(d => tsFiles(path.join(SRC, d)));
    expect(files).toContain(__filename);
    expect(files.length).toBeGreaterThan(20);
  });

  it('no line names infra/ai/graph or @langchain', () => {
    const hits = SCANNED_DIRS.flatMap(d => tsFiles(path.join(SRC, d)))
      .filter(file => file !== __filename)
      .flatMap(file =>
        fs
          .readFileSync(file, 'utf8')
          .split('\n')
          .map((line, i) => ({ line, at: `${path.relative(SRC, file)}:${i + 1}` }))
          .filter(({ line }) => FORBIDDEN.test(line))
          .map(({ at, line }) => `${at}: ${line.trim()}`),
      );

    expect(hits).toEqual([]);
  });
});
