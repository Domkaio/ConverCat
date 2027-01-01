/**
 * Video and animation conversion pipeline backed by FFmpegService.
 * Uses only encoders verified in vendor/ffmpeg-inline.js:
 * - libx264 + aac (MP4, MKV, MOV)
 * - libvpx (VP8) + libopus (WEBM)
 * - mpeg4 + libmp3lame (AVI)
 * - palettegen/paletteuse (GIF)
 * - libwebp (Animated WEBP)
 */

import { LIMITS, MEDIA_FORMATS } from '../core/config.js';
import { ConverCatError, ErrorCode } from '../core/errors.js';
import { getBaseName, getExtension, sanitizeFilename } from '../core/utils.js';
import { ffmpegService } from '../services/ffmpeg-service.js';
import { convertAudio } from './audio-converter.js';

const X264_CRF = Object.freeze({ max: '16', high: '20', med: '24', small: '29' });
const X264_PRESET = Object.freeze({ fast: 'ultrafast', bal: 'veryfast', best: 'medium' });
const WEBP_QUALITY = Object.freeze({ max: '92', high: '82', med: '68', small: '50' });
const AUDIO_BITRATE = Object.freeze({ max: '256k', high: '192k', med: '128k', small: '96k' });
const MPEG4_Q = Object.freeze({ max: '2', high: '3', med: '5', small: '8' });
const VP8_CRF = Object.freeze({ max: '4', high: '8', med: '12', small: '18' });
const VP8_BITRATE = Object.freeze({ max: '14M', high: '7M', med: '3500k', small: '1800k' });

const H264_CONTAINERS = new Set(['mp4', 'mkv', 'mov', 'm4v']);

/**
 * Build primary and optional fallback FFmpeg args for video/animation conversion.
 * @param {string} inputName
 * @param {string} outputName
 * @param {string} format
 * @param {{ quality: string, resolution: number, speed: string, fps: number, width: number, duration: number, fastRemux?: boolean }} options
 * @param {string} sourceExt
 */
export function buildVideoArgs(inputName, outputName, format, options, sourceExt = '') {
  const q = options.quality || 'high';
  const crf = X264_CRF[q] || '20';
  const preset = X264_PRESET[options.speed] || 'veryfast';
  const audioBitrate = AUDIO_BITRATE[q] || '192k';

  const scaleFilter = options.resolution
    ? `scale=-2:'min(${options.resolution},ih)'`
    : 'scale=trunc(iw/2)*2:trunc(ih/2)*2';

  const animFilters = [
    `fps=${options.fps || 15}`,
    options.width ? `scale='min(${options.width},iw)':-2:flags=lanczos` : null,
  ]
    .filter(Boolean)
    .join(',');

  const durArgs = options.duration ? ['-t', String(options.duration)] : [];
  const streamMap = ['-map', '0:v:0', '-map', '0:a:0?'];

  let reencodeArgs;

  switch (format) {
    case 'mp4':
      reencodeArgs = [
        '-i', inputName, ...streamMap,
        '-vf', scaleFilter,
        '-c:v', 'libx264', '-preset', preset, '-crf', crf, '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', audioBitrate,
        '-movflags', '+faststart',
        outputName,
      ];
      break;
    case 'mov':
      reencodeArgs = [
        '-i', inputName, ...streamMap,
        '-vf', scaleFilter,
        '-c:v', 'libx264', '-preset', preset, '-crf', crf, '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', audioBitrate,
        outputName,
      ];
      break;
    case 'mkv':
      reencodeArgs = [
        '-i', inputName, ...streamMap,
        '-vf', scaleFilter,
        '-c:v', 'libx264', '-preset', preset, '-crf', crf, '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', audioBitrate,
        outputName,
      ];
      break;
    case 'webm':
      // VP8 + Opus: verified compiled in vendor/ffmpeg-inline.js (VP9 is not included)
      reencodeArgs = [
        '-i', inputName, ...streamMap,
        '-vf', scaleFilter,
        '-c:v', 'libvpx', '-threads', '1',
        '-crf', VP8_CRF[q] || '8',
        '-b:v', VP8_BITRATE[q] || '7M',
        ...(options.speed === 'fast'
          ? ['-deadline', 'realtime', '-cpu-used', '5']
          : ['-deadline', 'good', '-cpu-used', options.speed === 'bal' ? '5' : '2']),
        '-c:a', 'libopus', '-b:a', audioBitrate,
        outputName,
      ];
      break;
    case 'avi':
      reencodeArgs = [
        '-i', inputName, ...streamMap,
        '-vf', scaleFilter,
        '-c:v', 'mpeg4', '-q:v', MPEG4_Q[q] || '3', '-pix_fmt', 'yuv420p',
        '-c:a', 'libmp3lame', '-b:a', audioBitrate,
        outputName,
      ];
      break;
    case 'gif':
      reencodeArgs = [
        ...durArgs,
        '-i', inputName,
        '-an',
        '-vf', `${animFilters},split[s0][s1];[s0]palettegen=max_colors=256:stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle`,
        '-loop', '0',
        outputName,
      ];
      break;
    case 'webp':
      reencodeArgs = [
        ...durArgs,
        '-i', inputName,
        '-an',
        '-vf', animFilters,
        '-c:v', 'libwebp', '-lossless', '0', '-q:v', WEBP_QUALITY[q] || '82', '-compression_level', '4',
        '-loop', '0',
        outputName,
      ];
      break;
    default:
      throw new ConverCatError(ErrorCode.UNSUPPORTED_FILE, `Formato de vídeo não suportado: ${format}`);
  }

  // Optional zero-loss stream copy when container-compatible and no scaling requested
  const canTryFastRemux =
    Boolean(options.fastRemux) &&
    !options.resolution &&
    H264_CONTAINERS.has(format) &&
    H264_CONTAINERS.has(sourceExt);

  if (canTryFastRemux) {
    const remuxArgs = [
      '-i', inputName, ...streamMap,
      '-c', 'copy',
      ...(format === 'mp4' ? ['-movflags', '+faststart'] : []),
      outputName,
    ];
    return { args: remuxArgs, fallbackArgs: reencodeArgs };
  }

  return { args: reencodeArgs, fallbackArgs: null };
}

/**
 * Convert video, animation, or audio item (delegating MP3/WAV to audio-converter).
 * @param {{ id: number, file: File, validation?: { isAudio?: boolean } }} item
 * @param {any} options
 * @param {{ workerIndex?: number, signal?: AbortSignal, setStatus?: Function, setProgress?: Function }} ctx
 */
export async function convertMedia(item, options, ctx = {}) {
  const formatMeta = MEDIA_FORMATS[options.format];
  if (!formatMeta) {
    throw new ConverCatError(ErrorCode.UNSUPPORTED_FILE, `Formato de saída desconhecido: ${options.format}`);
  }

  if (formatMeta.kind === 'audio') {
    return convertAudio(item, options, ctx);
  }

  const isAudioInput =
    Boolean(item.validation?.isAudio) ||
    item.file.type.startsWith('audio/') ||
    /\.(mp3|wav|m4a|ogg|flac|aac|opus)$/i.test(item.file.name);

  if (isAudioInput) {
    throw new ConverCatError(
      ErrorCode.UNSUPPORTED_FILE,
      'Arquivos apenas de áudio só podem ser convertidos para MP3 ou WAV.'
    );
  }

  if (item.file.size > LIMITS.MAX_MEDIA_FILE_BYTES) {
    throw new ConverCatError(ErrorCode.FILE_TOO_LARGE);
  }

  const ext = getExtension(item.file.name) || 'bin';
  const inputName = `in_${item.id}.${ext}`;
  const outputName = `out_${item.id}.${formatMeta.ext}`;

  const { args, fallbackArgs } = buildVideoArgs(inputName, outputName, formatMeta.id, options, ext);
  const inputData = new Uint8Array(await item.file.arrayBuffer());

  const { data, usedFallback } = await ffmpegService.runJob({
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
    meta: { format: formatMeta.id, remuxed: Boolean(fallbackArgs && !usedFallback) },
  };
}
