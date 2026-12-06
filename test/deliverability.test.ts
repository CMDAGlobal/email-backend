import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  buildRawEmail,
  formatFromAddress,
  htmlToPlainText,
  resolveSenderName,
} from '../src/mail/mime';
import { verifyContact } from '../src/mail/personalization';

// Ensure config.ts parses cleanly even in CI environments without a .env file.
process.env.DOTENV_CONFIG_QUIET = 'true';
process.env.FRONTEND_ORIGIN ??= 'https://newsletter.cmdanigeria.org/';
process.env.PUBLIC_API_URL ??= 'https://newsletter.cmdanigeria.org/';
process.env.API_KEY ??= 'unit-test-api-key-'.padEnd(48, 'a');
process.env.UNSUBSCRIBE_SECRET ??= 'unit-test-unsub-secret-'.padEnd(48, 'b');
process.env.SES_FROM_EMAIL ??= 'office@cmdanigeria.org';
process.env.SEND_MODE ??= 'dry-run';

test('formatFromAddress formats ASCII, quoted specials, Unicode RFC 2047, and strips CRLF', () => {
  assert.equal(
    formatFromAddress('office@cmdanigeria.org', 'CMDA Nigeria'),
    'CMDA Nigeria <office@cmdanigeria.org>',
  );
  assert.equal(
    formatFromAddress('office@cmdanigeria.org', 'Dr. Ada Okafor, "National Sec"'),
    '"Dr. Ada Okafor, \\"National Sec\\"" <office@cmdanigeria.org>',
  );
  assert.equal(formatFromAddress('office@cmdanigeria.org', ''), 'office@cmdanigeria.org');
  assert.equal(
    formatFromAddress('office@cmdanigeria.org', 'CMDA\r\nBcc: attacker@evil.test'),
    '"CMDA Bcc: attacker@evil.test" <office@cmdanigeria.org>',
  );

  const unicodeFrom = formatFromAddress('office@cmdanigeria.org', 'CMDA Nigeria — Abuja Secretariat');
  assert.match(unicodeFrom, /^=\?UTF-8\?B\?.+\?= <office@cmdanigeria\.org>$/);
  assert.equal(unicodeFrom.includes('\r'), false);
  assert.equal(unicodeFrom.includes('\n'), false);
});

test('resolveSenderName prioritizes company, then env fallback, and skips placeholder workspace name', () => {
  assert.equal(resolveSenderName({ company: 'CMDA Nigeria', name: 'Other' }, 'Fallback'), 'CMDA Nigeria');
  assert.equal(resolveSenderName({ company: '  ', name: 'Other' }, 'Env Sender'), 'Env Sender');
  assert.equal(resolveSenderName({ company: '', name: 'My workspace' }, ''), '');
  assert.equal(resolveSenderName({ company: '', name: 'CMDA Lagos' }, ''), 'CMDA Lagos');
});

test('htmlToPlainText strips head/style/preheader/pixels and preserves readable copy and URLs', () => {
  const html = `<!doctype html><html lang="en"><head><title>Hidden</title><style>body{color:red}</style></head>
  <body>
    <div style="display:none;max-height:0">Hidden preview &#847;&zwnj;&nbsp;</div>
    <!-- comment -->
    <img src="https://newsletter.cmdanigeria.org/track/open/abc" width="1" height="1" alt="">
    <h1>Monthly Fellowship Update</h1>
    <p>Dear Dr. Ada &amp; family,</p>
    <ul><li>Join <a href="https://cmdanigeria.org/events?id=1&amp;ref=mail">our AGM</a></li><li>Visit <a href="https://cmdanigeria.org">https://cmdanigeria.org</a></li></ul>
    <hr>
    <p><a href="https://newsletter.cmdanigeria.org/unsubscribe/123">Unsubscribe</a></p>
  </body></html>`;

  const text = htmlToPlainText(html);
  assert.doesNotMatch(text, /Hidden/);
  assert.doesNotMatch(text, /color:red/);
  assert.doesNotMatch(text, /comment/);
  assert.match(text, /Monthly Fellowship Update/);
  assert.match(text, /Dear Dr\. Ada & family,/);
  assert.match(text, /- Join our AGM \(https:\/\/cmdanigeria\.org\/events\?id=1&ref=mail\)/);
  assert.match(text, /- Visit https:\/\/cmdanigeria\.org(?! \()/);
  assert.match(text, /Unsubscribe \(https:\/\/newsletter\.cmdanigeria\.org\/unsubscribe\/123\)/);
});

test('buildRawEmail wraps text/plain and text/html in multipart/alternative inside multipart/mixed', () => {
  const raw = buildRawEmail({
    from: formatFromAddress('office@cmdanigeria.org', 'CMDA Nigeria'),
    to: 'member@example.org',
    subject: 'AGM Notice',
    html: '<p>Hello <b>Doctor</b></p>',
    text: 'Hello Doctor',
    attachments: [
      {
        filename: 'agenda.txt',
        contentType: 'text/plain',
        content: Buffer.from('Agenda').toString('base64'),
      },
    ],
  }).toString('utf8');

  assert.match(raw, /^From: CMDA Nigeria <office@cmdanigeria\.org>\r\n/m);
  assert.match(raw, /^Content-Type: multipart\/mixed; boundary="----=_Part_[0-9a-f]+"/m);
  assert.match(raw, /Content-Type: multipart\/alternative; boundary="----=_Alt_[0-9a-f]+"/);
  assert.match(raw, /Content-Type: text\/plain; charset="UTF-8"/);
  assert.match(raw, /Content-Type: text\/html; charset="UTF-8"/);
  assert.ok(raw.includes(Buffer.from('Hello Doctor', 'utf8').toString('base64')));
});

test('trackHtml rewrites only anchor tags, skips internal links, strips trailing slash, and places pixel after preheader', async () => {
  const { trackHtml } = await import('../src/mail/tracking');
  const stored: Array<{ id: string; message_id: string; url: string }> = [];
  const fakeDb = {
    collection: (name: string) => {
      assert.equal(name, 'tracking_links');
      return {
        findOneAndUpdate: async (
          filter: { message_id: string; url: string },
          update: { $setOnInsert: { id: string; message_id: string; url: string } },
        ) => {
          let row = stored.find((r) => r.message_id === filter.message_id && r.url === filter.url);
          if (!row) {
            row = { ...update.$setOnInsert };
            stored.push(row);
          }
          return row;
        },
      };
    },
  } as any;

  const messageId = randomUUID();
  const secret = 's'.repeat(40);
  const inputHtml = `<!doctype html><html><head><link rel="stylesheet" href="https://fonts.googleapis.com/css?family=Inter"></head><body><div style="display:none">Preview</div><!--dispatch-preheader-end--><p><a href="https://cmdanigeria.org/news?a=1&amp;b=2">Read</a> <a href="https://cmdanigeria.org/news?a=1&amp;b=2">Read again</a> <a href="mailto:office@cmdanigeria.org">Email</a> <a href="https://newsletter.cmdanigeria.org/unsubscribe/abc?token=123">Unsubscribe</a></p></body></html>`;

  const tracked = await trackHtml(fakeDb, messageId, inputHtml, {
    publicApiUrl: 'https://newsletter.cmdanigeria.org///',
    secret,
  });

  // Stylesheet link must NOT be rewritten.
  assert.ok(tracked.includes('<link rel="stylesheet" href="https://fonts.googleapis.com/css?family=Inter">'));
  // Unsubscribe and mailto links must NOT be rewritten.
  assert.ok(tracked.includes('href="https://newsletter.cmdanigeria.org/unsubscribe/abc?token=123"'));
  assert.ok(tracked.includes('href="mailto:office@cmdanigeria.org"'));
  // No double slashes after origin.
  assert.equal(tracked.includes('cmdanigeria.org//track/'), false);
  // Deduplicated single tracking_links row for duplicate anchor URLs.
  assert.equal(stored.length, 1);
  assert.equal(stored[0]!.url, 'https://cmdanigeria.org/news?a=1&b=2');

  const clickMatches = [...tracked.matchAll(/https:\/\/newsletter\.cmdanigeria\.org\/track\/click\/([0-9a-f-]+)\?token=([0-9a-f]{64})/g)];
  assert.equal(clickMatches.length, 2);
  assert.equal(verifyContact(`click:${clickMatches[0]![1]}`, clickMatches[0]![2]!, secret), true);

  // Open pixel placed immediately after preheader marker, before body content.
  const preheaderIdx = tracked.indexOf('<!--dispatch-preheader-end-->');
  const pixelIdx = tracked.indexOf(`/track/open/${messageId}?token=`);
  const contentIdx = tracked.indexOf('<p>');
  assert.ok(preheaderIdx >= 0 && pixelIdx > preheaderIdx && pixelIdx < contentIdx);

  // Open-only mode keeps direct links intact for Primary inbox placement.
  const openOnly = await trackHtml(fakeDb, messageId, inputHtml, {
    opens: true,
    clicks: false,
    publicApiUrl: 'https://newsletter.cmdanigeria.org',
    secret,
  });
  assert.ok(openOnly.includes('href="https://cmdanigeria.org/news?a=1&amp;b=2"'));
  assert.ok(openOnly.includes(`/track/open/${messageId}?token=`));
});

test('ingestEvent records SES click URL, inferred open, and falls back to provider_id lookup', async () => {
  const { ingestEvent } = await import('../src/mail/events');
  const messageId = randomUUID();
  const sesEvents: any[] = [];
  const emailEvents: any[] = [];

  const ctx = {
    collection: (name: string) => ({
      findOne: async (filter: any) => {
        if (name === 'ses_events') return sesEvents.find((e) => e.id === filter.id) ?? null;
        if (name === 'messages') {
          if (filter.provider_id === 'ses-msg-42') return { id: messageId, contact_id: 'c-1' };
          return null;
        }
        return null;
      },
      insertOne: async (doc: any) => {
        if (name === 'ses_events') sesEvents.push(doc);
      },
      updateOne: async (filter: any, update: any) => {
        if (name === 'email_events' && !emailEvents.some((e) => e.event_key === filter.event_key)) {
          emailEvents.push(update.$setOnInsert);
        }
      },
    }),
  };
  const fakeDb = { transaction: async (fn: any) => fn(ctx) } as any;

  await ingestEvent(fakeDb, 'sqs-1', {
    eventType: 'Click',
    mail: { messageId: 'ses-msg-42' },
    click: { link: 'https://cmdanigeria.org/conference' },
  });

  const clickEv = emailEvents.find((e) => e.type === 'click');
  const openEv = emailEvents.find((e) => e.type === 'open');
  assert.equal(clickEv?.url, 'https://cmdanigeria.org/conference');
  assert.equal(clickEv?.message_id, messageId);
  assert.equal(openEv?.message_id, messageId);
  assert.equal(openEv?.metadata?.inferredFromClick, true);
});

test('formInput validates extended landing page design, blocks unsafe URLs, and rejects duplicate custom field keys', async () => {
  const { formInput, parse } = await import('../src/product/schemas');
  const listId = randomUUID();
  const parsed = parse(formInput, {
    name: 'AGM 2026',
    slug: 'agm-2026',
    listId,
    kind: 'page',
    status: 'published',
    design: {
      heading: 'Join AGM 2026',
      body: 'Details here.',
      button: 'Register',
      color: '#7a255d',
      consentText: 'I agree to receive updates.',
      eyebrow: 'ANNUAL CONFERENCE',
      heroImage: '/media/images/cmda_nigeria_full_logo.png',
      highlights: ['Plenary sessions', 'CME credits'],
      customFields: [
        { key: 'chapter', label: 'Chapter', type: 'text', required: true, placeholder: 'Lagos' },
        { key: 'grad_year', label: 'Graduation year', type: 'number', required: false },
      ],
      redirectUrl: 'https://cmdanigeria.org/thanks',
      showLogo: true,
    },
  });
  assert.equal(parsed.design.customFields.length, 2);
  assert.equal(parsed.design.highlights.length, 2);
  assert.equal(parsed.design.redirectUrl, 'https://cmdanigeria.org/thanks');

  assert.throws(() =>
    parse(formInput, {
      name: 'Bad img',
      slug: 'bad-img',
      listId,
      kind: 'form',
      status: 'draft',
      design: {
        heading: 'H',
        body: 'B',
        button: 'Go',
        color: '#7a255d',
        consentText: 'I agree to email.',
        heroImage: 'javascript:alert(1)',
      },
    }),
  );

  assert.throws(() =>
    parse(formInput, {
      name: 'Dup fields',
      slug: 'dup-fields',
      listId,
      kind: 'form',
      status: 'draft',
      design: {
        heading: 'H',
        body: 'B',
        button: 'Go',
        color: '#7a255d',
        consentText: 'I agree to email.',
        customFields: [
          { key: 'chapter', label: 'Chapter', type: 'text' },
          { key: 'chapter', label: 'Duplicate', type: 'text' },
        ],
      },
    }),
  );
});
