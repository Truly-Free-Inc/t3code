import { useAtom, useAtomValue } from "@effect/atom-react";
import { isPingFeatureOn } from "@t3tools/client-runtime/ping-features";
import {
  pingSummaryKey,
  pingSummaryModel,
  pingUnreadAfter,
} from "@t3tools/client-runtime/state/ping-content";
import { inboxPeople } from "@t3tools/client-runtime/state/ping-inbox";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { teamRelayFailure } from "@t3tools/client-runtime/state/team-relay";
import {
  displayName,
  type MessagingTimelineItem,
} from "@t3tools/client-runtime/state/team-relay-messaging";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { PingSummaryRange } from "@t3tools/contracts/pingContent";
import type {
  TeamRelayChatOverview,
  TeamRelayConversation,
  TeamRelayReadCursor,
} from "@t3tools/contracts/teamRelayChat";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { useEffect, useRef, useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";
import { useTheme } from "../../ui/theme.ts";
import { teamRelayEnvironment } from "./messagingState.ts";
import { usePingServerConfig } from "./pingSidebarStorage.ts";

const DISABLED_ATOM = Atom.make(false);
const DAYS = [1, 3, 7, 30] as const;
type SummaryChoice = "unread" | (typeof DAYS)[number];

/** Whether Summarize is offered for this conversation (flag on, not confidential, permitted). */
export function useNitroPingSummaries(
  environmentId: EnvironmentId,
  conversation: TeamRelayConversation,
): boolean {
  const config = usePingServerConfig(environmentId);
  const enabled = conversation._tag === "group" && isPingFeatureOn(config, "summaries");
  const allowed = useAtomValue(
    enabled ? teamRelayEnvironment.summarizePing.permissionAtom(environmentId) : DISABLED_ATOM,
  );
  return enabled && allowed;
}

/**
 * Private AI summary panel for a Ping conversation or thread.
 * Names the exact provider and model before anything is sent, sends `modelSelection`, renders
 * plain-text points with tappable message citations, and cancels if closed/unmounted.
 */
export function PingSummaryPanel(props: {
  readonly environmentId: EnvironmentId;
  readonly overview: TeamRelayChatOverview;
  readonly conversation: TeamRelayConversation;
  readonly threadRootId: string | null;
  readonly title: string;
  readonly items: ReadonlyArray<MessagingTimelineItem>;
  readonly openedAt: TeamRelayReadCursor | undefined;
  readonly onOpenMessage: (eventId: string) => void;
  readonly onClose: () => void;
}) {
  const {
    environmentId,
    overview,
    conversation,
    threadRootId,
    title,
    items,
    openedAt,
    onOpenMessage,
    onClose,
  } = props;
  const m = useMessages();
  const theme = useTheme();
  const config = usePingServerConfig(environmentId);
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const [summary, setSummary] = useAtom(
    teamRelayEnvironment.pingSummary(
      pingSummaryKey(environmentId, overview.me, conversation, threadRootId),
    ),
  );

  const [unreadAfter] = useState(() =>
    pingUnreadAfter({
      messages: items.flatMap((item) => (item.kind === "message" ? [item.message] : [])),
      cursor: openedAt,
      mine: inboxPeople(overview).mine,
      threadRootId,
    }),
  );
  const [choice, setChoice] = useState<SummaryChoice>(unreadAfter === null ? 7 : "unread");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);

  const chosen = config?.settings.textGenerationModelSelection;
  const nameOf = (selection: ModelSelection) =>
    pingSummaryModel(selection, providers ?? [], config?.settings.textGenerators, m);
  const model = chosen ? nameOf(chosen) : null;

  useEffect(() => () => request.current?.abort(), []);

  const summarize = async () => {
    if (!chosen || busy) return;
    const range: PingSummaryRange =
      choice === "unread"
        ? { _tag: "unread", after: unreadAfter ?? 0 }
        : { _tag: "days", days: choice };
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setFailure(null);
    const result = await runAtomCommand(
      appAtomRegistry,
      teamRelayEnvironment.summarizePing,
      {
        environmentId,
        input: {
          conversation,
          range,
          modelSelection: chosen,
          ...(threadRootId === null ? {} : { threadRootId }),
        },
      },
      { reportFailure: false, signal: controller.signal },
    );
    if (controller.signal.aborted) return;
    setBusy(false);
    if (result._tag === "Success") {
      setSummary(result.value);
    } else {
      setFailure(
        teamRelayFailure(squashAtomCommandFailure(result)) ?? m(msg("The request failed.")),
      );
    }
  };

  const rangeOptions: ReadonlyArray<{ readonly value: SummaryChoice; readonly label: string }> = [
    ...(unreadAfter === null ? [] : [{ value: "unread" as const, label: m(msg("Unread")) }]),
    { value: 1, label: m(msg("1d")) },
    { value: 3, label: m(msg("3d")) },
    { value: 7, label: m(msg("7d")) },
    { value: 30, label: m(msg("30d")) },
  ];

  const writtenBy = summary?.modelSelection ? nameOf(summary.modelSelection) : null;

  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      <NavigationBar
        title={{
          text:
            threadRootId === null
              ? m(msg`Summarize ${{ conversation: title }}`)
              : m(msg`Summarize thread`),
        }}
        actions={{
          items: [{ id: "close", title: m(msg("Close")), systemImage: "xmark" }],
          onSelect: () => {
            request.current?.abort();
            onClose();
          },
        }}
      />
      <ScrollPage gap={14} paddingTop={12} paddingBottom={24} paddingHorizontal={16}>
        <Text fontSize={13} color={theme.muted} numberOfLines={0}>
          {model
            ? m(
                msg`The messages are sent to ${{ provider: model.provider }}, where ${{ model: model.model }} writes the summary. Only you see it, and it isn't posted.`,
              )
            : m(
                msg(
                  "The messages are sent to the provider that writes text on this computer. Only you see the summary, and it isn't posted.",
                ),
              )}
        </Text>

        <SegmentedControl
          compact
          options={rangeOptions}
          selected={choice}
          onSelect={(next) => {
            if (!busy) setChoice(next);
          }}
        />

        <View layout={{ flexDirection: "row", gap: 8 }}>
          <Button
            tone="primary"
            label={
              busy
                ? m(msg("Summarizing…"))
                : summary
                  ? m(msg("Summarize again"))
                  : m(msg("Summarize"))
            }
            disabled={busy || !chosen}
            onPress={() => void summarize()}
          />
          {busy ? (
            <Button
              label={m(msg("Cancel"))}
              onPress={() => {
                request.current?.abort();
                setBusy(false);
              }}
            />
          ) : null}
        </View>

        {failure ? (
          <Text fontSize={14} color={theme.danger} numberOfLines={0}>
            {failure}
          </Text>
        ) : null}

        {summary && !busy ? (
          summary.messageCount === 0 ? (
            <Text fontSize={14} color={theme.muted} numberOfLines={0}>
              {m(msg("There are no messages to summarize in that time."))}
            </Text>
          ) : (
            <View layout={{ gap: 12 }}>
              {summary.points.length === 0 ? (
                <Text fontSize={14} color={theme.muted} numberOfLines={0}>
                  {m(msg("The model found nothing worth summing up."))}
                </Text>
              ) : (
                <GroupedSection>
                  {summary.points.map((point) => (
                    <View
                      key={`${point.text}:${point.messages[0]?.eventId ?? ""}`}
                      layout={{ padding: 12, gap: 6 }}
                    >
                      <Text fontSize={14} color={theme.foreground} numberOfLines={0}>
                        {`• ${point.text}`}
                      </Text>
                      {point.messages.length > 0 ? (
                        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                          {point.messages.map(({ eventId, author, createdAt }) => (
                            <Pressable
                              key={eventId}
                              onPress={() => {
                                onClose();
                                onOpenMessage(eventId);
                              }}
                              layout={{ paddingHorizontal: 8, paddingVertical: 3 }}
                              style={{ background: theme.subtle, cornerRadius: 8 }}
                            >
                              <Text fontSize={12} color={theme.primary}>
                                {m(
                                  msg`${{ person: displayName(author, overview.people) }}, ${{
                                    time: new Date(createdAt * 1000).toLocaleString([], {
                                      month: "short",
                                      day: "numeric",
                                      hour: "numeric",
                                      minute: "2-digit",
                                    }),
                                  }}`,
                                )}
                              </Text>
                            </Pressable>
                          ))}
                        </View>
                      ) : null}
                    </View>
                  ))}
                </GroupedSection>
              )}
              <Text fontSize={12} color={theme.muted} numberOfLines={0}>
                {writtenBy
                  ? m(
                      msg`Written by ${{ model: writtenBy.model }} on ${{ provider: writtenBy.provider }} from ${{ count: summary.messageCount }} messages. It can be wrong: check the messages it links to.`,
                    )
                  : m(
                      msg`Written from ${{ count: summary.messageCount }} messages. It can be wrong: check the messages it links to.`,
                    )}
                {summary.truncated
                  ? ` ${m(msg("There were too many messages, so the oldest were left out."))}`
                  : ""}
              </Text>
            </View>
          )
        ) : null}
      </ScrollPage>
    </View>
  );
}
