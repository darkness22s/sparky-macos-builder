// @effect-diagnostics nodeBuiltinImport:off globalTimers:off
import type { ServerProviderModel } from "@t3tools/contracts";
import {
  createModelCapabilities,
  normalizeReasoningEffortId,
  reasoningEffortLabel,
} from "@t3tools/shared/model";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

type FetchImplementation = typeof globalThis.fetch;

export type SparkyProviderPrefix = "openai-codex" | "openai" | "anthropic" | "google" | "opencode";

type ProviderDefinition = {
  readonly env?: "OPENAI_API_KEY" | "ANTHROPIC_API_KEY" | "GEMINI_API_KEY" | "OPENCODE_API_KEY";
  readonly prefix: SparkyProviderPrefix;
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

export type SparkyRemoteModel = {
  readonly id: string;
  readonly name?: string | undefined;
  readonly reasoningEfforts?: ReadonlyArray<{ readonly id: string; readonly label?: string }>;
  readonly reasoningSupported?: boolean | undefined;
  readonly defaultReasoningEffort?: string | undefined;
  readonly contextWindowTokens?: number | undefined;
};
type RemoteModel = SparkyRemoteModel;

function contextWindowLabel(tokens: number): string {
  if (tokens >= 1_000_000) {
    const millions = tokens / 1_000_000;
    return `${millions.toFixed(millions >= 10 ? 0 : 2).replace(/\.0+$/u, "").replace(/(\.\d*[1-9])0$/u, "$1")}m`;
  }
  return `${Math.round(tokens / 1_000)}k`;
}

export function modelCapabilitiesForRemoteModel(
  providerPrefix: SparkyProviderPrefix,
  remoteModel: RemoteModel,
  modelId: string,
): ReturnType<typeof createModelCapabilities> {
  const reasoningEfforts = (remoteModel.reasoningEfforts ?? []).flatMap((effort) => {
    const id = normalizeReasoningEffortId(effort.id);
    return id ? [{ id }] : [];
  });
  const advertisedDefault = remoteModel.defaultReasoningEffort
    ? normalizeReasoningEffortId(remoteModel.defaultReasoningEffort)
    : undefined;
  const defaultReasoningEffort =
    (advertisedDefault && reasoningEfforts.some((effort) => effort.id === advertisedDefault)
      ? advertisedDefault
      : undefined) ?? reasoningEfforts[0]?.id;
  const contextWindow = remoteModel.contextWindowTokens;
  const optionDescriptors = [];

  if (reasoningEfforts.length > 0) {
    optionDescriptors.push({
      id: "reasoningEffort" as const,
      label: "Reasoning",
      type: "select" as const,
      options: reasoningEfforts.map((effort) => ({
        id: effort.id,
        label: reasoningEffortLabel(effort.id),
        ...(effort.id === defaultReasoningEffort ? { isDefault: true as const } : {}),
      })),
      ...(defaultReasoningEffort ? { currentValue: defaultReasoningEffort } : {}),
    });
  }

  if (contextWindow !== undefined) {
    optionDescriptors.push({
      id: "contextWindow" as const,
      label: "Context Window",
      type: "select" as const,
      options: [{ id: String(contextWindow), label: contextWindowLabel(contextWindow), isDefault: true as const }],
      currentValue: String(contextWindow),
    });
  }

  return createModelCapabilities({
    optionDescriptors,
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

function positiveInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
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
  const seen = new Set<string>();
  const result: Array<{ readonly id: string }> = [];

  const append = (rawValue: unknown) => {
    const rawId = nonEmptyString(rawValue);
    if (!rawId) return;
    const id = normalizeReasoningEffortId(rawId);
    if (!id || seen.has(id)) return;
    seen.add(id);
    result.push({ id });
  };

  const visit = (candidate: unknown): void => {
    if (Array.isArray(candidate)) {
      for (const entry of candidate) visit(entry);
      return;
    }
    if (typeof candidate === "string") {
      append(candidate);
      return;
    }
    if (!isRecord(candidate)) return;

    const type = nonEmptyString(candidate.type)?.toLowerCase();
    if (type === "toggle") {
      append("none");
      return;
    }
    if (type) {
      // models.dev also advertises budget_tokens. The composer currently
      // exposes effort levels, so do not turn a numeric budget into a made-up
      // level or accidentally display the metadata field name.
      if (type !== "effort") return;
    }

    const nested =
      candidate.values ??
      candidate.options ??
      candidate.efforts ??
      candidate.supportedReasoningEfforts ??
      candidate.supported_reasoning_efforts ??
      candidate.supportedEfforts ??
      candidate.supported_efforts;
    if (nested !== undefined) {
      visit(nested);
      return;
    }

    const rawId =
      nonEmptyString(candidate.reasoningEffort) ??
      nonEmptyString(candidate.reasoning_effort) ??
      nonEmptyString(candidate.effort) ??
      nonEmptyString(candidate.id);
    if (rawId) {
      append(rawId);
      return;
    }

    // Accept map-shaped capability responses such as { low: true, high: true }
    // without treating arbitrary metadata fields as reasoning levels.
    for (const [key, enabled] of Object.entries(candidate)) {
      if (enabled === true) append(key);
    }
  };

  visit(value);
  return result;
}

function firstDefinedRecordValue(
  records: ReadonlyArray<Record<string, unknown> | undefined>,
  keys: ReadonlyArray<string>,
): unknown {
  for (const record of records) {
    if (!record) continue;
    for (const key of keys) {
      if (record[key] !== undefined) return record[key];
    }
  }
  return undefined;
}

function explicitReasoningSupport(
  records: ReadonlyArray<Record<string, unknown> | undefined>,
): boolean | undefined {
  const raw = firstDefinedRecordValue(records, [
    "reasoningSupported",
    "reasoning_supported",
    "supportsReasoning",
    "supports_reasoning",
    "reasoning",
  ]);
  return typeof raw === "boolean" ? raw : undefined;
}

function contextWindowTokensFromRecord(value: Record<string, unknown>): number | undefined {
  const limit = isRecord(value.limit) ? value.limit : undefined;
  const limits = isRecord(value.limits) ? value.limits : undefined;
  return (
    positiveInteger(value.contextWindowTokens) ??
    positiveInteger(value.context_window_tokens) ??
    positiveInteger(value.contextWindow) ??
    positiveInteger(value.context_window) ??
    positiveInteger(value.contextLength) ??
    positiveInteger(value.context_length) ??
    positiveInteger(value.inputTokenLimit) ??
    positiveInteger(value.input_token_limit) ??
    positiveInteger(value.maxContextTokens) ??
    positiveInteger(value.max_context_tokens) ??
    positiveInteger(limit?.context) ??
    positiveInteger(limit?.context_window) ??
    positiveInteger(limits?.context) ??
    positiveInteger(limits?.context_window)
  );
}

export function parseSparkyRemoteModelRecord(
  value: Record<string, unknown>,
  fallbackId?: string,
): RemoteModel | undefined {
  const id =
    nonEmptyString(value.id) ??
    nonEmptyString(value.model) ??
    nonEmptyString(value.slug) ??
    nonEmptyString(fallbackId) ??
    nonEmptyString(value.name)?.replace(/^models\//u, "");
  if (!id) return undefined;
  const reasoning = isRecord(value.reasoning) ? value.reasoning : undefined;
  const capabilities = isRecord(value.capabilities) ? value.capabilities : undefined;
  const reasoningRecords = [value, reasoning, capabilities];
  const reasoningValue = firstDefinedRecordValue(reasoningRecords, [
    "supportedReasoningEfforts",
    "supported_reasoning_efforts",
    "supportedReasoningLevels",
    "supported_reasoning_levels",
    "reasoningEfforts",
    "reasoning_efforts",
    "reasoning_options",
    "reasoningOptions",
    "supportedOptions",
    "supported_options",
  ]);
  const reasoningFieldPresent = reasoningValue !== undefined;
  const reasoningEfforts = parseReasoningEfforts(reasoningValue);
  const explicitSupport = explicitReasoningSupport(reasoningRecords);
  const reasoningSupported =
    explicitSupport === false
      ? false
      : reasoningEfforts.length > 0
        ? undefined
        : explicitSupport ?? (reasoningFieldPresent ? false : undefined);
  const defaultReasoningEffortRaw =
    nonEmptyString(value.defaultReasoningEffort) ??
    nonEmptyString(value.default_reasoning_effort) ??
    nonEmptyString(value.defaultReasoningLevel) ??
    nonEmptyString(value.default_reasoning_level) ??
    nonEmptyString(reasoning?.defaultReasoningEffort) ??
    nonEmptyString(reasoning?.default_reasoning_effort) ??
    nonEmptyString(reasoning?.default) ??
    nonEmptyString(capabilities?.defaultReasoningEffort) ??
    nonEmptyString(capabilities?.default_reasoning_effort);
  const defaultReasoningEffort = defaultReasoningEffortRaw
    ? normalizeReasoningEffortId(defaultReasoningEffortRaw)
    : undefined;
  const contextWindowTokens = contextWindowTokensFromRecord(value);
  const name =
    nonEmptyString(value.display_name) ??
    nonEmptyString(value.displayName) ??
    nonEmptyString(value.name);
  return {
    id,
    ...(name ? { name } : {}),
    ...(reasoningEfforts.length > 0 ? { reasoningEfforts } : {}),
    ...(reasoningSupported !== undefined ? { reasoningSupported } : {}),
    ...(defaultReasoningEffort ? { defaultReasoningEffort } : {}),
    ...(contextWindowTokens ? { contextWindowTokens } : {}),
  };
}

const remoteModelFromRecord = parseSparkyRemoteModelRecord;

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
  const entries = Array.isArray(payload.data)
    ? payload.data
    : Array.isArray(payload.models)
      ? payload.models
      : [];
  return entries.flatMap((value) => (isRecord(value) ? remoteModelFromRecord(value) ?? [] : []));
}

const MODELS_DEV_URL = "https://models.dev/api.json";

type ModelsDevCatalog = Record<string, unknown>;

async function loadModelsDevCatalog(
  fetchImplementation: FetchImplementation,
): Promise<ModelsDevCatalog | undefined> {
  try {
    return await fetchJson(fetchImplementation, MODELS_DEV_URL, {
      headers: { Accept: "application/json" },
    });
  } catch {
    // The provider's own catalog remains authoritative when the optional
    // metadata registry is unavailable. Never fail model discovery or invent
    // a broad hard-coded effort list just because this enrichment request
    // failed.
    return undefined;
  }
}

function modelsDevModelsForProvider(
  catalog: ModelsDevCatalog | undefined,
  providerPrefix: SparkyProviderPrefix,
): ReadonlyMap<string, RemoteModel> {
  if (!catalog) return new Map();
  const metadataProvider =
    (isRecord(catalog[providerPrefix]) ? catalog[providerPrefix] : undefined) ??
    (providerPrefix === "openai-codex" && isRecord(catalog.openai)
      ? catalog.openai
      : undefined);
  if (!metadataProvider || !isRecord(metadataProvider.models)) return new Map();

  const models = new Map<string, RemoteModel>();
  for (const [fallbackId, value] of Object.entries(metadataProvider.models)) {
    if (!isRecord(value)) continue;
    const model = remoteModelFromRecord(value, fallbackId);
    if (!model) continue;
    models.set(model.id.replace(/^models\//u, "").toLowerCase(), model);
  }
  return models;
}

/**
 * Load the optional capability registry once for a provider. The provider's
 * own model response remains authoritative; this map only fills fields that
 * the provider omitted (a common case for OpenCode Zen and custom Codex
 * models). A failure returns an empty map so discovery stays fail-closed.
 */
export async function loadModelsDevModelMap(
  providerPrefix: SparkyProviderPrefix,
  fetchImplementation: FetchImplementation = globalThis.fetch,
): Promise<ReadonlyMap<string, SparkyRemoteModel>> {
  return modelsDevModelsForProvider(await loadModelsDevCatalog(fetchImplementation), providerPrefix);
}

function mergeRemoteModel(
  base: RemoteModel,
  metadata: RemoteModel | undefined,
  metadataCapabilitiesAreAuthoritative = false,
): RemoteModel {
  if (!metadata) return base;
  const metadataHasReasoning =
    metadata.reasoningEfforts !== undefined || metadata.reasoningSupported !== undefined;
  const reasoningEfforts =
    metadataCapabilitiesAreAuthoritative && metadataHasReasoning
      ? metadata.reasoningEfforts
      : base.reasoningEfforts && base.reasoningEfforts.length > 0
        ? base.reasoningEfforts
        : base.reasoningSupported === false
          ? undefined
          : metadata.reasoningEfforts;
  const reasoningSupported =
    metadataCapabilitiesAreAuthoritative && metadataHasReasoning
      ? metadata.reasoningSupported
      : base.reasoningSupported ?? metadata.reasoningSupported;
  const name = base.name ?? metadata.name;
  const defaultReasoningEffort =
    metadataCapabilitiesAreAuthoritative && metadataHasReasoning
      ? metadata.defaultReasoningEffort
      : base.defaultReasoningEffort ?? metadata.defaultReasoningEffort;
  const contextWindowTokens =
    metadataCapabilitiesAreAuthoritative && metadata.contextWindowTokens !== undefined
      ? metadata.contextWindowTokens
      : base.contextWindowTokens ?? metadata.contextWindowTokens;
  return {
    id: base.id,
    ...(name ? { name } : {}),
    ...(reasoningEfforts && reasoningEfforts.length > 0 ? { reasoningEfforts } : {}),
    ...(reasoningSupported !== undefined ? { reasoningSupported } : {}),
    ...(defaultReasoningEffort ? { defaultReasoningEffort } : {}),
    ...(contextWindowTokens ? { contextWindowTokens } : {}),
  };
}

function enrichRemoteModels(
  providerPrefix: ProviderDefinition["prefix"],
  remoteModels: ReadonlyArray<RemoteModel>,
  catalog: ModelsDevCatalog | undefined,
): ReadonlyArray<RemoteModel> {
  const metadataModels = modelsDevModelsForProvider(catalog, providerPrefix);
  if (metadataModels.size === 0) return remoteModels;
  return remoteModels.map((model) =>
    mergeRemoteModel(
      model,
      metadataModels.get(model.id.replace(/^models\//u, "").toLowerCase()),
      providerPrefix === "openai-codex",
    ),
  );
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
        models.push(remoteModelFromRecord(value, id) ?? { id });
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
  const cachedModels = loadCodexModelsCache(environment, codexHome);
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
      if (cachedModels.length > 0) {
        resolve(cachedModels);
      } else {
        reject(new Error("Codex model discovery timed out"));
      }
    }, REQUEST_TIMEOUT_MS);
    const finish = (error?: Error, models?: ReadonlyArray<RemoteModel>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      child.kill();
      if (error) {
        if (cachedModels.length > 0) {
          resolve(cachedModels);
        } else {
          reject(error);
        }
      } else {
        resolve(mergeCodexRemoteModels(models ?? [], cachedModels));
      }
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
        const data = Array.isArray(result.data)
          ? result.data
          : Array.isArray(result.models)
            ? result.models
            : [];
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

function codexHomePath(environment: NodeJS.ProcessEnv, explicitHome?: string): string | undefined {
  const configured = explicitHome?.trim() || environment.SPARKY_CODEX_HOME?.trim() || environment.CODEX_HOME?.trim();
  if (configured) return configured.replace(/^~(?=$|[\\/])/u, environment.USERPROFILE ?? environment.HOME ?? "~");
  const home = environment.USERPROFILE?.trim() || environment.HOME?.trim();
  return home ? NodePath.join(home, ".codex") : undefined;
}

/** Read Codex's own model cache without exposing any credential fields. */
export function loadCodexModelsCache(
  environment: NodeJS.ProcessEnv,
  explicitHome?: string,
): ReadonlyArray<SparkyRemoteModel> {
  const home = codexHomePath(environment, explicitHome);
  if (!home) return [];
  try {
    const payload: unknown = JSON.parse(NodeFS.readFileSync(NodePath.join(home, "models_cache.json"), "utf8"));
    if (!isRecord(payload) || !Array.isArray(payload.models)) return [];
    return payload.models.flatMap((entry) => {
      if (!isRecord(entry) || entry.hidden === true || entry.supported_in_api === false) return [];
      return remoteModelFromRecord(entry) ?? [];
    });
  } catch {
    return [];
  }
}

export function mergeCodexRemoteModels(
  liveModels: ReadonlyArray<SparkyRemoteModel>,
  cachedModels: ReadonlyArray<SparkyRemoteModel>,
): ReadonlyArray<SparkyRemoteModel> {
  const merged = [...liveModels];
  const indexes = new Map(merged.map((model, index) => [model.id.toLowerCase(), index]));
  for (const cached of cachedModels) {
    const key = cached.id.toLowerCase();
    const existingIndex = indexes.get(key);
    if (existingIndex === undefined) {
      indexes.set(key, merged.length);
      merged.push(cached);
    }
  }
  return merged;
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

  // Several otherwise valid provider model endpoints expose ids only. Fetch
  // the live capability registry once per discovery pass so API-key catalogs
  // (especially OpenCode Zen) get the same exact per-model reasoning list as
  // the native OAuth model/list path. This is enrichment only and is allowed
  // to fail closed.
  const modelsDevCatalogPromise =
    configured.length > 0 ? loadModelsDevCatalog(fetchImplementation) : Promise.resolve(undefined);

  const results = await Promise.all(
    configured.map(async ({ provider, apiKey }) => {
      try {
        const remoteModels =
          provider.prefix === "openai-codex"
            ? await codexModelLoader(environment)
            : await provider.load(apiKey, fetchImplementation, environment);
        const enrichedRemoteModels = enrichRemoteModels(
          provider.prefix,
          remoteModels,
          await modelsDevCatalogPromise,
        );
        const seen = new Set<string>();
        const models = enrichedRemoteModels.flatMap(
          (remoteModel): ReadonlyArray<ServerProviderModel> => {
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
                capabilities: modelCapabilitiesForRemoteModel(provider.prefix, remoteModel, id),
              },
            ];
          },
        );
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
