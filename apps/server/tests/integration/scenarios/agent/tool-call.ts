/**
 * Test helpers for the agent MCP tools (claude-runtime-r1 T11a-T11c).
 *
 * `callTool` does what the MCP layer does before a handler runs: it validates the arguments against the tool's input
 * schema (unknown keys are stripped, a schema violation comes back as an error result and the handler is not called),
 * then calls the real handler. Tests therefore exercise the schema the model sees, not a hand-built argument object.
 */
import { z } from 'zod';

import type { IEmbeddingService, IExerciseRepository } from '@domain/training/ports';

export interface ToolDefinitionLike {
  name: string;
  inputSchema: unknown;
  handler: unknown;
}

export interface ToolCallResult {
  text: string;
  isError: boolean;
  /** True when the arguments failed the input schema and the handler was never called. */
  rejectedBySchema: boolean;
}

interface HandlerResult {
  content: { type: string; text?: string }[];
  isError?: boolean;
}

/** The tool definitions an in-process MCP server built by `buildCoachMcpServer` holds (what the CLI is offered). */
export function serverTools(server: unknown): ToolDefinitionLike[] {
  const tools = (server as { instance?: { tools?: unknown } }).instance?.tools;
  if (!Array.isArray(tools)) {
    throw new Error('test setup: the MCP server exposes no instance.tools');
  }
  return tools as ToolDefinitionLike[];
}

function findTool(tools: readonly ToolDefinitionLike[], name: string): ToolDefinitionLike {
  const found = tools.find(t => t.name === name);
  if (!found) {
    throw new Error(`No tool named ${name}; have: ${tools.map(t => t.name).join(', ')}`);
  }
  return found;
}

export function inputSchemaOf(tools: readonly ToolDefinitionLike[], name: string): z.ZodObject<z.ZodRawShape> {
  return z.object(findTool(tools, name).inputSchema as z.ZodRawShape);
}

/** The tool's input schema as JSON Schema text (what the model is shown). */
export function schemaText(tools: readonly ToolDefinitionLike[], name: string): string {
  return JSON.stringify(z.toJSONSchema(inputSchemaOf(tools, name)));
}

export async function callTool(
  tools: readonly ToolDefinitionLike[],
  name: string,
  args: Record<string, unknown>,
): Promise<ToolCallResult> {
  const parsed = inputSchemaOf(tools, name).safeParse(args);
  if (!parsed.success) {
    return { text: `Input validation error: ${parsed.error.message}`, isError: true, rejectedBySchema: true };
  }
  const handler = findTool(tools, name).handler as (a: unknown, extra: unknown) => Promise<HandlerResult>;
  const result = await handler(parsed.data, {});
  return {
    text: result.content.map(c => c.text ?? '').join('\n'),
    isError: result.isError === true,
    rejectedBySchema: false,
  };
}

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

/** Every distinct uuid in a reply text. */
export function uuidsIn(text: string): string[] {
  return [...new Set(text.match(UUID_RE) ?? [])];
}

/**
 * Semantic search cannot run on the test database (the ONNX model does not load inside jest's vm context and the
 * seeded exercises carry no vectors; see the T5 suite). The vector step is replaced by a word match over the real
 * catalog rows: a row is a hit when its name contains every word of the text last passed to `embed`. Everything else
 * on the repository is the real one.
 */
export function catalogWithWordSearch(exerciseRepo: IExerciseRepository): {
  exerciseRepository: IExerciseRepository;
  embeddingService: IEmbeddingService;
} {
  let lastText = '';
  const words = (s: string): string[] => s.toLowerCase().match(/[a-z]+/g) ?? [];
  const embeddingService = {
    embed: async (text: string): Promise<number[]> => {
      lastText = text;
      return [0];
    },
    embedBatch: async (texts: string[]): Promise<number[][]> => {
      lastText = texts[texts.length - 1] ?? '';
      return texts.map(() => [0]);
    },
  } as unknown as IEmbeddingService;
  const exerciseRepository = Object.assign(Object.create(exerciseRepo) as IExerciseRepository, {
    searchByEmbedding: async (_vector: number[], opts?: { limit?: number }) => {
      const query = words(lastText);
      return (await exerciseRepo.findAllWithMuscles())
        .filter(e => query.length > 0 && query.every(w => words(e.name).includes(w)))
        .slice(0, opts?.limit ?? 10);
    },
  });
  return { exerciseRepository, embeddingService };
}
