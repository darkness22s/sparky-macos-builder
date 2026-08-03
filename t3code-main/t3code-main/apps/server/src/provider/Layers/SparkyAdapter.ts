// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalDateInEffect:off globalTimers:off preferSchemaOverJson:off runEffectInsideEffect:off tryCatchInEffectGen:off
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  EventId,
  ProviderDriverKind,
  ProviderInstanceId,
  ApprovalRequestId,
  RuntimeItemId,
  RuntimeRequestId,
  ThreadId,
  type ModelCapabilities,
  type ProviderInteractionMode,
  type ProviderUserInputAnswers,
  type RuntimeMode,
  type ToolLifecycleItemType,
  TurnId,
  type ProviderRuntimeEvent,
  type ProviderSession,
} from "@t3tools/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as PubSub from "effect/PubSub";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { getModelSelectionStringOptionValue } from "@t3tools/shared/model";

import {
  ProviderAdapterProcessError,
  ProviderAdapterSessionNotFoundError,
  ProviderAdapterValidationError,
  type ProviderAdapterError,
} from "../Errors.ts";
import * as McpProviderSession from "../../mcp/McpProviderSession.ts";
import type { ProviderAdapterShape, ProviderThreadSnapshot } from "../Services/ProviderAdapter.ts";

const PROVIDER = ProviderDriverKind.make("sparky");
const T3_MCP_BEARER_TOKEN_ENV_VAR = "T3_MCP_BEARER_TOKEN";
const SPARKY_BROWSER_INSTRUCTIONS = `You are running inside Sparky Desktop. The t3-code MCP tools named preview_* control the collaborative browser shared with the user.
For browser work, first call preview_status. If no automation-capable preview is attached, call preview_open. Then use preview_navigate, preview_snapshot, and the focused interaction tools. Prefer snapshot-provided locators over coordinates.
Do not open the user's external browser or start a replacement browser automation stack when the preview_* tools are available.`;

export interface SparkyAdapterOptions {
  readonly instanceId: ProviderInstanceId;
  readonly binaryPath: string;
  readonly environment: NodeJS.ProcessEnv;
  readonly getCustomInstructions?: (() => Effect.Effect<string>) | undefined;
  readonly getModelCapabilities?: (
    model: string,
  ) => Effect.Effect<ModelCapabilities | null>;
}

export interface SparkyProcessResult {
  readonly response: string;
  readonly sessionId?: string | undefined;
}

export interface SparkyToolStartedEvent {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly arguments: unknown;
}

export interface SparkyToolCompletedEvent {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly output: string;
  readonly isError: boolean;
}

export interface SparkyUsageEvent {
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly totalTokens: number;
  readonly cumulativeTotalTokens: number;
}

export interface SparkyStreamCallbacks {
  readonly onDelta?: ((delta: string) => void) | undefined;
  readonly onToolStarted?: ((event: SparkyToolStartedEvent) => void) | undefined;
  readonly onToolCompleted?: ((event: SparkyToolCompletedEvent) => void) | undefined;
  readonly onUsage?: ((event: SparkyUsageEvent) => void) | undefined;
  readonly onApprovalRequested?: ((event: SparkyApprovalRequestedEvent) => void) | undefined;
  readonly onUserInputRequested?: ((event: SparkyUserInputRequestedEvent) => void) | undefined;
}

export interface SparkyApprovalRequestedEvent {
  readonly requestId: string;
  readonly toolName: string;
  readonly arguments: unknown;
}

export interface SparkyUserInputRequestedEvent {
  readonly requestId: string;
  readonly questions: unknown;
}

export interface SparkyAssistantSegmentCallbacks {
  readonly onStarted: (segmentId: string) => void;
  readonly onDelta: (segmentId: string, delta: string) => void;
  readonly onCompleted: (segmentId: string, text: string) => void;
}

export function extractSparkyProposedPlanMarkdown(text: string): string | undefined {
  const match = /<proposed_plan>\s*([\s\S]*?)\s*<\/proposed_plan>/iu.exec(text);
  const markdown = match?.[1]?.trim();
  return markdown && markdown.length > 0 ? markdown : undefined;
}

/** Resolve persisted selections against the current provider capability list. */
export function resolveSparkyModelOptionValue(
  capabilities: ModelCapabilities | null | undefined,
  optionId: string,
  rawValue: string | undefined,
): string | undefined {
  if (!capabilities) return rawValue;
  const descriptor = capabilities.optionDescriptors?.find((candidate) => candidate.id === optionId);
  if (!descriptor || descriptor.type !== "select") return undefined;
  if (rawValue && descriptor.options.some((option) => option.id === rawValue)) {
    return rawValue;
  }
  return descriptor.currentValue ?? descriptor.options.find((option) => option.isDefault)?.id;
}

// After this many turns, compaction fires - clears the Sparky session cursor
// so the next turn starts fresh with a summarized context.
const COMPACTION_TURN_THRESHOLD = 30;

// Maximum time a single Sparky turn is allowed to run before we kill it.
const TURN_TIMEOUT_DURATION = Duration.minutes(10);

interface SessionState {
  session: ProviderSession;
  snapshot: ProviderThreadSnapshot;
  nextTurn: number;
  turnCount: number;
}

type SparkyChildProcess = ReturnType<typeof NodeChildProcess.spawn>;

export function makeSparkyStreamDecoder(callbacks: SparkyStreamCallbacks = {}) {
  let stdoutBuffer = "";
  let result: SparkyProcessResult | undefined;
  let protocolError: Error | undefined;
  const processLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const event = JSON.parse(trimmed) as {
        type?: unknown;
        delta?: unknown;
        response?: unknown;
        sessionId?: unknown;
        toolCallId?: unknown;
        toolName?: unknown;
        arguments?: unknown;
        requestId?: unknown;
        questions?: unknown;
        output?: unknown;
        isError?: unknown;
        promptTokens?: unknown;
        completionTokens?: unknown;
        totalTokens?: unknown;
        cumulativeTotalTokens?: unknown;
      };
      if (event.type === "delta" && typeof event.delta === "string") {
        callbacks.onDelta?.(event.delta);
        return;
      }
      if (
        event.type === "tool.started" &&
        typeof event.toolCallId === "string" &&
        typeof event.toolName === "string"
      ) {
        callbacks.onToolStarted?.({
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          arguments: event.arguments,
        });
        return;
      }
      if (
        event.type === "usage" &&
        typeof event.promptTokens === "number" &&
        typeof event.completionTokens === "number" &&
        typeof event.totalTokens === "number" &&
        typeof event.cumulativeTotalTokens === "number"
      ) {
        callbacks.onUsage?.({
          promptTokens: event.promptTokens,
          completionTokens: event.completionTokens,
          totalTokens: event.totalTokens,
          cumulativeTotalTokens: event.cumulativeTotalTokens,
        });
        return;
      }
      if (
        event.type === "tool.completed" &&
        typeof event.toolCallId === "string" &&
        typeof event.toolName === "string" &&
        typeof event.output === "string" &&
        typeof event.isError === "boolean"
      ) {
        callbacks.onToolCompleted?.({
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          output: event.output,
          isError: event.isError,
        });
        return;
      }
      if (
        event.type === "approval.requested" &&
        typeof event.requestId === "string" &&
        typeof event.toolName === "string"
      ) {
        callbacks.onApprovalRequested?.({
          requestId: event.requestId,
          toolName: event.toolName,
          arguments: event.arguments,
        });
        return;
      }
      if (event.type === "user-input.requested" && typeof event.requestId === "string") {
        callbacks.onUserInputRequested?.({
          requestId: event.requestId,
          questions: event.questions,
        });
        return;
      }
      if (event.type === "result" && typeof event.response === "string") {
        result = {
          response: event.response,
          ...(typeof event.sessionId === "string" ? { sessionId: event.sessionId } : {}),
        };
      }
    } catch (cause) {
      protocolError = new Error("Sparky returned an invalid streaming event.", { cause });
    }
  };

  return {
    push(chunk: string): void {
      stdoutBuffer += chunk;
      let lineEnd = stdoutBuffer.indexOf("\n");
      while (lineEnd >= 0) {
        processLine(stdoutBuffer.slice(0, lineEnd));
        stdoutBuffer = stdoutBuffer.slice(lineEnd + 1);
        lineEnd = stdoutBuffer.indexOf("\n");
      }
    },
    finish(): SparkyProcessResult {
      processLine(stdoutBuffer);
      if (protocolError) throw protocolError;
      if (!result || result.response.trim().length === 0) {
        throw new Error("Sparky returned an empty streaming result.");
      }
      return result;
    },
  };
}

export function makeSparkyAssistantSegmenter(
  callbacks: SparkyAssistantSegmentCallbacks,
  makeSegmentId: () => string = NodeCrypto.randomUUID,
) {
  let activeSegment: { readonly id: string; text: string } | undefined;
  let sawText = false;

  const closeActiveSegment = () => {
    if (!activeSegment) return;
    callbacks.onCompleted(activeSegment.id, activeSegment.text);
    activeSegment = undefined;
  };

  const pushDelta = (delta: string) => {
    if (delta.length === 0) return;
    if (!activeSegment) {
      activeSegment = { id: makeSegmentId(), text: "" };
      callbacks.onStarted(activeSegment.id);
    }
    activeSegment.text += delta;
    sawText = true;
    callbacks.onDelta(activeSegment.id, delta);
  };

  return {
    pushDelta,
    closeBeforeTool: closeActiveSegment,
    finish(fallbackText: string): void {
      if (activeSegment) {
        closeActiveSegment();
        return;
      }
      if (!sawText && fallbackText.length > 0) {
        pushDelta(fallbackText);
        closeActiveSegment();
      }
    },
  };
}

function sparkyToolPresentation(
  toolName: string,
  argumentsValue: unknown,
): {
  readonly itemType: ToolLifecycleItemType;
  readonly title: string;
  readonly data: Record<string, unknown>;
} {
  const normalizedName = toolName.trim().toLowerCase();
  const rawInput =
    argumentsValue !== null && typeof argumentsValue === "object" && !Array.isArray(argumentsValue)
      ? (argumentsValue as Record<string, unknown>)
      : {};
  const itemType: ToolLifecycleItemType =
    normalizedName === "bash"
      ? "command_execution"
      : normalizedName === "write" || normalizedName === "edit"
        ? "file_change"
        : "dynamic_tool_call";
  const kind =
    normalizedName === "bash"
      ? "execute"
      : normalizedName === "grep" || normalizedName === "find"
        ? "search"
        : normalizedName;
  const titleByName: Record<string, string> = {
    bash: "Terminal",
    edit: "Edit file",
    find: "Find",
    grep: "Grep",
    ls: "List files",
    read: "Read file",
    write: "Write file",
  };
  return {
    itemType,
    title: titleByName[normalizedName] ?? toolName,
    data: {
      kind,
      toolName,
      rawInput,
      ...(typeof rawInput.command === "string" ? { command: rawInput.command } : {}),
    },
  };
}

function parseModelSelection(model: string | undefined): {
  readonly provider: string;
  readonly model: string;
  readonly baseUrl?: string | undefined;
} {
  const selected = model?.trim() || "GPT-5.6 Sol";
  const slash = selected.indexOf("/");
  if (slash <= 0 || slash === selected.length - 1) {
    return { provider: "openai", model: selected };
  }
  const provider = selected.slice(0, slash);
  const modelId = selected.slice(slash + 1);
  if (provider === "google") {
    return { provider: "gemini", model: modelId };
  }
  if (provider === "opencode") {
    return {
      provider: "opencode",
      model: modelId,
      baseUrl: "https://opencode.ai/zen/v1",
    };
  }
  return { provider, model: modelId };
}

const SPARKY_SESSION_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function sparkySessionFile(cwd: string, sessionId: string): string {
  return NodePath.join(cwd, ".sparky", "sessions", `${sessionId}.jsonl`);
}

function usableSparkySessionId(cwd: string, value: unknown): string | undefined {
  if (typeof value !== "string" || !SPARKY_SESSION_ID_PATTERN.test(value)) return undefined;
  return NodeFS.existsSync(sparkySessionFile(cwd, value)) ? value : undefined;
}

function sessionBindingFile(cwd: string, threadId: string): string {
  const bindingId = NodeCrypto.createHash("sha256").update(threadId).digest("hex");
  return NodePath.join(cwd, ".sparky", "t3-sessions", `${bindingId}.json`);
}

export function readSparkySessionBinding(cwd: string, threadId: string): string | undefined {
  try {
    const parsed = JSON.parse(NodeFS.readFileSync(sessionBindingFile(cwd, threadId), "utf8")) as {
      version?: unknown;
      threadId?: unknown;
      sparkySessionId?: unknown;
    };
    if (parsed.version !== 1 || parsed.threadId !== threadId) return undefined;
    return usableSparkySessionId(cwd, parsed.sparkySessionId);
  } catch {
    return undefined;
  }
}

/** Ensure .sparky/ is gitignored and remove from git index if already tracked. */
function ensureGitignoreAndUntrack(cwd: string): void {
  const gitignorePath = NodePath.join(cwd, ".gitignore");
  const sparkyEntry = "/.sparky/";

  let content: string;
  try {
    content = NodeFS.readFileSync(gitignorePath, "utf8");
  } catch {
    // No .gitignore yet — create one.
    NodeFS.writeFileSync(gitignorePath, `${sparkyEntry}\n`, "utf8");
    return;
  }

  const hasEntry = content.split("\n").some((line) => {
    const trimmed = line.trim();
    return (
      trimmed === sparkyEntry ||
      trimmed === "/.sparky" ||
      trimmed === ".sparky/" ||
      trimmed === ".sparky"
    );
  });

  if (!hasEntry) {
    NodeFS.writeFileSync(gitignorePath, `${content.trimEnd()}\n${sparkyEntry}\n`, "utf8");
  }

  // If .sparky/ was already tracked, remove it from the git index so the
  // gitignore entry takes effect and session files stop polluting diffs.
  try {
    NodeChildProcess.execSync("git rm --cached -r --quiet .sparky/", {
      cwd,
      stdio: "ignore",
    });
  } catch {
    // Either not a git repo, or .sparky/ wasn't tracked — both fine.
  }
}

export function writeSparkySessionBinding(cwd: string, threadId: string, sessionId: string): void {
  if (!usableSparkySessionId(cwd, sessionId)) {
    throw new Error(`Cannot bind missing Sparky session '${sessionId}'.`);
  }
  const bindingDirectory = NodePath.join(cwd, ".sparky", "t3-sessions");
  const bindingFile = sessionBindingFile(cwd, threadId);
  NodeFS.mkdirSync(bindingDirectory, { recursive: true });
  ensureGitignoreAndUntrack(cwd);
  const temporaryFile = `${bindingFile}.${process.pid}.${NodeCrypto.randomUUID()}.tmp`;
  NodeFS.writeFileSync(
    temporaryFile,
    `${JSON.stringify({ version: 1, threadId, sparkySessionId: sessionId })}\n`,
    "utf8",
  );
  NodeFS.renameSync(temporaryFile, bindingFile);
}

function sessionIdFromResumeCursor(
  cwd: string,
  threadId: string,
  resumeCursor: unknown,
): string | undefined {
  if (!resumeCursor || typeof resumeCursor !== "object") return undefined;
  const cursor = resumeCursor as { threadId?: unknown; sparkySessionId?: unknown };
  if (cursor.threadId !== threadId) return undefined;
  return usableSparkySessionId(cwd, cursor.sparkySessionId);
}

export function makeSparkyProcessArgs(input: {
  readonly cwd: string;
  readonly prompt: string;
  readonly model: string;
  readonly reasoningEffort?: string | undefined;
  readonly runtimeMode?: RuntimeMode | undefined;
  readonly interactionMode?: ProviderInteractionMode | undefined;
  readonly sessionId?: string | undefined;
  readonly customInstructions?: string | undefined;
  readonly mcpUrl?: string | undefined;
  readonly mcpBearerTokenEnvVar?: string | undefined;
}): string[] {
  const selection = parseModelSelection(input.model);
  const args = [
    "--json-stream",
    "--provider",
    selection.provider,
    "--model",
    selection.model,
    "--cwd",
    input.cwd,
    "--prompt-stdin",
  ];
  if (selection.baseUrl) {
    args.push("--base-url", selection.baseUrl);
  }
  if (input.sessionId) {
    args.push("--session", input.sessionId);
  }
  if (input.reasoningEffort?.trim()) {
    args.push("--effort", input.reasoningEffort.trim());
  }
  if (input.runtimeMode) {
    args.push("--runtime-mode", input.runtimeMode);
  }
  if (input.interactionMode) {
    args.push("--interaction-mode", input.interactionMode);
  }
  if (input.customInstructions?.trim()) {
    args.push("--append-system-prompt", input.customInstructions.trim());
  }
  if (input.mcpUrl?.trim() && input.mcpBearerTokenEnvVar?.trim()) {
    args.push("--mcp-url", input.mcpUrl.trim());
    args.push("--mcp-bearer-token-env-var", input.mcpBearerTokenEnvVar.trim());
  }
  return args;
}

function runSparky(input: {
  readonly binaryPath: string;
  readonly cwd: string;
  readonly prompt: string;
  readonly model: string;
  readonly reasoningEffort?: string | undefined;
  readonly runtimeMode?: RuntimeMode | undefined;
  readonly interactionMode?: ProviderInteractionMode | undefined;
  readonly environment: NodeJS.ProcessEnv;
  readonly activeChildren?: Map<string, SparkyChildProcess> | undefined;
  readonly childKey?: string | undefined;
  readonly callbacks?: SparkyStreamCallbacks | undefined;
  readonly sessionId?: string | undefined;
  readonly customInstructions?: string | undefined;
  readonly mcpUrl?: string | undefined;
  readonly mcpBearerTokenEnvVar?: string | undefined;
}) {
  return Effect.tryPromise({
    try: () =>
      new Promise<SparkyProcessResult>((resolve, reject) => {
        const args = makeSparkyProcessArgs(input);

        const child = NodeChildProcess.spawn(input.binaryPath, args, {
          cwd: input.cwd,
          env: input.environment,
          windowsHide: true,
          shell: false,
          stdio: ["pipe", "pipe", "pipe"],
        });
        if (input.childKey) input.activeChildren?.set(input.childKey, child);

        let stderr = "";
        const appendStderr = (chunk: string) => {
          const next = stderr + chunk;
          stderr = next.length > 65_536 ? next.slice(-65_536) : next;
        };
        const decoder = makeSparkyStreamDecoder(input.callbacks);
        child.stdout.setEncoding("utf8");
        child.stderr.setEncoding("utf8");
        child.stdout.on("data", (chunk: string) => {
          decoder.push(chunk);
        });
        child.stderr.on("data", (chunk: string) => {
          appendStderr(chunk);
        });
        child.stdin.on("error", (error) => {
          appendStderr(`\nUnable to send the prompt to Sparky: ${error.message}`);
        });
        child.stdin.write(`${JSON.stringify({ type: "prompt", prompt: input.prompt })}\n`, "utf8");
        const timeout = setTimeout(() => {
          child.kill("SIGKILL");
          appendStderr(
            `\nSparky turn timed out after ${TURN_TIMEOUT_DURATION}.`,
          );
        }, Duration.toMillis(TURN_TIMEOUT_DURATION));
        child.once("error", (err) => {
          clearTimeout(timeout);
          reject(err);
        });
        child.once("close", (code) => {
          clearTimeout(timeout);
          if (input.childKey) input.activeChildren?.delete(input.childKey);
          if (code !== 0) {
            reject(
              new Error(
                stderr.trim() ||
                  `Sparky exited before returning a result (exit code ${code ?? "unknown"}).`,
              ),
            );
            return;
          }
          try {
            resolve(decoder.finish());
          } catch (cause) {
            reject(cause);
          }
        });
      }),
    catch: (cause) =>
      new ProviderAdapterProcessError({
        provider: PROVIDER,
        threadId: "standalone",
        detail: cause instanceof Error ? cause.message : String(cause),
        cause,
      }),
  });
}

export const makeSparkyAdapter = (options: SparkyAdapterOptions) =>
  Effect.gen(function* () {
    const adapterScope = yield* Scope.Scope;
    const runtimeEvents = yield* PubSub.unbounded<ProviderRuntimeEvent>();
    const sessions = new Map<ThreadId, SessionState>();
    const activeChildren = new Map<string, SparkyChildProcess>();
    const activeFibers = new Map<string, Fiber.Fiber<void>>();
    const pendingRequests = new Map<
      string,
      {
        readonly child: SparkyChildProcess;
        readonly threadId: ThreadId;
        readonly turnId: TurnId;
        readonly requestType: "command_execution_approval" | "file_change_approval";
      }
    >();
    const pendingUserInputs = new Map<
      string,
      { readonly child: SparkyChildProcess; readonly threadId: ThreadId; readonly turnId: TurnId }
    >();

    const stamp = (threadId: ThreadId, turnId?: TurnId) => ({
      eventId: EventId.make(NodeCrypto.randomUUID()),
      provider: PROVIDER,
      providerInstanceId: options.instanceId,
      threadId,
      createdAt: new Date().toISOString(),
      ...(turnId ? { turnId } : {}),
    });
    const publish = (event: ProviderRuntimeEvent) =>
      PubSub.publish(runtimeEvents, event).pipe(Effect.asVoid);
    const missingSession = (threadId: ThreadId) =>
      Effect.fail(
        new ProviderAdapterSessionNotFoundError({
          provider: PROVIDER,
          threadId: String(threadId),
        }),
      );

    const executeTurn = (
      state: SessionState,
      turnId: TurnId,
      prompt: string,
      model: string,
      reasoningEffort: string | undefined,
      contextWindowTokens: number | undefined,
      runtimeMode: RuntimeMode,
      interactionMode: ProviderInteractionMode,
    ) => {
      const threadId = state.session.threadId;
      const childKey = `${threadId}:${turnId}`;
      const cwd = state.session.cwd ?? process.cwd();
      const toolPresentations = new Map<string, ReturnType<typeof sparkyToolPresentation>>();
      return Effect.gen(function* () {
        yield* publish({
          type: "turn.started",
          ...stamp(threadId, turnId),
          payload: { model },
        });
        const assistantSegments = makeSparkyAssistantSegmenter({
          onStarted: (segmentId) => {
            Effect.runSync(
              publish({
                type: "item.started",
                ...stamp(threadId, turnId),
                itemId: RuntimeItemId.make(segmentId),
                payload: { itemType: "assistant_message", status: "inProgress" },
              }),
            );
          },
          onDelta: (segmentId, delta) => {
            Effect.runSync(
              publish({
                type: "content.delta",
                ...stamp(threadId, turnId),
                itemId: RuntimeItemId.make(segmentId),
                payload: { streamKind: "assistant_text", delta },
              }),
            );
          },
          onCompleted: (segmentId, text) => {
            Effect.runSync(
              publish({
                type: "item.completed",
                ...stamp(threadId, turnId),
                itemId: RuntimeItemId.make(segmentId),
                payload: {
                  itemType: "assistant_message",
                  status: "completed",
                  detail: text,
                },
              }),
            );
            if (interactionMode === "plan") {
              const planMarkdown = extractSparkyProposedPlanMarkdown(text);
              if (planMarkdown) {
                Effect.runSync(
                  publish({
                    type: "turn.proposed.completed",
                    ...stamp(threadId, turnId),
                    payload: { planMarkdown },
                  }),
                );
              }
            }
          },
        });

        const customInstructions = options.getCustomInstructions
          ? yield* options.getCustomInstructions()
          : "";
        const mcpSession = McpProviderSession.readMcpProviderSession(threadId);
        const effectiveInstructions = [
          customInstructions.trim(),
          ...(mcpSession ? [SPARKY_BROWSER_INSTRUCTIONS] : []),
        ]
          .filter((instructions) => instructions.length > 0)
          .join("\n\n");
        const result = yield* runSparky({
          binaryPath: options.binaryPath,
          cwd,
          prompt,
          model,
          reasoningEffort,
          runtimeMode,
          interactionMode,
          environment: mcpSession
            ? {
                ...options.environment,
                [T3_MCP_BEARER_TOKEN_ENV_VAR]: mcpSession.authorizationHeader.replace(
                  /^Bearer\s+/u,
                  "",
                ),
              }
            : options.environment,
          activeChildren,
          childKey,
          sessionId: sessionIdFromResumeCursor(cwd, String(threadId), state.session.resumeCursor),
          customInstructions: effectiveInstructions,
          ...(mcpSession
            ? {
                mcpUrl: mcpSession.endpoint,
                mcpBearerTokenEnvVar: T3_MCP_BEARER_TOKEN_ENV_VAR,
              }
            : {}),
          callbacks: {
            onDelta: assistantSegments.pushDelta,
            onUsage: (usage) => {
              Effect.runSync(
                publish({
                  type: "thread.token-usage.updated",
                  ...stamp(threadId, turnId),
                  payload: {
                    usage: {
                      usedTokens: Math.max(0, Math.round(usage.totalTokens)),
                      totalProcessedTokens: Math.max(
                        0,
                        Math.round(usage.cumulativeTotalTokens),
                      ),
                      ...(contextWindowTokens !== undefined
                        ? { maxTokens: Math.max(0, Math.round(contextWindowTokens)) }
                        : {}),
                      inputTokens: Math.max(0, Math.round(usage.promptTokens)),
                      outputTokens: Math.max(0, Math.round(usage.completionTokens)),
                      lastUsedTokens: Math.max(0, Math.round(usage.totalTokens)),
                      lastInputTokens: Math.max(0, Math.round(usage.promptTokens)),
                      lastOutputTokens: Math.max(0, Math.round(usage.completionTokens)),
                      compactsAutomatically: true,
                    },
                  },
                }),
              );
            },
            onToolStarted: (event) => {
              assistantSegments.closeBeforeTool();
              const toolItemId = RuntimeItemId.make(event.toolCallId);
              const presentation = sparkyToolPresentation(event.toolName, event.arguments);
              toolPresentations.set(event.toolCallId, presentation);
              const data = { ...presentation.data, toolCallId: event.toolCallId };
              Effect.runSync(
                Effect.all(
                  [
                    publish({
                      type: "item.started",
                      ...stamp(threadId, turnId),
                      itemId: toolItemId,
                      payload: {
                        itemType: presentation.itemType,
                        status: "inProgress",
                        title: presentation.title,
                        data,
                      },
                    }),
                    publish({
                      type: "item.updated",
                      ...stamp(threadId, turnId),
                      itemId: toolItemId,
                      payload: {
                        itemType: presentation.itemType,
                        status: "inProgress",
                        title: presentation.title,
                        data,
                      },
                    }),
                  ],
                  { concurrency: 1, discard: true },
                ),
              );
            },
            onToolCompleted: (event) => {
              const toolItemId = RuntimeItemId.make(event.toolCallId);
              const presentation =
                toolPresentations.get(event.toolCallId) ??
                sparkyToolPresentation(event.toolName, {});
              toolPresentations.delete(event.toolCallId);
              Effect.runSync(
                publish({
                  type: "item.completed",
                  ...stamp(threadId, turnId),
                  itemId: toolItemId,
                  payload: {
                    itemType: presentation.itemType,
                    status: event.isError ? "failed" : "completed",
                    title: presentation.title,
                    ...(event.output.trim() ? { detail: event.output } : {}),
                    data: {
                      ...presentation.data,
                      toolCallId: event.toolCallId,
                      result: { output: event.output, isError: event.isError },
                    },
                  },
                }),
              );
            },
            onApprovalRequested: (event) => {
              const child = activeChildren.get(childKey);
              if (!child) return;
              const requestId = ApprovalRequestId.make(event.requestId);
              const runtimeRequestId = RuntimeRequestId.make(event.requestId);
              const requestType =
                event.toolName === "bash" ? "command_execution_approval" : "file_change_approval";
              pendingRequests.set(String(requestId), { child, threadId, turnId, requestType });
              Effect.runSync(
                publish({
                  type: "request.opened",
                  ...stamp(threadId, turnId),
                  requestId: runtimeRequestId,
                  payload: {
                    requestType,
                    detail: `${event.toolName} requested by Sparky`,
                    args: { toolName: event.toolName, input: event.arguments },
                  },
                }),
              );
            },
            onUserInputRequested: (event) => {
              const child = activeChildren.get(childKey);
              if (!child) return;
              const requestId = RuntimeRequestId.make(event.requestId);
              const questions = Array.isArray(event.questions)
                ? event.questions.flatMap((question, index) => {
                    if (!question || typeof question !== "object") return [];
                    const raw = question as Record<string, unknown>;
                    const text = typeof raw.question === "string" ? raw.question : "";
                    if (!text) return [];
                    const options = Array.isArray(raw.options)
                      ? raw.options.flatMap((option) => {
                          if (!option || typeof option !== "object") return [];
                          const value = option as Record<string, unknown>;
                          const label = typeof value.label === "string" ? value.label : "";
                          const description =
                            typeof value.description === "string" ? value.description : "";
                          return label && description ? [{ label, description }] : [];
                        })
                      : [];
                    return [
                      {
                        id: text || `question-${index + 1}`,
                        header:
                          typeof raw.header === "string" && raw.header.trim()
                            ? raw.header
                            : `Question ${index + 1}`,
                        question: text,
                        options,
                        ...(raw.multiSelect === true ? { multiSelect: true } : {}),
                      },
                    ];
                  })
                : [];
              Effect.runSync(
                publish({
                  type: "user-input.requested",
                  ...stamp(threadId, turnId),
                  requestId,
                  payload: { questions },
                }),
              );
              pendingUserInputs.set(String(requestId), { child, threadId, turnId });
            },
          },
        });
        assistantSegments.finish(result.response);
        if (result.sessionId) {
          try {
            writeSparkySessionBinding(cwd, String(threadId), result.sessionId);
          } catch (cause) {
            yield* Effect.logWarning("failed to persist Sparky thread session binding", {
              threadId,
              sessionId: result.sessionId,
              cause,
            });
          }
        }

        state.snapshot = {
          threadId,
          turns: [
            ...state.snapshot.turns,
            {
              id: turnId,
              items: [
                { type: "userMessage", content: [{ type: "text", text: prompt }] },
                { type: "agentMessage", text: result.response },
              ],
            },
          ],
        };
        state.session = {
          ...state.session,
          status: "ready",
          updatedAt: new Date().toISOString(),
          resumeCursor: result.sessionId
            ? { threadId: String(threadId), sparkySessionId: result.sessionId }
            : state.session.resumeCursor,
        };

        yield* publish({
          type: "turn.completed",
          ...stamp(threadId, turnId),
          payload: { state: "completed" },
        });
      }).pipe(
        Effect.catch((error) =>
          Effect.gen(function* () {
            const errorMessage = error?.message ?? "";
            const isContextLengthError =
              errorMessage.includes("context_length_exceeded") ||
              errorMessage.includes("context length") ||
              errorMessage.includes("Context window") ||
              errorMessage.includes("context window");

            // When the model's context window is exceeded, reset the session
            // cursor so the next turn starts fresh instead of retrying with
            // the same bloated conversation history.
            if (isContextLengthError) {
              yield* Effect.logWarning("context window exceeded - resetting session cursor", {
                threadId,
                turnId,
              });
              // Clear the resume cursor so the next sendTurn starts a new session
              state.session = {
                ...state.session,
                resumeCursor: undefined,
              };
              // Reset the snapshot turns to prevent replays
              state.snapshot = {
                threadId,
                turns: state.snapshot.turns.slice(-2), // keep only the last 2 turns
              };
            }

            yield* publish({
              type: "runtime.error",
              ...stamp(threadId, turnId),
              payload: { message: errorMessage, class: "provider_error" },
            });
            yield* publish({
              type: "turn.completed",
              ...stamp(threadId, turnId),
              payload: {
                state: "failed",
                errorMessage: isContextLengthError
                  ? "Conversation too long - the model's context window was exceeded. Starting a fresh session for the next message."
                  : errorMessage,
              },
            });
          }),
        ),
        Effect.ensuring(
          Effect.sync(() => {
            activeChildren.delete(childKey);
            activeFibers.delete(childKey);
            for (const [requestId, pending] of pendingRequests) {
              if (pending.threadId === threadId && pending.turnId === turnId) {
                pendingRequests.delete(requestId);
              }
            }
            for (const [requestId, pending] of pendingUserInputs) {
              if (pending.threadId === threadId && pending.turnId === turnId) {
                pendingUserInputs.delete(requestId);
              }
            }
          }),
        ),
      );
    };

    const adapter: ProviderAdapterShape<ProviderAdapterError> = {
      provider: PROVIDER,
      capabilities: { sessionModelSwitch: "in-session" },
      startSession: (input) =>
        Effect.sync(() => {
          const now = new Date().toISOString();
          const cwd = input.cwd ?? process.cwd();
          const threadId = String(input.threadId);
          const sparkySessionId =
            sessionIdFromResumeCursor(cwd, threadId, input.resumeCursor) ??
            readSparkySessionBinding(cwd, threadId);
          const session: ProviderSession = {
            provider: PROVIDER,
            providerInstanceId: options.instanceId,
            status: "ready",
            runtimeMode: input.runtimeMode,
            threadId: input.threadId,
            ...(input.cwd ? { cwd: input.cwd } : {}),
            ...(input.modelSelection?.model ? { model: input.modelSelection.model } : {}),
            ...(sparkySessionId
              ? { resumeCursor: { threadId, sparkySessionId } }
              : input.resumeCursor !== undefined
                ? { resumeCursor: input.resumeCursor }
                : {}),
            createdAt: now,
            updatedAt: now,
          };
          sessions.set(input.threadId, {
            session,
            snapshot: { threadId: input.threadId, turns: [] },
            nextTurn: 0,
            turnCount: sparkySessionId ? 10 : 0, // if resuming a session, assume some turns already happened
          });
          return session;
        }),
      sendTurn: (input) =>
        Effect.gen(function* () {
          const state = sessions.get(input.threadId);
          if (!state) return yield* missingSession(input.threadId);
          const prompt = input.input?.trim();
          if (!prompt) {
            return yield* new ProviderAdapterValidationError({
              provider: PROVIDER,
              operation: "sendTurn",
              issue: "Sparky requires a text prompt.",
            });
          }
          const model = input.modelSelection?.model ?? state.session.model ?? "GPT-5.6 Sol";
          const modelCapabilities = options.getModelCapabilities
            ? yield* options.getModelCapabilities(model)
            : undefined;
          const reasoningEffort = resolveSparkyModelOptionValue(
            modelCapabilities,
            "reasoningEffort",
            input.modelSelection
              ? getModelSelectionStringOptionValue(input.modelSelection, "reasoningEffort")
              : undefined,
          );
          const contextWindowValue = resolveSparkyModelOptionValue(
            modelCapabilities,
            "contextWindow",
            input.modelSelection
              ? getModelSelectionStringOptionValue(input.modelSelection, "contextWindow")
              : undefined,
          );
          const parsedContextWindow = contextWindowValue ? Number(contextWindowValue) : NaN;
          const contextWindowTokens =
            Number.isFinite(parsedContextWindow) && parsedContextWindow > 0
              ? parsedContextWindow
              : undefined;
          // Check if context compaction is needed
          state.turnCount += 1;
          if (state.turnCount >= COMPACTION_TURN_THRESHOLD && state.session.resumeCursor) {
            yield* Effect.logInfo("context compaction triggered", {
              threadId: input.threadId,
              turnCount: state.turnCount,
            });
            // Clear the resume cursor so the Sparky binary starts a fresh session
            state.session = {
              ...state.session,
              resumeCursor: undefined,
            };
            // Emit compaction event so the UI shows it
            yield* publish({
              type: "thread.state.changed",
              ...stamp(input.threadId),
              payload: {
                state: "compacted",
                detail: `Context compacted after ${state.turnCount} turns.`,
              },
            });
            state.turnCount = 0;
          }
          state.nextTurn += 1;
          const turnId = TurnId.make(`sparky-${state.nextTurn}-${NodeCrypto.randomUUID()}`);
          state.session = {
            ...state.session,
            status: "running",
            activeTurnId: turnId,
            model,
            updatedAt: new Date().toISOString(),
          };
          const fiber = yield* executeTurn(
            state,
            turnId,
            prompt,
            model,
            reasoningEffort,
            contextWindowTokens,
            state.session.runtimeMode,
            input.interactionMode ?? "default",
          ).pipe(
            Effect.forkIn(adapterScope),
          );
          activeFibers.set(`${input.threadId}:${turnId}`, fiber);
          return { threadId: input.threadId, turnId };
        }),
      interruptTurn: (threadId, turnId) => {
        const state = sessions.get(threadId);
        if (!state) return missingSession(threadId);
        const targetTurnId = turnId ?? state.session.activeTurnId;
        if (!targetTurnId) return Effect.void;
        const key = `${threadId}:${targetTurnId}`;
        return Effect.gen(function* () {
          activeChildren.get(key)?.kill();
          const fiber = activeFibers.get(key);
          if (fiber) yield* Fiber.interrupt(fiber);
          yield* publish({
            type: "turn.completed",
            ...stamp(threadId, targetTurnId),
            payload: { state: "interrupted" },
          });
        });
      },
      respondToRequest: (threadId, requestId, decision) => {
        if (!sessions.has(threadId)) return missingSession(threadId);
        const pending = pendingRequests.get(String(requestId));
        if (!pending || pending.threadId !== threadId) {
          return Effect.fail(
            new ProviderAdapterValidationError({
              provider: PROVIDER,
              operation: "respondToRequest",
              issue: `Unknown pending approval request: ${requestId}`,
            }),
          );
        }
        pendingRequests.delete(String(requestId));
        return Effect.sync(() => {
          pending.child.stdin?.write(
            `${JSON.stringify({
              type: "approval.response",
              requestId: String(requestId),
              decision,
            })}\n`,
          );
          Effect.runSync(
            publish({
              type: "request.resolved",
              ...stamp(threadId, pending.turnId),
              requestId: RuntimeRequestId.make(String(requestId)),
              payload: { requestType: pending.requestType, decision },
            }),
          );
        });
      },
      respondToUserInput: (threadId, requestId, answers: ProviderUserInputAnswers) => {
        if (!sessions.has(threadId)) return missingSession(threadId);
        const pending = pendingUserInputs.get(String(requestId));
        if (!pending || pending.threadId !== threadId) {
          return Effect.fail(
            new ProviderAdapterValidationError({
              provider: PROVIDER,
              operation: "respondToUserInput",
              issue: `Unknown pending user-input request: ${requestId}`,
            }),
          );
        }
        pendingUserInputs.delete(String(requestId));
        return Effect.sync(() => {
          pending.child.stdin?.write(
            `${JSON.stringify({
              type: "user-input.response",
              requestId: String(requestId),
              answers,
            })}\n`,
          );
          Effect.runSync(
            publish({
              type: "user-input.resolved",
              ...stamp(threadId, pending.turnId),
              requestId: RuntimeRequestId.make(String(requestId)),
              payload: { answers },
            }),
          );
        });
      },
      stopSession: (threadId) =>
        Effect.sync(() => {
          for (const [key, child] of activeChildren) {
            if (key.startsWith(`${threadId}:`)) child.kill();
          }
          sessions.delete(threadId);
        }),
      listSessions: () => Effect.sync(() => [...sessions.values()].map((state) => state.session)),
      hasSession: (threadId) => Effect.succeed(sessions.has(threadId)),
      readThread: (threadId) => {
        const state = sessions.get(threadId);
        return state ? Effect.succeed(state.snapshot) : missingSession(threadId);
      },
      rollbackThread: (threadId, numTurns) => {
        const state = sessions.get(threadId);
        if (!state) return missingSession(threadId);
        if (!Number.isInteger(numTurns) || numTurns < 0 || numTurns > state.snapshot.turns.length) {
          return Effect.fail(
            new ProviderAdapterValidationError({
              provider: PROVIDER,
              operation: "rollbackThread",
              issue: "numTurns must be within the current Sparky transcript.",
            }),
          );
        }
        return Effect.sync(() => {
          state.snapshot = {
            threadId,
            turns: state.snapshot.turns.slice(0, state.snapshot.turns.length - numTurns),
          };
          state.nextTurn = state.snapshot.turns.length;
          return state.snapshot;
        });
      },
      stopAll: () =>
        Effect.sync(() => {
          for (const child of activeChildren.values()) child.kill();
          activeChildren.clear();
          sessions.clear();
        }),
      streamEvents: Stream.fromPubSub(runtimeEvents),
    };

    return adapter;
  });

export const runSparkyTextGeneration = runSparky;
