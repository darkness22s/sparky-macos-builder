import { v } from "convex/values";
import { internalMutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";

const ADMIN_EMAIL = "soliamanmagbari@gmail.com";
const sourceValidator = v.union(v.literal("site"), v.literal("app"));
const eventKindValidator = v.union(
  v.literal("page_view"),
  v.literal("heartbeat"),
  v.literal("download"),
  v.literal("demo_interaction"),
  v.literal("app_launch"),
);
const visibleKindValidator = v.union(
  v.literal("page_view"),
  v.literal("download"),
  v.literal("demo_interaction"),
  v.literal("app_launch"),
);

const metricShape = {
  uniqueVisitors: v.number(),
  sessions: v.number(),
  pageViews: v.number(),
  downloads: v.number(),
  demoInteractions: v.number(),
  engagedMs: v.number(),
  appUsers: v.number(),
  appLaunches: v.number(),
};

async function requireAdmin(ctx: Pick<QueryCtx, "auth">) {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity || identity.email?.toLowerCase() !== ADMIN_EMAIL) {
    throw new Error("Administrator access is required.");
  }
}

function utcDate(timestamp: number) {
  return new Date(timestamp).toISOString().slice(0, 10);
}

async function incrementTotal(ctx: MutationCtx, key: string, amount: number) {
  const current = await ctx.db.query("metricTotals").withIndex("by_key", (q) => q.eq("key", key)).unique();
  if (current) await ctx.db.patch(current._id, { value: current.value + amount });
  else await ctx.db.insert("metricTotals", { key, value: amount });
}

async function incrementDaily(ctx: MutationCtx, date: string, increments: Partial<Record<keyof typeof metricShape, number>>) {
  const current = await ctx.db.query("dailyMetrics").withIndex("by_date", (q) => q.eq("date", date)).unique();
  if (!current) {
    await ctx.db.insert("dailyMetrics", {
      date,
      uniqueVisitors: increments.uniqueVisitors ?? 0,
      sessions: increments.sessions ?? 0,
      pageViews: increments.pageViews ?? 0,
      downloads: increments.downloads ?? 0,
      demoInteractions: increments.demoInteractions ?? 0,
      engagedMs: increments.engagedMs ?? 0,
      appUsers: increments.appUsers ?? 0,
      appLaunches: increments.appLaunches ?? 0,
    });
    return;
  }
  const patch: Record<string, number> = {};
  for (const [key, amount] of Object.entries(increments)) {
    patch[key] = current[key as keyof typeof current] as number + (amount ?? 0);
  }
  await ctx.db.patch(current._id, patch);
}

export const recordEvent = internalMutation({
  args: {
    visitorId: v.string(),
    sessionId: v.string(),
    source: sourceValidator,
    kind: eventKindValidator,
    path: v.string(),
    label: v.optional(v.string()),
    at: v.number(),
    engagedMs: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const at = Math.min(Date.now() + 60_000, Math.max(0, args.at));
    const date = utcDate(at);
    const daily: Partial<Record<keyof typeof metricShape, number>> = {};

    const session = await ctx.db.query("sessions").withIndex("by_session_id", (q) => q.eq("sessionId", args.sessionId)).unique();
    if (!session) {
      await ctx.db.insert("sessions", {
        visitorId: args.visitorId,
        sessionId: args.sessionId,
        source: args.source,
        path: args.path.slice(0, 300),
        startedAt: at,
        lastSeenAt: at,
        engagedMs: 0,
      });
      daily.sessions = 1;
      await incrementTotal(ctx, "sessions", 1);
    } else {
      await ctx.db.patch(session._id, { lastSeenAt: at, path: args.path.slice(0, 300) });
    }

    if (args.source === "site") {
      const visitor = await ctx.db.query("visitors").withIndex("by_visitor_id", (q) => q.eq("visitorId", args.visitorId)).unique();
      if (!visitor) {
        await ctx.db.insert("visitors", { visitorId: args.visitorId, firstSeenAt: at, lastSeenAt: at });
        daily.uniqueVisitors = 1;
        await incrementTotal(ctx, "uniqueVisitors", 1);
      } else if (at > visitor.lastSeenAt) {
        await ctx.db.patch(visitor._id, { lastSeenAt: at });
      }
    }

    if (args.kind === "heartbeat") {
      const engagedMs = Math.min(Math.max(0, args.engagedMs ?? 0), 30_000);
      if (engagedMs > 0) {
        const latestSession = session ?? await ctx.db.query("sessions").withIndex("by_session_id", (q) => q.eq("sessionId", args.sessionId)).unique();
        if (latestSession) await ctx.db.patch(latestSession._id, { engagedMs: latestSession.engagedMs + engagedMs, lastSeenAt: at });
        daily.engagedMs = engagedMs;
        await incrementTotal(ctx, "engagedMs", engagedMs);
      }
    } else {
      await ctx.db.insert("events", {
        visitorId: args.visitorId,
        sessionId: args.sessionId,
        source: args.source,
        kind: args.kind,
        path: args.path.slice(0, 300),
        label: args.label?.slice(0, 200),
        at,
      });
      const key = args.kind === "page_view" ? "pageViews"
        : args.kind === "download" ? "downloads"
          : args.kind === "demo_interaction" ? "demoInteractions"
            : "appLaunches";
      daily[key] = 1;
      await incrementTotal(ctx, key, 1);

      if (args.kind === "app_launch") {
        const installation = await ctx.db.query("installations").withIndex("by_installation_id", (q) => q.eq("installationId", args.visitorId)).unique();
        if (!installation) {
          await ctx.db.insert("installations", { installationId: args.visitorId, firstSeenAt: at, lastSeenAt: at });
          daily.appUsers = 1;
          await incrementTotal(ctx, "appUsers", 1);
        } else if (at > installation.lastSeenAt) {
          await ctx.db.patch(installation._id, { lastSeenAt: at });
        }
      }
    }

    await incrementDaily(ctx, date, daily);
    return null;
  },
});

export const dashboard = query({
  args: {},
  returns: v.object({
    totals: v.object(metricShape),
    daily: v.array(v.object({ date: v.string(), ...metricShape })),
    recent: v.array(v.object({
      kind: visibleKindValidator,
      source: sourceValidator,
      path: v.string(),
      label: v.optional(v.string()),
      at: v.number(),
    })),
  }),
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const totalRows = await ctx.db.query("metricTotals").take(20);
    const totals = {
      uniqueVisitors: 0,
      sessions: 0,
      pageViews: 0,
      downloads: 0,
      demoInteractions: 0,
      engagedMs: 0,
      appUsers: 0,
      appLaunches: 0,
    };
    for (const row of totalRows) {
      if (row.key in totals) totals[row.key as keyof typeof totals] = row.value;
    }
    const daily = (await ctx.db.query("dailyMetrics").order("desc").take(30))
      .reverse()
      .map(({ date, uniqueVisitors, sessions, pageViews, downloads, demoInteractions, engagedMs, appUsers, appLaunches }) => ({
        date, uniqueVisitors, sessions, pageViews, downloads, demoInteractions, engagedMs, appUsers, appLaunches,
      }));
    const recent = (await ctx.db.query("events").order("desc").take(40))
      .filter((event): event is typeof event & { kind: Exclude<typeof event.kind, "heartbeat"> } => event.kind !== "heartbeat")
      .slice(0, 20)
      .map(({ kind, source, path, label, at }) => ({ kind, source, path, label, at }));
    return { totals, daily, recent };
  },
});
