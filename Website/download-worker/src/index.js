// Sparky Download Worker
// Serves the Sparky installer from private GitHub release assets.
// Platform detection via User-Agent: Windows gets .exe, macOS gets .dmg.
// Looks up assets by name from the release (no hardcoded asset IDs).

const GITHUB_OWNER = "darkness22s";
const GITHUB_REPO = "Sparky";
const DEFAULT_RELEASE = "v0.0.29";

const PLATFORMS = {
  win: {
    searchName: "Sparky-x64.exe",
    filename: "Sparky.exe",
    contentType: "application/x-msdownload",
    release: DEFAULT_RELEASE,
  },
  macx64: {
    searchName: "Sparky-x64.dmg",
    filename: "Sparky.dmg",
    contentType: "application/x-apple-diskimage",
    release: DEFAULT_RELEASE,
  },
  mac: {
    searchName: "Sparky-arm64.dmg",
    filename: "Sparky.dmg",
    contentType: "application/x-apple-diskimage",
    release: DEFAULT_RELEASE,
  },
};

const API_BASE = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}`;

async function getAssetUrl(token, release, searchName) {
  // Get all assets from the release
  const url = `${API_BASE}/releases/tags/${release}`;
  const resp = await fetch(url, {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "User-Agent": "sparky-download-worker",
    },
  });

  if (!resp.ok) return null;

  const data = await resp.json();
  const assets = data.assets || [];

  // Find the matching asset (prefer exact match, then suffix match)
  let match = assets.find((a) => a.name === searchName);
  // If only one DMG asset, use it regardless of name
  if (!match && searchName === "Sparky.dmg") {
    const dmgs = assets.filter((a) => a.name.endsWith(".dmg"));
    match = dmgs.length === 1 ? dmgs[0] : null;
  }

  if (!match) {
    // Debug: log available assets
    const names = assets.map((a) => a.name).join(", ");
    throw new Error(`Asset '${searchName}' not found in release '${release}'. Available: ${names}`);
  }

  return match.id;
}

function detectPlatform(userAgent) {
  if (!userAgent) return "win";
  const ua = userAgent.toLowerCase();

  if (ua.includes("mac") || ua.includes("darwin") || ua.includes("apple")) {
    if (ua.includes("arm64") || ua.includes("aarch64") || ua.includes("apple")) {
      return "mac";
    }
    if (ua.includes("intel") || ua.includes("x86_64") || ua.includes("amd64")) {
      return "macx64";
    }
    return "macx64";
  }
  return "win";
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    const forcePlatform = url.searchParams.get("platform");
    const ua = request.headers.get("User-Agent") || "";
    const rawPlatform = forcePlatform || detectPlatform(ua);
    const platform = PLATFORMS[rawPlatform] ? rawPlatform : "win";

    const config = PLATFORMS[platform];
    const release = env.RELEASE_TAG || config.release;
    const token = env.GITHUB_TOKEN;

    if (!token) {
      return new Response("Download not configured (no GITHUB_TOKEN).", {
        status: 503,
        headers: { "Content-Type": "text/plain" },
      });
    }

    try {
      // Look up the asset ID dynamically
      const assetId = await getAssetUrl(token, release, config.searchName);

      const apiUrl = `${API_BASE}/releases/assets/${assetId}`;
      const response = await fetch(apiUrl, {
        headers: {
          Accept: "application/octet-stream",
          Authorization: `Bearer ${token}`,
          "User-Agent": "sparky-download-worker",
        },
        redirect: "follow",
      });

      if (response.ok) {
        const headers = new Headers(response.headers);
        headers.set("Content-Disposition", `attachment; filename="${config.filename}"`);
        headers.set("Content-Type", config.contentType);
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
    } catch (e) {
      return new Response(`Download error: ${e.message}`, {
        status: 502,
        headers: { "Content-Type": "text/plain" },
      });
    }
  },
};
