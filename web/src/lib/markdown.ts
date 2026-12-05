import DOMPurify from 'dompurify';
import { marked } from 'marked';

let hooked = false;

/**
 * The ONLY way to turn user-provided Markdown into HTML in this app. Output is sanitised with DOMPurify;
 * links open in a new tab without referrer. Use via <Markdown source=... />, never {@html} directly.
 */
export function renderMarkdown(source: string): string {
  if (!hooked) {
    DOMPurify.addHook('afterSanitizeAttributes', (node) => {
      if (node.tagName === 'A') {
        node.setAttribute('target', '_blank');
        node.setAttribute('rel', 'noopener noreferrer nofollow');
      } else if (node.tagName === 'IMG') {
        // External https images are allowed by the CSP (img-src); never leak the page URL to their host.
        node.setAttribute('referrerpolicy', 'no-referrer');
        node.setAttribute('loading', 'lazy');
      }
    });
    hooked = true;
  }
  const html = marked.parse(source ?? '', { async: false, gfm: true, breaks: true }) as string;
  const clean = DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ['style', 'iframe', 'form', 'input', 'button', 'textarea', 'select'],
    FORBID_ATTR: ['style'],
    // DOMPurify's default list plus blob: (same-origin only; pasted images shown before they are uploaded).
    ALLOWED_URI_REGEXP: /^(?:(?:(?:f|ht)tps?|mailto|tel|callto|sms|cid|xmpp|matrix|blob):|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i,
  });
  // Wide tables scroll sideways inside their own box on phones (the table itself keeps full width).
  return clean.replace(/<table(\s[^>]*)?>/g, '<div class="md-table"><table$1>').replace(/<\/table>/g, '</table></div>');
}
