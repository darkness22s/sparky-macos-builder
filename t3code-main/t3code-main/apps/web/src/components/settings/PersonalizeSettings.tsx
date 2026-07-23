import { useEffect, useState } from "react";
import { CloudIcon, SaveIcon, SparklesIcon } from "lucide-react";

import { usePrimarySettings, useUpdatePrimarySettings } from "../../hooks/useSettings";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";

const USE_CASE_OPTIONS = [
  "Build new products",
  "Improve an existing codebase",
  "Learn and explore code",
  "Automate engineering work",
] as const;

type SparkyPersonality = "coding" | "everyday";

const PERSONALITIES: ReadonlyArray<{
  id: SparkyPersonality;
  label: string;
  description: string;
}> = [
  {
    id: "coding",
    label: "For coding",
    description: "Direct and efficient. Focuses on writing robust code and explaining technical tradeoffs clearly.",
  },
  {
    id: "everyday",
    label: "For everyday tasks",
    description: "Warm and approachable. Explains concepts thoroughly and encourages questions.",
  },
];

export function PersonalizeSettingsPanel() {
  const settings = usePrimarySettings();
  const updateSettings = useUpdatePrimarySettings();
  const [instructions, setInstructions] = useState(settings.customInstructions);
  const [personality, setPersonality] = useState<SparkyPersonality>(
    (settings.sparkyPersonality as SparkyPersonality | undefined) ?? "coding",
  );

  useEffect(() => {
    setInstructions(settings.customInstructions);
  }, [settings.customInstructions]);

  useEffect(() => {
    if (settings.sparkyPersonality) {
      setPersonality(settings.sparkyPersonality as SparkyPersonality);
    }
  }, [settings.sparkyPersonality]);

  const trimmedInstructions = instructions.trim();
  const isDirty = trimmedInstructions !== settings.customInstructions;

  return (
    <SettingsPageContainer>
      <SettingsSection title="Personality" icon={<SparklesIcon className="size-3.5" />}>
        <SettingsRow description="Choose how Sparky talks to you. This sets the overall tone across all conversations.">
          <fieldset className="mt-2 space-y-2">
            <legend className="sr-only">Sparky personality</legend>
            {PERSONALITIES.map((p) => {
              const selected = personality === p.id;
              return (
                <label
                  key={p.id}
                  className={`flex cursor-pointer items-start gap-3 rounded-md border px-3 py-2.5 ${
                    selected
                      ? "border-foreground/30 bg-accent"
                      : "border-border/50 hover:border-border/80 hover:bg-accent/40"
                  }`}
                >
                  <input
                    type="radio"
                    name="personality"
                    value={p.id}
                    checked={selected}
                    onChange={() => {
                      setPersonality(p.id);
                      updateSettings({ sparkyPersonality: p.id });
                    }}
                    className="mt-0.5 size-3.5 accent-foreground"
                  />
                  <div className="flex flex-col gap-0.5">
                    <span className="text-sm font-medium">{p.label}</span>
                    <span className="text-xs text-muted-foreground">{p.description}</span>
                  </div>
                </label>
              );
            })}
          </fieldset>
        </SettingsRow>
      </SettingsSection>

      <SettingsSection title="Custom instructions" icon={<SparklesIcon className="size-3.5" />}>
        <SettingsRow description="Extra guidance appended to the system prompt on top of your chosen personality.">
          <div className="space-y-3 pb-4">
            <Textarea
              aria-label="Custom instructions"
              className="mt-3"
              maxLength={12_000}
              placeholder="Example: Prefer TypeScript, keep changes small, run focused tests, and explain important tradeoffs."
              rows={10}
              value={instructions}
              onChange={(event) => setInstructions(event.currentTarget.value)}
            />
            <div className="flex items-center justify-between gap-3">
              <span className="text-[11px] tabular-nums text-muted-foreground">
                {instructions.length.toLocaleString()} / 12,000 characters
              </span>
              <Button
                size="sm"
                disabled={!isDirty}
                onClick={() => updateSettings({ customInstructions: trimmedInstructions })}
              >
                <SaveIcon className="size-3.5" />
                Save instructions
              </Button>
            </div>
          </div>
        </SettingsRow>
      </SettingsSection>

      <SettingsSection title="Preferences" icon={<CloudIcon className="size-3.5" />}>
        <SettingsRow
          title="Primary use"
          description="Used to personalize onboarding and future Sparky improvements."
          control={
            <Select
              value={settings.onboardingUseCase}
              onValueChange={(value) => {
                if (value) updateSettings({ onboardingUseCase: value });
              }}
            >
              <SelectTrigger className="w-full sm:w-64" aria-label="Primary Sparky use">
                <SelectValue>{settings.onboardingUseCase || "Choose a use"}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {USE_CASE_OPTIONS.map((option) => (
                  <SelectItem key={option} value={option}>
                    {option}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />
        <SettingsRow
          title="Store sessions in Sparky Cloud"
          description="Optional consent to store session messages for improving Sparky. No upload occurs unless this build has a Sparky Cloud service configured."
          control={
            <Switch
              aria-label="Store sessions in Sparky Cloud"
              checked={settings.cloudDataSharingEnabled}
              onCheckedChange={(checked) => updateSettings({ cloudDataSharingEnabled: checked })}
            />
          }
        />
      </SettingsSection>
    </SettingsPageContainer>
  );
}
