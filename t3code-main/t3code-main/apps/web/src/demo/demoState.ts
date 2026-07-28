export const DEMO_EMAIL = "demo@sparky.llc";
export const DEMO_PASSWORD = "sparky-demo";

export interface DemoMessage {
  readonly id: string;
  readonly role: "assistant" | "user";
  readonly text: string;
  readonly details?: ReadonlyArray<string>;
  readonly files?: ReadonlyArray<DemoFile>;
}

export interface DemoFile {
  readonly path: string;
  readonly additions: number;
  readonly deletions: number;
}

export interface DemoThread {
  readonly id: string;
  readonly title: string;
  readonly project: string;
  readonly branch: string;
  readonly status: "completed" | "working";
  readonly updated: string;
  readonly messages: ReadonlyArray<DemoMessage>;
}

export const DEMO_THREADS: ReadonlyArray<DemoThread> = [
  {
    id: "desktop-release",
    title: "Ship the Windows desktop",
    project: "Sparky",
    branch: "release/desktop-0.0.28",
    status: "completed",
    updated: "now",
    messages: [
      {
        id: "desktop-release-user",
        role: "user",
        text: "Prepare the Windows desktop release, run the focused checks, and tell me exactly what is ready to ship.",
      },
      {
        id: "desktop-release-assistant",
        role: "assistant",
        text: "The Windows desktop release is ready. I built the packaged app, verified the updater metadata, and checked the download route against the published artifact.",
        details: [
          "Desktop package completed successfully",
          "40 focused update and release tests passed",
          "Installer checksum matches the published manifest",
        ],
        files: [
          { path: "apps/desktop/src/updates/DesktopUpdates.ts", additions: 42, deletions: 11 },
          { path: "scripts/build-desktop-artifact.ts", additions: 27, deletions: 8 },
          { path: "release/latest.yml", additions: 9, deletions: 3 },
        ],
      },
    ],
  },
  {
    id: "rust-harness",
    title: "Connect the Sparky harness",
    project: "Sparky",
    branch: "feat/rust-runtime",
    status: "working",
    updated: "8m",
    messages: [
      {
        id: "rust-harness-user",
        role: "user",
        text: "Keep Sparky's own Rust harness and connect the desktop surface to it without replacing the agent loop.",
      },
      {
        id: "rust-harness-assistant",
        role: "assistant",
        text: "I traced the renderer, provider driver, and Rust AgentLoop boundaries. The next change keeps the Rust harness in control while the desktop consumes its streamed session events.",
        details: [
          "Rust AgentLoop remains the execution owner",
          "Desktop provider selection stays independent",
          "Session events are mapped at the renderer boundary",
        ],
      },
    ],
  },
  {
    id: "website-demo",
    title: "Publish the interactive demo",
    project: "sparky.llc",
    branch: "main",
    status: "completed",
    updated: "21m",
    messages: [
      {
        id: "website-demo-user",
        role: "user",
        text: "Put an interactive desktop demo at /demo and render the same page inside the homepage.",
      },
      {
        id: "website-demo-assistant",
        role: "assistant",
        text: "The demo is a separate renderer build with seeded credentials and chats. The homepage embeds that exact same-origin page, so there is only one implementation to maintain.",
        details: [
          "Standalone route: /demo/",
          "Homepage source: /demo/?embed=1",
          "No localhost or machine-specific dependency",
        ],
        files: [
          { path: "apps/web/src/demo/DemoApp.tsx", additions: 468, deletions: 0 },
          { path: "Website/index.html", additions: 18, deletions: 3 },
        ],
      },
    ],
  },
];

export function authenticateDemo(email: string, password: string): boolean {
  return email.trim().toLowerCase() === DEMO_EMAIL && password === DEMO_PASSWORD;
}

export function appendDemoMessage(
  messages: ReadonlyArray<DemoMessage>,
  message: DemoMessage,
): ReadonlyArray<DemoMessage> {
  return [...messages, message];
}

export function createDemoReply(input: string, id: string): DemoMessage {
  const subject = input.trim() || "that request";
  return {
    id,
    role: "assistant",
    text: `Demo mode received: “${subject}” I would inspect the project, make the scoped change, and run the relevant checks before handing back the result.`,
    details: [
      "Read the active project context",
      "Prepared a scoped implementation plan",
      "Kept the demo session isolated from real files and credentials",
    ],
  };
}
