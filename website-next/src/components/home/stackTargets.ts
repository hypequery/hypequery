// The agent and database groups of the "Runs where your app runs" section, each linking to its docs.

export type StackTarget = {
  id: string;
  name: string;
  /** Shown as the link’s tooltip. */
  detail: string;
  href: string;
};

export type StackGroup = { label: string; targets: StackTarget[] };

export const AGENT_GROUPS: Array<StackGroup & { id: 'sdk' | 'mcp' }> = [
  {
    id: 'sdk',
    label: 'Agent SDKs',
    targets: [
      { id: 'ai-sdk', name: 'Vercel AI SDK', detail: 'TypeScript: tools for streamText and generateText', href: '/docs/agents/quickstart' },
      { id: 'pydantic-ai', name: 'Pydantic AI', detail: 'Python: tools for Agent(tools=...)', href: '/clickhouse-pydantic' },
      { id: 'anthropic-sdk', name: 'Anthropic SDK', detail: 'TypeScript and Python: tool definitions and tool_result helpers', href: '/docs/agents/quickstart#create-the-tools-for-one-request' },
      { id: 'openai-agents', name: 'OpenAI Agents SDK', detail: 'TypeScript and Python: function tools for an Agent', href: '/docs/agents/quickstart#create-the-tools-for-one-request' },
    ],
  },
  {
    id: 'mcp',
    label: 'MCP clients',
    targets: [
      { id: 'claude', name: 'Claude', detail: 'Claude Code and Claude Desktop', href: '/blog/clickhouse-mcp-claude-code' },
      { id: 'cursor', name: 'Cursor', detail: 'One project or every project', href: '/blog/clickhouse-mcp-cursor' },
      { id: 'codex', name: 'Codex', detail: 'codex mcp add', href: '/blog/clickhouse-mcp-codex' },
      { id: 'mcp-clients', name: 'Any MCP client', detail: 'Over stdio or HTTP', href: '/docs/mcp/clients' },
    ],
  },
];

export const DATABASE_GROUPS: StackGroup[] = [
  {
    label: 'ClickHouse',
    targets: [
      { id: 'clickhouse-cloud', name: 'ClickHouse Cloud', detail: 'Connect over HTTPS', href: '/docs/reference/connection' },
      { id: 'self-hosted', name: 'Self-hosted', detail: 'Your own servers or cluster', href: '/docs/reference/connection' },
      { id: 'chdb', name: 'chDB', detail: 'ClickHouse embedded in your process, no server', href: '/docs/chdb' },
    ],
  },
];
