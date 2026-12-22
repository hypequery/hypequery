import { readCliBody, readCliJson } from "./request-body";

/**
 * Request bodies for the device endpoints. RFC 8628 clients send
 * `application/x-www-form-urlencoded`; the hypequery CLI sends JSON like the
 * loopback token exchange. Both read the same parameters. In a form,
 * `capabilities` is space-separated, like an OAuth `scope`.
 */
export async function readDeviceParameters(
  request: Request,
): Promise<Record<string, unknown> | null> {
  const type = request.headers.get("content-type") ?? "";
  if (type.toLowerCase().startsWith("application/x-www-form-urlencoded")) {
    const form = new URLSearchParams((await readCliBody(request)) ?? "");
    const parameters: Record<string, unknown> = Object.fromEntries(form);
    const capabilities = form.get("capabilities");
    if (capabilities !== null) {
      parameters.capabilities = capabilities.split(" ").filter((value) => value.length > 0);
    }
    return parameters;
  }
  const body: unknown = await readCliJson(request);
  return typeof body === "object" && body !== null && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : null;
}
