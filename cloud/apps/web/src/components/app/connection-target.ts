import type { ProvisionedDeploymentTarget } from "@/lib/projects/provisioning";
import { customerEndpointOrigin } from "@/lib/endpoints/customer-host";
import {
  aiSdkPrompt,
  chatTokenSource,
  embedChatPrompt,
  pythonPrompt,
} from "@/lib/connect/guide-snippets";
import type { ConnectAccessMode } from "@/lib/connect/react-setup";
import {
  connectMcpPrompt,
  connectOverviewPrompt,
  connectReactPrompt,
  connectServerPrompt,
} from "@/lib/onboarding/agent-prompts";
export type ConnectionDraft = { id: string; name?: string; source?: "chat" | "code" };
/** Where the connected model is browsed: the live release's APIs, or the draft. */
export function modelHrefFor(draft?: ConnectionDraft) {
  return draft
    ? `${draft.source === "code" ? "/datasets" : "/chat"}?draft=${encodeURIComponent(draft.id)}`
    : "/apis";
}

export function connectionTarget(
  target: ProvisionedDeploymentTarget,
  origin: string,
  draft?: ConnectionDraft,
) {
  const endpoint = draft
    ? new URL(
        `/api/gateway/${encodeURIComponent(target.project.protocolName)}/draft/${encodeURIComponent(draft.id)}`,
        origin,
      ).toString()
    : customerEndpointOrigin(target.project.endpointSlug);
  const modelHref = modelHrefFor(draft);
  const mcp = `${endpoint}/mcp`;
  // Members connect MCP at the app origin with Admin-approved OAuth; the
  // customer origin's /mcp is for their customers' users.
  // Joined, not parsed: server pages that only need the endpoint pass no origin.
  const teamMcp = draft
    ? mcp
    : `${origin}/api/gateway/${encodeURIComponent(target.project.protocolName)}/mcp`;
  return { endpoint, mcp, teamMcp, modelHref };
}

export const CONNECT_METHODS = ["react", "mcp", "rest", "python", "ai-sdk", "chat"] as const;
export type ConnectMethod = (typeof CONNECT_METHODS)[number];
export const CONNECT_METHOD_TITLES: Record<ConnectMethod, string> = {
  react: "Connect in React",
  mcp: "Connect via MCP",
  rest: "Call the REST API",
  python: "Query from Python",
  "ai-sdk": "Build an agent with the AI SDK",
  chat: "Put the assistant in your app",
};
/** Each way's short name, e.g. for tabs. */
export const CONNECT_METHOD_NAMES: Record<ConnectMethod, string> = {
  react: "React",
  mcp: "MCP",
  rest: "REST",
  python: "Python",
  "ai-sdk": "AI SDK",
  chat: "Chat embed",
};

const DOCS_ORIGIN = "https://hypequery.com/docs";
/** Each way's set-up guide, in the docs on hypequery.com. */
export const CONNECT_METHOD_DOCS: Record<ConnectMethod, string> = {
  react: `${DOCS_ORIGIN}/cloud/react`,
  mcp: `${DOCS_ORIGIN}/cloud/mcp`,
  rest: `${DOCS_ORIGIN}/cloud/rest-api`,
  python: `${DOCS_ORIGIN}/cloud/python`,
  "ai-sdk": `${DOCS_ORIGIN}/cloud/ai-sdk`,
  chat: `${DOCS_ORIGIN}/cloud/chat-embed`,
};

/** What one guide card says it is for. */
const CONNECT_GUIDE_LINES: Record<ConnectMethod, string> = {
  react: "Typed hooks, with each user's token.",
  mcp: "Claude, Cursor and other AI tools.",
  rest: "Any language, with an API key.",
  python: "Into pandas, for notebooks and pipelines.",
  "ai-sdk": "An agent in your own app, with our tools.",
  chat: "The assistant for each of your users.",
};

/** A guide card's line; React's depends on whether the browser holds a user's token. */
export function connectGuideLine(method: ConnectMethod, accessMode: ConnectAccessMode) {
  if (method === "react" && (accessMode === "backend" || accessMode === "internal"))
    return "Typed queries from your app's server.";
  return CONNECT_GUIDE_LINES[method];
}

/** What the Connect dialog is opened for. */
export type ConnectContext = {
  readonly target: ProvisionedDeploymentTarget;
  readonly origin: string;
  readonly draft?: ConnectionDraft;
  /** How the app identifies signed-in users, from Customer access. */
  readonly accessMode: ConnectAccessMode;
  /** The viewer may approve an MCP client's OAuth sign-in on one project's URL. */
  readonly canApproveMcp: boolean;
  /** The member connector's URL; this origin's `/mcp` when absent. */
  readonly memberMcp?: string;
};

/**
 * The two addresses the Connect dialog shows and how each signs in. A
 * draft's dialog is about the draft alone, served at its own URLs;
 * Production's MCP is the member connector, which members sign in to themselves.
 */
export function connectUrls({
  target,
  origin,
  draft,
  accessMode,
  canApproveMcp,
  memberMcp,
}: ConnectContext) {
  const { endpoint, teamMcp, modelHref } = connectionTarget(target, origin, draft);
  const perCustomer = accessMode === "backend";
  if (draft)
    return {
      endpoint,
      teamMcp,
      modelHref,
      perCustomer,
      api: endpoint,
      apiAuth: "An API key",
      mcp: teamMcp,
      mcpAuth: canApproveMcp ? "Your hypequery account, or an API key" : "An API key",
    };
  return {
    endpoint,
    teamMcp,
    modelHref,
    perCustomer,
    api: endpoint,
    apiAuth: perCustomer ? "An API key, and the customer's ID on each request" : "An API key",
    mcp: memberMcp ?? `${origin}/mcp`,
    mcpAuth: "Your hypequery account, no key needed",
  };
}
export type ConnectUrls = ReturnType<typeof connectUrls>;

/** The agent prompt to copy, and one per way to connect. */
export function connectPrompts(
  { target, draft, accessMode, canApproveMcp }: ConnectContext,
  { endpoint, mcp, teamMcp, perCustomer }: ConnectUrls,
) {
  const chatSource = chatTokenSource(accessMode);
  return {
    default: connectOverviewPrompt({
      project: target.project.protocolName,
      endpoint,
      mcp,
      ...(draft ? { draft: draft.name ?? draft.id } : {}),
      perCustomer,
    }),
    options: [
      {
        label: "For React",
        value: connectReactPrompt({ customerOrigin: endpoint, dataset: null, mode: accessMode }),
      },
      {
        label: "For a server (REST)",
        value: connectServerPrompt({ customerOrigin: endpoint, dataset: null, perCustomer }),
      },
      { label: "For MCP", value: connectMcpPrompt({ mcp, oauth: !draft || canApproveMcp }) },
      { label: "For Python", value: pythonPrompt({ origin: endpoint, perCustomer }) },
      { label: "For the AI SDK", value: aiSdkPrompt(teamMcp) },
      ...(draft || chatSource === "unsupported"
        ? []
        : [
            {
              label: "For the chat embed",
              value: embedChatPrompt({ origin: endpoint, source: chatSource }),
            },
          ]),
    ],
  };
}
