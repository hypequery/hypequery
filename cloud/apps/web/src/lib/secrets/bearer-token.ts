import { createHash, randomBytes } from "node:crypto";

/**
 * A kind of bearer secret the app hands out: 32 random bytes in base64url
 * behind a marker that says what it is (`hqmt_v1_`, `hqmcu_`, …). Only a
 * domain-separated SHA-256 of the whole token is stored, so a database read
 * can't be replayed and one kind's digest never matches another's.
 *
 * Every stored digest depends on the marker and domain bytes; each kind's
 * known-answer test pins them.
 */
export type BearerTokenKind = {
  /** Whether `value` has this kind's exact shape. */
  readonly is: (value: string) => boolean;
  /** The digest stored for `token`. */
  readonly hash: (token: string) => string;
  /**
   * A new token, its digest, and the part of it a list may show: the marker
   * and eight characters, then an ellipsis.
   */
  readonly issue: (entropy?: Uint8Array) => {
    readonly token: string;
    readonly hash: string;
    readonly displayPrefix: string;
  };
};

const ENTROPY_BYTES = 32;
/** base64url of 32 bytes, unpadded. */
const BODY = "[A-Za-z0-9_-]{43}";
const DISPLAYED_BODY_CHARACTERS = 8;

export function defineBearerToken(spec: {
  /** What comes before the random body, e.g. `hqmt_v1_`. */
  readonly marker: string;
  /** What the digest is computed under; ends in a NUL so no domain prefixes another. */
  readonly hashDomain: string;
  /** Names the kind in the error a short entropy throws. */
  readonly name: string;
}): BearerTokenKind {
  const { marker, hashDomain, name } = spec;
  if (!/^[a-z0-9_]+$/.test(marker)) throw new Error(`Invalid bearer token marker "${marker}".`);
  if (!hashDomain.endsWith("\0")) throw new Error("A bearer token hash domain ends in NUL.");
  const pattern = new RegExp(`^${marker}${BODY}$`);
  const hash = (token: string) =>
    createHash("sha256").update(hashDomain).update(token).digest("hex");
  return Object.freeze({
    is: (value: string) => pattern.test(value),
    hash,
    issue: (entropy: Uint8Array = randomBytes(ENTROPY_BYTES)) => {
      if (entropy.byteLength !== ENTROPY_BYTES) {
        throw new Error(`${name} entropy must be ${ENTROPY_BYTES} bytes.`);
      }
      const token = `${marker}${Buffer.from(entropy).toString("base64url")}`;
      return Object.freeze({
        token,
        hash: hash(token),
        displayPrefix: `${token.slice(0, marker.length + DISPLAYED_BODY_CHARACTERS)}…`,
      });
    },
  });
}
