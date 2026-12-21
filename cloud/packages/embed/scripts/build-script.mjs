#!/usr/bin/env node
// The `<script>` build of `mountEmbed`. Bundles src/script.ts into one
// self-contained, minified IIFE that sets `window.hypequery`, and writes it as
// a module the app imports and serves from each customer origin:
//
//   dist/script/embed.js     the script itself
//   dist/script/source.js    export const EMBED_SCRIPT, EMBED_SCRIPT_SHA256
//   dist/script/source.d.ts
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** The script's source: one IIFE, no imports, no React. */
export async function bundleEmbedScript() {
  const output = await build({
    configFile: false,
    logLevel: "warn",
    root,
    build: {
      write: false,
      minify: true,
      target: "es2019",
      lib: {
        entry: path.join(root, "src/script.ts"),
        name: "hypequery",
        formats: ["iife"],
        fileName: () => "embed.js",
      },
    },
  });
  const chunks = (Array.isArray(output) ? output : [output]).flatMap((result) => result.output);
  const chunk = chunks.find((item) => item.type === "chunk");
  if (!chunk) throw new Error("The embed script build produced no chunk.");
  return chunk.code;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const code = await bundleEmbedScript();
  const sha256 = createHash("sha256").update(code).digest("base64");
  const out = path.join(root, "dist/script");
  await mkdir(out, { recursive: true });
  await writeFile(path.join(out, "embed.js"), code);
  await writeFile(
    path.join(out, "source.js"),
    `export const EMBED_SCRIPT = ${JSON.stringify(code)};\n` +
      `export const EMBED_SCRIPT_SHA256 = ${JSON.stringify(sha256)};\n`,
  );
  await writeFile(
    path.join(out, "source.d.ts"),
    "/** The `<script>` build of `mountEmbed`: sets `window.hypequery`. */\n" +
      "export declare const EMBED_SCRIPT: string;\n" +
      "/** Its SHA-256, base64: an ETag, and a page's `integrity` value. */\n" +
      "export declare const EMBED_SCRIPT_SHA256: string;\n",
  );
  console.log(`embed script: ${code.length} bytes, sha256-${sha256}`);
}
