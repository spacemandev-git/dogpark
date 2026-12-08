/** iOS sign-in browser: ASWebAuthenticationSession, which returns the callback URL directly. */

export class AuthCancelled extends Error {
  constructor() {
    super('Sign-in was cancelled.');
  }
}

@NativeClass()
class PresentationAnchor extends NSObject implements ASWebAuthenticationPresentationContextProviding {
  static ObjCProtocols = [ASWebAuthenticationPresentationContextProviding];

  presentationAnchorForWebAuthenticationSession(_session: ASWebAuthenticationSession): UIWindow {
    const scenes = UIApplication.sharedApplication.connectedScenes.allObjects;
    for (let i = 0; i < scenes.count; i++) {
      const scene = scenes.objectAtIndex(i);
      if (scene instanceof UIWindowScene && scene.keyWindow) return scene.keyWindow;
    }
    return UIApplication.sharedApplication.keyWindow as UIWindow;
  }
}

let session: ASWebAuthenticationSession | null = null;
let anchor: PresentationAnchor | null = null;

export function completeAuthSession(_url: string): boolean {
  // iOS hands the callback to the session's completion handler, never as an app link.
  return false;
}

export function openAuthSession(url: string, callbackScheme: string): Promise<string> {
  return new Promise((resolve, reject) => {
    session?.cancel();
    session = ASWebAuthenticationSession.alloc().initWithURLCallbackURLSchemeCompletionHandler(
      NSURL.URLWithString(url),
      callbackScheme,
      (callback: NSURL | null, error: NSError | null) => {
        session = null;
        if (callback?.absoluteString) resolve(callback.absoluteString);
        else if (error && error.code === 1 /* ASWebAuthenticationSessionErrorCode.CanceledLogin */) reject(new AuthCancelled());
        else reject(new Error(error?.localizedDescription ?? 'Sign-in failed.'));
      },
    );
    anchor ??= PresentationAnchor.new() as PresentationAnchor;
    session.presentationContextProvider = anchor;
    // Share cookies with Safari so a person already signed in to their PDS is not asked again.
    session.prefersEphemeralWebBrowserSession = false;
    if (!session.start()) reject(new Error('Could not open the sign-in page.'));
  });
}
