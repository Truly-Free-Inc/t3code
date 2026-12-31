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
import { usePingFeatures } from "./messagingState";
import { PingFiles, useFileMessage } from "./PingFiles";
import { PingInbox } from "./PingInbox";

export type ViewName =
  | "search"
  | "activity"
  | "threads"
  | "files"
  | "mentions"
  | "later"
  | "drafts";
type Sections = ReadonlyArray<{ rows: readonly PingSidebarItem[] }>;

// The native registry exposes physical shortcuts under their existing workspace command names.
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
  if (Platform.OS === "ios" && Platform.isPad && focused && !blocked && on("shortcuts")) {
    bindings.push("palettePrevious", "paletteNext", "cycleHost");
    if (on("files")) bindings.push("files");
    if (on("threads")) bindings.push("terminal");
    if (on("activity")) bindings.push("review");
  }
  useHardwareKeyboardCommand(bindings, (key) => {
    if (TextInput.State.currentlyFocusedInput()) return false;
    if (key === "files") return view("files");
    if (key === "review") return view("activity");
    if (key === "terminal") return view("threads");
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
  if (id === "search")
    return (
      <PingFindSheet
        environmentId={environmentId}
        overview={overview}
        live={live}
        start="search"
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
