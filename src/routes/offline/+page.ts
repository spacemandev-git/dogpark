// /offline is built once at build time, so the service worker can store it before the first
// offline moment and show it when a page that was never saved cannot be reached.
export const prerender = true;
