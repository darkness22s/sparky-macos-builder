function renderChangelog(text) {
  const fragment = document.createDocumentFragment();
  let list = null;
  for (const rawLine of String(text || "").split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line) {
      list = null;
      continue;
    }
    if (line.startsWith("- ") || line.startsWith("* ")) {
      if (!list) {
        list = document.createElement("ul");
        fragment.append(list);
      }
      const item = document.createElement("li");
      item.textContent = line.slice(2);
      list.append(item);
      continue;
    }
    list = null;
    const paragraph = document.createElement("p");
    paragraph.textContent = line.replace(/^#{1,6}\s+/u, "");
    fragment.append(paragraph);
  }
  return fragment;
}

async function loadChangelog() {
  const list = document.getElementById("changelog-list");
  try {
    const response = await fetch("/get/releases", { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const releases = await response.json();
    const published = releases.filter((release) => release.channel === "release");
    list.replaceChildren(...published.map((release) => {
      const article = document.createElement("article");
      article.className = "cl-entry";
      const meta = document.createElement("div");
      meta.className = "cl-meta";
      const tag = document.createElement("span");
      tag.className = "cl-version";
      tag.textContent = release.version;
      const date = document.createElement("time");
      date.className = "cl-date";
      date.textContent = release.publishedAt
        ? new Date(release.publishedAt).toLocaleDateString("en", { year: "numeric", month: "long", day: "numeric" })
        : "Published release";
      meta.append(tag, date);
      const heading = document.createElement("h2");
      heading.textContent = release.name;
      const body = document.createElement("div");
      body.className = "cl-body";
      body.append(heading);
      body.append(renderChangelog(release.changelog));
      article.append(meta, body);
      return article;
    }));
    if (!published.length) list.innerHTML = '<p class="cl-loading">No published release notes yet.</p>';
  } catch {
    list.innerHTML = '<p class="cl-loading">The changelog is temporarily unavailable.</p>';
  }
}

void loadChangelog();
