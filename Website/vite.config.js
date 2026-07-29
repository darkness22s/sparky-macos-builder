import { readFileSync, readdirSync } from "node:fs";
import { basename, resolve } from "node:path";

import { defineConfig, loadEnv } from "vite";

const root = resolve(import.meta.dirname);
const rootPages = readdirSync(root)
  .filter((name) => name.endsWith(".html"))
  .map((name) => [basename(name, ".html"), resolve(root, name)]);
const docsRoot = resolve(root, "docs");
const docsPages = readdirSync(docsRoot)
  .filter((name) => name.endsWith(".html"))
  .map((name) => [`docs-${basename(name, ".html")}`, resolve(docsRoot, name)]);

const readAsset = (name) => readFileSync(resolve(root, name));

const legacyPageAssetCompatibility = () => ({
  name: "sparky-legacy-page-asset-compatibility",
  apply: "build",
  generateBundle() {
    const compatibleStyles = Buffer.concat([
      readAsset("styles.css"),
      Buffer.from("\n"),
      readAsset("legacy-pages.css"),
    ]);
    for (const [fileName, source] of [
      ["styles.css", compatibleStyles],
      ["legacy-pages.css", readAsset("legacy-pages.css")],
      ["changelog.css", readAsset("changelog.css")],
      ["script.js", readAsset("script.js")],
      ["changelog.js", readAsset("changelog.js")],
      ["logo.svg", readAsset("logo.svg")],
      ["hero-iridescent.png", readAsset("hero-iridescent.png")],
    ]) {
      this.emitFile({ type: "asset", fileName, source });
    }
  },
});

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, root, "");
  return {
    plugins: [
      legacyPageAssetCompatibility(),
      {
        name: "sparky-analytics",
        transformIndexHtml: {
          order: "pre",
          handler() {
            return [
              {
                tag: "meta",
                attrs: {
                  name: "sparky-analytics-endpoint",
                  content: env.VITE_SPARKY_ANALYTICS_ENDPOINT || "",
                },
                injectTo: "head",
              },
              {
                tag: "meta",
                attrs: {
                  name: "clerk-publishable-key",
                  content:
                    process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY ||
                    env.VITE_CLERK_PUBLISHABLE_KEY ||
                    "",
                },
                injectTo: "head",
              },
              {
                tag: "meta",
                attrs: {
                  name: "convex-client-url",
                  content:
                    env.VITE_CONVEX_CLIENT_URL ||
                    "https://loyal-wildebeest-259.eu-west-1.convex.cloud",
                },
                injectTo: "head",
              },
              {
                tag: "script",
                attrs: { src: "/analytics.js", defer: true },
                injectTo: "head",
              },
            ];
          },
        },
      },
    ],
    build: {
      rollupOptions: {
        input: Object.fromEntries([...rootPages, ...docsPages]),
      },
    },
  };
});
