// Sparky's public download endpoint. Release artifacts are hosted on AWS.

const PUBLIC_CACHE_CONTROL = "no-store, max-age=0";
const UPDATE_FILES = new Set(["latest.yml", "Sparky-x64.exe", "Sparky-x64.exe.blockmap"]);

function publicHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Range",
    "Cache-Control": PUBLIC_CACHE_CONTROL,
  };
}

function json(value, status = 200) {
  return Response.json(value, { status, headers: publicHeaders() });
}

function errorResponse(message, status) {
  return json({ error: message }, status);
}

function releaseConfig(env) {
  const baseUrl = env.AWS_RELEASE_BASE_URL?.trim().replace(/\/+$/u, "");
  if (!baseUrl || !baseUrl.startsWith("https://")) {
    throw new Error("AWS_RELEASE_BASE_URL must be configured with an HTTPS AWS release URL.");
  }

  const version = env.RELEASE_VERSION?.trim();
  if (!version) throw new Error("RELEASE_VERSION is not configured.");

  const windowsSize = Number(env.RELEASE_WINDOWS_SIZE);
  if (!Number.isSafeInteger(windowsSize) || windowsSize <= 0) throw new Error("RELEASE_WINDOWS_SIZE is invalid.");

  const windowsBaseUrl = (env.AWS_WINDOWS_BASE_URL || `${baseUrl}/windows`).trim().replace(/\/+$/u, "");
  const macArm64BaseUrl = env.AWS_MAC_ARM64_BASE_URL?.trim().replace(/\/+$/u, "") || null;
  const macX64BaseUrl = env.AWS_MAC_X64_BASE_URL?.trim().replace(/\/+$/u, "") || null;
  for (const candidate of [windowsBaseUrl, macArm64BaseUrl, macX64BaseUrl].filter(Boolean)) {
    if (!candidate.startsWith("https://")) throw new Error("Release asset URLs must use HTTPS.");
  }

  return {
    baseUrl,
    version,
    publishedAt: env.RELEASE_PUBLISHED_AT?.trim() || null,
    changelog: env.RELEASE_CHANGELOG?.trim() || "",
    windowsBaseUrl,
    macArm64BaseUrl,
    macX64BaseUrl,
    windowsSize,
    macArm64Size: Number(env.RELEASE_MAC_ARM64_SIZE) || null,
    macX64Size: Number(env.RELEASE_MAC_X64_SIZE) || null,
    sha256: env.RELEASE_WINDOWS_SHA256?.trim() || null,
    macArm64Sha256: env.RELEASE_MAC_ARM64_SHA256?.trim() || null,
    macX64Sha256: env.RELEASE_MAC_X64_SHA256?.trim() || null,
  };
}

function assetUrl(config, name) {
  return `${config.baseUrl}/${encodeURIComponent(name)}`;
}

function publicAssetUrl(config, platform) {
  if (platform === "win") return `${config.windowsBaseUrl}/Sparky.exe`;
  if (platform === "mac" && config.macArm64BaseUrl) return `${config.macArm64BaseUrl}/Sparky.dmg`;
  if (platform === "macx64" && config.macX64BaseUrl) return `${config.macX64BaseUrl}/Sparky.dmg`;
  return null;
}

function redirectToAsset(config, name) {
  return new Response(null, {
    status: 302,
    headers: { ...publicHeaders(), Location: assetUrl(config, name) },
  });
}

function manifest(config) {
  const files = [
    {
      name: "Sparky.exe",
      platform: "windows",
      size: config.windowsSize,
      contentType: "application/x-msdownload",
      sha256: config.sha256,
    },
  ];
  if (config.macArm64BaseUrl) files.push({ name: "Sparky.dmg", platform: "macos-arm64", size: config.macArm64Size, contentType: "application/x-apple-diskimage", sha256: config.macArm64Sha256 });
  if (config.macX64BaseUrl) files.push({ name: "Sparky.dmg", platform: "macos-x64", size: config.macX64Size, contentType: "application/x-apple-diskimage", sha256: config.macX64Sha256 });

  return {
    id: config.version,
    version: config.version,
    name: `Sparky ${config.version}`,
    channel: "release",
    changelog: config.changelog,
    publishedAt: config.publishedAt,
    files,
  };
}

function requestedPlatform(request, url) {
  const explicit = url.searchParams.get("platform");
  if (explicit) {
    if (explicit === "windows") return "win";
    if (explicit === "macos") return "mac";
    if (explicit === "macosintel") return "macx64";
    return explicit;
  }
  const userAgent = (request.headers.get("User-Agent") || "").toLowerCase();
  if (userAgent.includes("mac") || userAgent.includes("darwin")) return "mac";
  return "win";
}

async function handleRequest(request, env) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/u, "") || "/";

  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: publicHeaders() });
  if (request.method !== "GET" && request.method !== "HEAD") return errorResponse("Method not allowed.", 405);

  const config = releaseConfig(env);
  const channel = url.searchParams.get("channel") === "beta" ? "beta" : "release";
  if (channel === "beta") return errorResponse("No published beta release.", 404);

  if (path === "/get/manifest") return json(manifest(config));
  if (path === "/get/releases") return json([manifest(config)]);

  if (path.startsWith("/get/updates/")) {
    const name = decodeURIComponent(path.slice("/get/updates/".length));
    if (!UPDATE_FILES.has(name)) return errorResponse("Update asset not found.", 404);
    return redirectToAsset(config, name);
  }

  if (path !== "/get" && path !== "/") return errorResponse("Not found.", 404);
  const platform = requestedPlatform(request, url);
  const publicUrl = publicAssetUrl(config, platform);
  if (!publicUrl) {
    return errorResponse(`The published release does not contain a ${platform} installer.`, 404);
  }
  return new Response(null, { status: 302, headers: { ...publicHeaders(), Location: publicUrl } });
}

export { assetUrl, handleRequest, manifest, publicAssetUrl, releaseConfig, requestedPlatform };

export default {
  async fetch(request, env) {
    try {
      return await handleRequest(request, env);
    } catch (error) {
      console.error(JSON.stringify({
        event: "release_request_failed",
        message: error instanceof Error ? error.message : String(error),
      }));
      return errorResponse(error instanceof Error ? error.message : "Release request failed.", 502);
    }
  },
};
