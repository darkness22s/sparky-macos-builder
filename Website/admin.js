const ADMIN_EMAIL = "soliamanmagbari@gmail.com";
const UPLOAD_CHUNK_BYTES = 16 * 1024 * 1024;
const key = document.querySelector('meta[name="clerk-publishable-key"]')?.content;
const convexUrl = document.querySelector('meta[name="convex-client-url"]')?.content;
const views = ["auth-view", "blocked-view", "dashboard", "error-view"];
const show = (id) => views.forEach((view) => { document.getElementById(view).hidden = view !== id; });
const compactNumber = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
let pendingRelease = null;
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
  document.getElementById("publish-release").disabled = busy || !pendingRelease;
  document.getElementById("refresh-releases").disabled = busy;
}

function uploadChunk(uploadUrl, chunk, contentType, onProgress) {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("POST", uploadUrl);
    request.setRequestHeader("Content-Type", contentType);
    request.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable) onProgress(event.loaded);
    });
    request.addEventListener("load", () => {
      let payload = null;
      try {
        payload = JSON.parse(request.responseText || "null");
      } catch {
        // The status-based error below includes enough context for the admin.
      }
      if (request.status < 200 || request.status >= 300 || !payload?.storageId) {
        reject(new Error(payload?.error || `Convex upload failed (HTTP ${request.status}).`));
        return;
      }
      resolve(payload.storageId);
    });
    request.addEventListener("error", () => reject(new Error("The Convex upload connection failed.")));
    request.send(chunk);
  });
}

async function uploadFile(file, completedBytes, totalBytes) {
  const chunks = [];
  const chunkCount = Math.ceil(file.size / UPLOAD_CHUNK_BYTES);
  for (let offset = 0, partNumber = 1; offset < file.size; offset += UPLOAD_CHUNK_BYTES, partNumber += 1) {
    const chunk = file.slice(offset, Math.min(offset + UPLOAD_CHUNK_BYTES, file.size));
    const uploadUrl = await convexCall("mutation", "releases:generateUploadUrl");
    const storageId = await uploadChunk(uploadUrl, chunk, file.type || "application/octet-stream", (loaded) => {
      const uploaded = completedBytes + offset + loaded;
      setReleaseProgress((uploaded / totalBytes) * 100, `Uploading ${file.name} (${partNumber}/${chunkCount})...`);
    });
    chunks.push({ storageId, size: chunk.size });
  }
  return { name: file.name, chunks };
}

function validateReleaseForm() {
  const tag = document.getElementById("release-tag").value.trim();
  const name = document.getElementById("release-name").value.trim() || `Sparky ${tag}`;
  const channel = document.getElementById("release-channel").value;
  const changelog = document.getElementById("release-changelog").value.trim();
  const files = [...document.getElementById("release-files").files];

  if (!/^v?\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/u.test(tag)) {
    throw new Error("Use a valid version tag, for example v0.0.30 or v0.0.30-beta.1.");
  }
  if (!changelog) throw new Error("Add at least one changelog entry.");
  if (!files.length) throw new Error("Select the release build files.");
  if (!files.some((file) => /\.(?:exe|dmg|AppImage|zip)$/u.test(file.name))) {
    throw new Error("Include at least one installer build (.exe, .dmg, .AppImage, or .zip).");
  }
  if (channel === "release" && !files.some((file) => file.name === "latest.yml")) {
    throw new Error("Stable desktop updates require the matching latest.yml file.");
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
  setReleaseBusy(true);
  pendingRelease = null;
  try {
    const form = validateReleaseForm();
    setReleaseProgress(0, "Creating release draft...");
    const release = await convexCall("mutation", "releases:createDraft", {
      tag: form.tag,
      name: form.name,
      changelog: form.changelog,
      channel: form.channel,
      files: form.files.map((file) => ({
        name: file.name,
        size: file.size,
        contentType: file.type || "application/octet-stream",
      })),
    });

    let completedBytes = 0;
    const totalBytes = form.files.reduce((total, file) => total + file.size, 0);
    const uploadedFiles = [];
    for (const file of form.files) {
      uploadedFiles.push(await uploadFile(file, completedBytes, totalBytes));
      completedBytes += file.size;
    }
    setReleaseProgress(99, "Finalizing the Convex release draft...");
    await convexCall("mutation", "releases:completeDraft", { id: release.id, files: uploadedFiles });

    pendingRelease = {
      id: release.id,
      tag: form.tag,
      channel: form.channel,
    };
    setReleaseProgress(100, "Draft uploaded. Review it, then press Publish now.");
    document.getElementById("publish-release").disabled = false;
    await loadReleases();
  } catch (error) {
    setReleaseError(error instanceof Error ? error.message : "Unable to upload the release.");
  } finally {
    setReleaseBusy(false);
  }
}

async function publishRelease(release = pendingRelease) {
  if (!release || releaseBusy) return;
  const channelLabel = release.channel === "beta" ? "Beta" : "Release";
  if (!window.confirm(`Publish ${release.tag} as ${channelLabel}? This cannot be mistaken for a draft.`)) return;

  setReleaseError();
  setReleaseBusy(true);
  try {
    await convexCall("mutation", "releases:publish", { id: release.id });
    if (pendingRelease?.id === release.id) pendingRelease = null;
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
    publish.textContent = `Publish ${release.channel === "beta" ? "Beta" : "Release"}`;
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
  document.getElementById("upload-release").addEventListener("click", () => void createDraftAndUpload());
  document.getElementById("publish-release").addEventListener("click", () => void publishRelease());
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
  convexToken = await clerk.session.getToken({ template: "convex" });
  if (!convexToken) throw new Error("Clerk did not return the Convex session token.");
  setupReleaseWorkspace();
  await Promise.all([loadDashboard(), loadPublishedRelease()]);
}

start().catch((error) => {
  show("error-view");
  document.getElementById("error-message").textContent = error instanceof Error ? error.message : "Unable to load admin.";
});
