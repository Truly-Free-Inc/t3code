import { T, useGT } from "gt-react";
import { XIcon } from "lucide-react";

import { Button } from "../ui/button";
import { DraftInput } from "../ui/draft-input";
import { NumberField, NumberFieldGroup, NumberFieldInput } from "../ui/number-field";
import { commitNumberFieldOnEnter } from "./commitNumberFieldOnEnter";
import { ScopedSwitch } from "./ScopedSwitch";
import { SecretInput } from "./SecretInput";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

const THRESHOLD_FORMAT: Intl.NumberFormatOptions = { maximumFractionDigits: 2 };

/** Kev in front of bots' proactive checks, shown while bots are on. */
export function BotsProactiveGateRows() {
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const gt = useGT();
  if (!settings.botsEnabled) return null;
  const on = settings.botsProactiveGate === "kev";
  const keySaved = typeof settings.kevApiKey !== "string" || settings.kevApiKey !== "";
  return (
    <>
      <SettingsRow
        serverScoped
        {...searchableSetting("bots-proactive-gate")}
        settingKeys={["botsProactiveGate"]}
        description={gt`Before a bot's scheduled proactive check, ask Kev, a small decision model, whether anything warrants a full turn. Bots wake as usual whenever Kev can't be reached, and every decision shows in the bot's audit log.`}
        control={
          <ScopedSwitch
            settingKeys={["botsProactiveGate"]}
            checked={on}
            onCheckedChange={(checked) =>
              updateSettings({ botsProactiveGate: checked ? "kev" : "off" })
            }
            aria-label={gt`Ask Kev before proactive checks`}
          />
        }
      />
      {on ? (
        <>
          <SettingsRow
            serverScoped
            title={gt`Kev URL`}
            settingKeys={["kevUrl"]}
            description={
              <T>
                A Kev server's address, such as <code>http://127.0.0.1:8009</code>. Left empty, bots
                will use Kev through TruSphere; until that is available, they wake as usual.
              </T>
            }
            control={
              <DraftInput
                size="sm"
                className="w-full @min-[32rem]/settings-row:w-56"
                value={settings.kevUrl}
                placeholder={gt`Kev through TruSphere`}
                spellCheck={false}
                aria-label={gt`Kev URL`}
                onCommit={(kevUrl) => updateSettings({ kevUrl: kevUrl.trim() })}
              />
            }
          />
          <SettingsRow
            serverScoped
            title={gt`Kev API key`}
            settingKeys={["kevApiKey"]}
            description={gt`Sent as a bearer token to the Kev URL above, if its server asks for one. Kept in this server's secret store.`}
            control={
              <div className="flex w-full min-w-0 items-center gap-2 @min-[32rem]/settings-row:w-56">
                <SecretInput
                  size="sm"
                  className="min-w-0 flex-1"
                  configured={keySaved}
                  value=""
                  aria-label={gt`Kev API key`}
                  onCommit={(kevApiKey) => updateSettings({ kevApiKey })}
                />
                {keySaved ? (
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost-destructive"
                    onClick={() => updateSettings({ kevApiKey: "" })}
                    aria-label={gt`Clear Kev API key`}
                  >
                    <XIcon className="size-3.5" />
                  </Button>
                ) : null}
              </div>
            }
          />
          <SettingsRow
            serverScoped
            title={gt`Kev model`}
            settingKeys={["kevModel"]}
            description={gt`The model name sent with each request. Kev servers answer to kev-latest.`}
            control={
              <DraftInput
                size="sm"
                className="w-full @min-[32rem]/settings-row:w-56"
                value={settings.kevModel}
                spellCheck={false}
                aria-label={gt`Kev model`}
                onCommit={(next) => {
                  const kevModel = next.trim();
                  if (kevModel !== "") updateSettings({ kevModel });
                }}
              />
            }
          />
          <SettingsRow
            serverScoped
            title={gt`Wake threshold`}
            settingKeys={["kevEngageThreshold"]}
            description={gt`How sure Kev must be, from 0 to 1, that something warrants a turn before the bot wakes. Lower wakes bots more often.`}
            control={
              <div className="w-24">
                <NumberField
                  value={settings.kevEngageThreshold}
                  min={0}
                  max={1}
                  step={0.05}
                  format={THRESHOLD_FORMAT}
                  size="sm"
                  onValueCommitted={(value) => {
                    if (value === null || value === settings.kevEngageThreshold) return;
                    updateSettings({ kevEngageThreshold: Math.min(1, Math.max(0, value)) });
                  }}
                >
                  <NumberFieldGroup>
                    <NumberFieldInput
                      aria-label={gt`Wake threshold`}
                      onKeyDown={commitNumberFieldOnEnter}
                    />
                  </NumberFieldGroup>
                </NumberField>
              </div>
            }
          />
        </>
      ) : null}
    </>
  );
}
