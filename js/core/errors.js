/**
 * Centralized error taxonomy and formatting for ConverCat.
 */

export const ErrorCode = Object.freeze({
  UNSUPPORTED_FILE: 'UNSUPPORTED_FILE',
  CORRUPT_FILE: 'CORRUPT_FILE',
  FILE_TOO_LARGE: 'FILE_TOO_LARGE',
  BROWSER_UNSUPPORTED: 'BROWSER_UNSUPPORTED',
  FFMPEG_LOAD_FAILED: 'FFMPEG_LOAD_FAILED',
  FFMPEG_EXEC_FAILED: 'FFMPEG_EXEC_FAILED',
  FFMPEG_TIMEOUT: 'FFMPEG_TIMEOUT',
  OUT_OF_MEMORY: 'OUT_OF_MEMORY',
  DOWNLOAD_FAILED: 'DOWNLOAD_FAILED',
  PDF_GENERATION_FAILED: 'PDF_GENERATION_FAILED',
  CANCELLED: 'CANCELLED',
  UNKNOWN: 'UNKNOWN',
});

const DEFAULT_MESSAGES = Object.freeze({
  [ErrorCode.UNSUPPORTED_FILE]: 'Formato de arquivo não suportado.',
  [ErrorCode.CORRUPT_FILE]: 'Não foi possível ler este arquivo. Ele pode estar corrompido ou incompleto.',
  [ErrorCode.FILE_TOO_LARGE]: 'Arquivo grande demais para processar com segurança no navegador.',
  [ErrorCode.BROWSER_UNSUPPORTED]: 'Seu navegador não suporta esta operação ou formato de saída.',
  [ErrorCode.FFMPEG_LOAD_FAILED]: 'Não foi possível iniciar o motor de vídeo FFmpeg. Verifique sua conexão ou os arquivos em vendor/.',
  [ErrorCode.FFMPEG_EXEC_FAILED]: 'O FFmpeg não conseguiu converter este arquivo.',
  [ErrorCode.FFMPEG_TIMEOUT]: 'A conversão demorou mais do que o limite configurado e foi interrompida.',
  [ErrorCode.OUT_OF_MEMORY]: 'Memória insuficiente no navegador para processar este arquivo. Tente um arquivo menor ou 1 conversão por vez.',
  [ErrorCode.DOWNLOAD_FAILED]: 'Falha ao iniciar o download do arquivo gerado.',
  [ErrorCode.PDF_GENERATION_FAILED]: 'Não foi possível gerar o PDF com as imagens selecionadas.',
  [ErrorCode.CANCELLED]: 'Operação cancelada pelo usuário.',
  [ErrorCode.UNKNOWN]: 'Ocorreu um erro inesperado durante o processamento.',
});

export class ConverCatError extends Error {
  /**
   * @param {string} code
   * @param {string} [userMessage]
   * @param {{ cause?: unknown, details?: string }} [meta]
   */
  constructor(code, userMessage, meta = {}) {
    const resolvedCode = ErrorCode[code] ? code : ErrorCode.UNKNOWN;
    const message = userMessage || DEFAULT_MESSAGES[resolvedCode] || DEFAULT_MESSAGES.UNKNOWN;
    super(message);
    this.name = 'ConverCatError';
    this.code = resolvedCode;
    this.userMessage = message;
    this.details = meta.details || '';
    if (meta.cause !== undefined) this.cause = meta.cause;
  }
}

/**
 * Convert any thrown value into a structured ConverCatError.
 * @param {unknown} err
 * @param {string} [fallbackCode]
 * @returns {ConverCatError}
 */
export function normalizeError(err, fallbackCode = ErrorCode.UNKNOWN) {
  if (err instanceof ConverCatError) return err;

  if (err && typeof err === 'object' && 'name' in err && err.name === 'AbortError') {
    return new ConverCatError(ErrorCode.CANCELLED, DEFAULT_MESSAGES.CANCELLED, { cause: err });
  }

  const raw = err instanceof Error ? err.message : String(err || '');

  if (/out of memory|OOM|allocation failed|array buffer allocation|memory access out of bounds|abort\(/i.test(raw)) {
    return new ConverCatError(ErrorCode.OUT_OF_MEMORY, DEFAULT_MESSAGES.OUT_OF_MEMORY, {
      cause: err,
      details: raw,
    });
  }

  if (/timeout|timed out/i.test(raw)) {
    return new ConverCatError(ErrorCode.FFMPEG_TIMEOUT, DEFAULT_MESSAGES.FFMPEG_TIMEOUT, {
      cause: err,
      details: raw,
    });
  }

  if (/terminate|cancel/i.test(raw)) {
    return new ConverCatError(ErrorCode.CANCELLED, DEFAULT_MESSAGES.CANCELLED, {
      cause: err,
      details: raw,
    });
  }

  const safeMsg = raw && raw.length <= 180 ? raw : DEFAULT_MESSAGES[fallbackCode] || DEFAULT_MESSAGES.UNKNOWN;
  return new ConverCatError(fallbackCode, safeMsg, { cause: err, details: raw });
}

/**
 * Log error with technical context for developers without swallowing it.
 * @param {unknown} err
 * @param {string} context
 * @returns {ConverCatError}
 */
export function logError(err, context = 'ConverCat') {
  const normalized = normalizeError(err);
  if (normalized.code !== ErrorCode.CANCELLED) {
    console.error(`[${context}] (${normalized.code}) ${normalized.userMessage}`, {
      details: normalized.details,
      cause: normalized.cause,
    });
  }
  return normalized;
}
