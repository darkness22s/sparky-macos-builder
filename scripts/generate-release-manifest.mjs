import { createHash } from "node:crypto";
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";

const args = new Map();
for (let index = 2; index < process.argv.length; index += 1) {
  const argument = process.argv[index];
  if (!argument.startsWith("--")) continue;
  args.set(argument.slice(2), process.argv[index + 1]);
  index += 1;
}

const directory = path.resolve(args.get("dir") ?? "release-assets");
const repository = args.get("repo");
const tag = args.get("tag");
const manifestPath = path.resolve(args.get("output") ?? path.join(directory, "sparky-release-manifest.json"));
const checksumsPath = path.resolve(args.get("checksums") ?? path.join(directory, "SHA256SUMS.txt"));
const version = tag?.replace(/^v/u, "");

if (!repository || !tag || !version) throw new Error("--repo, --tag, and a versioned --tag are required.");

const requiredAssets = [
  "Sparky-x64.exe",
  "Sparky-x64.exe.blockmap",
  "latest.yml",
  "Sparky-arm64.dmg",
  "Sparky-arm64.dmg.blockmap",
  "Sparky-arm64.zip",
  "latest-mac-arm64.yml",
  "Sparky-x64.dmg",
  "Sparky-x64.dmg.blockmap",
  "Sparky-x64.zip",
  "latest-mac-x64.yml",
];

const contentTypeFor = (name) => {
  if (name.endsWith(".exe")) return "application/x-msdownload";
  if (name.endsWith(".dmg")) return "application/x-apple-diskimage";
  if (name.endsWith(".zip")) return "application/zip";
  if (name.endsWith(".yml")) return "text/yaml";
  return "application/octet-stream";
};

const platformFor = (name) => {
  if (name === "Sparky-x64.exe" || name === "Sparky-x64.exe.blockmap" || name === "latest.yml") return "windows-x64";
  if (name.includes("arm64")) return "macos-arm64";
  return "macos-x64";
};

const available = new Set(await readdir(directory));
const missing = requiredAssets.filter((name) => !available.has(name));
if (missing.length > 0) throw new Error(`Missing release assets: ${missing.join(", ")}`);

const files = [];
const checksumLines = [];
for (const name of requiredAssets) {
  const filePath = path.join(directory, name);
  const bytes = await readFile(filePath);
  const metadata = await stat(filePath);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const url = `https://github.com/${repository}/releases/download/${tag}/${encodeURIComponent(name)}`;
  files.push({ name, platform: platformFor(name), size: metadata.size, contentType: contentTypeFor(name), sha256, url });
  checksumLines.push(`${sha256} *${name}`);
}

const manifest = {
  schemaVersion: 1,
  id: tag,
  version,
  name: `Sparky ${version}`,
  channel: "release",
  changelog: args.get("changelog") ?? `Sparky ${version} desktop installers`,
  publishedAt: new Date().toISOString(),
  files,
};

await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
await writeFile(checksumsPath, `${checksumLines.join("\n")}\n`, "utf8");
console.log(`Generated ${manifestPath}`);
console.log(`Generated ${checksumsPath}`);
