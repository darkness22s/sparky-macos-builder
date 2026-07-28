import { readdirSync } from "node:fs";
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

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, root, "");
  return {
    plugins: [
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
