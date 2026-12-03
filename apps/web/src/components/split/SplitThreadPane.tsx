import { useAtomValue } from "@effect/atom-react";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ArrowLeftToLineIcon, XIcon } from "lucide-react";

import { ComposerHandleContext } from "../../composerHandleContext";
import { isElectron } from "../../env";
import type { SideChatParentPanel } from "../../lib/sideChatPane";
import { cn } from "../../lib/utils";
import { useProject, useQuietThreadShell } from "../../state/entities";
import { environmentUnreachableAtom } from "../../state/presentation";
import { useEnvironmentShellStatus } from "../../state/shell";
import { environmentThreadShells, useEnvironmentThread } from "../../state/threads";
import {
  isThreadRouteSnapshotAuthoritative,
  resolveThreadRouteRenderState,
} from "../../threadRoutes";
import ChatView from "../ChatView";
import { useOpenThreadFamily } from "../ThreadRouteView";
import { BackgroundThreadContext } from "../chat/backgroundThread";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

/**
 * A thread beside the routed one: its own chat and composer, embedded like a side chat so the
 * keyboard stays with whichever column holds focus. The diff panel and terminal drawer belong
 * to the main view, so asking for either moves this thread there.
 */
export function SplitThreadPane(props: {
  readonly threadRef: ScopedThreadRef;
  /** The rightmost column sits under the window controls on Windows and Linux. */
  readonly lastColumn: boolean;
  readonly onMoveToMain: () => void;
  readonly onClose: () => void;
}) {
  const { threadRef, onMoveToMain } = props;
  const gt = useGT();
  const shell = useQuietThreadShell(threadRef);
  const project = useProject(
    shell === null ? null : { environmentId: threadRef.environmentId, projectId: shell.projectId },
  );
  const bootstrapComplete = isThreadRouteSnapshotAuthoritative(
    useEnvironmentShellStatus(threadRef.environmentId),
  );
  const unreachable = useAtomValue(environmentUnreachableAtom(threadRef.environmentId));
  // The shell can leave an older settled thread out, so its own detail says whether it exists.
  const unlistedDetail = useEnvironmentThread(
    shell === null ? threadRef.environmentId : null,
    shell === null ? threadRef.threadId : null,
  );
  useOpenThreadFamily(threadRef, bootstrapComplete && shell === null);
  const hiddenKeys = useAtomValue(environmentThreadShells.hiddenThreadKeysAtom);
  const renderState = resolveThreadRouteRenderState({
    bootstrapComplete,
    serverThreadExists: shell !== null,
    serverThreadDeleted: shell?.deletedAt != null,
    unlistedThreadDetail: unlistedDetail,
    draftThreadExists: false,
    environmentUnreachable: unreachable,
  });
  // A tag filter hides the thread everywhere, so a restored pane must not reveal it.
  const hidden = hiddenKeys.has(threadKey(threadRef));
  const panel: SideChatParentPanel = {
    hostRef: threadRef,
    openToolDiff: onMoveToMain,
    runShellCommand: onMoveToMain,
  };

  let body: React.ReactNode;
  if (renderState === "unreachable") {
    body = (
      <PaneNotice>
        <T>This thread is on an environment this app is not connected to.</T>
      </PaneNotice>
    );
  } else if (renderState === "missing" || hidden) {
    body = (
      <PaneNotice>
        <T>This thread is no longer available.</T>
      </PaneNotice>
    );
  } else if (renderState === "loading" && shell === null) {
    body = <PaneNotice>{gt("Loading the thread…")}</PaneNotice>;
  } else {
    body = (
      <BackgroundThreadContext value>
        <ComposerHandleContext value={null}>
          <ChatView
            environmentId={threadRef.environmentId}
            threadId={threadRef.threadId}
            routeKind="server"
            embedded={panel}
          />
        </ComposerHandleContext>
      </BackgroundThreadContext>
    );
  }

  const title = hidden ? gt("Thread unavailable") : (shell?.title ?? gt("Loading the thread…"));
  const moveLabel = gt("Move to main view");
  const closeLabel = gt("Close split pane");
  return (
    // `data-side-chat-pane` keeps the main view's window shortcuts away from this column.
    <section
      data-side-chat-pane
      data-split-thread-pane
      aria-label={title}
      className="flex h-full min-h-0 min-w-0 flex-col bg-background"
    >
      <header
        className={cn(
          "flex h-[var(--workspace-topbar-height)] min-h-[var(--workspace-topbar-height)] shrink-0 items-center gap-1 pr-2 pl-3",
          isElectron && "drag-region",
          isElectron && props.lastColumn && "wco:pr-(--workspace-native-controls-inset)",
        )}
      >
        <div className="flex min-w-0 flex-1 items-baseline gap-1.5">
          {project ? (
            <span className="shrink-0 truncate text-xs text-muted-foreground">{project.title}</span>
          ) : null}
          <h2 className="min-w-0 truncate text-sm font-medium">{title}</h2>
        </div>
        <div className="flex shrink-0 items-center gap-0.5 [-webkit-app-region:no-drag]">
          <SharedTooltipTrigger
            render={
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={moveLabel}
                disabled={hidden || renderState === "missing"}
                onClick={onMoveToMain}
              >
                <ArrowLeftToLineIcon />
              </Button>
            }
            label={moveLabel}
            side="bottom"
          />
          <SharedTooltipTrigger
            render={
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={closeLabel}
                onClick={props.onClose}
              >
                <XIcon />
              </Button>
            }
            label={closeLabel}
            side="bottom"
          />
        </div>
      </header>
      <div className="flex min-h-0 flex-1 flex-col">{body}</div>
    </section>
  );
}

function PaneNotice(props: { readonly children: React.ReactNode }) {
  return (
    <p className="p-4 text-sm text-muted-foreground" role="status">
      {props.children}
    </p>
  );
}
