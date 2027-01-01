/**
 * Pure utility functions shared across ConverCat modules.
 */

let _counter = 0;

export function uid() {
  _counter += 1;
  return _counter;
}

/**
 * Format a byte count into a human-readable string.
 * @param {number} bytes
 * @returns {string}
 */
export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unitIndex = -1;
  do {
    value /= 1024;
    unitIndex += 1;
  } while (value >= 1024 && unitIndex < units.length - 1);
  return `${value.toFixed(value < 10 ? 2 : 1)} ${units[unitIndex]}`;
}

export function getBaseName(filename) {
  const safe = String(filename || '').replace(/^.*[\\/]/, '');
  const stripped = safe.replace(/\.[^.]+$/, '');
  return stripped || 'arquivo';
}

export function getExtension(filename) {
  const match = String(filename || '').match(/\.([^.\\/]+)$/);
  return match ? match[1].toLowerCase() : '';
}

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;

/**
 * Sanitize a filename so it is safe for OS downloads and ZIP entries.
 * Strips directory traversal, control chars, illegal Windows/POSIX characters, and reserved names.
 * @param {string} name
 * @param {string} [fallback]
 * @returns {string}
 */
export function sanitizeFilename(name, fallback = 'arquivo') {
  let clean = String(name || '')
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[\\/]+/g, '_')
    .replace(/\.\.+/g, '.')
    .replace(/[<>:"|?*]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim();

  clean = clean.replace(/^[.\s]+|[.\s]+$/g, '');

  if (!clean) clean = fallback;

  if (WINDOWS_RESERVED.test(clean)) {
    clean = `_${clean}`;
  }

  // Keep extension intact when truncating long filenames
  const maxLen = 120;
  if (clean.length > maxLen) {
    const ext = getExtension(clean);
    if (ext && ext.length <= 10) {
      const base = clean.slice(0, maxLen - ext.length - 1).replace(/[.\s]+$/, '');
      clean = `${base || fallback}.${ext}`;
    } else {
      clean = clean.slice(0, maxLen).replace(/[.\s]+$/, '') || fallback;
    }
  }

  return clean;
}

/**
 * Generate a collision-free filename within a Set of already-used names.
 * @param {string} filename
 * @param {Set<string>} usedSet
 * @returns {string}
 */
export function createUniqueName(filename, usedSet) {
  const safe = sanitizeFilename(filename);
  const key = safe.toLowerCase();
  if (!usedSet.has(key)) {
    usedSet.add(key);
    return safe;
  }

  const match = safe.match(/^(.*?)(\.[^.]*)?$/);
  const base = match?.[1] || 'arquivo';
  const ext = match?.[2] || '';

  let index = 2;
  let candidate;
  do {
    candidate = `${base} (${index})${ext}`;
    index += 1;
  } while (usedSet.has(candidate.toLowerCase()));

  usedSet.add(candidate.toLowerCase());
  return candidate;
}

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function escapeHtml(str) {
  return String(str ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[ch]);
}

export function yieldToMain() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export function fileFingerprint(file) {
  return `${file.name}::${file.size}::${file.lastModified || 0}`;
}

export function formatTimestampForFilename(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}`;
}

/**
 * Throttle a high-frequency callback (like pointermove) to once per animation frame.
 * @param {Function} fn
 */
export function rafThrottle(fn) {
  let rafId = 0;
  let lastArgs = null;
  return (...args) => {
    lastArgs = args;
    if (rafId) return;
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      fn(...lastArgs);
    });
  };
}
