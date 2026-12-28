import { randomUUID } from "node:crypto";
import { z } from "zod";
import { readJson } from "@/lib/http/bounded-body";
import {
  authorizeSemanticDraftRequest,
  draftErrorResponse,
  json,
} from "@/lib/semantic-draft/request";
import { SHA256_HEX } from "@/lib/id-patterns";
import { readDraft } from "@/lib/semantic-draft/draft/store";
import { readDraftLedger } from "@/lib/semantic-draft/evidence/ledger-store";
import {
  documentEditSchema,
  documentRecomputeRequest,
  documentSourceFingerprint,
  makeDocumentProposal,
  scopedDefinitions,
  resolveDocumentProposal,
} from "@/lib/semantic-draft/documents/document-decisions";
import {
  readDocumentProposals,
  writeDocumentProposal,
} from "@/lib/semantic-draft/documents/document-decision-store";
export const dynamic = "force-dynamic";
const identity = z.string().regex(SHA256_HEX);
const create = z
  .object({
    action: z.literal("propose"),
    revision: z.number().int().positive(),
    sourceFingerprint: identity,
    edit: documentEditSchema,
  })
  .strict();
const decide = z
  .object({
    action: z.enum(["apply", "reject", "review"]),
    revision: z.number().int().positive(),
    proposalId: z.string().uuid(),
    sourceFingerprint: identity,
    acknowledged: z.array(identity).max(50).default([]),
  })
  .strict();
const bodySchema = z.discriminatedUnion("action", [create, decide]);

export async function GET(request: Request) {
  const auth = await authorizeSemanticDraftRequest(request, false);
  if (auth.response) return auth.response;
  if (!auth.draftId)
    return json(
      { error: "Published documents are read-only. Select a draft to propose changes." },
      400,
    );
  try {
    const draft = await readDraft(auth.target.project.id, auth.draftId);
    if (!draft) return json({ error: "Draft not found for this project." }, 404);
    const [entries, proposals] = await Promise.all([
      readDraftLedger(draft.projectId, auth.draftId),
      readDocumentProposals(draft.projectId, auth.draftId),
    ]);
    const sourceFingerprint = documentSourceFingerprint(draft, entries);
    return json({
      revision: draft.revision,
      sourceFingerprint,
      archived: draft.archived,
      entries,
      proposals: proposals.map((proposal) => ({
        ...proposal,
        request:
          proposal.status === "applied" &&
          proposal.entry?.document?.state === "pending-model-review"
            ? documentRecomputeRequest(proposal)
            : null,
        currentDefinitions: scopedDefinitions(draft.contract, {
          tables: proposal.edit.scope.tables,
          measures: [
            ...proposal.edit.scope.measures,
            ...proposal.baseline.map((definition) => definition.name),
          ],
        }),
        stale: proposal.status === "proposed" && proposal.sourceFingerprint !== sourceFingerprint,
        current:
          !proposal.entry ||
          entries.some((entry) => entry.id === proposal.entry?.id && entry.status === "active"),
      })),
    });
  } catch (error) {
    return draftErrorResponse(error, "read document decisions");
  }
}

export async function POST(request: Request) {
  const auth = await authorizeSemanticDraftRequest(request, true);
  if (auth.response) return auth.response;
  if (!auth.draftId)
    return json(
      { error: "Published documents are read-only. Select a draft to propose changes." },
      400,
    );
  const body = bodySchema.safeParse(await readJson(request));
  if (!body.success)
    return json(
      {
        error: "Enter a scoped document edit and the current revision.",
        issues: body.error.issues,
      },
      400,
    );
  try {
    const draft = await readDraft(auth.target.project.id, auth.draftId);
    if (!draft) return json({ error: "Draft not found for this project." }, 404);
    if (draft.archived || draft.revision !== body.data.revision)
      return json({ error: "This draft changed or was archived. Reload before deciding." }, 409);
    const entries = await readDraftLedger(draft.projectId, auth.draftId);
    if (documentSourceFingerprint(draft, entries) !== body.data.sourceFingerprint)
      return json({ error: "The model or its evidence changed. Reload before deciding." }, 409);
    let proposal;
    let previous;
    try {
      if (body.data.action === "propose") {
        proposal = makeDocumentProposal({
          id: randomUUID(),
          edit: body.data.edit,
          draft,
          entries,
          userId: auth.userId,
          at: new Date().toISOString(),
        });
      } else {
        const proposalId = body.data.proposalId;
        previous = (await readDocumentProposals(draft.projectId, auth.draftId)).find(
          (proposal) => proposal.id === proposalId,
        );
        if (!previous) return json({ error: "Proposal not found for this draft." }, 404);
        proposal = resolveDocumentProposal({
          draft,
          entries,
          proposal: previous,
          answer: body.data.action,
          acknowledged: body.data.acknowledged,
          userId: auth.userId,
          at: new Date().toISOString(),
        });
      }
    } catch (error) {
      return json(
        {
          error:
            error instanceof Error
              ? error.message
              : "Reload this document and review the proposal again.",
        },
        409,
      );
    }
    await writeDocumentProposal(draft, proposal, previous, auth.userId);
    return json({
      proposal,
      revision: draft.revision + (proposal.status === "applied" ? 1 : 0),
      request:
        proposal.status === "applied" && proposal.edit.change === "override" && !proposal.reviewedAt
          ? documentRecomputeRequest(proposal)
          : null,
    });
  } catch (error) {
    return draftErrorResponse(error, "save document decision");
  }
}
