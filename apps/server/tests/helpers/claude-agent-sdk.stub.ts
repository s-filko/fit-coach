/**
 * Jest stand-in for `@anthropic-ai/claude-agent-sdk`, mapped in jest.config.cjs. The real package is ESM-only
 * (`import.meta`) and cannot be loaded by the CommonJS ts-jest pipeline. Only the two MCP builders the server code
 * imports as values are provided, and they do what the real ones do structurally: `tool` returns the definition,
 * `createSdkMcpServer` wraps it in the in-process server config. Nothing here talks to a model or a process.
 */
export function tool(
  name: string,
  description: string,
  inputSchema: Record<string, unknown>,
  handler: (args: never, extra: unknown) => Promise<unknown>,
): { name: string; description: string; inputSchema: Record<string, unknown>; handler: typeof handler } {
  return { name, description, inputSchema, handler };
}

export function createSdkMcpServer(options: { name: string; tools?: unknown[] }): {
  type: 'sdk';
  name: string;
  instance: { tools: unknown[] };
} {
  return { type: 'sdk', name: options.name, instance: { tools: options.tools ?? [] } };
}

/**
 * The SDK's `query` and `getSessionInfo` exist here so the composition root can be built under jest (claude-runtime-r1
 * T8c); calling either throws. A test that runs a turn through the composition root maps the SDK module to
 * `scripted-sdk-module.ts` instead.
 */
export function query(): never {
  throw new Error('claude-agent-sdk stub: query() is not available under jest; map the SDK to scripted-sdk-module');
}

export function getSessionInfo(): never {
  throw new Error(
    'claude-agent-sdk stub: getSessionInfo() is not available under jest; map the SDK to scripted-sdk-module',
  );
}
