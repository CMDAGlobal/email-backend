import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hasForbiddenPayload, hasValidImageSignature } from '../src/api/security';
import { campaignInput, contactInput, parse, transactionalInput } from '../src/product/schemas';

test('hasForbiddenPayload blocks Mongo operators, dotted keys, prototype keys, null bytes, and excessive nesting', () => {
 assert.equal(hasForbiddenPayload({ email: { $ne: null } }), true);
 assert.equal(hasForbiddenPayload({ $where: 'this.a == 1' }), true);
 assert.equal(hasForbiddenPayload({ 'fields.role': 'admin' }), true);
 assert.equal(hasForbiddenPayload(JSON.parse('{"__proto__":{"admin":true}}')), true);
 assert.equal(hasForbiddenPayload({ constructor: { prototype: {} } }), true);
 assert.equal(hasForbiddenPayload({ prototype: {} }), true);
 assert.equal(hasForbiddenPayload({ name: 'Ada\0admin' }), true);

 let nested: unknown = { ok: true };
 for (let i = 0; i < 15; i++) nested = { child: nested };
 assert.equal(hasForbiddenPayload(nested), true);

 assert.equal(hasForbiddenPayload({ email: 'doctor@cmdanigeria.org', fields: { chapter: 'Lagos' } }), false);
});

test('hasValidImageSignature validates PNG, JPEG, GIF, and WebP magic bytes', () => {
 assert.equal(hasValidImageSignature('image/png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])), true);
 assert.equal(hasValidImageSignature('image/jpeg', Buffer.from([0xff, 0xd8, 0xff, 0xe0])), true);
 assert.equal(hasValidImageSignature('image/gif', Buffer.from('GIF89a...')), true);
 assert.equal(hasValidImageSignature('image/webp', Buffer.from('RIFF\x00\x00\x00\x00WEBP')), true);

 assert.equal(hasValidImageSignature('image/png', Buffer.from('<svg onload=alert(1)>')), false);
 assert.equal(hasValidImageSignature('image/jpeg', Buffer.from('<html>not jpeg</html>')), false);
 assert.equal(hasValidImageSignature('image/svg+xml', Buffer.from('<svg/>')), false);
});

test('schemas enforce strict key formats and scalar values against injection', () => {
 assert.throws(() =>
  parse(contactInput, {
   email: 'doctor@cmdanigeria.org',
   consentSource: 'signup',
   fields: { 'bad.key': 'x' },
  }),
 );
 assert.throws(() =>
  parse(contactInput, {
   email: 'doctor@cmdanigeria.org',
   consentSource: 'signup',
   fields: { $ne: 'x' },
  }),
 );
 assert.throws(() =>
  parse(transactionalInput, {
   to: 'doctor@cmdanigeria.org',
   subject: 'Hello',
   html: '<p>Hi</p>',
   variables: { 'bad.var': '1' },
   idempotencyKey: 'sec-test-1234',
  }),
 );
 assert.throws(() =>
  parse(transactionalInput, {
   to: 'doctor@cmdanigeria.org',
   subject: 'Hello',
   html: '<p>Hi</p>',
   variables: { nested: { $gt: '' } },
   idempotencyKey: 'sec-test-5678',
  }),
 );
 assert.throws(() =>
  parse(campaignInput, {
   name: 'Newsletter',
   subject: 'Hello',
   html: '<p>Hi {{unsubscribe_url}}</p>',
   design: { blocks: [{ $where: '1' }] },
  }),
 );
});
