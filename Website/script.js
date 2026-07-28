(() => {
  "use strict";

  const $ = (selector, scope = document) => scope.querySelector(selector);
  const $$ = (selector, scope = document) => [...scope.querySelectorAll(selector)];
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const header = $("#site-header");
  const progress = $(".scroll-progress span");
  const updateScroll = () => {
    header?.classList.toggle("scrolled", window.scrollY > 18);
    const max = document.documentElement.scrollHeight - innerHeight;
    if (progress) progress.style.width = `${max > 0 ? (window.scrollY / max) * 100 : 0}%`;
  };
  updateScroll();
  addEventListener("scroll", updateScroll, { passive: true });

  const menuButton = $(".menu-button");
  menuButton?.addEventListener("click", () => {
    const open = document.body.classList.toggle("menu-open");
    menuButton.setAttribute("aria-expanded", String(open));
    const icon = $(".material-symbols-rounded", menuButton);
    if (icon) icon.textContent = open ? "close" : "menu";
  });
  $$(".primary-nav a").forEach((link) => link.addEventListener("click", () => {
    document.body.classList.remove("menu-open");
    menuButton?.setAttribute("aria-expanded", "false");
    const icon = menuButton && $(".material-symbols-rounded", menuButton);
    if (icon) icon.textContent = "menu";
  }));

  $$('[data-scroll-to]').forEach((button) => button.addEventListener("click", () => {
    $(button.dataset.scrollTo)?.scrollIntoView({ behavior: reducedMotion ? "auto" : "smooth" });
  }));

  const revealItems = $$(".reveal:not(.is-visible)");
  if ("IntersectionObserver" in window) {
    const revealObserver = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        entry.target.classList.add("is-visible");
        revealObserver.unobserve(entry.target);
      });
    }, { threshold: 0.12, rootMargin: "0px 0px -8%" });
    revealItems.forEach((element) => revealObserver.observe(element));
  } else {
    revealItems.forEach((element) => element.classList.add("is-visible"));
  }

  const stage = $("#interactive-demo");
  const form = $("#demo-form");
  const promptInput = $("#demo-prompt");
  const spotlight = $("#run-spotlight");
  const userMessage = $("#user-message");
  const submittedPrompt = $("#submitted-prompt");
  const agentRun = $("#agent-run");
  const summary = $("#agent-summary");
  const runStatus = $("#run-status");
  const runTimer = $("#run-timer");
  const demoState = $("#demo-state");
  const runDemo = $("#run-demo");
  const runDemoLabel = $("#run-demo-label");
  const activeModel = $("#active-model");
  const workRows = $$(".work-row");
  const changesPanel = $("#changes-panel");
  const terminalDrawer = $("#terminal-drawer");
  const changeCount = $("#change-count");
  const threadButtons = $$(".thread-item");
  const threadContent = $("#thread-content");

  const demoTasks = {
    "Release health tests": {
      steps: [
        ["Inspected the test command", "package.json · node:test"],
        ["Read release health logic", "src/releaseHealth.js"],
        ["Ran the full test suite", "npm test"],
        ["Verified the result", "4 tests · 4 passed · 0 failed"],
      ],
      summary: "Release health is green. Sparky ran the complete suite, verified all four checks, and left the workspace unchanged.",
    },
    "Coverage edge-case": {
      steps: [
        ["Traced coverage scoring", "src/releaseHealth.js"],
        ["Added a regression case", "test/releaseHealth.test.js"],
        ["Ran the focused tests", "node --test"],
        ["Confirmed the guard", "75% coverage path protected"],
      ],
      summary: "The partial-coverage regression is protected. Sparky added the focused case and confirmed the full suite still passes.",
    },
    "Production build": {
      steps: [
        ["Inspected the build script", "scripts/build.mjs"],
        ["Prepared the artifact", "release dashboard preview"],
        ["Ran the production build", "npm run build"],
        ["Verified the output", "artifact ready to ship"],
      ],
      summary: "Sparky completed the production build and verified the release dashboard artifact is ready to ship.",
    },
  };

  let timers = [];
  let clock;
  let startedAt = 0;
  let running = false;

  const later = (fn, delay) => {
    const timer = setTimeout(fn, reducedMotion ? Math.min(delay, 80) : delay);
    timers.push(timer);
    return timer;
  };

  const closeTerminal = () => {
    terminalDrawer?.classList.remove("open");
    terminalDrawer?.setAttribute("aria-hidden", "true");
  };
  const openTerminal = () => {
    terminalDrawer?.classList.add("open");
    terminalDrawer?.setAttribute("aria-hidden", "false");
  };
  const closeChanges = () => {
    changesPanel?.classList.remove("open");
    changesPanel?.setAttribute("aria-hidden", "true");
  };
  const openChanges = () => {
    changesPanel?.classList.add("open");
    changesPanel?.setAttribute("aria-hidden", "false");
  };

  const resetRun = () => {
    timers.forEach(clearTimeout);
    timers = [];
    clearInterval(clock);
    running = false;
    stage?.classList.remove("demo-running", "demo-complete");
    if (spotlight) spotlight.hidden = false;
    if (userMessage) userMessage.hidden = true;
    if (agentRun) agentRun.hidden = true;
    if (summary) summary.hidden = true;
    closeTerminal();
    closeChanges();
    workRows.forEach((row) => row.classList.remove("active", "complete"));
    if (runStatus) runStatus.textContent = "Starting…";
    if (runTimer) runTimer.textContent = "0:00";
    if (demoState) demoState.textContent = "Ready for a preview run";
    if (runDemoLabel) runDemoLabel.textContent = "Run the preview";
    if (changeCount) changeCount.textContent = "0";
  };

  const setWorkStep = (index, status) => {
    workRows.forEach((row, rowIndex) => {
      row.classList.toggle("active", rowIndex === index && status === "active");
      if (rowIndex < index || (rowIndex === index && status === "complete")) row.classList.add("complete");
    });
  };

  const selectThread = (button) => {
    threadButtons.forEach((item) => item.classList.toggle("active", item === button));
    const title = $("#thread-title");
    if (title) title.textContent = button.dataset.thread || "Sparky preview";
    if (promptInput) promptInput.value = button.dataset.brief || "";
    if (activeModel) activeModel.textContent = button.dataset.model || "Sparky";
    const task = demoTasks[button.dataset.thread];
    if (!task) return;
    workRows.forEach((row, index) => {
      const [stepTitle, detail] = task.steps[index];
      const titleElement = $("strong", row);
      const detailElement = $("small", row);
      if (titleElement) titleElement.textContent = stepTitle;
      if (detailElement) detailElement.textContent = detail;
    });
    const summaryCopy = summary && $("p", summary);
    if (summaryCopy) summaryCopy.textContent = task.summary;
  };

  const startRun = () => {
    if (!stage || !promptInput) return;
    resetRun();
    running = true;
    stage.classList.add("demo-running");
    if (spotlight) spotlight.hidden = true;
    if (submittedPrompt) submittedPrompt.textContent = promptInput.value.trim() || "Run the release health checks.";
    if (userMessage) userMessage.hidden = false;
    if (demoState) demoState.textContent = "Sparky is exploring the project";
    if (runDemoLabel) runDemoLabel.textContent = "Restart preview";
    startedAt = Date.now();
    clock = setInterval(() => {
      const elapsed = Math.floor((Date.now() - startedAt) / 1000);
      if (runTimer) runTimer.textContent = `${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, "0")}`;
    }, 250);

    later(() => {
      if (agentRun) agentRun.hidden = false;
      setWorkStep(0, "active");
      if (runStatus) runStatus.textContent = "Exploring";
    }, 650);
    later(() => {
      setWorkStep(1, "active");
      if (runStatus) runStatus.textContent = "Editing 3 files";
      if (demoState) demoState.textContent = "Building the change";
      if (changeCount) changeCount.textContent = "3";
    }, 1900);
    later(() => {
      setWorkStep(2, "active");
      if (runStatus) runStatus.textContent = "Running checks";
      if (demoState) demoState.textContent = "Running the production build";
      openTerminal();
    }, 3300);
    later(() => {
      closeTerminal();
      setWorkStep(3, "active");
      if (runStatus) runStatus.textContent = "Verifying";
      if (demoState) demoState.textContent = "Checking every result";
    }, 4900);
    later(() => {
      setWorkStep(3, "complete");
      if (summary) summary.hidden = false;
      if (runStatus) runStatus.textContent = "Completed";
      if (demoState) demoState.textContent = "Preview complete — inspect the changes";
      stage.classList.remove("demo-running");
      stage.classList.add("demo-complete");
      running = false;
      clearInterval(clock);
      openChanges();
      threadContent?.scrollTo({ top: threadContent.scrollHeight, behavior: reducedMotion ? "auto" : "smooth" });
    }, 6250);
  };

  $("#toggle-terminal")?.addEventListener("click", () => terminalDrawer?.classList.contains("open") ? closeTerminal() : openTerminal());
  $("#close-terminal")?.addEventListener("click", closeTerminal);
  $("#open-changes")?.addEventListener("click", () => changesPanel?.classList.contains("open") ? closeChanges() : openChanges());
  $("#summary-changes")?.addEventListener("click", openChanges);
  $("#close-changes")?.addEventListener("click", closeChanges);
  form?.addEventListener("submit", (event) => {
    event.preventDefault();
    startRun();
  });
  runDemo?.addEventListener("click", startRun);

  threadButtons.forEach((button) => button.addEventListener("click", () => {
    selectThread(button);
    resetRun();
  }));
  $$(".file-row").forEach((button) => button.addEventListener("click", () => {
    $$(".file-row").forEach((item) => item.classList.toggle("active", item === button));
  }));

  if (stage && !reducedMotion && "IntersectionObserver" in window) {
    const demoObserver = new IntersectionObserver((entries) => {
      if (!entries[0].isIntersecting || running || stage.dataset.autoplayed) return;
      stage.dataset.autoplayed = "true";
      later(startRun, 700);
      demoObserver.disconnect();
    }, { threshold: 0.45 });
    demoObserver.observe(stage);
  }

  if (!reducedMotion && matchMedia("(pointer:fine)").matches) {
    const canvas = $("#trail-canvas");
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    const points = [];
    let dpr = Math.min(devicePixelRatio || 1, 2);
    const resize = () => {
      dpr = Math.min(devicePixelRatio || 1, 2);
      canvas.width = innerWidth * dpr;
      canvas.height = innerHeight * dpr;
      canvas.style.width = `${innerWidth}px`;
      canvas.style.height = `${innerHeight}px`;
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    addEventListener("resize", resize);
    addEventListener("pointermove", (event) => {
      const now = performance.now();
      points.push({ x: event.clientX, y: event.clientY, born: now, hue: (event.clientX / innerWidth) * 80 + 190 });
      if (points.length > 42) points.splice(0, points.length - 42);
    }, { passive: true });
    const drawTrail = (now) => {
      context.clearRect(0, 0, innerWidth, innerHeight);
      for (let index = points.length - 1; index >= 0; index -= 1) {
        const point = points[index];
        const age = now - point.born;
        if (age > 760) {
          points.splice(index, 1);
          continue;
        }
        const life = 1 - age / 760;
        context.beginPath();
        context.arc(point.x, point.y, 1.2 + life * 4.2, 0, Math.PI * 2);
        context.fillStyle = `hsla(${point.hue}, 92%, 60%, ${life * 0.35})`;
        context.shadowBlur = 18 * life;
        context.shadowColor = `hsla(${point.hue}, 100%, 60%, ${life * 0.5})`;
        context.fill();
      }
      context.shadowBlur = 0;
      requestAnimationFrame(drawTrail);
    };
    requestAnimationFrame(drawTrail);
  }
})();
