const INVALID_BRANCH_CHARACTERS = /[\u0000-\u0020~^:?*[\\\u007f]/;
export function isGitBranchName(value: string): boolean {
  if (
    value.length === 0 ||
    value.length > 255 ||
    value === "@" ||
    value.startsWith("-") ||
    value.startsWith("/") ||
    value.endsWith("/") ||
    value.endsWith(".") ||
    value.includes("..") ||
    value.includes("@{") ||
    value.includes("//") ||
    INVALID_BRANCH_CHARACTERS.test(value)
  ) {
    return false;
  }

  return value
    .split("/")
    .every((part) => part.length > 0 && !part.startsWith(".") && !part.endsWith(".lock"));
}
