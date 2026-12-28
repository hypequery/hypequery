import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ALLOWED,
  checkLicenses,
  EXCEPTIONS,
  licenseAllowed,
} from "./check-dependency-licenses.mjs";

test("permissive and file-level copyleft licences are allowed", () => {
  for (const license of ["MIT", "Apache-2.0", "ISC", "BSD-3-Clause", "MPL-2.0"]) {
    assert.equal(licenseAllowed(license), true, license);
  }
});

test("strong copyleft, source-available and unknown licences are refused", () => {
  for (const license of [
    "GPL-3.0-only",
    "AGPL-3.0-or-later",
    "SSPL-1.0",
    "BUSL-1.1",
    "UNLICENSED",
    "Unknown",
    "",
  ]) {
    assert.equal(licenseAllowed(license), false, license);
  }
  for (const license of ["GPL-3.0-only", "AGPL-3.0-or-later", "SSPL-1.0", "LGPL-3.0-or-later"]) {
    assert.equal(ALLOWED.has(license), false, license);
  }
});

test("an OR needs one allowed side, an AND needs every side", () => {
  assert.equal(licenseAllowed("(MPL-2.0 OR Apache-2.0)"), true);
  assert.equal(licenseAllowed("(GPL-2.0-only OR MIT)"), true);
  assert.equal(licenseAllowed("MIT AND ISC AND BSD-3-Clause"), true);
  assert.equal(licenseAllowed("(Apache-2.0 AND GPL-3.0-only)"), false);
});

test("a refused licence names its package, and an exception covers only its own package and licence", () => {
  const report = {
    MIT: [{ name: "left-pad" }],
    "GPL-3.0-only": [{ name: "copyleft-thing" }],
    "LGPL-3.0-or-later": [{ name: "@img/sharp-libvips-linux-x64" }, { name: "some-lgpl-library" }],
    "Remix Icon License 1.0": [{ name: "@remixicon/react" }],
  };
  const { refused, unused } = checkLicenses(report);
  assert.deepEqual(refused, [
    { name: "copyleft-thing", license: "GPL-3.0-only" },
    { name: "some-lgpl-library", license: "LGPL-3.0-or-later" },
  ]);
  assert.deepEqual(unused, []);
});

test("an exception that matches nothing is reported", () => {
  const { refused, unused } = checkLicenses({ MIT: [{ name: "left-pad" }] });
  assert.deepEqual(refused, []);
  assert.deepEqual(unused, EXCEPTIONS);
});

test("every exception says why", () => {
  for (const entry of EXCEPTIONS) assert.ok(entry.reason.length > 40, String(entry.package));
});
