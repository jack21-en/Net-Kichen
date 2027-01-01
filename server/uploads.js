import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const ALLOWED_MIME = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif'
};

const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB

function matchesMagic(buf, ext) {
  if (!buf || buf.length < 12) return false;
  if (ext === 'jpg') return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  if (ext === 'png') return buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  if (ext === 'gif') return buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38;
  if (ext === 'webp') return buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP';
  return false;
}

/**
 * Accepts an image URL or data URL.
 * - If it is a safe relative/http(s) URL, returns it as-is.
 * - If it is a valid data:image/... URL, writes it safely to uploadsDir and returns /uploads/<file>.
 * - Otherwise returns ''.
 */
export function persistImageInput(value, uploadsDir, prefix = 'img') {
  if (!value || typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (/^(https?:\/\/|\/assets\/|\/uploads\/)/i.test(trimmed)) {
    return trimmed.slice(0, 2000);
  }
  const m = trimmed.match(/^data:(image\/(?:jpeg|jpg|png|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!m) return '';
  const mime = m[1].toLowerCase();
  const ext = ALLOWED_MIME[mime];
  if (!ext) return '';
  const buf = Buffer.from(m[2].replace(/\s+/g, ''), 'base64');
  if (!buf.length || buf.length > MAX_IMAGE_BYTES) return '';
  if (!matchesMagic(buf, ext)) return '';

  fs.mkdirSync(uploadsDir, { recursive: true });
  const safePrefix = String(prefix).replace(/[^a-z0-9_-]/gi, '').slice(0, 16) || 'img';
  const filename = `${safePrefix}-${Date.now()}-${crypto.randomBytes(6).toString('hex')}.${ext}`;
  const fullPath = path.join(uploadsDir, filename);
  fs.writeFileSync(fullPath, buf);
  return `/uploads/${filename}`;
}

export function resolveSafeUploadPath(uploadsDir, reqName) {
  const base = path.basename(String(reqName || ''));
  if (!base || base !== reqName || base.startsWith('.') || !/^[a-zA-Z0-9._-]+$/.test(base)) {
    return null;
  }
  const resolved = path.resolve(uploadsDir, base);
  const root = path.resolve(uploadsDir) + path.sep;
  if (!resolved.startsWith(root)) return null;
  return resolved;
}

export function mimeForFile(filename) {
  const ext = path.extname(filename).toLowerCase();
  return {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.ico': 'image/x-icon',
    '.woff2': 'font/woff2'
  }[ext] || 'application/octet-stream';
}
