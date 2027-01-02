/** How long a standalone turn (`AgentType.runOnce`) may run before its
 * harness stops it: Janet's turn deadline. */
export const STANDALONE_DEADLINE_MS = 5 * 60_000;
/** How long a timer's standalone turn may run. A timer's turn is the
 * scheduled work itself, not a reaction to one message, so it gets longer.
 * It stays under the 30 minutes after which an Interest's lane goes on
 * (`TIMEOUT_LIMIT_MS` in agents/runner), so a turn stopped here has ended
 * before the timer's next occurrence can start. */
export const TIMER_DEADLINE_MS = 25 * 60_000;
