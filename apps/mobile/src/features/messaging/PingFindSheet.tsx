import { useAtomValue, useAtomSet } from "@effect/atom-react";
import { StackActions, useFocusEffect, useNavigation } from "@react-navigation/native";
import { matchingPeople, pingDirectory } from "@t3tools/client-runtime/state/ping-directory";
import {
  parsePingSearch,
  pingConversations,
  pingSearchChoices,
  pingSwitcherPeople,
  rankPingTargets,
} from "@t3tools/client-runtime/state/ping-search";
import { pingScope } from "@t3tools/client-runtime/state/ping-sidebar";
import type { TeamRelayLiveState } from "@t3tools/client-runtime/state/team-relay";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { TeamRelayChatOverview } from "@t3tools/contracts/teamRelayChat";
import * as Atom from "effect/reactivity/Atom";
import { useGT } from "gt-react-native";
import { useCallback, useState } from "react";
import { ActivityIndicator, Pressable, View } from "react-native";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Menu } from "../../components/ui/Menu";
import { Sheet } from "../../components/ui/Sheet";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  chatFailure,
  teamRelayEnvironment as relay,
  usePingFeatures,
  useTruSphereCards,
} from "./messagingState";
import { PingFiles, useFileMessage } from "./PingFiles";
import { PingSearch, initialSearch } from "./PingSearch";

export type FindView = "search" | "directory" | "switcher";
export type FindProps = {
  environmentId: EnvironmentId;
  overview: TeamRelayChatOverview;
  live: TeamRelayLiveState | null;
  start: FindView;
  initialQuery?: string;
  groupId?: string | null;
  close: () => void;
};
const recent = Atom.family((_scope: string) =>
  Atom.make<readonly string[]>([]).pipe(Atom.keepAlive),
);
export function useRecentPing(scope: string, key: string, enabled: boolean) {
  const remember = useAtomSet(recent(scope));
  useFocusEffect(
    useCallback(() => {
      if (enabled) remember((before) => [key, ...before.filter((k) => k !== key)].slice(0, 20));
    }, [enabled, key, remember]),
  );
}

export function PingFindSheet(props: FindProps) {
  const { environmentId, overview, live, start, close } = props;
  const gt = useGT();
  const on = usePingFeatures(environmentId);
  const allowed = useAtomValue(relay.chatAction.permissionAtom(environmentId));
  const navigation = useNavigation();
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
  const [text, set] = useState(() => initialSearch(props));
  const [selected, select] = useState<"messages" | "files" | "people" | "switcher">(
    start === "directory" ? "people" : start === "switcher" ? "switcher" : "messages",
  );
  const [plain, setPlain] = useState("");
  const tab = selected === "files" && !on("files") ? "messages" : selected;
  if (!allowed || !on(start === "directory" ? "directory" : "search")) return null;
  const labels = { messages: gt`Messages`, files: gt`Files`, people: gt`People` };
  const title =
    start === "directory"
      ? gt`People directory`
      : tab === "switcher"
        ? gt`Quick switcher`
        : gt`Search Ping`;
  return (
    <Sheet fullHeight open title={title} onClose={close}>
      <View className="flex-1 gap-2 pt-14">
        {start !== "directory" && tab !== "switcher" ? (
          <View className="flex-row flex-wrap gap-2 px-4">
            {(["messages", "files", "people"] as const).map((id) =>
              id === "files" && !on("files") ? null : (
                <Button
                  key={id}
                  size="compact"
                  label={labels[id]}
                  tone={tab === id ? "primary" : "secondary"}
                  onPress={() => {
                    if (tab === "messages")
                      setPlain(parsePingSearch(text, pingSearchChoices(overview)).query);
                    select(id);
                  }}
                />
              ),
            )}
          </View>
        ) : null}
        {tab === "messages" ? (
          <PingSearch
            environmentId={environmentId}
            overview={overview}
            text={text}
            set={set}
            open={open}
          />
        ) : tab === "files" ? (
          <PingFiles
            environmentId={environmentId}
            overview={overview}
            live={live}
            open={openFile}
            search={{ value: plain, set: setPlain }}
          />
        ) : (
          <Targets
            environmentId={environmentId}
            overview={overview}
            open={open}
            query={plain}
            set={setPlain}
            filters={start === "directory"}
            switcher={tab === "switcher"}
            search={() => {
              set(plain);
              select("messages");
            }}
          />
        )}
      </View>
    </Sheet>
  );
}

function Targets({
  environmentId,
  overview,
  open,
  query,
  set,
  filters,
  switcher,
  search,
}: Pick<FindProps, "environmentId" | "overview"> & {
  open: (key: string) => void;
  query: string;
  set: (text: string) => void;
  filters: boolean;
  switcher: boolean;
  search: () => void;
}) {
  const gt = useGT();
  const cards = useTruSphereCards(environmentId, switcher ? undefined : overview.people);
  const directory = pingDirectory(overview, cards);
  const [department, chooseDepartment] = useState("");
  const [title, chooseTitle] = useState("");
  const [person, choose] = useState<string | null>(null);
  const [limit, more] = useState(40);
  const [busy, wait] = useState(false);
  const [failure, fail] = useState<string | null>(null);
  const act = useAtomCommand(relay.chatAction, { reportFailure: false });
  const profile = useEnvironmentQuery(
    person ? relay.personProfile({ environmentId, input: { pubkey: person } }) : null,
  );
  const card = profile.data?.profile ?? cards?.find((c) => c.pubkey === person);
  const history = useAtomValue(recent(pingScope(environmentId, overview.me)));
  const matches = matchingPeople(directory, query, department, title);
  const choices = switcher
    ? rankPingTargets(
        [
          ...pingConversations(overview).map((r) => ({
            key: r.key,
            title: r.title,
            person: false,
          })),
          ...pingSwitcherPeople(overview).map((p) => ({
            key: p.pubkey,
            title: p.displayName,
            person: true,
          })),
        ],
        query,
        history,
      )
    : [];
  const dm = async (pubkey: string) => {
    if (busy) return;
    wait(true);
    fail(null);
    const result = await act({ environmentId, input: { _tag: "startDm", people: [pubkey] } });
    wait(false);
    if (result._tag === "Success" && result.value.groupId) open("g:" + result.value.groupId);
    else
      fail(
        chatFailure(result, gt`Couldn’t start the conversation.`) ??
          gt`Couldn’t start the conversation.`,
      );
  };
  const count = switcher ? choices.length : matches.length;
  const selected = directory.people.find((p) => p.pubkey === person);
  const label = switcher
    ? gt`Jump to a conversation or person`
    : gt`Search by name, department or title`;
  return (
    <SheetScrollView
      key={person ?? "list"}
      keyboardShouldPersistTaps="handled"
      contentContainerClassName="gap-3 px-4"
    >
      {failure ? <Text className="text-danger-foreground">{failure}</Text> : null}
      {selected ? (
        <View className="gap-3">
          <Button
            label={gt`Back to people`}
            tone="text"
            onPress={() => {
              choose(null);
              fail(null);
            }}
          />
          <Text className="font-t3-bold text-xl">{selected.name}</Text>
          <Text>{[selected.title, selected.department].filter(Boolean).join(" · ")}</Text>
          {profile.isPending ? <ActivityIndicator /> : null}
          {profile.error ? <Text className="text-danger-foreground">{profile.error}</Text> : null}
          {card ? (
            <Text selectable>
              {[
                card.pronouns,
                card.aboutMe,
                card.location,
                card.timeZone,
                card.email,
                card.workPhone,
                card.mobilePhone,
                card.manager ? gt`Manager · ${{ name: card.manager.name }}` : null,
              ]
                .filter(Boolean)
                .join("\n")}
            </Text>
          ) : !profile.isPending ? (
            <Text>{gt`No shared profile details.`}</Text>
          ) : null}
          {selected.pubkey !== overview.me ? (
            <Button label={gt`Message`} loading={busy} onPress={() => void dm(selected.pubkey)} />
          ) : null}
        </View>
      ) : (
        <>
          <AppTextInput
            autoFocus={switcher}
            value={query}
            autoCapitalize="none"
            autoCorrect={false}
            accessibilityLabel={label}
            placeholder={label}
            onChangeText={(value) => {
              set(value);
              more(40);
            }}
            onSubmitEditing={() => {
              const first = choices[0];
              if (first?.person) void dm(first.key);
              else if (first) open(first.key);
            }}
          />
          {filters ? (
            <View className="flex-row flex-wrap gap-2">
              {[
                {
                  label: gt`All departments`,
                  items: directory.departments,
                  value: department,
                  update: chooseDepartment,
                },
                {
                  label: gt`All titles`,
                  items: directory.titles,
                  value: title,
                  update: chooseTitle,
                },
              ].map((f) => (
                <Menu
                  key={f.label}
                  actions={[f.label, ...f.items].map((title, i) => ({ id: String(i), title }))}
                  onPressAction={({ nativeEvent }) =>
                    f.update(f.items[Number(nativeEvent.event) - 1] ?? "")
                  }
                >
                  <Pressable accessibilityRole="button" className="rounded-xl bg-subtle px-3 py-3">
                    <Text>{(f.value || f.label) + "  ⌄"}</Text>
                  </Pressable>
                </Menu>
              ))}
              {!cards ? (
                <Text className="text-xs text-foreground-muted">{gt`Department and title filters use shared TruSphere profiles.`}</Text>
              ) : null}
            </View>
          ) : null}
          {switcher ? (
            <Button size="compact" tone="text" label={gt`Search messages`} onPress={search} />
          ) : null}
          {!count ? (
            <Text>
              {switcher ? gt`No matching conversations or people.` : gt`No matching people.`}
            </Text>
          ) : null}
          {switcher
            ? choices.slice(0, limit).map((row) => (
                <Pressable
                  accessibilityRole="button"
                  key={row.key}
                  className="border-b border-border-subtle py-3"
                  disabled={busy}
                  onPress={() => (row.person ? void dm(row.key) : open(row.key))}
                >
                  <Text className="font-t3-medium text-primary-text">{row.title}</Text>
                  {row.person ? (
                    <Text className="text-xs text-foreground-muted">{gt`Start a direct message`}</Text>
                  ) : null}
                </Pressable>
              ))
            : matches.slice(0, limit).map((row) => (
                <View
                  className="flex-row items-center gap-2 border-b border-border-subtle py-2"
                  key={row.pubkey}
                >
                  <Pressable
                    className="flex-1 py-2"
                    accessibilityRole="button"
                    onPress={() => {
                      choose(row.pubkey);
                      fail(null);
                    }}
                  >
                    <Text className="font-t3-medium text-primary-text">{row.name}</Text>
                    {row.title || row.department ? (
                      <Text className="text-xs text-foreground-muted">
                        {[row.title, row.department].filter(Boolean).join(" · ")}
                      </Text>
                    ) : null}
                  </Pressable>
                  {row.pubkey !== overview.me ? (
                    <Button
                      size="compact"
                      label={gt`Message`}
                      disabled={busy}
                      onPress={() => void dm(row.pubkey)}
                    />
                  ) : null}
                </View>
              ))}
          {count > limit ? <Button label={gt`Show more`} onPress={() => more(limit + 40)} /> : null}
        </>
      )}
    </SheetScrollView>
  );
}
