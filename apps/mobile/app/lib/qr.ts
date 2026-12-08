/**
 * QR matrices for event tickets. No maintained NativeScript QR plugin exists, so the matrix is
 * computed in JS (uqr, pure ESM) and drawn natively by `native/qr-image.ts`.
 */

import { encode } from 'uqr';

/** Dark modules as `true`, without a quiet zone (the view draws its own margin). */
export function qrMatrix(text: string): boolean[][] {
  return encode(text, { ecc: 'M', border: 0 }).data;
}
