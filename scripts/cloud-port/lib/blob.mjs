import { createHash } from "node:crypto";

/** The id git gives a file's contents: what `git hash-object` prints. */
export function gitBlobId(contents) {
  return createHash("sha1")
    .update(`blob ${contents.length}\0`)
    .update(contents)
    .digest("hex");
}

/** The git file mode for a working-tree file, from its permission bits. */
export function gitFileMode(permissionBits) {
  return permissionBits & 0o111 ? "100755" : "100644";
}
