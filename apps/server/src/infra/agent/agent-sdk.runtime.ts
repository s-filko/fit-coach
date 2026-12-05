import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import type { McpSdkServerConfigWithInstance, Options, query } from '@anthropic-ai/claude-agent-sdk';

import type {
  CoachAssistantUsage,
  CoachRateLimit,
  CoachRuntime,
  CoachToolCall,
  CoachTurn,
  CoachTurnResult,
  CoachUsage,
} from '@domain/conversation/ports';

/** The SDK `query` function; tests inject a fake async generator instead. */
export type AgentQueryFn = typeof query;

export type AgentTurn = CoachTurn<McpSdkServerConfigWithInstance>;

export interface AgentRuntimeEnv {
  /** Personal-subscription token (`claude setup-token`). */
  oauthToken: string;
  /** Dedicated Claude config dir, never logged in (claude-runtime-r1 D1). */
  configDir: string;
}

export interface AgentSdkRuntimeDeps {
  query: AgentQueryFn;
  env: AgentRuntimeEnv;
  /** Environment the child process inherits (minus the Claude/Anthropic variables). */
  processEnv: NodeJS.ProcessEnv;
}

export const MCP_SERVER_NAME = 'coach';
const STRIPPED_ENV = /^(CLAUDE_CODE_|ANTHROPIC_|CLAUDECODE$)/;

interface SdkUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
}

function mapUsage(u: SdkUsage | undefined): CoachUsage {
  return {
    inputTokens: u?.input_tokens ?? 0,
    outputTokens: u?.output_tokens ?? 0,
    cacheCreationInputTokens: u?.cache_creation_input_tokens ?? 0,
    cacheReadInputTokens: u?.cache_read_input_tokens ?? 0,
  };
}

function toolResultText(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .map(part =>
        part && typeof part === 'object' && (part as { type?: string }).type === 'text'
          ? (part as { text: string }).text
          : JSON.stringify(part),
      )
      .join('\n');
  }
  return JSON.stringify(content);
}

/**
 * Coach runtime on the Claude Agent SDK (claude-runtime-r1 T1): one `query()`
 * per turn. Every unexpected state (MCP server down, tool list drift, error
 * result, missing init/result) throws — nothing is degraded silently.
 */
export class AgentSdkRuntime implements CoachRuntime<McpSdkServerConfigWithInstance> {
  /** Empty working directory of every agent process, created once. */
  readonly cwd: string;

  constructor(private readonly deps: AgentSdkRuntimeDeps) {
    this.cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'coach-agent-cwd-'));
  }

  private childEnv(): Record<string, string> {
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(this.deps.processEnv)) {
      if (v !== undefined && !STRIPPED_ENV.test(k)) {
        env[k] = v;
      }
    }
    env.CLAUDE_CODE_OAUTH_TOKEN = this.deps.env.oauthToken;
    env.CLAUDE_CONFIG_DIR = this.deps.env.configDir;
    env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = '1';
    return env;
  }

  private buildOptions(turn: AgentTurn): Options {
    return {
      systemPrompt: turn.systemPrompt,
      tools: [],
      mcpServers: { [MCP_SERVER_NAME]: turn.mcpServer },
      strictMcpConfig: true,
      settingSources: [],
      allowedTools: turn.allowedTools,
      permissionMode: 'dontAsk',
      persistSession: true,
      model: turn.model,
      effort: turn.effort,
      maxTurns: turn.maxTurns,
      cwd: this.cwd,
      env: this.childEnv(),
      ...(turn.resume ? { resume: turn.sessionId } : { sessionId: turn.sessionId }),
    };
  }

  private checkInit(msg: { tools: string[]; mcp_servers: { name: string; status: string }[] }, turn: AgentTurn): void {
    for (const s of msg.mcp_servers) {
      if (s.status !== 'connected') {
        throw new Error(`Agent runtime: MCP server "${s.name}" is not connected (status: ${s.status})`);
      }
    }
    const got = [...msg.tools].sort();
    const want = [...turn.allowedTools].sort();
    if (got.length !== want.length || got.some((t, i) => t !== want[i])) {
      const extra = got.filter(t => !want.includes(t));
      const missing = want.filter(t => !got.includes(t));
      throw new Error(
        `Agent runtime: init tool list differs from allowedTools (unexpected: [${extra.join(', ')}], missing: [${missing.join(', ')}])`,
      );
    }
  }

  async run(turn: AgentTurn): Promise<CoachTurnResult> {
    const stream = this.deps.query({ prompt: turn.userMessage, options: this.buildOptions(turn) });

    let sawInit = false;
    const toolCalls: CoachToolCall[] = [];
    const assistantUsage: CoachAssistantUsage[] = [];
    let rateLimit: CoachRateLimit | null = null;

    for await (const msg of stream) {
      switch (msg.type) {
        case 'system':
          if (msg.subtype === 'init') {
            this.checkInit(msg, turn);
            sawInit = true;
          }
          break;
        case 'assistant': {
          const text: string[] = [];
          for (const block of msg.message.content) {
            if (block.type === 'text') {
              text.push(block.text);
            } else if (block.type === 'tool_use') {
              toolCalls.push({ id: block.id, name: block.name, input: block.input, result: '', isError: false });
            }
          }
          assistantUsage.push({ text: text.join(''), model: msg.message.model, ...mapUsage(msg.message.usage) });
          break;
        }
        case 'user': {
          const { content } = msg.message;
          if (!Array.isArray(content)) {
            break;
          }
          for (const block of content) {
            if (block.type !== 'tool_result') {
              continue;
            }
            const call = toolCalls.find(c => c.id === block.tool_use_id);
            if (!call) {
              throw new Error(`Agent runtime: tool_result for unknown tool_use id ${block.tool_use_id}`);
            }
            call.result = toolResultText(block.content);
            call.isError = block.is_error === true;
          }
          break;
        }
        case 'rate_limit_event': {
          const i = msg.rate_limit_info;
          rateLimit = {
            status: i.status,
            ...(i.rateLimitType !== undefined && { rateLimitType: i.rateLimitType }),
            ...(i.resetsAt !== undefined && { resetsAt: i.resetsAt }),
            ...(i.utilization !== undefined && { utilization: i.utilization }),
          };
          break;
        }
        case 'result': {
          if (!sawInit) {
            throw new Error('Agent runtime: result arrived without an init message');
          }
          if (msg.subtype !== 'success' || msg.is_error) {
            const errors = 'errors' in msg ? msg.errors : [];
            let detail = '(no details)';
            if (errors.length > 0) {
              detail = errors.join('; ');
            } else if (msg.subtype === 'success') {
              detail = msg.result;
            }
            throw new Error(`Agent runtime: turn failed (${msg.subtype}): ${detail}`);
          }
          return {
            sessionId: msg.session_id,
            replyText: msg.result,
            toolCalls,
            assistantUsage,
            totalUsage: mapUsage(msg.usage),
            costUsd: msg.total_cost_usd,
            durationMs: msg.duration_ms,
            durationApiMs: msg.duration_api_ms,
            numTurns: msg.num_turns,
            rateLimit,
          };
        }
        default:
          break;
      }
    }
    throw new Error(
      sawInit
        ? 'Agent runtime: stream ended without a result message'
        : 'Agent runtime: stream ended without an init message',
    );
  }
}
