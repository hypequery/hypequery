import { ProtocolError, ProtocolErrorCode, type Server } from '@modelcontextprotocol/server';
import type { MCPToolExecutor } from '../../executor.js';

function unavailable(): never {
  throw new ProtocolError(ProtocolErrorCode.InternalError, 'MCP server unavailable');
}

/**
 * Answer tools and prompts from the executor the route resolved for this request.
 *
 * The executor's results use the v1 SDK's types, which the v2 server accepts
 * structurally; the casts only bridge the two packages' declarations.
 */
export function registerExecutorHandlers(server: Server, executor: () => MCPToolExecutor | undefined): void {
  const current = (): MCPToolExecutor => executor() ?? unavailable();
  server.setRequestHandler('tools/list', async (_request, ctx) => (
    await current().listTools(ctx.mcpReq.signal)
  ) as never);
  server.setRequestHandler('tools/call', async (request, ctx) => (
    await current().callTool(request.params.name, request.params.arguments, ctx.mcpReq.signal)
  ) as never);
  server.setRequestHandler('prompts/list', async (_request, ctx) => (
    await current().listPrompts(ctx.mcpReq.signal)
  ) as never);
  server.setRequestHandler('prompts/get', async (request, ctx) => (
    await current().getPrompt(request.params.name, request.params.arguments, ctx.mcpReq.signal)
  ) as never);
}
