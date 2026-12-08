/**
 * Picking things to attach: photos and videos from the library, a new photo from the camera, or any
 * file. Each result carries its bytes, name, MIME type and size, which is what `uploadMedia` needs.
 */

import { File, ImageSource, knownFolders, path as fsPath } from '@nativescript/core';
import { create as createImagePicker, type ImagePickerMediaType } from '@nativescript/imagepicker';
import { requestPermissions as requestCameraPermissions, takePicture } from '@nativescript/camera';
import { LIMITS } from '@dogpark/shared';
import { mimeForName, readFileBytes } from './bytes.ts';
import { pickDocuments } from './documents';
import type { PickedFile } from '../../data/types.ts';

function toPicked(path: string, name: string, mime: string): PickedFile {
  const bytes = readFileBytes(path);
  return { name, mime, size: bytes.length, bytes, previewPath: mime.startsWith('image/') ? path : undefined };
}

/** Photos and videos from the library, up to `max`. Uses the Android photo picker, so no storage permission. */
export async function pickMedia(max: number = LIMITS.attachmentsPerItem): Promise<PickedFile[]> {
  const picker = createImagePicker({
    mode: max > 1 ? 'multiple' : 'single',
    maximumNumberOfSelection: max,
    // ImagePickerMediaType.Any; the typings declare a const enum, which isolated transpilation cannot inline.
    mediaType: 0 as ImagePickerMediaType,
    android: { use_photo_picker: true },
  });
  const auth = await picker.authorize();
  if (!auth.authorized) throw new Error('Dog Park needs access to your photos to attach them. You can allow it in Settings.');
  const selection = await picker.present();
  return selection.slice(0, max).map((s) => {
    const name = s.originalFilename || s.filename || (s.path.split('/').pop() ?? 'photo');
    return toPicked(s.path, name, mimeForName(name));
  });
}

/** A new photo from the camera. Returns null if the person backs out. */
export async function takePhoto(): Promise<PickedFile | null> {
  try {
    await requestCameraPermissions();
  } catch {
    throw new Error('Dog Park needs the camera to take a photo. You can allow it in Settings.');
  }
  let asset;
  try {
    asset = await takePicture({ saveToGallery: false, keepAspectRatio: true, width: 2048, height: 2048 });
  } catch {
    return null;
  }
  const image = await ImageSource.fromAsset(asset);
  const out = fsPath.join(knownFolders.temp().path, `photo-${Date.now()}.jpg`);
  if (!(await image.saveToFileAsync(out, 'jpg', 85))) throw new Error('Could not save the photo.');
  return toPicked(out, `Photo ${new Date().toISOString().slice(0, 10)}.jpg`, 'image/jpeg');
}

/** Any file from the system document picker. */
export async function pickFiles(multiple = true): Promise<PickedFile[]> {
  const docs = await pickDocuments(multiple);
  return docs.map((d) => {
    if (d.size > LIMITS.uploadHardMaxBytes) {
      File.fromPath(d.path).removeSync();
      throw new Error(`${d.name} is too large to upload.`);
    }
    return toPicked(d.path, d.name, d.mime);
  });
}
