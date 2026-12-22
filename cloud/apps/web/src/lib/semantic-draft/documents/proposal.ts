import { z } from "zod";

import type { OnboardingEntry } from "../ledger/entry";

export const documentEditSchema = z
  .object({
    document: z.enum(["business", "glossary", "model", "findings"]),
    section: z.string().trim().min(1).max(200),
    change: z.enum(["comment", "override"]),
    text: z.string().trim().min(1).max(8000),
    targetEntryId: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
    scope: z
      .object({
        tables: z.array(z.string().min(1).max(200)).max(300),
        measures: z.array(z.string().min(1).max(400)).max(1000),
      })
      .strict()
      .refine(
        (scope) => Boolean(scope.tables.length) !== Boolean(scope.measures.length),
        "Choose either table scope or measure scope.",
      ),
  })
  .strict();
export type DocumentEdit = z.infer<typeof documentEditSchema>;
export type DefinitionSnapshot = { name: string; definition: unknown; fingerprint: string };
export type DocumentProposal = {
  id: string;
  edit: DocumentEdit;
  sourceFingerprint: string;
  baseline: DefinitionSnapshot[];
  contradictions: {
    entryId: string;
    claim: string;
    evidence: string;
    proof: NonNullable<OnboardingEntry["proof"]>;
  }[];
  status: "proposed" | "applied" | "rejected";
  createdBy: string;
  createdAt: string;
  decidedBy?: string;
  decidedAt?: string;
  reviewedAt?: string;
  reviewedBy?: string;
  entry?: OnboardingEntry;
};
