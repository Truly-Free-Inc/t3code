import "~/index.css";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { voiceSession } from "@t3tools/client-runtime/state/voice-studio";
import { VoiceStudioView } from "./VoiceStudioPanel";
const env = EnvironmentId.make("local");

it("keeps a selected audition private and uses the locked voice without enabling Tandem", async () => {
  const calls: unknown[] = [];
  const studio = voiceSession(
    async (input) => {
      calls.push(input);
      const status = {
        voices: ["af_heart"],
        voice: "af_heart",
        version: 1,
        tandem: false,
        live: true,
        release: "release",
        designEngines: ["qwenDesign"],
        cloneEngines: ["turbo"],
      } as const;
      switch (input.op) {
        case "status":
          return status;
        case "readBrief":
          return { voice: input.voice, description: "", language: "", accent: "", version: 0 };
        case "design":
          return {
            jobs: [1, 2].map((take) => ({
              id: "take-" + take,
              kind: "design" as const,
              engine: input.engine,
              take,
              state: "succeeded" as const,
              created: 1800000000,
              expires: 1800604800,
              voice: null,
              size: 48044,
              release: "release",
            })),
          };
        case "lock":
          return {
            ...status,
            profiles: [{ name: input.name, id: "winner", live: true, engine: input.engine }],
          };
        default:
          return { jobs: [] };
      }
    },
    () => null,
    "thread",
  );
  const previous = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(previous.width, previous.height),
  };
  await page.viewport(540, 1480);
  await using _screen = await render(
    <VoiceStudioView
      studio={studio}
      threadRef={{ environmentId: env, threadId: ThreadId.make("thread") }}
    />,
  );
  await page.getByRole("button", { name: "Design", exact: true }).click();
  const description = "Grounded, confident, friendly, articulate conversational narrator tone…";
  await page.getByRole("textbox", { name: "Voice description" }).fill(description);
  await page.getByRole("textbox", { name: "Refinement" }).fill("10% brisker");
  await page.getByRole("textbox", { name: "Speak" }).fill("One short audition.");

  await page.getByRole("button", { name: "Generate takes" }).click();
  expect(calls).toContainEqual(
    expect.objectContaining({
      op: "design",
      takes: 2,
      description: description + "\n10% brisker",
      thread: "thread",
    }),
  );

  await page.getByRole("textbox", { name: "Voice name" }).fill("Narrator");
  using _confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
  await page.getByRole("button", { name: "Lock as reference" }).nth(1).click();
  expect(calls).toContainEqual(
    expect.objectContaining({ op: "lock", source: { take: "take-2" }, consent: true }),
  );
  await page.getByRole("button", { name: /Narrator/ }).click();
  await page.getByRole("button", { name: "Generate speech" }).click();
  expect(calls).toContainEqual(
    expect.objectContaining({ op: "clone", profile: "winner", thread: "thread" }),
  );
  expect(calls).not.toContainEqual(expect.objectContaining({ op: "tandem" }));
});
