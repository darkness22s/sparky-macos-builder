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

type RemoteReasoningEffort = {
  readonly id: string;
  readonly label?: string;
};

type RemoteContextWindow = {
  readonly id: string;
  readonly tokens: number;
  readonly label?: string;
};

export type RemoteModel = {
  readonly id: string;
  readonly name?: string | undefined;
  readonly reasoningEfforts?: ReadonlyArray<RemoteReasoningEffort>;
  readonly defaultReasoningEffort?: string | undefined;
  readonly contextWindows?: ReadonlyArray<RemoteContextWindow>;
  readonly defaultContextWindowTokens?: number | undefined;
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

function parseReasoningEfforts(value: unknown): ReadonlyArray<RemoteReasoningEffort> {
  const entries = Array.isArray(value)
    ? value
    : isRecord(value)
      ? (value.levels ?? value.options ?? value.values)
      : undefined;
  if (!Array.isArray(entries)) return [];
  const seen = new Set<string>();
  return entries.flatMap((entry) => {
    if (typeof entry === "string") {
      const id = nonEmptyString(entry);
      if (!id || seen.has(id)) return [];
      seen.add(id);
      return [{ id }];
    }
    if (!isRecord(entry)) return [];
    const id =
      nonEmptyString(entry.reasoningEffort) ??
      nonEmptyString(entry.effort) ??
      nonEmptyString(entry.id);
    if (!id || seen.has(id)) return [];
    seen.add(id);
    const label = nonEmptyString(entry.label) ?? nonEmptyString(entry.name);
    return [{ id, ...(label ? { label } : {}) }];
  });
}

function positiveInteger(value: unknown): number | undefined {
  if (typeof value !== "number") return undefined;
  return Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function contextWindowTokens(value: unknown): number | undefined {
  const numeric = positiveInteger(value);
  if (numeric) return numeric;
  if (typeof value !== "string") return undefined;

  const normalized = value.trim().toLowerCase().replaceAll(",", "");
  const match = normalized.match(/^(\d+(?:\.\d+)?)(?:\s*(tokens?|k|m|b))?$/u);
  if (!match) return undefined;
  const amount = Number(match[1]);
  if (!Number.isFinite(amount) || amount <= 0) return undefined;
  const unit = match[2] ?? "";
  const multiplier = unit.startsWith("b") ? 1_000_000_000 : unit === "m" ? 1_000_000 : unit === "k" ? 1_000 : 1;
  const tokens = amount * multiplier;
  return Number.isSafeInteger(tokens) && tokens > 0 ? tokens : undefined;
}

function canonicalContextWindowId(tokens: number): string {
  if (tokens % 1_000_000 === 0) return `${tokens / 1_000_000}m`;
  if (tokens % 1_000 === 0) return `${tokens / 1_000}k`;
  return String(tokens);
}

function humanizeContextWindow(tokens: number): string {
  return canonicalContextWindowId(tokens).replace(/m$/u, "M");
}

function parseContextWindowEntry(value: unknown): RemoteContextWindow | undefined {
  if (isRecord(value)) {
    const tokens =
      contextWindowTokens(value.tokens) ??
      contextWindowTokens(value.tokenLimit) ??
      contextWindowTokens(value.contextWindow) ??
      contextWindowTokens(value.context_window) ??
      contextWindowTokens(value.contextLength) ??
      contextWindowTokens(value.context_length) ??
      contextWindowTokens(value.maxTokens) ??
      contextWindowTokens(value.max_tokens) ??
      contextWindowTokens(value.value) ??
      contextWindowTokens(value.size);
    if (!tokens) return undefined;
    const label = nonEmptyString(value.label) ?? nonEmptyString(value.name);
    return {
      id: canonicalContextWindowId(tokens),
      tokens,
      ...(label ? { label } : {}),
    };
  }
  const tokens = contextWindowTokens(value);
  return tokens
    ? { id: canonicalContextWindowId(tokens), tokens, label: humanizeContextWindow(tokens) }
    : undefined;
}

function parseContextWindows(value: Record<string, unknown>): {
  readonly contextWindows: ReadonlyArray<RemoteContextWindow>;
  readonly defaultContextWindowTokens?: number;
} {
  const entries: unknown[] = [];
  for (const key of [
    "contextWindows",
    "context_windows",
    "supportedContextWindows",
    "supported_context_windows",
  ]) {
    const candidate = value[key];
    if (Array.isArray(candidate)) entries.push(...candidate);
    else if (candidate !== undefined) entries.push(candidate);
  }

  for (const key of [
    "contextWindow",
    "context_window",
    "contextLength",
    "context_length",
    "contextLengthTokens",
    "context_length_tokens",
    "contextWindowSize",
    "context_window_size",
    "maxInputTokens",
    "max_input_tokens",
    "maxContextTokens",
    "max_context_tokens",
    "maxContextLength",
    "max_context_length",
    "maxInputLength",
    "max_input_length",
    "inputTokenLimit",
    "input_token_limit",
  ]) {
    if (value[key] !== undefined) entries.push(value[key]);
  }

  for (const key of ["limit", "limits"]) {
    const limits = value[key];
    if (isRecord(limits) && limits.context !== undefined) entries.push(limits.context);
  }

  const seen = new Set<number>();
  const contextWindows = entries.flatMap((entry) => {
    const parsed = parseContextWindowEntry(entry);
    if (!parsed || seen.has(parsed.tokens)) return [];
    seen.add(parsed.tokens);
    return [parsed];
  });

  const defaultContextWindowTokens = [
    "defaultContextWindow",
    "default_context_window",
    "defaultContextWindowTokens",
    "default_context_window_tokens",
  ]
    .map((key) => contextWindowTokens(value[key]))
    .find((candidate): candidate is number => candidate !== undefined);

  return {
    contextWindows,
    ...(defaultContextWindowTokens ? { defaultContextWindowTokens } : {}),
  };
}

function remoteModelFromRecord(value: Record<string, unknown>): RemoteModel | undefined {
  const id = nonEmptyString(value.id) ?? nonEmptyString(value.model);
  if (!id) return undefined;
  const reasoningEfforts = parseReasoningEfforts(
    value.supportedReasoningEfforts ??
      value.supported_reasoning_efforts ??
      value.reasoningEfforts ??
      value.reasoning_efforts ??
      (isRecord(value.reasoning) ? value.reasoning : undefined),
  );
  const defaultReasoningEffort =
    nonEmptyString(value.defaultReasoningEffort) ?? nonEmptyString(value.default_reasoning_effort);
  const { contextWindows, defaultContextWindowTokens } = parseContextWindows(value);
  return {
    id,
    name: nonEmptyString(value.display_name) ?? nonEmptyString(value.displayName),
    ...(reasoningEfforts.length > 0 ? { reasoningEfforts } : {}),
    ...(defaultReasoningEffort ? { defaultReasoningEffort } : {}),
    ...(contextWindows.length > 0 ? { contextWindows } : {}),
    ...(defaultContextWindowTokens ? { defaultContextWindowTokens } : {}),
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
        models.push(remoteModelFromRecord({ ...value, id }) ?? { id });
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
          const supportedReasoningEfforts = remoteModel.reasoningEfforts ?? [];
          const defaultReasoningEffort = supportedReasoningEfforts.some(
            (effort) => effort.id === remoteModel.defaultReasoningEffort,
          )
            ? remoteModel.defaultReasoningEffort
            : undefined;
          const contextWindows = remoteModel.contextWindows ?? [];
          const defaultContextWindowTokens = contextWindows.some(
            (contextWindow) => contextWindow.tokens === remoteModel.defaultContextWindowTokens,
          )
            ? remoteModel.defaultContextWindowTokens
            : contextWindows.length === 1
              ? contextWindows[0]?.tokens
              : undefined;
          const optionDescriptors = [
            ...(supportedReasoningEfforts.length > 0
              ? [
                  {
                    id: "reasoningEffort",
                    label: "Reasoning",
                    type: "select" as const,
                    options: supportedReasoningEfforts.map((effort) => ({
                      id: effort.id,
                      label: effort.label || humanizeModelId(effort.id),
                      ...(effort.id === defaultReasoningEffort ? { isDefault: true } : {}),
                    })),
                    ...(defaultReasoningEffort ? { currentValue: defaultReasoningEffort } : {}),
                  },
                ]
              : []),
            ...(contextWindows.length > 0
              ? [
                  {
                    id: "contextWindow",
                    label: "Context Window",
                    type: "select" as const,
                    options: contextWindows.map((contextWindow) => ({
                      id: contextWindow.id,
                      label: contextWindow.label || humanizeContextWindow(contextWindow.tokens),
                      ...(contextWindow.tokens === defaultContextWindowTokens
                        ? { isDefault: true }
                        : {}),
                    })),
                    ...(defaultContextWindowTokens
                      ? { currentValue: canonicalContextWindowId(defaultContextWindowTokens) }
                      : {}),
                  },
                ]
              : []),
          ];
          return [
            {
              slug: `${provider.prefix}/${id}`,
              name,
              shortName: name,
              subProvider: provider.label,
              isCustom: false,
              capabilities:
                optionDescriptors.length > 0
                  ? createModelCapabilities({ optionDescriptors })
                  : null,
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
