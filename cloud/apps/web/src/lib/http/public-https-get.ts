import { lookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { isBlockedNetworkAddress } from "@hypequery-app/execution-contract/network";

export class PublicFetchError extends Error {}

function withDeadline<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new PublicFetchError("The request timed out.")), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export interface PublicHttpsGetOptions {
  readonly maxBytes: number;
  readonly timeoutMs: number;
}

export interface PublicHttpsRequestOptions extends PublicHttpsGetOptions {
  readonly method: "GET" | "POST";
  /** Sent as is; `Host` and `Content-Length` are set here. */
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
}

export interface PublicHttpsResponse {
  readonly status: number;
  readonly body: string;
}

/**
 * GETs a customer-supplied HTTPS URL without reaching anything internal.
 * Anything but a 2xx answer is an error. See `publicHttpsRequest`.
 */
export async function publicHttpsGet(raw: string, options: PublicHttpsGetOptions): Promise<string> {
  const response = await publicHttpsRequest(raw, { ...options, method: "GET" });
  if (response.status < 200 || response.status >= 300) {
    throw new PublicFetchError(`The server answered HTTP ${response.status}.`);
  }
  return response.body;
}

/**
 * Sends one request to a customer-supplied HTTPS URL without reaching
 * anything internal, and returns whatever status it answers with.
 *
 * The host must resolve to a public address (the same list the executor and
 * connection test refuse), and the request is pinned to the address that was
 * checked, so DNS can't be swapped in between. No redirects are followed, no
 * credentials are sent unless the caller adds them, and the body and time are
 * bounded.
 */
export async function publicHttpsRequest(
  raw: string,
  { maxBytes, timeoutMs, method, headers = {}, body }: PublicHttpsRequestOptions,
): Promise<PublicHttpsResponse> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new PublicFetchError("The URL is not valid.");
  }
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new PublicFetchError("The URL must use https without credentials.");
  }
  // The standard port only: a customer URL is not a way to probe other services.
  if (url.port !== "" && url.port !== "443") {
    throw new PublicFetchError("The URL must use the standard https port.");
  }
  const deadline = Date.now() + timeoutMs;
  const remaining = () => Math.max(0, deadline - Date.now());
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = await withDeadline(lookup(hostname, { all: true, verbatim: true }), remaining());
  } catch {
    throw new PublicFetchError("The host could not be resolved.");
  }
  const target = addresses.find(
    ({ address, family }) => (family === 4 || family === 6) && !isBlockedNetworkAddress(address),
  );
  if (!target || addresses.some(({ address }) => isBlockedNetworkAddress(address))) {
    // A host with any private address could be rebound to it; refuse it whole.
    throw new PublicFetchError("The host must resolve only to public addresses.");
  }

  return new Promise<PublicHttpsResponse>((resolve, reject) => {
    const request = httpsRequest(
      {
        hostname: target.address,
        family: target.family,
        port: 443,
        method,
        path: `${url.pathname}${url.search}`,
        servername: isIP(hostname) ? undefined : hostname,
        headers: {
          Accept: "application/json",
          ...headers,
          Host: url.host,
          ...(body === undefined ? {} : { "Content-Length": String(Buffer.byteLength(body)) }),
        },
      },
      (response) => {
        const status = response.statusCode ?? 500;
        let text = "";
        let bytes = 0;
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => {
          bytes += Buffer.byteLength(chunk);
          if (bytes > maxBytes) {
            request.destroy(new PublicFetchError("The response is too large."));
            return;
          }
          text += chunk;
        });
        response.on("end", () => resolve({ status, body: text }));
      },
    );
    // An absolute deadline, not an idle timeout: a server trickling bytes
    // must not hold the request (and everyone waiting on it) open.
    const timer = setTimeout(
      () => request.destroy(new PublicFetchError("The request timed out.")),
      remaining(),
    );
    request.on("close", () => clearTimeout(timer));
    request.on("error", (error) =>
      reject(
        error instanceof PublicFetchError ? error : new PublicFetchError("The request failed."),
      ),
    );
    request.end(body);
  });
}
