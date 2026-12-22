import { describe, expect, it } from "vitest";

import { readDeviceParameters } from "./device-request";
import { MAX_CLI_BODY_BYTES, readCliJson } from "./request-body";

function post(body: BodyInit, type = "application/json") {
  return new Request("https://cloud.hypequery.com/api/cli/device/code", {
    method: "POST",
    headers: { "Content-Type": type },
    body,
    duplex: "half",
  } as RequestInit);
}

/** A chunked body with no declared length, counting the chunks taken from it. */
function endless() {
  const taken = { chunks: 0 };
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      taken.chunks += 1;
      if (taken.chunks > 1_000) controller.close();
      else controller.enqueue(new Uint8Array(4 * 1024).fill(0x20));
    },
  });
  return { stream, taken };
}

describe("CLI sign-in request bodies", () => {
  it("reads JSON and forms", async () => {
    expect(await readCliJson(post('{"project":"billing"}'))).toEqual({ project: "billing" });
    expect(
      await readDeviceParameters(
        post("project=billing&capabilities=a%20b", "application/x-www-form-urlencoded"),
      ),
    ).toEqual({ project: "billing", capabilities: ["a", "b"] });
  });

  it("reads nothing from JSON that is invalid or over the limit", async () => {
    expect(await readCliJson(post("{"))).toBeNull();
    expect(await readCliJson(post(JSON.stringify("a".repeat(MAX_CLI_BODY_BYTES))))).toBeNull();
  });

  it.each(["application/json", "application/x-www-form-urlencoded"])(
    "cuts an unmeasured %s body off at the limit",
    async (type) => {
      const { stream, taken } = endless();
      const parameters = await readDeviceParameters(post(stream, type));
      expect(parameters ?? {}).toEqual({});
      expect(taken.chunks).toBeLessThan(10);
    },
  );
});
