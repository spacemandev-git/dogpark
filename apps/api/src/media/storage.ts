/**
 * Where media bytes live. Two drivers behind one small interface: a local directory for
 * development and tests, and S3 (Tigris in production) through Bun's built-in client. Neither ever
 * makes an object public: every read goes through the API's `/media` routes.
 */

import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import type { Config } from '../config.ts';

export interface StoredObject {
  size: number;
  /** The bytes from `start` up to, not including, `end`. */
  stream(start: number, end: number): ReadableStream<Uint8Array>;
}

export interface MediaStorage {
  /** Stores the file at `path` (which the caller then deletes) under `key`. */
  putFile(key: string, path: string, contentType: string): Promise<void>;
  /** Null when there is no such object. */
  open(key: string): Promise<StoredObject | null>;
  /** Missing keys are not an error. */
  delete(key: string): Promise<void>;
}

/** Keys are random (see `newStorageKey`), but anything reaching the fs driver is still checked to stay inside its directory. */
const KEY_PATTERN = /^[A-Za-z0-9_-]{1,64}(?:\/[A-Za-z0-9_-]{1,64}){0,2}$/;

export function createFsStorage(dir: string): MediaStorage {
  const root = resolve(dir);
  const pathOf = (key: string): string => {
    if (!KEY_PATTERN.test(key)) throw new Error('Invalid storage key.');
    const path = resolve(join(root, key));
    if (!path.startsWith(root + sep)) throw new Error('Invalid storage key.');
    return path;
  };
  return {
    async putFile(key, path) {
      const target = pathOf(key);
      await mkdir(dirname(target), { recursive: true });
      try {
        await rename(path, target);
      } catch {
        // Across file systems rename fails; copy instead. The caller removes the source.
        await Bun.write(target, Bun.file(path));
      }
    },
    async open(key) {
      const path = pathOf(key);
      let size: number;
      try {
        size = (await stat(path)).size;
      } catch {
        return null;
      }
      return { size, stream: (start, end) => Bun.file(path).slice(start, end).stream() };
    },
    async delete(key) {
      await rm(pathOf(key), { force: true });
    },
  };
}

export function createS3Storage(s3: Config['media']['s3']): MediaStorage {
  if (!s3.bucket) throw new Error('MEDIA_DRIVER is s3 but BUCKET_NAME is empty.');
  const client = new Bun.S3Client({
    bucket: s3.bucket,
    endpoint: s3.endpoint || undefined,
    region: s3.region || undefined,
    accessKeyId: s3.accessKeyId || undefined,
    secretAccessKey: s3.secretAccessKey || undefined,
  });
  return {
    async putFile(key, path, contentType) {
      // Bun switches to a multipart upload for large bodies by itself.
      await client.write(key, Bun.file(path), { type: contentType, acl: 'private' });
    },
    async open(key) {
      let size: number;
      try {
        size = (await client.stat(key)).size;
      } catch {
        return null;
      }
      return { size, stream: (start, end) => client.file(key).slice(start, end).stream() };
    },
    async delete(key) {
      try {
        await client.delete(key);
      } catch {
        // Deleting a missing object is not an error for callers.
      }
    },
  };
}

export function createStorage(config: Config['media']): MediaStorage {
  return config.driver === 's3' ? createS3Storage(config.s3) : createFsStorage(config.fsDir);
}
