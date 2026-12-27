import { filenameOf, saveFile } from "@/lib/client/download-file";
import { errorOf } from "@/lib/semantic-draft/client/fetch";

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
  saveFile(
    await response.blob(),
    filenameOf(response.headers.get("content-disposition")) ?? fallbackName,
  );
}
