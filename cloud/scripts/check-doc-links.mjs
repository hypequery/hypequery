// Fails when a document links to a file or heading that isn't there, or a
// comment cites a `docs/*.md` page that isn't there. Run by `pnpm lint`.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const LINK = /\]\((?!https?:|mailto:)([^)\s]+)\)/g;
const CITED = /(?<![\w/.-])docs\/[\w./-]+\.md\b/g;

/** Tracked and new files, so a document is checked before it is committed. */
function files() {
  const listed = execFileSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
    { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  return listed.split("\0").filter((file) => file && existsSync(join(root, file)));
}

/** A heading's anchor, as GitHub makes it. */
export function anchor(heading) {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_\- ]/gu, "")
    .replaceAll(" ", "-");
}

export function anchors(markdown) {
  const prose = markdown.replace(/^```[\s\S]*?^```/gm, "");
  return new Set([...prose.matchAll(/^#{1,6} (.+)$/gm)].map((match) => anchor(match[1])));
}

/** What is wrong with one file's links and citations. `read` returns null for a missing file. */
export function problems(file, text, read) {
  const found = [];
  if (file.endsWith(".md")) {
    for (const [, target] of text.replace(/^```[\s\S]*?^```/gm, "").matchAll(LINK)) {
      const [path, fragment] = target.split("#");
      const resolved = path ? normalize(join(dirname(file), path)) : file;
      const content = path ? read(resolved) : text;
      if (content === null) found.push(`links to ${target}, which doesn't exist`);
      else if (fragment && resolved.endsWith(".md") && !anchors(content).has(fragment))
        found.push(`links to ${target}, which has no such heading`);
    }
  }
  for (const [cited] of text.matchAll(CITED)) {
    // A page of this workspace, or of the repository around it.
    if (read(cited) === null && read(join("..", cited)) === null)
      found.push(`cites ${cited}, which doesn't exist`);
  }
  return found;
}

function read(file) {
  const path = join(root, file);
  if (!existsSync(path)) return null;
  return path.endsWith(".md") ? readFileSync(path, "utf8") : "";
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const TEXT = /\.(md|ts|tsx|mjs|js|sql|yml|yaml|example)$/;
  const SELF = /^scripts\/check-doc-links(\.test)?\.mjs$/;
  const broken = files()
    .filter((file) => TEXT.test(file) && !SELF.test(file) && !file.endsWith("CHANGELOG.md"))
    .flatMap((file) =>
      problems(file, readFileSync(join(root, file), "utf8"), read).map((p) => `${file} ${p}`),
    );
  if (broken.length > 0) {
    console.error(`Broken documentation links:\n  ${broken.join("\n  ")}`);
    process.exit(1);
  }
  console.log("Documentation links ok");
}
