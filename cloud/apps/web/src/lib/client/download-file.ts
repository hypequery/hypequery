import { errorOf } from "@/lib/semantic-draft/client/fetch";

/** The filename a response's `Content-Disposition` names, the UTF-8 form first. */
export function filenameOf(disposition: string | null) {
  if (!disposition) return null;
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1];
  if (encoded) {
    try {
      return decodeURIComponent(encoded);
    } catch {
      // Fall through to the plain name.
    }
  }
  return /filename="([^"]+)"/i.exec(disposition)?.[1] ?? null;
}

/**
 * Downloads a file the server builds, e.g. a tile's whole result. The
 * request carries the view in its body, never the URL, so filter values stay
 * out of logs and history; a refusal comes back as an error to show.
 */
export async function downloadFile(url: string, body: unknown, fallbackName: string) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(await errorOf(response, "The download failed."));
  const href = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = href;
  link.download = filenameOf(response.headers.get("content-disposition")) ?? fallbackName;
  document.body.append(link);
  link.click();
  link.remove();
  // Long enough for the browser to start saving it.
  setTimeout(() => URL.revokeObjectURL(href), 30_000);
}
