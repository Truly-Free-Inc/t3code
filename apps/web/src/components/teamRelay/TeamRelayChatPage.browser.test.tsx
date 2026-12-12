import {
  EnvironmentId,
  TeamRelayError,
  ThreadId,
  type TeamRelayChatHistory,
  type TeamRelayChatOverview,
  type TeamRelayThreadSharing,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { Atom } from "effect/reactivity";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { SidebarMessagingHeader, SidebarMessagingNav } from "../sidebar/SidebarMessagingNav";
import { SidebarPinnedManage } from "../sidebar/SidebarPinnedManage";
import { SidebarInset, SidebarProvider } from "../ui/sidebar";
import { TeamRelayChat } from "./TeamRelayChatPage";
import { TeamRelayShareDialogHost } from "./TeamRelayShareDialog";

const environmentId = EnvironmentId.make("laptop");
const ME = "a".repeat(64);
const BOB = "b".repeat(64);

const state = vi.hoisted(() => ({
  overview: null as TeamRelayChatOverview | null,
  history: null as TeamRelayChatHistory | null,
  live: null as unknown,
  sharing: null as TeamRelayThreadSharing | null,
  status: null as unknown,
  run: vi.fn(
    async (_value: unknown): Promise<{ _tag: string; value?: unknown; cause?: unknown }> => ({
      _tag: "Success",
      value: {},
    }),
  ),
}));

vi.mock("~/state/teamRelay", () => ({
  teamRelayEnvironment: {
    chatOverview: () => "overview",
    status: () => "status",
    chatHistory: () => "history",
    chatLive: () => "live",
    threadSharing: () => "sharing",
    chatAction: {},
    chatHistoryPage: {},
    threadShareAction: { permissionAtom: () => Atom.make(true) },
  },
}));
vi.mock("~/state/query", () => ({
  useEnvironmentQuery: (atom: "overview" | "history" | "live" | "sharing" | "status") => ({
    data: state[atom],
    isPending: false,
    error: null,
    failure: null,
    refresh: () => {},
  }),
}));
vi.mock("~/state/use-atom-command", () => ({ useAtomCommand: () => state.run }));
vi.mock("./teamRelayAvailability", () => ({
  useTeamRelayChatEnvironmentId: () => "laptop",
}));
vi.mock("./teamRelayShareDialogState", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    teamRelayShareDialogThreadAtom: Atom.make({ environmentId: "laptop", threadId: "thread-1" }),
  };
});

const overview = (patch: Partial<TeamRelayChatOverview> = {}): TeamRelayChatOverview => ({
  me: ME,
  confidentialMode: false,
  channels: [
    {
      groupId: "general",
      name: "general",
      kind: "public",
      member: true,
      members: [ME, BOB],
      lastActivityAt: 1,
    },
    {
      groupId: "dm-1",
      name: "dm",
      kind: "dm",
      member: true,
      members: [ME, BOB],
      lastActivityAt: 1,
    },
  ],
  confidentialPeers: [],
  people: [
    { pubkey: ME, displayName: "Me" },
    { pubkey: BOB, displayName: "Bob" },
  ],
  ...patch,
});

const connected = (orgRole: "member" | "admin" = "member") => ({
  state: "connected",
  identity: { orgRole },
  permissions: null,
});

const setup = (extra: Partial<typeof state> = {}) => {
  Object.assign(state, {
    status: connected(),
    overview: overview(),
    history: {
      messages: [
        {
          id: "m1",
          author: BOB,
          createdAt: 1_765_000_000,
          content: "hello",
          edited: false,
          attachments: [],
        },
      ],
      activity: [],
      hasMore: false,
    },
    live: null,
    sharing: null,
    ...extra,
  });
  state.run.mockReset();
  state.run.mockImplementation(async () => ({ _tag: "Success", value: {} }));
};

function MessagingSidebar() {
  const [query, setQuery] = useState("");
  return (
    <aside aria-label="Main sidebar" className="w-64 shrink-0">
      <SidebarMessagingHeader
        searchQuery={query}
        onSearchQueryChange={setQuery}
        onNavigate={() => {}}
      />
      <SidebarMessagingNav searchQuery={query} onNavigate={() => {}} />
      <SidebarPinnedManage mode="messaging" onNavigate={() => {}} />
    </aside>
  );
}

const renderAt = async (conversation: string, width = 1280) => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(width, 800);
  // As the app lays it out: the main sidebar in Messaging mode, then the page.
  const screen = await render(
    <SidebarProvider>
      <MessagingSidebar />
      <SidebarInset className="h-dvh min-h-0 overflow-hidden">
        <TeamRelayChat environmentId={environmentId} />
      </SidebarInset>
    </SidebarProvider>,
    { router: conversation ? `/messaging/chat?c=${conversation}` : "/messaging/chat" },
  );
  return {
    [Symbol.asyncDispose]: async () => {
      await screen[Symbol.asyncDispose]();
      await page.viewport(viewport.width, viewport.height);
    },
  };
};
const post = (content: string, extra: Record<string, unknown> = {}) => ({
  environmentId,
  input: {
    _tag: "post",
    groupId: "general",
    content,
    clientOperationId: expect.stringMatching(/^[A-Za-z0-9_-]{8,64}$/),
    ...extra,
  },
});

describe("TeamRelayChatPage", () => {
  it("lists conversations and sends a message only when submitted", async () => {
    setup();
    await using _ = await renderAt("g:general");
    await expect.element(page.getByRole("link", { name: "general" })).toBeVisible();
    await expect.element(page.getByText("hello")).toBeVisible();
    await userEvent.fill(page.getByRole("textbox", { name: "Message #general" }), "hi Bob");
    expect(state.run).not.toHaveBeenCalledWith(post("hi Bob"));
    await userEvent.keyboard("{Enter}");
    expect(state.run).toHaveBeenCalledWith(post("hi Bob"));
  });

  it("says the org can read a standard DM and hides confidential DMs without confidential mode", async () => {
    setup();
    await using _ = await renderAt("g:dm-1");
    await expect
      .element(
        page.getByText(
          "Your org can read standard DMs. Messages are kept forever and legal holds apply.",
        ),
      )
      .toBeVisible();
    expect(page.getByText("Confidential", { exact: true }).elements()).toHaveLength(0);
  });

  it("marks a confidential DM end-to-end encrypted and sends it as one", async () => {
    setup({
      overview: overview({ confidentialMode: true }),
      history: { messages: [], activity: [], hasMore: false },
    });
    await using _ = await renderAt(`c:${BOB}`);
    await expect.element(page.getByText("End-to-end encrypted")).toBeVisible();
    await expect.element(page.getByText("Confidential", { exact: true })).toBeVisible();
    expect(page.getByRole("button", { name: /Attach files/ }).elements()).toHaveLength(0);
    await userEvent.fill(page.getByRole("textbox", { name: "Message Bob" }), "secret");
    await userEvent.click(page.getByRole("button", { name: "Send" }));
    expect(state.run).toHaveBeenCalledWith({
      environmentId,
      input: {
        _tag: "sendConfidential",
        peer: BOB,
        content: "secret",
        clientOperationId: expect.any(String),
      },
    });
  });

  it("shows the relay's refusal in its own words", async () => {
    setup();
    state.run.mockImplementation(async () => ({
      _tag: "Failure",
      cause: Cause.fail(
        new TeamRelayError({
          reason: "refused",
          detail: "guests can message only their channel's members",
        }),
      ),
    }));
    await using _ = await renderAt("g:general");
    await userEvent.fill(page.getByRole("textbox", { name: "Message #general" }), "hi");
    await userEvent.keyboard("{Enter}");
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("guests can message only their channel's members");
  });

  it("offers a view-level share no composer, and a prompt-level share prompts the agent", async () => {
    const thread = {
      groupId: "t3-abc",
      name: "Fix the login bug",
      kind: "t3_thread" as const,
      member: true,
      members: [],
      lastActivityAt: 1,
    };
    setup({ overview: overview({ channels: [{ ...thread, level: "view" }] }) });
    {
      await using _ = await renderAt("g:t3-abc");
      await expect
        .element(page.getByText("Your level lets you read this thread only."))
        .toBeVisible();
      expect(page.getByRole("textbox", { name: /^Message/ }).elements()).toHaveLength(0);
    }
    setup({ overview: overview({ channels: [{ ...thread, level: "prompt" }] }) });
    await using _ = await renderAt("g:t3-abc");
    await userEvent.click(page.getByRole("button", { name: "Comment" }));
    await userEvent.fill(page.getByRole("textbox", { name: "Prompt for the agent" }), "add a test");
    await userEvent.keyboard("{Enter}");
    expect(state.run).toHaveBeenCalledWith({
      environmentId,
      input: { _tag: "threadAction", groupId: "t3-abc", action: "send_prompt", text: "add a test" },
    });
    expect(page.getByRole("button", { name: "Approve" }).elements()).toHaveLength(0);
  });

  it("badges a bot, and lets only the asker answer its Yes/No in the bot's thread", async () => {
    const HELPER = "c".repeat(64);
    const question = (askers: ReadonlyArray<string>) => ({
      id: "m2",
      author: HELPER,
      createdAt: 1_765_000_000,
      content: "Me, may I go ahead?",
      edited: false,
      attachments: [],
      approval: { groupId: "t3-bot", requestId: "request-1", askers },
    });
    const people = [
      { pubkey: ME, displayName: "Me" },
      { pubkey: BOB, displayName: "Bob" },
      { pubkey: HELPER, displayName: "Helper", bot: true as const },
    ];
    setup({
      overview: overview({ people }),
      history: { messages: [question([BOB])], activity: [], hasMore: false },
    });
    {
      await using _ = await renderAt("g:general");
      await expect.element(page.getByText("Bot", { exact: true })).toBeVisible();
      await expect.element(page.getByRole("button", { name: "Yes" })).toBeDisabled();
    }
    setup({
      overview: overview({ people }),
      history: { messages: [question([ME])], activity: [], hasMore: false },
    });
    await using _ = await renderAt("g:general");
    await userEvent.click(page.getByRole("button", { name: "Yes" }));
    expect(state.run).toHaveBeenCalledWith({
      environmentId,
      input: {
        _tag: "threadAction",
        groupId: "t3-bot",
        action: "answer_approval",
        requestId: "request-1",
        decision: "accept",
      },
    });
  });
});

describe("Messaging collaboration", () => {
  const mine = (id: string, content: string, extra: Record<string, unknown> = {}) => ({
    id,
    author: ME,
    createdAt: 1_765_000_100,
    content,
    edited: false,
    attachments: [],
    ...extra,
  });

  it("has one rail: channels and DMs sit in the main sidebar, with no second column", async () => {
    setup();
    await using _ = await renderAt("g:general");
    const rail = page.getByRole("complementary", { name: "Main sidebar" });
    const lists = page.getByRole("navigation", { name: "Conversations" });
    expect(lists.elements()).toHaveLength(1);
    await expect.element(rail.getByRole("navigation", { name: "Conversations" })).toBeVisible();
    await expect.element(rail.getByText("Channels")).toBeVisible();
    const channel = rail.getByRole("link", { name: "general" });
    await expect.element(channel).toHaveAttribute("aria-current", "page");
    await expect.element(rail.getByText("Direct messages")).toBeVisible();
    const dm = rail.getByRole("link", { name: "Bob" });
    const main = page.getByRole("main");
    await userEvent.fill(rail.getByRole("searchbox", { name: "Search messaging" }), "bo");
    expect(channel.elements()).toHaveLength(0);
    await userEvent.click(dm);
    await expect.element(dm).toHaveAttribute("aria-current", "page");
    await expect.element(main.getByRole("heading", { name: "Bob" })).toBeVisible();
    await expect.element(main.getByRole("textbox", { name: "Message Bob" })).toBeVisible();
    await userEvent.click(rail.getByRole("button", { name: "Clear messaging search" }));
    await userEvent.click(channel);
    await expect.element(main.getByRole("textbox", { name: "Message #general" })).toBeVisible();
    expect(page.getByRole("dialog").elements()).toHaveLength(0);
    expect(page.getByRole("navigation", { name: "Messaging sections" }).elements()).toHaveLength(0);
  });

  it("goes back to the conversation list below 768px", async () => {
    setup();
    await using _ = await renderAt("g:general", 375);
    await expect.element(page.getByText("hello")).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Back to conversations" }));
    await expect.element(page.getByText("Pick a channel or conversation")).toBeVisible();
  });

  it("lists Manage pages in the rail only for the roles the relay allows", async () => {
    setup({ status: connected("admin") });
    await using _ = await renderAt("");
    const manage = page.getByRole("list", { name: "Manage Messaging" });
    await expect.element(manage.getByText("Org & migration")).toBeVisible();
    await expect.element(manage.getByText("People")).toBeVisible();
  });

  it("greets with a way to start when no conversation is open", async () => {
    setup();
    await using _ = await renderAt("");
    await expect.element(page.getByText("Pick a channel or conversation")).toBeVisible();
    await userEvent.click(page.getByRole("main").getByRole("button", { name: "Browse channels" }));
    await expect.element(page.getByRole("switch", { name: "Show archived" })).toBeVisible();
  });

  it("autocompletes an @mention and tags the person on send", async () => {
    setup();
    await using _ = await renderAt("g:general");
    const box = page.getByRole("textbox", { name: "Message #general" });
    await userEvent.fill(box, "hi @Bo");
    await expect.element(page.getByRole("option", { name: "Bob" })).toBeVisible();
    await userEvent.keyboard("{Enter}");
    await expect.element(box).toHaveValue("hi @Bob ");
    await userEvent.keyboard("{Enter}");
    expect(state.run).toHaveBeenCalledWith(post("hi @Bob", { mentions: [BOB] }));
  });

  it("opens a thread, replies in it and also sends to the channel", async () => {
    setup({
      history: {
        messages: [
          {
            id: "root",
            author: BOB,
            createdAt: 1_765_000_000,
            content: "deploy?",
            edited: true,
            attachments: [],
          },
          { ...mine("r1", "thread only reply"), rootId: "root" },
        ],
        activity: [],
        hasMore: false,
      },
    });
    await using _ = await renderAt("g:general");
    await expect.element(page.getByText("(edited)")).toBeVisible();
    expect(page.getByText("thread only reply").elements()).toHaveLength(0);
    await userEvent.click(page.getByRole("button", { name: "1 reply" }));
    const thread = page.getByRole("complementary", { name: "Thread" });
    await expect.element(thread.getByText("thread only reply")).toBeVisible();
    await userEvent.fill(thread.getByRole("textbox", { name: "Reply in thread" }), "yes");
    await userEvent.click(thread.getByRole("checkbox"));
    await userEvent.click(thread.getByRole("button", { name: "Reply", exact: true }));
    expect(state.run).toHaveBeenCalledWith(post("yes", { rootId: "root", alsoToChannel: true }));
    await userEvent.click(thread.getByRole("textbox", { name: "Reply in thread" }));
    await userEvent.keyboard("{Escape}");
    expect(page.getByRole("complementary", { name: "Thread" }).elements()).toHaveLength(0);
  });

  it("removes a message only after confirming, and marks removed ones", async () => {
    setup({
      history: { messages: [mine("m9", "oops")], activity: [], hasMore: false },
      live: { messages: [], deleted: new Set(["gone"]), activity: [], pings: {} },
    });
    await using _ = await renderAt("g:general");
    await userEvent.click(page.getByRole("button", { name: "Message actions" }));
    await userEvent.click(page.getByRole("menuitem", { name: "Remove" }));
    expect(state.run).not.toHaveBeenCalledWith(
      expect.objectContaining({ input: expect.objectContaining({ _tag: "delete" }) }),
    );
    await userEvent.click(page.getByRole("button", { name: "Remove", exact: true }));
    expect(state.run).toHaveBeenCalledWith({
      environmentId,
      input: { _tag: "delete", groupId: "general", eventId: "m9" },
    });
  });

  it("locks an archived channel and offers an org admin Restore", async () => {
    setup({
      overview: overview({
        channels: [
          {
            groupId: "general",
            name: "general",
            kind: "public",
            member: true,
            members: [ME, BOB],
            lastActivityAt: 1,
            archived: true,
          },
        ],
      }),
      status: connected("admin"),
    });
    await using _ = await renderAt("g:general");
    await expect
      .element(page.getByText("This channel is archived.", { exact: false }))
      .toBeVisible();
    expect(page.getByRole("textbox", { name: /^Message/ }).elements()).toHaveLength(0);
    await userEvent.click(page.getByRole("button", { name: "Restore channel" }));
    expect(state.run).toHaveBeenCalledWith({
      environmentId,
      input: { _tag: "restoreChannel", groupId: "general" },
    });
  });

  it("searches Messaging from Mod+F and jumps to a hit", async () => {
    setup();
    state.run.mockImplementation(async (value) => {
      const input = (value as { input: { _tag: string } }).input;
      if (input._tag === "fetchAround") {
        return {
          _tag: "Success",
          value: {
            around: {
              messages: [mine("m0", "Only in general")],
              activity: [],
              hasMore: false,
            },
          },
        };
      }
      return input._tag === "search"
        ? {
            _tag: "Success",
            value: {
              found: [
                {
                  groupId: "general",
                  message: {
                    id: "m1",
                    author: BOB,
                    createdAt: 1_765_000_000,
                    content: "hello",
                    edited: false,
                    attachments: [],
                  },
                },
              ],
            },
          }
        : { _tag: "Success", value: {} };
    });
    await using _ = await renderAt("g:general");
    await expect.element(page.getByText("hello")).toBeVisible();
    await userEvent.keyboard("{ControlOrMeta>}f{/ControlOrMeta}");
    const box = page.getByRole("textbox", { name: "Search messages" });
    await expect.element(box).toBeVisible();
    await userEvent.fill(box, "hello");
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByRole("option")).toBeVisible();
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByText("Only in general")).toBeVisible();
    await userEvent.click(page.getByRole("link", { name: "Bob" }));
    await expect.element(page.getByRole("textbox", { name: "Message Bob" })).toBeVisible();
    expect(page.getByText("Only in general").elements()).toHaveLength(0);
    expect(state.run).toHaveBeenCalledWith({
      environmentId,
      input: {
        _tag: "fetchAround",
        around: {
          conversation: { _tag: "group", groupId: "general" },
          eventId: "m1",
          before: 25,
          after: 25,
        },
      },
    });
  });
});

describe("TeamRelayShareDialog", () => {
  it("changes a share's level, revokes it, and warns before giving full access", async () => {
    setup({
      sharing: {
        groupId: "t3-abc",
        shares: [{ subjectType: "person", subjectId: "p-bob", level: "view" }],
        people: [{ personId: "p-bob", displayName: "Bob", level: "view" }],
        candidates: { people: [], groups: [], channels: [{ id: "c-1", name: "launch" }] },
        caps: null,
      },
    });
    await using _ = await render(<TeamRelayShareDialogHost />, { router: false });
    await expect.element(page.getByRole("combobox", { name: "Level for Bob" })).toBeVisible();
    await userEvent.click(page.getByRole("combobox", { name: "Level for Bob" }));
    await userEvent.click(page.getByRole("option", { name: "Prompt" }));
    expect(state.run).toHaveBeenLastCalledWith({
      environmentId,
      input: {
        _tag: "share",
        threadId: ThreadId.make("thread-1"),
        subjectType: "person",
        subjectId: "p-bob",
        level: "prompt",
      },
    });
    await userEvent.click(page.getByRole("button", { name: "Revoke" }));
    expect(state.run).toHaveBeenLastCalledWith({
      environmentId,
      input: { _tag: "unshare", threadId: "thread-1", subjectType: "person", subjectId: "p-bob" },
    });
    expect(page.getByText("Full access lets them", { exact: false }).elements()).toHaveLength(0);
    await userEvent.click(page.getByRole("combobox", { name: "Level", exact: true }));
    await userEvent.click(page.getByRole("option", { name: "Full" }));
    await expect.element(page.getByText("Full access lets them", { exact: false })).toBeVisible();
    await expect
      .element(page.getByText("There's no one of this kind you can share with."))
      .toBeVisible();
    await userEvent.click(page.getByRole("combobox", { name: "Share with" }));
    await userEvent.click(page.getByRole("option", { name: "Channel" }));
    await userEvent.click(page.getByRole("combobox", { name: "Who" }));
    await userEvent.click(page.getByRole("option", { name: "#launch" }));
    await userEvent.click(page.getByRole("button", { name: "Share", exact: true }));
    expect(state.run).toHaveBeenLastCalledWith({
      environmentId,
      input: {
        _tag: "share",
        threadId: ThreadId.make("thread-1"),
        subjectType: "channel",
        subjectId: "c-1",
        level: "full",
      },
    });
  });
});
