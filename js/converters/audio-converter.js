/**
 * Audio conversion and extraction pipeline backed by FFmpegService.
 * Uses only codecs verified present in vendor/ffmpeg-inline.js (libmp3lame, pcm_s16le).
 */

import { LIMITS, MEDIA_FORMATS } from '../core/config.js';
import { ConverCatError, ErrorCode } from '../core/errors.js';
import { getBaseName, getExtension, sanitizeFilename } from '../core/utils.js';
import { ffmpegService } from '../services/ffmpeg-service.js';

const MP3_QUALITY_MAP = Object.freeze({
  max: '0',
  high: '2',
  med: '4',
  small: '6',
});

/**
 * Build FFmpeg command arguments for audio extraction/conversion.
 * @param {string} inputName
 * @param {string} outputName
 * @param {'mp3' | 'wav'} format
 * @param {{ quality: string, fastRemux?: boolean }} options
 * @param {string} sourceExt
 */
export function buildAudioArgs(inputName, outputName, format, options, sourceExt = '') {
  const reencodeArgs =
    format === 'mp3'
      ? ['-i', inputName, '-vn', '-c:a', 'libmp3lame', '-q:a', MP3_QUALITY_MAP[options.quality] || '2', outputName]
      : ['-i', inputName, '-vn', '-c:a', 'pcm_s16le', outputName];

  // Safe stream-copy when source container/codec already matches and user opted into fast remux
  const canTryStreamCopy =
    Boolean(options.fastRemux) &&
    ((format === 'mp3' && sourceExt === 'mp3') || (format === 'wav' && sourceExt === 'wav'));

  if (canTryStreamCopy) {
    return {
      args: ['-i', inputName, '-vn', '-c:a', 'copy', outputName],
      fallbackArgs: reencodeArgs,
    };
  }

  return { args: reencodeArgs, fallbackArgs: null };
}

/**
 * Convert or extract audio to MP3 or WAV.
 * @param {{ id: number, file: File }} item
 * @param {{ format: 'mp3' | 'wav', quality: string, fastRemux?: boolean }} options
 * @param {{ workerIndex?: number, signal?: AbortSignal, setStatus?: Function, setProgress?: Function }} ctx
 */
export async function convertAudio(item, options, ctx = {}) {
  const formatMeta = MEDIA_FORMATS[options.format];
  if (!formatMeta || formatMeta.kind !== 'audio') {
    throw new ConverCatError(ErrorCode.UNSUPPORTED_FILE, `Formato de áudio inválido: ${options.format}`);
  }

  if (item.file.size > LIMITS.MAX_MEDIA_FILE_BYTES) {
    throw new ConverCatError(ErrorCode.FILE_TOO_LARGE);
  }

  const ext = getExtension(item.file.name) || 'bin';
  const inputName = `in_${item.id}.${ext}`;
  const outputName = `out_${item.id}.${formatMeta.ext}`;

  const { args, fallbackArgs } = buildAudioArgs(inputName, outputName, formatMeta.id, options, ext);
  const inputData = new Uint8Array(await item.file.arrayBuffer());

  const { data } = await ffmpegService.runJob({
    slotIndex: ctx.workerIndex ?? 0,
    inputName,
    inputData,
    outputName,
    args,
    fallbackArgs,
    signal: ctx.signal,
    onStage: (stage) => ctx.setStatus?.(stage),
    onProgress: (p) => ctx.setProgress?.(p),
  });

  const outName = sanitizeFilename(`${getBaseName(item.file.name)}.${formatMeta.ext}`);
  return {
    blob: new Blob([data], { type: formatMeta.mime }),
    name: outName,
    meta: { format: formatMeta.id },
  };
}
