// @effect-diagnostics nodeBuiltinImport:off globalTimers:off
import type { ServerProviderModel } from "@t3tools/contracts";
import { createModelCapabilities } from "@t3tools/shared/model";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

type FetchImplementation = typeof globalThis.fetch;

type ProviderDefinition = {
  readonly env?: "OPENAI_API_KEY" | "ANTHROPIC_API_KEY" | "GEMINI_API_KEY" | "OPENCODE_API_KEY";
  readonly prefix: "openai-codex" | "openai" | "anthropic" | "google" | "opencode";
  readonly label: "OpenAI Codex" | "OpenAI" | "Claude" | "Google" | "OpenCode Zen";
  readonly load: (
    apiKey: string,
    fetchImplementation: FetchImplementation,
    environment: NodeJS.ProcessEnv,
  ) => Promise<ReadonlyArray<RemoteModel>>;
};

function hasCodexAuthentication(environment: NodeJS.ProcessEnv): boolean {
  const environmentHome = environment.USERPROFILE?.trim() || environment.HOME?.trim();
  const authDirectory =
    environment.SPARKY_CODEX_HOME?.trim() ||
    environment.CODEX_HOME?.trim() ||
    (environmentHome ? NodePath.join(environmentHome, ".codex") : undefined);
  if (!authDirectory) return false;
  try {
    const credentials: unknown = JSON.parse(
      NodeFS.readFileSync(NodePath.join(authDirectory, "auth.json"), "utf8"),
    );
    return (
      isRecord(credentials) &&
      credentials.auth_mode === "chatgpt" &&
      isRecord(credentials.tokens) &&
      Boolean(nonEmptyString(credentials.tokens.access_token)) &&
      Boolean(nonEmptyString(credentials.tokens.refresh_token)) &&
      Boolean(nonEmptyString(credentials.tokens.account_id))
    );
  } catch {
    return false;
  }
}

type RemoteModel = {
  readonly id: string;
  readonly name?: string | undefined;
  readonly reasoningEfforts?: ReadonlyArray<{ readonly id: string; readonly label?: string }>;
  readonly defaultReasoningEffort?: string | undefined;
};

const DEFAULT_REASONING_EFFORTS: ReadonlyArray<{ readonly id: string; readonly label: string }> = [
  { id: "none", label: "None" },
  { id: "minimal", label: "Minimal" },
  { id: "low", label: "Low" },
  { id: "medium", label: "Medium" },
  { id: "high", label: "High" },
  { id: "xhigh", label: "Extra High" },
  { id: "max", label: "Max" },
  { id: "ultra", label: "Ultra" },
];

function contextWindowTokensForModel(model: string): number {
  const normalized = model.toLowerCase();
  if (normalized.includes("gemini")) return 1_048_576;
  if (normalized.includes("claude")) return 200_000;
  if (normalized.includes("gpt-4o") || normalized.includes("gpt-4.1")) return 128_000;
  return 128_000;
}

function contextWindowLabel(tokens: number): string {
  return tokens >= 1_000_000 ? `${Math.round(tokens / 1_000_000)}m` : `${Math.round(tokens / 1_000)}k`;
}

function modelCapabilities(
  provider: ProviderDefinition,
  remoteModel: RemoteModel,
  modelId: string,
) {
  const reasoningEfforts =
    remoteModel.reasoningEfforts && remoteModel.reasoningEfforts.length > 0
      ? remoteModel.reasoningEfforts
      : DEFAULT_REASONING_EFFORTS;
  const defaultReasoningEffort =
    remoteModel.defaultReasoningEffort ??
    (reasoningEfforts.some((effort) => effort.id === "medium") ? "medium" : reasoningEfforts[0]?.id);
  const contextWindow = contextWindowTokensForModel(`${provider.prefix}/${modelId}`);

  return createModelCapabilities({
    optionDescriptors: [
      {
        id: "reasoningEffort",
        label: "Reasoning",
        type: "select",
        options: reasoningEfforts.map((effort) => ({
          id: effort.id,
          label: effort.label || humanizeModelId(effort.id),
          ...(effort.id === defaultReasoningEffort ? { isDefault: true } : {}),
        })),
        ...(defaultReasoningEffort ? { currentValue: defaultReasoningEffort } : {}),
      },
      {
        id: "contextWindow",
        label: "Context Window",
        type: "select",
        options: [{ id: String(contextWindow), label: contextWindowLabel(contextWindow), isDefault: true }],
        currentValue: String(contextWindow),
      },
    ],
  });
}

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

function parseReasoningEfforts(value: unknown): ReadonlyArray<{
  readonly id: string;
  readonly label?: string;
}> {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (typeof entry === "string") {
      const id = nonEmptyString(entry);
      return id ? [{ id }] : [];
    }
    if (!isRecord(entry)) return [];
    const id =
      nonEmptyString(entry.reasoningEffort) ??
      nonEmptyString(entry.effort) ??
      nonEmptyString(entry.id);
    if (!id) return [];
    const label = nonEmptyString(entry.label);
    return [{ id, ...(label ? { label } : {}) }];
  });
}

function remoteModelFromRecord(value: Record<string, unknown>): RemoteModel | undefined {
  const id = nonEmptyString(value.id) ?? nonEmptyString(value.model);
  if (!id) return undefined;
  const reasoningEfforts = parseReasoningEfforts(
    value.supportedReasoningEfforts ??
      value.supported_reasoning_efforts ??
      value.reasoningEfforts ??
      value.reasoning_efforts,
  );
  const defaultReasoningEffort =
    nonEmptyString(value.defaultReasoningEffort) ?? nonEmptyString(value.default_reasoning_effort);
  return {
    id,
    name: nonEmptyString(value.display_name) ?? nonEmptyString(value.displayName),
    ...(reasoningEfforts.length > 0 ? { reasoningEfforts } : {}),
    ...(defaultReasoningEffort ? { defaultReasoningEffort } : {}),
  };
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
  return payload.data.flatMap((value) => (isRecord(value) ? remoteModelFromRecord(value) ?? [] : []));
}

async function loadOpenAIModels(
  apiKey: string,
  fetchImplementation: FetchImplementation,
  _environment: NodeJS.ProcessEnv,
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
  _environment: NodeJS.ProcessEnv,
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
  _environment: NodeJS.ProcessEnv,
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
        models.push(remoteModelFromRecord(value) ?? { id });
      }
    }
    pageToken = nonEmptyString(payload.nextPageToken);
  } while (pageToken);
  return models;
}

async function loadOpenCodeModels(
  apiKey: string,
  fetchImplementation: FetchImplementation,
  _environment: NodeJS.ProcessEnv,
): Promise<ReadonlyArray<RemoteModel>> {
  return parseOpenAICompatibleModels(
    await fetchJson(fetchImplementation, "https://opencode.ai/zen/v1/models", {
      headers: { Authorization: `Bearer ${apiKey}` },
    }),
  );
}

async function loadCodexModels(
  _apiKey: string,
  _fetchImplementation: FetchImplementation,
  environment: NodeJS.ProcessEnv,
): Promise<ReadonlyArray<RemoteModel>> {
  const binaryPath = environment.SPARKY_CODEX_BINARY?.trim() || "codex";
  const codexHome =
    environment.SPARKY_CODEX_HOME?.trim() || environment.CODEX_HOME?.trim() || undefined;
  return new Promise((resolve, reject) => {
    const child = NodeChildProcess.spawn(binaryPath, ["app-server"], {
      env: { ...environment, ...(codexHome ? { CODEX_HOME: codexHome } : {}) },
      windowsHide: true,
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let buffer = "";
    let stderr = "";
    let settled = false;
    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(new Error("Codex model discovery timed out"));
    }, REQUEST_TIMEOUT_MS);
    const finish = (error?: Error, models?: ReadonlyArray<RemoteModel>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      child.kill();
      if (error) reject(error);
      else resolve(models ?? []);
    };
    const send = (message: Record<string, unknown>) => {
      child.stdin.write(`${JSON.stringify(message)}\n`);
    };
    const handleLine = (line: string) => {
      if (!line.trim()) return;
      let message: unknown;
      try {
        message = JSON.parse(line);
      } catch {
        return;
      }
      if (!isRecord(message)) return;
      if (message.id === 1) {
        if (isRecord(message.error)) {
          finish(new Error(nonEmptyString(message.error.message) ?? "Codex initialization failed"));
          return;
        }
        send({ method: "initialized", params: {} });
        send({ id: 2, method: "model/list", params: {} });
        return;
      }
      if (message.id === 2) {
        if (isRecord(message.error)) {
          finish(new Error(nonEmptyString(message.error.message) ?? "Codex model discovery failed"));
          return;
        }
        const result = isRecord(message.result) ? message.result : {};
        const data = Array.isArray(result.data) ? result.data : [];
        const models = data.flatMap((entry) =>
          isRecord(entry) ? remoteModelFromRecord(entry) ?? [] : [],
        );
        finish(undefined, models);
      }
    };
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      buffer += chunk;
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        handleLine(buffer.slice(0, newline));
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");
      }
    });
    child.stderr.on("data", (chunk: string) => {
      stderr = `${stderr}${chunk}`.slice(-8192);
    });
    child.once("error", (cause) => finish(cause instanceof Error ? cause : new Error(String(cause))));
    child.once("close", (code) => {
      if (!settled && code !== 0) {
        finish(new Error(stderr.trim() || `Codex exited with code ${code ?? "unknown"}`));
      }
    });
    send({
      id: 1,
      method: "initialize",
      params: {
        clientInfo: { name: "sparky_desktop", title: "Sparky Desktop", version: "1.0.0" },
        capabilities: { experimentalApi: true },
      },
    });
  });
}

export type CodexModelLoader = (
  environment: NodeJS.ProcessEnv,
) => Promise<ReadonlyArray<RemoteModel>>;

const loadCodexModelsForDiscovery: CodexModelLoader = (environment) =>
  loadCodexModels("authenticated", globalThis.fetch, environment);

const PROVIDERS: ReadonlyArray<ProviderDefinition> = [
  {
    prefix: "openai-codex",
    label: "OpenAI Codex",
    load: loadCodexModels,
  },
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
  codexModelLoader: CodexModelLoader = loadCodexModelsForDiscovery,
): Promise<SparkyModelDiscovery> {
  const configured = PROVIDERS.flatMap((provider) => {
    if (!provider.env) {
      return hasCodexAuthentication(environment) ? [{ provider, apiKey: "authenticated" }] : [];
    }
    const apiKey = environment[provider.env]?.trim();
    return apiKey ? [{ provider, apiKey }] : [];
  });

  const results = await Promise.all(
    configured.map(async ({ provider, apiKey }) => {
      try {
        const remoteModels =
          provider.prefix === "openai-codex"
            ? await codexModelLoader(environment)
            : await provider.load(apiKey, fetchImplementation, environment);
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
              capabilities: modelCapabilities(provider, remoteModel, id),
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
