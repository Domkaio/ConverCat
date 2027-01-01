/**
 * Safe file downloads and pure-JS ZIP archive creation (STORE method + CRC32).
 */

import { ConverCatError, ErrorCode } from '../core/errors.js';
import { createUniqueName, sanitizeFilename, yieldToMain } from '../core/utils.js';

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Trigger a browser download for a Blob with a sanitized filename.
 * Automatically revokes the temporary Object URL.
 * @param {Blob} blob
 * @param {string} filename
 */
export function downloadBlob(blob, filename) {
  if (!blob) {
    throw new ConverCatError(ErrorCode.DOWNLOAD_FAILED, 'Nenhum arquivo disponível para download.');
  }
  const safeName = sanitizeFilename(filename, 'convercat-arquivo');
  let url = '';
  try {
    url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = safeName;
    link.rel = 'noopener';
    link.style.display = 'none';
    document.body.append(link);
    link.click();
    setTimeout(() => {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore
      }
      link.remove();
    }, 8000);
  } catch (err) {
    if (url) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore
      }
    }
    throw new ConverCatError(
      ErrorCode.DOWNLOAD_FAILED,
      'Não foi possível iniciar o download do arquivo.',
      { cause: err }
    );
  }
}

/**
 * Build a standards-compliant ZIP archive (STORE / method 0 — fast because media files are already compressed).
 * Sanitizes and deduplicates entry filenames to prevent path traversal or archive collisions.
 * @param {Array<{ blob: Blob, name: string }>} entries
 * @param {(progress: number) => void} [onProgress]
 * @returns {Promise<Blob>}
 */
export async function createZipBlob(entries, onProgress) {
  if (!entries || entries.length === 0) {
    throw new ConverCatError(ErrorCode.DOWNLOAD_FAILED, 'Nenhum arquivo disponível para compactar em ZIP.');
  }

  const encoder = new TextEncoder();
  const localParts = [];
  const centralDir = [];
  const usedNames = new Set();

  const now = new Date();
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const dosDate =
    (Math.max(0, now.getFullYear() - 1980) << 9) |
    ((now.getMonth() + 1) << 5) |
    now.getDate();

  let offset = 0;

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    const safeName = createUniqueName(sanitizeFilename(entry.name), usedNames);
    const nameBytes = encoder.encode(safeName);
    const data = new Uint8Array(await entry.blob.arrayBuffer());
    const checksum = crc32(data);

    // Local file header (30 bytes)
    const localHeader = new DataView(new ArrayBuffer(30));
    localHeader.setUint32(0, 0x04034b50, true);
    localHeader.setUint16(4, 20, true); // Version needed
    localHeader.setUint16(6, 0x0800, true); // UTF-8 filename flag
    localHeader.setUint16(8, 0, true); // Compression: STORE
    localHeader.setUint16(10, dosTime, true);
    localHeader.setUint16(12, dosDate, true);
    localHeader.setUint32(14, checksum, true);
    localHeader.setUint32(18, data.length, true);
    localHeader.setUint32(22, data.length, true);
    localHeader.setUint16(26, nameBytes.length, true);
    localHeader.setUint16(28, 0, true);

    localParts.push(localHeader.buffer, nameBytes, data);

    // Central directory header (46 bytes)
    const centralHeader = new DataView(new ArrayBuffer(46));
    centralHeader.setUint32(0, 0x02014b50, true);
    centralHeader.setUint16(4, 20, true);
    centralHeader.setUint16(6, 20, true);
    centralHeader.setUint16(8, 0x0800, true);
    centralHeader.setUint16(10, 0, true);
    centralHeader.setUint16(12, dosTime, true);
    centralHeader.setUint16(14, dosDate, true);
    centralHeader.setUint32(16, checksum, true);
    centralHeader.setUint32(20, data.length, true);
    centralHeader.setUint32(24, data.length, true);
    centralHeader.setUint16(28, nameBytes.length, true);
    centralHeader.setUint16(30, 0, true);
    centralHeader.setUint16(32, 0, true);
    centralHeader.setUint16(34, 0, true);
    centralHeader.setUint16(36, 0, true);
    centralHeader.setUint32(38, 0, true);
    centralHeader.setUint32(42, offset, true);

    centralDir.push(centralHeader.buffer, nameBytes);
    offset += 30 + nameBytes.length + data.length;

    onProgress?.((i + 1) / entries.length);
    if (i < entries.length - 1) {
      await yieldToMain();
    }
  }

  const centralSize = centralDir.reduce((sum, part) => sum + part.byteLength, 0);
  const endRecord = new DataView(new ArrayBuffer(22));
  endRecord.setUint32(0, 0x06054b50, true);
  endRecord.setUint16(4, 0, true);
  endRecord.setUint16(6, 0, true);
  endRecord.setUint16(8, entries.length, true);
  endRecord.setUint16(10, entries.length, true);
  endRecord.setUint32(12, centralSize, true);
  endRecord.setUint32(16, offset, true);
  endRecord.setUint16(20, 0, true);

  return new Blob([...localParts, ...centralDir, endRecord.buffer], {
    type: 'application/zip',
  });
}
