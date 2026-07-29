import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

const source = v.union(v.literal("site"), v.literal("app"));
const eventKind = v.union(
  v.literal("page_view"),
  v.literal("heartbeat"),
  v.literal("download"),
  v.literal("demo_interaction"),
  v.literal("app_launch"),
);
const channel = v.union(v.literal("release"), v.literal("beta"));
const releaseStatus = v.union(v.literal("draft"), v.literal("published"));
const releasePlatform = v.union(
  v.literal("windows-x64"),
  v.literal("macos-arm64"),
  v.literal("macos-x64"),
);
const releaseChunk = v.object({
  storageId: v.id("_storage"),
  size: v.number(),
});
const releaseFile = v.object({
  name: v.string(),
  size: v.number(),
  contentType: v.string(),
  platform: v.optional(releasePlatform),
  awsKey: v.optional(v.string()),
  sha256: v.optional(v.string()),
  uploaded: v.boolean(),
  chunks: v.array(releaseChunk),
});

export default defineSchema({
  events: defineTable({
    visitorId: v.string(),
    sessionId: v.string(),
    source,
    kind: eventKind,
    path: v.string(),
    label: v.optional(v.string()),
    at: v.number(),
    engagedMs: v.optional(v.number()),
  })
    .index("by_session_id", ["sessionId"])
    .index("by_at", ["at"])
    .index("by_session_id_and_at", ["sessionId", "at"])
    .index("by_kind_and_at", ["kind", "at"]),
  sessions: defineTable({
    visitorId: v.string(),
    sessionId: v.string(),
    source,
    path: v.string(),
    startedAt: v.number(),
    lastSeenAt: v.number(),
    engagedMs: v.number(),
  })
    .index("by_session_id", ["sessionId"])
    .index("by_visitor_id", ["visitorId"])
    .index("by_started_at", ["startedAt"]),
  visitors: defineTable({
    visitorId: v.string(),
    firstSeenAt: v.number(),
    lastSeenAt: v.number(),
  }).index("by_visitor_id", ["visitorId"]),
  installations: defineTable({
    installationId: v.string(),
    firstSeenAt: v.number(),
    lastSeenAt: v.number(),
  }).index("by_installation_id", ["installationId"]),
  dailyMetrics: defineTable({
    date: v.string(),
    uniqueVisitors: v.number(),
    sessions: v.number(),
    pageViews: v.number(),
    downloads: v.number(),
    demoInteractions: v.number(),
    engagedMs: v.number(),
    appUsers: v.number(),
    appLaunches: v.number(),
  }).index("by_date", ["date"]),
  metricTotals: defineTable({
    key: v.string(),
    value: v.number(),
  }).index("by_key", ["key"]),
  releases: defineTable({
    tag: v.string(),
    name: v.string(),
    channel,
    status: releaseStatus,
    changelog: v.string(),
    createdAt: v.number(),
    publishedAt: v.optional(v.number()),
    files: v.array(releaseFile),
  })
    .index("by_tag", ["tag"])
    .index("by_status", ["status"])
    .index("by_channel_and_status", ["channel", "status"]),
  releasePointers: defineTable({
    channel,
    releaseId: v.id("releases"),
    updatedAt: v.number(),
  }).index("by_channel", ["channel"]),
});
