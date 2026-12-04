import { describe, expect, it } from 'vitest';
import { altText, blobUrls, filesFrom, imageFilename, imageMarkdown, insertAt, isSupportedImage, placeholder, replacePlaceholder, replaceUrls } from '../src/lib/markdownImages';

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
});
