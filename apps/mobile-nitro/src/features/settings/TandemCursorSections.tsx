import {
  AuthSettingsWriteScope,
  type EnvironmentId,
  isManagedSettingPath,
  type ServerSettingsPatch,
  TANDEM_CURSOR_PRESETS,
  TANDEM_CURSOR_STYLES,
  type TandemCursorStyle,
} from "@t3tools/contracts";
import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import { msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { useEnvironmentScope } from "../../state/server.ts";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { ChoiceRow } from "./controls.tsx";

const STYLES = {
  named: {
    title: msg("Named pointer"),
    description: msg("An arrow with a small Tandem tag. The default."),
  },
  orb: { title: msg("Glass orb"), description: msg("A small glass marble.") },
  reticle: { title: msg("Precision reticle"), description: msg("A see-through ring.") },
  hybrid: {
    title: msg("Orb lens"),
    description: msg("An orb that clears into a ring over what it clicks."),
  },
} as const satisfies Record<TandemCursorStyle, unknown>;

const COLORS = {
  Indigo: msg("Indigo"),
  Ocean: msg("Ocean"),
  Emerald: msg("Emerald"),
  Coral: msg("Coral"),
  Amber: msg("Amber"),
  Graphite: msg("Graphite"),
} as const;

/** One machine's Tandem cursor: style, then color. A custom color is chosen on web or desktop. */
export function TandemCursorSections(props: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly config: EnvironmentServerConfig;
  readonly onUpdate: (environmentId: EnvironmentId, patch: ServerSettingsPatch) => void;
}) {
  const { environmentId, label, config, onUpdate } = props;
  const m = useMessages();
  const theme = useTheme();
  const writable = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const policy = config.managedPolicy;
  const styleLocked = !writable || isManagedSettingPath(policy, "tandemCursorStyle");
  const colorLocked = !writable || isManagedSettingPath(policy, "tandemCursorColor");
  const style = config.settings.tandemCursorStyle;
  const color = config.settings.tandemCursorColor.toLowerCase();
  const custom = !TANDEM_CURSOR_PRESETS.some((preset) => preset.hex === color);
  const swatch = (hex: string, name: string, selected: boolean) => (
    <Pressable
      key={hex}
      onPress={() => {
        if (!colorLocked && !selected) onUpdate(environmentId, { tandemCursorColor: hex });
      }}
    >
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          gap: 14,
          minHeight: 48,
          paddingLeft: 18,
          paddingRight: 18,
        }}
      >
        <View layout={{ width: 22, height: 22 }} style={{ background: hex, cornerRadius: 11 }} />
        <View layout={{ flex: 1 }}>
          <Text fontSize={17} color={colorLocked ? theme.tertiary : theme.foreground}>
            {name}
          </Text>
        </View>
        {selected ? <Icon name="checkmark" size={17} color={theme.primaryText} /> : null}
      </View>
    </Pressable>
  );
  return (
    <>
      <GroupedSection
        key="style"
        title={m(msg`Tandem cursor on ${{ machine: label }}`)}
        footer={m(
          msg(
            "How the agent's cursor looks while it uses this Mac. The named pointer carries a small Tandem tag, so you can always tell it from your own.",
          ),
        )}
      >
        {TANDEM_CURSOR_STYLES.map((option) => (
          <ChoiceRow
            key={option}
            title={m(STYLES[option].title)}
            description={m(STYLES[option].description)}
            selected={style === option}
            disabled={styleLocked}
            onPress={() => onUpdate(environmentId, { tandemCursorStyle: option })}
          />
        ))}
      </GroupedSection>
      <GroupedSection
        key="color"
        title={m(msg`Tandem cursor color on ${{ machine: label }}`)}
        footer={m(
          msg(
            "Every shade of the cursor, its glow and its click ripple comes from this color. Pick a custom color in Settings on web or desktop.",
          ),
        )}
      >
        {TANDEM_CURSOR_PRESETS.map((preset) =>
          swatch(preset.hex, m(COLORS[preset.name]), preset.hex === color),
        )}
        {custom ? swatch(color, m(msg`Custom (${{ hex: color }})`), true) : null}
      </GroupedSection>
    </>
  );
}
