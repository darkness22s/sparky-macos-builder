import { useEffect, useState } from "react";
import { CloudIcon, SaveIcon, ShieldIcon } from "lucide-react";

import { usePrimarySettings, useUpdatePrimarySettings } from "../../hooks/useSettings";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";

export function PrivacySettingsPanel() {
  const settings = usePrimarySettings();
  const updateSettings = useUpdatePrimarySettings();

  const [sparkyCloudUrl, setSparkyCloudUrl] = useState(settings.sparkyCloudUrl ?? "");
  const [storeSessions, setStoreSessions] = useState(false);
  const [cloudSync, setCloudSync] = useState(false);
  const [saveStatus, setSaveStatus] = useState<string | null>(null);

  const isUrlDirty = sparkyCloudUrl !== (settings.sparkyCloudUrl ?? "");

  useEffect(() => {
    setSparkyCloudUrl(settings.sparkyCloudUrl ?? "");
  }, [settings.sparkyCloudUrl]);

  const handleSaveUrl = () => {
    updateSettings({ sparkyCloudUrl: sparkyCloudUrl.trim() });
    setSaveStatus("Saved");
    setTimeout(() => setSaveStatus(null), 2000);
  };

  return (
    <SettingsPageContainer>
      <SettingsSection title="Sparky Cloud" icon={<CloudIcon className="size-3" />}>
        <SettingsRow
          title="Admin server URL"
          description="URL of the Sparky Admin Portal (e.g. http://localhost:3457/a/<hash>/). Leave blank to disable cloud features."
          status={saveStatus}
          resetAction={
            isUrlDirty ? (
              <Button
                size="sm"
                className="h-7 gap-1.5 px-2.5 text-xs"
                onClick={handleSaveUrl}
              >
                <SaveIcon className="size-3" />
                Save
              </Button>
            ) : undefined
          }
        >
          <div className="px-3 pb-1 pt-3">
            <Input
              aria-label="Sparky Cloud URL"
              placeholder="http://localhost:3457/a/your-admin-hash/"
              value={sparkyCloudUrl}
              onChange={(e) => setSparkyCloudUrl(e.target.value)}
              className="font-mono text-xs"
            />
          </div>
        </SettingsRow>
      </SettingsSection>

      <SettingsSection title="Data Collection" icon={<ShieldIcon className="size-3" />}>
        <div className="px-4 pb-2 pt-2">
          <p className="mb-3 text-xs text-muted-foreground">
            Help improve Sparky by sharing your session data. No data is uploaded unless both
            consent is given <em>and</em> a Sparky Cloud admin server is configured above.
          </p>
        </div>

        <SettingsRow
          title="Store sessions for improvement"
          description="Session messages and tool calls are stored to help improve Sparky's quality. An admin server must be configured for any data to be sent."
          control={
            <Switch
              checked={storeSessions}
              onCheckedChange={(checked) => {
                setStoreSessions(checked);
                if (sparkyCloudUrl.trim()) {
                  // POST consent to the admin server
                  const deviceId = crypto.randomUUID?.() ?? "desktop-" + Date.now().toString(36);
                  const base = sparkyCloudUrl.trim().replace(/\/+$/, "");
                  fetch(`${base}/api/consent/${deviceId}`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ store_sessions: checked, sparky_cloud: cloudSync }),
                  }).catch(() => {
                    // Admin server not reachable — that's OK
                  });
                }
              }}
            />
          }
        />

        <SettingsRow
          title="Sparky Cloud Sync"
          description="Session data is synced to the cloud for cross-device backup and analysis. Only works when a Sparky Cloud admin server is configured."
          control={
            <Switch
              checked={cloudSync}
              onCheckedChange={(checked) => {
                setCloudSync(checked);
                if (sparkyCloudUrl.trim()) {
                  const deviceId = crypto.randomUUID?.() ?? "desktop-" + Date.now().toString(36);
                  const base = sparkyCloudUrl.trim().replace(/\/+$/, "");
                  fetch(`${base}/api/consent/${deviceId}`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ store_sessions: storeSessions, sparky_cloud: checked }),
                  }).catch(() => {});
                }
              }}
            />
          }
        />

        <div className="border-t border-border/50 px-4 py-3">
          <div className="rounded-lg border border-amber-500/20 bg-amber-500/5 px-3 py-2">
            <p className="text-xs text-amber-600 dark:text-amber-400">
              <strong>No data is uploaded</strong> unless both consent is given above and a
              valid Sparky Cloud admin server URL is configured. Your data stays local until
              both conditions are met.
            </p>
          </div>
        </div>
      </SettingsSection>
    </SettingsPageContainer>
  );
}
