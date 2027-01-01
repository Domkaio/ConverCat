/**
 * Reusable, XSS-safe DOM UI components (constructs elements with textContent,
 * never interpolates untrusted filenames into innerHTML).
 */

import { formatBytes } from '../core/utils.js';
import { computePageLayout } from '../converters/pdf-converter.js';

/**
 * Bind click, keyboard, drag-and-drop, and file-input events to a dropzone.
 * @param {HTMLElement} root
 * @param {(files: File[]) => void} onFiles
 */
export function bindDropzone(root, onFiles) {
  const input = root.querySelector('input[type="file"]');
  if (!input) return;

  const emit = (fileList) => {
    const files = [...(fileList || [])];
    if (files.length > 0) onFiles(files);
  };

  root.addEventListener('click', () => input.click());
  root.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      input.click();
    }
  });

  input.addEventListener('change', () => {
    emit(input.files);
    input.value = '';
  });

  let dragDepth = 0;
  root.addEventListener('dragenter', (e) => {
    e.preventDefault();
    dragDepth += 1;
    root.classList.add('over');
  });
  root.addEventListener('dragover', (e) => {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  });
  root.addEventListener('dragleave', (e) => {
    e.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) root.classList.remove('over');
  });
  root.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    root.classList.remove('over');
    emit(e.dataTransfer?.files);
  });
}

/**
 * Bind accessible radio-group behavior to a format chip container.
 * @param {HTMLElement} root
 * @param {(value: string) => void} onChange
 */
export function bindFormatChips(root, onChange) {
  const buttons = () => [...root.querySelectorAll('button[data-v]')];

  const select = (value, silent = false) => {
    const target = buttons().find((b) => b.dataset.v === value && !b.disabled);
    if (!target) return;
    for (const b of buttons()) {
      const on = b === target;
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', String(on));
    }
    if (!silent) onChange?.(target.dataset.v);
  };

  root.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-v]');
    if (!btn || btn.disabled) return;
    select(btn.dataset.v);
  });

  return {
    getValue: () => root.querySelector('button.on')?.dataset.v || '',
    setValue: select,
    setDisabled: (value, disabled, reason = '') => {
      const btn = root.querySelector(`button[data-v="${value}"]`);
      if (!btn) return;
      btn.disabled = disabled;
      if (reason) btn.title = reason;
      if (disabled && btn.classList.contains('on')) {
        const fallback = buttons().find((b) => !b.disabled);
        if (fallback) select(fallback.dataset.v);
      }
    },
  };
}

/**
 * Create a safe, accessible file queue card DOM element.
 * @param {any} item
 * @param {{
 *   icon: string,
 *   targetFormatLabel: string,
 *   onDownload: () => void,
 *   onCancel: () => void,
 *   onRemove: () => void,
 *   onSendToVideo?: () => void,
 * }} handlers
 */
export function createFileCard(item, handlers) {
  const li = document.createElement('li');
  li.className = 'item idle';
  li.dataset.itemId = String(item.id);

  const thumb = document.createElement('div');
  thumb.className = 'thumb';
  thumb.setAttribute('aria-hidden', 'true');
  thumb.textContent = handlers.icon;

  const meta = document.createElement('div');
  meta.className = 'meta';

  const nameRow = document.createElement('div');
  nameRow.className = 'name-row';

  const nameEl = document.createElement('div');
  nameEl.className = 'name';
  nameEl.textContent = item.file.name;
  nameEl.title = item.file.name;

  const typeTag = document.createElement('span');
  typeTag.className = 'type-tag';
  typeTag.textContent = (item.validation?.detectedFormat || 'arq').toUpperCase();

  nameRow.append(nameEl, typeTag);

  if (item.validation?.isAnimated && item.validation?.category === 'image') {
    const animTag = document.createElement('span');
    animTag.className = 'type-tag anim';
    animTag.textContent = 'ANIMADO';
    nameRow.append(animTag);
  }

  const sub = document.createElement('div');
  sub.className = 'sub';

  const sizeSpan = document.createElement('span');
  sizeSpan.textContent = formatBytes(item.file.size);

  const targetFmt = document.createElement('span');
  targetFmt.className = 'target-fmt';
  targetFmt.textContent = `→ ${handlers.targetFormatLabel}`;

  const outInfo = document.createElement('span');
  outInfo.className = 'outinfo';
  const outSize = document.createElement('b');
  outSize.className = 'osz';
  const saveSpan = document.createElement('span');
  saveSpan.className = 'save';
  outInfo.append('· ', outSize, ' ', saveSpan);

  sub.append(sizeSpan, targetFmt, outInfo);
  meta.append(nameRow, sub);

  // Explicit warnings (e.g. animated GIF/WEBP in static image tab or large files)
  if (item.validation?.warnings?.length > 0) {
    for (const warning of item.validation.warnings) {
      const warnBox = document.createElement('div');
      warnBox.className = 'warn-banner';
      const warnText = document.createElement('span');
      warnText.textContent = `⚠ ${warning}`;
      warnBox.append(warnText);

      if (handlers.onSendToVideo && item.validation.isAnimated) {
        const sendBtn = document.createElement('button');
        sendBtn.type = 'button';
        sendBtn.textContent = 'Enviar para Vídeos 🎬';
        sendBtn.addEventListener('click', handlers.onSendToVideo);
        warnBox.append(sendBtn);
      }
      meta.append(warnBox);
    }
  }

  const errMsg = document.createElement('div');
  errMsg.className = 'errmsg';
  errMsg.setAttribute('role', 'alert');

  const bar = document.createElement('div');
  bar.className = 'bar';
  bar.setAttribute('role', 'progressbar');
  bar.setAttribute('aria-valuemin', '0');
  bar.setAttribute('aria-valuemax', '100');
  bar.setAttribute('aria-valuenow', '0');
  bar.setAttribute('aria-label', `Progresso de ${item.file.name}`);
  const barFill = document.createElement('i');
  bar.append(barFill);

  meta.append(errMsg, bar);

  const act = document.createElement('div');
  act.className = 'act';

  const statusPill = document.createElement('span');
  statusPill.className = 'st';
  statusPill.textContent = item.statusLabel || 'Pronto';

  const dlBtn = document.createElement('button');
  dlBtn.type = 'button';
  dlBtn.className = 'ic dl';
  dlBtn.title = `Baixar ${item.file.name}`;
  dlBtn.setAttribute('aria-label', `Baixar arquivo convertido de ${item.file.name}`);
  dlBtn.textContent = '⬇️';
  dlBtn.addEventListener('click', handlers.onDownload);

  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'ic cancel-item';
  cancelBtn.title = `Cancelar ${item.file.name}`;
  cancelBtn.setAttribute('aria-label', `Cancelar conversão de ${item.file.name}`);
  cancelBtn.textContent = '⏹';
  cancelBtn.addEventListener('click', handlers.onCancel);

  const rmBtn = document.createElement('button');
  rmBtn.type = 'button';
  rmBtn.className = 'ic rm';
  rmBtn.title = `Remover ${item.file.name}`;
  rmBtn.setAttribute('aria-label', `Remover ${item.file.name} da fila`);
  rmBtn.textContent = '✕';
  rmBtn.addEventListener('click', handlers.onRemove);

  act.append(statusPill, dlBtn, cancelBtn, rmBtn);
  li.append(thumb, meta, act);

  item.refs = { li, thumb, targetFmt, outSize, saveSpan, errMsg, bar, barFill, statusPill };
  return li;
}

/**
 * Sync a file card's DOM state with its queue item.
 * @param {any} item
 * @param {string} targetFormatLabel
 */
export function syncFileCard(item, targetFormatLabel) {
  const refs = item.refs;
  if (!refs) return;

  refs.li.className = `item ${item.status}`;
  refs.statusPill.textContent = item.statusLabel || 'Pronto';
  refs.targetFmt.textContent = `→ ${targetFormatLabel}`;

  const pct = Math.round((item.progress || 0) * 100);
  refs.barFill.style.width = `${pct}%`;
  refs.bar.setAttribute('aria-valuenow', String(pct));

  if (item.status === 'done' && item.output) {
    refs.outSize.textContent = formatBytes(item.output.size);
    const ratio = item.file.size > 0 ? item.output.size / item.file.size : 1;
    const diffPct = Math.abs(Math.round((1 - ratio) * 100));
    refs.saveSpan.textContent = `${ratio <= 1 ? '−' : '+'}${diffPct}%`;
    refs.saveSpan.className = `save ${ratio <= 1 ? 'good' : 'bad'}`;
    refs.errMsg.textContent = '';
  } else if (item.status === 'error' && item.error) {
    refs.errMsg.textContent = `⚠ ${item.error.userMessage || item.error.message || 'Erro desconhecido'}`;
  } else {
    refs.errMsg.textContent = '';
  }
}

/**
 * Render a miniature PDF page layout preview box showing page aspect, margin, and image fit.
 * @param {HTMLElement} container
 * @param {{ width: number, height: number, thumbCanvas?: HTMLCanvasElement | null }} sampleImage
 * @param {any} pdfOptions
 * @param {number} maxBoxPx
 */
export function renderPdfSheetPreview(container, sampleImage, pdfOptions, maxBoxPx = 110) {
  container.textContent = '';
  const layout = computePageLayout(sampleImage.width || 1200, sampleImage.height || 800, pdfOptions);
  const scale = maxBoxPx / Math.max(layout.pageW, layout.pageH);

  const sheet = document.createElement('div');
  sheet.className = 'pdf-sheet';
  sheet.style.width = `${Math.max(24, Math.round(layout.pageW * scale))}px`;
  sheet.style.height = `${Math.max(24, Math.round(layout.pageH * scale))}px`;

  if (layout.marginPt > 0) {
    const marginBox = document.createElement('div');
    marginBox.className = 'pdf-sheet-margin';
    const mPx = layout.marginPt * scale;
    marginBox.style.left = `${mPx}px`;
    marginBox.style.top = `${mPx}px`;
    marginBox.style.right = `${mPx}px`;
    marginBox.style.bottom = `${mPx}px`;
    sheet.append(marginBox);
  }

  const imgBox = document.createElement('div');
  imgBox.className = 'pdf-sheet-img';
  imgBox.style.left = `${layout.drawX * scale}px`;
  imgBox.style.top = `${(layout.pageH - layout.drawY - layout.drawH) * scale}px`;
  imgBox.style.width = `${Math.max(4, layout.drawW * scale)}px`;
  imgBox.style.height = `${Math.max(4, layout.drawH * scale)}px`;

  if (sampleImage.thumbCanvas) {
    const clone = document.createElement('canvas');
    clone.width = sampleImage.thumbCanvas.width;
    clone.height = sampleImage.thumbCanvas.height;
    clone.getContext('2d').drawImage(sampleImage.thumbCanvas, 0, 0);
    imgBox.append(clone);
  }

  sheet.append(imgBox);
  container.append(sheet);
}

/**
 * Smoothly animate a numeric counter element.
 */
export function animateCounter(el, targetValue) {
  if (!el) return;
  const startValue = Number(el.textContent.replace(/\D+/g, '')) || 0;
  if (startValue === targetValue) {
    el.textContent = String(targetValue);
    return;
  }
  const startTime = performance.now();
  const duration = 500;
  const step = (now) => {
    const progress = Math.min(1, (now - startTime) / duration);
    const eased = 1 - Math.pow(1 - progress, 3);
    el.textContent = String(Math.round(startValue + (targetValue - startValue) * eased));
    if (progress < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
