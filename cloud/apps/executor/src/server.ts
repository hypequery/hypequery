import { executorRole } from "./role.js";

// One image, two services (decision 0023 §4). Each role's module starts on
// import, so the other role's configuration is never read or required.
if (executorRole(process.env) === "ingest") {
  const { startIngestWorker } = await import("./ingest/main.js");
  await startIngestWorker(process.env);
} else {
  await import("./execution-server.js");
}
