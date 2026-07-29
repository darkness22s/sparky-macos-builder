import assert from "node:assert/strict";
import { access, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = new URL(".", import.meta.url);
const dist = new URL("./dist/", root);

const readDist = (path) => readFile(new URL(path, dist), "utf8");

test("docs and changelog builds keep their scoped page layout", async () => {
  for (const path of ["changelog.html", "docs/index.html", "docs/overview.html"]) {
    const html = await readDist(path);
    assert.match(html, /class="[^"]*legacy-page/u, `${path} is missing legacy-page scope`);
    assert.match(html, /\/assets\/[^"]+\.css/u, `${path} is missing its compiled stylesheet`);
  }

  const assetNames = await Promise.all(
    ["changelog.html", "docs/overview.html"].map(async (path) => {
      const html = await readDist(path);
      return [...html.matchAll(/(?:href|src)="(\/assets\/[^"]+)"/gu)].map(
        (match) => match[1],
      );
    }),
  );
  for (const assetPath of new Set(assetNames.flat())) {
    await access(join(fileURLToPath(dist), assetPath.replace(/^\//u, "")));
  }
});

test("old cached HTML still has stable root assets after a deploy", async () => {
  for (const path of [
    "styles.css",
    "legacy-pages.css",
    "changelog.css",
    "script.js",
    "changelog.js",
    "logo.svg",
    "hero-iridescent.png",
  ]) {
    const file = new URL(path, dist);
    await access(file);
    assert.ok((await stat(file)).size > 0, `${path} is empty`);
  }

  const fallbackStyles = await readDist("styles.css");
  assert.match(fallbackStyles, /\.legacy-page \.nav/u);
  assert.match(fallbackStyles, /\.legacy-page \.docs-layout/u);
});

test("every documentation link target is included in the production build", async () => {
  const pages = [
    "getting-started",
    "git",
    "models",
    "overview",
    "preview",
    "prompts",
    "read-edit",
    "search",
    "sessions",
    "terminal",
    "troubleshooting",
    "web-search",
  ];
  await Promise.all(pages.map((page) => access(new URL(`docs/${page}.html`, dist))));
});
