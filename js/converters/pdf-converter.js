/**
 * Pure-JS Image-to-PDF (PDF 1.4) generator with zero external dependencies.
 * Supports A4, A3, Letter, Custom (mm), and Original image size;
 * Portrait / Landscape / Auto orientation; adjustable margins;
 * image fitting modes (contain, cover, original); quality presets;
 * progress reporting; cancellation; and memory-safe sequential page encoding.
 */

import { PDF_PAGE_SIZES } from '../core/config.js';
import { ConverCatError, ErrorCode } from '../core/errors.js';
import { clamp, yieldToMain } from '../core/utils.js';
import { decodeImageSafe } from './image-converter.js';

const MM_TO_PT = 72 / 25.4;

export const PDF_QUALITY_PRESETS = Object.freeze({
  max: { jpegQuality: 0.95, maxDim: 4200 },
  high: { jpegQuality: 0.88, maxDim: 3000 },
  med: { jpegQuality: 0.76, maxDim: 2200 },
  small: { jpegQuality: 0.62, maxDim: 1600 },
});

/**
 * Compute page dimensions (in PDF points) and image placement box.
 * Pure function shared between PDF encoding and interactive UI layout preview.
 *
 * @param {number} imgW
 * @param {number} imgH
 * @param {{
 *   size: 'a4' | 'a3' | 'letter' | 'custom' | 'fit',
 *   orientation: 'auto' | 'p' | 'l',
 *   marginMm: number,
 *   fitMode: 'contain' | 'cover' | 'original',
 *   customWidthMm?: number,
 *   customHeightMm?: number,
 * }} options
 */
export function computePageLayout(imgW, imgH, options) {
  const safeImgW = Math.max(1, imgW);
  const safeImgH = Math.max(1, imgH);
  const rawMarginPt = Math.max(0, Number(options.marginMm) || 0) * MM_TO_PT;

  let pageW;
  let pageH;

  if (options.size === 'fit') {
    // 150 DPI equivalent mapping so high-res photos produce reasonable physical page sizes
    const ptPerPx = 72 / 150;
    pageW = safeImgW * ptPerPx + 2 * rawMarginPt;
    pageH = safeImgH * ptPerPx + 2 * rawMarginPt;
  } else {
    let baseW;
    let baseH;
    if (options.size === 'custom') {
      baseW = clamp(Number(options.customWidthMm) || 210, 50, 1200) * MM_TO_PT;
      baseH = clamp(Number(options.customHeightMm) || 297, 50, 1200) * MM_TO_PT;
    } else {
      const preset = PDF_PAGE_SIZES[options.size] || PDF_PAGE_SIZES.a4;
      baseW = preset.widthPt;
      baseH = preset.heightPt;
    }

    const shortSide = Math.min(baseW, baseH);
    const longSide = Math.max(baseW, baseH);
    const isLandscape =
      options.orientation === 'l' ||
      (options.orientation === 'auto' && safeImgW > safeImgH);

    pageW = isLandscape ? longSide : shortSide;
    pageH = isLandscape ? shortSide : longSide;
  }

  // Clamp margin safely so printable area is always at least 20% of page size
  const marginPt = Math.min(rawMarginPt, pageW * 0.4, pageH * 0.4);
  const boxW = Math.max(1, pageW - 2 * marginPt);
  const boxH = Math.max(1, pageH - 2 * marginPt);

  const fitMode = options.size === 'fit' ? 'contain' : (options.fitMode || 'contain');

  let drawW;
  let drawH;
  let drawX;
  let drawY;
  let crop = null;

  if (fitMode === 'cover') {
    // Fill entire printable area, cropping source image centered so aspect ratio never distorts
    drawW = boxW;
    drawH = boxH;
    drawX = marginPt;
    drawY = marginPt;

    const srcAspect = safeImgW / safeImgH;
    const boxAspect = boxW / boxH;
    if (srcAspect > boxAspect) {
      const cropW = safeImgH * boxAspect;
      crop = { sx: (safeImgW - cropW) / 2, sy: 0, sw: cropW, sh: safeImgH };
    } else {
      const cropH = safeImgW / boxAspect;
      crop = { sx: 0, sy: (safeImgH - cropH) / 2, sw: safeImgW, sh: cropH };
    }
  } else if (fitMode === 'original') {
    // Preserve original proportions at ~150 DPI, only shrinking if wider/taller than printable area
    const naturalW = safeImgW * (72 / 150);
    const naturalH = safeImgH * (72 / 150);
    const scale = Math.min(1, boxW / naturalW, boxH / naturalH);
    drawW = naturalW * scale;
    drawH = naturalH * scale;
    drawX = (pageW - drawW) / 2;
    drawY = (pageH - drawH) / 2;
  } else {
    // 'contain': Fit completely inside printable box while preserving aspect ratio
    const scale = Math.min(boxW / safeImgW, boxH / safeImgH);
    drawW = safeImgW * scale;
    drawH = safeImgH * scale;
    drawX = (pageW - drawW) / 2;
    drawY = (pageH - drawH) / 2;
  }

  return {
    pageW,
    pageH,
    marginPt,
    drawW,
    drawH,
    drawX,
    drawY,
    crop,
  };
}

/**
 * Encode a single image into a JPEG byte array sized/cropped according to page layout.
 */
async function encodePageImageToJpeg(file, options, preset) {
  const decoded = await decodeImageSafe(file);
  const canvas = document.createElement('canvas');

  try {
    const layout = computePageLayout(decoded.width, decoded.height, options);

    const sx = layout.crop ? layout.crop.sx : 0;
    const sy = layout.crop ? layout.crop.sy : 0;
    const sw = layout.crop ? layout.crop.sw : decoded.width;
    const sh = layout.crop ? layout.crop.sh : decoded.height;

    const scale = Math.min(1, preset.maxDim / Math.max(sw, sh));
    const targetW = Math.max(1, Math.round(sw * scale));
    const targetH = Math.max(1, Math.round(sh * scale));

    canvas.width = targetW;
    canvas.height = targetH;

    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) {
      throw new ConverCatError(ErrorCode.OUT_OF_MEMORY, 'Memória insuficiente ao renderizar página do PDF.');
    }

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, targetW, targetH);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(decoded.source, sx, sy, sw, sh, 0, 0, targetW, targetH);

    const jpegBlob = await new Promise((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new ConverCatError(ErrorCode.PDF_GENERATION_FAILED))),
        'image/jpeg',
        preset.jpegQuality
      );
    });

    const bytes = new Uint8Array(await jpegBlob.arrayBuffer());
    return { bytes, width: targetW, height: targetH, layout };
  } finally {
    decoded.close();
    canvas.width = 0;
    canvas.height = 0;
  }
}

/**
 * Assemble raw JPEG page objects into a valid PDF 1.4 binary Blob.
 * Exported separately so unit tests can validate PDF structure without DOM canvas.
 *
 * @param {Array<{ bytes: Uint8Array, width: number, height: number, layout: ReturnType<typeof computePageLayout> }>} pages
 * @returns {Blob}
 */
export function assemblePdfFromJpegPages(pages) {
  if (!pages || pages.length === 0) {
    throw new ConverCatError(ErrorCode.PDF_GENERATION_FAILED, 'Nenhuma página fornecida para criar o PDF.');
  }

  const encoder = new TextEncoder();
  const parts = [];
  const offsets = [];
  let length = 0;

  const fmt = (n) => n.toFixed(2);
  const push = (chunk) => {
    const u8 = typeof chunk === 'string' ? encoder.encode(chunk) : chunk;
    parts.push(u8);
    length += u8.length;
  };
  const writeObj = (id, body) => {
    offsets[id] = length;
    push(`${id} 0 obj\n${body}\nendobj\n`);
  };

  // PDF 1.4 header + binary marker
  push(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

  writeObj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  const kids = pages.map((_, idx) => `${3 + idx * 3} 0 R`).join(' ');
  writeObj(2, `<< /Type /Pages /Count ${pages.length} /Kids [${kids}] >>`);

  for (let i = 0; i < pages.length; i += 1) {
    const page = pages[i];
    const { pageW, pageH, drawW, drawH, drawX, drawY } = page.layout;
    const pageId = 3 + i * 3;
    const contentId = pageId + 1;
    const imageId = pageId + 2;

    const contentStream = `q ${fmt(drawW)} 0 0 ${fmt(drawH)} ${fmt(drawX)} ${fmt(drawY)} cm /Im0 Do Q`;

    writeObj(
      pageId,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${fmt(pageW)} ${fmt(pageH)}] /Resources << /XObject << /Im0 ${imageId} 0 R >> >> /Contents ${contentId} 0 R >>`
    );
    writeObj(contentId, `<< /Length ${contentStream.length} >>\nstream\n${contentStream}\nendstream`);

    offsets[imageId] = length;
    push(
      `${imageId} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.bytes.length} >>\nstream\n`
    );
    push(page.bytes);
    push('\nendstream\nendobj\n');
  }

  const totalObjects = 3 + pages.length * 3;
  const xrefOffset = length;
  let xref = `xref\n0 ${totalObjects}\n0000000000 65535 f \n`;
  for (let id = 1; id < totalObjects; id += 1) {
    xref += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  }

  push(`${xref}trailer\n<< /Size ${totalObjects} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

  return new Blob(parts, { type: 'application/pdf' });
}

/**
 * Generate a multi-page PDF Blob from an ordered list of image Files.
 * @param {File[]} files
 * @param {{
 *   size: 'a4' | 'a3' | 'letter' | 'custom' | 'fit',
 *   orientation: 'auto' | 'p' | 'l',
 *   marginMm: number,
 *   fitMode: 'contain' | 'cover' | 'original',
 *   quality: 'max' | 'high' | 'med' | 'small',
 *   customWidthMm?: number,
 *   customHeightMm?: number,
 * }} options
 * @param {{ onProgress?: (p: number) => void, signal?: AbortSignal }} [hooks]
 * @returns {Promise<Blob>}
 */
export async function buildPDF(files, options, hooks = {}) {
  if (!files || files.length === 0) {
    throw new ConverCatError(ErrorCode.PDF_GENERATION_FAILED, 'Adicione pelo menos uma imagem para gerar o PDF.');
  }

  const preset = PDF_QUALITY_PRESETS[options.quality] || PDF_QUALITY_PRESETS.high;
  const encodedPages = [];

  for (let i = 0; i < files.length; i += 1) {
    if (hooks.signal?.aborted) {
      throw new ConverCatError(ErrorCode.CANCELLED);
    }

    try {
      const page = await encodePageImageToJpeg(files[i], options, preset);
      encodedPages.push(page);
    } catch (err) {
      if (err instanceof ConverCatError && err.code === ErrorCode.CANCELLED) throw err;
      throw new ConverCatError(
        ErrorCode.PDF_GENERATION_FAILED,
        `Erro ao processar a página ${i + 1} (${files[i].name}): ${err.message || err}`,
        { cause: err }
      );
    }

    hooks.onProgress?.((i + 1) / files.length);

    // Yield to browser event loop between pages to keep UI responsive on large batches
    if (i < files.length - 1) {
      await yieldToMain();
    }
  }

  return assemblePdfFromJpegPages(encodedPages);
}
