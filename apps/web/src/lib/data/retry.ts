/**
 * "Try again" for a list whose live subscription failed. The realtime hub already resubscribes when
 * the connection comes back; when the person asks, reloading the page starts everything afresh.
 */
export function retry(): void {
  location.reload();
}
