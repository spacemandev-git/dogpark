/**
 * The atproto handle syntax (atproto.com/specs/handle), and the top-level names a PDS refuses
 * (`@atproto/syntax` `DISALLOWED_TLDS`, which allows `.test` for local networks). Checked here so a
 * person is told before being sent to their server, not after.
 */

const HANDLE = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/;
const REFUSED_TLDS = ['.local', '.arpa', '.invalid', '.localhost', '.internal', '.example', '.alt', '.onion'];

export function isValidHandle(handle: string): boolean {
	return handle.length <= 253 && HANDLE.test(handle) && !REFUSED_TLDS.some((tld) => handle.endsWith(tld));
}
