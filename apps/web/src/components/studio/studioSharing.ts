import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { ScopedThreadRef } from "@t3tools/contracts";

import { useRightPanelStore } from "~/rightPanelStore";
import { studioTabSharedWith } from "~/rightPanelStudioSharing.logic";
import { readThreadShell, readVisibleThreadShells } from "~/state/entities";

import { studioTabOwnerKey, studioTabSurfaceId } from "./studioStore";

/** A Studio tab's owner and surface id, from its scope; null for a Studio window's scope. */
export function studioTabOfScope(
  scope: string,
): { readonly owner: ScopedThreadRef; readonly surfaceId: `studio:${string}` } | null {
  const ownerKey = studioTabOwnerKey(scope);
  const owner = ownerKey === null ? null : parseScopedThreadKey(ownerKey);
  const surfaceId = studioTabSurfaceId(scope);
  return owner && surfaceId ? { owner, surfaceId } : null;
}

/** Threads `scope`'s tab is shared with, as thread refs. */
export function studioScopeSharedWith(
  byThreadKey: ReturnType<typeof useRightPanelStore.getState>["byThreadKey"],
  scope: string,
): ScopedThreadRef[] {
  const ownerKey = studioTabOwnerKey(scope);
  const surfaceId = studioTabSurfaceId(scope);
  if (ownerKey === null || surfaceId === null) return [];
  return studioTabSharedWith(byThreadKey, ownerKey, surfaceId).flatMap((key) => {
    const ref = parseScopedThreadKey(key);
    return ref ? [ref] : [];
  });
}

const SHARE_CANDIDATE_LIMIT = 30;

/**
 * Threads the owner's tab can be shared with: live threads of the owner's environment that don't
 * already show it, most recently updated first.
 */
export function studioShareCandidates(
  owner: ScopedThreadRef,
  sharedWith: ReadonlyArray<ScopedThreadRef>,
  shells: ReadonlyArray<EnvironmentThreadShell> = readVisibleThreadShells(),
): EnvironmentThreadShell[] {
  return shells
    .filter(
      (shell) =>
        shell.environmentId === owner.environmentId &&
        shell.id !== owner.threadId &&
        shell.archivedAt === null &&
        shell.deletedAt == null &&
        !sharedWith.some((ref) => ref.threadId === shell.id),
    )
    .toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt))
    .slice(0, SHARE_CANDIDATE_LIMIT);
}

export function shareStudioTab(scope: string, target: ScopedThreadRef): void {
  const tab = studioTabOfScope(scope);
  if (tab) useRightPanelStore.getState().shareStudio(tab.owner, tab.surfaceId, target);
}

export function stopSharingStudioTab(scope: string, target: ScopedThreadRef): void {
  const tab = studioTabOfScope(scope);
  if (tab) useRightPanelStore.getState().unshareStudio(tab.owner, tab.surfaceId, target);
}

/** The title of the thread that owns a shared tab, by its thread key; null while unknown. */
export function studioTabOwnerTitle(ownerKey: string): string | null {
  const owner = parseScopedThreadKey(ownerKey);
  return owner ? (readThreadShell(owner)?.title ?? null) : null;
}
