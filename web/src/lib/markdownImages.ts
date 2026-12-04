/** Helpers for pasting / dropping images into Markdown text fields. Pure functions, unit-tested. */

/** Image types the server serves inline (see server INLINE_IMAGE_MIMES). */
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

export function isSupportedImage(file: File): boolean {
  return IMAGE_TYPES.includes(file.type);
}

/** Files from a paste/drop DataTransfer (clipboard `files` can be empty while `items` carries them). */
export function filesFrom(dt: DataTransfer | null): File[] {
  if (!dt) return [];
  if (dt.files && dt.files.length) return Array.from(dt.files);
  const out: File[] = [];
  for (const item of Array.from(dt.items ?? [])) {
    if (item.kind === 'file') {
      const f = item.getAsFile();
      if (f) out.push(f);
    }
  }
  return out;
}

/**
 * Whether a paste carries real text. Office apps put the text *and* a picture of it on the clipboard;
 * then the text is what the user means, so the default paste must win. "Copy image" in a browser adds
 * HTML or just the image's URL as text, which does not count.
 */
export function hasText(dt: DataTransfer | null): boolean {
  if (!dt || !Array.from(dt.types ?? []).includes('text/plain')) return false;
  const text = dt.getData('text/plain').trim();
  return text !== '' && !/^\S+:\/\/\S+$/.test(text);
}

/** The file uuid of an uploaded image link, if it is one. */
export function uuidFromUrl(url: string): string | null {
  return /^\/api\/files\/([0-9a-f-]{36})$/i.exec(url)?.[1] ?? null;
}

/** Upper bound of the Markdown an uploaded image adds (link, alt text, line breaks). */
export function imageMarkdownLength(filename: string): number {
  return imageMarkdown(filename, `/api/files/${'0'.repeat(36)}`).length + 2;
}

const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
const pad = (n: number) => String(n).padStart(2, '0');

/** Screenshots from the clipboard are usually called "image.png"; give them a unique, readable name. */
export function imageFilename(file: File, now = new Date()): string {
  const generic = !file.name || /^image\.(png|jpe?g|gif|webp)$/i.test(file.name);
  if (!generic) return file.name;
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `bild-${stamp}.${EXT[file.type] ?? 'png'}`;
}

/** Alt text: the file name without extension, stripped of characters that would break `![...]`. */
export function altText(filename: string): string {
  return filename.replace(/\.[a-z0-9]+$/i, '').replace(/[[\]\\\n\r]/g, ' ').trim() || 'Bild';
}

export function imageMarkdown(filename: string, url: string): string {
  return `![${altText(filename)}](${url})`;
}

let counter = 0;
/** A unique placeholder inserted while the upload runs; found again by its token, not by position. */
export function placeholder(label: string): string {
  counter += 1;
  return `![${label.replace(/[[\]]/g, '')}](uploading-${Date.now().toString(36)}-${counter})`;
}

/**
 * Inserts `text` replacing the selection [start, end). Adds a line break before/after when the
 * image would otherwise be glued to surrounding text. Returns the new value and the caret position.
 */
export function insertAt(value: string, start: number, end: number, text: string): { value: string; caret: number } {
  const before = value.slice(0, start);
  const after = value.slice(end);
  const pre = before && !before.endsWith('\n') ? '\n' : '';
  const post = after && !after.startsWith('\n') ? '\n' : '';
  const inserted = pre + text + post;
  return { value: before + inserted + after, caret: before.length + pre.length + text.length };
}

/** Replaces the placeholder with `replacement` (an empty string removes it, including the line break we added). */
export function replacePlaceholder(value: string, ph: string, replacement: string): string {
  const i = value.indexOf(ph);
  if (i < 0) return value;
  if (replacement) return value.slice(0, i) + replacement + value.slice(i + ph.length);
  let end = i + ph.length;
  if (value[end] === '\n') end += 1;
  return value.slice(0, i) + value.slice(end);
}

/** All `blob:` URLs referenced in Markdown (images held locally until the survey exists). */
export function blobUrls(md: string): string[] {
  return Array.from(new Set(md.match(/blob:[^\s)]+/g) ?? []));
}

export function replaceUrls(md: string, map: Map<string, string>): string {
  let out = md;
  for (const [from, to] of map) out = out.split(from).join(to);
  return out;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Removes the images `![…](url)` for the given URLs, with the line break that follows them. */
export function removeImages(md: string, urls: Iterable<string>): string {
  let out = md;
  for (const url of urls) out = out.replace(new RegExp(`!\\[[^\\]\\n]*\\]\\(${escapeRe(url)}\\)\\n?`, 'g'), '');
  return out;
}

/** Uuids of uploaded files that the Markdown texts use as embedded images or links. */
export function embeddedUuids(...mds: (string | null | undefined)[]): Set<string> {
  const out = new Set<string>();
  for (const md of mds) for (const m of (md ?? '').matchAll(/\/api\/files\/([0-9a-f-]{36})/gi)) out.add(m[1]!.toLowerCase());
  return out;
}

/** The files that are not embedded in any of the texts: the ones to offer as separate attachments. */
export function withoutEmbedded<T extends { uuid: string }>(files: T[], ...mds: (string | null | undefined)[]): T[] {
  const used = embeddedUuids(...mds);
  return used.size ? files.filter((f) => !used.has(f.uuid.toLowerCase())) : files;
}

/**
 * Removes this app's file links (`/api/files/<uuid>`) from Markdown that leaves the survey (export, import):
 * they only work inside their own survey. Images are dropped, links keep their text.
 */
export function stripFileLinks(md: string): string {
  return md
    .replace(/!\[[^\]\n]*\]\(\/api\/files\/[0-9a-f-]{36}\)\n?/gi, '')
    .replace(/\[([^\]\n]*)\]\(\/api\/files\/[0-9a-f-]{36}\)/gi, '$1');
}
