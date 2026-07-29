import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const html = await readFile(new URL("./admin.html", import.meta.url), "utf8");
const script = await readFile(new URL("./admin.js", import.meta.url), "utf8");

test("Analytics exposes one all-platform Update action", () => {
  assert.match(html, /id="analytics-update-button"[^>]*>Update all apps</u);
  assert.match(script, /analytics-update-button/u);
  assert.match(script, /activateWorkspace\("releases-workspace"\)/u);
});

test("stable releases require Windows, Apple Silicon, and Intel bundles", () => {
  for (const id of ["release-files-windows", "release-files-mac-arm64", "release-files-mac-x64"]) {
    assert.match(html, new RegExp(`id="${id}"`, "u"));
  }
  for (const platform of ["windows-x64", "macos-arm64", "macos-x64"]) {
    assert.match(script, new RegExp(`"${platform}"`, "u"));
  }
  assert.match(script, /awsReleases:createUploadUrl/u);
  assert.match(script, /awsReleases:publish/u);
  assert.match(script, /sha256File/u);
  assert.match(script, /signed\.alreadyUploaded/u);
  assert.doesNotMatch(html, /Convex File Storage/u);
});
