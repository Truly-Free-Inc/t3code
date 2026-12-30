import { create } from "zustand";

import { flattenSplitPanes, paneCurrentTarget, type SplitColumn } from "~/splitViewStore";

interface PingSidebarStore {
  /** By `pingScope`: sections showing their inactive conversations, until the app restarts. */
  readonly revealed: Readonly<Record<string, ReadonlySet<string>>>;
  readonly toggleRevealed: (scope: string, section: string) => void;
  /** Asks the conversation list for its Unreads, wherever that list is or will be. */
  readonly unreadsRequested: boolean;
  readonly requestUnreads: (requested: boolean) => void;
}

const NONE: ReadonlySet<string> = new Set();

export const usePingSidebarStore = create<PingSidebarStore>((set) => ({
  revealed: {},
  toggleRevealed: (scope, section) =>
    set(({ revealed }) => {
      const next = new Set(revealed[scope]);
      if (!next.delete(section)) next.add(section);
      return { revealed: { ...revealed, [scope]: next } };
    }),
  unreadsRequested: false,
  requestUnreads: (unreadsRequested) => set({ unreadsRequested }),
}));

export const revealedSections = ({ revealed }: Pick<PingSidebarStore, "revealed">, scope: string) =>
  revealed[scope] ?? NONE;

/** Conversation keys on screen in any split pane; hiding one of those would look like losing it. */
export const openConversationKeys = (columns: ReadonlyArray<SplitColumn>): ReadonlySet<string> =>
  new Set(
    flattenSplitPanes(columns).flatMap((pane) => {
      const target = paneCurrentTarget(pane);
      return target?.kind === "messaging-chat" && target.conversationKey
        ? [target.conversationKey]
        : [];
    }),
  );
