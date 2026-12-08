/**
 * iOS has no `adjustResize`: the keyboard covers the bottom of the screen, including composers and
 * Post buttons docked there. This gives each page what Android's manifest setting gives it: while
 * the keyboard is up, the page is told how much of its content the keyboard covers, which `Screen`
 * takes off its bottom, and the focused field is scrolled into view if it sits in a scroll view.
 * It also puts the keyboard away the way other iOS apps do, since a multi-line field has no Return
 * to do it: dragging a scroll view, or tapping anything on the page that is not itself a control.
 * A no-op on Android, where Back puts the keyboard away.
 *
 * Not `additionalSafeAreaInsets`: NativeScript resets those on every layout of a page that sits in
 * a frame inside another page (every tab). Not IQKeyboardManager either: it slides the whole window
 * up, which pushes headers off screen and leaves docked composers under the keyboard.
 */

import type { Page } from '@nativescript/core';

const pages = new Map<Page, (covered: number) => void>();
/** Top of the keyboard in screen coordinates; Infinity while it is down. */
let keyboardTop = Number.POSITIVE_INFINITY;
let observing = false;

function firstResponderIn(view: UIView): UIView | null {
  if (view.isFirstResponder) return view;
  const children = view.subviews;
  for (let i = 0; i < children.count; i++) {
    const found = firstResponderIn(children.objectAtIndex(i));
    if (found) return found;
  }
  return null;
}

/** Scrolls the nearest scroll view so the focused field, and what follows it, show above the keyboard. */
function revealFocused(root: UIView): void {
  const field = firstResponderIn(root);
  if (!field) return;
  let parent = field.superview;
  while (parent && !(parent instanceof UIScrollView)) parent = parent.superview;
  // A text view scrolls its own text; only an enclosing scroll view needs moving.
  if (!parent || parent === field) return;
  const rect = field.convertRectToView(field.bounds, parent);
  // Room below the field for the button that usually submits it (Save profile, Check in).
  const below = 72;
  parent.scrollRectToVisibleAnimated(CGRectMake(rect.origin.x, rect.origin.y - 12, rect.size.width, rect.size.height + 12 + below), true);
}

// UIScrollViewKeyboardDismissMode.OnDrag; the typings declare a const enum, which isolated transpilation cannot inline.
const DISMISS_ON_DRAG = 1 as UIScrollViewKeyboardDismissMode;

/**
 * Scroll views under `view` hide the keyboard when dragged. Set each time the keyboard comes up, so
 * scroll views a screen made since are included. Text views scroll their own text and are left be.
 */
function dismissOnDrag(view: UIView): void {
  if (view instanceof UIScrollView && !(view instanceof UITextView)) {
    view.keyboardDismissMode = DISMISS_ON_DRAG;
    // A form shorter than the screen does not scroll, so a drag would never start; let it bounce.
    if (view.contentSize.width <= view.bounds.size.width + 1) view.alwaysBounceVertical = true;
  }
  const children = view.subviews;
  for (let i = 0; i < children.count; i++) dismissOnDrag(children.objectAtIndex(i));
}

/** Whether a touch on `view` belongs to something that handles taps itself (a button, a field, a tappable row). */
function handlesTaps(view: UIView | null, root: UIView, own: UIGestureRecognizer): boolean {
  for (let v = view; v && v !== root; v = v.superview) {
    if (v instanceof UIControl || v instanceof UITextView || v instanceof UITextField) return true;
    const recognizers = v.gestureRecognizers;
    for (let i = 0; recognizers && i < recognizers.count; i++) {
      const r = recognizers.objectAtIndex(i);
      // A double tap (reply to a channel message) does not compete with a single tap.
      if (r !== own && r instanceof UITapGestureRecognizer && r.numberOfTapsRequired === 1) return true;
    }
  }
  return false;
}

interface TapOutside {
  recognizer: UITapGestureRecognizer;
  handler: NSObject;
}

type TapHandler = NSObject & UIGestureRecognizerDelegate;
// NSObject does not exist on Android, where this module is loaded too, so the class is made on first use.
let TapHandlerClass: typeof NSObject | null = null;

function newTapHandler(): TapHandler {
  if (!TapHandlerClass) {
    @NativeClass()
    class Handler extends NSObject implements UIGestureRecognizerDelegate {
      static ObjCProtocols = [UIGestureRecognizerDelegate];
      static ObjCExposedMethods = { tapped: { returns: interop.types.void, params: [UITapGestureRecognizer] } };

      tapped(recognizer: UITapGestureRecognizer): void {
        recognizer.view?.endEditing(true);
      }

      gestureRecognizerShouldReceiveTouch(recognizer: UIGestureRecognizer, touch: UITouch): boolean {
        return Number.isFinite(keyboardTop) && !!recognizer.view && !handlesTaps(touch.view, recognizer.view, recognizer);
      }

      gestureRecognizerShouldRecognizeSimultaneouslyWithGestureRecognizer(): boolean {
        return true;
      }

      // A double tap (reply) keeps the keyboard: a single tap puts it away only once that has failed.
      gestureRecognizerShouldRequireFailureOfGestureRecognizer(_own: UIGestureRecognizer, other: UIGestureRecognizer): boolean {
        return other instanceof UITapGestureRecognizer && other.numberOfTapsRequired > 1;
      }
    }
    TapHandlerClass = Handler;
  }
  return TapHandlerClass.new() as TapHandler;
}

/**
 * A tap on the page that no control takes ends editing. It sees taps only while the keyboard is up,
 * never cancels them, and runs alongside every other recognizer, so nothing else changes.
 */
function tapOutside(root: UIView): TapOutside {
  const handler = newTapHandler();
  const recognizer = UITapGestureRecognizer.alloc().initWithTargetAction(handler, 'tapped');
  recognizer.cancelsTouchesInView = false;
  recognizer.delegate = handler;
  root.addGestureRecognizer(recognizer);
  // Target and delegate are weak references; the returned object keeps the handler alive.
  return { recognizer, handler };
}

function fit(page: Page, apply: (covered: number) => void): void {
  const view = (page.viewController as UIViewController | undefined)?.view;
  if (!view) return;
  let covered = 0;
  if (view.window && Number.isFinite(keyboardTop)) {
    const frame = view.convertRectToView(view.bounds, null);
    // NativeScript lays the page out above its bottom safe area (home indicator), so that part of
    // what the keyboard covers is already clear.
    const contentBottom = frame.origin.y + frame.size.height - view.safeAreaInsets.bottom;
    covered = Math.max(0, Math.round(contentBottom - keyboardTop));
  }
  apply(covered);
  if (covered > 0) dismissOnDrag(view);
  // After NativeScript's layout for the new margin, which it runs on the next pass.
  if (covered > 0) setTimeout(() => revealFocused(view), 50);
}

function keyboardMoved(top: number): void {
  keyboardTop = top;
  for (const [page, apply] of pages) fit(page, apply);
}

function observe(): void {
  if (observing) return;
  observing = true;
  const center = NSNotificationCenter.defaultCenter;
  center.addObserverForNameObjectQueueUsingBlock(UIKeyboardWillChangeFrameNotification, null, NSOperationQueue.mainQueue, (note) => {
    const end = (note.userInfo?.objectForKey(UIKeyboardFrameEndUserInfoKey) as NSValue | undefined)?.CGRectValue;
    const screen = UIScreen.mainScreen.bounds.size.height;
    // A keyboard that ends below the screen, or a floating one, covers nothing.
    keyboardMoved(end && end.origin.y < screen && end.origin.y + end.size.height >= screen - 1 ? end.origin.y : Number.POSITIVE_INFINITY);
  });
  center.addObserverForNameObjectQueueUsingBlock(UIKeyboardWillHideNotification, null, NSOperationQueue.mainQueue, () => keyboardMoved(Number.POSITIVE_INFINITY));
}

/**
 * Calls `apply` with the height in points the keyboard covers of `page`'s content (0 while it is
 * down) for as long as the page is loaded. Returns the function that stops it.
 */
export function avoidKeyboard(page: Page, apply: (covered: number) => void): () => void {
  if (!__IOS__) return () => {};
  observe();
  pages.set(page, apply);
  const root = (page.viewController as UIViewController | undefined)?.view;
  const tap = root ? tapOutside(root) : null;
  fit(page, apply);
  return () => {
    pages.delete(page);
    tap?.recognizer.view?.removeGestureRecognizer(tap.recognizer);
  };
}
