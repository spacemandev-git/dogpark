/**
 * Sign-in through the person's PDS in an in-app browser that shares the system browser's cookies
 * (ASWebAuthenticationSession on iOS, Custom Tabs on Android). Resolves with the URL the API
 * redirected back to (`dogpark://auth?code=…`), or rejects with `AuthCancelled`.
 */
export declare class AuthCancelled extends Error {}
export declare function openAuthSession(url: string, callbackScheme: string): Promise<string>;
/** Android delivers the callback as an app link; the app-link handler passes it here first. */
export declare function completeAuthSession(url: string): boolean;
