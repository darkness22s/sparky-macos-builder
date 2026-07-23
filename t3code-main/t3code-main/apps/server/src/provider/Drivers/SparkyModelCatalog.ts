import type { ServerProviderModel } from "@t3tools/contracts";

type FetchImplementation = typeof globalThis.fetch;

type ProviderDefinition = {
  readonly env: "OPENAI_API_KEY" | "ANTHROPIC_API_KEY" | "GEMINI_API_KEY" | "OPENCODE_API_KEY";
  readonly prefix: "openai" | "anthropic" | "google" | "opencode";
  readonly label: "OpenAI" | "Claude" | "Google" | "OpenCode Zen";
  readonly load: (
    apiKey: string,
    fetchImplementation: FetchImplementation,
  ) => Promise<ReadonlyArray<RemoteModel>>;
};

type RemoteModel = {
  readonly id: string;
  readonly name?: string | undefined;
};

export type SparkyModelDiscovery = {
  readonly models: ReadonlyArray<ServerProviderModel>;
  readonly configuredProviderCount: number;
  readonly errors: ReadonlyArray<string>;
};

const REQUEST_TIMEOUT_MS = 12_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function humanizeModelId(modelId: string): string {
  return modelId
    .replace(/^models\//u, "")
    .split(/[-_/]+/u)
    .filter(Boolean)
    .map((part) => {
      const lower = part.toLowerCase();
      if (lower === "gpt") return "GPT";
      if (lower === "ai") return "AI";
      if (lower === "tts") return "TTS";
      if (/^o\d+$/u.test(lower)) return lower;
      return `${part.charAt(0).toUpperCase()}${part.slice(1)}`;
    })
    .join(" ");
}

async function fetchJson(
  fetchImplementation: FetchImplementation,
  url: string,
  init: RequestInit,
): Promise<Record<string, unknown>> {
  const response = await fetchImplementation(url, {
    ...init,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  const payload: unknown = await response.json();
  if (!isRecord(payload)) {
    throw new Error("The model endpoint returned an invalid response");
  }
  return payload;
}

function parseOpenAICompatibleModels(payload: Record<string, unknown>): ReadonlyArray<RemoteModel> {
  if (!Array.isArray(payload.data)) return [];
  return payload.data.flatMap((value) => {
    if (!isRecord(value)) return [];
    const id = nonEmptyString(value.id);
    if (!id) return [];
    return [{ id, name: nonEmptyString(value.display_name) }];
  });
}

async function loadOpenAIModels(
  apiKey: string,
  fetchImplementation: FetchImplementation,
): Promise<ReadonlyArray<RemoteModel>> {
  return parseOpenAICompatibleModels(
    await fetchJson(fetchImplementation, "https://api.openai.com/v1/models", {
      headers: { Authorization: `Bearer ${apiKey}` },
    }),
  );
}

async function loadClaudeModels(
  apiKey: string,
  fetchImplementation: FetchImplementation,
): Promise<ReadonlyArray<RemoteModel>> {
  const models: RemoteModel[] = [];
  let afterId: string | undefined;
  do {
    const url = new URL("https://api.anthropic.com/v1/models");
    url.searchParams.set("limit", "1000");
    if (afterId) url.searchParams.set("after_id", afterId);
    const payload = await fetchJson(fetchImplementation, url.toString(), {
      headers: {
        "anthropic-version": "2023-06-01",
        "x-api-key": apiKey,
      },
    });
    const page = parseOpenAICompatibleModels(payload);
    models.push(...page);
    const hasMore = payload.has_more === true;
    afterId = hasMore ? nonEmptyString(payload.last_id) : undefined;
    if (hasMore && !afterId) break;
  } while (afterId);
  return models;
}

async function loadGoogleModels(
  apiKey: string,
  fetchImplementation: FetchImplementation,
): Promise<ReadonlyArray<RemoteModel>> {
  const models: RemoteModel[] = [];
  let pageToken: string | undefined;
  do {
    const url = new URL("https://generativelanguage.googleapis.com/v1beta/models");
    url.searchParams.set("pageSize", "1000");
    if (pageToken) url.searchParams.set("pageToken", pageToken);
    const payload = await fetchJson(fetchImplementation, url.toString(), {
      headers: { "x-goog-api-key": apiKey },
    });
    if (Array.isArray(payload.models)) {
      for (const value of payload.models) {
        if (!isRecord(value)) continue;
        const methods = Array.isArray(value.supportedGenerationMethods)
          ? value.supportedGenerationMethods
          : [];
        if (!methods.includes("generateContent")) continue;
        const id = nonEmptyString(value.name)?.replace(/^models\//u, "");
        if (!id) continue;
        models.push({ id, name: nonEmptyString(value.displayName) });
      }
    }
    pageToken = nonEmptyString(payload.nextPageToken);
  } while (pageToken);
  return models;
}

async function loadOpenCodeModels(
  apiKey: string,
  fetchImplementation: FetchImplementation,
): Promise<ReadonlyArray<RemoteModel>> {
  return parseOpenAICompatibleModels(
    await fetchJson(fetchImplementation, "https://opencode.ai/zen/v1/models", {
      headers: { Authorization: `Bearer ${apiKey}` },
    }),
  );
}

const PROVIDERS: ReadonlyArray<ProviderDefinition> = [
  {
    env: "OPENAI_API_KEY",
    prefix: "openai",
    label: "OpenAI",
    load: loadOpenAIModels,
  },
  {
    env: "ANTHROPIC_API_KEY",
    prefix: "anthropic",
    label: "Claude",
    load: loadClaudeModels,
  },
  {
    env: "GEMINI_API_KEY",
    prefix: "google",
    label: "Google",
    load: loadGoogleModels,
  },
  {
    env: "OPENCODE_API_KEY",
    prefix: "opencode",
    label: "OpenCode Zen",
    load: loadOpenCodeModels,
  },
];

export async function discoverSparkyModels(
  environment: NodeJS.ProcessEnv,
  fetchImplementation: FetchImplementation = globalThis.fetch,
): Promise<SparkyModelDiscovery> {
  const configured = PROVIDERS.flatMap((provider) => {
    const apiKey = environment[provider.env]?.trim();
    return apiKey ? [{ provider, apiKey }] : [];
  });

  const results = await Promise.all(
    configured.map(async ({ provider, apiKey }) => {
      try {
        const remoteModels = await provider.load(apiKey, fetchImplementation);
        const seen = new Set<string>();
        const models = remoteModels.flatMap((remoteModel): ReadonlyArray<ServerProviderModel> => {
          const id = remoteModel.id.trim().replace(/^models\//u, "");
          if (!id || seen.has(id)) return [];
          seen.add(id);
          const name = remoteModel.name?.trim() || humanizeModelId(id);
          return [
            {
              slug: `${provider.prefix}/${id}`,
              name,
              shortName: name,
              subProvider: provider.label,
              isCustom: false,
              capabilities: null,
            },
          ];
        });
        return { models, error: undefined };
      } catch (cause) {
        const detail = cause instanceof Error ? cause.message : String(cause);
        return {
          models: [] as ReadonlyArray<ServerProviderModel>,
          error: `${provider.label}: ${detail}`,
        };
      }
    }),
  );

  const models = results
    .flatMap((result) => result.models)
    .toSorted((left, right) => {
      const providerDelta =
        PROVIDERS.findIndex((provider) => provider.label === left.subProvider) -
        PROVIDERS.findIndex((provider) => provider.label === right.subProvider);
      return providerDelta || left.name.localeCompare(right.name, undefined, { numeric: true });
    })
    .map((model, index) => (index === 0 ? { ...model, isDefault: true } : model));

  return {
    models,
    configuredProviderCount: configured.length,
    errors: results.flatMap((result) => (result.error ? [result.error] : [])),
  };
}
