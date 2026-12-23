import type { GateIssue } from "@/lib/semantic-draft/checks/gate-types";
import { describeIssuePath } from "@/lib/semantic-draft/checks/issue-path";

const VISIBLE_ISSUES = 5;

export function GateIssues({
  issues,
  contract,
}: {
  issues: readonly GateIssue[];
  contract: unknown;
}) {
  if (!issues.length) return null;
  const item = (issue: GateIssue, index: number) => {
    const where = describeIssuePath(contract, issue.path);
    return (
      <li key={index}>
        {where ? <span className="text-foreground">{where}: </span> : null}
        {issue.message}
      </li>
    );
  };
  const hidden = issues.slice(VISIBLE_ISSUES);
  return (
    <ul className="ml-11 list-disc text-base text-muted-foreground">
      {issues.slice(0, VISIBLE_ISSUES).map(item)}
      {hidden.length ? (
        <li className="list-none">
          <details>
            <summary className="cursor-pointer">Show {hidden.length} more</summary>
            <ul className="list-disc pl-4">
              {hidden.map((issue, index) => item(issue, index + VISIBLE_ISSUES))}
            </ul>
          </details>
        </li>
      ) : null}
    </ul>
  );
}
