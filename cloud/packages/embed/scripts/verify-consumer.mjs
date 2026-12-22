import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const packageDirectory = join(dirname(fileURLToPath(import.meta.url)), "..");
const fixtureDirectory = join(packageDirectory, "consumer-tests");
const reactVersion = process.argv[2];

if (reactVersion !== "18" && reactVersion !== "19") {
  throw new Error("Usage: node scripts/verify-consumer.mjs <18|19>");
}

const temporaryDirectory = mkdtempSync(join(tmpdir(), "hypequery-embed-consumer-"));
const plainDirectory = join(temporaryDirectory, "plain");

const run = (command, args, cwd, env) =>
  execFileSync(command, args, { cwd, stdio: "inherit", env: { ...process.env, ...env } });

try {
  const packedName = execFileSync(
    "npm",
    ["pack", "--silent", "--pack-destination", temporaryDirectory],
    { cwd: packageDirectory, encoding: "utf8" },
  )
    .trim()
    .split("\n")
    .at(-1);

  if (!packedName?.endsWith(".tgz")) {
    throw new Error(`Could not determine packed artifact name: ${packedName}`);
  }

  const packageName = JSON.parse(readFileSync(join(packageDirectory, "package.json"), "utf8")).name;
  const tarball = join(temporaryDirectory, packedName);

  // A host page with no framework: only the package, TypeScript and a bundler.
  // It asks for no React, so the iframe entry's types and bundle must not need
  // it, and installing must not warn about peers.
  cpSync(join(fixtureDirectory, "plain"), plainDirectory, { recursive: true });
  writeFileSync(
    join(plainDirectory, "package.json"),
    JSON.stringify({ name: "embed-consumer-plain", private: true, type: "module" }),
  );
  const plainInstall = spawnSync(
    "npm",
    ["install", "--no-package-lock", tarball, "typescript@5.9", "vite@8.3.8"],
    { cwd: plainDirectory, encoding: "utf8" },
  );
  process.stdout.write(plainInstall.stdout);
  process.stderr.write(plainInstall.stderr);
  if (plainInstall.status !== 0) throw new Error("npm install failed for the plain consumer.");
  const peerWarnings = `${plainInstall.stdout}\n${plainInstall.stderr}`
    .split("\n")
    .filter((line) => /peer/i.test(line) && /warn/i.test(line));
  if (peerWarnings.length > 0) {
    throw new Error(`Installing for mountEmbed warned about peers:\n${peerWarnings.join("\n")}`);
  }
  // Packages the internal entries use (react-markdown) may still pull React and
  // its types in as their own peers, so check what the typecheck loaded.
  const program = execFileSync("./node_modules/.bin/tsc", ["-p", "tsconfig.json", "--listFiles"], {
    cwd: plainDirectory,
    encoding: "utf8",
  });
  const reactFiles = program
    .split("\n")
    .filter((file) => /\/node_modules\/(@types\/)?react(-dom)?\//.test(file));
  if (reactFiles.length > 0) {
    throw new Error(`Typechecking mountEmbed loaded React:\n${reactFiles.join("\n")}`);
  }
  run("./node_modules/.bin/vite", ["build", "--logLevel", "error"], plainDirectory);
  const bundle = readdirSync(join(plainDirectory, "dist", "assets"))
    .filter((name) => name.endsWith(".js"))
    .map((name) => readFileSync(join(plainDirectory, "dist", "assets", name), "utf8"))
    .join("\n");
  if (!bundle.includes("getToken"))
    throw new Error("The plain consumer's bundle has no mountEmbed.");
  if (/react\.(transitional\.)?element|__CLIENT_INTERNALS|__SECRET_INTERNALS/.test(bundle)) {
    throw new Error("The plain consumer's bundle of mountEmbed includes React.");
  }
  run(
    "node",
    [
      "--input-type=module",
      "--eval",
      `const root = await import(${JSON.stringify(packageName)}); const iframe = await import(${JSON.stringify(`${packageName}/iframe`)}); const names = Object.keys(root).sort().join(); if (names !== "BRIDGE_VERSION,EMBED_PROTOCOL_VERSION,mountEmbed" || Object.keys(iframe).sort().join() !== names || root.mountEmbed !== iframe.mountEmbed) { console.error(names); process.exit(1); }`,
    ],
    plainDirectory,
  );

  // The app's internal React entries, on React ${reactVersion}.
  cpSync(join(fixtureDirectory, "nodenext"), temporaryDirectory, { recursive: true });
  writeFileSync(
    join(temporaryDirectory, "package.json"),
    JSON.stringify({ name: "embed-consumer", private: true, type: "module" }),
  );

  const dependencies = [
    tarball,
    `react@${reactVersion}`,
    `react-dom@${reactVersion}`,
    `@types/react@${reactVersion}`,
    `@types/react-dom@${reactVersion}`,
    "typescript@5.9",
    "@types/node@24",
    "vite@8.3.8",
    ...(reactVersion === "19" ? ["next@16.4.6"] : []),
  ];
  execFileSync("npm", ["install", "--silent", "--no-package-lock", ...dependencies], {
    cwd: temporaryDirectory,
    stdio: "inherit",
  });
  run("./node_modules/.bin/tsc", ["-p", "tsconfig.json"], temporaryDirectory);
  run("./node_modules/.bin/vite", ["build", "--logLevel", "error"], temporaryDirectory);
  if (reactVersion === "19") {
    cpSync(join(temporaryDirectory, "next", "app"), join(temporaryDirectory, "app"), {
      recursive: true,
    });
    cpSync(
      join(temporaryDirectory, "next", "tsconfig.json"),
      join(temporaryDirectory, "tsconfig.json"),
    );
    run("./node_modules/.bin/next", ["build"], temporaryDirectory, {
      NEXT_TELEMETRY_DISABLED: "1",
    });
  }
  run(
    "node",
    [
      "--input-type=module",
      "--eval",
      `const react = await import(${JSON.stringify(`${packageName}/internal/react`)}); const client = await import(${JSON.stringify(`${packageName}/internal/client`)}); const dashboard = await import(${JSON.stringify(`${packageName}/internal/dashboard`)}); const charts = await import(${JSON.stringify(`${packageName}/internal/charts`)}); if (typeof react.EmbedClient !== "function" || react.EmbedClient !== client.EmbedClient || typeof dashboard.tileQuery !== "function" || !Array.isArray(charts.CHART_TYPES)) process.exit(1);`,
    ],
    temporaryDirectory,
  );
} finally {
  rmSync(temporaryDirectory, { recursive: true, force: true });
}
