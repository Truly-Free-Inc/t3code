import {
  parsePingSearch,
  pingSearchChoices,
  pingChoiceToken,
  pingSuggestions,
  replacePingChips,
  type PingChoices,
} from "@t3tools/client-runtime/state/ping-search";
import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { teamRelayFailure } from "@t3tools/client-runtime/state/team-relay";
import type { TeamRelayChatSearchHit } from "@t3tools/contracts/teamRelayChat";
import { T, useGT, useMessages } from "gt-react";
import { XIcon, FileIcon } from "lucide-react";
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { teamRelayEnvironment } from "~/state/teamRelay";
import { useAtomCommand } from "~/state/use-atom-command";
import { useEnvironmentQuery } from "~/state/query";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../ui/dialog";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import type { SearchProps } from "../TeamRelaySearchDialog";
import { channelTitle, displayName } from "../teamRelayChat.logic";
import { PingDirectoryPeople } from "./PingDirectory";
import { SearchHits } from "./PingSearchHits";

type Parsed = ReturnType<typeof parsePingSearch>;
type Tab = "messages" | "files" | "people";
type Answer = {
  key: string;
  hits: readonly TeamRelayChatSearchHit[];
  partial?: boolean;
  error?: string;
};
export function PingSearch({ files, ...props }: SearchProps & { files: boolean }) {
  const { environmentId, overview, currentGroupId, onClose, onJump, initialQuery } = props;
  const gt = useGT();
  const allowed = useAtomValue(teamRelayEnvironment.chatAction.permissionAtom(environmentId));
  const choices = pingSearchChoices(overview);
  const [selected, setTab] = useState<Tab>("messages");
  const tab = selected === "files" && !files ? "messages" : selected;
  const [text, setText] = useState(() => {
    const current = choices.in.find((c) => c.id === currentGroupId);
    return initialQuery || (current ? pingChoiceToken("in", choices.in, current) + " " : "");
  });
  const parsed = parsePingSearch(text, choices);
  const [plain, setPlain] = useState("");
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const resultsId = useId();
  const [answer, setAnswer] = useState<Answer | null>(null);
  const search = allowed && tab === "messages" ? parsed.input : null;
  const key = JSON.stringify(search);
  const result = answer?.key === key ? answer : null;
  const run = useAtomCommand(teamRelayEnvironment.chatAction, { reportFailure: false });
  const request = useEffectEvent(async (signal: AbortSignal) => {
    if (!search) return;
    const response = await run({ environmentId, input: { _tag: "search", search } }, { signal });
    if (signal.aborted) return;
    setAnswer(
      response._tag === "Success"
        ? { key, hits: response.value.found ?? [], partial: response.value.searchPartial === true }
        : {
            key,
            hits: [],
            error: teamRelayFailure(squashAtomCommandFailure(response)) ?? gt`Search failed.`,
          },
    );
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Debounce relay queries and abort stale results on changes or close.
  useEffect(() => {
    if (key === "null") return;
    const controller = new AbortController();
    const timer = setTimeout(() => void request(controller.signal), 200);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [key]);
  const set = (value: string) => {
    setText(value);
    setActive(0);
  };
  const jump = (hit: TeamRelayChatSearchHit) => {
    onJump(hit.groupId, hit.message.id);
    onClose();
  };
  const [today] = useState(() => new Date());
  const date = [
    today.getFullYear(),
    String(today.getMonth() + 1).padStart(2, "0"),
    String(today.getDate()).padStart(2, "0"),
  ].join("-");
  const suggestions = tab === "messages" ? pingSuggestions(text, choices, parsed.chips, date) : [];
  const tabs: { id: Tab; label: string }[] = [
    { id: "messages", label: gt`Messages` },
    { id: "files", label: gt`Files` },
    { id: "people", label: gt`People` },
  ];
  const label =
    tab === "messages"
      ? gt`Search messages`
      : tab === "files"
        ? gt`Search files by name`
        : gt`Search people`;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            <T>Search Ping</T>
          </DialogTitle>
          <DialogDescription>
            <T>Search conversations you can read. Confidential DMs are excluded.</T>
          </DialogDescription>
          <div className="flex gap-1">
            {tabs
              .filter((t) => t.id !== "files" || files)
              .map(({ id, label }) => (
                <Button
                  key={id}
                  size="sm"
                  variant={tab === id ? "secondary" : "ghost"}
                  aria-pressed={tab === id}
                  onClick={() => {
                    if (tab === "messages") setPlain(parsed.query);
                    setTab(id);
                    setActive(0);
                    input.current?.focus();
                  }}
                >
                  {label}
                </Button>
              ))}
          </div>
          <Input
            ref={input}
            autoFocus
            aria-label={label}
            role={tab === "messages" ? "combobox" : undefined}
            aria-expanded={tab === "messages" ? Boolean(result?.hits.length) : undefined}
            aria-controls={result?.hits.length ? resultsId : undefined}
            aria-activedescendant={result?.hits[active] ? resultsId + "-" + active : undefined}
            placeholder={
              tab === "messages" ? gt`Search messages or type from:, in: or has:` : label
            }
            value={tab === "messages" ? text : plain}
            onChange={(e) =>
              tab === "messages" ? set(e.currentTarget.value) : setPlain(e.currentTarget.value)
            }
            onKeyDown={(e) => {
              if (tab !== "messages" || e.nativeEvent.isComposing) return;
              const hits = result?.hits ?? [];
              if (e.key === "Enter" && hits[active]) {
                e.preventDefault();
                jump(hits[active]);
              }
              if ((e.key === "ArrowDown" || e.key === "ArrowUp") && hits.length) {
                e.preventDefault();
                const index =
                  (active + (e.key === "ArrowDown" ? 1 : -1) + hits.length) % hits.length;
                setActive(index);
                e.currentTarget.ownerDocument
                  .getElementById(resultsId + "-" + index)
                  ?.scrollIntoView({ block: "nearest" });
              }
            }}
          />
        </DialogHeader>
        <DialogPanel>
          {!allowed ? (
            <p role="alert">
              <T>You don’t have permission to search Ping on this computer.</T>
            </p>
          ) : tab === "messages" ? (
            <div className="grid gap-3">
              {suggestions.length ? (
                <div className="flex flex-wrap gap-1">
                  {suggestions.map((s) => (
                    <Button
                      key={s.text}
                      size="xs"
                      variant="outline"
                      onClick={() => {
                        set(s.text);
                        input.current?.focus();
                      }}
                    >
                      {s.label}
                    </Button>
                  ))}
                </div>
              ) : null}
              <Filters {...{ choices, parsed, text, set }} />
              {parsed.invalid ? (
                <p role="status" className="text-sm text-messaging-muted">
                  {parsed.query.length > 256
                    ? gt`Search for up to 256 characters.`
                    : gt`Check the highlighted filters and date range. Use YYYY-MM-DD for dates.`}
                </p>
              ) : null}
              {search && !result ? (
                <p role="status">
                  <T>Searching…</T>
                </p>
              ) : null}
              {result?.partial ? (
                <p role="status" className="text-messaging-muted text-sm">
                  <T>
                    Partial results. Older messages or reactions may be missing. Narrow the date
                    range to check further back.
                  </T>
                </p>
              ) : null}
              {result?.error ? (
                <p role="alert">{result.error}</p>
              ) : result?.hits.length === 0 ? (
                <p role="status">
                  <T>No matching messages.</T>
                </p>
              ) : null}
              {result?.hits.length ? (
                <SearchHits
                  resultsId={resultsId}
                  {...{ active, setActive, overview, jump }}
                  hits={result.hits}
                  searched={parsed.query}
                />
              ) : null}
            </div>
          ) : tab === "people" ? (
            <PingDirectoryPeople {...{ environmentId, overview, onClose }} query={plain} />
          ) : (
            <Files {...props} query={plain} />
          )}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

function Filters({
  choices,
  parsed,
  text,
  set,
}: {
  choices: PingChoices;
  parsed: Parsed;
  text: string;
  set: (value: string) => void;
}) {
  const gt = useGT();
  const { chips } = parsed;
  return (
    <div className="grid gap-2">
      <div className="grid grid-cols-2 gap-2">
        {(["from", "in"] as const).map((key) => (
          <label key={key} className="grid min-w-0 gap-1 text-xs">
            {key === "from" ? gt`From` : gt`In`}
            <select
              className="h-8 min-w-0 rounded-md border bg-background px-2 text-sm"
              value={chips.find((c) => c.key === key && c.valid)?.value ?? ""}
              onChange={(e) => {
                const choice = choices[key].find((c) => c.id === e.currentTarget.value);
                set(
                  replacePingChips(
                    text,
                    chips.filter((c) => c.key === key),
                    choice ? pingChoiceToken(key, choices[key], choice) : "",
                  ),
                );
              }}
            >
              <option value="">{key === "from" ? gt`Anyone` : gt`Everywhere`}</option>
              {choices[key].map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
        ))}
      </div>
      <div className="grid gap-2 sm:grid-cols-3">
        {(["after", "before", "on"] as const).map((key) => (
          <label key={key} className="grid min-w-0 gap-1 text-xs">
            {key === "after" ? gt`After` : key === "before" ? gt`Before` : gt`On`}
            <Input
              type="date"
              value={chips.find((c) => c.key === key && c.valid)?.value ?? ""}
              onChange={(e) => {
                const value = e.currentTarget.value;
                set(
                  replacePingChips(
                    text,
                    chips.filter(
                      (c) =>
                        c.key === key ||
                        c.key === "on" ||
                        (key === "on" && (c.key === "before" || c.key === "after")),
                    ),
                    value ? key + ":" + value : "",
                  ),
                );
              }}
            />
          </label>
        ))}
      </div>
      <div className="flex flex-wrap gap-1">
        {(
          [
            ["has:file", gt`Has file`],
            ["has:link", gt`Has link`],
            ["has:reaction", gt`Has reaction`],
            ["is:thread", gt`Thread replies`],
          ] as const
        ).map(([token, label]) => {
          const matching = chips.filter((c) => c.raw.toLowerCase() === token);
          return (
            <Button
              key={token}
              size="xs"
              variant={matching.length ? "secondary" : "outline"}
              aria-pressed={matching.length > 0}
              onClick={() => set(replacePingChips(text, matching, matching.length ? "" : token))}
            >
              {label}
            </Button>
          );
        })}
      </div>
      {chips.length ? (
        <div className="flex flex-wrap gap-1">
          {chips.map((chip) => (
            <Button
              key={chip.start}
              size="xs"
              variant={chip.valid ? "secondary" : "destructive-outline"}
              className="max-w-full"
              aria-label={gt`Remove ${{ filter: chip.raw }}`}
              onClick={() => set(replacePingChips(text, [chip]))}
            >
              <span className="truncate">{chip.raw}</span>
              <XIcon aria-hidden />
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function Files({
  environmentId,
  overview,
  query,
  onJump,
  onClose,
}: SearchProps & { query: string }) {
  const messages = useMessages();
  const [ready, setReady] = useState("");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Debounce remote file scans while the user types.
  useEffect(() => {
    const timer = setTimeout(() => setReady(query.trim()), 200);
    return () => clearTimeout(timer);
  }, [query]);
  const files = useEnvironmentQuery(
    ready === query.trim() && ready.length <= 200
      ? teamRelayEnvironment.pingFilesList({ environmentId, input: { query: ready, limit: 50 } })
      : null,
    messages,
  );
  if (query.trim().length > 200)
    return (
      <p role="status">
        <T>Use up to 200 characters for a file name.</T>
      </p>
    );
  if (files.error) return <p role="alert">{files.error}</p>;
  if (!files.data || ready !== query.trim())
    return (
      <p role="status">
        <T>Searching…</T>
      </p>
    );
  return (
    <div className="grid gap-1">
      {files.data.hasMore ? (
        <p role="status" className="text-sm text-messaging-muted">
          <T>Partial results. Open Files to load older messages.</T>
        </p>
      ) : null}
      {!files.data.files.length ? (
        <p role="status">
          <T>No matching files.</T>
        </p>
      ) : null}
      {files.data.files.map((file) => {
        const channel = overview.channels.find((c) => c.groupId === file.groupId);
        return (
          <button
            key={file.groupId + file.messageId + file.sha256}
            type="button"
            className="flex items-center gap-3 rounded-md p-2 text-left hover:bg-messaging-selected focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            onClick={() => {
              onJump(file.groupId, file.messageId);
              onClose();
            }}
          >
            <FileIcon className="size-5" aria-hidden />
            <span className="grid min-w-0">
              <span dir="auto" className="truncate font-medium text-sm">
                {file.name}
              </span>
              <span dir="auto" className="truncate text-messaging-muted text-xs">
                {channel ? channelTitle(channel, overview) : file.groupId} ·{" "}
                {displayName(file.author, overview.people)}
              </span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
