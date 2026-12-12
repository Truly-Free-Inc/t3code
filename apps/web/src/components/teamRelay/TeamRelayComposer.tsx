import type {
  EnvironmentId,
  TeamRelayAttachment,
  TeamRelayChatOverview,
  TeamRelayChatPerson,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { BotIcon, LoaderIcon, PaperclipIcon, XIcon } from "lucide-react";
import { useId, useRef, useState, type ReactNode } from "react";

import { ComposerSurface, composerMainSurfaceClassName } from "../chat/ComposerSurface";
import { ComposerBanner } from "../chat/ComposerBanner";
import { emojiMatches } from "./teamRelayEmoji";
import { cn } from "~/lib/utils";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import {
  applyMention,
  fileTooLarge,
  MAX_UPLOAD_MB,
  mentionAt,
  mentionCandidates,
  mentionedPubkeys,
  operationIdFor,
  readFileAsBase64,
} from "./teamRelayChat.logic";
import { useTeamRelayChatAction } from "./useTeamRelayChatAction";

interface RelayDraft {
  text: string;
  picked: ReadonlyArray<TeamRelayChatPerson>;
  attachments: ReadonlyArray<TeamRelayAttachment>;
}
export type RelayDrafts = Map<string, RelayDraft>;
const FORMAT_MARKERS = new Map([
  ["b", "**"],
  ["i", "*"],
  ["e", "`"],
]);

export interface TeamRelayComposerSubmit {
  readonly content: string;
  readonly mentions: ReadonlyArray<string>;
  readonly attachments: ReadonlyArray<TeamRelayAttachment>;
  readonly clientOperationId: string;
}

/**
 * The message box: `@` opens a picker of people and bots, files upload as they're picked and
 * can be removed before sending, and a retried send keeps its operation id.
 */
export function TeamRelayComposer({
  environmentId,
  overview,
  groupId,
  channelName,
  members,
  drafts,
  draftKey,
  initialDraft = "",
  label,
  placeholder,
  submitLabel,
  allowAttachments,
  allowMentions,
  busy,
  banner,
  extra,
  autoFocus,
  onSubmit,
  onEditLast,
  onEscape,
}: {
  readonly environmentId: EnvironmentId;
  readonly overview: TeamRelayChatOverview;
  /** The channel files upload to and bots join; null for a confidential DM. */
  readonly groupId: string | null;
  readonly channelName: string;
  readonly members: ReadonlyArray<string>;
  readonly drafts: RelayDrafts;
  readonly draftKey: string | null;
  readonly initialDraft?: string;
  readonly label: string;
  readonly placeholder: string;
  readonly submitLabel: string;
  readonly allowAttachments: boolean;
  readonly allowMentions: boolean;
  readonly busy: boolean;
  readonly banner?: ReactNode;
  readonly extra?: ReactNode;
  readonly autoFocus?: boolean;
  /** Resolves true once sent; false keeps the draft for another try. */
  readonly onSubmit: (submit: TeamRelayComposerSubmit) => Promise<boolean>;
  readonly onEditLast?: (() => void) | undefined;
  readonly onEscape?: (() => void) | undefined;
}) {
  const gt = useGT();
  const listId = useId();
  const textarea = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const { act, failure, setFailure, busy: uploading } = useTeamRelayChatAction(environmentId);
  const [current, setCurrent] = useState<RelayDraft>(
    () => (draftKey && drafts.get(draftKey)) || { text: initialDraft, picked: [], attachments: [] },
  );
  const { text: draft, picked, attachments } = current;
  const [caret, setCaret] = useState(draft.length);
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const [active, setActive] = useState(0);
  const changeDraft = (patch: Partial<RelayDraft>) => {
    const next = { ...(draftKey ? (drafts.get(draftKey) ?? current) : current), ...patch };
    setCurrent(next);
    if (!draftKey) return;
    if (!next.text && !next.attachments.length) drafts.delete(draftKey);
    else drafts.set(draftKey, next);
  };
  const [uploadingNames, setUploadingNames] = useState<ReadonlyArray<string>>([]);
  const [operation, setOperation] = useState<{ key: string; id: string } | null>(null);
  const [botsToAdd, setBotsToAdd] = useState<ReadonlyArray<TeamRelayChatPerson>>([]);
  const [sending, setSending] = useState(false);

  const mention = allowMentions && dismissedAt !== caret ? mentionAt(draft, caret) : null;
  const inDm = overview.channels.some(
    (channel) => channel.groupId === groupId && channel.kind === "dm",
  );
  const shortcode =
    dismissedAt !== caret && /(?:^|\s):([a-z0-9_+-]{1,40}:?)$/i.exec(draft.slice(0, caret));
  const candidates = mention
    ? mentionCandidates(mention.query, overview, members).filter(
        (person) => !inDm || !person.bot || members.includes(person.pubkey),
      )
    : shortcode
      ? emojiMatches(shortcode[1]!, 8)
      : [];
  const open = candidates.length > 0;
  const activeIndex = Math.min(active, Math.max(candidates.length - 1, 0));
  const mentioned = allowMentions
    ? mentionedPubkeys(draft, picked, overview).filter((key) => !inDm || members.includes(key))
    : [];
  const botsNotified =
    mentioned.length === 0
      ? []
      : overview.people.filter(
          (person) => person.bot === true && mentioned.includes(person.pubkey),
        );
  const canSend =
    !busy &&
    !sending &&
    uploadingNames.length === 0 &&
    (draft.trim() !== "" || attachments.length > 0);

  const pick = (person: (typeof candidates)[number]) => {
    const next =
      "emoji" in person && shortcode
        ? {
            text:
              draft.slice(0, caret - shortcode[1]!.length - 1) +
              person.emoji +
              " " +
              draft.slice(caret),
            caret: caret - shortcode[1]!.length + person.emoji.length,
          }
        : "pubkey" in person && mention
          ? applyMention(draft, mention.start, caret, person.displayName)
          : null;
    if (!next) return;
    changeDraft({
      text: next.text,
      picked:
        "pubkey" in person && !picked.some((p) => p.pubkey === person.pubkey)
          ? [...picked, person]
          : picked,
    });
    setCaret(next.caret);
    setActive(0);
    requestAnimationFrame(() => {
      textarea.current?.focus();
      textarea.current?.setSelectionRange(next.caret, next.caret);
    });
  };

  const send = async (skipBotCheck = false) => {
    if (!canSend) return;
    const content = draft.trim();
    if (!skipBotCheck && groupId !== null) {
      const outside = botsNotified.filter((bot) => !members.includes(bot.pubkey));
      if (outside.length > 0) {
        setBotsToAdd(outside);
        return;
      }
    }
    const op = operationIdFor(
      operation,
      `${content}\u0000${attachments.map((a) => a.sha256).join(",")}`,
    );
    setOperation(op);
    setSending(true);
    const ok = await onSubmit({
      content,
      mentions: mentioned,
      attachments,
      clientOperationId: op.id,
    });
    setSending(false);
    if (!ok) return;
    changeDraft({ text: "", picked: [], attachments: [] });
    setCaret(0);

    setOperation(null);
  };

  const addBotsAndSend = async () => {
    const bots = botsToAdd;
    setBotsToAdd([]);
    if (groupId === null) return;
    const result = await act({
      _tag: "putUser",
      groupId,
      people: bots.map((bot) => bot.pubkey),
    });
    if (result !== null) await send(true);
  };

  const upload = async (files: ReadonlyArray<File>) => {
    if (groupId === null) return;

    for (const file of files) {
      if (fileTooLarge(file.size)) {
        setFailure(gt`${{ name: file.name }} is larger than ${{ size: MAX_UPLOAD_MB }} MB.`);
        continue;
      }
      if (file.size === 0) {
        setFailure(gt`${{ name: file.name }} is empty.`);
        continue;
      }
      setUploadingNames((names) => [...names, file.name]);
      const result = await act({
        _tag: "upload",
        groupId,
        name: file.name,
        mime: file.type || "application/octet-stream",
        dataBase64: await readFileAsBase64(file),
      });
      setUploadingNames((names) => names.filter((name) => name !== file.name));
      const attachment = result?.attachment;
      if (attachment) {
        const files = draftKey ? (drafts.get(draftKey)?.attachments ?? []) : attachments;
        changeDraft({ attachments: [...files, attachment] });
      }
    }
  };

  return (
    <ComposerSurface.Shell>
      <ComposerSurface.Host>
        <form
          data-chat-composer-form="true"
          onSubmit={(event) => {
            event.preventDefault();
            void send();
          }}
        >
          {banner && (
            <ComposerBanner.Attachment>
              <ComposerBanner.Root variant="info">{banner}</ComposerBanner.Root>
            </ComposerBanner.Attachment>
          )}
          <div data-chat-composer-main-surface="true" className={composerMainSurfaceClassName()}>
            <div
              data-chat-composer-surface="true"
              className="relative grid gap-2 rounded-2xl p-2"
              onDragOver={(event) => {
                if (allowAttachments && event.dataTransfer.types.includes("Files"))
                  event.preventDefault();
              }}
              onDrop={(event) => {
                if (!allowAttachments || event.dataTransfer.files.length === 0) return;
                event.preventDefault();
                void upload([...event.dataTransfer.files]);
              }}
            >
              {open ? (
                <ul
                  id={listId}
                  role="listbox"
                  aria-label={mention ? gt`People and bots to mention` : gt`Emoji`}
                  className="absolute bottom-full left-0 z-20 mb-1 grid max-h-64 w-72 max-w-full overflow-y-auto rounded-md border bg-popover p-1 shadow-md"
                >
                  {candidates.map((person, index) => (
                    <li
                      key={"emoji" in person ? person.alias : person.pubkey}
                      id={`${listId}-${index}`}
                      role="option"
                      aria-selected={index === activeIndex}
                      className={cn(
                        "flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-sm",
                        index === activeIndex && "bg-accent",
                      )}
                      onPointerDown={(event) => {
                        event.preventDefault();
                        pick(person);
                      }}
                    >
                      {"emoji" in person ? (
                        <span>
                          {person.emoji} :{person.alias}:
                        </span>
                      ) : (
                        <>
                          {person.bot ? (
                            <BotIcon aria-hidden className="size-3.5 opacity-70" />
                          ) : null}
                          <span className="truncate">{person.displayName}</span>
                          {members.includes(person.pubkey) ? null : (
                            <span className="ml-auto text-muted-foreground text-xs">{gt`not in channel`}</span>
                          )}
                        </>
                      )}
                    </li>
                  ))}
                </ul>
              ) : null}
              {attachments.length > 0 || uploadingNames.length > 0 ? (
                <div className="flex flex-wrap gap-1" aria-label={gt`Files to send`}>
                  {attachments.map((attachment) => (
                    <span
                      key={attachment.sha256}
                      className="inline-flex items-center gap-1 rounded-sm border py-0.5 ps-1.5 pe-0.5 text-xs"
                    >
                      <PaperclipIcon aria-hidden className="size-3" />
                      <span className="max-w-48 truncate">{attachment.name}</span>
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        aria-label={gt`Remove ${{ name: attachment.name }}`}
                        onClick={() =>
                          changeDraft({
                            attachments: attachments.filter((a) => a.sha256 !== attachment.sha256),
                          })
                        }
                      >
                        <XIcon />
                      </Button>
                    </span>
                  ))}
                  {uploadingNames.map((name) => (
                    <span
                      key={name}
                      className="inline-flex items-center gap-1 rounded-sm border px-1.5 py-0.5 text-muted-foreground text-xs"
                    >
                      <LoaderIcon aria-hidden className="size-3" />
                      <span className="max-w-48 truncate">{gt`Uploading ${{ name }}…`}</span>
                    </span>
                  ))}
                </div>
              ) : null}
              {botsNotified.length > 0 ? (
                <p className="flex flex-wrap items-center gap-1 text-muted-foreground text-xs">
                  <BotIcon aria-hidden className="size-3.5" />
                  {gt`Will notify: ${{ bots: botsNotified.map((bot) => `@${bot.displayName}`).join(", ") }}`}
                </p>
              ) : null}
              <div className="flex flex-col gap-2 @md/pane:flex-row @md/pane:items-end">
                <Textarea
                  unstyled
                  rows={1}
                  data-messaging-composer=""
                  ref={textarea}
                  aria-label={label}
                  placeholder={placeholder}
                  className="flex min-h-9 min-w-0 flex-1 items-center"
                  value={draft}
                  readOnly={sending}
                  autoFocus={autoFocus}
                  aria-controls={open ? listId : undefined}
                  aria-autocomplete="list"
                  aria-activedescendant={open ? `${listId}-${activeIndex}` : undefined}
                  onChange={(event) => {
                    changeDraft({ text: event.currentTarget.value });
                    setActive(0);
                    setCaret(event.currentTarget.selectionStart);
                    setDismissedAt(null);
                  }}
                  onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
                  onPaste={(event) => {
                    if (!allowAttachments || event.clipboardData.files.length === 0) return;
                    event.preventDefault();
                    void upload([...event.clipboardData.files]);
                  }}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing || sending || event.altKey) return;
                    if ((event.metaKey || event.ctrlKey) && !event.shiftKey) {
                      const marker = FORMAT_MARKERS.get(event.key.toLowerCase());
                      if (!marker) return;
                      event.preventDefault();
                      event.stopPropagation();
                      const { selectionStart: start, selectionEnd: end } = event.currentTarget;
                      changeDraft({
                        text:
                          draft.slice(0, start) +
                          marker +
                          draft.slice(start, end) +
                          marker +
                          draft.slice(end),
                      });
                      requestAnimationFrame(() =>
                        textarea.current?.setSelectionRange(
                          start + marker.length,
                          end + marker.length,
                        ),
                      );
                      return;
                    }
                    if (open) {
                      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                        event.preventDefault();
                        const step = event.key === "ArrowDown" ? 1 : -1;
                        setActive((activeIndex + step + candidates.length) % candidates.length);
                        return;
                      }
                      if (!event.shiftKey && (event.key === "Enter" || event.key === "Tab")) {
                        event.preventDefault();
                        pick(candidates[activeIndex]!);
                        return;
                      }
                      if (event.key === "Escape") {
                        event.preventDefault();
                        event.stopPropagation();
                        setDismissedAt(caret);
                        return;
                      }
                    }
                    if (event.key === "Enter" && !event.shiftKey) {
                      event.preventDefault();
                      void send();
                    } else if (event.key === "ArrowUp" && draft === "" && onEditLast) {
                      event.preventDefault();
                      onEditLast();
                    } else if (event.key === "Escape" && onEscape) {
                      event.preventDefault();
                      event.stopPropagation();
                      onEscape();
                    }
                  }}
                />
                <div className="flex items-center justify-end gap-2">
                  {allowAttachments && groupId !== null ? (
                    <>
                      <input
                        ref={fileInput}
                        type="file"
                        multiple
                        hidden
                        onChange={(event) => {
                          const files = [...(event.currentTarget.files ?? [])];
                          event.currentTarget.value = "";
                          void upload(files);
                        }}
                      />
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="outline"
                        aria-label={gt`Attach files (up to ${{ size: MAX_UPLOAD_MB }} MB each)`}
                        disabled={uploading}
                        onClick={() => fileInput.current?.click()}
                      >
                        <PaperclipIcon />
                      </Button>
                    </>
                  ) : null}
                  {extra}
                  <Button type="submit" size="sm" disabled={!canSend}>
                    {submitLabel}
                  </Button>
                </div>
              </div>
              {failure ? (
                <p className="text-destructive text-xs" role="alert">
                  {failure}
                </p>
              ) : null}
            </div>
          </div>
        </form>
        <AlertDialog
          open={botsToAdd.length > 0}
          onOpenChange={(next) => {
            if (!next) setBotsToAdd([]);
          }}
        >
          <AlertDialogPopup>
            <AlertDialogHeader>
              <AlertDialogTitle>
                {gt`Add ${{ bots: botsToAdd.map((bot) => bot.displayName).join(", ") }} to ${{ channel: channelName }}?`}
              </AlertDialogTitle>
              <AlertDialogDescription>
                <T>
                  A bot has to be in the channel to answer. Everyone in the channel will see its
                  replies, and it can read the channel's history. Your message stays here if you
                  cancel.
                </T>
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogClose render={<Button variant="outline" />}>
                <T>Cancel</T>
              </AlertDialogClose>
              <Button onClick={() => void addBotsAndSend()}>
                <T>Add and send</T>
              </Button>
            </AlertDialogFooter>
          </AlertDialogPopup>
        </AlertDialog>
      </ComposerSurface.Host>
    </ComposerSurface.Shell>
  );
}
