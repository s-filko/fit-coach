/**
 * A replacement for the whole `@anthropic-ai/claude-agent-sdk` module whose `query` / `getSessionInfo` are one shared
 * scripted query (`scripted-query.ts`), for tests that build the REAL composition root (claude-runtime-r1 T8c) and run
 * a turn through it. Only the model and the CLI process are replaced; the MCP builders are the jest stub's.
 *
 * Usage (the factory must be inline, jest hoists it):
 *
 *   jest.mock('@anthropic-ai/claude-agent-sdk', () =>
 *     jest.requireActual('../../helpers/scripted-sdk-module').scriptedSdkModule(),
 *   );
 *   const scripted = scriptedSdk(); // the ScriptedQuery the composition root's runtime calls
 */
import type * as Stub from './claude-agent-sdk.stub';
import { createScriptedQuery, type ScriptedQuery } from './scripted-query';

export interface ScriptedSdkModule {
  tool: typeof Stub.tool;
  createSdkMcpServer: typeof Stub.createSdkMcpServer;
  query: ScriptedQuery['query'];
  getSessionInfo: ScriptedQuery['getSessionInfo'];
  /** The scripted query behind `query` / `getSessionInfo`. */
  scripted: ScriptedQuery;
}

export function scriptedSdkModule(): ScriptedSdkModule {
  // The stub is the module jest maps the SDK to, so a plain import here would resolve to the mock being built.
  const stub = jest.requireActual<typeof Stub>('./claude-agent-sdk.stub');
  const scripted = createScriptedQuery();
  return {
    tool: stub.tool,
    createSdkMcpServer: stub.createSdkMcpServer,
    query: scripted.query,
    getSessionInfo: scripted.getSessionInfo,
    scripted,
  };
}

/** The scripted query of the mocked SDK module of the current test file. */
export function scriptedSdk(): ScriptedQuery {
  return (jest.requireMock('@anthropic-ai/claude-agent-sdk') as ScriptedSdkModule).scripted;
}
