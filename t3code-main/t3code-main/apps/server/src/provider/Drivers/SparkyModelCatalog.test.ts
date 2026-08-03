// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import { describe, expect, it } from "vite-plus/test";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { discoverSparkyModels } from "./SparkyModelCatalog.ts";

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("discoverSparkyModels", () => {
  it("adds ChatGPT Codex subscription models when the native auth file exists", async () => {
    const authDirectory = NodePath.join(
      NodeOS.tmpdir(),
      `sparky-codex-models-${process.pid}-${Date.now()}`,
    );
    NodeFS.mkdirSync(authDirectory, { recursive: true });
    NodeFS.writeFileSync(
      NodePath.join(authDirectory, "auth.json"),
      JSON.stringify({
        auth_mode: "chatgpt",
        tokens: {
          access_token: "access",
          refresh_token: "refresh",
          account_id: "account",
        },
      }),
      "utf8",
    );
    try {
      const result = await discoverSparkyModels(
        { SPARKY_CODEX_HOME: authDirectory },
        globalThis.fetch,
        async () => [
          {
            id: "gpt-5.6-sol",
            name: "GPT-5.6 Sol",
            reasoningEfforts: [
              { id: "low" },
              { id: "medium" },
              { id: "high" },
            ],
            defaultReasoningEffort: "medium",
            contextWindows: [
              { id: "128k", tokens: 128_000 },
              { id: "1m", tokens: 1_000_000 },
            ],
            defaultContextWindowTokens: 1_000_000,
          },
        ],
      );

      expect(result.configuredProviderCount).toBe(1);
      expect(result.errors).toEqual([]);
      expect(result.models.map((model) => model.slug)).toContain("openai-codex/gpt-5.6-sol");
      expect(result.models.every((model) => model.subProvider === "OpenAI Codex")).toBe(true);
      expect(
        result.models[0]?.capabilities?.optionDescriptors?.find(
          (descriptor) => descriptor.id === "reasoningEffort",
        ),
      ).toBeDefined();
      expect(
        result.models[0]?.capabilities?.optionDescriptors?.find(
          (descriptor) => descriptor.id === "contextWindow",
        ),
      ).toEqual({
        id: "contextWindow",
        label: "Context Window",
        type: "select",
        options: [
          { id: "128k", label: "128k" },
          { id: "1m", label: "1M", isDefault: true },
        ],
        currentValue: "1m",
      });
    } finally {
      NodeFS.rmSync(authDirectory, { recursive: true, force: true });
    }
  });

  it("fetches and namespaces every configured provider catalog", async () => {
    const requests: Array<{ readonly url: string; readonly headers: Headers }> = [];
    const fetchImplementation = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      requests.push({ url, headers: new Headers(init?.headers) });
      if (url.startsWith("https://api.openai.com/")) {
        return jsonResponse({
          data: [
            {
              id: "gpt-test",
              supportedReasoningEfforts: ["low", "high"],
              defaultReasoningEffort: "unsupported",
              context_window: 64_000,
            },
          ],
        });
      }
      if (url.startsWith("https://api.anthropic.com/")) {
        return jsonResponse({
          data: [
            {
              id: "claude-test",
              display_name: "Claude Test",
              supported_reasoning_efforts: ["medium"],
              default_reasoning_effort: "medium",
              context_window: "200k",
            },
          ],
          has_more: false,
        });
      }
      if (url.startsWith("https://generativelanguage.googleapis.com/")) {
        return jsonResponse({
          models: [
            {
              name: "models/gemini-test",
              displayName: "Gemini Test",
              supportedGenerationMethods: ["generateContent"],
              inputTokenLimit: 1_048_576,
            },
            {
              name: "models/embedding-test",
              supportedGenerationMethods: ["embedContent"],
            },
          ],
        });
      }
      return jsonResponse({
        data: [
          {
            id: "zen-test",
            supported_reasoning_efforts: ["low", "high"],
            default_reasoning_effort: "high",
            context_window: "128k",
          },
        ],
      });
    }) as typeof fetch;

    const result = await discoverSparkyModels(
      {
        OPENAI_API_KEY: "openai-secret",
        ANTHROPIC_API_KEY: "claude-secret",
        GEMINI_API_KEY: "google-secret",
        OPENCODE_API_KEY: "zen-secret",
      },
      fetchImplementation,
    );

    expect(result.configuredProviderCount).toBe(4);
    expect(result.errors).toEqual([]);
    expect(result.models.map((model) => [model.slug, model.subProvider])).toEqual([
      ["openai/gpt-test", "OpenAI"],
      ["anthropic/claude-test", "Claude"],
      ["google/gemini-test", "Google"],
      ["opencode/zen-test", "OpenCode Zen"],
    ]);
    expect(
      requests.find((request) => request.url.includes("openai.com"))?.headers.get("authorization"),
    ).toBe("Bearer openai-secret");
    expect(
      requests.find((request) => request.url.includes("anthropic.com"))?.headers.get("x-api-key"),
    ).toBe("claude-secret");
    expect(
      requests
        .find((request) => request.url.includes("googleapis.com"))
        ?.headers.get("x-goog-api-key"),
    ).toBe("google-secret");

    const openAi = result.models.find((model) => model.slug === "openai/gpt-test");
    expect(
      openAi?.capabilities?.optionDescriptors?.find(
        (descriptor) => descriptor.id === "reasoningEffort",
      ),
    ).toEqual({
      id: "reasoningEffort",
      label: "Reasoning",
      type: "select",
      options: [
        { id: "low", label: "Low" },
        { id: "high", label: "High" },
      ],
    });
    expect(
      openAi?.capabilities?.optionDescriptors?.find(
        (descriptor) => descriptor.id === "contextWindow",
      ),
    ).toEqual({
      id: "contextWindow",
      label: "Context Window",
      type: "select",
      options: [{ id: "64k", label: "64k", isDefault: true }],
      currentValue: "64k",
    });

    const google = result.models.find((model) => model.slug === "google/gemini-test");
    expect(
      google?.capabilities?.optionDescriptors?.find(
        (descriptor) => descriptor.id === "contextWindow",
      ),
    ).toEqual({
      id: "contextWindow",
      label: "Context Window",
      type: "select",
      options: [{ id: "1048576", label: "1048576", isDefault: true }],
      currentValue: "1048576",
    });

    for (const slug of ["anthropic/claude-test", "opencode/zen-test"]) {
      expect(
        result.models
          .find((model) => model.slug === slug)
          ?.capabilities?.optionDescriptors?.some((descriptor) => descriptor.id === "contextWindow"),
      ).toBe(true);
    }
  });

  it("keeps successful catalogs when another provider rejects its key", async () => {
    const fetchImplementation = (async (input: string | URL | Request) =>
      String(input).includes("openai.com")
        ? jsonResponse({ message: "invalid key" }, 401)
        : jsonResponse({ data: [{ id: "zen-test" }] })) as typeof fetch;

    const result = await discoverSparkyModels(
      { OPENAI_API_KEY: "bad", OPENCODE_API_KEY: "valid" },
      fetchImplementation,
    );

    expect(result.models.map((model) => model.slug)).toEqual(["opencode/zen-test"]);
    expect(result.errors).toEqual(["OpenAI: HTTP 401"]);
  });
});
