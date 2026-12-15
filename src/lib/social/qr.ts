/** Turns ticket codes into QR path data, so tickets render as an inline SVG without any HTML strings. */
import qrcode from 'qrcode-generator';

export interface QrShape {
  /** Modules per side, plus the 4-module quiet zone on each side. */
  size: number;
  /** One SVG path covering every dark module. */
  d: string;
}

export function qrShape(text: string): QrShape {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const count = qr.getModuleCount();
  const quiet = 4;
  let d = '';
  for (let row = 0; row < count; row++) {
    for (let col = 0; col < count; col++) {
      if (qr.isDark(row, col)) d += `M${col + quiet} ${row + quiet}h1v1h-1z`;
    }
  }
  return { size: count + quiet * 2, d };
}
