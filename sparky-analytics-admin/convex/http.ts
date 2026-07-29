import { httpRouter } from "convex/server";
import { httpAction } from "./_generated/server";
import { internal } from "./_generated/api";

const http = httpRouter();
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

http.route({
  path: "/analytics/event",
  method: "OPTIONS",
  handler: httpAction(async () => new Response(null, { status: 204, headers: cors })),
});

http.route({
  path: "/analytics/event",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    try {
      const body = await request.json();
      await ctx.runMutation(internal.analytics.recordEvent, body);
      return Response.json({ ok: true }, { headers: cors });
    } catch (error) {
      return Response.json(
        { error: error instanceof Error ? error.message : "Invalid analytics event." },
        { status: 400, headers: cors },
      );
    }
  }),
});

export default http;
