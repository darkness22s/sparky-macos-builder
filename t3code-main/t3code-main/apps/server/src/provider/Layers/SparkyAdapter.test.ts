// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

import {
  makeSparkyAssistantSegmenter,
  makeSparkyProcessArgs,
  makeSparkyStreamDecoder,
  parseSparkyContextWindowTokens,
  readSparkySessionBinding,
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

  it("forwards provider-selected context windows and Plan mode", () => {
    const args = makeSparkyProcessArgs({
      cwd: "C:\\workspace",
      prompt: "Plan the migration",
      model: "opencode/zen-test",
      contextWindow: "200k",
      interactionMode: "plan",
    });

    expect(args.at(args.indexOf("--context-window") + 1)).toBe("200k");
    expect(args.at(args.indexOf("--interaction-mode") + 1)).toBe("plan");
    expect(parseSparkyContextWindowTokens("200k")).toBe(200_000);
    expect(parseSparkyContextWindowTokens("unsupported")).toBeUndefined();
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
