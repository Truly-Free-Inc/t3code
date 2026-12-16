import { BotId, EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import type { BotTarget, HandoffPlan } from "./sendToBot.logic";
import {
  SendToBotDialogView,
  SendToBotPortProvider,
  SendToBotSelectionArea,
  type HandoffDelivery,
  type SendToBotPort,
} from "./SendToBot";

const ENV = EnvironmentId.make("env-fixture");

const local = (id: string, name: string, extra: Partial<BotTarget> = {}): BotTarget =>
  ({
    kind: "local",
    id: `local:${ENV}:${id}`,
    environmentId: ENV,
    botId: BotId.make(id),
    name,
    botKind: "personal",
    detail: { server: id === "bot-a" ? "Home Mac" : "Laptop" },
    ineligible: null,
    ...extra,
  }) as BotTarget;

const relay = (pubkey: string, name: string, extra: Partial<BotTarget> = {}): BotTarget =>
  ({
    kind: "relay",
    id: `relay:${ENV}:${pubkey}`,
    environmentId: ENV,
    pubkey,
    name,
    botKind: "team",
    detail: { owner: "Fixture Owner", mine: false, host: "abcd1234" },
    ineligible: null,
    ...extra,
  }) as BotTarget;

const HANDOFF = {
  source: {
    area: "Work",
    module: "Tickets",
    itemRef: "#9001",
    title: "Fixture ticket",
    section: "Description",
    links: [],
  },
  selectedText: "Exact   spacing\nkept",
};

function fakePort(
  targets: ReadonlyArray<BotTarget>,
  options: {
    readonly drafts?: Readonly<Record<string, string>>;
    readonly results?: HandoffDelivery[];
  } = {},
) {
  const calls: Array<{ target: string; plan: HandoffPlan; operationId: string }> = [];
  const results = [...(options.results ?? [])];
  const port: SendToBotPort = {
    targets,
    loading: false,
    loadErrors: [],
    readDraft: (target) => (target.kind === "local" ? (options.drafts?.[target.id] ?? "") : null),
    deliver: async (target, plan, operationId) => {
      calls.push({ target: target.id, plan, operationId });
      return results.shift() ?? { ok: true, sent: plan.send !== null };
    },
  };
  return { port, calls };
}

const view = (port: SendToBotPort) => (
  <SendToBotDialogView open onOpenChange={() => {}} handoff={HANDOFF} port={port} />
);

describe("SendToBotDialogView", () => {
  it("sends nothing until a bot is picked and Send is pressed, then sends to that bot's id", async () => {
    const { port, calls } = fakePort([local("bot-a", "Scout"), local("bot-b", "Scout")]);
    await using _ = await render(view(port));
    await expect
      .element(page.getByLabelText("Text to send"))
      .toHaveTextContent("Exact spacing kept");
    await expect.element(page.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
    expect(calls).toEqual([]);

    await expect.element(page.getByText("On Laptop")).toBeVisible();
    await page.getByRole("radio").nth(1).click();
    await page.getByRole("textbox").fill("Summarize this");
    await page.getByRole("button", { name: "Send to Scout" }).click();

    await expect
      .element(page.getByRole("status"))
      .toHaveTextContent("Sent to Scout. It's open beside Work and starts on it now.");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.target).toBe(`local:${ENV}:bot-b`);
    expect(calls[0]?.plan.send).toContain("Summarize this");
    expect(calls[0]?.plan.send).toContain("```text\nExact   spacing\nkept\n```");
  });

  it("shows why a bot can't be picked and keeps it disabled", async () => {
    const { port } = fakePort([
      local("bot-a", "Off bot", { ineligible: "bot-disabled" }),
      relay("pk-1", "Pending bot", { ineligible: "relay-bot-pending" }),
    ]);
    await using _ = await render(view(port));
    await expect
      .element(page.getByText("Turned off. Turn it on in its settings to send to it."))
      .toBeVisible();
    await expect.element(page.getByText("Waiting for an admin's approval.")).toBeVisible();
    await expect.element(page.getByRole("radio").first()).toBeDisabled();
  });

  it("keeps an existing draft and lets the person add the handoff to it instead of sending", async () => {
    const target = local("bot-a", "Scout");
    const { port, calls } = fakePort([target], { drafts: { [target.id]: "half-written idea" } });
    await using _ = await render(view(port));
    await page.getByRole("radio", { name: /Scout/ }).click();
    await expect.element(page.getByText("Scout already has an unsent draft")).toBeVisible();
    await page.getByText("Don't send yet: add this to the end of my draft").click();
    await page.getByRole("button", { name: "Add to Scout's draft" }).click();

    await expect
      .element(page.getByRole("status"))
      .toHaveTextContent(
        "Added to your draft for Scout. Nothing was sent; review it beside Work and send when ready.",
      );
    expect(calls[0]?.plan.send).toBeNull();
    expect(calls[0]?.plan.draft.startsWith("half-written idea\n\n")).toBe(true);
  });

  it("shows a refused or failed delivery and retries with the same operation id", async () => {
    const { port, calls } = fakePort([relay("pk-1", "Helpdesk")], {
      results: [
        {
          ok: false,
          message:
            "Your conversation with Helpdesk is open, but the message was not posted: relay down",
        },
        { ok: true, sent: true },
      ],
    });
    await using _ = await render(view(port));
    await page.getByRole("radio", { name: /Helpdesk/ }).click();
    await page.getByRole("button", { name: "Send to Helpdesk" }).click();
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent(
        "Your conversation with Helpdesk is open, but the message was not posted: relay down",
      );
    await expect.element(page.getByRole("status")).not.toBeInTheDocument();

    await page.getByRole("button", { name: "Send to Helpdesk" }).click();
    await expect
      .element(page.getByRole("status"))
      .toHaveTextContent(
        "Posted to Helpdesk over Messaging. The conversation is open beside Work; the bot answers when its computer is online.",
      );
    expect(calls).toHaveLength(2);
    expect(calls[1]?.operationId).toBe(calls[0]?.operationId);
  });
});

describe("SendToBotSelectionArea", () => {
  it("offers the exact selected text with its section and item context", async () => {
    const { port, calls } = fakePort([local("bot-a", "Scout")]);
    await using _ = await render(
      <SendToBotPortProvider port={port}>
        <SendToBotSelectionArea
          source={{
            area: "Work",
            module: "Tickets",
            itemRef: "TKT-7",
            title: "Fixture",
            links: [],
          }}
          defaultSection="Ticket"
        >
          <p data-bot-handoff-section="Description" style={{ whiteSpace: "pre-wrap" }}>
            {"Before the fixture  passage\n\tindented after."}
          </p>
          <p data-bot-handoff-section="Reply by Fixture Person">Unrelated reply.</p>
        </SendToBotSelectionArea>
      </SendToBotPortProvider>,
    );
    const paragraph = document.querySelector('[data-bot-handoff-section="Description"]')!;
    const text = paragraph.firstChild!;
    const range = document.createRange();
    range.setStart(text, 7);
    range.setEnd(text, 36);
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(range);

    await page.getByRole("toolbar", { name: "Selection actions" }).getByRole("button").click();
    await expect.element(page.getByText("Tickets TKT-7 · Description")).toBeVisible();
    await page.getByRole("radio", { name: /Scout/ }).click();
    await page.getByRole("button", { name: "Send to Scout" }).click();

    await expect.element(page.getByRole("status")).toBeVisible();
    expect(calls[0]?.plan.send).toContain("Section: Description");
    expect(calls[0]?.plan.send).toContain("Work · Tickets TKT-7: Fixture");
    expect(calls[0]?.plan.send).toContain(
      `\`\`\`text\n${paragraph.textContent!.slice(7, 36)}\n\`\`\``,
    );
    expect(paragraph.textContent!.slice(7, 36)).toBe("the fixture  passage\n\tindente");
  });
});
