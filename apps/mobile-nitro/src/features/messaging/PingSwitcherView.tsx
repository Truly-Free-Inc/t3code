import { useAtomValue } from "@effect/atom-react";
import {
  pingConversations,
  pingSwitcherPeople,
  rankPingTargets,
} from "@t3tools/client-runtime/state/ping-search";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { teamRelayFailure } from "@t3tools/client-runtime/state/team-relay";
import { messageAvatars } from "@t3tools/client-runtime/state/team-relay-messaging";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { TeamRelayChatOverview } from "@t3tools/contracts/teamRelayChat";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { useEffect, useState } from "react";
import { Text, TextInput, type TextInputRef, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { ListMessage } from "../forge/ForgeUI.tsx";
import { teamRelayEnvironment, useTruSphereCards } from "./messagingState.ts";
import { PingAvatar } from "./PingAvatar.tsx";

const recentTargetsAtom = Atom.family((_scope: string) =>
  Atom.make<ReadonlyArray<string>>([]).pipe(Atom.keepAlive),
);

/** Records a visited Ping conversation in this session's per-account recency list. */
export function rememberRecentPing(scope: string, key: string): void {
  appAtomRegistry.update(recentTargetsAtom(scope), (before) =>
    [key, ...before.filter((entry) => entry !== key)].slice(0, 20),
  );
}

/** Tracks the currently open conversation in the quick switcher's recent list. */
export function useRememberRecentPing(scope: string, key: string, enabled: boolean): void {
  useEffect(() => {
    if (enabled) rememberRecentPing(scope, key);
  }, [enabled, key, scope]);
}

function focusOnMount(input: TextInputRef | null) {
  input?.focus();
}

type SwitcherTarget =
  | {
      readonly _tag: "conversation";
      readonly key: string;
      readonly title: string;
      readonly subtitle: string;
      readonly kind: string;
    }
  | {
      readonly _tag: "person";
      readonly key: string;
      readonly pubkey: string;
      readonly title: string;
      readonly subtitle: string;
    };

/**
 * Ping quick switcher panel (opened with Cmd+Alt+K on iPad/hardware keyboards or from the inbox
 * menu when `pingFeatures.search` is on). Uses shared `rankPingTargets` for typo-tolerant ranking
 * and recent destinations.
 */
export function PingSwitcherView(props: {
  readonly environmentId: EnvironmentId;
  readonly scope: string;
  readonly overview: TeamRelayChatOverview;
  readonly onOpenConversation: (conversationKey: string) => void;
  readonly onSearchMessages: (initialQuery: string) => void;
  readonly onClose: () => void;
}) {
  const { environmentId, scope, overview, onOpenConversation, onSearchMessages, onClose } = props;
  const m = useMessages();
  const theme = useTheme();
  const recent = useAtomValue(recentTargetsAtom(scope));
  const cards = useTruSphereCards(environmentId, overview.people);
  const avatarOf = messageAvatars(overview.people, cards);

  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const conversationTargets: SwitcherTarget[] = pingConversations(overview).map((row) => ({
    _tag: "conversation",
    key: row.key,
    title: row.title,
    kind: row.kind,
    subtitle:
      row.kind === "public"
        ? m(msg("Channel"))
        : row.kind === "private"
          ? m(msg("Private channel"))
          : row.kind === "confidential"
            ? m(msg("Confidential"))
            : row.kind === "t3_thread"
              ? m(msg("Agent session"))
              : m(msg("Direct message")),
  }));

  const personTargets: SwitcherTarget[] = pingSwitcherPeople(overview).map((person) => ({
    _tag: "person",
    key: `p:${person.pubkey}`,
    pubkey: person.pubkey,
    title: person.displayName,
    subtitle: person.bot ? m(msg("Bot")) : m(msg("Start direct message")),
  }));

  const allTargets = [...conversationTargets, ...personTargets];
  const ranked = query.trim()
    ? rankPingTargets(allTargets, query, recent)
    : [
        ...recent.flatMap((recentKey) => {
          const match = allTargets.find((candidate) => candidate.key === recentKey);
          return match ? [match] : [];
        }),
        ...allTargets.filter((candidate) => !recent.includes(candidate.key)),
      ];

  const selectTarget = async (target: SwitcherTarget) => {
    if (busy) return;
    if (target._tag === "conversation") {
      rememberRecentPing(scope, target.key);
      onClose();
      onOpenConversation(target.key);
      return;
    }
    setBusy(true);
    setFailure(null);
    const result = await runAtomCommand(
      appAtomRegistry,
      teamRelayEnvironment.chatAction,
      { environmentId, input: { _tag: "startDm", people: [target.pubkey] } },
      { reportFailure: false },
    );
    setBusy(false);
    if (result._tag === "Success" && result.value.groupId) {
      const nextKey = `g:${result.value.groupId}`;
      rememberRecentPing(scope, nextKey);
      onClose();
      onOpenConversation(nextKey);
      return;
    }
    setFailure(
      result._tag === "Failure"
        ? (teamRelayFailure(squashAtomCommandFailure(result)) ??
            m(msg("Couldn't start direct message.")))
        : m(msg("Couldn't start direct message.")),
    );
  };

  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      <NavigationBar
        title={{ text: m(msg("Jump to conversation")) }}
        actions={{
          items: [{ id: "close", title: m(msg("Close")), systemImage: "xmark" }],
          onSelect: onClose,
        }}
      />
      <ScrollPage gap={12} paddingTop={12} paddingBottom={24} paddingHorizontal={16}>
        <TextInput
          ref={focusOnMount}
          placeholder={m(msg("Jump to a channel, DM or person…"))}
          onTextChanged={(ev) => setQuery(ev.text)}
          layout={{ minHeight: 40 }}
        />

        {failure ? (
          <Text fontSize={13} color={theme.danger} numberOfLines={0}>
            {failure}
          </Text>
        ) : null}

        {ranked.length === 0 ? (
          <ListMessage
            icon="magnifyingglass"
            title={m(msg("No matching conversations."))}
            detail=""
          />
        ) : (
          <GroupedSection>
            {ranked.slice(0, 30).map((target) => {
              const prefix =
                target._tag === "conversation"
                  ? target.kind === "public"
                    ? "# "
                    : target.kind === "private"
                      ? "🔒 "
                      : ""
                  : "";
              return (
                <Pressable
                  key={target.key}
                  disabled={busy}
                  onPress={() => void selectTarget(target)}
                  layout={{
                    flexDirection: "row",
                    alignItems: "center",
                    padding: 10,
                    gap: 10,
                  }}
                >
                  {target._tag === "person" ? (
                    <PingAvatar avatar={avatarOf(target.pubkey)} size={28} />
                  ) : null}
                  <View layout={{ flex: 1, gap: 2 }}>
                    <Text
                      fontSize={15}
                      fontWeight="semibold"
                      color={theme.foreground}
                      numberOfLines={1}
                    >
                      {`${prefix}${target.title}`}
                    </Text>
                    <Text fontSize={12} color={theme.muted} numberOfLines={1}>
                      {target.subtitle}
                    </Text>
                  </View>
                </Pressable>
              );
            })}
          </GroupedSection>
        )}

        {query.trim() ? (
          <Button
            compact
            label={m(msg`Search messages for “${{ query: query.trim() }}”`)}
            onPress={() => {
              onClose();
              onSearchMessages(query.trim());
            }}
          />
        ) : null}
      </ScrollPage>
    </View>
  );
}
