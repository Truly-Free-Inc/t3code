import { createFileRoute } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { VoiceStudioPanel } from "../components/voiceStudio/VoiceStudioPanel";
import { SettingsPageContainer, SettingsSection } from "../components/settings/settingsLayout";
import { useSettingsScope } from "../components/settings/SettingsScopeContext";

export const Route = createFileRoute("/_chat/settings/voice-studio")({
  component: VoiceStudioSettings,
});
function VoiceStudioSettings() {
  const { connectedEnvironments } = useSettingsScope();
  const gt = useGT();
  const targets = connectedEnvironments.filter(
    (item) => item.serverConfig?.environment.capabilities.voiceStudio === 1,
  );
  return (
    <SettingsPageContainer>
      {targets.length === 0
        ? gt`Select an approved Voice Studio environment.`
        : targets.map((item) => (
            <SettingsSection key={item.environmentId} title={item.label}>
              <VoiceStudioPanel environmentId={item.environmentId} />
            </SettingsSection>
          ))}
    </SettingsPageContainer>
  );
}
