/**
 * Signed streaming HTTP upload and download routes for Ping files (flag `files`).
 * Uploads stream via a temp file with incremental SHA-256; downloads stream with sandbox CSP.
 */
import * as NodeHttpServerRequest from "@effect/platform-node/NodeHttpServerRequest";
import {
  PING_FILES_DOWNLOAD_ROUTE_PREFIX,
  PING_FILES_MAX_TEXT_PREVIEW_BYTES,
  PING_FILES_MAX_UPLOAD_BYTES,
  PING_FILES_UPLOAD_ROUTE_PREFIX,
  type PingFileDownloadUrlInput,
  type PingFileDownloadUrlResult,
  type PingFileUploadUrlInput,
  type PingFileUploadUrlResult,
} from "@t3tools/contracts/pingFiles";
import { TeamRelayError } from "@t3tools/contracts/teamRelay";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import * as AssetSigner from "../../assets/AssetSigner.ts";
import { base64UrlDecodeUtf8, base64UrlEncode } from "../../auth/utils.ts";
import { downloadContentDisposition } from "../../http.ts";
import { allowLongUpload } from "../../httpResponseErrorGuard.ts";
import { requestUrl } from "../../requestUrl.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as TeamRelay from "../TeamRelay.ts";
import { streamDownloadFromBlossom, streamUploadToBlossom } from "./PingFilesBlossom.ts";

const TOKEN_TTL_MS = 15 * 60_000;
const SIGNED_URL_ROUTE_OPTIONS = { redactedParams: ["*"] };

const SAFE_INLINE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "application/pdf",
  "video/mp4",
  "video/webm",
  "video/ogg",
  "video/quicktime",
  "video/x-m4v",
  "audio/mpeg",
  "audio/mp3",
  "audio/mp4",
  "audio/x-m4a",
  "audio/ogg",
  "audio/wav",
  "audio/x-wav",
  "audio/webm",
  "audio/flac",
  "audio/aac",
  "audio/opus",
  "text/plain",
]);

const MIME_PATTERN = /^[\w!#$&^.+-]+\/[\w!#$&^.+-]+$/;
const XML_DOCUMENT_PATTERN = /(?:\/xml(?:$|-)|\+xml$)/i;

const safeDownloadMime = (mime: string | undefined): string => {
  const clean = mime?.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  if (!MIME_PATTERN.test(clean) || clean === "text/html" || XML_DOCUMENT_PATTERN.test(clean)) {
    return "application/octet-stream";
  }
  return clean;
};

/** Strictly allowlists inline MIME types so uploaded HTML/SVG/XML can never run script. */
const safeInlineMime = (mime: string | undefined): string => {
  const clean = mime?.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  return SAFE_INLINE_MIMES.has(clean) ? clean : "application/octet-stream";
};

const PingUploadClaims = Schema.Struct({
  version: Schema.Literal(1),
  kind: Schema.Literal("ping-file-upload"),
  groupId: Schema.String,
  name: Schema.String,
  mime: Schema.String,
  size: Schema.Int,
  expiresAt: Schema.Number,
});
type PingUploadClaims = typeof PingUploadClaims.Type;

const PingDownloadClaims = Schema.Struct({
  version: Schema.Literal(1),
  kind: Schema.Literal("ping-file-download"),
  sha256: Schema.String,
  name: Schema.optionalKey(Schema.String),
  mime: Schema.optionalKey(Schema.String),
  download: Schema.optionalKey(Schema.Boolean),
  maxBytes: Schema.optionalKey(Schema.Int),
  expiresAt: Schema.Number,
});
type PingDownloadClaims = typeof PingDownloadClaims.Type;

const uploadClaimsCodec = Schema.fromJsonString(PingUploadClaims);
const downloadClaimsCodec = Schema.fromJsonString(PingDownloadClaims);
const encodeUploadClaims = Schema.encodeSync(uploadClaimsCodec);
const decodeUploadClaims = Schema.decodeUnknownOption(uploadClaimsCodec);
const encodeDownloadClaims = Schema.encodeSync(downloadClaimsCodec);
const decodeDownloadClaims = Schema.decodeUnknownOption(downloadClaimsCodec);

const signToken = Effect.fn("PingFilesHttp.signToken")(function* (encodedPayload: string) {
  const signer = yield* AssetSigner.AssetSigner;
  const signature = yield* signer.sign(encodedPayload).pipe(
    Effect.tapError((cause) => Effect.logDebug("Failed to sign Ping file URL.", { cause })),
    Effect.mapError(
      () =>
        new TeamRelayError({
          reason: "failed",
          detail: "Could not sign the file transfer URL.",
        }),
    ),
  );
  return `${encodedPayload}.${signature}`;
});

const verifyToken = Effect.fn("PingFilesHttp.verifyToken")(function* <A>(
  token: string,
  decode: (json: string) => Option.Option<A>,
  expiresAtOf: (claims: A) => number,
) {
  const [encodedPayload, signature, extra] = token.split(".");
  if (!encodedPayload || !signature || extra !== undefined) return null;
  const signer = yield* AssetSigner.AssetSigner;
  const ok = yield* signer
    .verify(encodedPayload, signature)
    .pipe(Effect.orElseSucceed(() => false));
  if (!ok) return null;
  const decoded = yield* Effect.try({
    try: () => decode(base64UrlDecodeUtf8(encodedPayload)),
    catch: () => null,
  }).pipe(Effect.orElseSucceed(() => Option.none<A>()));
  const claims = Option.getOrNull(decoded);
  if (claims === null || expiresAtOf(claims) <= (yield* Clock.currentTimeMillis)) return null;
  return claims;
});

export const issuePingUploadUrl = Effect.fn("PingFilesHttp.issueUploadUrl")(function* (
  input: PingFileUploadUrlInput,
): Effect.fn.Return<PingFileUploadUrlResult, TeamRelayError, AssetSigner.AssetSigner> {
  const expiresAt = (yield* Clock.currentTimeMillis) + TOKEN_TTL_MS;
  const encodedPayload = base64UrlEncode(
    encodeUploadClaims({
      version: 1,
      kind: "ping-file-upload",
      groupId: input.groupId,
      name: input.name,
      mime: input.mime.trim() || "application/octet-stream",
      size: input.size,
      expiresAt,
    }),
  );
  const token = yield* signToken(encodedPayload);
  return {
    relativeUrl: `${PING_FILES_UPLOAD_ROUTE_PREFIX}/${token}`,
    expiresAt,
    maxBytes: PING_FILES_MAX_UPLOAD_BYTES,
  };
});

export const issuePingDownloadUrl = Effect.fn("PingFilesHttp.issueDownloadUrl")(function* (
  input: PingFileDownloadUrlInput,
): Effect.fn.Return<PingFileDownloadUrlResult, TeamRelayError, AssetSigner.AssetSigner> {
  const expiresAt = (yield* Clock.currentTimeMillis) + TOKEN_TTL_MS;
  const encodedPayload = base64UrlEncode(
    encodeDownloadClaims({
      version: 1,
      kind: "ping-file-download",
      sha256: input.sha256,
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.mime !== undefined ? { mime: input.mime } : {}),
      ...(input.download !== undefined ? { download: input.download } : {}),
      ...(input.maxBytes !== undefined ? { maxBytes: input.maxBytes } : {}),
      expiresAt,
    }),
  );
  const token = yield* signToken(encodedPayload);
  return {
    relativeUrl: `${PING_FILES_DOWNLOAD_ROUTE_PREFIX}/${token}`,
    expiresAt,
  };
});

const isFilesEnabled = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  return yield* settings.getSettings.pipe(
    Effect.map((current) => current.pingFeatures.files === true),
    Effect.orElseSucceed(() => false),
  );
});

const errorStatus = (error: TeamRelayError): number => {
  if (error.status !== undefined && error.status >= 400 && error.status < 600) return error.status;
  switch (error.reason) {
    case "too-large":
      return 413;
    case "disabled":
      return 403;
    case "refused":
      return 400;
    case "unreachable":
      return 502;
    default:
      return 500;
  }
};

export const layerPingFileUploadRoute = HttpRouter.add(
  "POST",
  `${PING_FILES_UPLOAD_ROUTE_PREFIX}/*`,
  Effect.gen(function* () {
    if (!(yield* isFilesEnabled)) {
      return HttpServerResponse.text("Turn Ping files on in Settings → Labs first.", {
        status: 403,
      });
    }
    const request = yield* HttpServerRequest.HttpServerRequest;
    const url = requestUrl(request);
    if (Option.isNone(url)) return HttpServerResponse.text("Bad Request", { status: 400 });
    const token = url.value.pathname.slice(`${PING_FILES_UPLOAD_ROUTE_PREFIX}/`.length);
    const claims = token ? yield* verifyToken(token, decodeUploadClaims, (c) => c.expiresAt) : null;
    if (!claims) return HttpServerResponse.text("Not Found", { status: 404 });

    const contentLengthHeader = request.headers["content-length"];
    if (
      contentLengthHeader !== undefined &&
      (!Number.isInteger(Number(contentLengthHeader)) ||
        Number(contentLengthHeader) !== claims.size)
    ) {
      return HttpServerResponse.text("Content-Length must match the upload size.", { status: 400 });
    }
    if (claims.size <= 0 || claims.size > PING_FILES_MAX_UPLOAD_BYTES) {
      return HttpServerResponse.text(
        `Files are at most ${Math.floor(PING_FILES_MAX_UPLOAD_BYTES / (1024 * 1024))} MB.`,
        { status: 413 },
      );
    }

    const relay = yield* TeamRelay.TeamRelay;
    const credentials = yield* relay.credentials.pipe(Effect.result);
    if (credentials._tag === "Failure") {
      return HttpServerResponse.text(credentials.failure.detail, {
        status: errorStatus(credentials.failure),
      });
    }

    const scope = yield* Effect.scope;
    const uploaded = yield* streamUploadToBlossom({
      relayUrl: credentials.success.url,
      secretKey: credentials.success.secretKey,
      groupId: claims.groupId,
      mime: claims.mime,
      expectedSize: claims.size,
      bodyStream: Stream.fromPull(
        Effect.suspend(() => {
          allowLongUpload(NodeHttpServerRequest.toIncomingMessage(request));
          return Stream.toPull(request.stream);
        }).pipe(Effect.provideService(Scope.Scope, scope)),
      ),
    }).pipe(Effect.result);

    if (uploaded._tag === "Failure") {
      return HttpServerResponse.text(uploaded.failure.detail, {
        status: errorStatus(uploaded.failure),
      });
    }

    return HttpServerResponse.jsonUnsafe(
      {
        attachment: {
          sha256: uploaded.success.sha256,
          name: claims.name,
          mime: claims.mime || "application/octet-stream",
          size: uploaded.success.size,
        },
      },
      {
        status: 200,
        headers: {
          "Cache-Control": "private, no-store",
          "X-Content-Type-Options": "nosniff",
        },
      },
    );
  }),
  SIGNED_URL_ROUTE_OPTIONS,
);

const readBoundedBytes = Effect.fn("PingFilesHttp.readBoundedBytes")(function* <E, R>(
  stream: Stream.Stream<Uint8Array, E, R>,
  limit: number,
) {
  const chunks: Array<Uint8Array> = [];
  let total = 0;
  let truncated = false;
  yield* Stream.runForEach(
    stream.pipe(
      Stream.takeWhile((chunk) => {
        if (total >= limit) {
          truncated = true;
          return false;
        }
        if (total + chunk.byteLength > limit) {
          chunks.push(chunk.subarray(0, limit - total));
          total = limit;
          truncated = true;
          return false;
        }
        chunks.push(chunk);
        total += chunk.byteLength;
        return true;
      }),
    ),
    () => Effect.void,
  );
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { bytes: out, truncated };
});

const handlePingFileDownload = Effect.fn("PingFilesHttp.download")(function* () {
  if (!(yield* isFilesEnabled)) {
    return HttpServerResponse.text("Turn Ping files on in Settings → Labs first.", {
      status: 403,
    });
  }
  const request = yield* HttpServerRequest.HttpServerRequest;
  const method = request.method === "HEAD" ? ("HEAD" as const) : ("GET" as const);
  const url = requestUrl(request);
  if (Option.isNone(url)) return HttpServerResponse.text("Bad Request", { status: 400 });
  const token = url.value.pathname.slice(`${PING_FILES_DOWNLOAD_ROUTE_PREFIX}/`.length);
  const claims = token ? yield* verifyToken(token, decodeDownloadClaims, (c) => c.expiresAt) : null;
  if (!claims) return HttpServerResponse.text("Not Found", { status: 404 });

  const relay = yield* TeamRelay.TeamRelay;
  const credentials = yield* relay.credentials.pipe(Effect.result);
  if (credentials._tag === "Failure") {
    return HttpServerResponse.text(credentials.failure.detail, {
      status: errorStatus(credentials.failure),
    });
  }

  const blob = yield* streamDownloadFromBlossom({
    relayUrl: credentials.success.url,
    secretKey: credentials.success.secretKey,
    sha256: claims.sha256,
    method,
  }).pipe(Effect.result);

  if (blob._tag === "Failure") {
    return HttpServerResponse.text(blob.failure.detail, {
      status: errorStatus(blob.failure),
    });
  }

  const baseHeaders: Record<string, string> = {
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
  };

  // Bounded text/code preview: stops reading after `maxBytes` so large files are never buffered.
  if (claims.maxBytes !== undefined && method === "GET") {
    const limit = Math.min(claims.maxBytes, PING_FILES_MAX_TEXT_PREVIEW_BYTES);
    const bounded = yield* readBoundedBytes(blob.success.stream, limit).pipe(Effect.result);
    if (bounded._tag === "Failure") {
      return HttpServerResponse.text("Could not read file preview.", { status: 502 });
    }
    return HttpServerResponse.uint8Array(bounded.success.bytes, {
      status: 200,
      headers: {
        ...baseHeaders,
        "Content-Type": "text/plain; charset=utf-8",
        "Content-Length": String(bounded.success.bytes.byteLength),
      },
    });
  }

  const declaredMime = claims.mime ?? blob.success.mime;
  const headers: Record<string, string> = {
    ...baseHeaders,
    "Content-Type": claims.download ? safeDownloadMime(declaredMime) : safeInlineMime(declaredMime),
    ...(claims.download ? { "Content-Disposition": downloadContentDisposition(claims.name) } : {}),
    ...(blob.success.contentLength !== undefined
      ? { "Content-Length": String(blob.success.contentLength) }
      : {}),
  };

  if (method === "HEAD") {
    return HttpServerResponse.empty({ status: 200, headers });
  }
  return HttpServerResponse.stream(blob.success.stream, { status: 200, headers });
});

export const layerPingFileDownloadRoute = HttpRouter.add(
  "GET",
  `${PING_FILES_DOWNLOAD_ROUTE_PREFIX}/*`,
  handlePingFileDownload(),
  SIGNED_URL_ROUTE_OPTIONS,
);
