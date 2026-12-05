import { deflateSync } from 'node:zlib';

/** Text for a WinAnsi-encoded PDF string: Latin-1 characters as octal escapes, the rest replaced. */
function pdfText(s: string): string {
  let out = '';
  for (const ch of s.replace(/[–—]/g, '-').replace(/€/g, 'EUR')) {
    const c = ch.codePointAt(0)!;
    if (ch === '(' || ch === ')' || ch === '\\') out += '\\' + ch;
    else if (c >= 0x20 && c < 0x7f) out += ch;
    else if (c >= 0xa0 && c <= 0xff) out += '\\' + c.toString(8).padStart(3, '0');
    else out += '?';
  }
  return out;
}

/** A small valid one-page A4 PDF with a title and lines of text (Helvetica). */
export function makePdf(title: string, lines: string[]): Buffer {
  const ops = ['BT', '/F2 20 Tf', '56 770 Td', `(${pdfText(title)}) Tj`, '/F1 12 Tf', '0 -40 Td'];
  for (const line of lines) ops.push(`(${pdfText(line)}) Tj`, '0 -20 Td');
  ops.push('ET', '0.15 0.35 0.6 RG', '3 w', '56 800 m 539 800 l S');
  const stream = ops.join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
    `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((o, i) => {
    offsets.push(Buffer.byteLength(pdf, 'latin1'));
    pdf += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) pdf += `${String(off).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

// 20x16 pixel art; each character is a palette index.
const ROBOT = [
  '....................',
  '.........cc.........',
  '.........cc.........',
  '.....bbbbbbbbbb.....',
  '.....bwwbbbbwwb.....',
  '.....bwkbbbbwkb.....',
  '.....bbbbbbbbbb.....',
  '.....bbrrrrrrbb.....',
  '.....bbbbbbbbbb.....',
  '.......bbbbbb.......',
  '...gbbbbbbbbbbbbg...',
  '...g.bbyybbyybb.g...',
  '...g.bbbbbbbbbb.g...',
  '.....bbbbbbbbbb.....',
  '......bb....bb......',
  '.....bbbb..bbbb.....',
];
const PALETTE: Record<string, [number, number, number]> = {
  '.': [238, 242, 247],
  b: [37, 89, 153],
  w: [255, 255, 255],
  k: [20, 24, 32],
  r: [214, 69, 65],
  c: [240, 180, 41],
  g: [120, 130, 145],
  y: [240, 180, 41],
};

/** The robot picture of the robotics option as a PNG (pixel art, scaled up). */
export function robotPng(scale = 12): Buffer {
  const w = ROBOT[0]!.length * scale;
  const h = ROBOT.length * scale;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const row = ROBOT[Math.floor(y / scale)]!;
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const [r, g, b] = PALETTE[row[Math.floor(x / scale)]!] ?? PALETTE['.']!;
      const o = y * (w * 3 + 1) + 1 + x * 3;
      raw[o] = r;
      raw[o + 1] = g;
      raw[o + 2] = b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // truecolour RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
