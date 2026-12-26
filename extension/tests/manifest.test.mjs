// The manifest must reference only files that exist and keep the permission set minimal.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { EXT } from "./load.mjs";

const m = JSON.parse(readFileSync(EXT + "manifest.json", "utf8"));

test("manifest v3 with a semver version", () => {
  assert.equal(m.manifest_version, 3);
  assert.match(m.version, /^\d+\.\d+\.\d+$/);
});

test("every referenced file exists", () => {
  const files = [m.background.service_worker, m.action.default_popup, ...Object.values(m.icons),
    ...m.content_scripts.flatMap((c) => [...(c.js || []), ...(c.css || [])])];
  for (const f of files) assert.ok(existsSync(EXT + f), f);
});

test("permissions stay minimal", () => {
  // activeTab: the popup reads the open tab's URL (PDF / arXiv check) only when clicked; no install warning.
  assert.deepEqual([...m.permissions].sort(), ["activeTab", "offscreen", "storage", "tabCapture"]);
});

test("package.json and manifest versions match", () => {
  const pkg = JSON.parse(readFileSync(EXT + "../package.json", "utf8"));
  assert.equal(pkg.version, m.version);
});
