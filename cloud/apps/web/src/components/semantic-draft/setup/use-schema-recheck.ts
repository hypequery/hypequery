"use client";

import { useEffect, useRef } from "react";
import { schemaDatabases } from "@hypequery/onboard-engine/table-ref";
import type { DraftWorkingCopy } from "@/components/semantic-draft/use-draft-working-copy";
import { requestJson } from "@/lib/client/fetch";

type Connection = { readonly database?: string; readonly databases?: readonly string[] };

/**
 * A draft keeps the schema it was created with. When the connection now reads
 * other databases (it changed after the draft was made), this reads it again, once.
 */
export function useSchemaRecheck(model: DraftWorkingCopy, enabled: boolean) {
  const checked = useRef(false);
  const read = model.state ? schemaDatabases(model.state.schema).join(",") : "";
  useEffect(() => {
    if (!enabled || !read || checked.current) return;
    checked.current = true;
    void requestJson<{ connection?: Connection | null }>("/api/clickhouse/connection").then(
      ({ connection }) => {
        if (!connection?.database) return;
        const { database, databases } = connection;
        if ((databases?.length ? databases : [database]).join(",") !== read) model.rescan();
      },
      // Setup goes on with the schema the draft has.
      () => undefined,
    );
  }, [enabled, read, model]);
}
