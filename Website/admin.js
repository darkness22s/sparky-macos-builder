const ADMIN_EMAIL = "soliamanmagbari@gmail.com";
const key = document.querySelector('meta[name="clerk-publishable-key"]')?.content;
const convexUrl = document.querySelector('meta[name="convex-client-url"]')?.content;
const views = ["auth-view", "blocked-view", "dashboard", "error-view"];
const show = (id) => views.forEach((view) => { document.getElementById(view).hidden = view !== id; });
const compactNumber = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
let releaseBusy = false;
let convexToken = null;

function duration(ms) {
  if (!ms) return "0s";
  const seconds = Math.round(ms / 1000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function render(data) {
  const average = data.totals.sessions ? data.totals.engagedMs / data.totals.sessions : 0;
  const metrics = [
    ["Unique visitors", compactNumber.format(data.totals.uniqueVisitors), `${compactNumber.format(data.totals.sessions)} sessions`, "users"],
    ["Page views", compactNumber.format(data.totals.pageViews), "All tracked pages", "eye"],
    ["Average attention", duration(average), `${duration(data.totals.engagedMs)} engaged`, "clock"],
    ["Downloads", compactNumber.format(data.totals.downloads), "Installer clicks", "download"],
    ["Demo interactions", compactNumber.format(data.totals.demoInteractions), "Inside the live product", "pointer"],
    ["Actual Sparky users", compactNumber.format(data.totals.appUsers), `${compactNumber.format(data.totals.appLaunches)} launches`, "laptop"],
  ];
  document.getElementById("metric-grid").innerHTML = metrics.map(([label, value, detail, icon]) => `<article class="metric-card"><div class="metric-icon icon-${icon}"></div><span>${label}</span><strong>${value}</strong><small>${detail}</small></article>`).join("");

  const chart = document.getElementById("chart");
  if (!data.daily.length) chart.innerHTML = '<div class="empty-chart"><span class="sparkline"></span><p>Traffic will appear here as soon as the site sends its first event.</p></div>';
  else {
    const max = Math.max(1, ...data.daily.map((day) => day.pageViews));
    chart.className = "chart";
    chart.innerHTML = data.daily.map((day) => `<div class="bar-slot"><div class="bar" title="${escapeHtml(day.date)}: ${day.pageViews} views" style="height:${Math.max(5, day.pageViews / max * 100)}%"></div><span>${new Date(`${day.date}T12:00:00`).toLocaleDateString("en", { month: "short", day: "numeric" })}</span></div>`).join("");
  }

  const labels = { page_view: "Page viewed", download: "Download clicked", demo_interaction: "Demo explored", app_launch: "Sparky launched" };
  document.getElementById("activity-list").innerHTML = data.recent.length ? data.recent.map((event) => `<div class="activity"><span class="activity-icon kind-${escapeHtml(event.kind)}"></span><div><b>${labels[event.kind] || "Activity"}</b><small>${escapeHtml(event.label || event.path || "")}</small></div><time>${new Date(event.at).toLocaleTimeString("en", { hour: "numeric", minute: "2-digit" })}</time></div>`).join("") : '<div class="empty-activity">No events yet. The stream is connected and waiting.</div>';
}

async function convexCall(type, path, args = {}) {
  if (!convexToken) throw new Error("The Convex admin session is not ready.");
  const response = await fetch(`${convexUrl}/api/${type}`, {
    method: "POST",
    headers: { authorization: `Bearer ${convexToken}`, "content-type": "application/json" },
    body: JSON.stringify({ path, args, format: "json" }),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || result?.status === "error") {
    throw new Error(result?.errorMessage || `Convex request failed (HTTP ${response.status}).`);
  }
  return result?.value;
}

async function loadDashboard() {
  const refresh = async () => {
    render(await convexCall("query", "analytics:dashboard"));
  };
  await refresh();
  setInterval(() => void refresh().catch(() => {}), 15_000);
}

function setReleaseError(message = "") {
  const element = document.getElementById("release-error");
  element.textContent = message;
  element.hidden = !message;
}

function setReleaseProgress(percent, message) {
  const progress = document.getElementById("release-progress");
  progress.hidden = false;
  progress.querySelector("span").style.width = `${Math.max(0, Math.min(100, percent))}%`;
  progress.querySelector("p").textContent = message;
}

function setReleaseBusy(busy) {
  releaseBusy = busy;
  document.getElementById("upload-release").disabled = busy;
  document.getElementById("refresh-releases").disabled = busy;
}

function uploadFileToAws(uploadUrl, file, completedBytes, totalBytes) {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("PUT", uploadUrl);
    request.setRequestHeader("Content-Type", file.type || "application/octet-stream");
    request.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable) {
        const uploaded = completedBytes + event.loaded;
        setReleaseProgress((uploaded / totalBytes) * 96, `Uploading ${file.name} to AWS...`);
      }
    });
    request.addEventListener("load", () => {
      if (request.status < 200 || request.status >= 300) {
        const xml = request.responseXML;
        const awsCode = xml?.querySelector("Code")?.textContent?.trim();
        const requestId = xml?.querySelector("RequestId")?.textContent?.trim();
        const detail = [awsCode, requestId && `request ${requestId}`].filter(Boolean).join(", ");
        reject(new Error(`AWS rejected ${file.name} (HTTP ${request.status}${detail ? `: ${detail}` : ""}).`));
        return;
      }
      resolve();
    });
    request.addEventListener("error", () => reject(new Error(`The AWS upload connection failed for ${file.name}.`)));
    request.send(file);
  });
}

async function sha256File(file) {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function platformFiles() {
  return [
    ["windows-x64", [...document.getElementById("release-files-windows").files]],
    ["macos-arm64", [...document.getElementById("release-files-mac-arm64").files]],
    ["macos-x64", [...document.getElementById("release-files-mac-x64").files]],
  ].flatMap(([platform, files]) => files.map((file) => ({ platform, file })));
}

function validateReleaseForm() {
  const tag = document.getElementById("release-tag").value.trim();
  const name = document.getElementById("release-name").value.trim() || `Sparky ${tag}`;
  const channel = document.getElementById("release-channel").value;
  const changelog = document.getElementById("release-changelog").value.trim();
  const files = platformFiles();

  if (!/^v?\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/u.test(tag)) {
    throw new Error("Use a valid version tag, for example v0.0.30 or v0.0.30-beta.1.");
  }
  if (!changelog) throw new Error("Add at least one changelog entry.");
  const namesFor = (platform) => new Set(files.filter((entry) => entry.platform === platform).map((entry) => entry.file.name));
  const windows = namesFor("windows-x64");
  const arm64 = namesFor("macos-arm64");
  const macX64 = namesFor("macos-x64");
  if (![...windows].some((name) => name.endsWith(".exe")) || !windows.has("latest.yml")) {
    throw new Error("Windows x64 needs its .exe installer and latest.yml.");
  }
  for (const [label, names] of [["Mac Apple Silicon", arm64], ["Mac Intel", macX64]]) {
    if (![...names].some((name) => name.endsWith(".dmg")) || !names.has("latest-mac.yml")) {
      throw new Error(`${label} needs its .dmg installer and latest-mac.yml.`);
    }
  }

  return {
    tag: tag.startsWith("v") ? tag : `v${tag}`,
    name,
    channel,
    changelog,
    files,
  };
}

async function createDraftAndUpload() {
  if (releaseBusy) return;
  setReleaseError();
  try {
    const form = validateReleaseForm();
    const platformSummary = "Windows x64, Mac Apple Silicon, and Mac Intel";
    if (!window.confirm(`Publish ${form.tag} to ${platformSummary}? Every current installer and update feed will switch after AWS verifies the uploads.`)) return;
    setReleaseBusy(true);
    const totalBytes = form.files.reduce((total, entry) => total + entry.file.size, 0);
    let hashedBytes = 0;
    const preparedFiles = [];
    for (const entry of form.files) {
      setReleaseProgress((hashedBytes / totalBytes) * 4, `Checking ${entry.file.name}...`);
      preparedFiles.push({ ...entry, sha256: await sha256File(entry.file) });
      hashedBytes += entry.file.size;
    }
    setReleaseProgress(4, "Creating release draft...");
    const release = await convexCall("mutation", "releases:createDraft", {
      tag: form.tag,
      name: form.name,
      changelog: form.changelog,
      channel: form.channel,
      files: preparedFiles.map(({ platform, file, sha256 }) => ({
        name: file.name,
        size: file.size,
        contentType: file.type || "application/octet-stream",
        platform,
        sha256,
      })),
    });

    let completedBytes = 0;
    for (const { platform, file } of preparedFiles) {
      const signed = await convexCall("action", "awsReleases:createUploadUrl", {
        id: release.id,
        name: file.name,
        platform,
      });
      if (signed.alreadyUploaded) {
        completedBytes += file.size;
        setReleaseProgress((completedBytes / totalBytes) * 96, `Verified existing AWS object for ${file.name}.`);
        continue;
      }
      if (!signed.uploadUrl) throw new Error(`AWS did not return an upload URL for ${file.name}.`);
      await uploadFileToAws(signed.uploadUrl, file, completedBytes, totalBytes);
      completedBytes += file.size;
    }
    setReleaseProgress(97, "Verifying AWS objects and switching release feeds...");
    const published = await convexCall("action", "awsReleases:publish", { id: release.id });
    setReleaseProgress(100, `${published.version} is live for all three desktop platforms.`);
    await Promise.all([loadReleases(), loadPublishedRelease()]);
  } catch (error) {
    setReleaseError(error instanceof Error ? error.message : "Unable to publish the release update.");
  } finally {
    setReleaseBusy(false);
  }
}

async function publishRelease(release) {
  if (!release || releaseBusy) return;
  const channelLabel = release.channel === "beta" ? "Beta" : "Release";
  if (!window.confirm(`Retry publishing ${release.tag} as ${channelLabel}? AWS must already contain every file in this draft.`)) return;

  setReleaseError();
  setReleaseBusy(true);
  try {
    await convexCall("action", "awsReleases:publish", { id: release.id });
    setReleaseProgress(100, release.channel === "beta"
      ? "Beta published. The stable website download was not changed."
      : "Release published. The website and update feed now point to this build.");
    await Promise.all([loadReleases(), loadPublishedRelease()]);
  } catch (error) {
    setReleaseError(error instanceof Error ? error.message : "Unable to publish the release.");
  } finally {
    setReleaseBusy(false);
  }
}

async function saveChangelog(id, textarea, button) {
  button.disabled = true;
  try {
    await convexCall("mutation", "releases:updateChangelog", { id, changelog: textarea.value.trim() });
    button.textContent = "Saved";
    setTimeout(() => { button.textContent = "Save changelog"; }, 1_500);
  } catch (error) {
    setReleaseError(error instanceof Error ? error.message : "Unable to save the changelog.");
  } finally {
    button.disabled = false;
  }
}

function makeReleaseCard(release) {
  const card = document.createElement("article");
  card.className = "release-item";

  const heading = document.createElement("div");
  heading.className = "release-item-heading";
  const title = document.createElement("div");
  const name = document.createElement("strong");
  name.textContent = release.name || release.version;
  const meta = document.createElement("small");
  meta.textContent = `${release.version} · ${release.status === "draft" ? "Draft" : release.channel === "beta" ? "Beta" : "Release"} · ${release.files?.length || 0} files`;
  title.append(name, meta);
  const badge = document.createElement("span");
  badge.className = `release-status ${release.status === "draft" ? "draft" : release.channel === "beta" ? "beta" : "published"}`;
  badge.textContent = release.status === "draft" ? "Draft" : release.channel === "beta" ? "Beta" : "Published";
  heading.append(title, badge);

  const textarea = document.createElement("textarea");
  textarea.rows = 5;
  textarea.value = release.changelog || "";
  textarea.setAttribute("aria-label", `Changelog for ${release.version}`);

  const actions = document.createElement("div");
  actions.className = "release-item-actions";
  const save = document.createElement("button");
  save.type = "button";
  save.className = "text-button";
  save.textContent = "Save changelog";
  save.addEventListener("click", () => void saveChangelog(release.id, textarea, save));
  actions.append(save);

  if (release.status === "draft") {
    const publish = document.createElement("button");
    publish.type = "button";
    publish.className = "text-button publish";
    publish.textContent = "Verify uploaded files";
    publish.addEventListener("click", () => void publishRelease({
      id: release.id,
      tag: release.version,
      channel: release.channel,
    }));
    actions.append(publish);
  }

  card.append(heading, textarea, actions);
  return card;
}

async function loadReleases() {
  const list = document.getElementById("release-list");
  list.innerHTML = '<div class="empty-activity">Loading releases...</div>';
  try {
    const releases = await convexCall("query", "releases:listAdmin");
    list.replaceChildren(...releases.map(makeReleaseCard));
    if (!releases.length) list.innerHTML = '<div class="empty-activity">No releases yet.</div>';
  } catch (error) {
    list.innerHTML = `<div class="form-message error">${escapeHtml(error instanceof Error ? error.message : "Unable to load releases.")}</div>`;
  }
}

async function loadPublishedRelease() {
  const target = document.getElementById("published-release");
  try {
    const response = await fetch("/get/manifest", { cache: "no-store" });
    if (!response.ok) throw new Error("No stable release");
    const release = await response.json();
    target.innerHTML = `<span>Website download</span><strong>${escapeHtml(release.version)}</strong><small>Published ${release.publishedAt ? new Date(release.publishedAt).toLocaleString() : "manually"}</small>`;
  } catch {
    target.innerHTML = "<span>Website download</span><strong>Not published</strong><small>Publish a Release to activate it.</small>";
  }
}

function setupReleaseWorkspace() {
  const activateWorkspace = (workspaceId) => {
    document.querySelectorAll("[data-workspace]").forEach((tab) => {
      tab.classList.toggle("active", tab.dataset.workspace === workspaceId);
    });
    document.querySelectorAll(".workspace-view").forEach((workspace) => {
      workspace.hidden = workspace.id !== workspaceId;
    });
    if (workspaceId === "releases-workspace") void Promise.all([loadPublishedRelease(), loadReleases()]);
  };
  document.querySelectorAll("[data-workspace]").forEach((button) => {
    button.addEventListener("click", () => activateWorkspace(button.dataset.workspace));
  });
  document.querySelector("[data-open-releases]").addEventListener("click", () => activateWorkspace("releases-workspace"));
  document.getElementById("analytics-update-button").addEventListener("click", () => activateWorkspace("releases-workspace"));
  document.getElementById("upload-release").addEventListener("click", () => void createDraftAndUpload());
  document.getElementById("refresh-releases").addEventListener("click", () => void loadReleases());
}

function loadClerk() {
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.async = true;
    script.crossOrigin = "anonymous";
    script.dataset.clerkPublishableKey = key;
    script.src = "https://relevant-gnu-81.clerk.accounts.dev/npm/@clerk/clerk-js@6/dist/clerk.browser.js";
    script.addEventListener("load", resolve, { once: true });
    script.addEventListener("error", () => reject(new Error("Unable to load Clerk authentication.")), { once: true });
    document.head.append(script);
  });
}

function loadClerkUi() {
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.async = true;
    script.crossOrigin = "anonymous";
    script.src = "https://relevant-gnu-81.clerk.accounts.dev/npm/@clerk/ui@1/dist/ui.browser.js";
    script.addEventListener("load", resolve, { once: true });
    script.addEventListener("error", () => reject(new Error("Unable to load the Clerk login interface.")), { once: true });
    document.head.append(script);
  });
}

async function start() {
  if (!key || !convexUrl) throw new Error("The Clerk publishable key or Convex URL is missing from the site build.");
  await Promise.all([loadClerk(), loadClerkUi()]);
  const clerk = window.Clerk;
  await clerk.load({ ui: { ClerkUI: window.__internal_ClerkUICtor } });
  if (!clerk.user) {
    show("auth-view");
    clerk.mountSignIn(document.getElementById("sign-in"), { forceRedirectUrl: `${location.origin}/admin.html` });
    return;
  }
  const email = clerk.user.primaryEmailAddress?.emailAddress?.toLowerCase();
  if (email !== ADMIN_EMAIL) {
    show("blocked-view");
    document.querySelector("[data-sign-out]").addEventListener("click", () => clerk.signOut({ redirectUrl: "/admin.html" }));
    return;
  }
  show("dashboard");
  document.getElementById("account-email").textContent = email;
  clerk.mountUserButton(document.getElementById("user-button"), { afterSignOutUrl: "/admin.html" });
  convexToken = await clerk.session.getToken({ template: "convex", skipCache: true });
  if (!convexToken) throw new Error("Clerk did not return the Convex session token.");
  setupReleaseWorkspace();
  await Promise.all([loadDashboard(), loadPublishedRelease()]);
}

start().catch((error) => {
  show("error-view");
  document.getElementById("error-message").textContent = error instanceof Error ? error.message : "Unable to load admin.";
});
