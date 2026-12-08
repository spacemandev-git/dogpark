/**
 * iOS HTTP for client-core: `NSURLSession` data tasks with a delegate on the main queue, so the
 * request runs natively in the background while progress, data and completion arrive on the
 * JavaScript thread. Uploads report real progress (`didSendBodyData`) and are really cancelled.
 *
 * Not built or run yet: this repository's machines have no Xcode. Checked by reading and typecheck.
 */

import type { HttpRequest, HttpResponse } from '@dogpark/client-core';
import { multipartPieces, newBoundary } from '../multipart.ts';
import { fromNSData, toNSData } from './bytes.ts';

const JSON_TIMEOUT_S = 60;
const UPLOAD_TIMEOUT_S = 600;

interface TaskState {
  data: NSMutableData;
  onProgress?: (sent: number, total: number) => void;
  resolve: (response: HttpResponse) => void;
  reject: (error: Error) => void;
  response: NSHTTPURLResponse | null;
}

const tasks = new Map<number, TaskState>();

@NativeClass()
class SessionDelegate extends NSObject implements NSURLSessionDataDelegate, NSURLSessionTaskDelegate {
  static ObjCProtocols = [NSURLSessionDataDelegate, NSURLSessionTaskDelegate];

  URLSessionDataTaskDidReceiveResponseCompletionHandler(
    _session: NSURLSession,
    task: NSURLSessionDataTask,
    response: NSURLResponse,
    completionHandler: (disposition: NSURLSessionResponseDisposition) => void,
  ): void {
    const state = tasks.get(task.taskIdentifier);
    if (state) state.response = response as NSHTTPURLResponse;
    // NSURLSessionResponseDisposition.Allow; a const enum cannot be read under verbatimModuleSyntax.
    completionHandler(1);
  }

  URLSessionDataTaskDidReceiveData(_session: NSURLSession, task: NSURLSessionDataTask, data: NSData): void {
    tasks.get(task.taskIdentifier)?.data.appendData(data);
  }

  URLSessionTaskDidSendBodyDataTotalBytesSentTotalBytesExpectedToSend(_session: NSURLSession, task: NSURLSessionTask, _sent: number, totalSent: number, expected: number): void {
    tasks.get(task.taskIdentifier)?.onProgress?.(totalSent, expected);
  }

  URLSessionTaskDidCompleteWithError(_session: NSURLSession, task: NSURLSessionTask, error: NSError | null): void {
    const state = tasks.get(task.taskIdentifier);
    tasks.delete(task.taskIdentifier);
    if (!state) return;
    if (error || !state.response) {
      state.reject(new Error(error?.localizedDescription ?? 'The request failed.'));
      return;
    }
    const response = state.response;
    const body = state.data;
    state.resolve({
      status: response.statusCode,
      header: (name) => {
        const value = response.valueForHTTPHeaderField(name);
        return value ?? null;
      },
      text: async () => String(NSString.alloc().initWithDataEncoding(body, NSUTF8StringEncoding) ?? ''),
      bytes: async () => fromNSData(body),
    });
  }
}

let session: NSURLSession | null = null;
let delegate: SessionDelegate | null = null;

function sharedSession(): NSURLSession {
  if (!session) {
    delegate = SessionDelegate.new() as SessionDelegate;
    const config = NSURLSessionConfiguration.ephemeralSessionConfiguration;
    // Bearer tokens only: no cookies are kept or sent.
    config.HTTPShouldSetCookies = false;
    session = NSURLSession.sessionWithConfigurationDelegateDelegateQueue(config, delegate, NSOperationQueue.mainQueue);
  }
  return session;
}

function joined(pieces: (string | Uint8Array)[]): NSData {
  const data = NSMutableData.alloc().init();
  for (const piece of pieces) {
    if (typeof piece === 'string') data.appendData(NSString.stringWithString(piece).dataUsingEncoding(NSUTF8StringEncoding)!);
    else data.appendData(toNSData(piece));
  }
  return data;
}

export async function httpRequest(request: HttpRequest): Promise<HttpResponse> {
  const headers = { ...request.headers };
  let body: NSData | null = null;
  if (typeof request.body === 'string') body = NSString.stringWithString(request.body).dataUsingEncoding(NSUTF8StringEncoding);
  else if (request.body instanceof Uint8Array) body = toNSData(request.body);
  else if (request.body) {
    const { file } = request.body.file;
    const form = multipartPieces(request.body.fields, { field: request.body.file.field, name: file.name, type: file.type, bytes: await file.bytes() }, newBoundary());
    body = joined(form.pieces);
    headers['content-type'] = form.contentType;
  }
  if (request.cancel?.cancelled) throw new Error('Cancelled.');

  const url = NSURL.URLWithString(request.url);
  if (!url) throw new Error('That address is not valid.');
  const req = NSMutableURLRequest.requestWithURL(url);
  req.HTTPMethod = request.method;
  req.timeoutInterval = body && body.length > 64 * 1024 ? UPLOAD_TIMEOUT_S : JSON_TIMEOUT_S;
  for (const [key, value] of Object.entries(headers)) req.setValueForHTTPHeaderField(value, key);

  const urlSession = sharedSession();
  return new Promise<HttpResponse>((resolve, reject) => {
    const task = body ? urlSession.uploadTaskWithRequestFromData(req, body) : urlSession.dataTaskWithRequest(req);
    tasks.set(task.taskIdentifier, { data: NSMutableData.alloc().init(), resolve, reject, response: null, ...(request.onUploadProgress ? { onProgress: request.onUploadProgress } : {}) });
    request.cancel?.onCancel(() => task.cancel());
    task.resume();
  });
}
