import { useEffect, useState } from "react";
import { CloudIcon, GemIcon, SaveIcon, SparklesIcon, ZapIcon } from "lucide-react";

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

type SparkyPersonality = "forge" | "ember";

const PERSONALITIES: ReadonlyArray<{
  id: SparkyPersonality;
  name: string;
  icon: typeof ZapIcon;
  description: string;
  detail: string;
}> = [
  {
    id: "forge",
    name: "Forge",
    icon: ZapIcon,
    description: "Focused & precise",
    detail:
      "Best for writing robust code, solving complex problems, and getting straight to the point. Concise, professional, and efficiency-first.",
  },
  {
    id: "ember",
    name: "Ember",
    icon: GemIcon,
    description: "Warm & thoughtful",
    detail:
      "Best for learning, exploring ideas, pair programming, and collaborative problem-solving. Friendly, explanatory, and patient.",
  },
];

export function PersonalizeSettingsPanel() {
  const settings = usePrimarySettings();
  const updateSettings = useUpdatePrimarySettings();
  const [instructions, setInstructions] = useState(settings.customInstructions);
  const [personality, setPersonality] = useState<SparkyPersonality>(
    (settings.sparkyPersonality as SparkyPersonality | undefined) ?? "forge",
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
      <SettingsSection title="Personality" icon={<GemIcon className="size-3.5" />}>
        <SettingsRow
          title="How Sparky talks to you"
          description="Your personality shapes Sparky's tone, depth, and interaction style across all conversations."
        >
          <div className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-2">
            {PERSONALITIES.map((p) => {
              const Icon = p.icon;
              const selected = personality === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  className={`flex flex-col gap-2 rounded-lg border p-4 text-left transition-all ${
                    selected
                      ? "border-foreground/30 bg-accent shadow-sm"
                      : "border-border/50 bg-transparent hover:border-border/80 hover:bg-accent/50"
                  }`}
                  onClick={() => {
                    setPersonality(p.id);
                    updateSettings({ sparkyPersonality: p.id });
                  }}
                >
                  <div className="flex items-center gap-2">
                    <Icon
                      className={`size-4 ${
                        selected ? "text-foreground" : "text-muted-foreground/60"
                      }`}
                    />
                    <span
                      className={`text-sm font-medium ${
                        selected ? "text-foreground" : "text-muted-foreground/80"
                      }`}
                    >
                      {p.name}
                    </span>
                    {selected && (
                      <span className="ml-auto text-[11px] font-medium text-foreground/60">
                        Active
                      </span>
                    )}
                  </div>
                  <p className="text-[13px] font-medium text-foreground/80">{p.description}</p>
                  <p className="text-[12px] leading-relaxed text-muted-foreground">{p.detail}</p>
                </button>
              );
            })}
          </div>
        </SettingsRow>
      </SettingsSection>

      <SettingsSection title="Custom instructions" icon={<SparklesIcon className="size-3.5" />}>
        <SettingsRow
          title="Extra guidance for every turn"
          description="These instructions are appended to the system prompt on top of your chosen personality."
        >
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
