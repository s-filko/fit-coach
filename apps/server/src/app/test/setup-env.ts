import path from 'path';

import dotenv from 'dotenv';

/**
 * Load environment variables BEFORE any modules are imported
 * This runs before setupFilesAfterEnv
 */
const envFile = `.env.${process.env.NODE_ENV ?? 'test'}`;
const envPath = path.resolve(process.cwd(), envFile);

dotenv.config({ path: envPath });

// Agent runtime settings are always required by the config (claude-runtime-r1 T2b). Tests never call the
// model, so dummy values are enough; a real value in .env.test wins.
process.env.CLAUDE_CODE_OAUTH_TOKEN ??= 'test-token-not-used';
process.env.COACH_AGENT_CONFIG_DIR ??= '/tmp/coach-agent-test';
