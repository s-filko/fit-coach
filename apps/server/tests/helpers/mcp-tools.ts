/**
 * The one test emulation of the MCP layer around the coach tools (claude-runtime-r1 T11a-T11e), used by the direct
 * tool suites and by the scripted SDK query (`scripted-query.ts`).
 *
 * `callTool` does what the MCP layer does around a handler: it validates the arguments against the tool's input
 * schema (unknown keys are stripped; a violation comes back as an error result and the handler is not called), calls
 * the real handler, and reports a handler that throws as an error result carrying the error's message. Tests therefore
 * exercise the schema the model sees and get what the model would get.
 */
import { z } from 'zod';

/**
 * A tool as `buildCoachMcpServer` builds it: name, input schema (a zod raw shape) and handler. The handler is typed per
 * tool by the SDK, so it is held as `unknown` here and called with the arguments its own schema parsed.
 */
export interface ToolDefinitionLike {
  name: string;
  inputSchema: z.ZodRawShape;
  handler: unknown;
}

type ToolHandler = (
  args: unknown,
  extra: unknown,
) => Promise<{ content: { type: string; text?: string }[]; isError?: boolean }>;

export interface ToolCallResult {
  text: string;
  isError: boolean;
  /** True when the arguments failed the input schema and the handler was never called. */
  rejectedBySchema: boolean;
}

/** The tools an in-process MCP server holds (what the CLI is offered); the jest SDK stub keeps them on `instance`. */
export function serverTools(server: unknown): ToolDefinitionLike[] {
  const tools = (server as { instance?: { tools?: unknown } } | undefined)?.instance?.tools;
  if (!Array.isArray(tools)) {
    throw new Error('test setup: the MCP server exposes no instance.tools');
  }
  return tools as ToolDefinitionLike[];
}

export function findTool(tools: readonly ToolDefinitionLike[], name: string): ToolDefinitionLike {
  const found = tools.find(t => t.name === name);
  if (!found) {
    throw new Error(`No tool named ${name}; have: ${tools.map(t => t.name).join(', ')}`);
  }
  return found;
}

/** The tool's input schema as JSON Schema text (what the model is shown). */
export function schemaText(tools: readonly ToolDefinitionLike[], name: string): string {
  return JSON.stringify(z.toJSONSchema(z.object(findTool(tools, name).inputSchema)));
}

export async function callTool(
  tools: readonly ToolDefinitionLike[],
  name: string,
  args: Record<string, unknown>,
): Promise<ToolCallResult> {
  const tool = findTool(tools, name);
  const parsed = z.object(tool.inputSchema).safeParse(args);
  if (!parsed.success) {
    return { text: `Input validation error: ${parsed.error.message}`, isError: true, rejectedBySchema: true };
  }
  try {
    const result = await (tool.handler as ToolHandler)(parsed.data, {});
    return {
      text: result.content.map(c => c.text ?? '').join('\n'),
      isError: result.isError === true,
      rejectedBySchema: false,
    };
  } catch (err) {
    // The MCP layer reports a thrown handler to the model as an error result.
    return { text: (err as Error).message, isError: true, rejectedBySchema: false };
  }
}
