import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import { isLikelyBinaryBytes } from "@t3tools/client-runtime/state/ping-files";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { teamRelayFailure } from "@t3tools/client-runtime/state/team-relay";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  PING_FILES_MAX_TEXT_PREVIEW_BYTES,
  type PingFileDownloadUrlInput,
} from "@t3tools/contracts/pingFiles";
import type { TeamRelayAttachment } from "@t3tools/contracts/teamRelayChat";
import { msg, type useMessages } from "gt-react";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { readPreparedConnection } from "~/state/session";
import { teamRelayEnvironment } from "~/state/teamRelay";

export type PingFileUploadResult =
  | { readonly ok: true; readonly attachment: TeamRelayAttachment }
  | { readonly ok: false; readonly error: string };

type MessageResolver = ReturnType<typeof useMessages>;

/**
 * Streams a browser `File` directly to the server's signed upload route without reading it into
 * base64 or holding the whole file in JS memory.
 */
export async function uploadPingFile(
  environmentId: EnvironmentId,
  groupId: string,
  file: File,
  resolveMessage: MessageResolver,
): Promise<PingFileUploadResult> {
  const mime = file.type || "application/octet-stream";
  const minted = await runAtomCommand(
    appAtomRegistry,
    teamRelayEnvironment.pingFileUploadUrl,
    { environmentId, input: { groupId, name: file.name, mime, size: file.size } },
    { reportFailure: false },
  );
  if (minted._tag === "Failure") {
    return {
      ok: false,
      error:
        teamRelayFailure(squashAtomCommandFailure(minted)) ??
        resolveMessage(msg("Could not start the upload.")),
    };
  }
  const connection = readPreparedConnection(environmentId);
  if (!connection) {
    return { ok: false, error: resolveMessage(msg("Not connected to this server.")) };
  }
  const url = resolveAssetUrl(connection.httpBaseUrl, minted.value.relativeUrl);
  if (!url) {
    return { ok: false, error: resolveMessage(msg("Could not resolve the upload address.")) };
  }
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": mime },
      body: file,
    });
    if (!response.ok) {
      const detail = (await response.text().catch(() => "")).trim();
      return {
        ok: false,
        error: detail || resolveMessage(msg`Upload failed (HTTP ${{ status: response.status }}).`),
      };
    }
    const payload = (await response.json()) as { readonly attachment?: TeamRelayAttachment };
    if (!payload.attachment) {
      return { ok: false, error: resolveMessage(msg("The server returned no file record.")) };
    }
    return { ok: true, attachment: payload.attachment };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : resolveMessage(msg("The upload failed.")),
    };
  }
}

/** Mints a short-lived signed streaming URL for downloading or previewing a Ping file. */
export async function mintPingFileUrl(
  environmentId: EnvironmentId,
  input: PingFileDownloadUrlInput,
): Promise<string | null> {
  const minted = await runAtomCommand(
    appAtomRegistry,
    teamRelayEnvironment.pingFileDownloadUrl,
    { environmentId, input },
    { reportFailure: false },
  );
  if (minted._tag !== "Success") return null;
  const connection = readPreparedConnection(environmentId);
  if (!connection) return null;
  return resolveAssetUrl(connection.httpBaseUrl, minted.value.relativeUrl);
}

/** Streams a Ping file download directly through the browser without buffering it in JS memory. */
export async function triggerPingFileDownload(
  environmentId: EnvironmentId,
  attachment: TeamRelayAttachment,
): Promise<boolean> {
  const url = await mintPingFileUrl(environmentId, {
    sha256: attachment.sha256,
    name: attachment.name,
    mime: attachment.mime,
    download: true,
  });
  if (!url) return false;
  const link = document.createElement("a");
  link.href = url;
  link.download = attachment.name;
  link.rel = "noopener noreferrer";
  link.click();
  return true;
}

export interface PingTextPreviewResult {
  readonly text: string;
  readonly truncated: boolean;
  readonly binary: boolean;
}

/** Fetches at most 512 KiB of a text or code attachment for safe, bounded source preview. */
export async function fetchPingTextPreview(
  environmentId: EnvironmentId,
  attachment: TeamRelayAttachment,
  resolveMessage: MessageResolver,
  signal?: AbortSignal,
): Promise<PingTextPreviewResult> {
  const url = await mintPingFileUrl(environmentId, {
    sha256: attachment.sha256,
    name: attachment.name,
    mime: attachment.mime,
    maxBytes: PING_FILES_MAX_TEXT_PREVIEW_BYTES,
  });
  if (!url) throw new Error(resolveMessage(msg("Could not prepare file preview.")));
  const response = await fetch(url, signal ? { signal } : undefined);
  if (!response.ok) {
    const detail = (await response.text().catch(() => "")).trim();
    throw new Error(
      detail || resolveMessage(msg`Could not load file (HTTP ${{ status: response.status }}).`),
    );
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (isLikelyBinaryBytes(bytes)) {
    return { text: "", truncated: false, binary: true };
  }
  const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  return {
    text,
    truncated: attachment.size > PING_FILES_MAX_TEXT_PREVIEW_BYTES,
    binary: false,
  };
}
