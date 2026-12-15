/** Uploads a picture chosen in a form (group avatar or banner, profile picture, event banner) and answers its media ID. */
import { social } from './client.ts';
import { pickedFromFile } from './platform.ts';

export async function uploadImage(file: File, scope: { kind: 'group' | 'profile'; id: string }): Promise<string> {
  return (await social.media.upload(pickedFromFile(file), scope).done).id;
}
