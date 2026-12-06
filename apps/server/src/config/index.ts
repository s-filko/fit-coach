import { z } from 'zod';

/**
 * Environment variables schema (config layer).
 *
 * SECURITY & ARCHITECTURE PRINCIPLES:
 * - All parameters are REQUIRED - no defaults in code
 * - All sensitive data must come from .env files only
 * - No hardcoded credentials or default values in source code
 * - Application fails fast if environment is not properly configured
 */
export const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']),
  LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal']).default('info'),
  PORT: z.string().transform(v => Number(v)),
  HOST: z.string(),
  DB_HOST: z.string(),
  DB_PORT: z.string(),
  DB_USER: z.string(),
  DB_PASSWORD: z.string(),
  DB_NAME: z.string(),
  BOT_API_KEY: z.string().min(1),
  TELEGRAM_TOKEN: z.string().min(1),
  // A tunable, not a secret (P5, D-A/D-12): how long a waiter for the per-userId
  // run mutex waits before rejecting with ThreadBusyError (HTTP 409).
  LLM_RUN_MUTEX_WAIT_MS: z.coerce.number().default(20000),
  // BR-LLM-011: how long llm_calls keeps the full request/response payload before
  // the prune drops it — the row's metadata (run_id, call_index, model,
  // latency, error) is never pruned, only these two columns null out. A tunable.
  LLM_CALLS_RETENTION_DAYS: z.coerce.number().positive().default(30),
  // Speech-to-text (voice-transcription plan, D2): the key is a genuinely
  // optional secret — unset = voice disabled, the server still boots, so a
  // missing key never breaks a deploy. The rest are tunables.
  AISTUDIO_API_KEY: z.string().optional(),
  STT_MODEL: z.string().min(1).default('gemini-3.8-flash'),
  STT_API_URL: z.string().url().default('https://generativelanguage.googleapis.com/v1beta'),
  // R3 (Task 3): 60 s — a 5-minute clip transcribes in ~5 s, but the first
  // cold call can be slower; the old 30 s cut off a 300 s clip mid-flight.
  STT_TIMEOUT_MS: z.coerce.number().positive().default(60000),
  // R2 (Task 3): generationConfig.maxOutputTokens — without a cap, a runaway
  // clip burned 65k output tokens / 155 s (live probe 2026-09-27).
  STT_MAX_OUTPUT_TOKENS: z.coerce.number().int().positive().default(4096),
  // Claude Agent SDK runtime (claude-runtime-r1 T2/T2b, AC-CR1-2b): the token
  // and the config dir are always required (no runtime flag); the rest are tunables.
  CLAUDE_CODE_OAUTH_TOKEN: z.string().min(1),
  COACH_AGENT_CONFIG_DIR: z
    .string()
    .min(1)
    .refine(v => v.startsWith('/'), { message: 'COACH_AGENT_CONFIG_DIR must be an absolute path' }),
  COACH_AGENT_MODEL: z.string().min(1).default('sonnet'),
  COACH_AGENT_EFFORT: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).default('low'),
  COACH_AGENT_MAX_TURNS: z.coerce.number().int().positive().default(8),
  // Background jobs (episode note, facts extraction) run on their own, cheaper model.
  COACH_AGENT_JOB_MODEL: z.string().min(1).default('haiku'),
});

export type Env = z.infer<typeof EnvSchema>;

export function loadConfig(): Env {
  const parsed = EnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(
      `Invalid environment configuration: ${issues}\n\n` +
        'Please ensure all required environment variables are set in your .env file.',
    );
  }
  return parsed.data;
}
