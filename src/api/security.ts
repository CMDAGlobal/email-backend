import type { NextFunction, Request, Response } from 'express';

const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_PAYLOAD_DEPTH = 12;

export function hasForbiddenPayload(value: unknown, depth = 0): boolean {
 if (depth > MAX_PAYLOAD_DEPTH) return true;
 if (typeof value === 'string') return value.includes('\0');
 if (Array.isArray(value)) return value.some(v => hasForbiddenPayload(v, depth + 1));
 if (!value || typeof value !== 'object') return false;
 for (const key of Object.getOwnPropertyNames(value)) {
  if (key.startsWith('$') || key.includes('[$') || key.includes('.') || key.includes('\0') || RESERVED_KEYS.has(key)) {
   return true;
  }
  if (hasForbiddenPayload((value as Record<string, unknown>)[key], depth + 1)) {
   return true;
  }
 }
 return false;
}

export function rejectInjectionMiddleware(req: Request, res: Response, next: NextFunction): void {
 if (
  req.originalUrl.includes('\0') ||
  /%00/i.test(req.originalUrl) ||
  hasForbiddenPayload(req.body) ||
  hasForbiddenPayload(req.query) ||
  hasForbiddenPayload(req.params)
 ) {
  res.status(400).json({ statusCode: 400, message: 'Rejected unsafe or malformed request parameters' });
  return;
 }
 next();
}

export function hasValidImageSignature(mime: string, buf: Buffer): boolean {
 if (mime === 'image/png') {
  return (
   buf.length >= 8 &&
   buf[0] === 0x89 &&
   buf[1] === 0x50 &&
   buf[2] === 0x4e &&
   buf[3] === 0x47 &&
   buf[4] === 0x0d &&
   buf[5] === 0x0a &&
   buf[6] === 0x1a &&
   buf[7] === 0x0a
  );
 }
 if (mime === 'image/jpeg') {
  return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
 }
 if (mime === 'image/gif') {
  if (buf.length < 6) return false;
  const sig = buf.subarray(0, 6).toString('ascii');
  return sig === 'GIF87a' || sig === 'GIF89a';
 }
 if (mime === 'image/webp') {
  return (
   buf.length >= 12 &&
   buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
   buf.subarray(8, 12).toString('ascii') === 'WEBP'
  );
 }
 return false;
}
