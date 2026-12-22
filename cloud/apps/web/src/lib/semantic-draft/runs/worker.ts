import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { projects, member } from "@/db/schema";
import { projectProtocolTarget } from "@/lib/projects/protocol-target";
import { can } from "@/lib/organizations/capabilities";
import {
  getClickHouseConnection,
  getStoredClickHouseConnection,
} from "@/lib/clickhouse/connection-store";
import {
  readHistoryConsent,
  historyConnectionFingerprint,
} from "@/lib/clickhouse/query-history-store";
import { readDraft } from "@/lib/semantic-draft/draft/store";
import { draftLedgerEntries } from "@/lib/semantic-draft/ledger/ledger-records";
import { RUN_LIMITS, settledCells, type RunState } from "./state";
import { readRun, changeRun, commitRunCell } from "./store";
import { produceCell } from "./producer";
const GAVE_UP = `${RUN_LIMITS.maxAttempts} attempts could not establish evidence. No verification is claimed.`;
/** One request schedules one bounded batch. No browser observer or timer executes work. */
export async function runBackgroundBatch(projectId: string, draftId: string, runId: string) {
  const initial = await readRun(projectId, draftId);
  if (!initial || initial.id !== runId || initial.status !== "queued") return;
  const lease = randomUUID(),
    started = Date.now();
  let state: RunState = {
    ...initial,
    status: "running",
    lease,
    leaseUntil: new Date(started + RUN_LIMITS.leaseMs).toISOString(),
    updatedAt: new Date().toISOString(),
  };
  if (!(await changeRun(projectId, draftId, initial, state))) return;
  const pause = async (reason: string) => {
    const current = await readRun(projectId, draftId);
    if (current?.id === runId && current.lease === lease && current.status === "running")
      await changeRun(projectId, draftId, current, {
        ...current,
        status: "paused",
        reason,
        cells: settledCells(current.cells),
        lease: undefined,
        leaseUntil: undefined,
        updatedAt: new Date().toISOString(),
      });
  };
  try {
    while (Date.now() - started < RUN_LIMITS.batchMs) {
      const current = await readRun(projectId, draftId);
      if (
        !current ||
        current.id !== runId ||
        current.lease !== lease ||
        current.status !== "running"
      )
        return;
      state = current;
      const cell = state.cells.find((cell) => cell.status === "pending");
      if (!cell) {
        await changeRun(projectId, draftId, state, {
          ...state,
          status: "completed",
          reason: undefined,
          lease: undefined,
          leaseUntil: undefined,
          updatedAt: new Date().toISOString(),
        });
        return;
      }
      // A cell whose attempts ended the function (no catch ran) is not retried forever.
      if (cell.attempts >= RUN_LIMITS.maxAttempts) {
        const skipped: RunState = {
          ...state,
          cells: state.cells.map((item) =>
            item.id === cell.id
              ? {
                  ...item,
                  status: "skipped" as const,
                  reason: GAVE_UP,
                  entryIds: [],
                  finishedAt: new Date().toISOString(),
                }
              : item,
          ),
          updatedAt: new Date().toISOString(),
        };
        if (!(await changeRun(projectId, draftId, state, skipped))) return;
        continue;
      }
      // Leave enough room for a 20-second producer and its database checkpoint.
      if (Date.now() - started > RUN_LIMITS.batchMs - 22_000) break;
      const [target] = await db
        .select({
          organizationId: projects.organizationId,
          project: projects.protocolName,
          role: member.role,
        })
        .from(projects)
        .innerJoin(
          member,
          and(eq(member.organizationId, projects.organizationId), eq(member.userId, state.actorId)),
        )
        .where(eq(projects.id, projectId))
        .limit(1);
      if (!target || !can(target.role, "deployment:publish")) {
        await pause(
          "The initiating member no longer has permission. An authorized member can resume.",
        );
        return;
      }
      const draft = await readDraft(projectId, draftId),
        connection = await getClickHouseConnection(target.organizationId, projectId);
      if (
        !draft ||
        draft.archived ||
        draft.revision !== state.revision ||
        !connection ||
        historyConnectionFingerprint(connection) !== state.connection
      ) {
        await pause(
          "The draft or connection changed. Reload and resume to keep matching finished checks and rebuild changed checks.",
        );
        return;
      }
      const consent = await readHistoryConsent(projectId, connection);
      if (consent.revision !== state.consentRevision) {
        await pause("Query-history consent changed. Reload and resume with the current policy.");
        return;
      }
      const credentials = await getStoredClickHouseConnection(
        projectProtocolTarget(target.project),
      );
      if (
        !credentials ||
        credentials.host !== connection.host ||
        credentials.database !== connection.database ||
        credentials.username !== connection.username
      ) {
        await pause("The connection is unavailable. Restore it, then resume.");
        return;
      }
      const running = {
        ...state,
        cells: state.cells.map((item) =>
          item.id === cell.id
            ? { ...item, status: "running" as const, attempts: item.attempts + 1 }
            : item,
        ),
        updatedAt: new Date().toISOString(),
      };
      if (!(await changeRun(projectId, draftId, state, running))) return;
      state = running;
      try {
        const result = await produceCell(
          cell,
          draft,
          credentials,
          consent,
          target.organizationId,
          state.tables,
        );
        const previousIds = new Set(
          draftLedgerEntries(draft.schema, draft.contract, draft.onboardingResolutions ?? []).map(
            (entry) => entry.id,
          ),
        );
        const entryIds = draftLedgerEntries(
          result.schema,
          draft.contract,
          draft.onboardingResolutions ?? [],
        )
          .filter((entry) => !previousIds.has(entry.id))
          .map((entry) => entry.id);
        const next = {
          ...state,
          revision: draft.revision + 1,
          cells: state.cells.map((item) =>
            item.id === cell.id
              ? {
                  ...item,
                  status: result.status,
                  reason: result.reason,
                  entryIds,
                  finishedAt: new Date().toISOString(),
                }
              : item,
          ),
          updatedAt: new Date().toISOString(),
        };
        await commitRunCell(draft, connection, state, next, result.schema);
        state = next;
      } catch {
        // Error strings may contain SQL, data or credentials: never retain or log them.
        const current = await readRun(projectId, draftId);
        if (!current || current.lease !== lease || current.status !== "running") return;
        const attempts = current.cells.find((item) => item.id === cell.id)!.attempts;
        await changeRun(projectId, draftId, current, {
          ...current,
          status: "paused",
          reason:
            "A check was interrupted or its snapshot changed. Reload and resume; finished checks are retained.",
          retryAfter: new Date(Date.now() + Math.min(30_000, 1000 * 2 ** attempts)).toISOString(),
          cells: current.cells.map((item) =>
            item.id === cell.id
              ? {
                  ...item,
                  status: attempts >= RUN_LIMITS.maxAttempts ? "skipped" : "pending",
                  reason:
                    attempts >= RUN_LIMITS.maxAttempts
                      ? GAVE_UP
                      : "Interrupted before an atomic checkpoint; safe to retry.",
                  entryIds: [],
                }
              : item,
          ),
          lease: undefined,
          leaseUntil: undefined,
          updatedAt: new Date().toISOString(),
        });
        return;
      }
    }
    await pause(
      "This bounded server batch reached its time budget. Resume to continue pending checks.",
    );
  } catch {
    await pause(
      "The server batch was interrupted. Reload and resume from the last durable checkpoint.",
    );
  }
}
