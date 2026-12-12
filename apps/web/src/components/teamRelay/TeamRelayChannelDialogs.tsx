import type {
  EnvironmentId,
  TeamRelayChatChannel,
  TeamRelayChatOverview,
  TeamRelayConversation,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ArchiveIcon, BotIcon, HashIcon, LockIcon, UserMinusIcon } from "lucide-react";
import { useState } from "react";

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
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { channelPeople, displayName, otherPeople } from "./teamRelayChat.logic";
import { useTeamRelayChatAction } from "./useTeamRelayChatAction";

/** New channel: name, topic, public or private, and the people and bots to add. */
export function TeamRelayCreateChannelDialog({
  environmentId,
  overview,
  onClose,
  onCreated,
}: {
  readonly environmentId: EnvironmentId;
  readonly overview: TeamRelayChatOverview;
  readonly onClose: () => void;
  readonly onCreated: (groupId: string, warning: string | null) => void;
}) {
  const gt = useGT();
  const { act, failure, busy } = useTeamRelayChatAction(environmentId);
  const [name, setName] = useState("");
  const [about, setAbout] = useState("");
  const [isPrivate, setPrivate] = useState(false);
  const [filter, setFilter] = useState("");
  const [people, setPeople] = useState<ReadonlyArray<string>>([]);
  const candidates = channelPeople(overview).filter((person) =>
    person.displayName.toLowerCase().includes(filter.trim().toLowerCase()),
  );

  const create = async () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    const created = await act({ _tag: "createChannel", name: trimmed, private: isPrivate });
    const groupId = created?.groupId;
    if (!groupId) return;
    const problems: string[] = [];
    if (about.trim()) {
      const set = await act({ _tag: "editMetadata", groupId, about: about.trim() });
      if (set === null) problems.push(gt`the topic`);
    }
    if (people.length > 0) {
      const added = await act({ _tag: "putUser", groupId, people: [...people] });
      if (added === null) problems.push(gt`the people you picked`);
    }
    onCreated(
      groupId,
      problems.length > 0
        ? gt`The channel was created, but ${{ what: problems.join(", ") }} couldn't be added. Try again from Channel details.`
        : null,
    );
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>New channel</T>
          </DialogTitle>
          <DialogDescription>
            <T>Messages are kept forever. Nothing posted here is ever deleted.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            id="team-relay-create-channel"
            className="grid gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              void create();
            }}
          >
            <label className="grid gap-1 text-sm">
              <T>Name</T>
              <Input
                autoFocus
                value={name}
                placeholder={gt`e.g. launch-plans`}
                onChange={(event) => setName(event.currentTarget.value)}
              />
            </label>
            <label className="grid gap-1 text-sm">
              <T>Topic (optional)</T>
              <Input value={about} onChange={(event) => setAbout(event.currentTarget.value)} />
            </label>
            <label className="flex items-center gap-2 text-sm">
              <Switch checked={isPrivate} onCheckedChange={setPrivate} />
              {isPrivate
                ? gt`Private: only people you add can find and read it`
                : gt`Public: anyone in the org can find and join it`}
            </label>
            <fieldset className="grid gap-1.5">
              <legend className="mb-1 text-sm">
                <T>Add people and bots (optional)</T>
              </legend>
              <Input
                size="sm"
                aria-label={gt`Filter people`}
                placeholder={gt`Filter people`}
                value={filter}
                onChange={(event) => setFilter(event.currentTarget.value)}
              />
              <div className="grid max-h-40 gap-0.5 overflow-y-auto rounded-md border p-1">
                {candidates.length === 0 ? (
                  <p className="px-2 py-1 text-muted-foreground text-xs">{gt`No one matches.`}</p>
                ) : (
                  candidates.map((person) => (
                    <label
                      key={person.pubkey}
                      className="flex items-center gap-2 rounded-sm px-2 py-1 text-sm hover:bg-accent"
                    >
                      <Checkbox
                        checked={people.includes(person.pubkey)}
                        onCheckedChange={(checked) =>
                          setPeople((current) =>
                            checked === true
                              ? [...current, person.pubkey]
                              : current.filter((key) => key !== person.pubkey),
                          )
                        }
                      />
                      {person.bot ? <BotIcon aria-hidden className="size-3.5 opacity-70" /> : null}
                      <span className="truncate">{person.displayName}</span>
                    </label>
                  ))
                )}
              </div>
            </fieldset>
            {failure ? (
              <p className="text-destructive text-sm" role="alert">
                {failure}
              </p>
            ) : null}
          </form>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            <T>Cancel</T>
          </Button>
          <Button type="submit" form="team-relay-create-channel" disabled={busy || !name.trim()}>
            <T context="verb, create a channel">Create</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

/** Every channel this person can find, with archived ones behind a toggle. */
export function TeamRelayBrowseChannelsDialog({
  environmentId,
  overview,
  onClose,
  onOpen,
  onChanged,
}: {
  readonly environmentId: EnvironmentId;
  readonly overview: TeamRelayChatOverview;
  readonly onClose: () => void;
  readonly onOpen: (groupId: string) => void;
  readonly onChanged: () => void;
}) {
  const gt = useGT();
  const { act, failure, busy } = useTeamRelayChatAction(environmentId);
  const [filter, setFilter] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const needle = filter.trim().toLowerCase();
  const channels = overview.channels
    .filter((channel) => channel.kind === "public" || channel.kind === "private")
    .filter((channel) => showArchived || !channel.archived)
    .filter(
      (channel) =>
        channel.name.toLowerCase().includes(needle) ||
        (channel.about ?? "").toLowerCase().includes(needle),
    )
    .toSorted(
      (a, b) =>
        Number(a.archived ?? false) - Number(b.archived ?? false) || a.name.localeCompare(b.name),
    );

  const join = async (groupId: string) => {
    if ((await act({ _tag: "join", groupId })) === null) return;
    onChanged();
    onOpen(groupId);
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>Browse channels</T>
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="grid gap-3">
            <Input
              autoFocus
              aria-label={gt`Find a channel`}
              placeholder={gt`Find a channel`}
              value={filter}
              onChange={(event) => setFilter(event.currentTarget.value)}
            />
            <label className="flex items-center gap-2 text-sm">
              <Switch size="sm" checked={showArchived} onCheckedChange={setShowArchived} />
              <T>Show archived</T>
            </label>
            {failure ? (
              <p className="text-destructive text-sm" role="alert">
                {failure}
              </p>
            ) : null}
            <ul className="grid max-h-96 gap-1 overflow-y-auto">
              {channels.length === 0 ? (
                <li className="px-2 py-4 text-center text-muted-foreground text-sm">
                  {gt`No channels match.`}
                </li>
              ) : (
                channels.map((channel) => (
                  <li
                    key={channel.groupId}
                    className="flex items-center gap-2 rounded-md border px-3 py-2"
                  >
                    {channel.kind === "private" ? (
                      <LockIcon aria-hidden className="size-3.5 shrink-0 opacity-60" />
                    ) : (
                      <HashIcon aria-hidden className="size-3.5 shrink-0 opacity-60" />
                    )}
                    <div className="grid min-w-0 flex-1">
                      <span className="flex items-center gap-1.5 truncate font-medium text-sm">
                        {channel.name}
                        {channel.archived ? (
                          <Badge variant="outline" size="sm">
                            <T context="channel state">Archived</T>
                          </Badge>
                        ) : null}
                      </span>
                      <span className="truncate text-muted-foreground text-xs">
                        {channel.about
                          ? channel.about
                          : channel.members.length === 1
                            ? gt`1 member`
                            : gt`${{ count: channel.members.length }} members`}
                      </span>
                    </div>
                    {channel.member || channel.archived ? (
                      <Button size="xs" variant="outline" onClick={() => onOpen(channel.groupId)}>
                        <T context="open a channel">Open</T>
                      </Button>
                    ) : (
                      <Button size="xs" disabled={busy} onClick={() => void join(channel.groupId)}>
                        <T context="join a chat channel">Join</T>
                      </Button>
                    )}
                  </li>
                ))
              )}
            </ul>
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

/**
 * Channel details: topic and name, members, leaving, and archiving. Controls show to members;
 * the relay decides who may change what and its refusal is shown as said.
 */
export function TeamRelayChannelInfoDialog({
  environmentId,
  overview,
  channel,
  isOrgAdmin,
  onClose,
  onChanged,
  onLeft,
}: {
  readonly environmentId: EnvironmentId;
  readonly overview: TeamRelayChatOverview;
  readonly channel: TeamRelayChatChannel;
  readonly isOrgAdmin: boolean;
  readonly onClose: () => void;
  readonly onChanged: () => void;
  readonly onLeft: () => void;
}) {
  const gt = useGT();
  const { act, failure, busy } = useTeamRelayChatAction(environmentId);
  const [name, setName] = useState(channel.name);
  const [about, setAbout] = useState(channel.about ?? "");
  const [confirm, setConfirm] = useState<"leave" | "archive" | null>(null);
  const editable = channel.member && !channel.archived && channel.kind !== "dm";
  const metadataChanged = name.trim() !== channel.name || about.trim() !== (channel.about ?? "");
  const addable = channelPeople(overview).filter(
    (person) => !channel.members.includes(person.pubkey),
  );

  const run = async (input: Parameters<typeof act>[0]) => {
    const result = await act(input);
    if (result !== null) onChanged();
    return result;
  };
  const saveMetadata = () =>
    run({
      _tag: "editMetadata",
      groupId: channel.groupId,
      ...(name.trim() && name.trim() !== channel.name ? { name: name.trim() } : {}),
      ...(about.trim() !== (channel.about ?? "") ? { about: about.trim() } : {}),
    });
  const leave = async () => {
    setConfirm(null);
    if ((await run({ _tag: "leave", groupId: channel.groupId })) !== null) onLeft();
  };
  const archive = async () => {
    setConfirm(null);
    await run({ _tag: "archiveChannel", groupId: channel.groupId });
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>Channel details</T>
          </DialogTitle>
          <DialogDescription>
            {channel.archived
              ? gt`Archived: read-only for everyone. Its history is kept forever.`
              : gt`Messages here are kept forever.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="grid gap-4">
            {channel.kind !== "dm" ? (
              <form
                className="grid gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (metadataChanged) void saveMetadata();
                }}
              >
                <label className="grid gap-1 text-sm">
                  <T>Name</T>
                  <Input
                    value={name}
                    disabled={!editable}
                    onChange={(event) => setName(event.currentTarget.value)}
                  />
                </label>
                <label className="grid gap-1 text-sm">
                  <T>Topic</T>
                  <Textarea
                    value={about}
                    disabled={!editable}
                    className="min-h-14"
                    onChange={(event) => setAbout(event.currentTarget.value)}
                  />
                </label>
                {editable ? (
                  <div className="flex justify-end">
                    <Button type="submit" size="sm" disabled={busy || !metadataChanged}>
                      <T>Save</T>
                    </Button>
                  </div>
                ) : null}
              </form>
            ) : null}
            <section className="grid gap-1.5" aria-label={gt`Members`}>
              <h3 className="font-medium text-sm">
                {channel.members.length === 1
                  ? gt`1 member`
                  : gt`${{ count: channel.members.length }} members`}
              </h3>
              <ul className="grid max-h-48 gap-0.5 overflow-y-auto rounded-md border p-1">
                {channel.members.map((member) => {
                  const person = overview.people.find((p) => p.pubkey === member);
                  return (
                    <li
                      key={member}
                      className="flex items-center gap-2 rounded-sm px-2 py-1 text-sm"
                    >
                      {person?.bot ? <BotIcon aria-hidden className="size-3.5 opacity-70" /> : null}
                      <span className="flex-1 truncate">
                        {displayName(member, overview.people)}
                        {member === overview.me ? ` ${gt`(you)`}` : ""}
                      </span>
                      {editable && member !== overview.me && channel.kind !== "t3_thread" ? (
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          disabled={busy}
                          aria-label={gt`Remove ${{ name: displayName(member, overview.people) }}`}
                          onClick={() =>
                            void run({
                              _tag: "removeUser",
                              groupId: channel.groupId,
                              pubkey: member,
                            })
                          }
                        >
                          <UserMinusIcon />
                        </Button>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
              {editable && channel.kind !== "t3_thread" ? (
                <p className="text-muted-foreground text-xs">
                  <T>Only approved team bots can join channels. Type @ to mention one.</T>
                </p>
              ) : null}
              {editable && channel.kind !== "t3_thread" && addable.length > 0 ? (
                <Select
                  value=""
                  disabled={busy}
                  onValueChange={(value) => {
                    if (value)
                      void run({
                        _tag: "putUser",
                        groupId: channel.groupId,
                        people: [value as string],
                      });
                  }}
                >
                  <SelectTrigger size="sm" aria-label={gt`Add a person or bot`}>
                    <SelectValue>{gt`Add a person or bot`}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {addable.map((person) => (
                      <SelectItem key={person.pubkey} value={person.pubkey}>
                        {person.bot ? (
                          <BotIcon aria-hidden className="size-3.5 opacity-70" />
                        ) : null}
                        {person.displayName}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              ) : null}
            </section>
            {failure ? (
              <p className="text-destructive text-sm" role="alert">
                {failure}
              </p>
            ) : null}
          </div>
        </DialogPanel>
        <DialogFooter className="flex-wrap">
          {isOrgAdmin && channel.kind !== "dm" && channel.kind !== "t3_thread" ? (
            channel.archived ? (
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => void run({ _tag: "restoreChannel", groupId: channel.groupId })}
              >
                <T>Restore channel</T>
              </Button>
            ) : (
              <Button variant="outline" disabled={busy} onClick={() => setConfirm("archive")}>
                <ArchiveIcon />
                <T>Archive channel</T>
              </Button>
            )
          ) : null}
          {channel.member && (channel.kind === "public" || channel.kind === "private") ? (
            <Button
              variant="ghost-destructive"
              disabled={busy}
              onClick={() => (channel.kind === "private" ? setConfirm("leave") : void leave())}
            >
              <T context="leave a chat channel">Leave channel</T>
            </Button>
          ) : null}
          <Button onClick={onClose}>
            <T context="button that closes the dialog">Done</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
      <AlertDialog open={confirm !== null} onOpenChange={(open) => !open && setConfirm(null)}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirm === "archive"
                ? gt`Archive ${{ channel: channel.name }}?`
                : gt`Leave ${{ channel: channel.name }}?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirm === "archive"
                ? gt`It becomes read-only for everyone. Nothing is deleted, and an admin can restore it.`
                : gt`It's private, so you'll need someone in it to add you back.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              onClick={() => void (confirm === "archive" ? archive() : leave())}
            >
              {confirm === "archive" ? gt`Archive` : gt`Leave`}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </Dialog>
  );
}

const MAX_DM_SEATS = 9;

/**
 * New DM: up to nine people counting you. Confidential (end-to-end encrypted) works only one to
 * one with a person, and only when the org gave you confidential mode.
 */
export function TeamRelayNewDmDialog({
  environmentId,
  overview,
  onClose,
  onStarted,
}: {
  readonly environmentId: EnvironmentId;
  readonly overview: TeamRelayChatOverview;
  readonly onClose: () => void;
  readonly onStarted: (conversation: TeamRelayConversation) => void;
}) {
  const gt = useGT();
  const { act, failure, busy } = useTeamRelayChatAction(environmentId);
  const [filter, setFilter] = useState("");
  const [people, setPeople] = useState<ReadonlyArray<string>>([]);
  const [confidential, setConfidential] = useState(false);
  const others = otherPeople(overview);
  const candidates = others.filter((person) =>
    person.displayName.toLowerCase().includes(filter.trim().toLowerCase()),
  );
  const seats = people.length + 1;
  const full = seats >= MAX_DM_SEATS;
  const pickedBot = others.some((person) => people.includes(person.pubkey) && person.bot);
  const confidentialBlocked = !overview.confidentialMode
    ? gt`Confidential DMs are off for you. Ask an admin to turn them on.`
    : people.length > 1
      ? gt`Confidential DMs are one to one.`
      : pickedBot
        ? gt`Bots can't join confidential DMs.`
        : null;
  const useConfidential = confidential && confidentialBlocked === null;

  const start = async () => {
    if (people.length === 0) return;
    if (useConfidential) return onStarted({ _tag: "confidential", peer: people[0]! });
    const result = await act({ _tag: "startDm", people: [...people] });
    if (result?.groupId) onStarted({ _tag: "group", groupId: result.groupId });
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>New message</T>
          </DialogTitle>
          <DialogDescription>
            {useConfidential
              ? gt`Only you and this person can read it. It isn't covered by your org's records.`
              : gt`Your org can read standard DMs. Messages are kept forever and legal holds apply.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="grid gap-3">
            <Input
              autoFocus
              aria-label={gt`Find people and bots`}
              placeholder={gt`Find people and bots`}
              value={filter}
              onChange={(event) => setFilter(event.currentTarget.value)}
            />
            <p className="text-muted-foreground text-xs" role="status">
              {gt`${{ seats }} of ${{ max: MAX_DM_SEATS }} people, counting you`}
            </p>
            <div className="grid max-h-60 gap-0.5 overflow-y-auto rounded-md border p-1">
              {candidates.length === 0 ? (
                <p className="px-2 py-1 text-muted-foreground text-xs">{gt`No one matches.`}</p>
              ) : (
                candidates.map((person) => {
                  const checked = people.includes(person.pubkey);
                  return (
                    <label
                      key={person.pubkey}
                      className={cn(
                        "flex items-center gap-2 rounded-sm px-2 py-1 text-sm hover:bg-accent",
                        full && !checked && "opacity-60",
                      )}
                    >
                      <Checkbox
                        checked={checked}
                        disabled={full && !checked}
                        onCheckedChange={(next) =>
                          setPeople((current) =>
                            next === true
                              ? [...current, person.pubkey]
                              : current.filter((key) => key !== person.pubkey),
                          )
                        }
                      />
                      {person.bot ? <BotIcon aria-hidden className="size-3.5 opacity-70" /> : null}
                      <span className="flex-1 truncate">{person.displayName}</span>
                      {full && !checked ? (
                        <span className="text-muted-foreground text-xs">{gt`DM is full`}</span>
                      ) : null}
                    </label>
                  );
                })
              )}
            </div>
            {overview.confidentialMode ? (
              <div className="grid gap-1">
                <label className="flex items-center gap-2 text-sm">
                  <Switch
                    checked={useConfidential}
                    disabled={confidentialBlocked !== null}
                    onCheckedChange={setConfidential}
                  />
                  <LockIcon aria-hidden className="size-3.5 opacity-70" />
                  <T>Confidential (end-to-end encrypted)</T>
                </label>
                {confidentialBlocked !== null && people.length > 0 ? (
                  <p className="text-muted-foreground text-xs">{confidentialBlocked}</p>
                ) : null}
              </div>
            ) : null}
            {failure ? (
              <p className="text-destructive text-sm" role="alert">
                {failure}
              </p>
            ) : null}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            <T>Cancel</T>
          </Button>
          <Button disabled={busy || people.length === 0} onClick={() => void start()}>
            <T context="start a conversation">Start</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
