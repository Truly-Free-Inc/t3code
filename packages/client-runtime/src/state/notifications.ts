import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { PullRequestRef } from "@t3tools/contracts/pullRequest";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";
import type { NotificationItem } from "@t3tools/contracts/notifications";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
  runAtomCommand,
} from "./runtime.ts";

export type Notice = NotificationItem & { readonly environmentId: EnvironmentId };
export type NoticeAction = "read" | "dismiss" | "clear";
export const needsAction = (item: NotificationItem) => item.pending || !item.read;
export function filterNotifications<T extends NotificationItem>(
  rows: readonly T[],
  actionOnly: boolean,
  search: string,
  category: string,
) {
  const query = search.trim().toLowerCase();
  return rows.filter(
    (row) =>
      (!actionOnly || needsAction(row)) &&
      (!category || row.kind === category) &&
      [row.title, row.project, row.kind].some((text) => text.toLowerCase().includes(query)),
  );
}

export function createNotifications<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  ids: Atom.Atom<readonly EnvironmentId[]>,
) {
  const update = createEnvironmentRpcCommand(runtime, {
    label: "notifications:update",
    tag: WS_METHODS.updateNotifications,
  });
  const subscribe = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "notifications:subscribe",
    tag: WS_METHODS.notifications,
    idleTtlMs: 0,
  });
  const feed = Atom.family((summary: boolean) =>
    Atom.make((get) => {
      const rows: Notice[] = [];
      let count = 0,
        loading = false,
        failed = false;
      for (const environmentId of get(ids)) {
        if (!get(update.permissionAtom(environmentId))) continue;
        const result = get(subscribe({ environmentId, input: { summary } }));
        if (AsyncResult.isSuccess(result)) {
          count += result.value.count;
          for (const item of result.value.items) rows.push({ ...item, environmentId });
        } else if (AsyncResult.isFailure(result)) failed = true;
        else loading = true;
      }
      return { rows: rows.sort((a, b) => b.at - a.at), count, loading, failed };
    }),
  );
  const act = (
    registry: AtomRegistry.AtomRegistry,
    action: NoticeAction,
    items: readonly Notice[],
  ) =>
    Promise.all(
      [...new Set(items.map((item) => item.environmentId))].map((environmentId) =>
        runAtomCommand(registry, update, {
          environmentId,
          input: {
            action,
            ids: items
              .filter((item) => item.environmentId === environmentId)
              .map((item) => item.id),
          },
        }),
      ),
    );
  return { update, act, count: Atom.map(feed(true), (state) => state.count), feed: feed(false) };
}

const reviewReference = Schema.fromJsonString(PullRequestRef);
export const encodeReviewTarget = Schema.encodeSync(reviewReference);
export function reviewTarget(row: Notice) {
  return (row.kind === "Review" || row.kind === "PR watch") && row.target
    ? Schema.decodeOption(reviewReference)(row.target).pipe(Option.getOrNull)
    : null;
}
