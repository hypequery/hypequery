import { z } from "zod";
import { prepareAuthoredContract } from "@/lib/contracts";
import { tableSourceOf } from "@hypequery/onboard-engine/table-source";
import { readDraftDeploymentContract } from "@/lib/control-plane/drafts";
import { memberRunQuery } from "@/lib/analyses/member-query";
import type { RunQuery } from "@/lib/analyses/run-query";
import { readJson } from "@/lib/http/bounded-body";
import { ANCHOR_LIMITS, searchAnchor } from "@/lib/semantic-draft/checks/anchor-search";
import {
  numberCheckAlternatives,
  numberCheckFingerprint,
  numberCheckKey,
  numberCheckTargets,
  withNumberCheck,
  type NumberCheck,
  type NumberCheckTarget,
} from "@/lib/semantic-draft/checks/number-checks";
import {
  authorizeSemanticDraftRequest,
  draftErrorResponse,
  json,
} from "@/lib/semantic-draft/request";
import { loadOrCreateDraft, saveDraftEvidence } from "@/lib/semantic-draft/draft/store";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 45;

const answer = z
  .object({
    revision: z.number().int().positive(),
    dataset: z.string().min(1).max(128),
    measure: z.string().min(1).max(128),
    verdict: z.enum(["confirmed", "wrong", "skipped"]),
    expected: z.number().finite().optional(),
  })
  .strict()
  .refine((value) => value.verdict !== "wrong" || value.expected !== undefined, {
    message: "Enter the number you expected.",
  });

type Auth = Extract<
  Awaited<ReturnType<typeof authorizeSemanticDraftRequest>>,
  { response?: never }
>;

/** Numbers come only from the saved, prepared draft, queried as the authenticated member. */
async function prepared(request: Request, auth: Auth) {
  // Reading numbers doesn't claim the project for chat authoring; only writes do.
  const draft = await loadOrCreateDraft(auth.target, auth.userId, auth.draftId!, {
    claim: request.method !== "GET",
  });
  const snapshot = await readDraftDeploymentContract(auth.target.target.project, auth.draftId!);
  const ready =
    snapshot &&
    snapshot.projectId === draft.projectId &&
    snapshot.source === "chat" &&
    prepareAuthoredContract(snapshot.deployment).identity ===
      prepareAuthoredContract(draft.contract).identity;
  const runQuery =
    (deadline: number): RunQuery =>
    async (dataset, query) => {
      const timeout = Math.min(ANCHOR_LIMITS.queryMs, deadline - Date.now());
      if (timeout <= 0) return { ok: false, status: 408, message: "Run deadline reached." };
      return memberRunQuery({
        request: new Request(request.url, {
          method: "POST",
          headers: request.headers,
          signal: AbortSignal.any([request.signal, AbortSignal.timeout(timeout)]),
        }),
        member: { userId: auth.userId },
        target: auth.target.target,
        draftId: auth.draftId!,
        readActive: async () => snapshot!,
      })(dataset, query);
    };
  return { draft, snapshot: ready ? snapshot : null, runQuery };
}

async function valueOf(run: RunQuery, target: NumberCheckTarget): Promise<number | null> {
  const outcome = await run(target.dataset, {
    measures: [target.measure],
    filters: [
      {
        kind: "comparison",
        operator: "gte",
        left: { kind: "reference", name: target.timeFilter },
        right: { kind: "literal", value: target.from },
      },
      {
        kind: "comparison",
        operator: "lt",
        left: { kind: "reference", name: target.timeFilter },
        right: { kind: "literal", value: target.to },
      },
    ],
    limit: 1,
  });
  const raw = outcome.ok ? outcome.rows[0]?.[target.measure] : undefined;
  const value = typeof raw === "string" ? Number(raw) : raw;
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** The numbers to check, with the model's own value for each; already answered ones are left out. */
export async function GET(request: Request) {
  const auth = await authorizeSemanticDraftRequest(request, false);
  if (auth.response) return auth.response;
  if (!auth.draftId) return json({ error: "Select a draft." }, 400);
  try {
    const { draft, snapshot, runQuery } = await prepared(request, auth);
    if (!snapshot) return json({ ready: false, checks: [] });
    const fingerprint = numberCheckFingerprint(draft.contract);
    const answered = new Set(
      (draft.schema.numberChecks ?? [])
        .filter((check) => check.fingerprint === fingerprint)
        .map(numberCheckKey),
    );
    const targets = numberCheckTargets(
      draft.contract,
      draft.setupAnswers?.description ?? draft.businessProfile.summary ?? "",
      new Date(),
    ).filter((target) => !answered.has(numberCheckKey(target)));
    const run = runQuery(Date.now() + ANCHOR_LIMITS.deadlineMs);
    const checks = [];
    for (const target of targets) {
      const value = await valueOf(run, target);
      // A number the model can't produce isn't worth asking about.
      if (value !== null) checks.push({ ...target, value });
    }
    return json({ ready: true, revision: draft.revision, checks });
  } catch (error) {
    return draftErrorResponse(error, "load numbers to check");
  }
}

/** Records the member's answer; a wrong number runs the mismatch search for an explanation. */
export async function POST(request: Request) {
  const auth = await authorizeSemanticDraftRequest(request, true);
  if (auth.response) return auth.response;
  if (!auth.draftId) return json({ error: "Select a draft." }, 400);
  const parsed = answer.safeParse(await readJson(request));
  if (!parsed.success)
    return json({ error: parsed.error.issues[0]?.message ?? "Choose an answer." }, 400);
  try {
    const { draft, snapshot, runQuery } = await prepared(request, auth);
    if (draft.archived || draft.revision !== parsed.data.revision)
      return json({ error: "This draft changed. Reload before checking numbers." }, 409);
    if (!snapshot)
      return json({ error: "The draft is still being prepared. Try again in a moment." }, 409);
    const target = numberCheckTargets(
      draft.contract,
      draft.setupAnswers?.description ?? draft.businessProfile.summary ?? "",
      new Date(),
    ).find((item) => item.dataset === parsed.data.dataset && item.measure === parsed.data.measure);
    if (!target) return json({ error: "That number is no longer offered. Reload." }, 409);
    const deadline = Date.now() + ANCHOR_LIMITS.deadlineMs;
    const run = runQuery(deadline);
    const check: NumberCheck = {
      ...target,
      verdict: parsed.data.verdict,
      value: parsed.data.verdict === "skipped" ? null : await valueOf(run, target),
      fingerprint: numberCheckFingerprint(draft.contract),
      at: new Date().toISOString(),
    };
    const sourceTable = tableSourceOf(
      draft.contract.datasets.find((item) => item.name === target.dataset)!,
    );
    if (parsed.data.verdict === "wrong") check.expected = parsed.data.expected!;
    // The search for an explanation reads tables; a SQL-sourced dataset has none.
    if (parsed.data.verdict === "wrong" && sourceTable !== undefined) {
      const report = await searchAnchor({
        contract: draft.contract,
        schema: draft.schema,
        anchor: {
          metric: target.label,
          value: String(parsed.data.expected),
          period: target.period,
          source: "Member review before publishing",
        },
        binding: {
          dataset: target.dataset,
          measure: target.measure,
          timeField: target.timeField,
          sourceTable,
          from: target.from,
          to: target.to,
          alternatives: numberCheckAlternatives(draft.contract, draft.schema, target),
        },
        releaseIdentity: snapshot.releaseIdentity,
        runQuery: run,
      });
      check.explanations = report.variants.flatMap((variant) =>
        variant.status === "measured" && variant.withinTolerance && variant.value !== undefined
          ? [{ changes: variant.changes, value: variant.value }]
          : [],
      );
    }
    await saveDraftEvidence(draft, withNumberCheck(draft.schema, check), auth.userId);
    return json({ check, revision: draft.revision + 1 });
  } catch (error) {
    if (
      error instanceof Error &&
      /^(Save an anchor|Bind an exposed|Choose an existing|Alternatives must)/.test(error.message)
    )
      return json({ error: error.message }, 400);
    return draftErrorResponse(error, "check this number");
  }
}
