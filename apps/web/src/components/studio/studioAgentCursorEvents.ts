/**
 * What an agent's Studio requests look like to the agent cursor, per Studio scope. Discrete
 * events only: the overlay owns every frame of motion.
 */
export type StudioAgentCursorEvent =
  | {
      readonly type: "start";
      readonly sequence: number;
      /** Picks the spot: a command id or a read method, so a command returns to its spot. */
      readonly key: string;
    }
  | {
      readonly type: "end";
      readonly sequence: number;
      /** A command that ran: the cursor clicks where it landed. */
      readonly click: boolean;
    };

export type StudioAgentCursorSignal =
  | { readonly type: "start"; readonly key: string }
  | { readonly type: "end"; readonly click: boolean };

const listeners = new Map<string, Set<(event: StudioAgentCursorEvent) => void>>();
let sequence = 0;

export function emitStudioAgentCursor(scope: string, signal: StudioAgentCursorSignal): void {
  sequence += 1;
  const event = { ...signal, sequence };
  for (const listener of listeners.get(scope) ?? []) listener(event);
}

export function subscribeStudioAgentCursor(
  scope: string,
  listener: (event: StudioAgentCursorEvent) => void,
): () => void {
  let set = listeners.get(scope);
  if (set === undefined) {
    set = new Set();
    listeners.set(scope, set);
  }
  set.add(listener);
  return () => {
    set.delete(listener);
    if (set.size === 0 && listeners.get(scope) === set) listeners.delete(scope);
  };
}

/** The cursor key for a request: the command an `engine.execute` runs, else the method. */
export function studioAgentCursorKey(method: string, params: unknown): string {
  if (
    method === "engine.execute" &&
    typeof params === "object" &&
    params !== null &&
    "command" in params &&
    typeof params.command === "string" &&
    params.command
  ) {
    return `command:${params.command}`;
  }
  return `method:${method}`;
}
