import { describe, expect, it } from "vite-plus/test";

import {
  appendDemoMessage,
  authenticateDemo,
  createDemoReply,
  DEMO_EMAIL,
  DEMO_PASSWORD,
} from "./demoState";

describe("demo state", () => {
  it("accepts only the published demo credentials", () => {
    expect(authenticateDemo(DEMO_EMAIL, DEMO_PASSWORD)).toBe(true);
    expect(authenticateDemo(DEMO_EMAIL.toUpperCase(), DEMO_PASSWORD)).toBe(true);
    expect(authenticateDemo(DEMO_EMAIL, "wrong-password")).toBe(false);
  });

  it("appends messages without mutating the existing transcript", () => {
    const initial = [{ id: "one", role: "user" as const, text: "Hello" }];
    const next = appendDemoMessage(initial, {
      id: "two",
      role: "assistant",
      text: "Hi",
    });

    expect(initial).toHaveLength(1);
    expect(next).toHaveLength(2);
    expect(next[1]?.id).toBe("two");
  });

  it("creates an isolated deterministic demo reply", () => {
    const reply = createDemoReply("Review the release", "reply-1");
    expect(reply.id).toBe("reply-1");
    expect(reply.role).toBe("assistant");
    expect(reply.text).toContain("Review the release");
    expect(reply.details).toContain("Kept the demo session isolated from real files and credentials");
  });
});
