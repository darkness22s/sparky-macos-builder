(() => {
  const endpoint = document.querySelector('meta[name="sparky-analytics-endpoint"]')?.content;
  if (!endpoint) return;

  const uuid = () => crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const readOrCreate = (storage, key) => {
    try {
      const current = storage.getItem(key);
      if (current) return current;
      const value = uuid();
      storage.setItem(key, value);
      return value;
    } catch {
      return uuid();
    }
  };
  const visitorId = readOrCreate(localStorage, "sparky:visitor-id");
  const sessionId = readOrCreate(sessionStorage, "sparky:session-id");
  let activeSince = document.visibilityState === "visible" ? Date.now() : null;

  const send = (kind, extra = {}) => {
    const payload = {
      kind,
      source: "site",
      visitorId,
      sessionId,
      path: `${location.pathname}${location.hash}`.slice(0, 300),
      at: Date.now(),
      ...extra,
    };
    fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      keepalive: true,
      credentials: "omit",
    }).catch(() => {});
  };
  const flushAttention = () => {
    if (activeSince === null) return;
    const engagedMs = Math.min(Date.now() - activeSince, 30_000);
    activeSince = document.visibilityState === "visible" ? Date.now() : null;
    if (engagedMs > 500) send("heartbeat", { engagedMs });
  };

  send("page_view", { label: document.title.slice(0, 200) });
  setInterval(flushAttention, 15_000);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushAttention();
    else activeSince = Date.now();
  });
  window.addEventListener("pagehide", flushAttention);

  document.addEventListener("click", (event) => {
    const link = event.target.closest?.("a[href]");
    if (link && /(?:\/get\b|download|\.(?:exe|msi|zip)(?:$|\?))/i.test(link.href)) {
      send("download", { label: (link.textContent || "Download").trim().slice(0, 200) });
    }
    const demoEmbed = event.target.closest?.(".demo-embed");
    if (demoEmbed) send("desktop_render_interaction", { label: "demo_embed" });
  }, true);

  const demoFrame = document.querySelector("#sparky-demo-frame");
  window.addEventListener("message", (event) => {
    if (!demoFrame || event.origin !== window.location.origin || event.source !== demoFrame.contentWindow) return;
    if (event.data?.type !== "sparky-demo-interaction") return;
    send("desktop_render_interaction", { label: String(event.data.label || "demo").slice(0, 160) });
  });
})();
