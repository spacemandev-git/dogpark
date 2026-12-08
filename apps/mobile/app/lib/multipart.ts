/**
 * The `multipart/form-data` wire format for `POST /api/media`, as an ordered list of text and byte
 * pieces. Each platform joins the pieces natively, so a 25 MB file is never copied through
 * JavaScript strings. Pure: no NativeScript.
 */

export interface MultipartPieces {
  contentType: string;
  pieces: (string | Uint8Array)[];
}

/** Quotes a form field or file name: no CR, LF or double quote may reach the header line. */
function quoted(value: string): string {
  return value.replace(/[\r\n"]/g, '_');
}

export function multipartPieces(
  fields: Readonly<Record<string, string>>,
  file: { field: string; name: string; type: string; bytes: Uint8Array },
  boundary: string,
): MultipartPieces {
  const pieces: (string | Uint8Array)[] = [];
  for (const [name, value] of Object.entries(fields)) {
    pieces.push(`--${boundary}\r\nContent-Disposition: form-data; name="${quoted(name)}"\r\n\r\n${value}\r\n`);
  }
  pieces.push(
    `--${boundary}\r\nContent-Disposition: form-data; name="${quoted(file.field)}"; filename="${quoted(file.name || 'file')}"\r\n` +
      `Content-Type: ${file.type || 'application/octet-stream'}\r\n\r\n`,
  );
  pieces.push(file.bytes);
  pieces.push(`\r\n--${boundary}--\r\n`);
  return { contentType: `multipart/form-data; boundary=${boundary}`, pieces };
}

/** A boundary that cannot plausibly occur inside a file. */
export function newBoundary(random: () => number = Math.random): string {
  let tail = '';
  for (let i = 0; i < 24; i++) tail += Math.floor(random() * 36).toString(36);
  return `----DogParkBoundary${tail}`;
}
