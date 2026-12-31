import { useAtomValue } from "@effect/atom-react";
import { matchingPeople, pingDirectory } from "@t3tools/client-runtime/state/ping-directory";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  teamRelayFailure,
  type TeamRelayLiveState,
} from "@t3tools/client-runtime/state/team-relay";
import { displayName, messageAvatars } from "@t3tools/client-runtime/state/team-relay-messaging";
import { personPresence } from "@t3tools/client-runtime/state/team-relay-presence";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { TeamRelayChatOverview } from "@t3tools/contracts/teamRelayChat";
import type { TeamRelayPersonCard } from "@t3tools/contracts/teamRelayPeople";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { useState } from "react";
import { Text, TextInput, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { useSecondClock } from "../../lib/useSecondClock.ts";
import { openUrl } from "../../platform/native.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { MenuOverlay } from "../../ui/MenuButton.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { ListMessage } from "../forge/ForgeUI.tsx";
import { teamRelayEnvironment, useTruSphereCardsState } from "./messagingState.ts";
import { PingAvatar } from "./PingAvatar.tsx";

/**
 * Reusable people list for both the standalone People directory (`pingFeatures.directory`)
 * and the People tab inside Search Ping (`pingFeatures.search`).
 */
export function PingDirectoryPeopleList(props: {
  readonly environmentId: EnvironmentId;
  readonly overview: TeamRelayChatOverview;
  readonly live: TeamRelayLiveState | null;
  readonly query: string;
  readonly showFilters: boolean;
  readonly onOpenConversation: (conversationKey: string) => void;
}) {
  const { environmentId, overview, live, query, showFilters, onOpenConversation } = props;
  const m = useMessages();
  const theme = useTheme();
  const { cards, pending, unavailable } = useTruSphereCardsState(environmentId, overview.people);
  const directory = pingDirectory(overview, cards);
  const avatarOf = messageAvatars(overview.people, cards);

  const [department, setDepartment] = useState("");
  const [title, setTitle] = useState("");
  const [count, setCount] = useState(50);
  const [selectedPubkey, setSelectedPubkey] = useState<string | null>(null);
  const [dmBusy, setDmBusy] = useState(false);
  const [dmError, setDmError] = useState<string | null>(null);

  const startDm = async (pubkey: string) => {
    if (dmBusy) return;
    setDmBusy(true);
    setDmError(null);
    const result = await runAtomCommand(
      appAtomRegistry,
      teamRelayEnvironment.chatAction,
      { environmentId, input: { _tag: "startDm", people: [pubkey] } },
      { reportFailure: false },
    );
    setDmBusy(false);
    if (result._tag === "Success" && result.value.groupId) {
      onOpenConversation(`g:${result.value.groupId}`);
      return;
    }
    setDmError(
      result._tag === "Failure"
        ? (teamRelayFailure(squashAtomCommandFailure(result)) ??
            m(msg("Couldn't start direct message.")))
        : m(msg("Couldn't start direct message.")),
    );
  };

  if (selectedPubkey !== null) {
    return (
      <PingPersonProfileCard
        environmentId={environmentId}
        pubkey={selectedPubkey}
        overview={overview}
        live={live}
        card={cards?.find((candidate) => candidate.pubkey === selectedPubkey)}
        dmBusy={dmBusy}
        dmError={dmError}
        onMessage={() => void startDm(selectedPubkey)}
        onBack={() => {
          setSelectedPubkey(null);
          setDmError(null);
        }}
      />
    );
  }

  const matches = matchingPeople(directory, query, department, title);

  return (
    <View layout={{ gap: 10 }}>
      {showFilters ? (
        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <View
            layout={{ paddingHorizontal: 10, paddingVertical: 6 }}
            style={{ background: theme.subtle, cornerRadius: 12 }}
          >
            <Text fontSize={13} color={theme.foreground}>
              {`${department || m(msg("All departments"))} ▾`}
            </Text>
            <MenuOverlay
              accessibilityTitle={m(msg("All departments"))}
              items={[
                { id: "", title: m(msg("All departments")), group: "", on: department === "" },
                ...directory.departments.map((option) => ({
                  id: option,
                  title: option,
                  group: "",
                  on: department === option,
                })),
              ]}
              onSelect={(id) => {
                setDepartment(id);
                setCount(50);
              }}
            />
          </View>
          <View
            layout={{ paddingHorizontal: 10, paddingVertical: 6 }}
            style={{ background: theme.subtle, cornerRadius: 12 }}
          >
            <Text fontSize={13} color={theme.foreground}>
              {`${title || m(msg("All titles"))} ▾`}
            </Text>
            <MenuOverlay
              accessibilityTitle={m(msg("All titles"))}
              items={[
                { id: "", title: m(msg("All titles")), group: "", on: title === "" },
                ...directory.titles.map((option) => ({
                  id: option,
                  title: option,
                  group: "",
                  on: title === option,
                })),
              ]}
              onSelect={(id) => {
                setTitle(id);
                setCount(50);
              }}
            />
          </View>
        </View>
      ) : null}

      {showFilters && !pending && unavailable ? (
        <Text fontSize={13} color={theme.muted} numberOfLines={0}>
          {m(msg("TruSphere profiles are unavailable. Showing Ping names only."))}
        </Text>
      ) : null}

      {dmError ? (
        <Text fontSize={13} color={theme.danger} numberOfLines={0}>
          {dmError}
        </Text>
      ) : null}

      {matches.length === 0 ? (
        <ListMessage icon="person.2" title={m(msg("No matching people."))} detail="" />
      ) : (
        <GroupedSection>
          {matches.slice(0, count).map((person) => {
            const meta = [person.title, person.department].filter(Boolean).join(" · ");
            return (
              <View
                key={person.pubkey}
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  padding: 10,
                  gap: 10,
                }}
              >
                <Pressable
                  onPress={() => setSelectedPubkey(person.pubkey)}
                  layout={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 10 }}
                >
                  <PingAvatar avatar={avatarOf(person.pubkey)} size={34} />
                  <View layout={{ flex: 1, gap: 2 }}>
                    <Text
                      fontSize={15}
                      fontWeight="semibold"
                      color={theme.foreground}
                      numberOfLines={1}
                    >
                      {person.name}
                    </Text>
                    {meta ? (
                      <Text fontSize={12} color={theme.muted} numberOfLines={1}>
                        {meta}
                      </Text>
                    ) : null}
                  </View>
                </Pressable>
                {person.pubkey !== overview.me ? (
                  <Button
                    compact
                    label={m(msg("Message"))}
                    disabled={dmBusy}
                    onPress={() => void startDm(person.pubkey)}
                  />
                ) : null}
              </View>
            );
          })}
        </GroupedSection>
      )}

      {matches.length > count ? (
        <Button
          compact
          label={m(msg("Show more people"))}
          onPress={() => setCount((current) => current + 50)}
        />
      ) : null}
    </View>
  );
}

/** Standalone People directory view in the Ping inbox (flag `directory`). */
export function PingDirectoryView(props: {
  readonly environmentId: EnvironmentId;
  readonly overview: TeamRelayChatOverview;
  readonly live: TeamRelayLiveState | null;
  readonly onOpenConversation: (conversationKey: string) => void;
}) {
  const { environmentId, overview, live, onOpenConversation } = props;
  const m = useMessages();
  const theme = useTheme();
  const allowed = useAtomValue(teamRelayEnvironment.chatAction.permissionAtom(environmentId));
  const [query, setQuery] = useState("");

  if (!allowed) {
    return (
      <ListMessage
        icon="person.2"
        title={m(msg("You don't have access to this directory."))}
        detail=""
      />
    );
  }

  return (
    <View layout={{ gap: 12 }}>
      <Text fontSize={13} color={theme.muted} numberOfLines={0}>
        {m(
          msg(
            "People visible to you in Ping. Department and title come from shared TruSphere profiles.",
          ),
        )}
      </Text>
      <TextInput
        placeholder={m(msg("Search by name, department or title"))}
        onTextChanged={(ev) => setQuery(ev.text)}
        layout={{ minHeight: 38 }}
      />
      <PingDirectoryPeopleList
        environmentId={environmentId}
        overview={overview}
        live={live}
        query={query}
        showFilters
        onOpenConversation={onOpenConversation}
      />
    </View>
  );
}

function PingPersonProfileCard(props: {
  readonly environmentId: EnvironmentId;
  readonly pubkey: string;
  readonly overview: TeamRelayChatOverview;
  readonly live: TeamRelayLiveState | null;
  readonly card: TeamRelayPersonCard | undefined;
  readonly dmBusy: boolean;
  readonly dmError: string | null;
  readonly onMessage: () => void;
  readonly onBack: () => void;
}) {
  const { environmentId, pubkey, overview, live, card, dmBusy, dmError, onMessage, onBack } = props;
  const m = useMessages();
  const theme = useTheme();
  const now = useSecondClock(true, (ms) => Math.floor(ms / 30_000) * 30_000);
  const profileResult = useAtomValue(
    teamRelayEnvironment.personProfile({ environmentId, input: { pubkey } }),
  );
  const fullProfile = AsyncResult.getOrElse(profileResult, () => null)?.profile ?? null;
  const info = fullProfile ?? card ?? null;
  const avatarOf = messageAvatars(overview.people, info ? [info] : undefined);
  const status = personPresence(pubkey, overview.people, live?.presence, now);
  const name = info?.preferredName || info?.name || displayName(pubkey, overview.people);
  const roleLine = [info?.title, info?.department?.name].filter(Boolean).join(" · ");
  const customStatus = info?.status
    ? [info.status.emoji, info.status.text].filter(Boolean).join(" ")
    : "";

  return (
    <View layout={{ gap: 12 }}>
      <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Button compact label={m(msg("Back"))} onPress={onBack} />
        {pubkey !== overview.me ? (
          <Button
            compact
            tone="primary"
            label={m(msg("Message"))}
            disabled={dmBusy}
            onPress={onMessage}
          />
        ) : null}
      </View>

      {dmError ? (
        <Text fontSize={13} color={theme.danger} numberOfLines={0}>
          {dmError}
        </Text>
      ) : null}

      <View
        layout={{ gap: 10, padding: 14 }}
        style={{ background: theme.groupedCard, cornerRadius: 12 }}
      >
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
          <PingAvatar avatar={avatarOf(pubkey)} size={52} />
          <View layout={{ flex: 1, gap: 2 }}>
            <Text fontSize={17} fontWeight="semibold" color={theme.foreground}>
              {name}
            </Text>
            {info?.pronouns ? (
              <Text fontSize={12} color={theme.muted}>
                {info.pronouns}
              </Text>
            ) : null}
            {roleLine ? (
              <Text fontSize={13} color={theme.secondary} numberOfLines={2}>
                {roleLine}
              </Text>
            ) : null}
            <Text fontSize={12} color={theme.muted}>
              {status === "online"
                ? m(msg("Online"))
                : status === "away"
                  ? m(msg("Away"))
                  : status === "dnd"
                    ? m(msg("Do Not Disturb"))
                    : m(msg("Offline"))}
            </Text>
          </View>
        </View>

        {customStatus ? (
          <Text fontSize={14} color={theme.foreground} numberOfLines={2}>
            {customStatus}
          </Text>
        ) : null}
        {info?.aboutMe ? (
          <Text fontSize={14} color={theme.secondary} numberOfLines={0}>
            {info.aboutMe}
          </Text>
        ) : null}
        {info?.email ? (
          <Pressable onPress={() => openUrl(`mailto:${info.email}`)}>
            <Text fontSize={14} color={theme.primary}>
              {info.email}
            </Text>
          </Pressable>
        ) : null}
        {info?.location ? (
          <Text fontSize={13} color={theme.muted}>
            {info.location}
          </Text>
        ) : null}
        {info?.timeZone ? (
          <Text fontSize={13} color={theme.muted}>
            {info.timeZone}
          </Text>
        ) : null}
        {info?.manager?.name ? (
          <Text fontSize={13} color={theme.muted}>
            {m(msg`Reports to ${{ name: info.manager.name }}`)}
          </Text>
        ) : null}
      </View>
    </View>
  );
}
