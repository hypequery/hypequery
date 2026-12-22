import { redactedError } from "@/lib/privacy/redact-credentials";
import { MAX_CHAT_ITERATIONS } from "./types";
import { TOOL_ACTIVITY } from "./activity";
import type { ChatSurface } from "./tools";

/**
 * How the chat loop behaves on one surface, beside which tools it offers
 * (`lib/assistant/tools.ts`). The app's chats show members a progress list and count
 * tokens; the embedded chat speaks the SDK's smaller protocol to customers'
 * end users, with its own limits and wording.
 */
export type SurfaceProfile = {
  /** A cost cap per response; thinking counts against it. */
  readonly maxTokens: number;
  /** Model calls per turn before the assistant pauses. */
  readonly maxIterations: number;
  readonly wording: {
    readonly refusal: string;
    readonly tooLong: string;
    readonly paused: string;
    readonly unavailableTool: (name: string) => string;
  };
  /** The app's progress list: an activity per tool as it runs, step lines, and context usage. */
  readonly progress: boolean;
  /** The activity shown while the model writes a tool call. */
  readonly toolLabel: (name: string) => string;
  readonly logFailure: (error: unknown) => void;
};

const CLOUD: SurfaceProfile = {
  maxTokens: 100_000,
  maxIterations: MAX_CHAT_ITERATIONS,
  wording: {
    refusal: "The assistant declined to continue this conversation.",
    tooLong: "The reply was too long. Ask for a smaller step.",
    paused: "The assistant paused after several steps. Reply to continue.",
    unavailableTool: (name) => `The tool ${name} isn't available in this chat.`,
  },
  progress: true,
  toolLabel: (name) => TOOL_ACTIVITY[name] ?? "Working",
  // Redacted: a tool's ClickHouse error may carry connection details.
  logFailure: (error) => console.error("Semantic draft chat failed.", redactedError(error)),
};

export const CHAT_SURFACES: Readonly<Record<ChatSurface, SurfaceProfile>> = {
  draft: CLOUD,
  published: CLOUD,
  embed: {
    maxTokens: 16_000,
    maxIterations: 6,
    wording: {
      refusal: "The assistant can't help with that request.",
      tooLong: "The answer was too long. Try a narrower question.",
      paused: "The assistant stopped after several queries. Ask a follow-up to continue.",
      unavailableTool: () =>
        "The tool input was invalid. Use run_query with a catalog dataset, a title and a query.",
    },
    progress: false,
    toolLabel: () => "Running a query",
    // Only the error's name: messages can carry the customer's data.
    logFailure: (error) =>
      console.error("Embedded chat turn failed.", { name: (error as Error)?.name }),
  },
};
