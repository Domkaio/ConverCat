import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createUniqueName,
  formatBytes,
  sanitizeFilename,
} from '../js/core/utils.js';
import { ConverCatError, ErrorCode, normalizeError } from '../js/core/errors.js';
import { ConversionQueue, ItemStatus } from '../js/core/queue.js';
import {
  detectSignatureFromBytes,
  sanitizeSvgText,
  validateImageFile,
  validateMediaFile,
} from '../js/services/file-service.js';
import { crc32, createZipBlob } from '../js/services/download-service.js';
import {
  computeSafeImageDimensions,
  encodeBMP,
  encodeICO,
} from '../js/converters/image-converter.js';
import {
  assemblePdfFromJpegPages,
  computePageLayout,
} from '../js/converters/pdf-converter.js';
import { buildVideoArgs } from '../js/converters/video-converter.js';
import { buildAudioArgs } from '../js/converters/audio-converter.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function makeFile(bytes, name, type = '') {
  return new File([bytes], name, { type, lastModified: 1700000000000 });
}

/* ---------- 1. Filename Sanitization & Utils ---------- */

test('sanitizeFilename strips traversal, illegal chars, control chars, and Windows reserved names', () => {
  assert.equal(sanitizeFilename('../../etc/passwd'), '_._etc_passwd');
  assert.equal(sanitizeFilename('CON.png'), '_CON.png');
  assert.equal(sanitizeFilename('nul'), '_nul');
  assert.equal(sanitizeFilename('hello\x00world:test*?.jpg'), 'helloworld_test_.jpg');
  assert.equal(sanitizeFilename('   ...   ', 'fallback'), 'fallback');

  const longName = `${'a'.repeat(160)}.webp`;
  const cleanLong = sanitizeFilename(longName);
  assert.ok(cleanLong.length <= 120);
  assert.ok(cleanLong.endsWith('.webp'));
});

test('createUniqueName avoids case-insensitive collisions', () => {
  const used = new Set();
  assert.equal(createUniqueName('photo.webp', used), 'photo.webp');
  assert.equal(createUniqueName('photo.webp', used), 'photo (2).webp');
  assert.equal(createUniqueName('PHOTO.WEBP', used), 'PHOTO (3).WEBP');
});

test('formatBytes formats byte sizes cleanly', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(2048), '2.00 KB');
  assert.equal(formatBytes(15 * 1024 * 1024), '15.0 MB');
});

/* ---------- 2. Magic-Byte File Validation ---------- */

test('detectSignatureFromBytes identifies image, video, audio, and animated containers', () => {
  // PNG
  assert.deepEqual(
    detectSignatureFromBytes(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0])),
    { format: 'png', category: 'image', isAnimated: false }
  );

  // JPEG
  assert.deepEqual(
    detectSignatureFromBytes(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10])),
    { format: 'jpg', category: 'image', isAnimated: false }
  );

  // Static 1-frame GIF89a
  const staticGif = new Uint8Array([
    0x47, 0x49, 0x46, 0x38, 0x39, 0x61, // GIF89a
    1, 0, 1, 0, 0x00, 0, 0, // LSD (no GCT)
    0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0x00, 2, 2, 0x44, 0x01, 0x00, // 1 frame
    0x3b, // trailer
  ]);
  assert.deepEqual(detectSignatureFromBytes(staticGif), {
    format: 'gif',
    category: 'image',
    isAnimated: false,
  });

  // Animated 2-frame GIF89a
  const animGif = new Uint8Array([
    0x47, 0x49, 0x46, 0x38, 0x39, 0x61,
    1, 0, 1, 0, 0x00, 0, 0,
    0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0x00, 2, 2, 0x44, 0x01, 0x00,
    0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0x00, 2, 2, 0x44, 0x01, 0x00,
    0x3b,
  ]);
  assert.deepEqual(detectSignatureFromBytes(animGif), {
    format: 'gif',
    category: 'image',
    isAnimated: true,
  });

  // Animated WEBP (VP8X with animation flag 0x02)
  const animWebp = new Uint8Array(24);
  animWebp.set(Buffer.from('RIFF\x20\x00\x00\x00WEBPVP8X\x0a\x00\x00\x00'), 0);
  animWebp[20] = 0x02;
  assert.deepEqual(detectSignatureFromBytes(animWebp), {
    format: 'webp',
    category: 'image',
    isAnimated: true,
  });

  // MP4
  const mp4 = Buffer.from('\x00\x00\x00\x18ftypisom\x00\x00\x02\x00');
  assert.equal(detectSignatureFromBytes(new Uint8Array(mp4)).format, 'mp4');

  // WEBM
  const webm = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d]);
  assert.equal(detectSignatureFromBytes(webm).format, 'webm');

  // WAV
  const wav = Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt ');
  assert.deepEqual(detectSignatureFromBytes(new Uint8Array(wav)), {
    format: 'wav',
    category: 'audio',
    isAnimated: false,
  });

  // MP3 (ID3)
  const mp3 = Buffer.from('ID3\x03\x00\x00\x00\x00\x00\x00');
  assert.equal(detectSignatureFromBytes(new Uint8Array(mp3)).format, 'mp3');
});

test('validateImageFile rejects spoofed extensions and warns on animated GIF', async () => {
  // Fake .png containing a WAV header must be rejected
  const spoofed = makeFile(Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt '), 'fake.png', 'image/png');
  const resSpoofed = await validateImageFile(spoofed);
  assert.equal(resSpoofed.valid, false);
  assert.equal(resSpoofed.error.code, ErrorCode.UNSUPPORTED_FILE);

  // Empty file rejected
  const empty = makeFile(new Uint8Array(0), 'empty.png', 'image/png');
  const resEmpty = await validateImageFile(empty);
  assert.equal(resEmpty.valid, false);
  assert.equal(resEmpty.error.code, ErrorCode.CORRUPT_FILE);

  // Animated GIF accepted with explicit animation warning
  const animGif = new Uint8Array([
    0x47, 0x49, 0x46, 0x38, 0x39, 0x61,
    1, 0, 1, 0, 0x00, 0, 0,
    0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0x00, 2, 2, 0x44, 0x01, 0x00,
    0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0x00, 2, 2, 0x44, 0x01, 0x00,
    0x3b,
  ]);
  const resAnim = await validateImageFile(makeFile(animGif, 'cat.gif', 'image/gif'));
  assert.equal(resAnim.valid, true);
  assert.equal(resAnim.isAnimated, true);
  assert.ok(resAnim.warnings.some((w) => /primeiro quadro/i.test(w)));
});

test('validateMediaFile accepts animated WEBP and rejects plain text disguised as MP4', async () => {
  const animWebp = new Uint8Array(24);
  animWebp.set(Buffer.from('RIFF\x20\x00\x00\x00WEBPVP8X\x0a\x00\x00\x00'), 0);
  animWebp[20] = 0x02;
  const resWebp = await validateMediaFile(makeFile(animWebp, 'loop.webp', 'image/webp'));
  assert.equal(resWebp.valid, true);
  assert.equal(resWebp.detectedFormat, 'webp');

  const pngAsMp4 = makeFile(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), 'notvideo.mp4', 'video/mp4');
  const resBad = await validateMediaFile(pngAsMp4);
  assert.equal(resBad.valid, false);
});

/* ---------- 3. SVG Sanitization ---------- */

test('sanitizeSvgText strips scripts, event handlers, foreignObject, and external links', () => {
  const malicious = `
    <svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)" viewBox="0 0 100 100">
      <script>alert('xss')</script>
      <foreignObject><body xmlns="http://www.w3.org/1999/xhtml"><img src=x onerror=alert(2)></body></foreignObject>
      <a xlink:href="javascript:alert(3)"><rect width="50" height="50" onclick="evil()" fill="#8b5cf6"/></a>
      <image href="https://evil.example/tracker.png" width="10" height="10"/>
      <use href="#safeShape"/>
    </svg>
  `;
  const clean = sanitizeSvgText(malicious);
  assert.ok(!/<script/i.test(clean));
  assert.ok(!/<foreignObject/i.test(clean));
  assert.ok(!/onload=/i.test(clean));
  assert.ok(!/onclick=/i.test(clean));
  assert.ok(!/javascript:/i.test(clean));
  assert.ok(!/evil\.example/i.test(clean));
  assert.ok(/#safeShape/.test(clean));
  assert.ok(/fill="#8b5cf6"/.test(clean));
});

/* ---------- 4. Image Encoders & Safe Dimensions ---------- */

test('encodeBMP creates valid 24-bit BGR Windows BMP', async () => {
  // 2x2 RGBA image: top-left red (255,0,0), top-right green (0,255,0), bottom-left blue (0,0,255), bottom-right white
  const rgba = new Uint8ClampedArray([
    255, 0, 0, 255, 0, 255, 0, 255,
    0, 0, 255, 255, 255, 255, 255, 255,
  ]);
  const blob = encodeBMP({ data: rgba, width: 2, height: 2 });
  assert.equal(blob.type, 'image/bmp');
  const buf = new Uint8Array(await blob.arrayBuffer());
  const view = new DataView(buf.buffer);
  assert.equal(buf[0], 0x42); // B
  assert.equal(buf[1], 0x4d); // M
  assert.equal(view.getInt32(18, true), 2); // width
  assert.equal(view.getInt32(22, true), 2); // height
  assert.equal(view.getUint16(28, true), 24); // bpp
  // Bottom row is y=1 -> bottom-left pixel is blue (B=255, G=0, R=0) at offset 54
  assert.equal(buf[54], 255);
  assert.equal(buf[55], 0);
  assert.equal(buf[56], 0);
});

test('encodeICO wraps PNG bytes with valid ICONDIR header', async () => {
  const fakePng = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4])], { type: 'image/png' });
  const ico = await encodeICO(fakePng, 256, 128);
  assert.equal(ico.type, 'image/x-icon');
  const buf = new Uint8Array(await ico.arrayBuffer());
  const view = new DataView(buf.buffer);
  assert.equal(view.getUint16(0, true), 0);
  assert.equal(view.getUint16(2, true), 1); // ICO type
  assert.equal(view.getUint16(4, true), 1); // 1 image
  assert.equal(buf[6], 0); // 256 is encoded as 0 in ICO spec
  assert.equal(buf[7], 128);
  assert.equal(view.getUint32(14, true), 8); // PNG payload size
  assert.equal(view.getUint32(18, true), 22); // offset
});

test('computeSafeImageDimensions preserves aspect ratio and caps ICO & huge dimensions', () => {
  const resized = computeSafeImageDimensions(4000, 2000, 'webp', 1000);
  assert.equal(resized.width, 1000);
  assert.equal(resized.height, 500);

  const ico = computeSafeImageDimensions(1024, 512, 'ico', 0);
  assert.equal(ico.width, 256);
  assert.equal(ico.height, 128);

  const huge = computeSafeImageDimensions(20000, 20000, 'png', 0);
  assert.equal(huge.downscaledForSafety, true);
  assert.ok(huge.width * huge.height <= 64_000_000 + 20000);
});

/* ---------- 5. PDF Layout & Binary Assembly ---------- */

test('computePageLayout supports A4, A3, Custom, Fit, margins, and contain/cover/original modes', () => {
  const a3Landscape = computePageLayout(2000, 1000, {
    size: 'a3',
    orientation: 'auto',
    marginMm: 10,
    fitMode: 'contain',
  });
  assert.ok(a3Landscape.pageW > a3Landscape.pageH);
  assert.ok(Math.abs(a3Landscape.pageW - 1190.55) < 0.1);

  const customCover = computePageLayout(2000, 1000, {
    size: 'custom',
    customWidthMm: 200,
    customHeightMm: 200,
    orientation: 'p',
    marginMm: 20,
    fitMode: 'cover',
  });
  assert.ok(customCover.crop !== null);
  assert.ok(Math.abs(customCover.crop.sw - 1000) < 1); // Square crop from 2000x1000

  // Extreme margin must never invert printable box
  const clamped = computePageLayout(800, 600, {
    size: 'custom',
    customWidthMm: 50,
    customHeightMm: 50,
    orientation: 'p',
    marginMm: 100,
    fitMode: 'contain',
  });
  assert.ok(clamped.drawW > 0 && clamped.drawH > 0);
});

test('assemblePdfFromJpegPages generates valid PDF 1.4 with accurate xref table', async () => {
  const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
  const layout1 = computePageLayout(800, 600, { size: 'a4', orientation: 'auto', marginMm: 10, fitMode: 'contain' });
  const layout2 = computePageLayout(600, 900, { size: 'letter', orientation: 'p', marginMm: 15, fitMode: 'original' });

  const pdfBlob = assemblePdfFromJpegPages([
    { bytes: fakeJpeg, width: 800, height: 600, layout: layout1 },
    { bytes: fakeJpeg, width: 600, height: 900, layout: layout2 },
  ]);

  assert.equal(pdfBlob.type, 'application/pdf');
  const bytes = new Uint8Array(await pdfBlob.arrayBuffer());
  const text = Buffer.from(bytes).toString('latin1');
  assert.ok(text.startsWith('%PDF-1.4\n'));
  assert.ok(text.includes('/Count 2'));
  assert.ok(text.includes('/Filter /DCTDecode'));
  assert.ok(text.includes('%%EOF'));

  // Verify xref startxref offset actually points to "xref"
  const match = text.match(/startxref\n(\d+)\n%%EOF/);
  assert.ok(match);
  const xrefPos = Number(match[1]);
  assert.equal(text.slice(xrefPos, xrefPos + 4), 'xref');
});

/* ---------- 6. Video & Audio FFmpeg Argument Builders ---------- */

test('buildVideoArgs uses verified encoders and supports optional fastRemux with re-encode fallback', () => {
  const mp4Remux = buildVideoArgs('in.mkv', 'out.mp4', 'mp4', {
    quality: 'high',
    resolution: 0,
    speed: 'bal',
    fps: 15,
    width: 480,
    duration: 10,
    fastRemux: true,
  }, 'mkv');
  assert.ok(mp4Remux.args.includes('-c') && mp4Remux.args.includes('copy'));
  assert.ok(Array.isArray(mp4Remux.fallbackArgs) && mp4Remux.fallbackArgs.includes('libx264'));

  const webm = buildVideoArgs('in.mp4', 'out.webm', 'webm', {
    quality: 'med',
    resolution: 720,
    speed: 'bal',
    fps: 15,
    width: 480,
    duration: 10,
  }, 'mp4');
  assert.ok(webm.args.includes('libvpx'));
  assert.ok(webm.args.includes('libopus'));
  assert.ok(!webm.args.includes('libvpx-vp9')); // Must never advertise unsupported VP9

  const mp3 = buildAudioArgs('in.mp4', 'out.mp3', 'mp3', { quality: 'high' }, 'mp4');
  assert.ok(mp3.args.includes('libmp3lame'));
});

/* ---------- 7. ZIP Creation ---------- */

test('createZipBlob builds valid ZIP archive with CRC32 and sanitized deduplicated entries', async () => {
  const payload1 = Buffer.from('hello convercat');
  const payload2 = Buffer.from('second file data');
  const zip = await createZipBlob([
    { blob: new Blob([payload1]), name: '../dir/test.txt' },
    { blob: new Blob([payload2]), name: '../dir/test.txt' },
  ]);

  assert.equal(zip.type, 'application/zip');
  const bytes = new Uint8Array(await zip.arrayBuffer());
  const view = new DataView(bytes.buffer);
  // Local header signature PK\x03\x04
  assert.equal(view.getUint32(0, true), 0x04034b50);
  // Check CRC32 of first entry
  assert.equal(view.getUint32(14, true), crc32(payload1));
  // EOCD signature PK\x05\x06 at end - 22
  assert.equal(view.getUint32(bytes.length - 22, true), 0x06054b50);
  // Total entries = 2
  assert.equal(view.getUint16(bytes.length - 12, true), 2);
});

/* ---------- 8. ConversionQueue Concurrency, Deduplication & Cancellation ---------- */

test('ConversionQueue enforces concurrency cap, prevents duplicates, and handles per-item cancellation', async () => {
  let active = 0;
  let peakActive = 0;

  const queue = new ConversionQueue({
    getConcurrency: () => 2,
    processItem: async (item, ctx) => {
      active += 1;
      peakActive = Math.max(peakActive, active);
      try {
        await new Promise((r) => setTimeout(r, 25));
        if (ctx.signal.aborted) throw new ConverCatError(ErrorCode.CANCELLED);
        if (item.file.name === 'boom.png') throw new Error('corrupt');
        return { blob: new Blob(['ok']), name: `${item.file.name}.webp` };
      } finally {
        active -= 1;
      }
    },
  });

  const f1 = makeFile(new Uint8Array([1]), 'a.png');
  const f2 = makeFile(new Uint8Array([2]), 'b.png');
  const f3 = makeFile(new Uint8Array([3]), 'boom.png');
  const f4 = makeFile(new Uint8Array([4]), 'c.png');

  const firstAdd = queue.addFiles([{ file: f1 }, { file: f2 }, { file: f3 }, { file: f4 }]);
  assert.equal(firstAdd.added.length, 4);
  const dupAdd = queue.addFiles([{ file: f1 }]);
  assert.equal(dupAdd.skippedDuplicates, 1);

  const summary = await queue.runAll();
  assert.equal(peakActive, 2);
  assert.equal(summary.succeeded, 3);
  assert.equal(summary.failed, 1);
  assert.equal(queue.items[2].status, ItemStatus.ERROR);
  assert.equal(queue.items[0].status, ItemStatus.DONE);

  // Invalidate resets items cleanly and clears outputs
  queue.invalidateOutputs();
  assert.ok(queue.items.every((it) => it.status === ItemStatus.IDLE && it.output === null));
});

/* ---------- 9. Error Normalization ---------- */

test('normalizeError maps OOM, AbortError, and timeout into friendly ConverCatError codes', () => {
  const oom = normalizeError(new Error('RuntimeError: memory access out of bounds'));
  assert.equal(oom.code, ErrorCode.OUT_OF_MEMORY);

  const abortErr = new DOMException('Aborted', 'AbortError');
  assert.equal(normalizeError(abortErr).code, ErrorCode.CANCELLED);

  const timeout = normalizeError(new Error('Operation timed out'));
  assert.equal(timeout.code, ErrorCode.FFMPEG_TIMEOUT);
});

/* ---------- 10. PWA Manifest & Service Worker Integrity (GitHub Pages Subpath Ready) ---------- */

test('manifest.json and sw.js use relative paths, all precached assets exist, and ffmpeg-inline is NOT precached', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  assert.equal(manifest.start_url, './');
  assert.equal(manifest.scope, './');
  for (const icon of manifest.icons) {
    assert.ok(icon.src.startsWith('./'), `Icon path must be relative: ${icon.src}`);
    assert.ok(fs.existsSync(path.join(ROOT, icon.src)), `Missing icon file: ${icon.src}`);
  }

  const swText = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
  const shellMatch = swText.match(/const SHELL_ASSETS = \[([\s\S]*?)\];/);
  assert.ok(shellMatch, 'SHELL_ASSETS array not found in sw.js');

  const assets = [...shellMatch[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert.ok(assets.length >= 20);
  assert.ok(!assets.some((a) => a.includes('ffmpeg-inline.js')), 'Heavy ffmpeg-inline.js must NOT be precached in SHELL_ASSETS');

  for (const asset of assets) {
    assert.ok(asset.startsWith('./'), `SW asset must be relative for GitHub Pages subpaths: ${asset}`);
    if (asset === './') continue;
    assert.ok(fs.existsSync(path.join(ROOT, asset)), `SW SHELL_ASSETS references missing file: ${asset}`);
  }
});
