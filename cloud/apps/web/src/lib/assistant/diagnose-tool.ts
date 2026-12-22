import type Anthropic from "@anthropic-ai/sdk";

import { CAUSES, diagnosisSchema } from "@/lib/chat-record/fix";
import type { ProjectedRecord } from "@/lib/chat-record/projection";
import { issuesForModel } from "@/lib/chat/model-text";
import type { ChatMode } from "./chat-types";
import type { ToolHandler } from "./tool-run";

/** A member flagged a step of an earlier answer: the turn diagnoses it. */
export type FlaggedAnswer = {
  readonly answerId: string;
  readonly recordId: string;
  /** The reading part they flagged, e.g. `measure:gross_revenue`; none for the whole answer. */
  readonly partId?: string;
  /** Their quick reason, e.g. "Wrong definition". */
  readonly reason?: string;
  readonly record: ProjectedRecord;
};

const FIX_SCHEMA = {
  type: "object",
  description:
    "Where the fix belongs, when a change would help. glossary: a term and its meaning (and the field it means, dataset.field). field-metadata: synonyms, label or description on one field. model: a new or changed measure, filter or join, described for the draft. convention: a team preference about how to answer that isn't a fact about the data (fiscal quarters, a preferred currency), as text; never for a definition. none: no change; guidance says what to ask again.",
  properties: {
    target: { type: "string", enum: ["glossary", "field-metadata", "model", "convention", "none"] },
    term: { type: "string" },
    meaning: { type: "string" },
    field: { type: "string", description: "dataset.field" },
    dataset: { type: "string" },
    synonyms: { type: "array", items: { type: "string" } },
    label: { type: "string" },
    description: { type: "string" },
    request: { type: "string" },
    text: { type: "string" },
    guidance: { type: "string" },
  },
  required: ["target"],
  additionalProperties: false,
} as const;

export const DIAGNOSE_TOOL: Anthropic.Tool = {
  name: "diagnose",
  description:
    "Say why the flagged step was wrong, from the flagged answer's trace, the member's words and this chat: one to four causes, each with its evidence, the reading part at fault (nodeId) and, when a change would help, the fix. 'no-change' and 'one-off' are allowed: not every complaint is a model edit.",
  input_schema: {
    type: "object",
    properties: {
      causes: {
        type: "array",
        items: {
          type: "object",
          properties: {
            cause: { type: "string", enum: [...CAUSES] },
            evidence: { type: "string" },
            nodeId: { type: "string", description: "A reading part id from the trace." },
            fix: FIX_SCHEMA,
          },
          required: ["cause", "evidence"],
          additionalProperties: false,
        },
      },
    },
    required: ["causes"],
    additionalProperties: false,
  },
};

/** Drops the fields a fix's target doesn't use, so a loose model call still validates. */
function tidy(input: unknown) {
  const causes = (input as { causes?: unknown })?.causes;
  if (!Array.isArray(causes)) return input;
  const keep: Record<string, readonly string[]> = {
    glossary: ["target", "term", "meaning", "field"],
    "field-metadata": ["target", "dataset", "field", "synonyms", "label", "description"],
    model: ["target", "request", "field"],
    convention: ["target", "text"],
    none: ["target", "guidance"],
  };
  return {
    causes: causes.map((cause: Record<string, unknown>) => {
      const fix = cause?.fix as Record<string, unknown> | undefined;
      if (!fix || typeof fix.target !== "string" || !keep[fix.target]) return cause;
      const fields = keep[fix.target]!;
      return {
        ...cause,
        fix: Object.fromEntries(
          Object.entries(fix).filter(([key, value]) => fields.includes(key) && value !== ""),
        ),
      };
    }),
  };
}

/**
 * diagnose: validates the model's diagnosis of a flagged step and
 * records it, on this turn's record and as an outcome event on the flagged
 * answer's, where the trace pane draws it. The member's chat shows the fix
 * in the trace's fix tray; nothing changes until someone acts on it.
 */
export const runDiagnose: ToolHandler = async (use, mode, context) => {
  const flag = mode.kind === "published" ? mode.flag : undefined;
  if (!flag || !context.projectId || !context.userId)
    return { content: "Nothing was flagged in this message.", isError: true, events: [] };
  const parsed = diagnosisSchema.safeParse(tidy(use.input));
  if (!parsed.success)
    return {
      content: `The diagnosis was invalid (${issuesForModel(parsed.error)}). Call diagnose again with one to four causes.`,
      isError: true,
      events: [],
    };
  const diagnosis = parsed.data;
  const body = {
    flaggedAnswerId: flag.answerId,
    ...(flag.partId ? { partId: flag.partId } : {}),
    ...(flag.reason ? { reason: flag.reason } : {}),
    diagnosis,
  };
  context.recordEvent?.("diagnosis", body);
  try {
    const { appendOutcomeEvent } = await import("@/lib/chat-record/store");
    await appendOutcomeEvent(
      { projectId: context.projectId, userId: context.userId },
      flag.recordId,
      { kind: "diagnosis", answerId: flag.answerId, actorId: context.userId, body },
    );
    // The flag becomes a numbered correction carrying the diagnosis.
    const { recordDiagnosis } = await import("@/lib/chat-record/feedback");
    const cause = diagnosis.causes[0];
    await recordDiagnosis({
      projectId: context.projectId,
      recordId: flag.recordId,
      answerId: flag.answerId,
      userId: context.userId,
      ...((cause?.nodeId ?? flag.partId) ? { nodeId: (cause?.nodeId ?? flag.partId)! } : {}),
      ...(context.memberMessage ? { text: context.memberMessage.slice(0, 2_000) } : {}),
      summary: {
        ...(flag.record.question ? { question: flag.record.question } : {}),
        ...(flag.record.title ? { title: flag.record.title } : {}),
        ...(flag.record.dataset ? { dataset: flag.record.dataset } : {}),
      },
      diagnosis: diagnosis as unknown as Record<string, unknown>,
    });
  } catch (error) {
    // The diagnosis still reaches the member's pane through the stream.
    console.error("The diagnosis was not recorded.", { name: (error as Error)?.name });
  }
  return {
    content:
      "Recorded: the member sees the cause and the proposed fix in the trace, with a preview. Reply in one or two sentences: what caused it, and where the fix belongs. Don't make the change yourself.",
    isError: false,
    events: [{ type: "diagnosis", answerId: flag.answerId, recordId: flag.recordId, diagnosis }],
  };
};

/** Whether this turn diagnoses a flagged answer. */
export const diagnosing = (mode: ChatMode) => mode.kind === "published" && Boolean(mode.flag);
