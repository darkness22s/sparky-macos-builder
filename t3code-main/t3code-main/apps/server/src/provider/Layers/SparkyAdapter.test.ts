// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";
import { createModelCapabilities } from "@t3tools/shared/model";

import {
  extractSparkyProposedPlanMarkdown,
  makeSparkyAssistantSegmenter,
  makeSparkyProcessArgs,
  makeSparkyStreamDecoder,
  readSparkySessionBinding,
  resolveSparkyModelOptionValue,
  writeSparkySessionBinding,
} from "./SparkyAdapter.ts";

describe("makeSparkyStreamDecoder", () => {
  it("emits token deltas before the final process result across split stdout chunks", () => {
    const deltas: string[] = [];
    const decoder = makeSparkyStreamDecoder({ onDelta: (delta) => deltas.push(delta) });

    decoder.push('{"type":"delta","del');
    expect(deltas).toEqual([]);

    decoder.push('ta":"Hel"}\n{"type":"delta","delta":"lo"}\n');
    expect(deltas).toEqual(["Hel", "lo"]);

    decoder.push('{"type":"result","response":"Hello","sessionId":"session-1"}');
    expect(decoder.finish()).toEqual({ response: "Hello", sessionId: "session-1" });
  });

  it("streams tool lifecycle events before the final result across split stdout chunks", () => {
    const events: Array<{ readonly type: string; readonly value: unknown }> = [];
    const decoder = makeSparkyStreamDecoder({
      onToolStarted: (value) => events.push({ type: "started", value }),
      onToolCompleted: (value) => events.push({ type: "completed", value }),
    });

    decoder.push('{"type":"tool.started","toolCallId":"call-1","toolName":"read","arg');
    expect(events).toEqual([]);

    decoder.push(
      'uments":{"path":"README.md"}}\n' +
        '{"type":"tool.completed","toolCallId":"call-1","toolName":"read",' +
        '"output":"hello","isError":false}\n',
    );

    expect(events).toEqual([
      {
        type: "started",
        value: {
          toolCallId: "call-1",
          toolName: "read",
          arguments: { path: "README.md" },
        },
      },
      {
        type: "completed",
        value: {
          toolCallId: "call-1",
          toolName: "read",
          output: "hello",
          isError: false,
        },
      },
    ]);

    decoder.push('{"type":"result","response":"Done"}\n');
    expect(decoder.finish()).toEqual({ response: "Done" });
  });

  it("forwards real token usage events to the desktop context meter", () => {
    const usage: unknown[] = [];
    const decoder = makeSparkyStreamDecoder({ onUsage: (value) => usage.push(value) });
    decoder.push(
      '{"type":"usage","promptTokens":1200,"completionTokens":80,' +
        '"totalTokens":1280,"cumulativeTotalTokens":2400}\n' +
        '{"type":"result","response":"Done"}\n',
    );

    expect(decoder.finish()).toEqual({ response: "Done" });
    expect(usage).toEqual([
      {
        promptTokens: 1200,
        completionTokens: 80,
        totalTokens: 1280,
        cumulativeTotalTokens: 2400,
      },
    ]);
  });

  it("rejects malformed protocol events instead of silently buffering forever", () => {
    const decoder = makeSparkyStreamDecoder();
    decoder.push("not-json\n");
    expect(() => decoder.finish()).toThrow("invalid streaming event");
  });
});

describe("makeSparkyAssistantSegmenter", () => {
  it("closes narration before a tool and starts a fresh block when text resumes", () => {
    const events: string[] = [];
    let nextId = 0;
    const segments = makeSparkyAssistantSegmenter(
      {
        onStarted: (id) => events.push(`start:${id}`),
        onDelta: (id, delta) => events.push(`delta:${id}:${delta}`),
        onCompleted: (id, text) => events.push(`complete:${id}:${text}`),
      },
      () => `assistant-${++nextId}`,
    );

    segments.pushDelta("Let me check. ");
    segments.pushDelta("One moment.");
    segments.closeBeforeTool();
    events.push("tool");
    segments.pushDelta("The file is ready.");
    segments.finish("Let me check. One moment.The file is ready.");

    expect(events).toEqual([
      "start:assistant-1",
      "delta:assistant-1:Let me check. ",
      "delta:assistant-1:One moment.",
      "complete:assistant-1:Let me check. One moment.",
      "tool",
      "start:assistant-2",
      "delta:assistant-2:The file is ready.",
      "complete:assistant-2:The file is ready.",
    ]);
  });

  it("uses the final response only when no text delta was emitted", () => {
    const events: string[] = [];
    const segments = makeSparkyAssistantSegmenter(
      {
        onStarted: (id) => events.push(`start:${id}`),
        onDelta: (id, delta) => events.push(`delta:${id}:${delta}`),
        onCompleted: (id, text) => events.push(`complete:${id}:${text}`),
      },
      () => "assistant-fallback",
    );

    segments.finish("Fallback response");

    expect(events).toEqual([
      "start:assistant-fallback",
      "delta:assistant-fallback:Fallback response",
      "complete:assistant-fallback:Fallback response",
    ]);
  });
});

describe("Sparky Plan mode output", () => {
  it("extracts only the tagged proposed plan and ignores surrounding narration", () => {
    expect(
      extractSparkyProposedPlanMarkdown(
        "I inspected the workspace.\n<proposed_plan>\n## Plan\n\n- Read the config\n- Update the harness\n</proposed_plan>\nI am waiting.",
      ),
    ).toBe("## Plan\n\n- Read the config\n- Update the harness");
    expect(extractSparkyProposedPlanMarkdown("No plan yet.")).toBeUndefined();
  });
});

describe("Sparky model option validation", () => {
  it("drops persisted values that are not in the refreshed model capability list", () => {
    const capabilities = createModelCapabilities({
      optionDescriptors: [
        {
          id: "reasoningEffort",
          label: "Reasoning",
          type: "select",
          options: [
            { id: "none", label: "None" },
            { id: "max", label: "Max", isDefault: true },
          ],
          currentValue: "max",
        },
      ],
    });

    expect(resolveSparkyModelOptionValue(capabilities, "reasoningEffort", "ultra")).toBe("max");
    expect(resolveSparkyModelOptionValue(capabilities, "reasoningEffort", "none")).toBe("none");
    expect(resolveSparkyModelOptionValue(capabilities, "contextWindow", "128000")).toBeUndefined();
  });
});

describe("Sparky session continuity", () => {
  it("passes saved custom instructions into the Sparky runtime", () => {
    const args = makeSparkyProcessArgs({
      cwd: "C:\\workspace",
      prompt: "Create the feature",
      model: "openai/gpt-4o",
      customInstructions: "Prefer TypeScript and explain risky changes.",
    });

    expect(args).toContain("--append-system-prompt");
    expect(args.at(args.indexOf("--append-system-prompt") + 1)).toBe(
      "Prefer TypeScript and explain risky changes.",
    );
  });

  it("passes the desktop MCP endpoint without putting its bearer token on the command line", () => {
    const args = makeSparkyProcessArgs({
      cwd: "C:\\workspace",
      prompt: "Test the page",
      model: "opencode/deepseek-v4-flash-free",
      mcpUrl: "http://127.0.0.1:43123/mcp",
      mcpBearerTokenEnvVar: "T3_MCP_BEARER_TOKEN",
    });

    expect(args.at(args.indexOf("--mcp-url") + 1)).toBe("http://127.0.0.1:43123/mcp");
    expect(args.at(args.indexOf("--mcp-bearer-token-env-var") + 1)).toBe(
      "T3_MCP_BEARER_TOKEN",
    );
    expect(args.join(" ")).not.toContain("Bearer ");
  });

  it("sends only the new follow-up while resuming the exact existing session", () => {
    const args = makeSparkyProcessArgs({
      cwd: "C:\\workspace",
      prompt: "Now make it green",
      model: "openai/gpt-4o",
      sessionId: "11111111-1111-4111-8111-111111111111",
    });

    expect(args).toContain("--session");
    expect(args.at(args.indexOf("--session") + 1)).toBe("11111111-1111-4111-8111-111111111111");
    expect(args).toContain("--prompt-stdin");
    expect(args).not.toContain("Now make it green");
    expect(args.join(" ")).not.toContain("Continue this coding conversation");
  });

  it("keeps long prompts off the Windows command line and forwards reasoning effort", () => {
    const prompt = "x".repeat(100_000);
    const args = makeSparkyProcessArgs({
      cwd: "C:\\workspace",
      prompt,
      model: "openai-codex/gpt-5.6-sol",
      reasoningEffort: "xhigh",
    });

    expect(args).toContain("--prompt-stdin");
    expect(args).not.toContain(prompt);
    expect(args.at(args.indexOf("--effort") + 1)).toBe("xhigh");
  });

  it.each([
    ["approval-required", "default"],
    ["auto-accept-edits", "default"],
    ["full-access", "plan"],
  ] as const)("forwards runtime and interaction modes (%s, %s)", (runtimeMode, interactionMode) => {
    const args = makeSparkyProcessArgs({
      cwd: "C:\\workspace",
      prompt: "Inspect the project",
      model: "openai/gpt-5",
      runtimeMode,
      interactionMode,
    });

    expect(args.at(args.indexOf("--runtime-mode") + 1)).toBe(runtimeMode);
    expect(args.at(args.indexOf("--interaction-mode") + 1)).toBe(interactionMode);
  });

  it("persists separate thread bindings and restores them after adapter restart", () => {
    const cwd = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "sparky-session-binding-"));
    const firstSession = "11111111-1111-4111-8111-111111111111";
    const secondSession = "22222222-2222-4222-8222-222222222222";
    try {
      const sessionsDirectory = NodePath.join(cwd, ".sparky", "sessions");
      NodeFS.mkdirSync(sessionsDirectory, { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(sessionsDirectory, `${firstSession}.jsonl`),
        "session one\n",
      );
      NodeFS.writeFileSync(
        NodePath.join(sessionsDirectory, `${secondSession}.jsonl`),
        "session two\n",
      );

      writeSparkySessionBinding(cwd, "thread-one", firstSession);
      writeSparkySessionBinding(cwd, "thread-two", secondSession);

      expect(readSparkySessionBinding(cwd, "thread-one")).toBe(firstSession);
      expect(readSparkySessionBinding(cwd, "thread-two")).toBe(secondSession);
      expect(readSparkySessionBinding(cwd, "thread-three")).toBeUndefined();
    } finally {
      NodeFS.rmSync(cwd, { recursive: true, force: true });
    }
  });
});
