/** The current time for relative dates ("5 min ago"), ticking every 30 seconds so they stay true. */
let now = $state(Date.now());
setInterval(() => (now = Date.now()), 30_000);

export const clock = {
  get now() {
    return now;
  },
};
