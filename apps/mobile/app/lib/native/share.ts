/** The system share sheet, for event links. */

import { Application, Utils } from '@nativescript/core';

export function shareText(text: string, subject = ''): void {
  if (__ANDROID__) {
    const intent = new android.content.Intent(android.content.Intent.ACTION_SEND);
    intent.setType('text/plain');
    intent.putExtra(android.content.Intent.EXTRA_TEXT, text);
    if (subject) intent.putExtra(android.content.Intent.EXTRA_SUBJECT, subject);
    const chooser = android.content.Intent.createChooser(intent, subject || 'Share');
    const activity = Application.android.foregroundActivity ?? Application.android.startActivity;
    activity?.startActivity(chooser);
  }
  if (__IOS__) {
    const items = NSArray.arrayWithObject(text);
    const controller = UIActivityViewController.alloc().initWithActivityItemsApplicationActivities(items, null);
    const root = Utils.ios.getVisibleViewController(Utils.ios.getRootViewController());
    // iPad presents the sheet as a popover, which needs an anchor.
    if (controller.popoverPresentationController && root) {
      controller.popoverPresentationController.sourceView = root.view;
      controller.popoverPresentationController.sourceRect = root.view.bounds;
    }
    root?.presentViewControllerAnimatedCompletion(controller, true, () => {});
  }
}
