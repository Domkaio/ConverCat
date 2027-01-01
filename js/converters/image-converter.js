/**
 * Client-side image conversion pipeline.
 * Supports PNG, JPG, WEBP, AVIF (when browser-supported), BMP (24-bit), and ICO (PNG-in-ICO).
 * Handles EXIF orientation, safe SVG sanitization, transparency preservation/flattening,
 * safe dimension limits, and strict ImageBitmap/canvas resource cleanup.
 */

import { IMAGE_FORMATS, LIMITS } from '../core/config.js';
import { ConverCatError, ErrorCode } from '../core/errors.js';
import { getBaseName, getExtension, sanitizeFilename } from '../core/utils.js';
import { sanitizeSvgText } from '../services/file-service.js';

function canvasToBlob(canvas, mime, quality) {
  return new Promise((resolve, reject) => {
    try {
      canvas.toBlob(
        (blob) => {
          if (blob) resolve(blob);
          else reject(new ConverCatError(ErrorCode.BROWSER_UNSUPPORTED, 'O navegador não conseguiu codificar esta imagem.'));
        },
        mime,
        quality
      );
    } catch (err) {
      reject(new ConverCatError(ErrorCode.BROWSER_UNSUPPORTED, 'Falha ao exportar a imagem no canvas.', { cause: err }));
    }
  });
}

/**
 * Probe which output formats the current browser can encode natively.
 * @returns {Promise<Record<string, boolean>>}
 */
export async function detectImageFormatSupport() {
  const support = {
    png: true,
    jpg: true,
    webp: false,
    avif: false,
    bmp: true,
    ico: true,
  };

  if (typeof document === 'undefined') return support;

  const probe = (mime) =>
    new Promise((resolve) => {
      const canvas = document.createElement('canvas');
      canvas.width = 2;
      canvas.height = 2;
      try {
        canvas.toBlob(
          (blob) => {
            canvas.width = 0;
            canvas.height = 0;
            resolve(Boolean(blob && blob.type === mime));
          },
          mime,
          0.5
        );
      } catch {
        canvas.width = 0;
        canvas.height = 0;
        resolve(false);
      }
    });

  const [webp, avif] = await Promise.all([probe('image/webp'), probe('image/avif')]);
  support.webp = webp;
  support.avif = avif;
  return support;
}

/**
 * Decode an image File safely with EXIF orientation and SVG sanitization.
 * Caller MUST invoke returned `close()` in a finally block.
 * @param {File} file
 * @returns {Promise<{ source: CanvasImageSource, width: number, height: number, close: () => void }>}
 */
export async function decodeImageSafe(file) {
  const ext = getExtension(file.name);
  const isSvg = file.type === 'image/svg+xml' || ext === 'svg';

  if (isSvg) {
    const rawSvg = await file.text();
    const cleanSvg = sanitizeSvgText(rawSvg);
    const svgBlob = new Blob([cleanSvg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(svgBlob);
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    try {
      await img.decode();
    } catch (err) {
      URL.revokeObjectURL(url);
      throw new ConverCatError(ErrorCode.CORRUPT_FILE, 'Não foi possível renderizar o arquivo SVG.', { cause: err });
    }
    const width = img.naturalWidth || 1024;
    const height = img.naturalHeight || 1024;
    return {
      source: img,
      width,
      height,
      close: () => URL.revokeObjectURL(url),
    };
  }

  // Prefer createImageBitmap with EXIF orientation respected
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        close: () => bitmap.close(),
      };
    } catch {
      // Fallback to HTMLImageElement (needed for some ICO / older browser combinations)
    }
  }

  const url = URL.createObjectURL(file);
  const img = new Image();
  img.decoding = 'async';
  img.src = url;
  try {
    await img.decode();
  } catch (err) {
    URL.revokeObjectURL(url);
    throw new ConverCatError(
      ErrorCode.BROWSER_UNSUPPORTED,
      'Este navegador não conseguiu decodificar a imagem (ex.: HEIC só é nativo no Safari ou o arquivo está corrompido).',
      { cause: err }
    );
  }

  const width = img.naturalWidth || 0;
  const height = img.naturalHeight || 0;
  if (!width || !height) {
    URL.revokeObjectURL(url);
    throw new ConverCatError(ErrorCode.CORRUPT_FILE, 'A imagem não possui dimensões válidas.');
  }

  return {
    source: img,
    width,
    height,
    close: () => URL.revokeObjectURL(url),
  };
}

/**
 * Encode RGBA ImageData into an uncompressed 24-bit BGR Windows BMP Blob.
 * @param {{ data: Uint8ClampedArray, width: number, height: number }} imageData
 * @returns {Blob}
 */
export function encodeBMP({ data, width, height }) {
  const rowStride = (width * 3 + 3) & ~3;
  const pixelArraySize = rowStride * height;
  const fileSize = 54 + pixelArraySize;
  const buffer = new ArrayBuffer(fileSize);
  const view = new DataView(buffer);
  const out = new Uint8Array(buffer);

  // BITMAPFILEHEADER
  out[0] = 0x42; // 'B'
  out[1] = 0x4d; // 'M'
  view.setUint32(2, fileSize, true);
  view.setUint32(10, 54, true);

  // BITMAPINFOHEADER
  view.setUint32(14, 40, true);
  view.setInt32(18, width, true);
  view.setInt32(22, height, true);
  view.setUint16(26, 1, true); // Color planes
  view.setUint16(28, 24, true); // Bits per pixel (24-bit RGB)
  view.setUint32(34, pixelArraySize, true);
  view.setInt32(38, 2835, true); // 72 DPI X
  view.setInt32(42, 2835, true); // 72 DPI Y

  for (let y = 0; y < height; y += 1) {
    let dest = 54 + (height - 1 - y) * rowStride;
    let src = y * width * 4;
    for (let x = 0; x < width; x += 1, src += 4) {
      out[dest] = data[src + 2]; // B
      out[dest + 1] = data[src + 1]; // G
      out[dest + 2] = data[src]; // R
      dest += 3;
    }
  }

  return new Blob([buffer], { type: 'image/bmp' });
}

/**
 * Wrap a PNG Blob (<= 256×256) into a valid ICO container.
 * @param {Blob} pngBlob
 * @param {number} width
 * @param {number} height
 * @returns {Promise<Blob>}
 */
export async function encodeICO(pngBlob, width, height) {
  const pngBytes = new Uint8Array(await pngBlob.arrayBuffer());
  const icoBytes = new Uint8Array(22 + pngBytes.length);
  const view = new DataView(icoBytes.buffer);

  // ICONDIR
  view.setUint16(0, 0, true); // Reserved
  view.setUint16(2, 1, true); // Type: 1 = ICO
  view.setUint16(4, 1, true); // Image count: 1

  // ICONDIRENTRY
  icoBytes[6] = width >= 256 ? 0 : width;
  icoBytes[7] = height >= 256 ? 0 : height;
  icoBytes[8] = 0; // Color palette
  icoBytes[9] = 0; // Reserved
  view.setUint16(10, 1, true); // Color planes
  view.setUint16(12, 32, true); // Bits per pixel
  view.setUint32(14, pngBytes.length, true); // Image data size
  view.setUint32(18, 22, true); // Offset to image data

  icoBytes.set(pngBytes, 22);
  return new Blob([icoBytes], { type: 'image/x-icon' });
}

/**
 * Compute target dimensions while preserving aspect ratio and enforcing safe canvas limits.
 */
export function computeSafeImageDimensions(srcWidth, srcHeight, format, maxWidth = 0) {
  let w = Math.max(1, Math.round(srcWidth));
  let h = Math.max(1, Math.round(srcHeight));
  let downscaledForSafety = false;

  if (maxWidth > 0 && w > maxWidth) {
    h = Math.max(1, Math.round((h * maxWidth) / w));
    w = maxWidth;
  }

  if (format === 'ico') {
    const scale = Math.min(1, 256 / Math.max(w, h));
    w = Math.max(1, Math.round(w * scale));
    h = Math.max(1, Math.round(h * scale));
  }

  // Enforce safe single-axis and total pixel caps to avoid browser canvas crash
  if (w > LIMITS.MAX_IMAGE_DIMENSION || h > LIMITS.MAX_IMAGE_DIMENSION) {
    const axisScale = LIMITS.MAX_IMAGE_DIMENSION / Math.max(w, h);
    w = Math.max(1, Math.round(w * axisScale));
    h = Math.max(1, Math.round(h * axisScale));
    downscaledForSafety = true;
  }

  if (w * h > LIMITS.MAX_IMAGE_PIXELS) {
    const pixelScale = Math.sqrt(LIMITS.MAX_IMAGE_PIXELS / (w * h));
    w = Math.max(1, Math.round(w * pixelScale));
    h = Math.max(1, Math.round(h * pixelScale));
    downscaledForSafety = true;
  }

  return { width: w, height: h, downscaledForSafety };
}

/**
 * Convert an image file into the target format.
 * @param {File} file
 * @param {{ format: string, quality: number, maxWidth: number, background: string }} options
 * @param {AbortSignal} [signal]
 */
export async function convertImage(file, options, signal) {
  const formatMeta = IMAGE_FORMATS[options.format];
  if (!formatMeta) {
    throw new ConverCatError(ErrorCode.UNSUPPORTED_FILE, `Formato de saída desconhecido: ${options.format}`);
  }

  if (signal?.aborted) {
    throw new ConverCatError(ErrorCode.CANCELLED);
  }

  const decoded = await decodeImageSafe(file);
  const canvas = document.createElement('canvas');

  try {
    if (signal?.aborted) {
      throw new ConverCatError(ErrorCode.CANCELLED);
    }

    const { width, height, downscaledForSafety } = computeSafeImageDimensions(
      decoded.width,
      decoded.height,
      formatMeta.id,
      options.maxWidth || 0
    );

    const flattenAlpha = !formatMeta.supportsAlpha;
    canvas.width = width;
    canvas.height = height;

    const ctx = canvas.getContext('2d', {
      alpha: !flattenAlpha,
      willReadFrequently: formatMeta.id === 'bmp',
    });

    if (!ctx) {
      throw new ConverCatError(ErrorCode.OUT_OF_MEMORY, 'Não foi possível alocar contexto 2D para converter a imagem.');
    }

    ctx.imageSmoothingEnabled = true;
    if (width !== decoded.width || height !== decoded.height) {
      ctx.imageSmoothingQuality = 'high';
    }

    if (flattenAlpha) {
      ctx.fillStyle = options.background || '#ffffff';
      ctx.fillRect(0, 0, width, height);
    }

    ctx.drawImage(decoded.source, 0, 0, width, height);

    if (signal?.aborted) {
      throw new ConverCatError(ErrorCode.CANCELLED);
    }

    let blob;
    if (formatMeta.id === 'bmp') {
      const imageData = ctx.getImageData(0, 0, width, height);
      blob = encodeBMP(imageData);
    } else if (formatMeta.id === 'ico') {
      const pngBlob = await canvasToBlob(canvas, 'image/png');
      blob = await encodeICO(pngBlob, width, height);
    } else {
      const quality = formatMeta.lossy ? options.quality : undefined;
      blob = await canvasToBlob(canvas, formatMeta.mime, quality);
      if (blob.type !== formatMeta.mime) {
        throw new ConverCatError(
          ErrorCode.BROWSER_UNSUPPORTED,
          `Seu navegador não suporta codificação para ${formatMeta.label}.`
        );
      }
    }

    const outName = sanitizeFilename(`${getBaseName(file.name)}.${formatMeta.ext}`);

    return {
      blob,
      name: outName,
      meta: {
        width,
        height,
        originalWidth: decoded.width,
        originalHeight: decoded.height,
        downscaledForSafety,
      },
    };
  } finally {
    decoded.close();
    canvas.width = 0;
    canvas.height = 0;
  }
}
