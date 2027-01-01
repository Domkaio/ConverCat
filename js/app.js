/**
 * ConverCat Application Entrypoint (ES Module).
 * Coordinates state, queues, converters, mascot, tabs, PWA registration, and global shortcuts.
 */

import { IMAGE_FORMATS, LIMITS, MEDIA_FORMATS } from './core/config.js';
import { ErrorCode, logError } from './core/errors.js';
import { events } from './core/events.js';
import { ConversionQueue, ItemStatus } from './core/queue.js';
import { appState, recordConversionStats, updatePreferences } from './core/state.js';
import { formatBytes, formatTimestampForFilename, sanitizeFilename, uid } from './core/utils.js';

import { convertImage, detectImageFormatSupport } from './converters/image-converter.js';
import { buildPDF } from './converters/pdf-converter.js';
import { convertMedia } from './converters/video-converter.js';

import { createZipBlob, downloadBlob } from './services/download-service.js';
import { ffmpegService } from './services/ffmpeg-service.js';
import {
  createImageThumbnail,
  createVideoThumbnail,
  detectFileSignature,
  isLikelyImage,
  isLikelyMedia,
  sanitizeSvgText,
  validateImageFile,
  validateMediaFile,
} from './services/file-service.js';

import {
  animateCounter,
  bindDropzone,
  bindFormatChips,
  createFileCard,
  renderPdfSheetPreview,
  syncFileCard,
} from './ui/components.js';
import { MascotController, MascotMood } from './ui/mascot.js';
import { announce, notify } from './ui/notifications.js';
import { initTabs } from './ui/tabs.js';
import { initVisualEffects, launchConfetti } from './ui/theme.js';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

/* ---------- Initialize Visuals, Stats, Mascot & Tabs ---------- */

initVisualEffects();
const mascot = new MascotController();

const stFilesEl = $('#stFiles');
const stSavedEl = $('#stSaved');

function renderStats(stats) {
  animateCounter(stFilesEl, stats.files);
  if (stSavedEl) stSavedEl.textContent = formatBytes(stats.savedBytes);
}
renderStats(appState.stats);
events.on('stats:updated', renderStats);

const tabMessages = {
  image: 'Imagens: PNG, JPG, WEBP, AVIF, BMP e ICO 🖼️',
  video: 'Vídeos, áudios e animações direto no aparelho 🎬',
  pdf: 'Monte e reordene seu PDF personalizado 📄',
};

const { openTab } = initTabs((tabId) => {
  mascot.setMood(MascotMood.IDLE, tabMessages[tabId] || '', 2600);
});

/* ---------- Engine Status Indicator ---------- */

const ffmpegStatusEl = $('#ffmpegStatus');
const ffmpegStatusTextEl = $('#ffmpegStatusText');

events.on('ffmpeg:status', ({ status, detail }) => {
  if (!ffmpegStatusEl || !ffmpegStatusTextEl) return;
  ffmpegStatusEl.dataset.status = status;
  ffmpegStatusTextEl.textContent =
    detail ||
    {
      idle: 'Motor FFmpeg: sob demanda (carrega ao converter)',
      loading: 'Motor FFmpeg: carregando…',
      ready: 'Motor FFmpeg: pronto (em memória/cache)',
      error: 'Motor FFmpeg: erro ao iniciar',
    }[status];
});

/* ---------- Reusable Conversion Panel Factory ---------- */

function createConversionPanel(cfg) {
  const root = $(cfg.rootSelector);
  const listEl = $('.list', root);
  const sumEl = $('.sum', root);
  const goBtn = $('.go', root);
  const zipBtn = $('.zip', root);
  const clearBtn = $('.clear', root);

  const queue = new ConversionQueue({
    getConcurrency: cfg.getConcurrency,
    processItem: (item, ctx) => cfg.convert(item, cfg.getOptions(), ctx),
    onCancelAll: cfg.onCancelAll,
    onItemChange: (item) => {
      syncFileCard(item, cfg.getTargetFormatLabel());
      if (item.status === ItemStatus.DONE && item.output) {
        recordConversionStats(item.file.size, item.output.size);
      }
      refreshSummary();
    },
    onQueueChange: () => {
      refreshSummary();
    },
  });

  function refreshSummary() {
    const items = queue.items;
    root.classList.toggle('has-files', items.length > 0);
    const totalBytes = items.reduce((acc, it) => acc + it.file.size, 0);
    sumEl.textContent = items.length
      ? `${items.length} arquivo${items.length > 1 ? 's' : ''} · ${formatBytes(totalBytes)}`
      : '';

    const doneCount = items.filter((it) => it.status === ItemStatus.DONE && it.output).length;
    zipBtn.hidden = doneCount < 2;
    const countBold = $('b', zipBtn);
    if (countBold) countBold.textContent = String(doneCount);
  }

  function updateTargetLabels() {
    const label = cfg.getTargetFormatLabel();
    for (const item of queue.items) {
      syncFileCard(item, label);
    }
  }

  async function addFiles(rawFiles) {
    const validEntries = [];
    const rejectedMessages = [];

    for (const file of rawFiles) {
      const validation = await cfg.validate(file);
      if (!validation.valid) {
        rejectedMessages.push(validation.error.userMessage);
        continue;
      }
      validEntries.push({ file, validation });
    }

    if (rejectedMessages.length > 0) {
      const preview = rejectedMessages.slice(0, 2).join(' · ');
      const suffix = rejectedMessages.length > 2 ? ` (+${rejectedMessages.length - 2})` : '';
      notify(preview + suffix, 'warn', 5500);
    }

    if (validEntries.length === 0) {
      if (rejectedMessages.length > 0) {
        mascot.setMood(MascotMood.ERROR, 'Hmm, esse formato não serve aqui 😿', 2800);
      }
      return;
    }

    const { added, skippedDuplicates } = queue.addFiles(validEntries);

    if (skippedDuplicates > 0) {
      notify(`${skippedDuplicates} arquivo(s) duplicado(s) já estavam na fila.`, 'info');
    }

    const targetLabel = cfg.getTargetFormatLabel();
    for (const item of added) {
      const card = createFileCard(item, {
        icon: cfg.getIcon(item),
        targetFormatLabel: targetLabel,
        onDownload: () => {
          if (!item.output) return;
          try {
            downloadBlob(item.output.blob, item.output.name);
          } catch (err) {
            const norm = logError(err, 'Download');
            notify(norm.userMessage, 'err');
          }
        },
        onCancel: () => {
          queue.cancelItem(item.id);
          notify(`Cancelado: ${item.file.name}`, 'warn');
        },
        onRemove: () => {
          if (queue.removeItem(item.id)) {
            item.refs?.li.remove();
          } else {
            notify('Cancelando arquivo em andamento…', 'warn');
          }
        },
        onSendToVideo: cfg.onSendToVideo ? () => cfg.onSendToVideo(item, queue) : undefined,
      });

      listEl.append(card);

      cfg.createThumb(item).then((canvas) => {
        if (canvas && item.refs?.thumb && item.refs.li.isConnected) {
          item.refs.thumb.textContent = '';
          item.refs.thumb.append(canvas);
        }
      });
    }

    if (added.length > 0) {
      mascot.setMood(
        MascotMood.SELECTED,
        `${added.length} arquivo${added.length > 1 ? 's' : ''} na fila! Pronto quando quiser 🐾`,
        2600
      );
      announce(`${added.length} arquivo(s) adicionado(s) à fila.`);
    }
  }

  async function handleStartOrCancel() {
    if (queue.running) {
      queue.cancelAll();
      return;
    }

    const pendingCount = queue.items.filter((it) => it.status !== ItemStatus.DONE).length;
    if (pendingCount === 0) {
      notify(
        queue.items.length > 0
          ? 'Todos os arquivos já foram convertidos! Altere uma opção para converter novamente.'
          : 'Adicione arquivos primeiro 🐾',
        'warn'
      );
      mascot.setMood(MascotMood.WAITING, 'Cadê os arquivos? Solta aqui em cima 🐾', 2600);
      return;
    }

    goBtn.classList.remove('primary');
    goBtn.classList.add('danger');
    goBtn.textContent = '⏹ Cancelar fila';
    clearBtn.disabled = true;
    zipBtn.disabled = true;

    mascot.setMood(MascotMood.PROCESSING, 'Trabalhando nisso… segure os bigodes! ⚡');
    announce('Iniciando conversão dos arquivos.');

    let summary;
    try {
      summary = await queue.runAll();
    } finally {
      goBtn.classList.remove('danger');
      goBtn.classList.add('primary');
      goBtn.textContent = '✨ Converter tudo';
      clearBtn.disabled = false;
      zipBtn.disabled = false;
      refreshSummary();
    }

    const seconds = (summary.durationMs / 1000).toFixed(1);

    if (summary.cancelled > 0 && summary.succeeded === 0 && summary.failed === 0) {
      mascot.setMood(MascotMood.IDLE, 'Conversão cancelada.', 2400);
      notify('Conversão cancelada.', 'warn');
      announce('Conversão cancelada.');
      return;
    }

    if (summary.succeeded > 0 && summary.failed === 0) {
      mascot.setMood(
        MascotMood.SUCCESS,
        `${summary.succeeded} pronto${summary.succeeded > 1 ? 's' : ''} em ${seconds}s! 😸`,
        3800
      );
      launchConfetti();
      const msg = `✓ ${summary.succeeded} arquivo${summary.succeeded > 1 ? 's' : ''} convertido${summary.succeeded > 1 ? 's' : ''} em ${seconds}s`;
      notify(msg, 'ok');
      announce(msg);
    } else if (summary.succeeded > 0 && summary.failed > 0) {
      mascot.setMood(MascotMood.ERROR, `${summary.succeeded} ok, mas ${summary.failed} falhou 😿`, 3800);
      notify(`${summary.succeeded} convertido(s), ${summary.failed} com erro.`, 'warn', 5500);
      announce(`${summary.succeeded} convertido(s) e ${summary.failed} com erro.`);
    } else if (summary.failed > 0) {
      mascot.setMood(MascotMood.ERROR, 'Ops! Algo deu errado na conversão 😿', 3800);
      notify(`Falha ao converter ${summary.failed} arquivo(s). Veja o detalhe em cada item.`, 'err', 5500);
      announce('Erro na conversão.');
    }
  }

  goBtn.addEventListener('click', handleStartOrCancel);

  zipBtn.addEventListener('click', async () => {
    const ready = queue.items.filter((it) => it.status === ItemStatus.DONE && it.output).map((it) => it.output);
    if (ready.length < 2) return;

    zipBtn.disabled = true;
    try {
      const zipBlob = await createZipBlob(ready, (p) => {
        zipBtn.textContent = `📦 Empacotando… ${Math.round(p * 100)}%`;
      });
      const filename = `ConverCat_${cfg.zipTag}_${formatTimestampForFilename()}.zip`;
      downloadBlob(zipBlob, filename);
      notify(`ZIP baixado com ${ready.length} arquivos!`, 'ok');
    } catch (err) {
      const norm = logError(err, 'ZipDownload');
      notify(norm.userMessage, 'err');
    } finally {
      zipBtn.disabled = false;
      zipBtn.textContent = '';
      const countEl = document.createElement('b');
      countEl.textContent = '0';
      zipBtn.append('📦 Baixar tudo (', countEl, ') .zip');
      refreshSummary();
    }
  });

  clearBtn.addEventListener('click', () => {
    if (queue.running) {
      notify('Cancele ou aguarde a fila terminar antes de limpar.', 'warn');
      return;
    }
    if (queue.items.length === 0) return;
    for (const it of queue.items) {
      it.refs?.li.remove();
    }
    queue.clear();
    mascot.setMood(MascotMood.IDLE, 'Fila limpa! 🧹', 2000);
  });

  bindDropzone($('.drop', root), addFiles);

  return {
    queue,
    addFiles,
    invalidate: () => {
      queue.invalidateOutputs();
      updateTargetLabels();
    },
    updateTargetLabels,
  };
}

/* ---------- 1. IMAGE PANEL ---------- */

const imgQInput = $('#imgQ');
const qValEl = $('#qVal');
const imgWSelect = $('#imgW');
const imgBgInput = $('#imgBg');
const imgConcSelect = $('#imgConc');
const imgHintEl = $('#imgHint');
const rowBgEl = $('#rowBg');

imgConcSelect.value = String(Math.min(LIMITS.MAX_IMAGE_CONCURRENCY, Math.max(1, appState.prefs.imageConcurrency)));

let videoPanelRef = null;

const imgChips = bindFormatChips($('#imgFmt'), () => {
  syncImageSettingsUI();
  imagePanel.invalidate();
});

const imagePanel = createConversionPanel({
  rootSelector: '#p-image',
  zipTag: 'imagens',
  validate: validateImageFile,
  getIcon: () => '🖼️',
  createThumb: (item) => createImageThumbnail(item.file),
  getTargetFormatLabel: () => (IMAGE_FORMATS[imgChips.getValue()]?.label || 'WEBP'),
  getConcurrency: () => Number(imgConcSelect.value) || LIMITS.DEFAULT_IMAGE_CONCURRENCY,
  getOptions: () => ({
    format: imgChips.getValue(),
    quality: Number(imgQInput.value) / 100,
    maxWidth: Number(imgWSelect.value) || 0,
    background: imgBgInput.value || '#ffffff',
  }),
  convert: (item, options, ctx) => convertImage(item.file, options, ctx.signal),
  onSendToVideo: (item, imgQueue) => {
    const file = item.file;
    if (imgQueue.removeItem(item.id)) {
      item.refs?.li.remove();
    }
    openTab('video');
    videoPanelRef?.addFiles([file]);
    notify(`"${file.name}" movido para a aba Vídeos & Áudio para preservar a animação.`, 'ok');
  },
});

function syncImageSettingsUI() {
  const fmt = IMAGE_FORMATS[imgChips.getValue()] || IMAGE_FORMATS.webp;
  imgQInput.disabled = !fmt.lossy;
  rowBgEl.classList.toggle('off', fmt.supportsAlpha);
  imgHintEl.textContent = fmt.hint;
}

imgQInput.addEventListener('input', () => {
  qValEl.textContent = imgQInput.value;
});
['imgQ', 'imgW', 'imgBg'].forEach((id) => {
  $(`#${id}`).addEventListener('change', () => imagePanel.invalidate());
});
imgConcSelect.addEventListener('change', () => {
  updatePreferences({ imageConcurrency: Number(imgConcSelect.value) || 3 });
});

syncImageSettingsUI();

detectImageFormatSupport().then((support) => {
  for (const key of ['webp', 'avif']) {
    if (!support[key]) {
      imgChips.setDisabled(key, true, `Este navegador não suporta codificação para ${key.toUpperCase()}`);
    }
  }
  syncImageSettingsUI();
  imagePanel.updateTargetLabels();
});

/* ---------- 2. VIDEO & AUDIO PANEL ---------- */

const vQSelect = $('#vQ');
const vResSelect = $('#vRes');
const vSpdSelect = $('#vSpd');
const vFpsSelect = $('#vFps');
const vWSelect = $('#vW');
const vDurSelect = $('#vDur');
const vRemuxCheck = $('#vRemux');
const vParSelect = $('#vPar');
const vidCodecHintEl = $('#vidCodecHint');

// Respect memory safety: default to 1 concurrent FFmpeg worker unless user explicitly changed it
vParSelect.value = String(Math.min(LIMITS.MAX_MEDIA_CONCURRENCY, Math.max(1, appState.prefs.mediaConcurrency || 1)));

const vidChips = bindFormatChips($('#vidFmt'), () => {
  syncVideoSettingsUI();
  videoPanel.invalidate();
});

const videoPanel = createConversionPanel({
  rootSelector: '#p-video',
  zipTag: 'midia',
  validate: validateMediaFile,
  getIcon: (item) => (item.validation?.isAudio ? '🎵' : '🎬'),
  createThumb: (item) => (item.validation?.isAudio ? Promise.resolve(null) : createVideoThumbnail(item.file)),
  getTargetFormatLabel: () => (MEDIA_FORMATS[vidChips.getValue()]?.label || 'MP4'),
  getConcurrency: () => Number(vParSelect.value) || LIMITS.DEFAULT_MEDIA_CONCURRENCY,
  getOptions: () => ({
    format: vidChips.getValue(),
    quality: vQSelect.value,
    resolution: Number(vResSelect.value) || 0,
    speed: vSpdSelect.value,
    fps: Number(vFpsSelect.value) || 15,
    width: Number(vWSelect.value) || 0,
    duration: Number(vDurSelect.value) || 0,
    fastRemux: vRemuxCheck.checked,
  }),
  convert: (item, options, ctx) => convertMedia(item, options, ctx),
  onCancelAll: () => ffmpegService.terminateAll(),
});

videoPanelRef = videoPanel;

function syncVideoSettingsUI() {
  const fmtId = vidChips.getValue();
  const fmtMeta = MEDIA_FORMATS[fmtId];
  vidCodecHintEl.textContent = fmtMeta ? `Codec: ${fmtMeta.codecNote}.` : '';

  for (const el of $$('#p-video [data-show]')) {
    const allowed = el.dataset.show.split(' ');
    el.classList.toggle('off', !allowed.includes(fmtId));
  }
  for (const el of $$('#p-video [data-hide]')) {
    const hiddenFor = el.dataset.hide.split(' ');
    el.classList.toggle('off', hiddenFor.includes(fmtId));
  }
}

['vQ', 'vRes', 'vSpd', 'vFps', 'vW', 'vDur', 'vRemux'].forEach((id) => {
  $(`#${id}`).addEventListener('change', () => videoPanel.invalidate());
});
vParSelect.addEventListener('change', () => {
  updatePreferences({ mediaConcurrency: Number(vParSelect.value) || 1 });
});

syncVideoSettingsUI();

/* ---------- 3. IMAGES → PDF PANEL ---------- */

const pdfRoot = $('#p-pdf');
const pgList = $('#pgList');
const pgCountEl = $('#pgCount');
const pdfSumEl = $('.sum', pdfRoot);
const pdfSizeSelect = $('#pdfSize');
const pdfCustomRow = $('#pdfCustomRow');
const pdfCustomW = $('#pdfCustomW');
const pdfCustomH = $('#pdfCustomH');
const pdfOriSelect = $('#pdfOri');
const pdfFitSelect = $('#pdfFit');
const rowOriEl = $('#rowOri');
const rowFitEl = $('#rowFit');
const pdfMInput = $('#pdfM');
const mValEl = $('#mVal');
const pdfQSelect = $('#pdfQ');
const pdfNameInput = $('#pdfName');
const pdfMiniSheet = $('#pdfMiniSheet');
const pdfMiniLabel = $('#pdfMiniLabel');
const pdfProgressBox = $('#pdfProgressBox');
const pdfProgBar = $('#pdfProgBar');
const pdfProgFill = $('#pdfProgFill');
const pdfResEl = $('#pdfRes');
const pdfGoBtn = $('#pdfGo');
const pdfPreviewBtn = $('#pdfPreviewBtn');
const pdfClearBtn = $('#pdfClear');
const pdfModal = $('#pdfModal');
const pdfModalPages = $('#pdfModalPages');
const pdfModalClose = $('#pdfModalClose');

/** @type {Array<{ id: number, file: File, el: HTMLLIElement, thumbCanvas: HTMLCanvasElement | null, width: number, height: number }>} */
const pdfItems = [];
let dragPdfItem = null;
let pdfAbortController = null;
let currentPdfBlobUrl = null;

function revokePdfResultUrl() {
  if (currentPdfBlobUrl) {
    try {
      URL.revokeObjectURL(currentPdfBlobUrl);
    } catch {
      // Ignore
    }
    currentPdfBlobUrl = null;
  }
}

function getPdfOptions() {
  return {
    size: pdfSizeSelect.value,
    customWidthMm: Number(pdfCustomW.value) || 210,
    customHeightMm: Number(pdfCustomH.value) || 297,
    orientation: pdfOriSelect.value,
    fitMode: pdfFitSelect.value,
    marginMm: Number(pdfMInput.value) || 0,
    quality: pdfQSelect.value,
  };
}

function refreshPdfPreviewMini() {
  const opts = getPdfOptions();
  const sample = pdfItems[0] || { width: 1200, height: 800, thumbCanvas: null };
  renderPdfSheetPreview(pdfMiniSheet, sample, opts, 112);

  const sizeLabels = {
    a4: 'A4',
    a3: 'A3',
    letter: 'Carta',
    custom: `${opts.customWidthMm}×${opts.customHeightMm} mm`,
    fit: 'Tamanho da imagem',
  };
  const fitLabels = {
    contain: 'Ajustar',
    cover: 'Preencher',
    original: 'Original',
  };
  pdfMiniLabel.textContent = `Prévia (${sizeLabels[opts.size]} · margem ${opts.marginMm} mm · ${fitLabels[opts.fitMode]})`;
}

function syncPdfSettingsUI() {
  const size = pdfSizeSelect.value;
  pdfCustomRow.classList.toggle('off', size !== 'custom');
  rowOriEl.classList.toggle('off', size === 'fit');
  rowFitEl.classList.toggle('off', size === 'fit');
  mValEl.textContent = pdfMInput.value;
  refreshPdfPreviewMini();
}

function renderPdfGridMeta() {
  $$('.pg', pgList).forEach((li, index) => {
    const num = $('.num', li);
    if (num) num.textContent = String(index + 1);
  });
  pgCountEl.textContent = String(pdfItems.length);
  pdfRoot.classList.toggle('has-files', pdfItems.length > 0);
  pdfPreviewBtn.hidden = pdfItems.length === 0;

  const totalBytes = pdfItems.reduce((acc, it) => acc + it.file.size, 0);
  pdfSumEl.textContent = pdfItems.length ? `${pdfItems.length} pág. · ${formatBytes(totalBytes)}` : '';
  refreshPdfPreviewMini();
}

function movePdfItem(item, delta) {
  const from = pdfItems.indexOf(item);
  const to = from + delta;
  if (from === -1 || to < 0 || to >= pdfItems.length) return;
  pdfItems.splice(from, 1);
  pdfItems.splice(to, 0, item);
  pgList.insertBefore(
    item.el,
    delta < 0 ? item.el.previousElementSibling : item.el.nextElementSibling?.nextElementSibling || null
  );
  pdfResEl.hidden = true;
  renderPdfGridMeta();
}

async function addPdfImages(rawFiles) {
  const added = [];
  const rejected = [];

  for (const file of rawFiles) {
    const validation = await validateImageFile(file);
    if (!validation.valid) {
      rejected.push(validation.error.userMessage);
      continue;
    }

    const item = {
      id: uid(),
      file,
      el: null,
      thumbCanvas: null,
      width: 1200,
      height: 800,
    };

    const li = document.createElement('li');
    li.className = 'pg';
    li.draggable = true;
    item.el = li;

    const numSpan = document.createElement('span');
    numSpan.className = 'num';

    const pthumb = document.createElement('div');
    pthumb.className = 'pthumb';
    pthumb.setAttribute('aria-hidden', 'true');
    pthumb.textContent = '🖼️';

    const pname = document.createElement('div');
    pname.className = 'pname';
    pname.textContent = file.name;
    pname.title = file.name;

    const controls = document.createElement('div');
    controls.className = 'pb';

    const leftBtn = document.createElement('button');
    leftBtn.type = 'button';
    leftBtn.className = 'l';
    leftBtn.title = 'Mover para trás';
    leftBtn.setAttribute('aria-label', `Mover ${file.name} para trás`);
    leftBtn.textContent = '◀';
    leftBtn.addEventListener('click', () => movePdfItem(item, -1));

    const rightBtn = document.createElement('button');
    rightBtn.type = 'button';
    rightBtn.className = 'r';
    rightBtn.title = 'Mover para frente';
    rightBtn.setAttribute('aria-label', `Mover ${file.name} para frente`);
    rightBtn.textContent = '▶';
    rightBtn.addEventListener('click', () => movePdfItem(item, 1));

    const rmBtn = document.createElement('button');
    rmBtn.type = 'button';
    rmBtn.className = 'x';
    rmBtn.title = 'Remover página';
    rmBtn.setAttribute('aria-label', `Remover ${file.name} do PDF`);
    rmBtn.textContent = '✕';
    rmBtn.addEventListener('click', () => {
      const idx = pdfItems.indexOf(item);
      if (idx !== -1) pdfItems.splice(idx, 1);
      li.remove();
      pdfResEl.hidden = true;
      renderPdfGridMeta();
    });

    controls.append(leftBtn, rightBtn, rmBtn);
    li.append(numSpan, pthumb, pname, controls);

    // Drag & drop reorder
    li.addEventListener('dragstart', (e) => {
      dragPdfItem = item;
      li.classList.add('drag');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', String(item.id));
    });
    li.addEventListener('dragend', () => {
      li.classList.remove('drag');
      $$('.pg.target', pgList).forEach((el) => el.classList.remove('target'));
      dragPdfItem = null;
    });
    li.addEventListener('dragover', (e) => {
      if (!dragPdfItem || dragPdfItem === item) return;
      e.preventDefault();
      e.stopPropagation();
      li.classList.add('target');
    });
    li.addEventListener('dragleave', () => li.classList.remove('target'));
    li.addEventListener('drop', (e) => {
      if (!dragPdfItem || dragPdfItem === item) return;
      e.preventDefault();
      e.stopPropagation();
      li.classList.remove('target');
      const from = pdfItems.indexOf(dragPdfItem);
      const to = pdfItems.indexOf(item);
      if (from === -1 || to === -1) return;
      pdfItems.splice(from, 1);
      pdfItems.splice(to, 0, dragPdfItem);
      pgList.insertBefore(dragPdfItem.el, from < to ? li.nextElementSibling : li);
      pdfResEl.hidden = true;
      renderPdfGridMeta();
    });

    pdfItems.push(item);
    pgList.append(li);
    added.push(item);

    createImageThumbnail(file).then((canvas) => {
      if (canvas && li.isConnected) {
        item.thumbCanvas = canvas;
        item.width = canvas.width;
        item.height = canvas.height;
        pthumb.textContent = '';
        pthumb.append(canvas);
        if (pdfItems[0] === item) refreshPdfPreviewMini();
      }
    });
  }

  if (rejected.length > 0) {
    notify(rejected.slice(0, 2).join(' · '), 'warn', 5000);
  }

  if (added.length > 0) {
    revokePdfResultUrl();
    pdfResEl.hidden = true;
    renderPdfGridMeta();

    const totalBytes = pdfItems.reduce((acc, it) => acc + it.file.size, 0);
    if (pdfItems.length >= LIMITS.WARN_PDF_IMAGE_COUNT || totalBytes >= LIMITS.WARN_PDF_TOTAL_BYTES) {
      notify(
        `Coleção grande (${pdfItems.length} imagens · ${formatBytes(totalBytes)}): recomenda-se qualidade Média ou Compacta para economizar memória.`,
        'warn',
        6000
      );
    }

    mascot.setMood(MascotMood.SELECTED, `${pdfItems.length} página(s) prontas para o PDF 📄`, 2500);
  }
}

bindDropzone($('.drop', pdfRoot), addPdfImages);

['pdfSize', 'pdfCustomW', 'pdfCustomH', 'pdfOri', 'pdfFit', 'pdfQ'].forEach((id) => {
  $(`#${id}`).addEventListener('change', syncPdfSettingsUI);
});
pdfMInput.addEventListener('input', syncPdfSettingsUI);
syncPdfSettingsUI();

pdfClearBtn.addEventListener('click', () => {
  if (pdfAbortController) {
    notify('Cancele a geração do PDF antes de limpar.', 'warn');
    return;
  }
  pdfItems.splice(0).forEach((it) => it.el.remove());
  revokePdfResultUrl();
  pdfResEl.hidden = true;
  renderPdfGridMeta();
  mascot.setMood(MascotMood.IDLE, 'Páginas limpas! 🧹', 2000);
});

// Full page layout preview modal
function openPdfPreviewModal() {
  if (pdfItems.length === 0) return;
  const opts = getPdfOptions();
  pdfModalPages.textContent = '';

  pdfItems.forEach((item, index) => {
    const card = document.createElement('div');
    card.className = 'modal-page-card';
    const holder = document.createElement('div');
    renderPdfSheetPreview(holder, item, opts, 145);
    const caption = document.createElement('small');
    caption.textContent = `Pág. ${index + 1} · ${item.file.name}`;
    card.append(holder, caption);
    pdfModalPages.append(card);
  });

  pdfModal.hidden = false;
  pdfModalClose.focus();
}

function closePdfPreviewModal() {
  pdfModal.hidden = true;
  pdfPreviewBtn.focus();
}

pdfPreviewBtn.addEventListener('click', openPdfPreviewModal);
pdfModalClose.addEventListener('click', closePdfPreviewModal);
pdfModal.addEventListener('click', (e) => {
  if (e.target === pdfModal) closePdfPreviewModal();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !pdfModal.hidden) closePdfPreviewModal();
});

// Generate / Cancel PDF
pdfGoBtn.addEventListener('click', async () => {
  if (pdfAbortController) {
    pdfAbortController.abort();
    return;
  }

  if (pdfItems.length === 0) {
    notify('Adicione imagens primeiro 🐾', 'warn');
    mascot.setMood(MascotMood.WAITING, 'Faltam imagens para montar o PDF 📄', 2400);
    return;
  }

  pdfAbortController = new AbortController();
  pdfGoBtn.classList.remove('primary');
  pdfGoBtn.classList.add('danger');
  pdfGoBtn.textContent = '⏹ Cancelar PDF';
  pdfClearBtn.disabled = true;
  pdfProgressBox.hidden = false;
  pdfProgFill.style.width = '0%';
  pdfProgBar.setAttribute('aria-valuenow', '0');

  mascot.setMood(MascotMood.PROCESSING, 'Montando seu PDF página por página… 📄');

  try {
    const opts = getPdfOptions();
    const blob = await buildPDF(
      pdfItems.map((it) => it.file),
      opts,
      {
        signal: pdfAbortController.signal,
        onProgress: (p) => {
          const pct = Math.round(p * 100);
          pdfProgFill.style.width = `${pct}%`;
          pdfProgBar.setAttribute('aria-valuenow', String(pct));
          pdfGoBtn.textContent = `⏹ Cancelar (${pct}%)`;
        },
      }
    );

    const base = sanitizeFilename(pdfNameInput.value.trim() || 'ConverCat', 'ConverCat').replace(/\.pdf$/i, '');
    const outName = `${base}.pdf`;

    revokePdfResultUrl();
    currentPdfBlobUrl = URL.createObjectURL(blob);

    // Build result card safely via DOM APIs
    pdfResEl.textContent = '';
    const iconSpan = document.createElement('span');
    iconSpan.style.fontSize = '1.9rem';
    iconSpan.setAttribute('aria-hidden', 'true');
    iconSpan.textContent = '📄';

    const infoDiv = document.createElement('div');
    infoDiv.className = 't';
    const titleB = document.createElement('b');
    titleB.textContent = outName;
    const metaText = document.createTextNode(
      `${pdfItems.length} página${pdfItems.length > 1 ? 's' : ''} · ${formatBytes(blob.size)}`
    );
    infoDiv.append(titleB, metaText);

    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'btn';
    openBtn.textContent = '👁 Abrir';
    openBtn.addEventListener('click', () => {
      if (currentPdfBlobUrl) window.open(currentPdfBlobUrl, '_blank', 'noopener,noreferrer');
    });

    const dlBtn = document.createElement('button');
    dlBtn.type = 'button';
    dlBtn.className = 'btn primary';
    dlBtn.style.flex = 'none';
    dlBtn.textContent = '⬇️ Baixar PDF';
    dlBtn.addEventListener('click', () => downloadBlob(blob, outName));

    pdfResEl.append(iconSpan, infoDiv, openBtn, dlBtn);
    pdfResEl.hidden = false;
    pdfResEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

    downloadBlob(blob, outName);

    const totalIn = pdfItems.reduce((acc, it) => acc + it.file.size, 0);
    recordConversionStats(totalIn, blob.size);
    mascot.setMood(MascotMood.SUCCESS, 'PDF pronto! 📄😸', 3800);
    launchConfetti();
    notify(`✓ PDF "${outName}" criado com sucesso!`, 'ok');
    announce(`PDF ${outName} criado e baixado.`);
  } catch (err) {
    const norm = logError(err, 'PDFGenerator');
    if (norm.code === ErrorCode.CANCELLED) {
      mascot.setMood(MascotMood.IDLE, 'Geração de PDF cancelada.', 2400);
      notify('Geração do PDF cancelada.', 'warn');
    } else {
      mascot.setMood(MascotMood.ERROR, 'Erro ao criar o PDF 😿', 3600);
      notify(norm.userMessage, 'err', 5500);
    }
  } finally {
    pdfAbortController = null;
    pdfProgressBox.hidden = true;
    pdfClearBtn.disabled = false;
    pdfGoBtn.classList.remove('danger');
    pdfGoBtn.classList.add('primary');
    pdfGoBtn.textContent = '📄 Criar PDF';
  }
});

/* ---------- Global Clipboard Paste & Drag Guards ---------- */

document.addEventListener('paste', (e) => {
  const files = [...(e.clipboardData?.files || [])];
  if (files.length === 0) return;

  const active = appState.activeTab;
  const filtered = files.filter(active === 'video' ? isLikelyMedia : isLikelyImage);
  if (filtered.length === 0) return;

  e.preventDefault();
  if (active === 'image') imagePanel.addFiles(filtered);
  else if (active === 'video') videoPanel.addFiles(filtered);
  else if (active === 'pdf') addPdfImages(filtered);

  notify(`${filtered.length} arquivo(s) colado(s) da área de transferência 📋`, 'ok');
});

window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());
window.addEventListener('beforeunload', () => {
  revokePdfResultUrl();
  ffmpegService.dispose();
});

/* ---------- PWA Service Worker & Install Prompt ---------- */

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('./sw.js', { scope: './' })
      .catch((err) => logError(err, 'ServiceWorker'));
  });
}

let deferredInstallPrompt = null;
const installBtn = $('#installPwaBtn');

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  if (installBtn) installBtn.hidden = false;
});

installBtn?.addEventListener('click', async () => {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  await deferredInstallPrompt.userChoice;
  deferredInstallPrompt = null;
  installBtn.hidden = true;
});

/* ---------- Public Debug / Automated QA Hook ---------- */

window.ConverCat = {
  convertImage,
  convertMedia,
  buildPDF,
  createZipBlob,
  detectFileSignature,
  sanitizeSvgText,
  sanitizeFilename,
  ffmpegService,
  imagePanel,
  videoPanel,
  addPdfImages,
  pdfItems,
  openTab,
  mascot,
};
