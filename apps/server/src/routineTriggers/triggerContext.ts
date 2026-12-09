/**
 * What triggered one routine run, kept so the host can aim the run's typed outputs: the Slack
 * thread or PR to answer, and how many bot-to-bot hops led here. Never message text.
 */
export interface RoutineTriggerContext {
  readonly slack?: { readonly botId: string; readonly channel: string; readonly threadTs?: string };
  readonly github?: { readonly repo?: string; readonly pr?: number };
  readonly hops: number;
}
