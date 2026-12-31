import { useAtomValue } from "@effect/atom-react";
import { isPingRowUnread } from "@t3tools/client-runtime/state/ping-sidebar";
import { pingInbox } from "@t3tools/client-runtime/state/team-relay-messaging";
import { phoneInboxRows } from "@t3tools/client-runtime/state/ping-mobile-sidebar";
import { usePingSidebar } from "./usePingSidebar";
import { AppText as Text } from "../../components/ui/AppText";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import { Button } from "../../components/ui/Button";
import { useState } from "react";
import { PingFindSheet } from "./PingFindSheet";
import { PingDrafts } from "./PingDrafts";
import { PingLater } from "./PingLater";
import { usePingMessages } from "./usePingMessages";
import { nextPingRow, type PingSidebarItem } from "@t3tools/client-runtime/state/ping-sidebar";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { TeamRelayChatOverview } from "@t3tools/contracts/teamRelayChat";
import type { TeamRelayLiveState } from "@t3tools/client-runtime/state/team-relay";
import { StackActions, useIsFocused, useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { Platform, TextInput, View } from "react-native";
import { Sheet } from "../../components/ui/Sheet";
import {
  useHardwareKeyboardCommand,
  type HardwareKeyboardCommand,
} from "../keyboard/hardwareKeyboardCommands";
import { teamRelayEnvironment, usePingFeatures } from "./messagingState";
import { PingFiles, useFileMessage } from "./PingFiles";
import { PingInbox } from "./PingInbox";

export type ViewName =
  | "search"
  | "switcher"
  | "unread"
  | "activity"
  | "threads"
  | "files"
  | "mentions"
  | "later"
  | "drafts";
type Sections = ReadonlyArray<{ rows: readonly PingSidebarItem[] }>;

// Ping also accepts the existing workspace shortcuts when its screens have focus.
export function usePingKeys(
  environmentId: EnvironmentId,
  blocked: boolean,
  current: string | null,
  sections: () => Sections,
  view: (name: ViewName) => void,
) {
  const navigation = useNavigation();
  const focused = useIsFocused();
  const on = usePingFeatures(environmentId);
  const bindings: HardwareKeyboardCommand[] = [];
  const active = Platform.OS === "ios" && Platform.isPad && focused && !blocked;
  const canFind = useAtomValue(teamRelayEnvironment.chatAction.permissionAtom(environmentId));
  if (active && canFind && on("search")) bindings.push("pingSwitcher");
  if (active && on("shortcuts")) {
    bindings.push("pingUnreads", "palettePrevious", "paletteNext", "cycleHost");
    if (on("files")) bindings.push("files");
    if (on("threads")) bindings.push("terminal", "pingThreads");
    if (on("activity")) bindings.push("review", "pingActivity");
  }
  useHardwareKeyboardCommand(bindings, (key) => {
    if (TextInput.State.currentlyFocusedInput()) return false;
    if (key === "pingSwitcher") return view("switcher");
    if (key === "pingUnreads") return view("unread");
    if (key === "files") return view("files");
    if (key === "review" || key === "pingActivity") return view("activity");
    if (key === "terminal" || key === "pingThreads") return view("threads");
    const row = nextPingRow(
      sections(),
      current,
      key === "palettePrevious" ? -1 : 1,
      key === "cycleHost",
    );
    if (!row) return false;
    const params = { environmentId, conversationKey: row.key };
    if (current) navigation.dispatch(StackActions.replace("MessagingConversation", params));
    else navigation.navigate("MessagingConversation", params);
    return true;
  });
}

export function PingViewSheet({
  environmentId,
  overview,
  live,
  groupId,
  query,
  view,
  close,
}: {
  environmentId: EnvironmentId;
  overview: TeamRelayChatOverview;
  live: TeamRelayLiveState | null;
  view: ViewName;
  groupId: string | null;
  query: string;
  close: () => void;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const on = usePingFeatures(environmentId);
  const open = (conversationKey: string, thread?: string) => {
    close();
    navigation.dispatch(
      StackActions.push("MessagingConversation", {
        environmentId,
        conversationKey,
        ...(thread ? { thread } : {}),
      }),
    );
  };
  const openFile = useFileMessage(environmentId, open);
  const id = view === "mentions" ? "activity" : view;
  const messages = usePingMessages(environmentId, overview);
  if (id === "unread")
    return on("shortcuts") ? (
      <Sheet open fullHeight title={gt`Unreads`} onClose={close}>
        <Unread environmentId={environmentId} overview={overview} live={live} open={open} />
      </Sheet>
    ) : null;
  if (id === "search" || id === "switcher")
    return (
      <PingFindSheet
        environmentId={environmentId}
        overview={overview}
        live={live}
        start={id}
        groupId={groupId}
        initialQuery={query}
        close={close}
      />
    );
  if (!on(id) && !(id === "drafts" && messages.scheduled)) return null;
  return (
    <Sheet
      fullHeight
      open
      title={
        id === "later"
          ? gt`Later`
          : id === "drafts"
            ? gt`Drafts & sent`
            : id === "files"
              ? gt`Files`
              : id === "threads"
                ? gt`Threads`
                : gt`Activity`
      }
      onClose={close}
    >
      <View className="flex-1 pt-14">
        {id === "later" ? (
          <PingLater messages={messages} overview={overview} open={open} source={openFile} />
        ) : id === "drafts" ? (
          <PingDrafts
            environmentId={environmentId}
            messages={messages}
            overview={overview}
            open={open}
            source={openFile}
          />
        ) : id === "files" ? (
          <PingFiles
            environmentId={environmentId}
            overview={overview}
            live={live}
            open={openFile}
          />
        ) : (
          <PingInbox
            environmentId={environmentId}
            overview={overview}
            open={open}
            view={id}
            initialFilter={view === "mentions" ? "mentions" : "all"}
          />
        )}
      </View>
    </Sheet>
  );
}

function Unread({
  environmentId,
  overview,
  live,
  open,
}: {
  environmentId: EnvironmentId;
  overview: TeamRelayChatOverview;
  live: TeamRelayLiveState | null;
  open: (key: string) => void;
}) {
  const gt = useGT();
  const { prefs, synced } = usePingSidebar(environmentId, overview);
  const [now] = useState(() => Date.now());
  const [limit, more] = useState(40);
  const rows = pingInbox(overview, live, now, prefs, "", gt`You`, gt`Attachment`).flatMap(
    (s) => s.rows,
  );
  const list = (synced ? phoneInboxRows(overview, rows, live?.pings, null) : rows).filter(
    (row) => row.joined && !row.archived && isPingRowUnread(row),
  );
  return (
    <SheetScrollView contentContainerClassName="gap-2 px-5">
      {!list.length ? <Text>{gt`No unread conversations.`}</Text> : null}
      {list.slice(0, limit).map((row) => (
        <Button key={row.key} label={row.title} onPress={() => open(row.key)} />
      ))}
      {list.length > limit ? (
        <Button label={gt`Show more`} onPress={() => more(limit + 40)} />
      ) : null}
    </SheetScrollView>
  );
}
