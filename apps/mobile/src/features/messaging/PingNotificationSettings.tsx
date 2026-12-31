import { useAtomValue } from "@effect/atom-react";
import { DateTimePicker } from "@expo/ui/community/datetime-picker";
import {
  notificationPrefsChange,
  pingPausePresets,
  pingQuiet,
  readPingNotificationPrefs,
  type PingPausePreset,
} from "@t3tools/client-runtime/state/ping-notify";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import type { PingNotificationSchedule } from "@t3tools/contracts/pingState";
import { cleanPingKeywords } from "@t3tools/shared/pingKeywords";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { ActivityIndicator, Platform, Pressable, View } from "react-native";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { NativeSwitch } from "../../components/ui/NativeSwitch";
import { Sheet } from "../../components/ui/Sheet";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { usePresenceClock } from "./MessagingConversationHeader";
import {
  chatFailure,
  teamRelayEnvironment as relay,
  useMessagingEnvironmentId,
  usePingFeatures,
  usePingUpdate,
} from "./messagingState";
import { noDocument } from "./usePingMessages";

type Place = { environmentId: EnvironmentId };
const here = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

export function PingNotificationLink() {
  const environmentId = useMessagingEnvironmentId();
  return environmentId ? <Link key={environmentId} environmentId={environmentId} /> : null;
}
function Link({ environmentId }: Place) {
  const gt = useGT();
  const [open, set] = useState(false);
  const on = usePingFeatures(environmentId);
  if (!on("notifications")) return null;
  return (
    <>
      <Button label={gt`Ping notification settings`} onPress={() => set(true)} />
      {open ? (
        <PingNotificationSheet environmentId={environmentId} close={() => set(false)} />
      ) : null}
    </>
  );
}

export function usePingQuietLabel(environmentId: EnvironmentId, now: number) {
  const gt = useGT();
  const on = usePingFeatures(environmentId);
  const entries = useAtomValue(
    on("notifications") ? relay.pingDocument(environmentId, "notifications") : noDocument,
  );
  const quiet = entries && pingQuiet(readPingNotificationPrefs(entries), now);
  return quiet
    ? quiet._tag === "paused"
      ? gt`Paused until ${{ time: new Date(quiet.until).toLocaleString() }}`
      : gt`Outside your notification schedule`
    : null;
}

export function PingNotificationSheet({ environmentId, close }: Place & { close: () => void }) {
  const gt = useGT();
  const on = usePingFeatures(environmentId);
  if (!on("notifications")) return null;
  return (
    <Sheet open fullHeight title={gt`Ping notifications`} onClose={close}>
      <SheetScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerClassName="gap-5 px-5 pb-6"
      >
        <Presence environmentId={environmentId} />
        <Preferences environmentId={environmentId} />
      </SheetScrollView>
    </Sheet>
  );
}

function Presence({ environmentId }: Place) {
  const gt = useGT();
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const allowed = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  const save = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  if (!config) return null;
  const { settings, managedPolicy } = config;
  const status = settings.messagingDoNotDisturbFromStatus;
  const toggle = (field: "messagingDoNotDisturb" | "messagingAway", label: string) => (
    <View className="flex-row items-center gap-3">
      <Text className="flex-1 font-t3-medium">{label}</Text>
      <NativeSwitch
        accessibilityLabel={label}
        value={settings[field]}
        disabled={!allowed || isManagedSettingPath(managedPolicy, field)}
        onValueChange={async (value) => {
          const patch =
            field === "messagingAway" ? { messagingAway: value } : { messagingDoNotDisturb: value };
          const failure = chatFailure(
            await save({ environmentId, input: { patch } }),
            gt`Couldn’t change your presence.`,
          );
          if (failure) Dialog.alert(failure);
        }}
      />
    </View>
  );
  return (
    <View className="gap-2">
      {toggle("messagingDoNotDisturb", gt`Do Not Disturb`)}
      <Text className="text-sm text-foreground-muted">
        {status?.until
          ? gt`Busy until ${{ time: new Date(status.until).toLocaleString() }}.`
          : status
            ? gt`On until your status clears.`
            : gt`Others see you as busy and Ping stops alerting you.`}
      </Text>
      {settings.pingFeatures.slashCommands ? toggle("messagingAway", gt`Appear away`) : null}
    </View>
  );
}

function Preferences({ environmentId }: Place) {
  const gt = useGT();
  const now = usePresenceClock();
  const label = usePingQuietLabel(environmentId, now);
  const entries = useAtomValue(relay.pingDocument(environmentId, "notifications"));
  const allowed = useAtomValue(relay.updatePingState.permissionAtom(environmentId));
  const write = usePingUpdate(environmentId);
  const [custom, show] = useState(false);
  const [draft, edit] = useState("");
  if (!allowed) return <Text>{gt`You don’t have permission to change Ping notifications.`}</Text>;
  if (!entries) return <ActivityIndicator />;
  const prefs = readPingNotificationPrefs(entries);
  const update = async (patch: Parameters<typeof notificationPrefsChange>[0]) =>
    (await write({ doc: "notifications", changes: notificationPrefsChange(patch) })) === "saved";
  const { keywords, schedule } = prefs;
  const names: Record<PingPausePreset, string> = {
    "30m": gt`For 30 minutes`,
    "1h": gt`For 1 hour`,
    "2h": gt`For 2 hours`,
    "4h": gt`For 4 hours`,
    tomorrow: gt`Until tomorrow morning`,
    monday: gt`Until Monday morning`,
  };
  const add = async () => {
    const next = cleanPingKeywords([...keywords, ...draft.split(",")]);
    if (next.length === keywords.length || (await update({ keywords: next }))) edit("");
  };
  return (
    <>
      <View className="gap-2 border-t border-border-subtle pt-4">
        <Text className="font-t3-semibold">{gt`Pause notifications`}</Text>
        <Text className="text-sm text-foreground-muted">{gt`Messages still count as unread. These settings follow you across connected computers.`}</Text>
        {label ? (
          <Text accessibilityLiveRegion="polite" className="text-primary-text">
            {label}
          </Text>
        ) : null}
        {pingQuiet(prefs, now)?._tag === "paused" ? (
          <Button
            label={gt`Resume notifications`}
            onPress={() => void update({ pausedUntil: undefined })}
          />
        ) : null}
        <View className="flex-row flex-wrap gap-2">
          {(Object.keys(names) as PingPausePreset[]).map((id) => (
            <Button
              key={id}
              size="compact"
              label={names[id]}
              onPress={() => {
                const preset = pingPausePresets(Date.now(), here()).find((p) => p.id === id);
                if (preset) {
                  show(false);
                  void update({ pausedUntil: preset.until });
                }
              }}
            />
          ))}
          <Button label={gt`Custom time…`} size="compact" onPress={() => show(true)} />
        </View>
        {custom ? (
          <CustomTime close={() => show(false)} pause={(pausedUntil) => update({ pausedUntil })} />
        ) : null}
      </View>
      <View className="gap-3 border-t border-border-subtle pt-4">
        <View className="flex-row items-center gap-3">
          <Text className="flex-1 font-t3-semibold">{gt`Notification schedule`}</Text>
          <NativeSwitch
            accessibilityLabel={gt`Notification schedule`}
            value={!!schedule}
            onValueChange={(value) =>
              void update({
                schedule: value
                  ? { days: [1, 2, 3, 4, 5], from: "09:00", to: "17:00", timeZone: here() }
                  : undefined,
              })
            }
          />
        </View>
        {schedule ? (
          <Schedule
            schedule={schedule}
            change={(patch) => void update({ schedule: { ...schedule, ...patch } })}
          />
        ) : null}
      </View>
      <View className="gap-2 border-t border-border-subtle pt-4">
        <Text className="font-t3-semibold">{gt`Keywords`}</Text>
        <Text className="text-sm text-foreground-muted">{gt`Get an alert like a mention when a message contains one of these words. Matches whole words regardless of case.`}</Text>
        <View className="flex-row flex-wrap gap-2">
          {keywords.map((keyword) => (
            <Pressable
              className="rounded-xl bg-subtle px-3 py-2"
              accessibilityRole="button"
              accessibilityLabel={gt`Remove ${{ keyword }}`}
              key={keyword}
              onPress={() => void update({ keywords: keywords.filter((k) => k !== keyword) })}
            >
              <Text>{keyword + "  ×"}</Text>
            </Pressable>
          ))}
        </View>
        <View className="flex-row items-center gap-2">
          <AppTextInput
            className="flex-1"
            placeholder={gt`Add a keyword`}
            accessibilityLabel={gt`Add a keyword`}
            value={draft}
            onChangeText={edit}
            onSubmitEditing={() => void add()}
          />
          <Button label={gt`Add`} disabled={!draft.trim()} onPress={() => void add()} />
        </View>
      </View>
    </>
  );
}

function Picker({
  value,
  mode,
  change,
  close,
}: {
  value: Date;
  mode: "date" | "time";
  change: (value: Date) => void;
  close: () => void;
}) {
  const gt = useGT();
  const [current, set] = useState(value);
  return (
    <>
      <DateTimePicker
        value={current}
        mode={mode}
        display={Platform.OS === "ios" ? "spinner" : "default"}
        onDismiss={close}
        onValueChange={(_, next) => {
          set(next);
          if (Platform.OS === "android") {
            change(next);
            close();
          }
        }}
      />
      {Platform.OS === "ios" ? (
        <View className="flex-row gap-2">
          <Button
            label={gt`Done`}
            onPress={() => {
              change(current);
              close();
            }}
          />
          <Button label={gt`Cancel`} onPress={close} />
        </View>
      ) : null}
    </>
  );
}
function CustomTime({
  pause,
  close,
}: {
  pause: (at: number) => Promise<boolean>;
  close: () => void;
}) {
  const gt = useGT();
  const [at, choose] = useState(() => new Date(Date.now() + 3600000));
  const [field, pick] = useState<"date" | "time" | null>(null);
  return (
    <>
      <View className="flex-row flex-wrap gap-2">
        <Button label={at.toLocaleDateString()} onPress={() => pick("date")} />
        <Button
          label={at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
          onPress={() => pick("time")}
        />
      </View>
      {field ? (
        <Picker key={field} value={at} mode={field} change={choose} close={() => pick(null)} />
      ) : (
        <View className="flex-row gap-2">
          <Button
            label={gt`Pause`}
            onPress={async () => {
              if (at.getTime() <= Date.now()) return Dialog.alert(gt`Choose a future time.`);
              if (await pause(at.getTime())) close();
            }}
          />
          <Button label={gt`Cancel`} onPress={close} />
        </View>
      )}
    </>
  );
}

function Schedule({
  schedule,
  change,
}: {
  schedule: PingNotificationSchedule;
  change: (patch: Partial<PingNotificationSchedule>) => void;
}) {
  const gt = useGT();
  const [field, pick] = useState<"from" | "to" | "zone" | null>(null);
  const { days, from, to, timeZone } = schedule;
  return (
    <>
      <Text className="text-sm text-foreground-muted">{gt`Only notify me during these days and hours. Matching start and end times allow the whole day.`}</Text>
      <View className="flex-row flex-wrap gap-2">
        {[0, 1, 2, 3, 4, 5, 6].map((day) => {
          const selected = days.includes(day);
          const date = new Date(2024, 0, 7 + day);
          return (
            <Pressable
              key={day}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: selected }}
              accessibilityLabel={date.toLocaleDateString([], { weekday: "long" })}
              className={
                selected ? "rounded-xl bg-primary px-3 py-3" : "rounded-xl bg-subtle px-3 py-3"
              }
              onPress={() =>
                change({
                  days: selected
                    ? days.filter((n) => n !== day)
                    : [...days, day].sort((a, b) => a - b),
                })
              }
            >
              <Text className={selected ? "text-primary-foreground" : "text-foreground"}>
                {date.toLocaleDateString([], { weekday: "short" })}
              </Text>
            </Pressable>
          );
        })}
      </View>
      <View className="flex-row flex-wrap gap-2">
        <Button label={gt`From ${{ from }}`} onPress={() => pick("from")} />
        <Button label={gt`Until ${{ to }}`} onPress={() => pick("to")} />
      </View>
      <Button label={gt`Time zone · ${{ timeZone }}`} onPress={() => pick("zone")} />
      {field === "zone" ? (
        <Zone
          current={timeZone}
          choose={(zone) => {
            change({ timeZone: zone });
            pick(null);
          }}
          close={() => pick(null)}
        />
      ) : field ? (
        <Picker
          key={field}
          value={new Date("2024-01-07T" + schedule[field] + ":00")}
          mode="time"
          change={(value) =>
            change({
              [field]:
                String(value.getHours()).padStart(2, "0") +
                ":" +
                String(value.getMinutes()).padStart(2, "0"),
            })
          }
          close={() => pick(null)}
        />
      ) : null}
    </>
  );
}

function Zone({
  current,
  choose,
  close,
}: {
  current: string;
  choose: (zone: string) => void;
  close: () => void;
}) {
  const gt = useGT();
  const [query, set] = useState("");
  const [limit, more] = useState(12);
  const [zones] = useState(() => [
    ...new Set([here(), current, "UTC", ...(Intl.supportedValuesOf?.("timeZone") ?? [])]),
  ]);
  const matching = zones.filter((zone) =>
    zone
      .toLowerCase()
      .replaceAll("_", " ")
      .includes(query.trim().replaceAll("_", " ").toLowerCase()),
  );
  const submit = () => {
    try {
      choose(Intl.DateTimeFormat("en", { timeZone: query.trim() }).resolvedOptions().timeZone);
    } catch {
      Dialog.alert(gt`Choose a valid time zone.`);
    }
  };
  return (
    <>
      <AppTextInput
        placeholder={gt`Search time zones`}
        accessibilityLabel={gt`Search time zones`}
        autoCapitalize="none"
        autoCorrect={false}
        value={query}
        onChangeText={set}
        onSubmitEditing={submit}
      />
      {matching.slice(0, limit).map((zone) => (
        <Button key={zone} label={zone} size="compact" onPress={() => choose(zone)} />
      ))}
      {matching.length > limit ? (
        <Button label={gt`Show more`} onPress={() => more(limit + 12)} />
      ) : null}
      {query.trim() ? <Button label={gt`Use time zone`} onPress={submit} /> : null}
      <Button label={gt`Cancel`} onPress={close} />
    </>
  );
}
