import { randomUUID } from 'node:crypto';
import type { MongoContext } from '../db/database';
import { config } from '../config';
import { escapeHtml, signContact } from './personalization';

export interface TrackingOptions {
  opens?: boolean;
  clicks?: boolean;
  publicApiUrl?: string;
  secret?: string;
}

const ANCHOR_TAG_RE = /<a\b([^>]*?)>/gi;
const HREF_ATTR_RE = /\bhref\s*=\s*(["'])\s*(https?:\/\/[^"']*?)\s*\1/i;
const PREHEADER_MARKER = '<!--dispatch-preheader-end-->';

function isInternalUntrackedPath(url: URL, baseOrigin: string | null, basePathPrefix: string): boolean {
  if (baseOrigin && url.origin !== baseOrigin) return false;
  const path = url.pathname;
  const stripped = basePathPrefix && path.startsWith(basePathPrefix)
    ? path.slice(basePathPrefix.length) || '/'
    : path;
  return (
    stripped.startsWith('/unsubscribe/') ||
    stripped.startsWith('/track/click/') ||
    stripped.startsWith('/track/open/') ||
    stripped.startsWith('/api/track/click/') ||
    stripped.startsWith('/api/track/open/') ||
    stripped.startsWith('/public/confirm')
  );
}

async function resolveTrackingLinkId(db: MongoContext, messageId: string, href: string): Promise<string> {
  const col = db.collection('tracking_links');
  if (typeof col.findOneAndUpdate === 'function') {
    const doc = await col.findOneAndUpdate(
      { message_id: messageId, url: href },
      { $setOnInsert: { id: randomUUID(), message_id: messageId, url: href, created_at: new Date() } },
      { upsert: true, returnDocument: 'after' },
    );
    if (doc?.id) return doc.id;
  }
  const existing = await col.findOne({ message_id: messageId, url: href });
  if (existing?.id) return existing.id;
  const id = randomUUID();
  try {
    await col.insertOne({ id, message_id: messageId, url: href, created_at: new Date() });
    return id;
  } catch (error: any) {
    if (error?.code === 11000) {
      const winner = await col.findOne({ message_id: messageId, url: href });
      if (winner?.id) return winner.id;
    }
    throw error;
  }
}

export async function trackHtml(
  db: MongoContext,
  id: string,
  html: string,
  options: TrackingOptions = {},
): Promise<string> {
  const trackOpens = options.opens !== false;
  const trackClicks = options.clicks !== false;
  const baseUrl = (options.publicApiUrl ?? config.PUBLIC_API_URL).replace(/\/+$/, '');
  const secret = options.secret ?? config.UNSUBSCRIBE_SECRET;

  let baseOrigin: string | null = null;
  let basePathPrefix = '';
  try {
    const parsedBase = new URL(baseUrl);
    baseOrigin = parsedBase.origin;
    basePathPrefix = parsedBase.pathname.replace(/\/+$/, '');
  } catch {
    baseOrigin = null;
  }

  let output = html;

  if (trackClicks) {
    const cache = new Map<string, string>();
    const chunks: string[] = [];
    let cursor = 0;

    for (const match of output.matchAll(ANCHOR_TAG_RE)) {
      const tagStart = match.index ?? 0;
      const fullTag = match[0];
      const attrs = match[1] ?? '';
      const hrefMatch = HREF_ATTR_RE.exec(attrs);

      if (!hrefMatch || hrefMatch.index === undefined) continue;

      const rawTarget = hrefMatch[2]
        .replace(/&amp;|&#0*38;|&#x0*26;/gi, '&')
        .trim();

      let url: URL;
      try {
        url = new URL(rawTarget);
      } catch {
        continue;
      }
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) continue;
      if (isInternalUntrackedPath(url, baseOrigin, basePathPrefix)) continue;

      let linkId = cache.get(url.href);
      if (!linkId) {
        linkId = await resolveTrackingLinkId(db, id, url.href);
        cache.set(url.href, linkId);
      }

      const destination = `${baseUrl}/track/click/${linkId}?token=${signContact(`click:${linkId}`, secret)}`;
      const updatedAttrs =
        attrs.slice(0, hrefMatch.index) +
        `href="${escapeHtml(destination)}"` +
        attrs.slice(hrefMatch.index + hrefMatch[0].length);
      const updatedTag = `<a${updatedAttrs}>`;

      chunks.push(output.slice(cursor, tagStart), updatedTag);
      cursor = tagStart + fullTag.length;
    }

    if (chunks.length > 0) {
      chunks.push(output.slice(cursor));
      output = chunks.join('');
    }
  }

  if (trackOpens) {
    const pixelUrl = `${baseUrl}/track/open/${id}?token=${signContact(`open:${id}`, secret)}`;
    const pixel = `<img src="${escapeHtml(pixelUrl)}" width="1" height="1" border="0" alt="" style="display:block;border:0;width:1px;height:1px;max-height:1px;overflow:hidden;opacity:0">`;

    // Place near the top of <body> (after any hidden preheader) so Gmail's 102 KB
    // message clipping at the bottom of long newsletters cannot cut off the open pixel.
    if (output.includes(PREHEADER_MARKER)) {
      output = output.replace(PREHEADER_MARKER, () => PREHEADER_MARKER + pixel);
    } else if (/<body\b[^>]*>/i.test(output)) {
      output = output.replace(/<body\b[^>]*>/i, (openBody) => openBody + pixel);
    } else {
      output = pixel + output;
    }
  }

  return output;
}
