import * as NodeNet from "node:net";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";

const Overlay = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("angle"), degrees: Schema.Finite }),
  Schema.Struct({ kind: Schema.Literal("parked"), x: Schema.Finite, y: Schema.Finite }),
  Schema.Struct({
    kind: Schema.Literal("review"),
    rect: Schema.Tuple([Schema.Finite, Schema.Finite, Schema.Finite, Schema.Finite]),
    seconds: Schema.Finite,
    label: Schema.String,
  }),
]);
export type Overlay = typeof Overlay.Type;
const decode = Schema.decodeUnknownOption(Schema.fromJsonString(Overlay));
export const decodeOverlay = (line: string) => Option.getOrUndefined(decode(line));

export function localReview(
  review: Extract<Overlay, { kind: "review" }>,
  origin: Electron.Point,
  scale: number,
  bounds: Electron.Size,
) {
  const [left, top, width] = review.rect;
  const x = (left - origin.x) / scale,
    y = (top - origin.y) / scale;
  return x >= 0 && y >= 0 && x < bounds.width && y < bounds.height
    ? { x, y, width: width / scale }
    : null;
}

// The server and its helper inherit the per-launch pipe name. Only visual updates travel here.
// Closing the helper's handle removes its marker, even if the server killed it mid-batch.
export function listenForOverlay(
  id: string,
  show: (update: Overlay, socket: NodeNet.Socket) => void,
) {
  const sockets = new Set<NodeNet.Socket>();
  const server = NodeNet.createServer((socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    socket.on("error", () => socket.destroy());
    let line = "";
    socket.setEncoding("utf8");
    socket.setTimeout(5000, () => socket.destroy());
    const read = (chunk: string) => {
      line += chunk;
      if (line.length > 4096) return void socket.destroy();
      if (!line.includes("\n")) return;
      socket.off("data", read);
      socket.setTimeout(0);
      const update = decodeOverlay(line);
      if (!update) return void socket.destroy();
      try {
        show(update, socket);
      } catch {
        socket.destroy();
      }
    };
    socket.on("data", read);
  });
  server.on("error", () => server.close());
  server.listen("\\\\.\\pipe\\t3-tandem-" + id);
  process.env.T3_TANDEM_OVERLAY = id;
  return () => {
    delete process.env.T3_TANDEM_OVERLAY;
    for (const socket of sockets) socket.destroy();
    server.close();
  };
}
