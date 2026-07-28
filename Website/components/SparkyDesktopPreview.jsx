import React from "react";
import { createRoot } from "react-dom/client";
import {
  Archive,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  CircleDot,
  Code2,
  FileCode2,
  Folder,
  FolderPlus,
  GitBranch,
  GitCommitHorizontal,
  Minus,
  PanelLeft,
  Plus,
  Search,
  Settings,
  Sparkles,
  Square,
  TerminalSquare,
  X,
} from "lucide-react";

import "./SparkyDesktopPreview.css";

// This standalone render copies the component boundaries used by the desktop
// renderer: chrome, ThreadSidebar, ChatHeader, transcript, ChangedFilesTree,
// and ChatComposer. It deliberately imports no desktop runtime or bridge code.

function DesktopChrome() {
  return (
    <header className="desktop-copy-chrome">
      <div className="desktop-copy-brand">
        <PanelLeft aria-hidden="true" />
        <img src="logo.svg" alt="" />
        <strong>Sparky</strong>
        <span>Alpha</span>
      </div>
      <div className="desktop-copy-window-actions" aria-hidden="true">
        <Minus />
        <Square />
        <X />
      </div>
    </header>
  );
}

function ThreadRow({ active = false, state = "complete", title, time }) {
  return (
    <div className={`desktop-copy-thread${active ? " is-active" : ""}`}>
      <span className={`desktop-copy-state is-${state}`} />
      <span>{title}</span>
      <time>{time}</time>
    </div>
  );
}

function ThreadSidebar() {
  return (
    <aside className="desktop-copy-sidebar">
      <div className="desktop-copy-search">
        <Search aria-hidden="true" />
        <span>Search</span>
        <kbd>Ctrl K</kbd>
      </div>

      <div className="desktop-copy-section-label">
        <span>Projects</span>
        <span className="desktop-copy-label-actions" aria-hidden="true">
          <ChevronDown />
          <FolderPlus />
        </span>
      </div>

      <div className="desktop-copy-project">
        <div className="desktop-copy-project-name">
          <ChevronDown aria-hidden="true" />
          <span className="desktop-copy-project-mark" />
          <strong>Sparky website</strong>
        </div>
        <ThreadRow active state="working" title="Replace the old preview" time="now" />
        <ThreadRow title="Repair the public demo" time="18m" />
        <ThreadRow title="Deploy sparky.llc" time="24m" />
      </div>

      <div className="desktop-copy-project is-collapsed">
        <div className="desktop-copy-project-name">
          <ChevronRight aria-hidden="true" />
          <span className="desktop-copy-project-mark is-violet" />
          <strong>Desktop app</strong>
        </div>
      </div>

      <div className="desktop-copy-sidebar-spacer" />
      <div className="desktop-copy-sidebar-link"><Archive aria-hidden="true" /><span>Archive</span></div>
      <div className="desktop-copy-sidebar-link"><Settings aria-hidden="true" /><span>Settings</span></div>
    </aside>
  );
}

function ChatHeader() {
  return (
    <header className="desktop-copy-chat-header">
      <div className="desktop-copy-thread-title">
        <span>Replace the old website preview</span>
        <span className="desktop-copy-branch"><GitBranch aria-hidden="true" /> main</span>
      </div>
      <div className="desktop-copy-chat-actions">
        <span><Plus aria-hidden="true" /> Add action</span>
        <span><Code2 aria-hidden="true" /> Open</span>
        <span><GitCommitHorizontal aria-hidden="true" /> Commit &amp; push <ChevronDown aria-hidden="true" /></span>
        <span className="desktop-copy-icon-action"><TerminalSquare aria-hidden="true" /></span>
      </div>
    </header>
  );
}

function ChangedFilesTree() {
  return (
    <section className="desktop-copy-files" aria-label="Changed files">
      <header>
        <span>Changed files <b>3</b></span>
        <span><i>+438</i><em>−271</em></span>
      </header>
      <div className="desktop-copy-file"><FileCode2 aria-hidden="true" /><span>index.html</span><i>+22</i><em>−211</em></div>
      <div className="desktop-copy-file"><FileCode2 aria-hidden="true" /><span>SparkyDesktopPreview.jsx</span><i>+271</i></div>
      <div className="desktop-copy-file"><FileCode2 aria-hidden="true" /><span>SparkyDesktopPreview.css</span><i>+145</i><em>−60</em></div>
    </section>
  );
}

function Transcript() {
  return (
    <div className="desktop-copy-transcript">
      <div className="desktop-copy-user-message">
        Remove the old simulated preview. Copy the real desktop component structure into the
        website and make it reliable on every device.
      </div>

      <article className="desktop-copy-response">
        <div className="desktop-copy-agent-label"><img src="logo.svg" alt="" /><strong>Sparky</strong></div>
        <p>
          The old preview has been removed. The website now renders a standalone copy of the
          desktop component system, with no app runtime, local server, or machine dependency.
        </p>
        <div className="desktop-copy-steps">
          <div><Check aria-hidden="true" /><span>Removed the simulated thread runner and terminal drawer</span></div>
          <div><Check aria-hidden="true" /><span>Copied the current sidebar, chat header, transcript, file tree, and composer</span></div>
          <div><Check aria-hidden="true" /><span>Made the component render responsive from phones to wide desktops</span></div>
        </div>
        <ChangedFilesTree />
        <div className="desktop-copy-run-meta"><Sparkles aria-hidden="true" /> Completed in 2m 18s</div>
      </article>
    </div>
  );
}

function ChatComposer() {
  return (
    <div className="desktop-copy-composer">
      <p>Ask anything, @tag files/folders, $use skills, or / for commands</p>
      <footer>
        <div>
          <span className="desktop-copy-round-action"><Plus aria-hidden="true" /></span>
          <span className="desktop-copy-mode"><CircleDot aria-hidden="true" /> Full access <ChevronDown aria-hidden="true" /></span>
        </div>
        <div>
          <span className="desktop-copy-model"><img src="logo.svg" alt="" /> GPT-5.6 Sol <ChevronDown aria-hidden="true" /></span>
          <span className="desktop-copy-send"><Bot aria-hidden="true" /></span>
        </div>
      </footer>
    </div>
  );
}

export function SparkyDesktopPreview() {
  return (
    <section className="desktop-copy-window" aria-label="Sparky desktop interface">
      <DesktopChrome />
      <div className="desktop-copy-app">
        <ThreadSidebar />
        <main className="desktop-copy-main">
          <ChatHeader />
          <Transcript />
          <ChatComposer />
          <div className="desktop-copy-statusbar">
            <span><Folder aria-hidden="true" /> Local checkout</span>
            <span><GitBranch aria-hidden="true" /> main <ChevronDown aria-hidden="true" /></span>
          </div>
        </main>
      </div>
    </section>
  );
}

export function mountSparkyDesktopPreview(target) {
  if (!target) return;
  createRoot(target).render(<SparkyDesktopPreview />);
}
