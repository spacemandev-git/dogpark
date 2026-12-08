/** iOS document picker: UIDocumentPickerViewController in copy mode, so files land in our sandbox. */

import { File, Utils } from '@nativescript/core';
import type { PickedDocument } from './documents.d.ts';
import { mimeForName } from './bytes.ts';

@NativeClass()
class PickerDelegate extends NSObject implements UIDocumentPickerDelegate {
  static ObjCProtocols = [UIDocumentPickerDelegate];
  done!: (urls: NSURL[]) => void;

  static make(done: (urls: NSURL[]) => void): PickerDelegate {
    const d = PickerDelegate.new() as PickerDelegate;
    d.done = done;
    return d;
  }

  documentPickerDidPickDocumentsAtURLs(_controller: UIDocumentPickerViewController, urls: NSArray<NSURL>): void {
    const list: NSURL[] = [];
    for (let i = 0; i < urls.count; i++) list.push(urls.objectAtIndex(i));
    this.done(list);
  }

  documentPickerWasCancelled(_controller: UIDocumentPickerViewController): void {
    this.done([]);
  }
}

let retained: PickerDelegate | null = null;

export function pickDocuments(multiple: boolean): Promise<PickedDocument[]> {
  return new Promise((resolve) => {
    const types = NSArray.arrayWithObject(UTTypeData);
    const picker = UIDocumentPickerViewController.alloc().initForOpeningContentTypesAsCopy(types, true);
    picker.allowsMultipleSelection = multiple;
    retained = PickerDelegate.make((urls) => {
      retained = null;
      resolve(
        urls.flatMap((url) => {
          const path = url.path;
          if (!path) return [];
          const name = url.lastPathComponent ?? path.split('/').pop() ?? 'file';
          const type = UTType.typeWithFilenameExtension(url.pathExtension ?? '');
          return [{ path, name, size: File.fromPath(path).size, mime: type?.preferredMIMEType ?? mimeForName(name) }];
        }),
      );
    });
    picker.delegate = retained;
    Utils.ios.getVisibleViewController(Utils.ios.getRootViewController())?.presentViewControllerAnimatedCompletion(picker, true, () => {});
  });
}
