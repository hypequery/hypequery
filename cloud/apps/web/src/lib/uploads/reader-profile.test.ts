import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  ACCESS_PROFILE_QUERY,
  checkQueryBounds,
  parseAccessProfile,
  readonlyRisks,
} from "@hypequery/onboard-engine/access-profile";
import { describe, expect, it } from "vitest";

/** The profile the ingest worker gives every project's reader (`provisionSql`). */
const sql = readFileSync(
  join(__dirname, "../../../../../infra/upload-store/sql/01-reader-profile.sql"),
  "utf8",
).replace(/--.*$/gm, "");

function profileSettings() {
  const body = /CREATE SETTINGS PROFILE OR REPLACE hq_upload_reader SETTINGS([\s\S]*?);/.exec(sql);
  const settings = new Map<string, string>();
  for (const line of body![1]!.split(",")) {
    const match = /^\s*(\w+)\s*=\s*'?([^'\s]+)'?/.exec(line);
    if (match) settings.set(match[1]!, match[2]!);
  }
  return settings;
}

describe("the upload reader's settings profile", () => {
  it("passes the limits detection, so measure checks run on uploaded data", () => {
    const settings = profileSettings();
    // The probe reads these settings in order; a provisioned reader answers from its profile.
    const names = [...ACCESS_PROFILE_QUERY.matchAll(/getSetting\('(\w+)'\)/g)].map((m) => m[1]!);
    const missing = names.filter((name) => !settings.has(name));
    expect(missing).toEqual([]);
    const profile = parseAccessProfile(names.map((name) => settings.get(name)).join("\t"));
    expect(profile).not.toBeNull();
    expect(readonlyRisks(profile!)).toEqual([]);
    expect(checkQueryBounds(profile!)).toEqual({ kind: "profile" });
  });
});
