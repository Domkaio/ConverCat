/**
 * Application configuration, limits, and supported format definitions.
 */

export const APP_VERSION = '2.0.0';

export const LIMITS = Object.freeze({
  MAX_IMAGE_FILE_BYTES: 150 * 1024 * 1024, // 150 MB hard cap for single image
  WARN_IMAGE_FILE_BYTES: 25 * 1024 * 1024, // 25 MB warning threshold
  MAX_IMAGE_DIMENSION: 16384, // Max canvas dimension (desktop)
  MAX_IMAGE_PIXELS: 64_000_000, // 64 MP safe limit across desktop/mobile
  MAX_MEDIA_FILE_BYTES: 1.5 * 1024 * 1024 * 1024, // 1.5 GB hard browser ArrayBuffer limit
  WARN_MEDIA_FILE_BYTES: 250 * 1024 * 1024, // 250 MB memory warning
  WARN_PDF_IMAGE_COUNT: 40, // Warn above 40 images in one PDF
  WARN_PDF_TOTAL_BYTES: 120 * 1024 * 1024, // 120 MB total source images warning
  FFMPEG_DEFAULT_TIMEOUT_MS: 15 * 60 * 1000, // 15 min per file
  FFMPEG_LOAD_TIMEOUT_MS: 120 * 1000, // 2 min to fetch & init engine
  DEFAULT_IMAGE_CONCURRENCY: 3,
  MAX_IMAGE_CONCURRENCY: 3,
  DEFAULT_MEDIA_CONCURRENCY: 1,
  MAX_MEDIA_CONCURRENCY: 2,
});

export const IMAGE_FORMATS = Object.freeze({
  png: {
    id: 'png',
    label: 'PNG',
    mime: 'image/png',
    ext: 'png',
    lossy: false,
    supportsAlpha: true,
    hint: 'Sem perdas e preserva transparência. Ideal para gráficos, capturas e logos.',
  },
  jpg: {
    id: 'jpg',
    label: 'JPG',
    mime: 'image/jpeg',
    ext: 'jpg',
    lossy: true,
    supportsAlpha: false,
    hint: 'Ótimo para fotos. Não suporta transparência (preenchida com a cor de fundo).',
  },
  webp: {
    id: 'webp',
    label: 'WEBP',
    mime: 'image/webp',
    ext: 'webp',
    lossy: true,
    supportsAlpha: true,
    hint: 'Excelente qualidade com arquivos bem menores. Mantém transparência.',
  },
  avif: {
    id: 'avif',
    label: 'AVIF',
    mime: 'image/avif',
    ext: 'avif',
    lossy: true,
    supportsAlpha: true,
    hint: 'Máxima compressão moderna com transparência (depende do suporte do navegador).',
  },
  bmp: {
    id: 'bmp',
    label: 'BMP',
    mime: 'image/bmp',
    ext: 'bmp',
    lossy: false,
    supportsAlpha: false,
    hint: 'Bitmap 24-bit sem compressão. Gera arquivos maiores e sem transparência.',
  },
  ico: {
    id: 'ico',
    label: 'ICO',
    mime: 'image/x-icon',
    ext: 'ico',
    lossy: false,
    supportsAlpha: true,
    hint: 'Ícone PNG-in-ICO de até 256×256 px com transparência (ideal para favicons).',
  },
});

export const MEDIA_FORMATS = Object.freeze({
  mp4: {
    id: 'mp4',
    label: 'MP4',
    mime: 'video/mp4',
    ext: 'mp4',
    kind: 'video',
    codecNote: 'H.264 + AAC (máxima compatibilidade)',
  },
  mkv: {
    id: 'mkv',
    label: 'MKV',
    mime: 'video/x-matroska',
    ext: 'mkv',
    kind: 'video',
    codecNote: 'H.264 + AAC em contêiner Matroska',
  },
  webm: {
    id: 'webm',
    label: 'WEBM',
    mime: 'video/webm',
    ext: 'webm',
    kind: 'video',
    codecNote: 'VP8 + Opus (otimizado para web e FFmpeg.wasm)',
  },
  mov: {
    id: 'mov',
    label: 'MOV',
    mime: 'video/quicktime',
    ext: 'mov',
    kind: 'video',
    codecNote: 'H.264 + AAC em contêiner QuickTime',
  },
  avi: {
    id: 'avi',
    label: 'AVI',
    mime: 'video/x-msvideo',
    ext: 'avi',
    kind: 'video',
    codecNote: 'MPEG-4 + MP3 em contêiner AVI clássico',
  },
  gif: {
    id: 'gif',
    label: 'GIF',
    mime: 'image/gif',
    ext: 'gif',
    kind: 'animation',
    codecNote: 'GIF animado com paleta otimizada (sem áudio)',
  },
  webp: {
    id: 'webp',
    label: 'WEBP',
    mime: 'image/webp',
    ext: 'webp',
    kind: 'animation',
    codecNote: 'WEBP animado (menor que GIF, sem áudio)',
  },
  mp3: {
    id: 'mp3',
    label: 'MP3',
    mime: 'audio/mpeg',
    ext: 'mp3',
    kind: 'audio',
    codecNote: 'Extrai ou converte faixa de áudio em MP3 (LAME VBR)',
  },
  wav: {
    id: 'wav',
    label: 'WAV',
    mime: 'audio/wav',
    ext: 'wav',
    kind: 'audio',
    codecNote: 'Áudio PCM 16-bit sem compressão',
  },
});

export const PDF_PAGE_SIZES = Object.freeze({
  a4: { id: 'a4', label: 'A4 (210 × 297 mm)', widthPt: 595.28, heightPt: 841.89 },
  a3: { id: 'a3', label: 'A3 (297 × 420 mm)', widthPt: 841.89, heightPt: 1190.55 },
  letter: { id: 'letter', label: 'Carta / Letter (216 × 279 mm)', widthPt: 612, heightPt: 792 },
  custom: { id: 'custom', label: 'Personalizado (mm)', widthPt: 595.28, heightPt: 841.89 },
  fit: { id: 'fit', label: 'Tamanho original da imagem', widthPt: 0, heightPt: 0 },
});

export const STORAGE_KEYS = Object.freeze({
  STATS: 'convercat_stats_v2',
  PREFS: 'convercat_prefs_v2',
});
