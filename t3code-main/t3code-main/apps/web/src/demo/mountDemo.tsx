import { createHashHistory } from "@tanstack/react-router";
import React from "react";
import ReactDOM from "react-dom/client";

import { DemoLogin } from "./DemoLogin";
import { DEMO_ENVIRONMENT_ID, DEMO_INITIAL_THREAD_ID, seedDemoDatabase } from "./demoSeed";

const SESSION_KEY = "sparky:demo-authenticated";

async function mountRenderer(root: HTMLElement) {
  await seedDemoDatabase();
  const expectedHash = `#/${DEMO_ENVIRONMENT_ID}/${DEMO_INITIAL_THREAD_ID}`;
  if (!window.location.hash.startsWith(`#/${DEMO_ENVIRONMENT_ID}/`)) {
    window.history.replaceState(
      null,
      "",
      `${window.location.pathname}${window.location.search}${expectedHash}`,
    );
  }
  const [{ AppRoot }, { getRouter }] = await Promise.all([
    import("../AppRoot"),
    import("../router"),
  ]);
  const router = getRouter(createHashHistory());
  ReactDOM.createRoot(root).render(
    <React.StrictMode>
      <AppRoot router={router} />
    </React.StrictMode>,
  );
}

export async function mountDemo() {
  const root = document.getElementById("root");
  if (!root) throw new Error("Missing demo root element.");
  const embedded = new URLSearchParams(window.location.search).get("embed") === "1";
  if (embedded || sessionStorage.getItem(SESSION_KEY) === "true") {
    await mountRenderer(root);
    return;
  }
  const loginRoot = ReactDOM.createRoot(root);
  loginRoot.render(
    <React.StrictMode>
      <DemoLogin
        onAuthenticated={() => {
          sessionStorage.setItem(SESSION_KEY, "true");
          loginRoot.unmount();
          void mountRenderer(root);
        }}
      />
    </React.StrictMode>,
  );
}
