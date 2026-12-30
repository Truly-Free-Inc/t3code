import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { pingPreviewLinks, type PingSummary } from "@t3tools/contracts/pingContent";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  teamRelayConversationKey,
  type TeamRelayChatMessage,
  type TeamRelayConversation,
  type TeamRelayReadCursor,
} from "@t3tools/contracts/teamRelayChat";
import * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { resolveProviderInstanceDisplayName } from "./providerInstanceDisplay.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  type AtomCommandScheduler,
} from "./runtime.ts";

/** The server keeps pages for an hour, so asking again sooner only repeats its answer. */
const PREVIEW_STALE_MS = 60 * 60_000;

/** A message's links that can have a preview. Cards such as an invite already say what theirs is. */
export const messagePreviewLinks = (
  message: Pick<TeamRelayChatMessage, "content" | "threadInvite" | "approval">,
): ReadonlyArray<string> =>
  message.threadInvite || message.approval ? [] : pingPreviewLinks(message.content);

/** The site a link really goes to, shown beside what the page calls itself. */
export const pingLinkHost = (url: string): string =>
  URL.canParse(url) ? new URL(url).host.replace(/^www\./, "") : url;

export const pingSummaryKey = (
  environmentId: EnvironmentId,
  me: string,
  conversation: TeamRelayConversation,
  threadRootId: string | null,
): string =>
  JSON.stringify([environmentId, me, teamRelayConversationKey(conversation), threadRootId]);

/**
 * Where "unread" starts for a summary, or null when nothing from someone else came after it.
 * Opening a conversation moves its read cursor, so pass the one it had when it was opened.
 */
export function pingUnreadAfter(input: {
  readonly messages: ReadonlyArray<
    Pick<TeamRelayChatMessage, "id" | "author" | "createdAt" | "rootId">
  >;
  readonly cursor: TeamRelayReadCursor | null | undefined;
  readonly me: string;
  readonly threadRootId?: string | null;
}): number | null {
  const { messages, cursor, me, threadRootId = null } = input;
  if (!cursor) return null;
  const isUnread = messages.some(
    (message) =>
      message.author !== me &&
      message.createdAt > cursor.at &&
      (threadRootId === null || message.id === threadRootId || message.rootId === threadRootId),
  );
  return isUnread ? cursor.at : null;
}

/** The provider and model a summary goes to, by the names the model picker shows. */
export function pingSummaryModel(
  selection: ModelSelection,
  providers: ReadonlyArray<ServerProvider>,
): { readonly provider: string; readonly model: string } {
  const provider = providers.find(({ instanceId }) => instanceId === selection.instanceId);
  return {
    provider: provider ? resolveProviderInstanceDisplayName(provider) : selection.instanceId,
    model: provider?.models.find(({ slug }) => slug === selection.model)?.name ?? selection.model,
  };
}

export function createPingContentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  scheduler: AtomCommandScheduler,
) {
  return {
    /** Ask only for a row near the screen: each new page makes that computer visit a site. */
    pingLinkPreview: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:team-relay:ping-link-preview",
      tag: WS_METHODS.teamRelayPingLinkPreview,
      staleTimeMs: PREVIEW_STALE_MS,
    }),
    pingLinkPreviewImage: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:team-relay:ping-link-preview-image",
      tag: WS_METHODS.teamRelayPingLinkPreviewImage,
      staleTimeMs: PREVIEW_STALE_MS,
    }),
    hidePingLinkPreviews: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:team-relay:ping-link-previews-hide",
      tag: WS_METHODS.teamRelayPingLinkPreviewsHide,
      scheduler,
      // In order, so "show" after "hide" is what stays.
      concurrency: {
        mode: "serial",
        key: ({ environmentId, input }) => `${environmentId}:${input.eventId}`,
      },
    }),
    summarizePing: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:team-relay:ping-summary",
      tag: WS_METHODS.teamRelayPingSummary,
      scheduler,
    }),
    /**
     * The last summary by `pingSummaryKey`, in memory only: following one of its links leaves the
     * view that showed it.
     */
    pingSummary: Atom.family((_key: string) =>
      Atom.make<PingSummary | null>(null).pipe(Atom.keepAlive),
    ),
  };
}
