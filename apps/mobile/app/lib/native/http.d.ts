/**
 * One HTTP request for `@dogpark/client-core`'s `Platform.http`, done by the operating system off
 * the JavaScript thread: Android through NativeScript's own background `HttpURLConnection` task,
 * iOS through `NSURLSession`. Resolves for every HTTP status; rejects only on a network failure or
 * when the request is cancelled.
 */
import type { HttpRequest, HttpResponse } from '@dogpark/client-core';

export declare function httpRequest(request: HttpRequest): Promise<HttpResponse>;
