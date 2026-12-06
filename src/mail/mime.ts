import { randomBytes } from 'node:crypto';

export interface EmailAttachment {
  filename: string;
  contentType: string;
  content: string;
}

export interface RawEmailInput {
  from: string;
  to: string;
  replyTo?: string;
  subject: string;
  html: string;
  text?: string;
  headers?: { name: string; value: string }[];
  attachments: EmailAttachment[];
}

export const MAX_ATTACHMENTS = 5;
export const MAX_ATTACHMENT_TOTAL_BYTES = 5 * 1024 * 1024;
const MIME_TYPE_RE = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i;
const SAFE_HEADER_NAME_RE = /^[A-Za-z0-9-]+$/;
const SAFE_UNQUOTED_DISPLAY_NAME_RE = /^[A-Za-z0-9 !#$%&'*+\-/=?^_`{|}~]+$/;

export function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function encodeUtf8Words(value: string, separator: string): string {
  const clean = sanitizeHeaderValue(value);
  if (/^[\x20-\x7e]*$/.test(clean)) {
    return clean;
  }
  const chunks: string[] = [];
  let current = '';
  for (const ch of clean) {
    const candidate = current + ch;
    if (Buffer.byteLength(candidate, 'utf8') > 42 && current) {
      chunks.push(`=?UTF-8?B?${Buffer.from(current, 'utf8').toString('base64')}?=`);
      current = ch;
    } else {
      current = candidate;
    }
  }
  if (current) {
    chunks.push(`=?UTF-8?B?${Buffer.from(current, 'utf8').toString('base64')}?=`);
  }
  return chunks.join(separator);
}

export function resolveSenderName(
  settings: Record<string, unknown> | null | undefined,
  fallbackName?: string,
): string {
  const candidates = [
    settings?.company,
    fallbackName,
    settings?.name !== 'My workspace' ? settings?.name : undefined,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string') {
      const clean = sanitizeHeaderValue(candidate).slice(0, 120);
      if (clean) return clean;
    }
  }
  return '';
}

export function formatFromAddress(email: string, displayName?: string): string {
  const cleanEmail = sanitizeHeaderValue(email);
  const cleanName = sanitizeHeaderValue(displayName ?? '').slice(0, 120);
  if (!cleanName) return cleanEmail;
  if (/^[\x20-\x7e]+$/.test(cleanName)) {
    if (SAFE_UNQUOTED_DISPLAY_NAME_RE.test(cleanName)) {
      return `${cleanName} <${cleanEmail}>`;
    }
    const escaped = cleanName.replace(/([\\"])/g, '\\$1');
    return `"${escaped}" <${cleanEmail}>`;
  }
  return `${encodeUtf8Words(cleanName, ' ')} <${cleanEmail}>`;
}

function decodeHtmlEntities(input: string): string {
  const named: Record<string, string> = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: ' ',
    ndash: '–',
    mdash: '—',
    lsquo: '‘',
    rsquo: '’',
    ldquo: '“',
    rdquo: '”',
    bull: '•',
    middot: '·',
    copy: '©',
    reg: '®',
    trade: '™',
    hellip: '…',
    zwnj: '',
    zwj: '',
  };
  return input.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (full, entity: string) => {
    const lower = entity.toLowerCase();
    if (lower.startsWith('#x')) {
      const code = Number.parseInt(lower.slice(2), 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    }
    if (lower.startsWith('#')) {
      const code = Number.parseInt(lower.slice(1), 10);
      if (code === 847 || code === 8204 || code === 8203 || code === 65279) return '';
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    }
    return lower in named ? named[lower]! : full;
  });
}

export function htmlToPlainText(html: string): string {
  let out = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(head|script|style|noscript|title)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<div\b[^>]*style\s*=\s*(["'])[^"']*display\s*:\s*none[^"']*\1[^>]*>[\s\S]*?<\/div>/gi, '')
    .replace(/<span\b[^>]*style\s*=\s*(["'])[^"']*display\s*:\s*none[^"']*\1[^>]*>[\s\S]*?<\/span>/gi, '');

  // Render anchors as "label (url)" unless label already contains url or url is non-actionable.
  out = out.replace(
    /<a\b[^>]*href\s*=\s*(["'])([^"']+)\1[^>]*>([\s\S]*?)<\/a>/gi,
    (_m, _q: string, rawHref: string, inner: string) => {
      const href = decodeHtmlEntities(rawHref).trim();
      const label = decodeHtmlEntities(inner.replace(/<[^>]+>/g, ' '))
        .replace(/\s+/g, ' ')
        .trim();
      if (!href || href.startsWith('#') || /^javascript:/i.test(href)) return label;
      if (!label) return href;
      const comparableHref = href.replace(/^mailto:/i, '').replace(/\/+$/, '');
      if (label.toLowerCase().includes(comparableHref.toLowerCase())) return label;
      return `${label} (${href})`;
    },
  );

  // Drop tracking/decorative images; keep meaningful alt text when standalone? Skip empty alt.
  out = out.replace(/<img\b[^>]*>/gi, '');

  // Preserve readable structure for block/list tags.
  out = out
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<hr\b[^>]*>/gi, '\n---\n')
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<\/(p|div|h[1-6]|tr|li|blockquote|section|article|header|footer|table)>/gi, '\n\n')
    .replace(/<(p|h[1-6]|blockquote)\b[^>]*>/gi, '\n')
    .replace(/<\/(td|th)>/gi, '  ')
    .replace(/<[^>]+>/g, '');

  out = decodeHtmlEntities(out)
    .replace(/\u00a0/g, ' ')
    .replace(/[\u034f\u200b-\u200d\ufeff]/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]{3,}/g, '  ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return out;
}

export function sanitizeAttachmentFilename(filename: string): string {
  const leaf = filename.split(/[/\\]/).pop() ?? '';
  const cleaned = leaf
    .replace(/[\x00-\x1f\x7f"\\;]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
  return cleaned || 'attachment.bin';
}

export function normalizeContentType(contentType: string): string {
  const clean = sanitizeHeaderValue(contentType);
  return MIME_TYPE_RE.test(clean) ? clean.toLowerCase() : 'application/octet-stream';
}

export function normalizeBase64(content: string): { base64: string; bytes: number } | null {
  const clean = content.replace(/\s+/g, '');
  if (!clean || clean.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(clean)) {
    return null;
  }
  const buf = Buffer.from(clean, 'base64');
  if (buf.length === 0 || buf.toString('base64') !== clean) {
    return null;
  }
  return { base64: clean, bytes: buf.length };
}

function encodeSubjectHeader(subject: string): string {
  return encodeUtf8Words(subject, '\r\n ');
}

function wrapBase64(b64: string): string {
  const clean = b64.replace(/\s+/g, '');
  const lines: string[] = [];
  for (let i = 0; i < clean.length; i += 76) {
    lines.push(clean.slice(i, i + 76));
  }
  return lines.join('\r\n');
}

export function buildRawEmail(input: RawEmailInput): Buffer {
  const boundary = `----=_Part_${randomBytes(16).toString('hex')}`;
  const altBoundary = `----=_Alt_${randomBytes(16).toString('hex')}`;
  const headers: string[] = [
    `From: ${sanitizeHeaderValue(input.from)}`,
    `To: ${sanitizeHeaderValue(input.to)}`,
  ];
  if (input.replyTo) {
    headers.push(`Reply-To: ${sanitizeHeaderValue(input.replyTo)}`);
  }
  headers.push(`Subject: ${encodeSubjectHeader(input.subject)}`);
  headers.push('MIME-Version: 1.0');
  for (const h of input.headers ?? []) {
    if (SAFE_HEADER_NAME_RE.test(h.name)) {
      headers.push(`${h.name}: ${sanitizeHeaderValue(h.value)}`);
    }
  }
  headers.push(`Content-Type: multipart/mixed; boundary="${boundary}"`);

  const plainText = (input.text ?? htmlToPlainText(input.html)).trim();
  const htmlB64 = Buffer.from(input.html, 'utf8').toString('base64');
  const htmlPart = [
    'Content-Type: text/html; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    wrapBase64(htmlB64),
  ].join('\r\n');

  const bodyPart = plainText
    ? [
        `--${boundary}`,
        `Content-Type: multipart/alternative; boundary="${altBoundary}"`,
        '',
        `--${altBoundary}`,
        'Content-Type: text/plain; charset="UTF-8"',
        'Content-Transfer-Encoding: base64',
        '',
        wrapBase64(Buffer.from(plainText, 'utf8').toString('base64')),
        `--${altBoundary}`,
        htmlPart,
        `--${altBoundary}--`,
      ].join('\r\n')
    : [`--${boundary}`, htmlPart].join('\r\n');

  const parts: string[] = [bodyPart];

  for (const att of input.attachments) {
    const filename = sanitizeAttachmentFilename(att.filename);
    const contentType = normalizeContentType(att.contentType);
    parts.push(
      [
        `--${boundary}`,
        `Content-Type: ${contentType}; name="${filename}"`,
        `Content-Disposition: attachment; filename="${filename}"`,
        'Content-Transfer-Encoding: base64',
        '',
        wrapBase64(att.content),
      ].join('\r\n'),
    );
  }

  const raw = `${headers.join('\r\n')}\r\n\r\n${parts.join('\r\n')}\r\n--${boundary}--\r\n`;
  return Buffer.from(raw, 'utf8');
}
