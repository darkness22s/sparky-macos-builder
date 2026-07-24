// Sparky Download Worker
// Serves the Sparky installer from private GitHub release assets.
// Platform detection via User-Agent: Windows gets .exe, macOS gets .dmg.

const GITHUB_OWNER = "darkness22s";
const GITHUB_REPO = "Sparky";

const ASSETS = {
  win: {
    assetId: "488000844",
    filename: "Sparky-0.0.28-x64.exe",
    contentType: "application/x-msdownload",
    release: "v1",
  },
  macx64: {
    assetId: "488290877",
    filename: "Sparky-0.0.28-x64.dmg",
    contentType: "application/x-apple-diskimage",
    release: "v0.0.29",
  },
  mac: {
    assetId: "488265869",
    filename: "Sparky-0.0.28-arm64.dmg",
    contentType: "application/x-apple-diskimage",
    release: "v0.0.29",
  },
};

function detectPlatform(userAgent) {
  if (!userAgent) return "win";
  const ua = userAgent.toLowerCase();

  // macOS detection
  if (ua.includes("mac") || ua.includes("darwin") || ua.includes("apple")) {
    // Try to detect Intel vs Apple Silicon
    // Most modern Intel Macs report "Intel Mac OS X"
    // Apple Silicon Macs report "ARM64" or "Apple"
    if (ua.includes("arm64") || ua.includes("aarch64") || ua.includes("apple")) {
      return "mac"; // arm64
    }
    // Default for macOS - try to detect Intel
    if (ua.includes("intel") || ua.includes("x86_64") || ua.includes("amd64")) {
      return "macx64"; // Intel
    }
    // If we can't determine, check the arch hint
    return "macx64"; // default to Intel for safety
  }
  return "win";
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // If ?platform=mac, ?platform=macx64, or ?platform=win is specified, use that
    const forcePlatform = url.searchParams.get("platform");
    const ua = request.headers.get("User-Agent") || "";
    const rawPlatform = forcePlatform || detectPlatform(ua);
    const platform = ASSETS[rawPlatform] ? rawPlatform : "win";

    const asset = ASSETS[platform];

    // Try R2 first if configured
    if (env.INSTALLER_BUCKET) {
      const object = await env.INSTALLER_BUCKET.get(asset.filename);
      if (object) {
        const headers = new Headers();
        headers.set("Content-Type", asset.contentType);
        headers.set("Content-Disposition", `attachment; filename="${asset.filename}"`);
        headers.set("Content-Length", object.size);
        object.writeHttpMetadata(headers);
        return new Response(object.body, { headers });
      }
    }

    // Proxy from GitHub release asset
    const token = env.GITHUB_TOKEN;
    if (token) {
      const apiUrl = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/assets/${asset.assetId}`;
      const response = await fetch(apiUrl, {
        headers: {
          "Accept": "application/octet-stream",
          "Authorization": `Bearer ${token}`,
          "User-Agent": "sparky-download-worker",
        },
      });

      if (response.ok) {
        const headers = new Headers(response.headers);
        headers.set("Content-Disposition", `attachment; filename="${asset.filename}"`);
        headers.set("Content-Type", asset.contentType);
        headers.delete("transfer-encoding");
        return new Response(response.body, {
          status: 200,
          headers,
        });
      }

      return new Response(
        `GitHub download failed: ${response.status} ${response.statusText}`,
        { status: 502, headers: { "Content-Type": "text/plain" } }
      );
    }

    // Fallback to redirect URL
    const redirectUrl = env.DOWNLOAD_REDIRECT_URL;
    if (redirectUrl) {
      return Response.redirect(redirectUrl, 302);
    }

    return new Response(
      `Installer not available yet. Set GITHUB_TOKEN secret on this Worker.`,
      { status: 503, headers: { "Content-Type": "text/plain" } }
    );
  },
};
