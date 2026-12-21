import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const distDirectory = resolve(dirname(fileURLToPath(import.meta.url)), "..", "dist");

function filesUnder(directory) {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

function resolvedSpecifier(file, specifier) {
  if (!specifier.startsWith(".") || extname(specifier)) return specifier;

  const target = resolve(dirname(file), specifier);
  if (existsSync(`${target}.js`)) return `${specifier}.js`;
  if (existsSync(join(target, "index.js"))) return `${specifier}/index.js`;

  throw new Error(`Cannot resolve ${specifier} from ${relative(distDirectory, file)}`);
}

for (const file of filesUnder(distDirectory)) {
  if (!file.endsWith(".js") && !file.endsWith(".d.ts")) continue;

  const source = readFileSync(file, "utf8");
  const rewritten = source.replace(
    /((?:from\s+|import\s*\()(["']))(\.{1,2}\/[^"']+)(\2)/g,
    (match, prefix, _quote, specifier, suffix) =>
      `${prefix}${resolvedSpecifier(file, specifier)}${suffix}`,
  );

  if (rewritten !== source) writeFileSync(file, rewritten);
}
