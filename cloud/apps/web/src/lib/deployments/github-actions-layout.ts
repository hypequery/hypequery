export type GitHubActionsRepositoryLayout = {
  branch: string;
  installDirectory: string;
  sourceDirectory: string;
  sourcePath: string;
};

export const DEFAULT_GITHUB_ACTIONS_LAYOUT: GitHubActionsRepositoryLayout = {
  branch: "main",
  installDirectory: ".",
  sourceDirectory: ".",
  sourcePath: "analytics/cloud.ts",
};

/** These values become workflow data, including GitHub expression-bearing fields. */
export function githubActionsLayoutError(layout: GitHubActionsRepositoryLayout): string | null {
  if (
    layout.branch.length > 255 ||
    !/^(?!.*(?:\.\.|\/\/|@\{))[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(layout.branch) ||
    /(?:[/.]|\.lock)$/.test(layout.branch)
  )
    return "Enter a single Git branch name, such as main or release/production.";

  for (const [label, value] of [
    ["Install directory", layout.installDirectory],
    ["Source directory", layout.sourceDirectory],
    ["Entrypoint", layout.sourcePath],
  ]) {
    if (
      !value ||
      value.length > 512 ||
      value.trim() !== value ||
      /^[/-]/.test(value) ||
      /[\x00-\x1f\x7f\\]/.test(value) ||
      value.includes("${{") ||
      value.split("/").includes("..")
    )
      return `${label} must be a relative repository path without parent traversal or GitHub expressions.`;
  }
  if (layout.sourcePath === "." || layout.sourcePath.endsWith("/"))
    return "Entrypoint must name a file.";
  return null;
}
