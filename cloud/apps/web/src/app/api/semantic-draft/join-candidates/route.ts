import { readJson } from "@/lib/http/bounded-body";
import { authorizedHistoryJoinHints } from "@/lib/semantic-draft/evidence/history-join-hints";
import { z } from "zod";
import { getStoredClickHouseConnection } from "@/lib/clickhouse/connection-store";
import { joinCandidateFingerprint } from "@hypequery/onboard-engine/join-candidates";
import { verifyJoinCandidates } from "@hypequery/onboard-engine/join-candidate-runner";
import { verifyMeasures } from "@hypequery/onboard-engine/measure-checks";
import {
  declaredJoinHints,
  proposedJoinContract,
  requireJoinFanOutProof,
  withJoinCandidateReport,
} from "@/lib/semantic-draft/checks/join-candidate-acceptance";
import {
  authorizeSemanticDraftRequest,
  draftErrorResponse,
  json,
} from "@/lib/semantic-draft/request";
import {
  loadOrCreateDraft,
  saveJoinCandidates,
  SemanticDraftConnectionError,
} from "@/lib/semantic-draft/draft/store";
import { queryClickHouse } from "@/lib/clickhouse/test-connection";
import { datasetTables } from "@/lib/datasets/dataset-source";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;
const input = z.discriminatedUnion("action", [
  z.object({ action: z.literal("check"), revision: z.number().int().positive() }).strict(),
  z
    .object({
      action: z.enum(["accept", "reject"]),
      revision: z.number().int().positive(),
      candidateId: z.string().regex(/^[a-f0-9]{64}$/),
    })
    .strict(),
]);
export async function POST(request: Request) {
  const auth = await authorizeSemanticDraftRequest(request, true);
  if (auth.response) return auth.response;
  if (!auth.draftId) return json({ error: "Select a draft before checking relationships." }, 400);
  const parsed = input.safeParse(await readJson(request));
  if (!parsed.success)
    return json({ error: "Choose a valid relationship action and working revision." }, 400);
  try {
    const draft = await loadOrCreateDraft(auth.target, auth.userId, auth.draftId);
    if (draft.archived || draft.revision !== parsed.data.revision)
      return json({ error: "This draft changed. Reload before checking relationships." }, 409);
    const tables = [
      ...new Set(draft.setupAnswers?.tables ?? datasetTables(draft.contract.datasets)),
    ];
    if (
      !tables.length ||
      tables.some(
        (name) => !draft.schema.tables.some((table) => table.name === name && table.supported),
      )
    )
      return json({ error: "Save a supported table selection before checking joins." }, 400);
    const stored = draft.schema.joinCandidates;
    const candidateId = "candidateId" in parsed.data ? parsed.data.candidateId : undefined;
    const selected =
      parsed.data.action !== "check"
        ? stored?.candidates.find((candidate) => candidate.id === candidateId)
        : undefined;
    if (
      parsed.data.action !== "check" &&
      (!selected || selected.fingerprint !== joinCandidateFingerprint(draft.schema))
    )
      return json({ error: "This relationship proposal is stale. Run the checks again." }, 409);
    if (selected?.decision?.kind === "accepted")
      return json(
        { error: "This relationship was already added. Edit or remove it in the data model." },
        409,
      );
    if (parsed.data.action === "reject") {
      const report = {
        ...stored!,
        candidates: stored!.candidates.map((candidate) =>
          candidate.id === selected!.id
            ? {
                ...candidate,
                decision: {
                  kind: "rejected" as const,
                  userId: auth.userId,
                  at: new Date().toISOString(),
                },
              }
            : candidate,
        ),
      };
      await saveJoinCandidates(draft, { ...draft.schema, joinCandidates: report }, auth.userId);
      return json({ revision: draft.revision + 1 });
    }
    const credentials = await getStoredClickHouseConnection(auth.target.target);
    if (!credentials) throw new SemanticDraftConnectionError();
    const report = await verifyJoinCandidates(credentials, queryClickHouse, draft.schema, tables, [
      ...declaredJoinHints(draft.contract),
      ...(await authorizedHistoryJoinHints(auth.context.organization.id, draft)),
    ]);
    report.candidates = report.candidates.map((candidate) => {
      const old = stored?.candidates.find(
        (item) => item.id === candidate.id && item.fingerprint === candidate.fingerprint,
      );
      return old?.decision ? { ...candidate, decision: old.decision } : candidate;
    });
    let schema = withJoinCandidateReport(draft.schema, report),
      contract = draft.contract;
    if (parsed.data.action === "accept") {
      const candidate = report.candidates.find((item) => item.id === selected!.id);
      try {
        if (!candidate) throw new Error("This candidate is outside the current check budget.");
        const proposal = proposedJoinContract(contract, schema, candidate);
        const checks = await verifyMeasures(
          credentials,
          queryClickHouse,
          schema,
          proposal.contract,
        );
        candidate.fanOutProof = checks.filter(
          (check) =>
            check.check === "J1" &&
            check.dataset === proposal.dataset &&
            check.relationship === proposal.relationship,
        );
        requireJoinFanOutProof(proposal, schema, checks);
        contract = proposal.contract;
        schema = { ...schema, measureChecks: checks };
        report.candidates = report.candidates.map((item) =>
          item.id === candidate.id
            ? {
                ...item,
                decision: {
                  kind: "accepted",
                  userId: auth.userId,
                  at: new Date().toISOString(),
                  dataset: String(proposal.dataset),
                  relationship: String(proposal.relationship),
                },
              }
            : item,
        );
      } catch (error) {
        await saveJoinCandidates(draft, schema, auth.userId);
        return json(
          {
            error: error instanceof Error ? error.message : "The join remains proposed.",
            revision: draft.revision + 1,
          },
          422,
        );
      }
    }
    await saveJoinCandidates(
      draft,
      schema,
      auth.userId,
      parsed.data.action === "accept" ? contract : undefined,
    );
    return json({ revision: draft.revision + 1 });
  } catch (error) {
    return draftErrorResponse(error, "check relationship candidates");
  }
}
