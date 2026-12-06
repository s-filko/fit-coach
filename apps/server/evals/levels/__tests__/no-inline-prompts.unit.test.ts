import { execFileSync } from 'node:child_process';
import path from 'node:path';

describe('no inline prompt text outside src/infra/ai/prompts (ADR-0013 §5, BR-LLM-009)', () => {
  // The code that talks to the model outside prompts/: the agent runtime (its tools, ops, jobs and context
  // loaders) and the user-facing message catalog (claude-runtime-r1 T13a: graph/, context/ and tools/ are gone).
  const scanDirs = [
    path.resolve(__dirname, '../../../src/infra/agent'),
    path.resolve(__dirname, '../../../src/infra/ai/messages'),
  ];

  function grep(pattern: string): string[] {
    try {
      return execFileSync('grep', ['-rnE', pattern, ...scanDirs, '--include=*.ts', '--exclude-dir=__tests__'], {
        encoding: 'utf8',
      })
        .trim()
        .split('\n')
        .filter(Boolean);
    } catch (err) {
      if ((err as { status?: number }).status === 1) {
        return [];
      } // grep: no matches
      throw err;
    }
  }

  it('has no SystemMessage built from a literal', () => {
    expect(grep('new SystemMessage\\(\\s*[\'"`]')).toEqual([]);
  });

  it('has no === HEADER === prompt text', () => {
    expect(grep('[\'"`]=== [A-Z ]+')).toEqual([]);
  });

  it('has no role: system message with literal content', () => {
    expect(grep("role: 'system', content: ['\"`]")).toEqual([]);
  });
});
