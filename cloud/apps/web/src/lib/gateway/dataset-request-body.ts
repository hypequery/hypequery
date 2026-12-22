import { MAX_PUBLIC_SEMANTIC_BODY_BYTES } from "@hypequery-app/execution-contract";
import { readBoundedBody, RequestBodyTooLargeError } from "@/lib/http/bounded-body";

export class DatasetRequestBodyTooLargeError extends Error {}

/** Valid JSON that isn't an object: an array, a string, a number or null. */
export class DatasetRequestBodyNotObjectError extends Error {}

/** Bound public input before JSON parsing or construction of the private envelope. */
export async function readDatasetRequestBody(request: Request): Promise<unknown> {
  let text: string;
  try {
    text = await readBoundedBody(request, MAX_PUBLIC_SEMANTIC_BODY_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) throw new DatasetRequestBodyTooLargeError();
    throw error;
  }
  if (text.length === 0) return {};
  const body: unknown = JSON.parse(text);
  // Anything but an object would run the default query, answering a question nobody asked.
  if (typeof body !== "object" || body === null || Array.isArray(body))
    throw new DatasetRequestBodyNotObjectError();
  return body;
}
