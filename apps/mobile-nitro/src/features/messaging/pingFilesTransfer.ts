import { isDirectUploadConnection } from "@t3tools/client-runtime/connection";
import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import { classifyPingFile } from "@t3tools/client-runtime/state/ping-files";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { teamRelayFailure } from "@t3tools/client-runtime/state/team-relay";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { PROVIDER_SEND_TURN_MAX_FILE_BYTES } from "@t3tools/contracts/chatAttachment";
import {
  PING_FILES_MAX_UPLOAD_BYTES,
  type PingFileDownloadUrlInput,
} from "@t3tools/contracts/pingFiles";
import type { TeamRelayAttachment } from "@t3tools/contracts/teamRelayChat";
import { type PickedAttachment, T3UIKit } from "app-t3uikit";
import { msg } from "gt-i18n";
import type { StackNavigationProp } from "nitro-ui-navigation";

import type { MessageResolver } from "../../i18n/messages.ts";
import { platformFetch } from "../../platform/globals.ts";
import { openUrl, t3Platform } from "../../platform/native.ts";
import type { DetailRoutes } from "../../routes.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentSession, serverEnvironment } from "../../state/server.ts";
import { confirmAlert, mediaLibraryKind, previewCacheFile, shareFile } from "../../ui/uikit.ts";
import { saveMediaUrlToLibrary } from "../files/FilePreviews.tsx";
import { openImagePreview } from "../files/openImagePreview.ts";
import { teamRelayEnvironment } from "./messagingState.ts";
import { showBriefToast } from "./pingSidebarStorage.ts";

let uiKit: T3UIKit | undefined;
const getUiKit = () => (uiKit ??= new T3UIKit());

const SYSTEM_VIEWER_MAX_BYTES = PROVIDER_SEND_TURN_MAX_FILE_BYTES;
const SHARE_FILE_MAX_BYTES = PROVIDER_SEND_TURN_MAX_FILE_BYTES;

export function formatPingFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function safeCacheName(name: string): string {
  const cleaned = name.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 80);
  return cleaned.length > 0 ? cleaned : "file";
}

function resolveEnvironmentUrl(environmentId: EnvironmentId, relativeUrl: string): string | null {
  const connection = appAtomRegistry.get(
    environmentSession.preparedConnectionValueAtom(environmentId),
  );
  if (connection._tag !== "Some") return null;
  return resolveAssetUrl(connection.value.httpBaseUrl, relativeUrl);
}

/**
 * Direct routes (local, LAN, Tailscale) allow up to 100 MB; tunneled/relayed routes cap at 50 MB,
 * matching server `PingFilesHttp.ts` and web `pingFileUploadLimit`.
 */
export function pingFileUploadLimit(environmentId: EnvironmentId): {
  readonly maxBytes: number;
  readonly indirect: boolean;
} {
  const connection = appAtomRegistry.get(
    environmentSession.preparedConnectionValueAtom(environmentId),
  );
  const config = appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId));
  const tailscalePeer = config?.environment.capabilities.fileAttachments?.tailscalePeer;
  const direct = isDirectUploadConnection(
    connection._tag === "Some" ? connection.value : null,
    tailscalePeer,
  );
  return direct
    ? { maxBytes: PING_FILES_MAX_UPLOAD_BYTES, indirect: false }
    : { maxBytes: PROVIDER_SEND_TURN_MAX_FILE_BYTES, indirect: true };
}

/** Streams an HTTP response body up to `maxBytes`, aborting before buffering an oversized file. */
async function readBoundedResponseBytes(
  response: Response,
  maxBytes: number,
  abort: () => void,
): Promise<Uint8Array<ArrayBuffer> | null> {
  const contentLength = Number(response.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    abort();
    void response.body?.cancel?.().catch(() => undefined);
    return null;
  }
  if (response.body && typeof response.body.getReader === "function") {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let received = 0;
    let finished = false;
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) {
          finished = true;
          break;
        }
        received += value.byteLength;
        if (received > maxBytes) {
          abort();
          return null;
        }
        chunks.push(value);
      }
    } finally {
      if (finished) reader.releaseLock();
      else void reader.cancel().catch(() => undefined);
    }
    const merged = new Uint8Array(received);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return merged;
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  return bytes.byteLength > maxBytes ? null : bytes;
}

/** Mints a short-lived signed streaming URL for downloading or previewing a Ping file. */
export async function mintPingFileDownloadUrl(
  environmentId: EnvironmentId,
  input: PingFileDownloadUrlInput,
  m: MessageResolver,
): Promise<
  { readonly ok: true; readonly url: string } | { readonly ok: false; readonly error: string }
> {
  const minted = await runAtomCommand(
    appAtomRegistry,
    teamRelayEnvironment.pingFileDownloadUrl,
    { environmentId, input },
    { reportFailure: false },
  );
  if (minted._tag === "Failure") {
    return {
      ok: false,
      error:
        teamRelayFailure(squashAtomCommandFailure(minted)) ??
        m(msg("Could not prepare that file.")),
    };
  }
  const url = resolveEnvironmentUrl(environmentId, minted.value.relativeUrl);
  if (!url) {
    return { ok: false, error: m(msg("Not connected to this server.")) };
  }
  return { ok: true, url };
}

/** Opens a Ping attachment using Nitro's native image viewer, video player, or Quick Look / viewer. */
export async function previewPingAttachment(
  navigation: StackNavigationProp<DetailRoutes>,
  environmentId: EnvironmentId,
  attachment: TeamRelayAttachment,
  m: MessageResolver,
): Promise<void> {
  const minted = await mintPingFileDownloadUrl(
    environmentId,
    { sha256: attachment.sha256, name: attachment.name, mime: attachment.mime },
    m,
  );
  if (!minted.ok) {
    showBriefToast(minted.error);
    return;
  }
  const category = classifyPingFile(attachment);
  if (category === "image") {
    openImagePreview(navigation, {
      environmentId,
      title: attachment.name,
      url: minted.url,
    });
    return;
  }
  if (category === "video") {
    navigation.push("VideoPreview", {
      url: minted.url,
      name: attachment.name,
      mimeType: attachment.mime,
    });
    return;
  }
  // Never buffer files over the viewer cap into JS memory; hand the signed URL to the system.
  if (attachment.size > SYSTEM_VIEWER_MAX_BYTES) {
    openUrl(minted.url);
    return;
  }
  const controller = new AbortController();
  try {
    const response = await platformFetch(minted.url, { signal: controller.signal });
    if (!response.ok) {
      showBriefToast(m(msg`Could not load file (HTTP ${{ status: response.status }}).`));
      return;
    }
    const bytes = await readBoundedResponseBytes(response, SYSTEM_VIEWER_MAX_BYTES, () =>
      controller.abort(),
    );
    if (bytes === null) {
      openUrl(minted.url);
      return;
    }
    const cachePath = `ping-files/${attachment.sha256.slice(0, 16)}-${safeCacheName(attachment.name)}`;
    await t3Platform().writeCacheFileBytes(cachePath, bytes.buffer);
    previewCacheFile(cachePath, attachment.name);
  } catch {
    showBriefToast(m(msg("Could not open that file.")));
  }
}

async function offerOpenLargeFileInBrowser(url: string, m: MessageResolver): Promise<void> {
  const open = await confirmAlert({
    title: m(msg("File is too large to download directly")),
    message: m(
      msg(
        "Files over 50 MB can't be saved or shared from the app. Open it in your browser to download it instead.",
      ),
    ),
    confirmTitle: m(msg("Open in browser")),
  });
  if (open) openUrl(url);
}

/** Downloads a Ping attachment via signed streaming URL and saves or opens the system share sheet. */
export async function downloadAndSharePingAttachment(
  environmentId: EnvironmentId,
  attachment: TeamRelayAttachment,
  m: MessageResolver,
): Promise<void> {
  const minted = await mintPingFileDownloadUrl(
    environmentId,
    { sha256: attachment.sha256, name: attachment.name, mime: attachment.mime, download: true },
    m,
  );
  if (!minted.ok) {
    showBriefToast(minted.error);
    return;
  }
  // Photos and videos stream directly into the device library natively without buffering in JS.
  if (mediaLibraryKind(attachment.mime) !== null) {
    await saveMediaUrlToLibrary(
      minted.url,
      { name: attachment.name, mimeType: attachment.mime },
      m,
    );
    return;
  }
  if (attachment.size > SHARE_FILE_MAX_BYTES) {
    await offerOpenLargeFileInBrowser(minted.url, m);
    return;
  }
  const controller = new AbortController();
  try {
    const response = await platformFetch(minted.url, { signal: controller.signal });
    if (!response.ok) {
      showBriefToast(m(msg`Could not download file (HTTP ${{ status: response.status }}).`));
      return;
    }
    const bytes = await readBoundedResponseBytes(response, SHARE_FILE_MAX_BYTES, () =>
      controller.abort(),
    );
    if (bytes === null) {
      await offerOpenLargeFileInBrowser(minted.url, m);
      return;
    }
    await shareFile(bytes, attachment.name);
  } catch {
    showBriefToast(m(msg("Could not download that file.")));
  }
}

/** Uploads a picked cache file through Ping's signed upload endpoint (flag `files`). */
export async function uploadPickedPingFile(
  environmentId: EnvironmentId,
  groupId: string,
  picked: PickedAttachment,
  m: MessageResolver,
): Promise<
  | { readonly ok: true; readonly attachment: TeamRelayAttachment }
  | { readonly ok: false; readonly error: string }
> {
  const mime = picked.mimeType || "application/octet-stream";
  const limit = pingFileUploadLimit(environmentId);
  try {
    if (picked.sizeBytes <= 0) {
      return { ok: false, error: m(msg("That file is empty.")) };
    }
    if (picked.sizeBytes > limit.maxBytes) {
      return {
        ok: false,
        error: limit.indirect
          ? m(msg("This connection accepts files up to 50 MB."))
          : m(msg("Files are at most 100 MB.")),
      };
    }
    const minted = await runAtomCommand(
      appAtomRegistry,
      teamRelayEnvironment.pingFileUploadUrl,
      {
        environmentId,
        input: { groupId, name: picked.name, mime, size: picked.sizeBytes },
      },
      { reportFailure: false },
    );
    if (minted._tag === "Failure") {
      return {
        ok: false,
        error:
          teamRelayFailure(squashAtomCommandFailure(minted)) ??
          m(msg("Could not start the upload.")),
      };
    }
    const url = resolveEnvironmentUrl(environmentId, minted.value.relativeUrl);
    if (!url) return { ok: false, error: m(msg("Not connected to this server.")) };
    // T3Platform.uploadCacheFile returns only HTTP status (no JSON body for the server-computed
    // sha256), so check size against the connection limit before reading and posting.
    const bytes = await t3Platform().readCacheFileBytes(picked.path);
    if (bytes.byteLength !== picked.sizeBytes) {
      return { ok: false, error: m(msg("Could not read the complete file.")) };
    }
    const response = await platformFetch(url, {
      method: "POST",
      headers: { "Content-Type": mime },
      body: bytes,
    });
    if (!response.ok) {
      const detail = (await response.text().catch(() => "")).trim();
      return {
        ok: false,
        error: detail || m(msg`Upload failed (HTTP ${{ status: response.status }}).`),
      };
    }
    const payload = (await response.json()) as { readonly attachment?: TeamRelayAttachment };
    if (!payload.attachment) {
      return { ok: false, error: m(msg("The server returned no file record.")) };
    }
    return { ok: true, attachment: payload.attachment };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : m(msg("The upload failed.")),
    };
  } finally {
    void t3Platform()
      .removeCacheFiles(picked.path)
      .catch(() => undefined);
  }
}

/** Opens the native media or document picker and uploads the chosen file to Ping. */
export async function pickAndUploadPingFile(
  environmentId: EnvironmentId,
  groupId: string,
  source: "media" | "document",
  m: MessageResolver,
): Promise<
  | { readonly ok: true; readonly attachment: TeamRelayAttachment | null }
  | { readonly ok: false; readonly error: string }
> {
  const limit = pingFileUploadLimit(environmentId);
  const options = {
    selectionLimit: 1,
    includeVideos: true,
    maxImageBytes: limit.maxBytes,
    maxImageEdge: 4096,
    imageMimeTypes: ["image/png", "image/jpeg", "image/gif", "image/webp"],
    maxVideoBytes: limit.maxBytes,
    shutterLabel: m(msg("Take photo")),
    recordingLabel: m(msg("Recording")),
    startVideoLabel: m(msg("Start recording")),
    stopVideoLabel: m(msg("Stop recording")),
  };
  const result =
    source === "media"
      ? await getUiKit().pickMedia(options)
      : await getUiKit().pickDocuments(options);
  const picked = result.attachments[0];
  if (!picked) {
    if (result.failedNames.length > 0) {
      return { ok: false, error: m(msg("Could not read the selected file.")) };
    }
    return { ok: true, attachment: null };
  }
  return uploadPickedPingFile(environmentId, groupId, picked, m);
}
