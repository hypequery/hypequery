import { TurnReply } from "@hypequery/embed/internal/ui";
import { schemaDatabases } from "@hypequery/onboard-engine/table-ref";
import type { DraftState } from "@/lib/semantic-draft/draft-state";
import { plural } from "@/lib/text/format";
import { isUploadDatabase } from "@/lib/uploads/upload-database";

/** The first reply: what hypequery can see and, until it is answered, the opening question. */
export function SetupWelcome({
  schema,
  tableCount,
  described,
}: {
  schema: DraftState["schema"];
  tableCount: number;
  described: boolean;
}) {
  const databases = schemaDatabases(schema);
  return (
    <TurnReply>
      <p>
        Welcome. I can see {plural(tableCount, "table")} in{" "}
        {databases.every(isUploadDatabase)
          ? "your data"
          : databases.map((database, index, all) => (
              <span key={database}>
                {index ? (index === all.length - 1 ? " and " : ", ") : null}
                <code>{database}</code>
              </span>
            ))}
        .
      </p>
      {!described ? (
        <p className="font-semibold">What does your business do, and which numbers matter most?</p>
      ) : null}
    </TurnReply>
  );
}
