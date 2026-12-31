import { useAtomValue } from "@effect/atom-react";
import { isPingFeatureOn } from "@t3tools/client-runtime/ping-features";
import {
  notificationPrefsChange,
  pingPausePresets,
  pingQuiet,
  readPingNotificationPrefs,
  type PingNotificationPrefs,
  type PingPausePreset,
} from "@t3tools/client-runtime/state/ping-notify";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { teamRelayFailure } from "@t3tools/client-runtime/state/team-relay";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PingNotificationSchedule, PingStateEntries } from "@t3tools/contracts/pingState";
import {
  cleanPingKeywords,
  pingKeywordMatcher,
  type PingKeywordMatcher,
} from "@t3tools/shared/pingKeywords";
import * as Atom from "effect/reactivity/Atom";
import { msg, type M } from "gt-i18n";
import { useState } from "react";
import { Text, TextInput, View } from "nitro-ui-renderer";

import { useFormattingLocale, useMessages } from "../../i18n/messages.ts";
import { useSecondClock } from "../../lib/useSecondClock.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { MenuOverlay } from "../../ui/MenuButton.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { Switch } from "../../ui/Switch.tsx";
import { useTheme } from "../../ui/theme.ts";
import { pickDate } from "../../ui/uikit.ts";
import { teamRelayEnvironment } from "./messagingState.ts";
import { formatPingQuietLabel } from "./pingRound3.logic.ts";
import { showBriefToast, usePingServerConfig } from "./pingSidebarStorage.ts";

const NO_NOTIFICATIONS = Atom.make((): PingStateEntries<"notifications"> | null => null);
const NO_KEYWORDS = Atom.make(
  (): { readonly value: { readonly words: ReadonlyArray<string> } } | null => null,
);

const PAUSE_PRESETS: ReadonlyArray<PingPausePreset> = [
  "30m",
  "1h",
  "2h",
  "4h",
  "tomorrow",
  "monday",
];

function pausePresetLabel(id: PingPausePreset, m: M): string {
  switch (id) {
    case "30m":
      return m(msg("For 30 minutes"));
    case "1h":
      return m(msg("For 1 hour"));
    case "2h":
      return m(msg("For 2 hours"));
    case "4h":
      return m(msg("For 4 hours"));
    case "tomorrow":
      return m(msg("Until tomorrow morning"));
    case "monday":
      return m(msg("Until Monday morning"));
  }
}

const WEEK = [0, 1, 2, 3, 4, 5, 6] as const;

const TIME_SLOTS: ReadonlyArray<string> = Array.from({ length: 48 }, (_, index) => {
  const hour = String(Math.floor(index / 2)).padStart(2, "0");
  const minute = index % 2 === 0 ? "00" : "30";
  return `${hour}:${minute}`;
});

function currentTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

function defaultWorkHours(): PingNotificationSchedule {
  return {
    days: [1, 2, 3, 4, 5],
    from: "09:00",
    to: "17:00",
    timeZone: currentTimeZone(),
  };
}

function dayShortName(locale: string | undefined, day: number): string {
  // 2024-01-07 was a Sunday.
  return new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" }).format(
    Date.UTC(2024, 0, 7 + day),
  );
}

export interface NitroPingNotifications {
  readonly prefs: PingNotificationPrefs;
  readonly update: (patch: Parameters<typeof notificationPrefsChange>[0]) => Promise<boolean>;
}

/** Shared keyword matcher for message highlighting when `notifications` is on (C8). */
export function useNitroPingKeywords(
  environmentId: EnvironmentId,
  enabled: boolean,
): PingKeywordMatcher | null {
  const entry = useAtomValue(
    enabled
      ? teamRelayEnvironment.pingEntry(environmentId, "notifications", "keywords")
      : NO_KEYWORDS,
  );
  return entry ? pingKeywordMatcher(entry.value.words) : null;
}

/**
 * Synced Ping notification settings (`notifications` document): pause, schedule and keywords.
 * Returns null while `pingFeatures.notifications` is off or until the snapshot arrives.
 */
export function useNitroPingNotifications(
  environmentId: EnvironmentId,
): NitroPingNotifications | null {
  const m = useMessages();
  const config = usePingServerConfig(environmentId);
  const on = isPingFeatureOn(config, "notifications");
  const entries = useAtomValue(
    on ? teamRelayEnvironment.pingDocument(environmentId, "notifications") : NO_NOTIFICATIONS,
  );
  if (!on || !entries) return null;
  return {
    prefs: readPingNotificationPrefs(entries),
    update: async (patch) => {
      const changes = notificationPrefsChange(patch);
      if (changes.length === 0) return true;
      const result = await runAtomCommand(
        appAtomRegistry,
        teamRelayEnvironment.updatePingState,
        { environmentId, input: { doc: "notifications", changes } },
        { reportFailure: false },
      );
      if (result._tag === "Success") return true;
      showBriefToast(
        teamRelayFailure(squashAtomCommandFailure(result)) ??
          m(msg("Couldn't save your notification settings.")),
      );
      return false;
    },
  };
}

/** Opens the native date/time picker for a custom notification pause end time. */
async function pickCustomPauseTime(m: M): Promise<number | null> {
  const iso = await pickDate({
    title: m(msg("Pause notifications")),
    confirmText: m(msg({ context: "verb, stop notifications for a while" })`Pause`),
    initial: new Date(Date.now() + 3_600_000),
    minimum: new Date(Date.now() + 60_000),
  });
  if (!iso) return null;
  const until = Date.parse(iso);
  if (until > Date.now()) return until;
  showBriefToast(m(msg("Choose a valid date and time in the future.")));
  return null;
}

/**
 * Inbox bell pill that mirrors web's sidebar bell: pauses Ping notifications with web's presets
 * or a custom time, displays "Paused until …" while paused, resumes, or opens Schedule & keywords.
 */
export function PingPauseBellButton(props: {
  readonly notifications: NitroPingNotifications;
  readonly now: number;
  readonly onOpenSettings: () => void;
}) {
  const { notifications, now, onOpenSettings } = props;
  const m = useMessages();
  const theme = useTheme();
  const { prefs, update } = notifications;
  const quiet = pingQuiet(prefs, now);
  const paused = quiet?._tag === "paused";
  const label = formatPingQuietLabel(prefs, now, m);

  const items = [
    ...(paused
      ? [{ id: "resume", title: m(msg("Resume notifications")), group: "", on: false }]
      : []),
    ...PAUSE_PRESETS.map((id) => ({
      id: `preset:${id}`,
      title: pausePresetLabel(id, m),
      group: paused ? m(msg("Change to")) : m(msg("Pause notifications")),
      on: false,
    })),
    {
      id: "custom",
      title: m(msg("Custom time…")),
      group: paused ? m(msg("Change to")) : m(msg("Pause notifications")),
      on: false,
    },
    {
      id: "settings",
      title: m(msg("Schedule and keywords")),
      group: m(msg("Settings")),
      on: false,
    },
  ];

  const handleSelect = (id: string) => {
    if (id === "resume") {
      update({ pausedUntil: undefined });
      return;
    }
    if (id === "settings") {
      onOpenSettings();
      return;
    }
    if (id === "custom") {
      void pickCustomPauseTime(m).then((until) => {
        if (until !== null) update({ pausedUntil: until });
      });
      return;
    }
    if (id.startsWith("preset:")) {
      const presetId = id.slice("preset:".length) as PingPausePreset;
      const presets = pingPausePresets(Date.now(), currentTimeZone());
      const match = presets.find((entry) => entry.id === presetId);
      if (match) update({ pausedUntil: match.until });
    }
  };

  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        paddingHorizontal: 10,
        paddingVertical: 10,
      }}
      style={{ background: theme.groupedCard, cornerRadius: 12 }}
    >
      <Icon
        name={quiet ? "bell.slash" : "bell"}
        size={15}
        color={quiet ? theme.warningForeground : theme.primary}
      />
      {paused && label ? (
        <Text fontSize={12} fontWeight="medium" color={theme.foreground} numberOfLines={1}>
          {label}
        </Text>
      ) : null}
      <MenuOverlay
        accessibilityTitle={
          label ? m(msg`Pause notifications. ${{ label }}`) : m(msg("Pause notifications"))
        }
        items={items}
        onSelect={handleSelect}
      />
    </View>
  );
}

/**
 * Full-screen Ping notification settings view (pause, schedule with days/hours/time zone, and
 * keywords), matching web's Settings -> General Ping rows while `pingFeatures.notifications` is on.
 */
export function PingNotifySettingsView(props: {
  readonly notifications: NitroPingNotifications;
  readonly onClose: () => void;
}) {
  const { notifications, onClose } = props;
  const m = useMessages();
  const locale = useFormattingLocale();
  const theme = useTheme();
  const now = useSecondClock(true, (ms) => Math.floor(ms / 30_000) * 30_000);
  const { prefs, update } = notifications;
  const { schedule, keywords } = prefs;

  const [keywordDraft, setKeywordDraft] = useState("");
  const [keywordInputKey, setKeywordInputKey] = useState(0);
  const [savingKeyword, setSavingKeyword] = useState(false);
  const [customZoneDraft, setCustomZoneDraft] = useState("");
  const [customZoneInputKey, setCustomZoneInputKey] = useState(0);

  const quiet = pingQuiet(prefs, now);
  const paused = quiet?._tag === "paused";
  const quietLabel = formatPingQuietLabel(prefs, now, m);

  const changeSchedule = (patch: Partial<PingNotificationSchedule>) =>
    void update({ schedule: { ...(schedule ?? defaultWorkHours()), ...patch } });

  const toggleDay = (day: number) => {
    const current = schedule ?? defaultWorkHours();
    const nextDays = current.days.includes(day)
      ? current.days.filter((d) => d !== day)
      : [...current.days, day].sort((a, b) => a - b);
    changeSchedule({ days: nextDays });
  };

  const localZone = currentTimeZone();
  // Always include UTC even when `Intl.supportedValuesOf` is unavailable (C10).
  const priorityZones = [...new Set([localZone, ...(schedule ? [schedule.timeZone] : []), "UTC"])];
  const allZones = (() => {
    try {
      const supported = (
        Intl as unknown as { supportedValuesOf?: (key: string) => ReadonlyArray<string> }
      ).supportedValuesOf?.("timeZone");
      if (!supported) return priorityZones;
      return [...priorityZones, ...supported.filter((zone) => !priorityZones.includes(zone))];
    } catch {
      return priorityZones;
    }
  })();

  const applyCustomTimeZone = () => {
    const typed = customZoneDraft.trim();
    if (!typed) return;
    try {
      const normalized = Intl.DateTimeFormat("en", { timeZone: typed }).resolvedOptions().timeZone;
      changeSchedule({ timeZone: normalized });
      setCustomZoneDraft("");
      setCustomZoneInputKey((current) => current + 1);
    } catch {
      showBriefToast(m(msg("Choose a valid time zone.")));
    }
  };

  const addKeywords = async () => {
    if (savingKeyword) return;
    const next = cleanPingKeywords([...keywords, ...keywordDraft.split(",")]);
    if (next.length === keywords.length) {
      setKeywordDraft("");
      setKeywordInputKey((current) => current + 1);
      return;
    }
    setSavingKeyword(true);
    try {
      // Clear the field only after the save actually succeeded (C7).
      if (await update({ keywords: next })) {
        setKeywordDraft("");
        setKeywordInputKey((current) => current + 1);
      }
    } finally {
      setSavingKeyword(false);
    }
  };

  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      <NavigationBar
        title={{ text: m(msg("Notification settings")) }}
        actions={{
          items: [{ id: "done", title: m(msg("Done")), systemImage: "xmark" }],
          onSelect: onClose,
        }}
      />
      <ScrollPage gap={18} paddingTop={12} paddingBottom={28} paddingHorizontal={16}>
        {/* Pause */}
        <GroupedSection title={m(msg("Pause notifications"))}>
          <View layout={{ padding: 12, gap: 10 }}>
            <Text fontSize={13} color={theme.muted} numberOfLines={0}>
              {m(
                msg(
                  "Stop Ping's notifications for a while, on all your computers. New messages still count as unread.",
                ),
              )}
            </Text>
            {quietLabel ? (
              <Text fontSize={14} fontWeight="semibold" color={theme.warningForeground}>
                {quietLabel}
              </Text>
            ) : null}
            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {paused ? (
                <Button
                  compact
                  tone="primary"
                  label={m(msg("Resume notifications"))}
                  onPress={() => update({ pausedUntil: undefined })}
                />
              ) : null}
              <View
                layout={{ paddingHorizontal: 10, paddingVertical: 6 }}
                style={{ background: theme.subtle, cornerRadius: 10 }}
              >
                <Text fontSize={13} fontWeight="medium" color={theme.primary}>
                  {`${paused ? m(msg("Change to")) : m(msg({ context: "verb, stop notifications for a while" })`Pause`)} ▾`}
                </Text>
                <MenuOverlay
                  accessibilityTitle={m(msg("Pause notifications"))}
                  items={[
                    ...PAUSE_PRESETS.map((id) => ({
                      id: `preset:${id}`,
                      title: pausePresetLabel(id, m),
                      group: "",
                      on: false,
                    })),
                    { id: "custom", title: m(msg("Custom time…")), group: "", on: false },
                  ]}
                  onSelect={(id) => {
                    if (id === "custom") {
                      void pickCustomPauseTime(m).then((until) => {
                        if (until !== null) update({ pausedUntil: until });
                      });
                      return;
                    }
                    if (id.startsWith("preset:")) {
                      const presetId = id.slice("preset:".length) as PingPausePreset;
                      const match = pingPausePresets(Date.now(), localZone).find(
                        (entry) => entry.id === presetId,
                      );
                      if (match) update({ pausedUntil: match.until });
                    }
                  }}
                />
              </View>
            </View>
          </View>
        </GroupedSection>

        {/* Schedule */}
        <GroupedSection title={m(msg("Notification schedule"))}>
          <View layout={{ padding: 12, gap: 12 }}>
            <View
              layout={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 10,
              }}
            >
              <Text fontSize={13} color={theme.muted} numberOfLines={0} layout={{ flex: 1 }}>
                {m(
                  msg(
                    "Only notify me on these days and hours, on all your computers. Outside them, messages wait as unread.",
                  ),
                )}
              </Text>
              <Switch
                accessibilityTitle={m(msg("Ping notification schedule"))}
                value={schedule !== undefined}
                onChange={(on) => update({ schedule: on ? defaultWorkHours() : undefined })}
              />
            </View>

            {schedule ? (
              <View layout={{ gap: 10 }}>
                <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  {WEEK.map((day) => {
                    const active = schedule.days.includes(day);
                    return (
                      <Button
                        key={day}
                        compact
                        tone={active ? "primary" : "secondary"}
                        label={dayShortName(locale, day)}
                        onPress={() => toggleDay(day)}
                      />
                    );
                  })}
                </View>

                <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  <View
                    layout={{ paddingHorizontal: 10, paddingVertical: 6 }}
                    style={{ background: theme.subtle, cornerRadius: 10 }}
                  >
                    <Text fontSize={13} color={theme.foreground}>
                      {`${m(msg("Notify from"))}: ${schedule.from} ▾`}
                    </Text>
                    <MenuOverlay
                      accessibilityTitle={m(msg("Notify from"))}
                      items={TIME_SLOTS.map((slot) => ({
                        id: slot,
                        title: slot,
                        group: "",
                        on: schedule.from === slot,
                      }))}
                      onSelect={(from) => changeSchedule({ from })}
                    />
                  </View>
                  <Text fontSize={12} color={theme.muted}>
                    {m(msg({ context: "between two times, as in: 09:00 to 17:00" })`to`)}
                  </Text>
                  <View
                    layout={{ paddingHorizontal: 10, paddingVertical: 6 }}
                    style={{ background: theme.subtle, cornerRadius: 10 }}
                  >
                    <Text fontSize={13} color={theme.foreground}>
                      {`${m(msg("Notify until"))}: ${schedule.to} ▾`}
                    </Text>
                    <MenuOverlay
                      accessibilityTitle={m(msg("Notify until"))}
                      items={TIME_SLOTS.map((slot) => ({
                        id: slot,
                        title: slot,
                        group: "",
                        on: schedule.to === slot,
                      }))}
                      onSelect={(to) => changeSchedule({ to })}
                    />
                  </View>
                </View>

                <View
                  layout={{ paddingHorizontal: 10, paddingVertical: 8 }}
                  style={{ background: theme.subtle, cornerRadius: 10 }}
                >
                  <Text fontSize={13} color={theme.foreground} numberOfLines={1}>
                    {`${m(msg("Time zone"))}: ${schedule.timeZone} ▾`}
                  </Text>
                  <MenuOverlay
                    accessibilityTitle={m(msg("Time zone"))}
                    items={allZones.map((zone) => ({
                      id: zone,
                      title: zone,
                      group: "",
                      on: schedule.timeZone === zone,
                    }))}
                    onSelect={(timeZone) => changeSchedule({ timeZone })}
                  />
                </View>

                <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  <TextInput
                    key={customZoneInputKey}
                    defaultValue={customZoneDraft}
                    placeholder={m(msg("Or type a time zone (e.g. America/Detroit)"))}
                    onTextChanged={(ev) => setCustomZoneDraft(ev.text)}
                    layout={{ flex: 1, minHeight: 38 }}
                  />
                  <Button
                    compact
                    label={m(msg("Use time zone"))}
                    disabled={!customZoneDraft.trim()}
                    onPress={applyCustomTimeZone}
                  />
                </View>
              </View>
            ) : null}
          </View>
        </GroupedSection>

        {/* Keywords */}
        <GroupedSection title={m(msg("Keywords"))}>
          <View layout={{ padding: 12, gap: 10 }}>
            <Text fontSize={13} color={theme.muted} numberOfLines={0}>
              {m(
                msg(
                  "A message with one of these words notifies you like a mention, in any channel you're in. Whole words, upper or lower case.",
                ),
              )}
            </Text>

            {keywords.length > 0 ? (
              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {keywords.map((keyword) => (
                  <Pressable
                    key={keyword}
                    onPress={() =>
                      update({ keywords: keywords.filter((word) => word !== keyword) })
                    }
                    layout={{ paddingHorizontal: 10, paddingVertical: 5 }}
                    style={{ background: theme.subtle, cornerRadius: 10 }}
                  >
                    <Text fontSize={13} color={theme.foreground}>
                      {`${keyword} ✕`}
                    </Text>
                  </Pressable>
                ))}
              </View>
            ) : null}

            <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <TextInput
                key={keywordInputKey}
                defaultValue={keywordDraft}
                placeholder={m(msg("Add a keyword"))}
                onTextChanged={(ev) => setKeywordDraft(ev.text)}
                layout={{ flex: 1, minHeight: 38 }}
              />
              <Button
                compact
                tone="primary"
                label={m(msg({ context: "add a keyword to a list" })`Add`)}
                disabled={savingKeyword || !keywordDraft.trim()}
                onPress={() => void addKeywords()}
              />
            </View>
          </View>
        </GroupedSection>
      </ScrollPage>
    </View>
  );
}
