/**
 * File validation (magic-byte inspection), animated format detection,
 * SVG sanitization, and memory-safe thumbnail generation.
 */

import { LIMITS } from '../core/config.js';
import { ConverCatError, ErrorCode } from '../core/errors.js';
import { formatBytes, getExtension } from '../core/utils.js';

const IMAGE_EXTENSIONS = new Set([
  'png', 'jpg', 'jpeg', 'webp', 'avif', 'gif', 'bmp', 'svg', 'ico', 'heic', 'heif', 'tif', 'tiff',
]);

const VIDEO_EXTENSIONS = new Set([
  'mp4', 'mkv', 'webm', 'mov', 'avi', 'flv', 'wmv', 'm4v', 'mpg', 'mpeg', '3gp', 'ts', 'ogv', 'gif', 'webp',
]);

const AUDIO_EXTENSIONS = new Set([
  'mp3', 'wav', 'm4a', 'ogg', 'flac', 'aac', 'opus',
]);

const IMAGE_TYPES = new Set(['png', 'jpg', 'webp', 'avif', 'gif', 'bmp', 'svg', 'ico', 'heif', 'tiff']);
const VIDEO_TYPES = new Set(['mp4', 'mkv', 'webm', 'mov', 'avi', 'flv', 'wmv', 'mpg', 'ts', 'gif', 'webp']);
const AUDIO_TYPES = new Set(['mp3', 'wav', 'm4a', 'ogg', 'flac', 'aac', 'opus']);

function readAscii(bytes, start, length) {
  let out = '';
  const end = Math.min(bytes.length, start + length);
  for (let i = start; i < end; i += 1) {
    out += String.fromCharCode(bytes[i]);
  }
  return out;
}

/**
 * Inspect GIF bytes to determine whether it contains more than 1 frame.
 * Counts Graphic Control Extension blocks (0x21 0xF9 0x04) or Image Descriptors (0x2C).
 * @param {Uint8Array} bytes
 * @returns {boolean}
 */
export function isAnimatedGifBytes(bytes) {
  if (bytes.length < 14) return false;
  const header = readAscii(bytes, 0, 6);
  if (header !== 'GIF87a' && header !== 'GIF89a') return false;

  let offset = 13;
  const packed = bytes[10];
  if (packed & 0x80) {
    const gctSize = 3 * (1 << ((packed & 0x07) + 1));
    offset += gctSize;
  }

  let frames = 0;
  while (offset < bytes.length) {
    const marker = bytes[offset];
    if (marker === 0x3b) break; // Trailer
    if (marker === 0x2c) {
      // Image Descriptor
      frames += 1;
      if (frames >= 2) return true;
      if (offset + 10 >= bytes.length) break;
      const imgPacked = bytes[offset + 9];
      offset += 10;
      if (imgPacked & 0x80) {
        offset += 3 * (1 << ((imgPacked & 0x07) + 1));
      }
      offset += 1; // LZW min code size
      while (offset < bytes.length) {
        const subLen = bytes[offset];
        offset += 1;
        if (subLen === 0) break;
        offset += subLen;
      }
    } else if (marker === 0x21) {
      // Extension block
      offset += 2;
      while (offset < bytes.length) {
        const subLen = bytes[offset];
        offset += 1;
        if (subLen === 0) break;
        offset += subLen;
      }
    } else {
      offset += 1;
    }
  }
  return false;
}

/**
 * Inspect WEBP RIFF header to detect animated WEBP (VP8X animation flag or ANIM chunk).
 * @param {Uint8Array} bytes
 * @returns {boolean}
 */
export function isAnimatedWebpBytes(bytes) {
  if (bytes.length < 21) return false;
  if (readAscii(bytes, 0, 4) !== 'RIFF' || readAscii(bytes, 8, 4) !== 'WEBP') return false;
  const chunk = readAscii(bytes, 12, 4);
  if (chunk === 'VP8X') {
    const flags = bytes[20];
    if ((flags & 0x02) !== 0) return true;
  }
  // Fallback scan in initial header for ANIM chunk
  const scan = readAscii(bytes, 12, Math.min(bytes.length - 12, 128));
  return scan.includes('ANIM');
}

/**
 * Detect actual file format from raw header bytes (magic-byte inspection).
 * @param {Uint8Array} bytes
 * @returns {{ format: string | null, category: 'image' | 'video' | 'audio' | 'unknown', isAnimated: boolean }}
 */
export function detectSignatureFromBytes(bytes) {
  if (!bytes || bytes.length < 4) {
    return { format: null, category: 'unknown', isAnimated: false };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) {
    return { format: 'png', category: 'image', isAnimated: false };
  }

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { format: 'jpg', category: 'image', isAnimated: false };
  }

  // GIF
  const head6 = readAscii(bytes, 0, 6);
  if (head6 === 'GIF87a' || head6 === 'GIF89a') {
    return { format: 'gif', category: 'image', isAnimated: isAnimatedGifBytes(bytes) };
  }

  // RIFF containers (WEBP, AVI, WAV)
  if (bytes.length >= 12 && readAscii(bytes, 0, 4) === 'RIFF') {
    const form = readAscii(bytes, 8, 4);
    if (form === 'WEBP') {
      return { format: 'webp', category: 'image', isAnimated: isAnimatedWebpBytes(bytes) };
    }
    if (form === 'AVI ') {
      return { format: 'avi', category: 'video', isAnimated: true };
    }
    if (form === 'WAVE') {
      return { format: 'wav', category: 'audio', isAnimated: false };
    }
  }

  // BMP: BM
  if (bytes[0] === 0x42 && bytes[1] === 0x4d && bytes.length >= 14) {
    return { format: 'bmp', category: 'image', isAnimated: false };
  }

  // ICO / CUR
  if (bytes[0] === 0x00 && bytes[1] === 0x00 && (bytes[2] === 0x01 || bytes[2] === 0x02) && bytes[3] === 0x00) {
    return { format: 'ico', category: 'image', isAnimated: false };
  }

  // TIFF
  if (
    (bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00) ||
    (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a)
  ) {
    return { format: 'tiff', category: 'image', isAnimated: false };
  }

  // ISO BMFF (ftyp at offset 4): AVIF, HEIF, MP4, MOV, M4A, 3GP
  if (bytes.length >= 12 && readAscii(bytes, 4, 4) === 'ftyp') {
    const brand = readAscii(bytes, 8, 4);
    const brandsWindow = readAscii(bytes, 8, Math.min(bytes.length - 8, 32));
    if (brand === 'avif' || brandsWindow.includes('avif')) {
      return { format: 'avif', category: 'image', isAnimated: brandsWindow.includes('avis') };
    }
    if (brand === 'avis') {
      return { format: 'avif', category: 'image', isAnimated: true };
    }
    if (/^(heic|heix|hevc|hevx|mif1|msf1)$/.test(brand)) {
      return { format: 'heif', category: 'image', isAnimated: false };
    }
    if (brand === 'M4A ' || brand === 'M4B ') {
      return { format: 'm4a', category: 'audio', isAnimated: false };
    }
    if (brand === 'qt  ') {
      return { format: 'mov', category: 'video', isAnimated: true };
    }
    return { format: 'mp4', category: 'video', isAnimated: true };
  }

  // EBML (MKV / WEBM): 1A 45 DF A3
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    const doc = readAscii(bytes, 0, Math.min(bytes.length, 64)).toLowerCase();
    if (doc.includes('webm')) {
      return { format: 'webm', category: 'video', isAnimated: true };
    }
    return { format: 'mkv', category: 'video', isAnimated: true };
  }

  // FLV
  if (readAscii(bytes, 0, 3) === 'FLV') {
    return { format: 'flv', category: 'video', isAnimated: true };
  }

  // ASF / WMV
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x30 && bytes[1] === 0x26 && bytes[2] === 0xb2 && bytes[3] === 0x75 &&
    bytes[4] === 0x8e && bytes[5] === 0x66 && bytes[6] === 0xcf && bytes[7] === 0x11
  ) {
    return { format: 'wmv', category: 'video', isAnimated: true };
  }

  // OGG
  if (readAscii(bytes, 0, 4) === 'OggS') {
    return { format: 'ogg', category: 'audio', isAnimated: false };
  }

  // FLAC
  if (readAscii(bytes, 0, 4) === 'fLaC') {
    return { format: 'flac', category: 'audio', isAnimated: false };
  }

  // MP3 (ID3 tag or MPEG audio frame sync)
  if (readAscii(bytes, 0, 3) === 'ID3') {
    return { format: 'mp3', category: 'audio', isAnimated: false };
  }
  if (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0 && (bytes[1] & 0x06) !== 0) {
    return { format: 'mp3', category: 'audio', isAnimated: false };
  }

  // MPEG-PS / MPEG-TS
  if (bytes[0] === 0x00 && bytes[1] === 0x00 && bytes[2] === 0x01 && (bytes[3] === 0xba || bytes[3] === 0xb3)) {
    return { format: 'mpg', category: 'video', isAnimated: true };
  }
  if (bytes.length >= 377 && bytes[0] === 0x47 && bytes[188] === 0x47 && bytes[376] === 0x47) {
    return { format: 'ts', category: 'video', isAnimated: true };
  }

  // SVG (text-based XML)
  const textHead = readAscii(bytes, 0, Math.min(bytes.length, 512)).replace(/^\uFEFF/, '').trimStart();
  if (/^(?:<\?xml[\s\S]*?)?(?:<!DOCTYPE\s+svg[\s\S]*?)?<svg[\s>]/i.test(textHead)) {
    return { format: 'svg', category: 'image', isAnimated: false };
  }

  return { format: null, category: 'unknown', isAnimated: false };
}

/**
 * Read magic bytes from a File/Blob.
 * Reads up to 64 KB so animated GIFs with large global palettes/frames are detected accurately.
 * @param {Blob} file
 */
export async function detectFileSignature(file) {
  const sliceSize = Math.min(file.size, 65536);
  const buffer = await file.slice(0, sliceSize).arrayBuffer();
  return detectSignatureFromBytes(new Uint8Array(buffer));
}

/**
 * Sanitize untrusted SVG markup before rendering to prevent script execution,
 * external resource loading, or foreignObject HTML injection.
 * @param {string} svgText
 * @returns {string}
 */
export function sanitizeSvgText(svgText) {
  const raw = String(svgText || '').trim();
  if (!raw || !/<svg[\s>]/i.test(raw)) {
    throw new ConverCatError(ErrorCode.CORRUPT_FILE, 'Arquivo SVG inválido ou malformado.');
  }

  // Prefer native DOMParser in browser environments
  if (typeof DOMParser !== 'undefined' && typeof XMLSerializer !== 'undefined') {
    const parser = new DOMParser();
    const doc = parser.parseFromString(raw, 'image/svg+xml');
    const parseError = doc.querySelector('parsererror');
    const root = doc.documentElement;
    if (parseError || !root || root.tagName.toLowerCase() !== 'svg') {
      throw new ConverCatError(ErrorCode.CORRUPT_FILE, 'Arquivo SVG malformado.');
    }

    const forbiddenTags = new Set([
      'script', 'foreignobject', 'iframe', 'object', 'embed', 'applet', 'base', 'meta', 'link', 'audio', 'video',
    ]);

    const walk = (node) => {
      for (const child of [...node.children]) {
        const tag = child.tagName.toLowerCase();
        if (forbiddenTags.has(tag)) {
          child.remove();
          continue;
        }
        // Strip unsafe attributes
        for (const attr of [...child.attributes]) {
          const name = attr.name.toLowerCase();
          const val = attr.value.trim();
          if (name.startsWith('on')) {
            child.removeAttribute(attr.name);
            continue;
          }
          if (name === 'href' || name === 'xlink:href' || name === 'src') {
            // Allow only safe local fragment references (#id)
            if (!val.startsWith('#')) {
              child.removeAttribute(attr.name);
            }
            continue;
          }
          if (/javascript:|vbscript:|data\s*:\s*text\/html/i.test(val)) {
            child.removeAttribute(attr.name);
            continue;
          }
          if (name === 'style' && /url\s*\(\s*['"]?\s*(?:https?:|data:|javascript:)/i.test(val)) {
            child.removeAttribute(attr.name);
          }
        }
        if (tag === 'style' && child.textContent) {
          child.textContent = child.textContent
            .replace(/@import[^;]*;?/gi, '')
            .replace(/url\s*\(\s*['"]?\s*(?:https?:|javascript:|vbscript:)[^)]*\)/gi, 'none');
        }
        walk(child);
      }
    };

    // Also sanitize root <svg> attributes
    for (const attr of [...root.attributes]) {
      const name = attr.name.toLowerCase();
      if (name.startsWith('on') || /javascript:|vbscript:/i.test(attr.value)) {
        root.removeAttribute(attr.name);
      }
    }
    walk(root);

    // Ensure xmlns is present for standalone Blob rendering
    if (!root.getAttribute('xmlns')) {
      root.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    }

    return new XMLSerializer().serializeToString(root);
  }

  // Fallback regex sanitizer for non-DOM environments (Node unit tests)
  return raw
    .replace(/<(script|foreignObject|iframe|object|embed|applet|base|meta|link)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<(script|foreignObject|iframe|object|embed|applet|base|meta|link)\b[^>]*\/?>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\s(?:xlink:)?href\s*=\s*(?:"(?!#)[^"]*"|'(?!#)[^']*')/gi, '')
    .replace(/javascript:/gi, '');
}

/**
 * Validate a file for static image conversion or PDF inclusion.
 * Checks size, magic bytes, and detects animated GIF/WEBP.
 * @param {File} file
 */
export async function validateImageFile(file) {
  if (!file || typeof file.size !== 'number') {
    return { valid: false, error: new ConverCatError(ErrorCode.CORRUPT_FILE, 'Arquivo inválido.') };
  }
  if (file.size === 0) {
    return { valid: false, error: new ConverCatError(ErrorCode.CORRUPT_FILE, `"${file.name}" está vazio (0 bytes).`) };
  }
  if (file.size > LIMITS.MAX_IMAGE_FILE_BYTES) {
    return {
      valid: false,
      error: new ConverCatError(
        ErrorCode.FILE_TOO_LARGE,
        `"${file.name}" excede o limite de ${formatBytes(LIMITS.MAX_IMAGE_FILE_BYTES)} para imagens.`
      ),
    };
  }

  const sig = await detectFileSignature(file);
  const ext = getExtension(file.name);
  const warnings = [];

  if (sig.format && IMAGE_TYPES.has(sig.format)) {
    // Verified by magic bytes
  } else if (!sig.format && (file.type.startsWith('image/') || IMAGE_EXTENSIONS.has(ext))) {
    // Allow rare browser-supported image formats whose header wasn't recognized, with a warning
    warnings.push('Assinatura binária não reconhecida; tentando decodificar com o navegador.');
  } else {
    return {
      valid: false,
      error: new ConverCatError(
        ErrorCode.UNSUPPORTED_FILE,
        `"${file.name}" não parece ser uma imagem válida${sig.format ? ` (detectado: ${sig.format.toUpperCase()})` : ''}.`
      ),
    };
  }

  if (sig.isAnimated && (sig.format === 'gif' || sig.format === 'webp' || sig.format === 'avif')) {
    warnings.push(
      `${sig.format.toUpperCase()} animado detectado: a aba Imagens exporta apenas o primeiro quadro. Use a aba Vídeos para manter a animação.`
    );
  }

  if (file.size >= LIMITS.WARN_IMAGE_FILE_BYTES) {
    warnings.push(`Imagem grande (${formatBytes(file.size)}): o processamento pode levar alguns segundos.`);
  }

  return {
    valid: true,
    detectedFormat: sig.format || ext || 'image',
    category: 'image',
    isAnimated: sig.isAnimated,
    warnings,
  };
}

/**
 * Validate a file for video / audio / animation conversion via FFmpeg.
 * @param {File} file
 */
export async function validateMediaFile(file) {
  if (!file || typeof file.size !== 'number') {
    return { valid: false, error: new ConverCatError(ErrorCode.CORRUPT_FILE, 'Arquivo inválido.') };
  }
  if (file.size === 0) {
    return { valid: false, error: new ConverCatError(ErrorCode.CORRUPT_FILE, `"${file.name}" está vazio (0 bytes).`) };
  }
  if (file.size > LIMITS.MAX_MEDIA_FILE_BYTES) {
    return {
      valid: false,
      error: new ConverCatError(
        ErrorCode.FILE_TOO_LARGE,
        `"${file.name}" excede o limite de segurança do navegador (${formatBytes(LIMITS.MAX_MEDIA_FILE_BYTES)}).`
      ),
    };
  }

  const sig = await detectFileSignature(file);
  const ext = getExtension(file.name);
  const warnings = [];

  const isVideoSig = sig.format && VIDEO_TYPES.has(sig.format);
  const isAudioSig = sig.format && AUDIO_TYPES.has(sig.format);
  const isMediaExt = VIDEO_EXTENSIONS.has(ext) || AUDIO_EXTENSIONS.has(ext);
  const isMediaMime = /^(video|audio)\//.test(file.type) || file.type === 'image/gif' || file.type === 'image/webp';

  if (!isVideoSig && !isAudioSig) {
    if (!sig.format && (isMediaExt || isMediaMime)) {
      warnings.push('Assinatura não identificada; o FFmpeg tentará ler o formato automaticamente.');
    } else {
      return {
        valid: false,
        error: new ConverCatError(
          ErrorCode.UNSUPPORTED_FILE,
          `"${file.name}" não é um arquivo de vídeo, áudio ou animação suportado.`
        ),
      };
    }
  }

  const isAudio = isAudioSig || (!isVideoSig && (file.type.startsWith('audio/') || AUDIO_EXTENSIONS.has(ext)));

  if (file.size >= LIMITS.WARN_MEDIA_FILE_BYTES) {
    warnings.push(
      `Arquivo grande (${formatBytes(file.size)}): o processamento em WebAssembly usa bastante memória e pode demorar.`
    );
  }

  return {
    valid: true,
    detectedFormat: sig.format || ext || (isAudio ? 'audio' : 'video'),
    category: isAudio ? 'audio' : 'video',
    isAudio,
    isAnimated: sig.isAnimated,
    warnings,
  };
}

/**
 * Quick synchronous check for drag/paste pre-filtering (full magic-byte check runs right after).
 */
export function isLikelyImage(file) {
  return Boolean(file && (file.type.startsWith('image/') || IMAGE_EXTENSIONS.has(getExtension(file.name))));
}

export function isLikelyMedia(file) {
  const ext = getExtension(file?.name || '');
  return Boolean(
    file && (
      /^(video|audio)\//.test(file.type) ||
      file.type === 'image/gif' ||
      file.type === 'image/webp' ||
      VIDEO_EXTENSIONS.has(ext) ||
      AUDIO_EXTENSIONS.has(ext)
    )
  );
}

/* ---------- Serialized, memory-safe thumbnail generation ---------- */

let _thumbChain = Promise.resolve();
function enqueueThumb(fn) {
  const task = _thumbChain.then(fn).catch(() => null);
  _thumbChain = task;
  return task;
}

/**
 * Generate a lightweight thumbnail canvas (max 160px) for an image file.
 * Always closes ImageBitmaps and revokes Object URLs.
 * @param {File} file
 * @returns {Promise<HTMLCanvasElement | null>}
 */
export function createImageThumbnail(file) {
  return enqueueThumb(async () => {
    const ext = getExtension(file.name);
    const isSvg = file.type === 'image/svg+xml' || ext === 'svg';

    if (isSvg) {
      const sanitized = sanitizeSvgText(await file.text());
      const blob = new Blob([sanitized], { type: 'image/svg+xml;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      try {
        const img = new Image();
        img.decoding = 'async';
        img.src = url;
        await img.decode();
        const w = img.naturalWidth || 160;
        const h = img.naturalHeight || 160;
        const scale = Math.min(1, 160 / Math.max(w, h));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(w * scale));
        canvas.height = Math.max(1, Math.round(h * scale));
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        return canvas;
      } finally {
        URL.revokeObjectURL(url);
      }
    }

    if (typeof createImageBitmap === 'function') {
      try {
        const bitmap = await createImageBitmap(file, {
          resizeWidth: 160,
          resizeQuality: 'medium',
          imageOrientation: 'from-image',
        });
        try {
          const canvas = document.createElement('canvas');
          canvas.width = bitmap.width;
          canvas.height = bitmap.height;
          canvas.getContext('2d').drawImage(bitmap, 0, 0);
          return canvas;
        } finally {
          bitmap.close();
        }
      } catch {
        // Fall through to HTMLImageElement fallback (e.g. ICO)
      }
    }

    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.decoding = 'async';
      img.src = url;
      await img.decode();
      const w = img.naturalWidth || 160;
      const h = img.naturalHeight || 160;
      const scale = Math.min(1, 160 / Math.max(w, h));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(w * scale));
      canvas.height = Math.max(1, Math.round(h * scale));
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      return canvas;
    } finally {
      URL.revokeObjectURL(url);
    }
  });
}

/**
 * Generate a lightweight thumbnail canvas for a video or animated image file.
 * @param {File} file
 * @returns {Promise<HTMLCanvasElement | null>}
 */
export function createVideoThumbnail(file) {
  const ext = getExtension(file.name);
  if (file.type === 'image/gif' || file.type === 'image/webp' || ext === 'gif' || ext === 'webp') {
    return createImageThumbnail(file);
  }

  return enqueueThumb(
    () =>
      new Promise((resolve) => {
        const video = document.createElement('video');
        const url = URL.createObjectURL(file);
        video.muted = true;
        video.preload = 'metadata';
        video.playsInline = true;

        let settled = false;
        const finish = (canvas) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          video.removeAttribute('src');
          try {
            video.load();
          } catch {
            // Ignore cleanup errors
          }
          URL.revokeObjectURL(url);
          resolve(canvas);
        };

        const timer = setTimeout(() => finish(null), 4000);
        video.onerror = () => finish(null);
        video.onloadedmetadata = () => {
          const targetTime = Number.isFinite(video.duration) && video.duration > 0 ? Math.min(1, video.duration / 2) : 0;
          try {
            video.currentTime = targetTime;
          } catch {
            finish(null);
          }
        };
        video.onseeked = () => {
          try {
            const vw = video.videoWidth || 160;
            const vh = video.videoHeight || 90;
            const canvas = document.createElement('canvas');
            canvas.width = 160;
            canvas.height = Math.max(1, Math.round((160 * vh) / vw));
            canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
            finish(canvas);
          } catch {
            finish(null);
          }
        };

        video.src = url;
      })
  );
}
