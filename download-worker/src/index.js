// Sparky's public download and desktop-update router. GitHub Releases is the
// primary origin; the existing S3 release remains an explicit rollback path.

const PUBLIC_CACHE_CONTROL = "no-store, max-age=0";
const PLATFORM_ALIASES = new Map([
  ["win", "windows-x64"],
  ["windows", "windows-x64"],
  ["windows-x64", "windows-x64"],
  ["mac", "macos-arm64"],
  ["macos", "macos-arm64"],
  ["macos-arm64", "macos-arm64"],
  ["macx64", "macos-x64"],
  ["macosintel", "macos-x64"],
  ["macos-x64", "macos-x64"],
]);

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

function requiredHttpsUrl(value, label) {
  const url = value?.trim().replace(/\/+$/u, "");
  if (!url?.startsWith("https://")) throw new Error(`${label} must be configured with HTTPS.`);
  return url;
}

function releaseConfig(env) {
  const baseUrl = requiredHttpsUrl(env.AWS_RELEASE_BASE_URL, "AWS_RELEASE_BASE_URL");
  const version = env.RELEASE_VERSION?.trim();
  if (!version) throw new Error("RELEASE_VERSION is not configured.");
  const windowsSize = Number(env.RELEASE_WINDOWS_SIZE);
  if (!Number.isSafeInteger(windowsSize) || windowsSize <= 0) throw new Error("RELEASE_WINDOWS_SIZE is invalid.");
  const windowsBaseUrl = requiredHttpsUrl(env.AWS_WINDOWS_BASE_URL || `${baseUrl}/windows`, "AWS_WINDOWS_BASE_URL");
  const macArm64BaseUrl = env.AWS_MAC_ARM64_BASE_URL ? requiredHttpsUrl(env.AWS_MAC_ARM64_BASE_URL, "AWS_MAC_ARM64_BASE_URL") : null;
  const macX64BaseUrl = env.AWS_MAC_X64_BASE_URL ? requiredHttpsUrl(env.AWS_MAC_X64_BASE_URL, "AWS_MAC_X64_BASE_URL") : null;
  const files = [
    { name: "Sparky-x64.exe", platform: "windows-x64", size: windowsSize, contentType: "application/x-msdownload", sha256: env.RELEASE_WINDOWS_SHA256?.trim() || null, url: `${windowsBaseUrl}/Sparky.exe` },
    { name: "Sparky-x64.exe.blockmap", platform: "windows-x64", size: null, contentType: "application/octet-stream", sha256: null, url: `${baseUrl}/Sparky-x64.exe.blockmap` },
    { name: "latest.yml", platform: "windows-x64", size: null, contentType: "text/yaml", sha256: null, url: `${baseUrl}/latest.yml` },
  ];
  if (macArm64BaseUrl) files.push({ name: "Sparky-arm64.dmg", platform: "macos-arm64", size: Number(env.RELEASE_MAC_ARM64_SIZE) || null, contentType: "application/x-apple-diskimage", sha256: env.RELEASE_MAC_ARM64_SHA256?.trim() || null, url: `${macArm64BaseUrl}/Sparky.dmg` });
  if (macX64BaseUrl) files.push({ name: "Sparky-x64.dmg", platform: "macos-x64", size: Number(env.RELEASE_MAC_X64_SIZE) || null, contentType: "application/x-apple-diskimage", sha256: env.RELEASE_MAC_X64_SHA256?.trim() || null, url: `${macX64BaseUrl}/Sparky.dmg` });
  return { schemaVersion: 0, id: version, version, name: `Sparky ${version}`, channel: "release", changelog: env.RELEASE_CHANGELOG?.trim() || "", publishedAt: env.RELEASE_PUBLISHED_AT?.trim() || null, files };
}

function validateManifest(raw) {
  if (!raw || typeof raw !== "object" || typeof raw.version !== "string" || !Array.isArray(raw.files)) {
    throw new Error("AWS release manifest has an invalid shape.");
  }
  const files = raw.files.map((file) => {
    if (!file || typeof file.name !== "string" || !PLATFORM_ALIASES.has(file.platform) || !Number.isSafeInteger(file.size) || file.size <= 0) {
      throw new Error("AWS release manifest contains an invalid file.");
    }
    return { ...file, platform: PLATFORM_ALIASES.get(file.platform), url: requiredHttpsUrl(file.url, `URL for ${file.name}`) };
  });
  return { ...raw, files };
}

async function fetchManifest(url, label) {
  const response = await fetch(requiredHttpsUrl(url, `${label} release manifest`), {
    headers: { accept: "application/json" },
    cf: { cacheTtl: 10, cacheEverything: true },
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return validateManifest(await response.json());
}

async function loadManifest(env) {
  const candidates = [
    ["GitHub", env.GITHUB_RELEASE_MANIFEST_URL?.trim()],
    ["AWS", env.AWS_RELEASE_MANIFEST_URL?.trim()],
  ].filter(([, url]) => url);
  for (const [label, url] of candidates) {
    try {
      return await fetchManifest(url, label);
    } catch (error) {
      console.error(JSON.stringify({ event: "release_manifest_fetch_failed", source: label, message: error instanceof Error ? error.message : String(error) }));
    }
  }
  return releaseConfig(env);
}

function publicManifest(release) {
  return {
    id: release.id ?? release.version,
    version: release.version,
    name: release.name ?? `Sparky ${release.version}`,
    channel: release.channel ?? "release",
    changelog: release.changelog ?? "",
    publishedAt: release.publishedAt ?? null,
    files: release.files.filter((file) => /\.(?:exe|dmg)$/iu.test(file.name)).map(({ name, platform, size, contentType, sha256 }) => ({ name, platform, size, contentType, sha256: sha256 ?? null })),
  };
}

function requestedPlatform(request, url) {
  const explicit = url.searchParams.get("platform");
  if (explicit) return PLATFORM_ALIASES.get(explicit) ?? explicit;
  const userAgent = (request.headers.get("User-Agent") || "").toLowerCase();
  if (userAgent.includes("mac") || userAgent.includes("darwin")) return "macos-arm64";
  return "windows-x64";
}

function findInstaller(release, platform) {
  return release.files.find((file) => file.platform === platform && (file.name.endsWith(".exe") || file.name.endsWith(".dmg")));
}

function updateRequest(path) {
  const suffix = path.slice("/get/updates/".length);
  const decoded = suffix.split("/").map(decodeURIComponent);
  if (decoded.some((part) => !part || part === "." || part === ".." || part.includes("\\"))) return null;
  if (decoded.length === 1) {
    const platform = decoded[0] === "latest-mac-x64.yml" ? "macos-x64" : decoded[0].startsWith("latest-mac") ? "macos-arm64" : "windows-x64";
    return { platform, name: decoded[0] };
  }
  if (decoded[0] === "windows" && decoded.length === 2) return { platform: "windows-x64", name: decoded[1] };
  if (decoded[0] === "macos" && decoded.length === 3 && (decoded[1] === "arm64" || decoded[1] === "x64")) {
    return { platform: `macos-${decoded[1]}`, name: decoded[2] };
  }
  return null;
}

function redirect(url) {
  return new Response(null, { status: 302, headers: { ...publicHeaders(), Location: url } });
}

async function handleRequest(request, env) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/u, "") || "/";
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: publicHeaders() });
  if (request.method !== "GET" && request.method !== "HEAD") return errorResponse("Method not allowed.", 405);
  if (url.searchParams.get("channel") === "beta") return errorResponse("No published beta release.", 404);

  const release = await loadManifest(env);
  if (path === "/get/manifest") return json(publicManifest(release));
  if (path === "/get/releases") return json([publicManifest(release)]);
  if (path.startsWith("/get/updates/")) {
    const requested = updateRequest(path);
    if (!requested) return errorResponse("Update asset not found.", 404);
    const compatibleNames = [requested.name];
    if (requested.name === "latest-mac.yml" && requested.platform === "macos-arm64") compatibleNames.unshift("latest-mac-arm64.yml");
    if (requested.name === "latest-mac.yml" && requested.platform === "macos-x64") compatibleNames.unshift("latest-mac-x64.yml");
    const file = release.files.find((candidate) => candidate.platform === requested.platform && compatibleNames.includes(candidate.name));
    return file ? redirect(file.url) : errorResponse("Update asset not found.", 404);
  }
  if (path !== "/get" && path !== "/") return errorResponse("Not found.", 404);
  const platform = requestedPlatform(request, url);
  const installer = findInstaller(release, platform);
  return installer ? redirect(installer.url) : errorResponse(`The published release does not contain a ${platform} installer.`, 404);
}

export { handleRequest, loadManifest, publicManifest, releaseConfig, requestedPlatform, updateRequest, validateManifest };

export default {
  async fetch(request, env) {
    try {
      return await handleRequest(request, env);
    } catch (error) {
      console.error(JSON.stringify({ event: "release_request_failed", message: error instanceof Error ? error.message : String(error) }));
      return errorResponse(error instanceof Error ? error.message : "Release request failed.", 502);
    }
  },
};
