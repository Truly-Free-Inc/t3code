import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { BotId, ProjectId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";

import * as ServerConfig from "../config.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as BotWorkspace from "./BotWorkspace.ts";

const botsProjectId = ProjectId.make("project-bots");
const botId = BotId.make("bot:0f9c2d1e-aaaa-bbbb-cccc-1234abcd5678");

const withWorkspace = <A, E>(
  body: (input: {
    readonly workspace: BotWorkspace.BotWorkspace["Service"];
    readonly baseDir: string;
    readonly bootstraps: Ref.Ref<number>;
  }) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const baseDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-bots-" });
    const bootstraps = yield* Ref.make(0);
    const projects = Layer.mock(ProjectService.ProjectService)({
      bootstrap: (input) =>
        Ref.getAndUpdate(bootstraps, (count) => count + 1).pipe(
          Effect.map((count) => {
            assert.strictEqual(input.title, "Bots");
            return { project: { id: botsProjectId }, created: count === 0 } as never;
          }),
        ),
      update: () => Effect.succeed({} as never),
    });
    const workspace = yield* BotWorkspace.BotWorkspace.pipe(
      Effect.provide(
        BotWorkspace.layer.pipe(
          Layer.provide(
            Layer.mergeAll(projects, ServerConfig.layerTest(baseDir, baseDir), NodeCrypto.layer),
          ),
        ),
      ),
    );
    return yield* body({ workspace, baseDir, bootstraps });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

it.effect("gives a bot its own seeded brain folder under the bots project", () =>
  withWorkspace(({ workspace, baseDir }) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const brain = yield* workspace.ensureBrainFolder({ botId, name: "Café Helper!" });
      assert.strictEqual(brain.projectId, botsProjectId);
      assert.strictEqual(brain.brainPath, path.join(baseDir, "bots", "cafe-helper-abcd5678"));
      assert.isTrue(BotWorkspace.isBrainPath(brain.brainPath, baseDir, path));
      assert.isFalse(BotWorkspace.isBrainPath(path.join(baseDir, "bots"), baseDir, path));
      for (const file of ["BRAIN.md", "MEMORY.md", "notes/README.md", "journal/README.md"]) {
        assert.isTrue(yield* fileSystem.exists(path.join(brain.brainPath, file)), file);
      }
      assert.strictEqual(
        yield* fileSystem.readFileString(path.join(brain.brainPath, "MEMORY.md")),
        "# Memory\n\n## Owner & preferences\n\n## Key facts & context\n\n## Standing learnings\n",
      );
    }),
  ),
);

it.effect("keeps a renamed bot's folder and never overwrites what it wrote", () =>
  withWorkspace(({ workspace }) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const first = yield* workspace.ensureBrainFolder({ botId, name: "Helper" });
      const memory = path.join(first.brainPath, "MEMORY.md");
      yield* fileSystem.writeFileString(memory, "# Memory\n\nLikes tea.\n");
      yield* fileSystem.remove(path.join(first.brainPath, "journal"), { recursive: true });
      const renamed = yield* workspace.ensureBrainFolder({
        botId,
        name: "Renamed",
        existingPath: first.brainPath,
      });
      assert.strictEqual(renamed.brainPath, first.brainPath);
      assert.strictEqual(yield* fileSystem.readFileString(memory), "# Memory\n\nLikes tea.\n");
      assert.isTrue(
        yield* fileSystem.exists(path.join(first.brainPath, "journal", "README.md")),
        "a removed seed folder comes back",
      );
      // A folder outside the bots root is not a brain to keep.
      const moved = yield* workspace.ensureBrainFolder({
        botId,
        name: "Renamed",
        existingPath: "/somewhere/else",
      });
      assert.strictEqual(path.basename(moved.brainPath), "renamed-abcd5678");
    }),
  ),
);
