import {
  Archive,
  ArrowUp,
  Bot,
  Check,
  ChevronDown,
  Code2,
  FileCode2,
  Folder,
  GitBranch,
  LockKeyhole,
  Menu,
  PanelLeft,
  Plus,
  Search,
  Settings,
  Sparkles,
  Square,
  Terminal,
  UserRound,
  X,
} from "lucide-react";
import type { FormEvent, KeyboardEvent } from "react";
import { useEffect, useMemo, useRef, useState } from "react";

import {
  appendDemoMessage,
  authenticateDemo,
  createDemoReply,
  DEMO_EMAIL,
  DEMO_PASSWORD,
  DEMO_THREADS,
  type DemoMessage,
  type DemoThread,
} from "./demoState";

const LOGO_URL = `${import.meta.env.BASE_URL}sparky-logo-small.svg`;
const SESSION_KEY = "sparky:demo-authenticated";

function notifyHost(label: string) {
  if (window.parent === window) return;
  window.parent.postMessage(
    { type: "sparky-demo-interaction", label: label.slice(0, 160) },
    window.location.origin,
  );
}

function DemoLogin({ onAuthenticated }: { onAuthenticated: () => void }) {
  const [email, setEmail] = useState(DEMO_EMAIL);
  const [password, setPassword] = useState(DEMO_PASSWORD);
  const [error, setError] = useState("");

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!authenticateDemo(email, password)) {
      setError("Those credentials do not match the public demo account.");
      return;
    }
    sessionStorage.setItem(SESSION_KEY, "true");
    onAuthenticated();
  };

  return (
    <main className="relative flex min-h-dvh items-center justify-center overflow-hidden bg-[#f6f7f9] p-5 text-[#17191f]">
      <div className="absolute inset-0 bg-[radial-gradient(circle_at_50%_-15%,rgba(0,178,255,.17),transparent_38%),radial-gradient(circle_at_88%_90%,rgba(115,88,255,.11),transparent_32%)]" />
      <section className="relative w-full max-w-[430px] rounded-[28px] border border-black/8 bg-white p-7 shadow-[0_30px_90px_rgba(27,35,58,.14)] sm:p-9">
        <div className="mb-8 flex items-center gap-3">
          <img className="size-10 object-contain" src={LOGO_URL} alt="Sparky" />
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-xl font-semibold tracking-[-.04em]">Sparky</h1>
              <span className="rounded-full bg-sky-50 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[.16em] text-sky-600">Demo</span>
            </div>
            <p className="text-sm text-[#777d88]">Interactive desktop renderer</p>
          </div>
        </div>

        <div className="mb-6 rounded-2xl border border-sky-100 bg-sky-50/70 p-4 text-sm">
          <div className="mb-3 flex items-center gap-2 font-medium text-sky-950"><LockKeyhole className="size-4 text-sky-600" />Public demo credentials</div>
          <dl className="grid grid-cols-[76px_1fr] gap-y-1 font-mono text-[12px] text-sky-900">
            <dt className="text-sky-600">Email</dt><dd>{DEMO_EMAIL}</dd>
            <dt className="text-sky-600">Password</dt><dd>{DEMO_PASSWORD}</dd>
          </dl>
        </div>

        <form className="space-y-4" data-testid="demo-login-form" onSubmit={submit}>
          <label className="block text-sm font-medium">
            Email
            <input className="mt-2 h-11 w-full rounded-xl border border-black/10 bg-white px-3.5 font-normal outline-none transition focus:border-sky-400 focus:ring-4 focus:ring-sky-100" data-testid="demo-email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="username" />
          </label>
          <label className="block text-sm font-medium">
            Password
            <input className="mt-2 h-11 w-full rounded-xl border border-black/10 bg-white px-3.5 font-normal outline-none transition focus:border-sky-400 focus:ring-4 focus:ring-sky-100" data-testid="demo-password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" type="password" />
          </label>
          {error ? <p className="text-sm text-red-600" role="alert">{error}</p> : null}
          <button className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#17191f] text-sm font-semibold text-white transition hover:bg-black focus-visible:outline-2 focus-visible:outline-offset-2" data-testid="demo-enter" type="submit">Enter the Sparky demo <ArrowUp className="size-4 rotate-45" /></button>
        </form>
        <p className="mt-5 text-center text-xs leading-5 text-[#8c929c]">This safe demo uses seeded chats. It cannot access your files, account, or machine.</p>
      </section>
    </main>
  );
}

function ThreadRow({ thread, active, onSelect }: { thread: DemoThread; active: boolean; onSelect: () => void }) {
  return (
    <button className={`group grid h-9 w-full grid-cols-[8px_minmax(0,1fr)_auto] items-center gap-2 rounded-lg px-2 text-left text-[12px] transition ${active ? "bg-[#eaedf1] text-[#24272e]" : "text-[#686e78] hover:bg-[#f0f1f3]"}`} data-testid={`demo-thread-${thread.id}`} onClick={onSelect} type="button">
      <span className={`size-1.5 rounded-full ${thread.status === "working" ? "bg-sky-400 shadow-[0_0_0_3px_rgba(56,189,248,.14)]" : "bg-emerald-400"}`} />
      <span className="truncate">{thread.title}</span>
      <time className="text-[10px] text-[#a0a5ae]">{thread.updated}</time>
    </button>
  );
}

function Sidebar({ activeId, search, mobileOpen, onClose, onSearch, onSelect, onSignOut }: { activeId: string; search: string; mobileOpen: boolean; onClose: () => void; onSearch: (value: string) => void; onSelect: (id: string) => void; onSignOut: () => void }) {
  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    return query ? DEMO_THREADS.filter((thread) => thread.title.toLowerCase().includes(query)) : DEMO_THREADS;
  }, [search]);

  return (
    <>
      {mobileOpen ? <button className="fixed inset-0 z-30 bg-black/20 md:hidden" aria-label="Close sidebar" onClick={onClose} type="button" /> : null}
      <aside className={`fixed inset-y-0 left-0 z-40 flex w-[268px] flex-col border-r border-[#e3e5e8] bg-[#fafafa] p-3 transition-transform md:static md:translate-x-0 ${mobileOpen ? "translate-x-0" : "-translate-x-full"}`}>
        <div className="mb-2 flex h-10 items-center justify-between px-1.5 md:hidden">
          <div className="flex items-center gap-2 font-semibold"><img className="size-6" src={LOGO_URL} alt="" /> Sparky</div>
          <button className="grid size-8 place-items-center rounded-lg hover:bg-black/5" onClick={onClose} type="button" aria-label="Close sidebar"><X className="size-4" /></button>
        </div>
        <label className="grid h-10 grid-cols-[18px_1fr_auto] items-center gap-2 rounded-lg px-2 text-[#737985] focus-within:bg-white focus-within:ring-1 focus-within:ring-black/8">
          <Search className="size-4" /><input className="min-w-0 bg-transparent text-[13px] outline-none placeholder:text-[#9298a2]" placeholder="Search chats" value={search} onChange={(event) => onSearch(event.target.value)} /><kbd className="rounded border border-black/10 bg-white px-1.5 py-0.5 text-[9px] shadow-sm">Ctrl K</kbd>
        </label>
        <div className="mt-6 flex items-center justify-between px-2 text-[10px] font-semibold uppercase tracking-[.14em] text-[#969ba5]"><span>Projects</span><Plus className="size-3.5" /></div>
        <div className="mt-3 flex items-center gap-2 px-2 text-[13px] font-semibold"><ChevronDown className="size-3.5 text-[#8a9099]" /><span className="size-4 rounded-[5px] bg-gradient-to-br from-sky-400 via-indigo-500 to-fuchsia-400" /><span>Sparky</span></div>
        <nav className="mt-2 space-y-0.5 pl-4" aria-label="Demo chats">
          {filtered.map((thread) => <ThreadRow key={thread.id} thread={thread} active={thread.id === activeId} onSelect={() => { onSelect(thread.id); onClose(); }} />)}
          {filtered.length === 0 ? <p className="px-2 py-4 text-xs text-[#90959e]">No demo chats found.</p> : null}
        </nav>
        <div className="mt-5 border-t border-[#e7e8eb] pt-4"><div className="flex items-center gap-2 px-2 text-[13px] font-semibold"><ChevronDown className="size-3.5 -rotate-90 text-[#8a9099]" /><span className="size-4 rounded-[5px] bg-gradient-to-br from-violet-400 to-indigo-600" /><span>Desktop app</span></div></div>
        <div className="mt-auto space-y-1 pt-5">
          <button className="flex h-9 w-full items-center gap-2 rounded-lg px-2 text-[12px] text-[#777d87] hover:bg-[#f0f1f3]" type="button"><Archive className="size-4" /> Archive</button>
          <button className="flex h-9 w-full items-center gap-2 rounded-lg px-2 text-[12px] text-[#777d87] hover:bg-[#f0f1f3]" type="button"><Settings className="size-4" /> Settings</button>
          <div className="mt-2 flex items-center gap-2 border-t border-[#e7e8eb] px-2 pt-3"><div className="grid size-7 place-items-center rounded-full bg-sky-100 text-sky-700"><UserRound className="size-3.5" /></div><div className="min-w-0 flex-1"><p className="truncate text-[11px] font-medium">Demo user</p><p className="truncate text-[9px] text-[#969ba5]">{DEMO_EMAIL}</p></div><button className="grid size-7 place-items-center rounded-lg text-[#8b9099] hover:bg-black/5" onClick={onSignOut} type="button" aria-label="Sign out"><X className="size-3.5" /></button></div>
        </div>
      </aside>
    </>
  );
}

function FileChanges({ files }: { files: NonNullable<DemoMessage["files"]> }) {
  const additions = files.reduce((total, file) => total + file.additions, 0);
  const deletions = files.reduce((total, file) => total + file.deletions, 0);
  return (
    <div className="mt-5 overflow-hidden rounded-xl border border-[#e1e3e6] bg-white">
      <header className="flex h-10 items-center justify-between bg-[#fafafa] px-3 text-[10px] font-semibold uppercase tracking-[.1em] text-[#7d828b]"><span className="flex items-center gap-2">Changed files <b className="rounded-full bg-[#eceef1] px-2 py-0.5">{files.length}</b></span><span><i className="not-italic text-emerald-600">+{additions}</i> <i className="ml-2 not-italic text-rose-500">−{deletions}</i></span></header>
      {files.map((file) => <div className="grid min-h-9 grid-cols-[16px_minmax(0,1fr)_auto_auto] items-center gap-2 border-t border-[#eff0f2] px-3 font-mono text-[10px] text-[#60656e]" key={file.path}><FileCode2 className="size-3.5 text-[#858a93]" /><span className="truncate">{file.path}</span><i className="not-italic text-emerald-600">+{file.additions}</i><i className="not-italic text-rose-500">−{file.deletions}</i></div>)}
    </div>
  );
}

function Message({ message }: { message: DemoMessage }) {
  if (message.role === "user") return <div className="ml-auto max-w-[620px] rounded-[18px_18px_5px_18px] border border-black/5 bg-[#f0f1f2] px-4 py-3 text-[13px] leading-6 text-[#444950]">{message.text}</div>;
  return (
    <article className="max-w-[760px] text-[13px] leading-6 text-[#474c54]">
      <div className="mb-3 flex items-center gap-2.5 text-[#20232a]"><img className="size-7 object-contain" src={LOGO_URL} alt="" /><strong className="text-[13px]">Sparky</strong><span className="rounded-full bg-sky-50 px-2 py-0.5 text-[9px] font-semibold uppercase tracking-[.12em] text-sky-600">Demo</span></div>
      <p>{message.text}</p>
      {message.details?.length ? <div className="mt-4 space-y-2.5">{message.details.map((detail) => <div className="grid grid-cols-[18px_1fr] gap-2" key={detail}><Check className="mt-1 size-3.5 stroke-[2.3] text-emerald-600" /><span>{detail}</span></div>)}</div> : null}
      {message.files?.length ? <FileChanges files={message.files} /> : null}
    </article>
  );
}

function ChangesPanel({ thread, onClose }: { thread: DemoThread; onClose: () => void }) {
  const files = thread.messages.flatMap((message) => message.files ?? []);
  return (
    <aside className="absolute inset-y-0 right-0 z-20 w-full max-w-[390px] border-l border-[#e1e3e6] bg-white shadow-[-20px_0_50px_rgba(30,35,50,.08)]" data-testid="demo-changes-panel">
      <header className="flex h-[52px] items-center justify-between border-b border-[#e1e3e6] px-4"><strong className="text-sm">Changes</strong><button className="grid size-8 place-items-center rounded-lg hover:bg-black/5" onClick={onClose} type="button"><X className="size-4" /></button></header>
      <div className="p-4"><p className="mb-4 text-xs leading-5 text-[#767c86]">Seeded review data for this demo chat. No real repository is being modified.</p>{files.length ? <FileChanges files={files} /> : <div className="rounded-xl border border-dashed border-[#d9dce1] p-8 text-center text-xs text-[#8b9099]">No changed files in this chat.</div>}</div>
    </aside>
  );
}

export function DemoApp() {
  const embedded = new URLSearchParams(window.location.search).get("embed") === "1";
  const [authenticated, setAuthenticated] = useState(() => embedded || sessionStorage.getItem(SESSION_KEY) === "true");
  const [activeId, setActiveId] = useState(DEMO_THREADS[0]?.id ?? "");
  const [messages, setMessages] = useState<Record<string, ReadonlyArray<DemoMessage>>>(() => Object.fromEntries(DEMO_THREADS.map((thread) => [thread.id, thread.messages])));
  const [draft, setDraft] = useState("");
  const [search, setSearch] = useState("");
  const [mobileOpen, setMobileOpen] = useState(false);
  const [changesOpen, setChangesOpen] = useState(false);
  const [working, setWorking] = useState(false);
  const transcriptRef = useRef<HTMLDivElement>(null);
  const activeThread = DEMO_THREADS.find((thread) => thread.id === activeId) ?? DEMO_THREADS[0];
  const activeMessages = activeThread ? messages[activeThread.id] ?? activeThread.messages : [];

  useEffect(() => { transcriptRef.current?.scrollTo({ top: transcriptRef.current.scrollHeight, behavior: "smooth" }); }, [activeMessages.length]);
  if (!authenticated) return <DemoLogin onAuthenticated={() => setAuthenticated(true)} />;
  if (!activeThread) return null;

  const selectThread = (id: string) => { setActiveId(id); setChangesOpen(false); notifyHost(`thread:${id}`); };
  const signOut = () => { sessionStorage.removeItem(SESSION_KEY); setAuthenticated(embedded); };
  const sendMessage = () => {
    const text = draft.trim();
    if (!text || working) return;
    const threadId = activeThread.id;
    const userMessage: DemoMessage = { id: `user-${Date.now()}`, role: "user", text };
    setMessages((current) => ({ ...current, [threadId]: appendDemoMessage(current[threadId] ?? [], userMessage) }));
    setDraft(""); setWorking(true); notifyHost("composer:send");
    window.setTimeout(() => {
      const reply = createDemoReply(text, `assistant-${Date.now()}`);
      setMessages((current) => ({ ...current, [threadId]: appendDemoMessage(current[threadId] ?? [], reply) }));
      setWorking(false);
    }, 650);
  };
  const handleComposerKey = (event: KeyboardEvent<HTMLTextAreaElement>) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); sendMessage(); } };

  return (
    <main className="flex h-dvh min-h-[560px] flex-col overflow-hidden bg-white font-sans text-[#20232a]" data-testid="demo-app">
      <div className="flex h-[48px] shrink-0 items-center justify-between border-b border-[#e1e3e6] bg-[#fcfcfd] px-3">
        <div className="flex items-center gap-2.5">
          <PanelLeft className="size-4 text-[#858b95]" />
          <img className="size-7 object-contain" src={LOGO_URL} alt="" />
          <strong className="text-[13px]">Sparky</strong>
          <span className="text-[9px] font-semibold uppercase tracking-[.16em] text-[#a1a6af]">Alpha · Web demo</span>
        </div>
        <div className="flex h-full items-center text-[#686e78]">
          <button className="grid h-full w-10 place-items-center hover:bg-black/5" aria-label="Minimize demo window" type="button"><span className="h-px w-3 bg-current" /></button>
          <button className="grid h-full w-10 place-items-center hover:bg-black/5" aria-label="Maximize demo window" type="button"><Square className="size-3.5" /></button>
          <button className="grid h-full w-10 place-items-center hover:bg-red-500 hover:text-white" aria-label="Close demo window" type="button"><X className="size-4" /></button>
        </div>
      </div>
      <div className="flex min-h-0 flex-1">
        <Sidebar activeId={activeId} search={search} mobileOpen={mobileOpen} onClose={() => setMobileOpen(false)} onSearch={setSearch} onSelect={selectThread} onSignOut={signOut} />
        <section className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
        <header className="flex h-[52px] shrink-0 items-center justify-between gap-3 border-b border-[#e1e3e6] px-3 sm:px-5">
          <div className="flex min-w-0 items-center gap-2.5"><button className="grid size-8 shrink-0 place-items-center rounded-lg hover:bg-black/5 md:hidden" onClick={() => setMobileOpen(true)} type="button" aria-label="Open sidebar"><Menu className="size-4" /></button><strong className="truncate text-[13px]">{activeThread.title}</strong><span className="hidden items-center gap-1.5 rounded-md border border-[#e1e3e6] px-2 py-1 font-mono text-[9px] text-[#777d86] sm:flex"><GitBranch className="size-3" />{activeThread.branch}</span></div>
          <div className="flex shrink-0 items-center gap-1.5"><button className="hidden h-8 items-center gap-1.5 rounded-lg border border-[#dfe1e5] px-3 text-[10px] text-[#61666f] hover:bg-[#f8f8f9] lg:flex" type="button"><Plus className="size-3.5" /> Add action</button><button className="hidden h-8 items-center gap-1.5 rounded-lg border border-[#dfe1e5] px-3 text-[10px] text-[#61666f] hover:bg-[#f8f8f9] sm:flex" type="button"><Code2 className="size-3.5" /> Open</button><button className="flex h-8 items-center gap-1.5 rounded-lg border border-[#dfe1e5] px-2.5 text-[10px] text-[#61666f] hover:bg-[#f8f8f9]" data-testid="demo-changes-toggle" onClick={() => { setChangesOpen((value) => !value); notifyHost("changes:toggle"); }} type="button"><GitBranch className="size-3.5" /><span className="hidden sm:inline">Changes</span><ChevronDown className="size-3" /></button><button className="grid size-8 place-items-center rounded-lg border border-[#dfe1e5] text-[#6a7079] hover:bg-[#f8f8f9]" type="button"><Terminal className="size-3.5" /></button></div>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto scroll-smooth" ref={transcriptRef}><div className="mx-auto flex w-full max-w-[860px] flex-col gap-8 px-4 pb-52 pt-8 sm:px-8 sm:pt-11">{activeMessages.map((message) => <Message key={message.id} message={message} />)}{working ? <div className="flex items-center gap-2 text-xs text-[#8c929b]"><Sparkles className="size-4 animate-pulse text-sky-500" /> Sparky is preparing a demo response…</div> : null}</div></div>
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 bg-gradient-to-t from-white via-white pb-5 pt-16">
          <form className="pointer-events-auto mx-auto w-[calc(100%-24px)] max-w-[760px] rounded-[18px] border border-[#dfe1e5] bg-white p-3 shadow-[0_16px_46px_rgba(29,35,52,.13)]" onSubmit={(event) => { event.preventDefault(); sendMessage(); }}>
            <textarea className="min-h-[54px] w-full resize-none bg-transparent px-1 text-[13px] leading-5 outline-none placeholder:text-[#a1a6ae]" data-testid="demo-composer-input" onChange={(event) => setDraft(event.target.value)} onKeyDown={handleComposerKey} placeholder="Ask Sparky to work on the demo project…" rows={2} value={draft} />
            <footer className="flex items-center justify-between pt-2"><div className="flex items-center gap-2"><button className="grid size-8 place-items-center rounded-full bg-[#f2f3f5] text-[#717680] hover:bg-[#e9eaed]" type="button"><Plus className="size-4" /></button><span className="hidden items-center gap-1.5 text-[10px] text-[#717680] sm:flex"><span className="size-2 rounded-full border-2 border-sky-400" /> Demo access <ChevronDown className="size-3" /></span></div><div className="flex items-center gap-2"><span className="hidden text-[10px] text-[#717680] sm:inline">GPT-5.6 Sol</span><button className="grid size-8 place-items-center rounded-full bg-[#20232a] text-white transition hover:bg-black disabled:cursor-not-allowed disabled:opacity-45" data-testid="demo-send" disabled={!draft.trim() || working} type="submit" aria-label="Send message">{working ? <Square className="size-3 fill-current" /> : <ArrowUp className="size-4" />}</button></div></footer>
          </form>
          <div className="pointer-events-auto mx-auto mt-2 flex w-[calc(100%-24px)] max-w-[760px] items-center justify-between px-1 text-[9px] text-[#9aa0a9]"><span className="flex items-center gap-1"><Folder className="size-3" /> Demo workspace</span><span className="flex items-center gap-1"><Bot className="size-3" /> Seeded, safe session</span></div>
        </div>
        {changesOpen ? <ChangesPanel thread={activeThread} onClose={() => setChangesOpen(false)} /> : null}
        </section>
      </div>
    </main>
  );
}
