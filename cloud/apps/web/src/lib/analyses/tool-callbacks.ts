import type { z } from "zod";
import type { AnalysisDocument } from "./document";
import {
  applyAnalysisOperations,
  newAnalysis,
  type AnalysisOperation,
  type AnalysisSetup,
  type NewTile,
} from "./operations";
import type {
  AnalysisDateCoverage,
  AnalysisFilterCoverage,
  AnalysisToolCallbacks,
  AnalysisToolOutcome,
} from "./tools";

/** Saves the assistant may make in one turn; each is a write and a version row. */
export const MAX_ANALYSIS_WRITES_PER_TURN = 8;

/** A saved document as its store returns it. */
export type StoredAnalysisDocument = {
  readonly id: string;
  readonly title: string;
  readonly revision: number;
  readonly document: AnalysisDocument;
};

export type PreparedAnalysisDocument = {
  readonly document: AnalysisDocument;
  readonly filterCoverage?: readonly AnalysisFilterCoverage[];
  readonly dateCoverage?: AnalysisDateCoverage;
  readonly warnings?: readonly string[];
};

/**
 * Where one product keeps the documents the analysis tools edit (an end
 * user's analyses, a member's dashboards), and its own words for each
 * refusal: the model reads them, so each product keeps its wording.
 */
export type AnalysisToolAdapter<S extends StoredAnalysisDocument> = {
  readonly list: AnalysisToolCallbacks["list"];
  /** A document the assistant may read and change, or null: none, or not this user's to change. */
  read(id: string): Promise<S | null>;
  /** Why `after` can't be saved, given what was saved before (null for a new document), or null. */
  problem(before: AnalysisDocument | null, after: AnalysisDocument): Promise<string | null>;
  /** What a new document opens with, once it passes `problem`. */
  prepare?(document: AnalysisDocument): Promise<AnalysisDocument | PreparedAnalysisDocument>;
  /**
   * What an edited document saves as, once it passes `problem`: a product
   * that reports filter coverage on create reports it here too, so a pin or
   * a new tile a filter can't reach is never saved without a word.
   */
  prepareUpdate?(document: AnalysisDocument): Promise<AnalysisDocument | PreparedAnalysisDocument>;
  /** Whether the owner has as many as they can keep. */
  atCap(): Promise<boolean>;
  create(document: AnalysisDocument): Promise<S>;
  /** Saves only if the document is still at `revision`. */
  save(id: string, document: AnalysisDocument, revision: number): Promise<S | "stale" | null>;
  /** After a create or update was saved. */
  created?(created: S): Promise<void>;
  updated?(current: S, saved: S, revision: number): Promise<void>;
  /** At most this many writes for this binding (one turn), with the refusal past them. */
  readonly writeBudget?: { readonly max: number; readonly message: string };
  readonly refusals: {
    readonly notFound: string;
    readonly stale: string;
    readonly atCap: string;
    invalid(issue: z.core.$ZodIssue | undefined): string;
    /** The model's revision is behind: someone changed the document since it read it. */
    moved(current: number, read: number): string;
  };
};

/**
 * The analysis tools' callbacks over one product's documents: every
 * create and update goes through the same steps, in the same order: the
 * write budget, validation, the product's own problems, the cap, the
 * revision guard, then the save.
 */
export function bindAnalysisTools<S extends StoredAnalysisDocument>(
  adapter: AnalysisToolAdapter<S>,
): AnalysisToolCallbacks {
  const { refusals } = adapter;
  const refuse = (message: string): AnalysisToolOutcome => ({ ok: false, message });
  const done = (saved: S, prepared?: PreparedAnalysisDocument): AnalysisToolOutcome => ({
    ok: true,
    analysisId: saved.id,
    title: saved.title,
    revision: saved.revision,
    ...(prepared ? { document: saved.document } : {}),
    ...(prepared?.filterCoverage ? { filterCoverage: prepared.filterCoverage } : {}),
    ...(prepared?.dateCoverage ? { dateCoverage: prepared.dateCoverage } : {}),
    ...(prepared?.warnings?.length ? { warnings: prepared.warnings } : {}),
  });
  /** Only a product that reports filter coverage returns the saved document with it. */
  const split = (prepared: AnalysisDocument | PreparedAnalysisDocument) =>
    "document" in prepared
      ? { document: prepared.document, result: prepared }
      : { document: prepared, result: undefined };
  let writes = 0;
  const overBudget = () =>
    adapter.writeBudget && writes >= adapter.writeBudget.max ? adapter.writeBudget.message : null;

  return {
    list: () => adapter.list(),
    async get(id) {
      const found = await adapter.read(id);
      return found ? { id: found.id, revision: found.revision, document: found.document } : null;
    },
    async create(title: string, tiles: readonly NewTile[], setup?: AnalysisSetup) {
      const budget = overBudget();
      if (budget) return refuse(budget);
      const built = newAnalysis(title, tiles, setup);
      if (!built.success) return refuse(refusals.invalid(built.error.issues[0]));
      const problem = await adapter.problem(null, built.data);
      if (problem) return refuse(problem);
      const { document, result } = split(
        adapter.prepare ? await adapter.prepare(built.data) : built.data,
      );
      if (await adapter.atCap()) return refuse(refusals.atCap);
      writes += 1;
      const created = await adapter.create(document);
      await adapter.created?.(created);
      return done(created, result);
    },
    async update(id: string, revision: number, operations: readonly AnalysisOperation[]) {
      const budget = overBudget();
      if (budget) return refuse(budget);
      const current = await adapter.read(id);
      if (!current) return refuse(refusals.notFound);
      if (current.revision !== revision) return refuse(refusals.moved(current.revision, revision));
      const applied = applyAnalysisOperations(current.document, operations);
      if (!applied.ok) return refuse(applied.message);
      const problem = await adapter.problem(current.document, applied.document);
      if (problem) return refuse(problem);
      const { document, result } = split(
        adapter.prepareUpdate ? await adapter.prepareUpdate(applied.document) : applied.document,
      );
      writes += 1;
      const saved = await adapter.save(id, document, revision);
      if (saved === null) return refuse(refusals.notFound);
      if (saved === "stale") return refuse(refusals.stale);
      await adapter.updated?.(current, saved, revision);
      return done(saved, result);
    },
  };
}
