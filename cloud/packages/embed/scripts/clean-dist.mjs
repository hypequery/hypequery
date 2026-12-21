import { rmSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const packageDirectory = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const distDirectory = resolve(packageDirectory, "dist");

if (basename(distDirectory) !== "dist" || dirname(distDirectory) !== packageDirectory) {
  throw new Error(`Refusing to clean unexpected path: ${distDirectory}`);
}

rmSync(distDirectory, { recursive: true, force: true });
