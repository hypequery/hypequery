/** A session API call from the embed admin, with the API's own error message on failure. */
export async function embedAdminRequest<T>(
  path: string,
  init: RequestInit & { readonly json?: unknown } = {},
): Promise<
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly status: number; readonly error: string }
> {
  const { json, ...rest } = init;
  try {
    const response = await fetch(path, {
      cache: "no-store",
      ...rest,
      ...(json === undefined
        ? {}
        : {
            body: JSON.stringify(json),
            headers: { "Content-Type": "application/json", ...rest.headers },
          }),
    });
    const body = (await response.json().catch(() => ({}))) as T & { error?: unknown };
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        error: typeof body.error === "string" ? body.error : "Something went wrong. Try again.",
      };
    }
    return { ok: true, data: body };
  } catch {
    return {
      ok: false,
      status: 0,
      error: "Couldn't reach hypequery. Check your connection.",
    };
  }
}
