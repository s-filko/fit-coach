import { readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';

import type { SessionFiles } from './types';

/** Every path under `dir` whose file name is `name`. */
function findFiles(dir: string, name: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      out.push(...findFiles(path, name));
    } else if (entry === name) {
      out.push(path);
    }
  }
  return out;
}

/** The SDK keeps a session as `<config dir>/projects/<cwd key>/<session id>.jsonl`; this deletes it (a lost volume). */
export function createSessionFiles(configDir: string): SessionFiles {
  return {
    async delete(sessionId) {
      const files = findFiles(configDir, `${sessionId}.jsonl`);
      if (files.length === 0) {
        throw new Error(`No session file ${sessionId}.jsonl under ${configDir}`);
      }
      for (const file of files) {
        rmSync(file);
      }
    },
  };
}
