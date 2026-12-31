import { GitRefName, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_MODEL } from "@t3tools/contracts/model";
import type { Project as HubProject } from "@t3tools/contracts/project";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  TandemHealthReport,
  TandemSelfDiagnoseResult,
} from "@t3tools/contracts/tandemSession";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";

import * as ServerConfig from "../config.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as Project from "../project/ProjectService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as Health from "./TandemSelfHealth.ts";

const Run = Schema.Struct({ projectId: ProjectId, threadId: ThreadId, runId: RunId });
type Run = typeof Run.Type;
const State = Schema.Struct({
  lastAttempt: Schema.NullOr(Schema.Int),
  failures: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  pending: Schema.NullOr(Schema.Union([Run, Schema.Literal("starting")])),
});
type State = typeof State.Type;
const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(State));
const reviewed = Schema.is(Schema.Struct({ result: Schema.Literal("reviewed") }));

type Attempt = Pick<NonNullable<ThreadManagement.ThreadManagementWaitResult["run"]>, "status"> & {
  readonly output?: { readonly value: unknown } | undefined;
};

/** A completed turn may still owe the result of a delegated review or a restart. */
export const settledOutcome = (wait: {
  readonly timedOut: boolean;
  readonly run: Attempt | null;
  readonly resultRun?: Attempt;
}) => {
  if (wait.timedOut) return "running" as const;
  const attempt = wait.resultRun ?? wait.run;
  if (attempt?.status === "rolled_back") return "rolled_back" as const;
  // A delegated wake can submit the output owed by the original run.
  const output = wait.resultRun?.output ?? wait.run?.output;
  return attempt?.status === "completed" && reviewed(output?.value)
    ? ("reviewed" as const)
    : ("failed" as const);
};

export const outcome = Effect.fn("TandemSelfRepair.outcome")(function* (run: Run) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  return settledOutcome(
    yield* threads.waitForThread({
      ...run,
      untilDelegatedWorkSettled: true,
      timeoutMs: 1,
    }),
  );
});

const hubOrigin =
  /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)Truly-Free-Inc\/t3code(?:\.git)?\/?$/iu;
const hubProject = Effect.fn("TandemSelfRepair.hubProject")(function* () {
  const projects = yield* Project.ProjectService;
  const git = yield* GitVcsDriver.GitVcsDriver;
  let cursor: number | null = 0;
  while (cursor !== null) {
    const page: { projects: readonly HubProject[]; nextCursor: number | null } =
      yield* projects.listPage({ cursor, limit: 100 });
    for (const project of page.projects) {
      if (project.archivedAt != null || project.deletedAt != null) continue;
      const identity = project.repositoryIdentity;
      if (
        (identity?.origin?.canonicalKey ?? identity?.canonicalKey)?.toLowerCase() !==
        "github.com/truly-free-inc/t3code"
      )
        continue;
      const matches = yield* Effect.forEach([[], ["--push"]], (flags) =>
        git
          .execute({
            operation: "TandemSelfRepair.origin",
            cwd: project.workspaceRoot,
            args: ["remote", "get-url", "--all", ...flags, "origin"],
            timeoutMs: 5000,
          })
          .pipe(
            Effect.map(
              ({ stdout, stdoutTruncated }) => !stdoutTruncated && hubOrigin.test(stdout.trim()),
            ),
            Effect.orElseSucceed(() => false),
          ),
      );
      if (matches.every(Boolean)) return project.id;
    }
    cursor = page.nextCursor;
  }
  return yield* Effect.fail("Hub project unavailable" as const);
});

export const target = Effect.fn("TandemSelfRepair.target")(function* () {
  const projectId = yield* hubProject();
  const providers = yield* (yield* ProviderRegistry.ProviderRegistry).getProviders;
  const models = providers.find((p) => p.instanceId === "codex")?.models ?? [];
  const model = models.find((m) => m.isDefault)?.slug ?? models[0]?.slug ?? DEFAULT_MODEL;
  return { projectId, model };
});

type Target = { readonly projectId: ProjectId; readonly model: string };
const request = (report: TandemHealthReport, { projectId, model }: Target) => ({
  projectId,
  title: "Investigate Tandem health",
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model },
  workspaceStrategy: {
    type: "worktree" as const,
    baseRef: GitRefName.make("origin/main"),
    startFromOrigin: true,
  },
  message: `Investigate this structured Tandem report in this isolated worktree: ${JSON.stringify(report)}
Use synthetic inputs only. Never read or copy live logs, conversations, transcripts, audio, credentials or user data. Do not access live installations or cluster services. Do not call self-repair.
First reproduce a concrete defect with a failing test. If you cannot, stop and report failed. Make the smallest fix, prove the test passes, and run vp run check:changed. Preserve startup-crash recovery, cluster rollback, auth, permissions, zero-transcript privacy and the breaker. Do not change those safeguards.
Require independent second-model review of the final diff by Antigravity gemini-4-neon or claudeAgent_claude2. Never use primary claudeAgent. Resolve findings and recheck. No model evals. Only after all gates pass, open a draft PR on Truly-Free-Inc/t3code. Do not merge, publish or deploy. Return reviewed only with that reviewed draft, otherwise failed.`,
  outputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["result"],
    properties: { result: { type: "string", enum: ["reviewed", "failed"] } },
  },
});

const tail = (file: string, limit: number) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const handle = yield* fs.open(file);
      const size = Number((yield* handle.stat).size);
      if (size === 0) return [];
      const start = Math.max(0, size - limit);
      yield* handle.seek(BigInt(start), "start");
      const bytes = yield* handle.readAlloc(size - start);
      const lines = Option.isSome(bytes) ? new TextDecoder().decode(bytes.value).split("\n") : [];
      if (start > 0) lines.shift();
      return lines;
    }),
  ).pipe(
    Effect.catchIf(
      (error) => error.reason._tag === "NotFound",
      () => Effect.succeed([]),
    ),
  );

const reservations = Semaphore.makeUnsafe(1);

export const run = Effect.fn("TandemSelfRepair.run")(function* <R, E, R2, E2, R3, E3>(
  repair: boolean,
  resolve: Effect.Effect<Target, E3, R3>,
  launch: (input: ReturnType<typeof request>) => Effect.Effect<Run, E, R>,
  check: (run: Run) => Effect.Effect<"running" | "failed" | "rolled_back" | "reviewed", E2, R2>,
  alert: Effect.Effect<void>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { stateDir, serverTracePath } = yield* ServerConfig.ServerConfig;
  const filePath = path.join(stateDir, "tandem-repair.json");
  const lock = filePath + ".lock";
  const save = (state: State) =>
    writeFileStringAtomically({ filePath, contents: JSON.stringify(state) });
  // A failed lock or unreadable reservation must never mean a fresh budget.
  return yield* Effect.acquireUseRelease(
    fs.makeDirectory(lock),
    () =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        let state: State = (yield* fs.exists(filePath))
          ? yield* fs.readFileString(filePath).pipe(Effect.flatMap(decode))
          : { lastAttempt: null, failures: 0, pending: null };
        const report = Health.analyze(
          now,
          yield* tail(serverTracePath, 2 * 1024 * 1024),
          yield* tail(path.join(stateDir, "tandem-session-log.jsonl"), 64 * 1024),
        );
        const result = (launched = false): typeof TandemSelfDiagnoseResult.Type => ({
          report,
          launched,
          failures: state.failures,
          breaker:
            state.pending === "starting"
              ? "halted"
              : state.pending
                ? "running"
                : Health.breaker(state, now),
        });
        if (state.pending === "starting") {
          yield* alert;
          return result();
        }
        if (state.pending !== null) {
          const status = yield* check(state.pending);
          if (status === "running") return result();
          state = { ...Health.finish(state, status), pending: null };
          yield* save(state);
          if (result().breaker === "halted") yield* alert;
        }
        if (!repair || report.anomalies.length === 0 || result().breaker !== "ready")
          return result();
        const destination = yield* resolve;
        state = { ...state, lastAttempt: now, pending: "starting" };
        yield* save(state);
        const started = yield* launch(request(report, destination)).pipe(Effect.option);
        if (Option.isNone(started)) {
          state = { ...Health.finish(state, "failed"), pending: null };
        } else {
          const { projectId, threadId, runId } = started.value;
          state = { ...state, pending: { projectId, threadId, runId } };
        }
        yield* save(state);
        if (result().breaker === "halted") yield* alert;
        return result(Option.isSome(started));
      }),
    () => fs.remove(lock).pipe(Effect.orDie),
  ).pipe(
    reservations.withPermits(1),
    Effect.tapError((error) => (error === "Hub project unavailable" ? Effect.void : alert)),
  );
});
