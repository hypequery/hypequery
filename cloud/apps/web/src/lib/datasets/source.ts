import type { VerifiedStoredDeploymentBundle } from "@/lib/control-plane/postgres";

export type DeploymentSourceFile = {
  readonly path: string;
  readonly contents: string | null;
  readonly byteLength: number;
};

export type DeploymentSourceSnapshot = {
  readonly entrypoint: string;
  readonly revision: {
    readonly commit: string;
    readonly dirty: boolean;
    readonly branch?: string;
  } | null;
  readonly files: readonly DeploymentSourceFile[];
};

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

function decodeSource(contentsBase64: string): string | null {
  try {
    return utf8Decoder.decode(Buffer.from(contentsBase64, "base64"));
  } catch {
    return null;
  }
}

export function sourceSnapshotFromBundle(
  bundle: VerifiedStoredDeploymentBundle,
): DeploymentSourceSnapshot | null {
  const source = bundle.manifest.source;
  if (!source) return null;
  const storedFiles = new Map(bundle.files.map((file) => [file.path, file]));
  return Object.freeze({
    entrypoint: source.entrypoint,
    revision: source.revision
      ? Object.freeze({
          commit: source.revision.commit,
          dirty: source.revision.dirty,
          ...(source.revision.branch ? { branch: source.revision.branch } : {}),
        })
      : null,
    files: Object.freeze(
      source.files.map((file) => {
        const stored = storedFiles.get(`${source.root}/${file.path}`);
        if (!stored) {
          throw new Error(`Verified source file is unavailable: ${file.path}`);
        }
        return Object.freeze({
          path: file.path,
          contents: decodeSource(stored.contentsBase64),
          byteLength: file.byteLength,
        });
      }),
    ),
  });
}
