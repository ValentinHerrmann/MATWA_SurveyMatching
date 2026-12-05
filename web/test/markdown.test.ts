import { describe, expect, it } from 'vitest';
import { renderMarkdown } from '../src/lib/markdown';

describe('renderMarkdown', () => {
  it('renders basic markdown', () => {
    const html = renderMarkdown('# Title\n\n**bold** and _it_\n\n- a\n- b');
    expect(html).toContain('<h1>Title</h1>');
    expect(html).toContain('<strong>bold</strong>');
    expect(html).toContain('<li>a</li>');
  });

  it('strips scripts, event handlers and javascript: links', () => {
    const html = renderMarkdown(
      '<script>alert(1)</script><img src=x onerror="alert(1)"><a href="javascript:alert(1)">x</a><iframe src="https://evil"></iframe><div style="position:fixed">s</div>',
    );
    expect(html).not.toMatch(/<script|onerror|javascript:|<iframe|style=/i);
  });

  it('keeps blob: images (pasted, not yet uploaded) but still drops other schemes', () => {
    expect(renderMarkdown('![a](blob:http://localhost/123)')).toContain('src="blob:http://localhost/123"');
    expect(renderMarkdown('[x](vbscript:msgbox) [y](data:text/html,hi)')).not.toMatch(/vbscript:|data:text/);
  });

  it('opens links in a new tab without referrer', () => {
    const html = renderMarkdown('[site](https://example.com)');
    expect(html).toContain('href="https://example.com"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer nofollow"');
  });

  it('handles empty input', () => {
    expect(renderMarkdown('')).toBe('');
  });

  it('keeps uploaded image links (same-origin /api/files) as images', () => {
    const html = renderMarkdown('![Plan](/api/files/123e4567-e89b-42d3-a456-426614174000)');
    expect(html).toContain('<img src="/api/files/123e4567-e89b-42d3-a456-426614174000" alt="Plan"');
    expect(html).toContain('referrerpolicy="no-referrer"');
  });

  it('wraps tables in a sideways-scrolling box', () => {
    const html = renderMarkdown('| a | b |\n|---|---|\n| 1 | 2 |');
    expect(html.startsWith('<div class="md-table"><table>')).toBe(true);
    expect(html.trim().endsWith('</table></div>')).toBe(true);
  });
});
