/** Android document picker: ACTION_OPEN_DOCUMENT, copying each picked file into the temp folder. */

import { Application, knownFolders, path as fsPath, type AndroidActivityResultEventData } from '@nativescript/core';
import type { PickedDocument } from './documents.d.ts';
import { mimeForName } from './bytes.ts';

const REQUEST = 4917;

function describe(uri: android.net.Uri): { name: string; size: number } {
  const resolver = Application.android.context.getContentResolver();
  const cursor = resolver.query(uri, null, null, null, null);
  let name = 'file';
  let size = 0;
  if (cursor) {
    try {
      if (cursor.moveToFirst()) {
        const n = cursor.getColumnIndex(android.provider.OpenableColumns.DISPLAY_NAME);
        const s = cursor.getColumnIndex(android.provider.OpenableColumns.SIZE);
        if (n >= 0) name = cursor.getString(n) ?? name;
        if (s >= 0 && !cursor.isNull(s)) size = cursor.getLong(s);
      }
    } finally {
      cursor.close();
    }
  }
  return { name, size };
}

function copyToTemp(uri: android.net.Uri, name: string): string {
  const out = fsPath.join(knownFolders.temp().path, `${Date.now()}-${name.replace(/[^\w.-]+/g, '_')}`);
  const input = Application.android.context.getContentResolver().openInputStream(uri);
  if (!input) throw new Error(`Could not read ${name}.`);
  const output = new java.io.FileOutputStream(out);
  try {
    const buffer = Array.create('byte', 64 * 1024);
    for (let read = input.read(buffer); read > 0; read = input.read(buffer)) output.write(buffer, 0, read);
  } finally {
    input.close();
    output.close();
  }
  return out;
}

export function pickDocuments(multiple: boolean): Promise<PickedDocument[]> {
  return new Promise((resolve, reject) => {
    const activity = Application.android.foregroundActivity ?? Application.android.startActivity;
    if (!activity) return reject(new Error('The app is not ready to pick files.'));
    const intent = new android.content.Intent(android.content.Intent.ACTION_OPEN_DOCUMENT);
    intent.addCategory(android.content.Intent.CATEGORY_OPENABLE);
    intent.setType('*/*');
    intent.putExtra(android.content.Intent.EXTRA_ALLOW_MULTIPLE, multiple);
    const onResult = (args: AndroidActivityResultEventData) => {
      if (args.requestCode !== REQUEST) return;
      Application.android.off(Application.android.activityResultEvent, onResult);
      if (args.resultCode !== android.app.Activity.RESULT_OK || !args.intent) return resolve([]);
      const uris: android.net.Uri[] = [];
      const clip = args.intent.getClipData();
      if (clip) for (let i = 0; i < clip.getItemCount(); i++) uris.push(clip.getItemAt(i).getUri());
      else if (args.intent.getData()) uris.push(args.intent.getData()!);
      try {
        resolve(
          uris.map((uri) => {
            const { name, size } = describe(uri);
            const type = Application.android.context.getContentResolver().getType(uri);
            return { path: copyToTemp(uri, name), name, size, mime: type || mimeForName(name) };
          }),
        );
      } catch (e) {
        reject(new Error('Could not read the file you picked.'));
      }
    };
    Application.android.on(Application.android.activityResultEvent, onResult);
    activity.startActivityForResult(intent, REQUEST);
  });
}
