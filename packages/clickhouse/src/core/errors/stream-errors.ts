import { toHypequeryError } from './hypequery-error.js';

/**
 * Re-exposes a stream so a failure while reading it (a query that fails
 * mid-stream, an abort, a dropped connection) surfaces as a `HypequeryError`,
 * like a failure before the stream opened. Reads are pulled one chunk at a
 * time, so backpressure is unchanged, and cancelling the returned stream
 * cancels the source.
 */
export function withHypequeryStreamErrors<T>(source: ReadableStream<T>): ReadableStream<T> {
  const reader = source.getReader();
  return new ReadableStream<T>(
    {
      async pull(controller) {
        try {
          const { done, value } = await reader.read();
          if (done) controller.close();
          else controller.enqueue(value);
        } catch (error) {
          controller.error(toHypequeryError(error));
        }
      },
      cancel(reason) {
        return reader.cancel(reason);
      },
    },
    { highWaterMark: 0 },
  );
}
