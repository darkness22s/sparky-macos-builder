// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import { describe, expect, it } from "vite-plus/test";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  discoverSparkyModels,
  parseSparkyRemoteModelRecord,
} from "./SparkyModelCatalog.ts";

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("discoverSparkyModels", () => {
  it("parses the current Codex cache schema used by the GPT-5.6 lineup", () => {
    const model = parseSparkyRemoteModelRecord({
      slug: "gpt-5.6-luna",
      display_name: "GPT-5.6-Luna",
      default_reasoning_level: "medium",
      supported_reasoning_levels: [
        { effort: "low", description: "Fast" },
        { effort: "medium", description: "Balanced" },
        { effort: "high", description: "Deep" },
        { effort: "xhigh", description: "Extra high" },
        { effort: "max", description: "Maximum" },
      ],
      context_window: 272_000,
    });

    expect(model).toEqual({
      id: "gpt-5.6-luna",
      name: "GPT-5.6-Luna",
      defaultReasoningEffort: "medium",
      reasoningEfforts: [
        { id: "low" },
        { id: "medium" },
        { id: "high" },
        { id: "xhigh" },
        { id: "max" },
      ],
      contextWindowTokens: 272_000,
    });
  });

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
        return jsonResponse({ data: [{ id: "gpt-test" }] });
      }
      if (url.startsWith("https://api.anthropic.com/")) {
        return jsonResponse({
          data: [{ id: "claude-test", display_name: "Claude Test" }],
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
            },
            {
              name: "models/embedding-test",
              supportedGenerationMethods: ["embedContent"],
            },
          ],
        });
      }
      return jsonResponse({ data: [{ id: "zen-test" }] });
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
    for (const model of result.models) {
      expect(model.capabilities?.optionDescriptors ?? []).toEqual([]);
    }
  });

  it("uses only provider-advertised reasoning efforts", async () => {
    const result = await discoverSparkyModels(
      { OPENCODE_API_KEY: "zen-secret" },
      (async () =>
        jsonResponse({
          data: [
            {
              id: "deepseek-test",
              supported_reasoning_efforts: ["high"],
            },
            {
              id: "max-test",
              supportedReasoningEfforts: [{ reasoningEffort: "max" }],
            },
            {
              id: "extra-high-test",
              supportedReasoningEfforts: ["extra-high"],
            },
            {
              id: "flash-test",
              reasoning_options: [{ type: "toggle" }],
            },
          ],
        })) as unknown as typeof fetch,
    );

    const reasoningOptions = (slug: string) => {
      const descriptor = result.models
        .find((model) => model.slug === `opencode/${slug}`)
        ?.capabilities?.optionDescriptors?.find((candidate) => candidate.id === "reasoningEffort");
      return descriptor?.type === "select" ? descriptor.options.map((option) => option.id) : [];
    };

    expect(reasoningOptions("deepseek-test")).toEqual(["high"]);
    expect(reasoningOptions("max-test")).toEqual(["max"]);
    expect(reasoningOptions("extra-high-test")).toEqual(["xhigh"]);
    expect(reasoningOptions("flash-test")).toEqual(["none"]);
  });

  it("enriches id-only OpenCode Zen models from live per-model capability metadata", async () => {
    const fetchImplementation = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url === "https://opencode.ai/zen/v1/models") {
        return jsonResponse({
          data: [
            { id: "gpt-5.6-luna", object: "model" },
            { id: "deepseek-v4-flash", object: "model" },
          ],
        });
      }
      if (url === "https://models.dev/api.json") {
        return jsonResponse({
          opencode: {
            models: {
              "gpt-5.6-luna": {
                id: "gpt-5.6-luna",
                name: "GPT-5.6 Luna",
                description: "A long description that must not become a selector label.",
                reasoning: true,
                reasoning_options: [
                  {
                    type: "effort",
                    values: ["none", "low", "medium", "high", "xhigh", "max"],
                  },
                ],
                limit: { context: 1_050_000 },
              },
              "deepseek-v4-flash": {
                id: "deepseek-v4-flash",
                name: "DeepSeek V4 Flash",
                reasoning: true,
                reasoning_options: [
                  { type: "toggle" },
                  { type: "effort", values: ["high", "max"] },
                ],
              },
            },
          },
        });
      }
      throw new Error(`unexpected request: ${url}`);
    }) as typeof fetch;

    const result = await discoverSparkyModels(
      { OPENCODE_API_KEY: "zen-secret" },
      fetchImplementation,
    );

    const descriptorFor = (slug: string) => {
      const descriptor = result.models
        .find((model) => model.slug === `opencode/${slug}`)
        ?.capabilities?.optionDescriptors?.find((candidate) => candidate.id === "reasoningEffort");
      expect(descriptor?.type).toBe("select");
      return descriptor?.type === "select" ? descriptor : undefined;
    };

    const lunaReasoning = descriptorFor("gpt-5.6-luna");
    expect(lunaReasoning?.options.map((option) => option.id)).toEqual([
      "none",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
    expect(lunaReasoning?.options.map((option) => option.label)).toEqual([
      "None",
      "Low",
      "Medium",
      "High",
      "Extra High",
      "Max",
    ]);
    expect(lunaReasoning?.options.some((option) => option.label.includes("description"))).toBe(
      false,
    );

    const deepSeekReasoning = descriptorFor("deepseek-v4-flash");
    expect(deepSeekReasoning?.options.map((option) => option.id)).toEqual(["none", "high", "max"]);
    expect(
      result.models
        .find((model) => model.slug === "opencode/gpt-5.6-luna")
        ?.capabilities?.optionDescriptors?.find((descriptor) => descriptor.id === "contextWindow"),
    ).toMatchObject({
      type: "select",
      currentValue: "1050000",
    });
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
