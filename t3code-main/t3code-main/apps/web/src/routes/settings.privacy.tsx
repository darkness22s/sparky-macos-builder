import { createFileRoute } from "@tanstack/react-router";

import { PrivacySettingsPanel } from "../components/settings/PrivacySettings";

function SettingsPrivacyRoute() {
  return <PrivacySettingsPanel />;
}

export const Route = createFileRoute("/settings/privacy")({
  component: SettingsPrivacyRoute,
});
