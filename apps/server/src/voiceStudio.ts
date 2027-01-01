import { threadAttachments } from "./mcp/toolkits/studio/attachmentImport.ts";
import type { ThreadManagementService } from "./orchestration-v2/ThreadManagementService.ts";
import * as ByteSize from "effect/ByteSize";
import * as FileSystem from "effect/FileSystem";
import { ServerConfig } from "./config.ts";
import { resolveAttachmentPathById } from "./attachmentStore.ts";
import { sha256 as digest } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Clock from "effect/Clock";
import * as HttpClient from "effect/http/HttpClient";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import { AuthOrchestrationOperateScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import {
  ReferenceInfo,
  type UploadedReference,
  type VoiceMedia,
  VoiceBrief,
  VoiceError,
  VoiceStatus,
  VoiceJobs,
  type VoiceCommand,
  type VoiceAgentResult,
  type VoiceResult,
} from "@t3tools/contracts/voiceStudio";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Request from "effect/http/HttpServerRequest";
import * as Response from "effect/http/HttpServerResponse";
import type { AuthenticatedSession } from "./auth/EnvironmentAuth.ts";
import { ServerSecretStore } from "./auth/ServerSecretStore.ts";
import { SessionStore } from "./auth/SessionStore.ts";
import { KevBinding, truSphereBase } from "./bots/KevBinding.ts";
import { ServerSettingsService } from "./serverSettings.ts";

const partSize = 384 * 1024;
const marker = "voice-studio-tandem";
const refused = () =>
  new VoiceError({
    message: "Voice Studio needs an owner session and Team Relay sign-in.",
  });
const offline = () =>
  new VoiceError({ message: "Voice Studio is unavailable. Refresh and try again." });
const humanOwner = (session: AuthenticatedSession) =>
  session.subject !== "mcp-client" && session.scopes.includes(AuthOrchestrationOperateScope);

export function audioAttachments(
  files: readonly {
    type: string;
    id: string;
    name?: string | undefined;
    mimeType?: string | undefined;
  }[],
) {
  return files
    .filter(
      (file) =>
        file.type === "file" &&
        (file.mimeType?.startsWith("audio/") || file.mimeType?.startsWith("video/")),
    )
    .map((file) => ({ id: file.id, name: file.name ?? file.id }));
}
type Transfer = Extract<VoiceCommand, { op: "upload" | "download" }>;
type Lease = {
  session: AuthenticatedSession;
  command: Transfer;
  expires: number;
  generation: number;
};
export type AgentCommand =
  | { op: "cancel"; thread: string; id: string }
  | { op: "transcribe"; thread: string; key: string; attachment: string }
  | Extract<
      VoiceCommand,
      {
        op:
          | "list"
          | "status"
          | "generate"
          | "renderScript"
          | "processAttachment"
          | "cancel"
          | "design"
          | "clone"
          | "lock"
          | "lockAttachment";
      }
    >;
export class VoiceStudio extends Context.Service<
  VoiceStudio,
  {
    execute: (
      session: AuthenticatedSession,
      input: VoiceCommand,
    ) => Effect.Effect<VoiceResult, VoiceError, ThreadManagementService>;
    agent: (thread: string, command: AgentCommand) => Effect.Effect<VoiceAgentResult, VoiceError>;
    media: (
      request: Request.HttpServerRequest,
    ) => Effect.Effect<Uint8Array, VoiceError, SessionStore>;
    bound: () => boolean;
    availabilityChanges: (session: AuthenticatedSession) => Stream.Stream<boolean>;
    available: (session: AuthenticatedSession) => boolean;
    linked: () => boolean;
    speak: (text: string) => Stream.Stream<{ pcm: Int16Array; rate: number }, VoiceError>;
  }
>()("t3/voiceStudio") {}

const encodeBody = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const envelope = Schema.decodeUnknownEffect(
  Schema.Struct({ success: Schema.Literal(true), data: Schema.Unknown }),
);
const make = Effect.gen(function* () {
  const http = yield* HttpClient.HttpClient;
  const random = yield* SecureRandom.SecureRandom;
  const configRoot = yield* ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const binding = yield* KevBinding;
  const settings = yield* ServerSettingsService;
  const secrets = yield* ServerSecretStore;
  const tickets = new Map<string, Lease>();
  const saved = yield* secrets.get(marker).pipe(Effect.orElseSucceed(() => Option.none()));
  let linkedAccount = Option.getOrNull(
    Option.map(saved, (bytes) => new TextDecoder().decode(bytes)),
  );
  // Discovery is synchronous. Commands always read a fresh binding before signing.
  const clock = yield* Clock.Clock;
  const current = yield* SubscriptionRef.make<{ account: string | null; expiresAt: number | null }>(
    { account: null, expiresAt: null },
  );
  const active = ({ account, expiresAt }: { account: string | null; expiresAt: number | null }) =>
    account !== null && (expiresAt === null || expiresAt > clock.currentTimeMillisUnsafe());
  const bound = () => active(SubscriptionRef.getUnsafe(current));
  const linked = () => bound() && linkedAccount === SubscriptionRef.getUnsafe(current).account;
  yield* binding.onAccountChange((change, expiresAt) =>
    Effect.gen(function* () {
      tickets.clear();
      const account = change === "unknown" ? null : Option.getOrNull(change);
      yield* SubscriptionRef.set(current, { account, expiresAt });
      if (change !== "unknown" && linkedAccount !== null && linkedAccount !== account) {
        linkedAccount = null;
        yield* secrets.remove(marker).pipe(Effect.ignore);
      }
    }),
  );
  yield* binding.snapshot.pipe(
    Effect.flatMap(({ account, expiresAt }) =>
      SubscriptionRef.set(current, { account: Option.getOrNull(account), expiresAt }),
    ),
    Effect.ignore,
  );
  const snapshot = Effect.gen(function* () {
    const snap = yield* binding.snapshot.pipe(Effect.mapError(refused));
    if (Option.isNone(snap.account)) return yield* refused();
    return { account: snap.account.value, generation: snap.generation };
  });
  const sign = Effect.fn("VoiceStudio.sign")(function* (
    command: unknown,
    generation: number,
    live = false,
  ) {
    const serverSettings = yield* settings.getSettings.pipe(Effect.mapError(offline));
    const base = truSphereBase(serverSettings.teamRelayTruSphereUrl);
    const currentBinding = yield* snapshot;
    if (!base?.startsWith("https://") || currentBinding.generation !== generation)
      return yield* refused();
    const url = base + "/api/v1/trucode/voice-studio/" + (live ? "speak" : "command");
    const body = new TextEncoder().encode(
      yield* encodeBody(command).pipe(Effect.mapError(offline)),
    );
    const headers = yield* binding.authorizeRequest({
      url,
      body,
      method: "POST",
      bot: "voice-studio",
      account: currentBinding.account,
    });
    if (Option.isNone(headers)) return yield* refused();
    return HttpClientRequest.post(url).pipe(
      HttpClientRequest.setHeaders(headers.value),
      HttpClientRequest.bodyUint8Array(body, "application/json"),
    );
  });
  const post = Effect.fn("VoiceStudio.post")(function* (
    command: unknown,
    generation: number,
    live = false,
  ) {
    const request = yield* sign(command, generation, live);
    const response = yield* http
      .execute(request)
      .pipe(
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
        Effect.timeout(live ? 1500 : 15000),
        Effect.mapError(offline),
      );
    if (response.status !== 200) {
      if (response.status === 401 || response.status === 403) return yield* refused();
      if (response.status === 409)
        return yield* new VoiceError({ message: "The selection changed. Refresh before saving." });
      if (response.status === 429)
        return yield* new VoiceError({ message: "Voice Studio is busy. Try again shortly." });
      return yield* offline();
    }
    return response;
  });
  const send = Effect.fn("VoiceStudio.send")(function* <A>(
    command: unknown,
    generation: number,
    schema: Schema.Decoder<A>,
  ) {
    const response = yield* post(command, generation);
    const result = yield* response.json.pipe(
      Effect.timeout(15000),
      Effect.flatMap(envelope),
      Effect.mapError(offline),
    );
    if ((yield* snapshot).generation !== generation) return yield* refused();
    return yield* Schema.decodeUnknownEffect(schema)(result.data).pipe(Effect.mapError(offline));
  });
  const status = Effect.fn("VoiceStudio.status")(function* (generation: number) {
    return { ...(yield* send({ op: "status" }, generation, VoiceStatus)), tandem: linked() };
  });
  const execute = Effect.fn("VoiceStudio.execute")(function* (
    session: AuthenticatedSession,
    input: VoiceCommand,
  ): Effect.fn.Return<VoiceResult, VoiceError, ThreadManagementService> {
    if (!humanOwner(session)) return yield* refused();
    if (
      (input.op === "preferences" ||
        input.op === "tandem" ||
        input.op === "saveBrief" ||
        input.op === "readBrief" ||
        input.op === "selectProfile" ||
        input.op === "revoke" ||
        input.op === "inspectProfile") &&
      !session.scopes.includes(AuthSettingsWriteScope)
    )
      return yield* refused();
    const { account: owner, generation } = yield* snapshot;
    if (input.op === "tandem" && !input.enabled) {
      yield* secrets.remove(marker).pipe(Effect.mapError(offline));
      linkedAccount = null;
      return { tandem: false };
    }
    switch (input.op) {
      case "status":
        return yield* status(generation);
      case "readBrief":
      case "saveBrief":
        return yield* send(input, generation, VoiceBrief);
      case "attachments":
        return {
          attachments: audioAttachments(
            yield* threadAttachments(input.thread).pipe(Effect.mapError(refused)),
          ),
        };
      case "processAttachment":
      case "lockAttachment": {
        const files = audioAttachments(
          yield* threadAttachments(input.thread).pipe(Effect.mapError(refused)),
        );
        if (!files.some((file) => file.id === input.attachment)) return yield* refused();
        return yield* fromAttachment(input, generation);
      }
      case "inspectTake":
      case "inspectProfile":
        return yield* send(input, generation, ReferenceInfo);
      case "selectProfile":
      case "revoke":
      case "lock":
      case "preferences":
        return { ...(yield* send(input, generation, VoiceStatus)), tandem: linked() };
      case "tandem": {
        const state = yield* status(generation);
        if (!state.live) return yield* offline();
        yield* secrets.set(marker, new TextEncoder().encode(owner)).pipe(Effect.mapError(offline));
        const after = yield* snapshot.pipe(Effect.option);
        if (Option.isNone(after) || after.value.generation !== generation) {
          yield* secrets.remove(marker).pipe(Effect.ignore);
          return yield* refused();
        }
        linkedAccount = owner;
        return { ...state, tandem: true };
      }
      case "upload":
      case "download": {
        const now = yield* Clock.currentTimeMillis;
        for (const [token, lease] of tickets) if (lease.expires < now) tickets.delete(token);
        if (tickets.size >= 32) return yield* offline();
        const ticket = yield* random.uuidV4();
        tickets.set(ticket, { session, command: input, generation, expires: now + 30000 });
        return { ticket };
      }
      default:
        return yield* send(input, generation, VoiceJobs);
    }
  });
  const upload = Effect.fn("VoiceStudio.upload")(function* (
    thread: string,
    key: string,
    bytes: ArrayBuffer,
    generation: number,
    verify: Effect.Effect<void, VoiceError>,
    reference?: UploadedReference,
    workflow?: VoiceMedia,
  ) {
    const size = bytes.byteLength;
    for (let offset = 0; offset < size; offset += partSize) {
      yield* verify;
      const data = Buffer.from(bytes, offset, Math.min(partSize, size - offset)).toString("base64");
      yield* send(
        { op: "part", thread, key, offset, data },
        generation,
        Schema.Struct({ size: Schema.Int }),
      );
    }
    yield* verify;
    const sha256 = bytesToHex(digest(new Uint8Array(bytes)));
    if (reference) {
      const { name, engine, consent, ...details } = reference;
      const result = yield* send(
        { op: "lock", thread, name, engine, consent, source: { ...details, key, size, sha256 } },
        generation,
        VoiceStatus,
      );
      return { ...result, tandem: linked() };
    }
    return yield* send(
      { ...(workflow ?? { op: "transcribe" }), thread, key, size, sha256 },
      generation,
      VoiceJobs,
    );
  });
  const media = Effect.fn("VoiceStudio.media")(function* (request: Request.HttpServerRequest) {
    const ticket = request.headers.authorization?.match(/^Bearer ([\w-]+)$/)?.[1] ?? "";
    const lease = tickets.get(ticket);
    tickets.delete(ticket);
    if (!lease || lease.expires < (yield* Clock.currentTimeMillis)) return yield* refused();
    const { command, generation } = lease;
    const sessions = yield* SessionStore;
    const verify = sessions.verifyActive(lease.session.sessionId).pipe(Effect.mapError(refused));
    yield* verify;
    if (command.op === "download") {
      const result = yield* send(
        { ...command, op: "read" },
        generation,
        Schema.Struct({ data: Schema.String }),
      );
      yield* verify;
      return Buffer.from(result.data, "base64");
    }
    const { size, thread, key } = command;
    const bytes = yield* request.arrayBuffer.pipe(
      Effect.provideService(Request.MaxBodySize, ByteSize.bytes(size)),
      Effect.mapError(offline),
    );
    if (bytes.byteLength !== size) return yield* offline();
    const result = yield* upload(
      thread,
      key,
      bytes,
      generation,
      verify,
      command.reference,
      command.workflow,
    );
    return new TextEncoder().encode("submitted" in result ? (result.submitted?.[0] ?? "") : "");
  });
  const fromAttachment = Effect.fn("VoiceStudio.fromAttachment")(function* (
    command: Extract<AgentCommand, { op: "lockAttachment" | "transcribe" | "processAttachment" }>,
    generation: number,
  ) {
    const file = resolveAttachmentPathById({
      attachmentsDir: configRoot.attachmentsDir,
      attachmentId: command.attachment,
    });
    if (!file) return yield* refused();
    const info = yield* fs.stat(file).pipe(Effect.mapError(refused));
    if (info.size > 25 * 1024 * 1024) return yield* refused();
    const bytes = yield* fs.readFile(file).pipe(Effect.mapError(refused));
    return yield* upload(
      command.thread,
      command.key,
      new Uint8Array(bytes).buffer,
      generation,
      Effect.void,
      command.op === "lockAttachment" ? command.reference : undefined,
      command.op === "processAttachment" ? command.workflow : undefined,
    );
  });
  const agent = Effect.fn("VoiceStudio.agent")(function* (thread: string, command: AgentCommand) {
    if ("thread" in command && command.thread !== thread) return yield* refused();
    const { generation } = yield* snapshot;
    if (command.op === "status") return yield* status(generation);
    if (
      command.op === "processAttachment" ||
      command.op === "transcribe" ||
      command.op === "lockAttachment"
    )
      return yield* fromAttachment(command, generation);
    if (command.op === "lock")
      return { ...(yield* send(command, generation, VoiceStatus)), tandem: linked() };
    return yield* send(command, generation, VoiceJobs);
  });
  const speak = (text: string) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const { generation, account: speaker } = yield* snapshot;
        if (!linked() || speaker !== linkedAccount) return yield* refused();
        const response = yield* post({ op: "speak", text }, generation, true);
        if (response.headers["x-audio-sample-rate"] !== "24000") return yield* offline();
        let tail: Uint8Array = new Uint8Array();
        return response.stream.pipe(
          Stream.mapError(offline),
          Stream.mapEffect((bytes) =>
            Effect.gen(function* () {
              if (!linked() || (yield* snapshot).generation !== generation) return yield* refused();
              const joined = new Uint8Array(tail.length + bytes.length);
              joined.set(tail);
              joined.set(bytes, tail.length);
              tail = joined.slice(joined.length - (joined.length % 2));
              return {
                pcm: new Int16Array(joined.buffer, 0, Math.floor(joined.length / 2)),
                rate: 24000,
              };
            }),
          ),
          Stream.filter((part) => part.pcm.length > 0),
        );
      }),
    );
  return VoiceStudio.of({
    execute,
    agent,
    media,
    bound,
    availabilityChanges: (session) =>
      humanOwner(session)
        ? SubscriptionRef.changes(current).pipe(Stream.map(active), Stream.changes)
        : Stream.empty,
    available: (session) => humanOwner(session) && bound(),
    linked,
    speak,
  });
});
export const layer = Layer.effect(VoiceStudio, make);
export const mediaRoute = HttpRouter.add(
  "POST",
  "/api/voice-studio/media",
  Effect.gen(function* () {
    const studio = yield* VoiceStudio;
    const request = yield* Request.HttpServerRequest;
    return yield* studio.media(request).pipe(
      Effect.map((bytes) =>
        Response.uint8Array(bytes, { headers: { "Cache-Control": "private, no-store" } }),
      ),
      Effect.orElseSucceed(() => Response.empty({ status: 404 })),
    );
  }),
);
