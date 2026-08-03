import assert from "node:assert/strict";
import { test, after } from "node:test";

import worker, { handleRequest, loadManifest, requestedPlatform, updateRequest, validateManifest } from "./index.js";

const env = { GITHUB_RELEASE_MANIFEST_URL: "https://github.com/example/sparky/releases/latest/download/sparky-release-manifest.json" };
const manifest = {
  version: "1.0.4",
  name: "Sparky 1.0.4",
  files: [
    { name: "Sparky-x64.exe", platform: "windows-x64", size: 123, contentType: "application/x-msdownload", sha256: "WINHASH", url: "https://github.com/example/sparky/releases/download/v1.0.4/Sparky-x64.exe" },
    { name: "latest.yml", platform: "windows-x64", size: 321, contentType: "text/yaml", url: "https://github.com/example/sparky/releases/download/v1.0.4/latest.yml" },
    { name: "Sparky-arm64.dmg", platform: "macos-arm64", size: 456, contentType: "application/x-apple-diskimage", url: "https://github.com/example/sparky/releases/download/v1.0.4/Sparky-arm64.dmg" },
    { name: "latest-mac-arm64.yml", platform: "macos-arm64", size: 654, contentType: "text/yaml", url: "https://github.com/example/sparky/releases/download/v1.0.4/latest-mac-arm64.yml" },
    { name: "Sparky-x64.dmg", platform: "macos-x64", size: 789, contentType: "application/x-apple-diskimage", url: "https://github.com/example/sparky/releases/download/v1.0.4/Sparky-x64.dmg" },
    { name: "latest-mac-x64.yml", platform: "macos-x64", size: 987, contentType: "text/yaml", url: "https://github.com/example/sparky/releases/download/v1.0.4/latest-mac-x64.yml" },
  ],
};

const originalFetch = globalThis.fetch;
globalThis.fetch = async (input) => String(input).includes("sparky-release-manifest")
  ? new Response(JSON.stringify(manifest), { status: 200, headers: { "content-type": "application/json" } })
  : new Response("installer-bytes", { status: 200, headers: { "content-type": "application/octet-stream", "content-length": "14", "accept-ranges": "bytes" } });
after(() => { globalThis.fetch = originalFetch; });

test("public downloads stream the GitHub release asset as an attachment", async () => {
  const windows = await handleRequest(new Request("https://sparky.llc/get?platform=windows"), env);
  assert.equal(windows.status, 200);
  assert.equal(windows.headers.get("location"), null);
  assert.equal(windows.headers.get("content-disposition"), 'attachment; filename="Sparky-x64.exe"');

  const arm = await handleRequest(new Request("https://sparky.llc/get?platform=macos"), env);
  assert.equal(arm.headers.get("content-disposition"), 'attachment; filename="Sparky-arm64.dmg"');
  const intel = await handleRequest(new Request("https://sparky.llc/get?platform=macosintel"), env);
  assert.equal(intel.headers.get("content-disposition"), 'attachment; filename="Sparky-x64.dmg"');
});

test("unsupported systems default to Windows and macOS resolves to Apple Silicon", () => {
  assert.equal(requestedPlatform(new Request("https://sparky.llc/get"), new URL("https://sparky.llc/get")), "windows-x64");
  assert.equal(requestedPlatform(new Request("https://sparky.llc/get", { headers: { "User-Agent": "Mozilla/5.0 (X11; Linux x86_64)" } }), new URL("https://sparky.llc/get")), "windows-x64");
  assert.equal(requestedPlatform(new Request("https://sparky.llc/get", { headers: { "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)" } }), new URL("https://sparky.llc/get")), "macos-arm64");
});

test("the manifest exposes the current GitHub release", async () => {
  const response = await handleRequest(new Request("https://sparky.llc/get/manifest"), env);
  const body = await response.json();
  assert.equal(body.version, "1.0.4");
  assert.equal(body.files[0].sha256, "WINHASH");
});

test("the desktop updater resolves only known release assets", async () => {
  const latest = await handleRequest(new Request("https://sparky.llc/get/updates/latest.yml"), env);
  assert.equal(latest.status, 302);
  assert.equal(latest.headers.get("location"), manifest.files[1].url);
  const arm = await handleRequest(new Request("https://sparky.llc/get/updates/macos/arm64/latest-mac.yml"), env);
  assert.equal(arm.headers.get("location"), manifest.files[3].url);
  const intel = await handleRequest(new Request("https://sparky.llc/get/updates/macos/x64/latest-mac.yml"), env);
  assert.equal(intel.headers.get("location"), manifest.files[5].url);
  const traversal = await handleRequest(new Request("https://sparky.llc/get/updates/%2e%2e%2fsecret"), env);
  assert.equal(traversal.status, 404);
});

test("architecture-specific updater paths cannot cross platforms", () => {
  assert.deepEqual(updateRequest("/get/updates/windows/latest.yml"), { platform: "windows-x64", name: "latest.yml" });
  assert.deepEqual(updateRequest("/get/updates/macos/arm64/latest-mac-arm64.yml"), { platform: "macos-arm64", name: "latest-mac-arm64.yml" });
  assert.deepEqual(updateRequest("/get/updates/macos/x64/latest-mac-x64.yml"), { platform: "macos-x64", name: "latest-mac-x64.yml" });
  assert.equal(updateRequest("/get/updates/macos/arm64/../secret"), null);
});

test("dynamic release manifests require complete HTTPS file metadata", () => {
  const valid = validateManifest({ version: "1.0.4", files: [{ name: "latest.yml", platform: "windows-x64", size: 321, url: "https://github.com/example/latest.yml" }] });
  assert.equal(valid.files[0].platform, "windows-x64");
  assert.throws(() => validateManifest({ version: "1.0.4", files: [{ name: "bad", platform: "windows-x64", size: 1, url: "http://unsafe.test/bad" }] }), /configured with HTTPS/u);
});

test("beta never replaces the stable launch build", async () => {
  const response = await handleRequest(new Request("https://sparky.llc/get?channel=beta"), env);
  assert.equal(response.status, 404);
});

test("missing GitHub configuration fails closed without an AWS fallback", async () => {
  await assert.rejects(() => loadManifest({}), /GITHUB_RELEASE_MANIFEST_URL is not configured/u);
  const response = await worker.fetch(new Request("https://sparky.llc/get"), {});
  assert.equal(response.status, 502);
});
