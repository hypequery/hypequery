import { defineBearerToken } from "@/lib/secrets/bearer-token";

const gatewayCredentialToken = defineBearerToken({
  marker: "hqgw_v1_",
  hashDomain: "hypequery:gateway-credential:v1\0",
  name: "Gateway credential",
});

export const GATEWAY_CREDENTIAL_TTL_MS = 90 * 24 * 60 * 60 * 1_000;

export type IssuedGatewayCredentialToken = {
  readonly token: string;
  readonly hashedToken: string;
  readonly tokenPrefix: string;
};

export function isGatewayCredentialToken(token: string) {
  return gatewayCredentialToken.is(token);
}

export function extractGatewayBearerToken(value: unknown) {
  if (typeof value !== "string" || value.includes(",")) return null;
  const match = /^Bearer ([^\s]+)$/i.exec(value);
  return match && isGatewayCredentialToken(match[1]!) ? match[1]! : null;
}

export function hashGatewayCredentialToken(token: string) {
  return gatewayCredentialToken.hash(token);
}

export function issueGatewayCredentialToken(entropy?: Uint8Array): IssuedGatewayCredentialToken {
  const { token, hash, displayPrefix } = gatewayCredentialToken.issue(entropy);
  return Object.freeze({ token, hashedToken: hash, tokenPrefix: displayPrefix });
}
