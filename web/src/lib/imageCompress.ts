/** Client-side shrinking of pasted/dropped images, so embedded images cost little storage and bandwidth. */

/** Longest side of an embedded image; plenty for a description column, even on high-DPI screens. */
export const MAX_SIDE = 1600;
/** Images at most MAX_SIDE wide/high and below this size are uploaded as they are. */
export const SMALL_BYTES = 200 * 1024;
const QUALITY = 0.85;

/** Scaled size that fits into MAX_SIDE, keeping the aspect ratio (never upscales). */
export function fitSize(width: number, height: number, max = MAX_SIDE): { width: number; height: number } {
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** The re-encoded candidate is only used when it is actually smaller. */
export function pickSmaller<T extends { size: number }>(original: T, candidate: T | null): T {
  return candidate && candidate.size < original.size ? candidate : original;
}

/** Whether an image should be re-encoded at all. GIFs never are (it would drop the animation). */
export function needsCompression(type: string, size: number, width: number, height: number): boolean {
  if (type === 'image/gif') return false;
  return Math.max(width, height) > MAX_SIDE || size >= SMALL_BYTES;
}

const EXT: Record<string, string> = { 'image/webp': 'webp', 'image/jpeg': 'jpg', 'image/png': 'png' };

export function renameForType(name: string, type: string): string {
  const ext = EXT[type];
  if (!ext) return name;
  const base = name.replace(/\.[a-z0-9]+$/i, '');
  return `${base}.${ext}`;
}

function encode(canvas: HTMLCanvasElement, type: string): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b && b.type === type ? b : null), type, QUALITY));
}

/**
 * Downscales to MAX_SIDE and re-encodes as WebP. Where the browser cannot encode WebP, PNGs stay PNG (they may be
 * transparent) and others become JPEG. Returns the original when that is smaller or anything fails.
 */
export async function compressImage(file: File): Promise<File> {
  if (file.type === 'image/gif' || typeof createImageBitmap !== 'function') return file;
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return file;
  }
  try {
    if (!needsCompression(file.type, file.size, bitmap.width, bitmap.height)) return file;
    const { width, height } = fitSize(bitmap.width, bitmap.height);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return file;
    ctx.drawImage(bitmap, 0, 0, width, height);
    // JPEG has no alpha: only fall back to it for sources without transparency.
    const blob = (await encode(canvas, 'image/webp')) ?? (file.type === 'image/png' ? await encode(canvas, 'image/png') : await encode(canvas, 'image/jpeg'));
    if (!blob) return file;
    return pickSmaller(file, new File([blob], renameForType(file.name, blob.type), { type: blob.type }));
  } catch {
    return file;
  } finally {
    bitmap.close();
  }
}

/** SHA-256 of the file's bytes (hex), or null where WebCrypto is unavailable (insecure context). */
export async function fileHash(file: Blob): Promise<string | null> {
  if (typeof crypto === 'undefined' || !crypto.subtle) return null;
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}
