import { describe, expect, it } from 'vitest';
import {
  altText,
  blobUrls,
  filesFrom,
  hasText,
  imageFilename,
  imageMarkdown,
  imageMarkdownLength,
  insertAt,
  isSupportedImage,
  placeholder,
  replacePlaceholder,
  replaceUrls,
  uuidFromUrl,
  embeddedUuids,
  removeImages,
  stripFileLinks,
  withoutEmbedded,
} from '../src/lib/markdownImages';
import { fitSize, needsCompression, pickSmaller, renameForType } from '../src/lib/imageCompress';

describe('markdown images', () => {
  it('inserts at the caret, on its own line', () => {
    expect(insertAt('', 0, 0, 'X')).toEqual({ value: 'X', caret: 1 });
    expect(insertAt('ab', 1, 1, 'X')).toEqual({ value: 'a\nX\nb', caret: 3 });
    expect(insertAt('a\n\nb', 2, 2, 'X')).toEqual({ value: 'a\nX\nb', caret: 3 });
    expect(insertAt('a sel b', 2, 5, 'X')).toEqual({ value: 'a \nX\n b', caret: 4 });
  });

  it('replaces or removes a placeholder by its token, even after the text around it changed', () => {
    const ph = placeholder('Uploading…');
    expect(placeholder('x')).not.toBe(placeholder('x'));
    const v = insertAt('intro\nend', 6, 6, ph).value;
    const edited = 'new ' + v;
    expect(replacePlaceholder(edited, ph, '![a](/api/files/1)')).toBe('new intro\n![a](/api/files/1)\nend');
    expect(replacePlaceholder(edited, ph, '')).toBe('new intro\nend');
    expect(replacePlaceholder('gone', ph, 'x')).toBe('gone');
  });

  it('names clipboard screenshots and builds safe alt text', () => {
    const now = new Date(2026, 11, 4, 9, 5, 7);
    expect(imageFilename(new File(['x'], 'image.png', { type: 'image/png' }), now)).toBe('bild-20261204-090507.png');
    expect(imageFilename(new File(['x'], '', { type: 'image/jpeg' }), now)).toBe('bild-20261204-090507.jpg');
    expect(imageFilename(new File(['x'], 'Plan.webp', { type: 'image/webp' }), now)).toBe('Plan.webp');
    expect(altText('a]b[c.png')).toBe('a b c');
    expect(imageMarkdown('Lageplan.png', '/api/files/u')).toBe('![Lageplan](/api/files/u)');
  });

  it('accepts only inline-servable images', () => {
    expect(isSupportedImage(new File(['x'], 'a.png', { type: 'image/png' }))).toBe(true);
    expect(isSupportedImage(new File(['x'], 'a.svg', { type: 'image/svg+xml' }))).toBe(false);
    expect(isSupportedImage(new File(['x'], 'a.pdf', { type: 'application/pdf' }))).toBe(false);
  });

  it('reads files from DataTransfer items when files is empty', () => {
    const f = new File(['x'], 'a.png', { type: 'image/png' });
    const dt = { files: [], items: [{ kind: 'string', getAsFile: () => null }, { kind: 'file', getAsFile: () => f }] } as unknown as DataTransfer;
    expect(filesFrom(dt)).toEqual([f]);
    expect(filesFrom(null)).toEqual([]);
  });

  it('finds and rewrites held blob: URLs', () => {
    const md = '![a](blob:http://x/1)\ntext ![b](blob:http://x/2) ![a](blob:http://x/1)';
    expect(blobUrls(md)).toEqual(['blob:http://x/1', 'blob:http://x/2']);
    expect(replaceUrls(md, new Map([['blob:http://x/1', '/api/files/u1']]))).toBe('![a](/api/files/u1)\ntext ![b](blob:http://x/2) ![a](/api/files/u1)');
  });

  it('inserts several images in order when the caret is advanced (selection replaced once)', () => {
    let v = 'a sel b';
    let start = 2;
    let end = 5;
    for (const ph of ['P1', 'P2']) {
      const r = insertAt(v, start, end, ph);
      v = r.value;
      start = end = r.caret;
    }
    expect(v).toBe('a \nP1\nP2\n b');
    expect(replacePlaceholder(replacePlaceholder(v, 'P1', 'I1'), 'P2', 'I2')).toBe('a \nI1\nI2\n b');
  });

  it('lets real text win over the picture Office adds to the clipboard', () => {
    const dt = (data: Record<string, string>) => ({ types: Object.keys(data), getData: (k: string) => data[k] ?? '' }) as unknown as DataTransfer;
    expect(hasText(dt({ 'text/plain': 'Topic A\tTopic B', 'text/html': '<table>', Files: '' }))).toBe(true);
    expect(hasText(dt({ 'text/html': '<img src="x">', Files: '' }))).toBe(false); // browser "copy image"
    expect(hasText(dt({ 'text/plain': 'https://example.org/a.png', Files: '' }))).toBe(false);
    expect(hasText(dt({ 'text/plain': '  ', Files: '' }))).toBe(false);
    expect(hasText(null)).toBe(false);
  });

  it('knows uploaded links and the length an image adds', () => {
    expect(uuidFromUrl('/api/files/123e4567-e89b-42d3-a456-426614174000')).toBe('123e4567-e89b-42d3-a456-426614174000');
    expect(uuidFromUrl('blob:http://x/1')).toBeNull();
    expect(imageMarkdownLength('Plan.png')).toBe(imageMarkdown('Plan.png', '/api/files/123e4567-e89b-42d3-a456-426614174000').length + 2);
  });

  it('decides how to shrink images', () => {
    expect(fitSize(4000, 3000)).toEqual({ width: 1600, height: 1200 });
    expect(fitSize(800, 600)).toEqual({ width: 800, height: 600 });
    expect(fitSize(10000, 1)).toEqual({ width: 1600, height: 1 });
    expect(needsCompression('image/png', 50_000, 800, 600)).toBe(false);
    expect(needsCompression('image/png', 500_000, 800, 600)).toBe(true);
    expect(needsCompression('image/jpeg', 50_000, 3000, 2000)).toBe(true);
    expect(needsCompression('image/gif', 5_000_000, 3000, 2000)).toBe(false);
    expect(pickSmaller({ size: 10 }, { size: 5 })).toEqual({ size: 5 });
    expect(pickSmaller({ size: 10 }, { size: 12 })).toEqual({ size: 10 });
    expect(pickSmaller({ size: 10 }, null)).toEqual({ size: 10 });
    expect(renameForType('bild-1.png', 'image/webp')).toBe('bild-1.webp');
    expect(renameForType('Plan', 'image/jpeg')).toBe('Plan.jpg');
  });
  it('removes images by URL and finds embedded files', () => {
    const md = 'Intro\n![A](blob:http://x/1)\nmid ![B](blob:http://x/2) end\n![C](/api/files/123e4567-e89b-42d3-a456-426614174000)';
    expect(removeImages(md, ['blob:http://x/1', 'blob:http://x/2'])).toBe('Intro\nmid  end\n![C](/api/files/123e4567-e89b-42d3-a456-426614174000)');
    expect(removeImages('![a.b](blob:x?y=1)', ['blob:x?y=1'])).toBe('');
    expect([...embeddedUuids(md, null, '[doc](/api/files/AAAAAAAA-e89b-42d3-a456-426614174000)')]).toEqual([
      '123e4567-e89b-42d3-a456-426614174000',
      'aaaaaaaa-e89b-42d3-a456-426614174000',
    ]);
    const files = [{ uuid: '123e4567-e89b-42d3-a456-426614174000' }, { uuid: 'other' }];
    expect(withoutEmbedded(files, md)).toEqual([{ uuid: 'other' }]);
    expect(withoutEmbedded(files)).toBe(files);
  });
  it('strips links to uploaded files from text that leaves the survey', () => {
    const u = '123e4567-e89b-42d3-a456-426614174000';
    expect(stripFileLinks(`Intro\n![Plan](/api/files/${u})\nSee [the brief](/api/files/${u}) and ![ext](https://x/y.png).`)).toBe(
      'Intro\nSee the brief and ![ext](https://x/y.png).',
    );
  });
});
