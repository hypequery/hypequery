import { sql } from "drizzle-orm";
import { db } from "@/db";
import type { ScannedTables } from "./contract-customer-scope";

/**
 * The tables and column names from the project's latest scan, kept on its newest
 * draft, or null for a project that has only been deployed from code. Names
 * only: a stored scan also holds samples and evidence, which this doesn't need.
 */
export async function readProjectTables(projectId: string): Promise<ScannedTables | null> {
  const { rows } = await db.execute<{ tables: ScannedTables["tables"] | null }>(sql`
    SELECT (
      SELECT jsonb_agg(jsonb_build_object(
        'name', t->'name',
        'columns', (
          SELECT COALESCE(jsonb_agg(jsonb_build_object('name', c->'name') ORDER BY position), '[]'::jsonb)
          FROM jsonb_array_elements(t->'columns') WITH ORDINALITY AS columns(c, position)
        )
      ))
      FROM jsonb_array_elements(latest.schema_json->'tables') AS t
    ) AS tables
    FROM (
      SELECT schema_json FROM semantic_draft
      WHERE project_id = ${projectId}
      ORDER BY updated_at DESC, deployment_draft_id
      LIMIT 1
    ) AS latest
  `);
  const tables = rows[0]?.tables;
  return tables ? { tables } : null;
}
