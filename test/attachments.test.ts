import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_ATTACHMENT_TOTAL_BYTES,
  buildRawEmail,
  normalizeBase64,
  sanitizeAttachmentFilename,
} from '../src/mail/mime';
import { parse, transactionalInput } from '../src/product/schemas';

test('buildRawEmail builds valid multipart/mixed MIME with sanitized attachment headers', () => {
  const pdfBytes = Buffer.from('%PDF-1.4\nhello world', 'utf8');
  const raw = buildRawEmail({
    from: 'office@cmdanigeria.org',
    to: 'doctor@cmdanigeria.org',
    replyTo: 'support@cmdanigeria.org',
    subject: 'CMDA Receipt — Ada',
    html: '<p>Attached receipt</p>',
    headers: [{ name: 'List-Unsubscribe', value: '<https://example.org/unsub>' }],
    attachments: [
      {
        filename: '../../evil\r\nBcc:attacker"file;.pdf',
        contentType: 'application/pdf',
        content: pdfBytes.toString('base64'),
      },
    ],
  }).toString('utf8');

  assert.match(raw, /^From: office@cmdanigeria\.org\r\n/m);
  assert.match(raw, /^To: doctor@cmdanigeria\.org\r\n/m);
  assert.match(raw, /^Reply-To: support@cmdanigeria\.org\r\n/m);
  assert.match(raw, /^Subject: =\?UTF-8\?B\?/m);
  assert.match(raw, /^Content-Type: multipart\/mixed; boundary="----=_Part_[0-9a-f]+"/m);
  assert.match(raw, /Content-Disposition: attachment; filename="evil__Bcc:attacker_file_\.pdf"/);
  assert.equal(raw.includes('evil\r\nBcc:'), false);
  assert.ok(raw.includes(pdfBytes.toString('base64')));
});

test('transactionalInput validates, normalizes, and caps base64 attachments', () => {
  const valid = parse(transactionalInput, {
    to: 'Doctor@cmdanigeria.org',
    subject: 'Receipt',
    html: '<p>Body</p>',
    idempotencyKey: 'att_valid_001',
    attachments: [
      {
        filename: '../invoices/2026/receipt.pdf',
        contentType: 'APPLICATION/PDF',
        content: `  ${Buffer.from('abc').toString('base64')}  `,
      },
    ],
  });
  assert.equal(valid.to, 'doctor@cmdanigeria.org');
  assert.equal(valid.attachments.length, 1);
  assert.equal(valid.attachments[0]?.filename, 'receipt.pdf');
  assert.equal(valid.attachments[0]?.contentType, 'application/pdf');
  assert.equal(valid.attachments[0]?.content, 'YWJj');

  assert.throws(() =>
    parse(transactionalInput, {
      to: 'doctor@cmdanigeria.org',
      subject: 'Receipt',
      html: '<p>Body</p>',
      idempotencyKey: 'att_invalid_b64',
      attachments: [{ filename: 'a.txt', contentType: 'text/plain', content: 'not!valid!b64' }],
    }),
  );

  assert.throws(() =>
    parse(transactionalInput, {
      to: 'doctor@cmdanigeria.org',
      subject: 'Receipt',
      html: '<p>Body</p>',
      idempotencyKey: 'att_invalid_mime',
      attachments: [{ filename: 'a.txt', contentType: 'text/plain\r\nBcc: x', content: 'YWJj' }],
    }),
  );

  const oversizedChunk = Buffer.alloc(Math.floor(MAX_ATTACHMENT_TOTAL_BYTES / 2) + 1024, 65).toString('base64');
  assert.throws(() =>
    parse(transactionalInput, {
      to: 'doctor@cmdanigeria.org',
      subject: 'Receipt',
      html: '<p>Body</p>',
      idempotencyKey: 'att_oversized_total',
      attachments: [
        { filename: 'part1.bin', contentType: 'application/octet-stream', content: oversizedChunk },
        { filename: 'part2.bin', contentType: 'application/octet-stream', content: oversizedChunk },
      ],
    }),
  );

  assert.equal(sanitizeAttachmentFilename('///'), 'attachment.bin');
  assert.equal(normalizeBase64('YWJj')?.bytes, 3);
  assert.equal(normalizeBase64('!@#'), null);
});
