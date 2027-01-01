/**
 * Lazy-loaded FFmpeg.wasm manager built on top of vendor/ffmpeg/ffmpeg.js
 * and vendor/ffmpeg-inline.js.
 *
 * Key optimizations:
 * - Loads the ~43 MB bundle only on first video/audio conversion request.
 * - Streams download progress when served over HTTP/HTTPS.
 * - Decodes base64 WASM into a single reusable Blob URL over HTTP/HTTPS
 *   (freeing the 43 MB string from memory) while keeping data: URL fallback for file://.
 * - Serializes execution per worker slot with a mutex lock so concurrent calls
 *   cannot corrupt virtual filesystem state.
 * - Supports cancellation via AbortSignal, execution timeout, virtual FS cleanup,
 *   and automatic crash/OOM recovery.
 */

import { LIMITS } from '../core/config.js';
import { ConverCatError, ErrorCode, logError } from '../core/errors.js';
import { setFFmpegStatus } from '../core/state.js';

const INLINE_BUNDLE_PATH = 'vendor/ffmpeg-inline.js';

const WORKER_SHIM =
  '\n;(function(){var i=self.importScripts;self.importScripts=function(u){if(u==="__core__"){self.createFFmpegCore=self.createFFmpegCore||createFFmpegCore;return}return i.apply(this,arguments)}})();\n';

function decodeBase64ToUint8Array(base64) {
  const binary = atob(base64);
  const len = binary.length;
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

class FFmpegService {
  constructor() {
    this._urlsPromise = null;
    this._urls = null;
    this._blobUrls = [];
    /** @type {Map<number, { instancePromise: Promise<any> | null, chain: Promise<any> }>} */
    this._slots = new Map();
  }

  get isLoaded() {
    return Boolean(this._urls);
  }

  /**
   * Fetch vendor/ffmpeg-inline.js with streaming progress (falls back to <script> on file://).
   * @param {(percent: number) => void} [onDownloadProgress]
   */
  async _loadInlineBundle(onDownloadProgress) {
    if (window.__FFINLINE) return window.__FFINLINE;

    const isHttp = location.protocol === 'http:' || location.protocol === 'https:';
    if (isHttp && typeof fetch === 'function') {
      try {
        const response = await fetch(INLINE_BUNDLE_PATH);
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }

        const total = Number(response.headers.get('content-length')) || 43_093_662;
        let scriptBlob;

        if (response.body && typeof response.body.getReader === 'function') {
          const reader = response.body.getReader();
          const chunks = [];
          let loaded = 0;

          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            chunks.push(value);
            loaded += value.byteLength;
            onDownloadProgress?.(Math.min(0.99, loaded / total));
          }
          scriptBlob = new Blob(chunks, { type: 'text/javascript' });
        } else {
          scriptBlob = await response.blob();
          onDownloadProgress?.(1);
        }

        const scriptUrl = URL.createObjectURL(scriptBlob);
        try {
          await new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = scriptUrl;
            script.onload = resolve;
            script.onerror = () => reject(new Error('Falha ao executar bundle FFmpeg.'));
            document.head.append(script);
          });
        } finally {
          URL.revokeObjectURL(scriptUrl);
        }

        if (window.__FFINLINE) return window.__FFINLINE;
      } catch (fetchErr) {
        // Fallback to classic script tag if fetch was blocked or interrupted
        logError(fetchErr, 'FFmpegService.fetchFallback');
      }
    }

    await new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = INLINE_BUNDLE_PATH;
      script.onload = resolve;
      script.onerror = () =>
        reject(
          new ConverCatError(
            ErrorCode.FFMPEG_LOAD_FAILED,
            'Não foi possível carregar vendor/ffmpeg-inline.js. Verifique se a pasta vendor/ está presente.'
          )
        );
      document.head.append(script);
    });

    if (!window.__FFINLINE) {
      throw new ConverCatError(
        ErrorCode.FFMPEG_LOAD_FAILED,
        'O arquivo vendor/ffmpeg-inline.js não inicializou o motor FFmpeg corretamente.'
      );
    }
    return window.__FFINLINE;
  }

  /**
   * Prepare reusable worker and WASM URLs once.
   * @param {(percent: number) => void} [onDownloadProgress]
   */
  async _prepareUrls(onDownloadProgress) {
    if (this._urls) return this._urls;
    if (this._urlsPromise) return this._urlsPromise;

    this._urlsPromise = (async () => {
      setFFmpegStatus('loading', 'Carregando motor FFmpeg…');
      try {
        const inline = await this._loadInlineBundle(onDownloadProgress);
        const workerBlob = new Blob([inline.core + WORKER_SHIM + inline.worker], {
          type: 'text/javascript',
        });
        const classWorkerURL = URL.createObjectURL(workerBlob);
        this._blobUrls.push(classWorkerURL);

        let wasmURL;
        const isHttp = location.protocol === 'http:' || location.protocol === 'https:';
        if (isHttp) {
          const wasmBytes = decodeBase64ToUint8Array(inline.wasm);
          const wasmBlob = new Blob([wasmBytes], { type: 'application/wasm' });
          wasmURL = URL.createObjectURL(wasmBlob);
          this._blobUrls.push(wasmURL);
        } else {
          wasmURL = `data:application/wasm;base64,${inline.wasm}`;
        }

        // Release the 43 MB global reference immediately
        window.__FFINLINE = null;

        this._urls = { coreURL: '__core__', wasmURL, classWorkerURL };
        setFFmpegStatus('ready', 'Motor FFmpeg pronto');
        return this._urls;
      } catch (err) {
        this._urlsPromise = null;
        setFFmpegStatus('error', 'Falha ao carregar FFmpeg');
        if (err instanceof ConverCatError) throw err;
        throw new ConverCatError(
          ErrorCode.FFMPEG_LOAD_FAILED,
          'Falha ao carregar o motor FFmpeg. Se estiver offline, carregue uma vez online primeiro.',
          { cause: err }
        );
      }
    })();

    return this._urlsPromise;
  }

  _getSlot(slotIndex) {
    if (!this._slots.has(slotIndex)) {
      this._slots.set(slotIndex, { instancePromise: null, chain: Promise.resolve() });
    }
    return this._slots.get(slotIndex);
  }

  async _createWorkerInstance(onDownloadProgress) {
    if (!window.FFmpegWASM || typeof window.FFmpegWASM.FFmpeg !== 'function') {
      throw new ConverCatError(
        ErrorCode.FFMPEG_LOAD_FAILED,
        'Wrapper vendor/ffmpeg/ffmpeg.js não foi carregado.'
      );
    }

    const urls = await this._prepareUrls(onDownloadProgress);
    const ff = new window.FFmpegWASM.FFmpeg();
    const inst = {
      ff,
      logs: [],
      onProgress: null,
    };

    ff.on('progress', ({ progress }) => {
      if (inst.onProgress && Number.isFinite(progress)) {
        inst.onProgress(Math.max(0, Math.min(1, progress)));
      }
    });

    ff.on('log', ({ message }) => {
      if (typeof message === 'string') {
        inst.logs.push(message);
        if (inst.logs.length > 60) inst.logs.shift();
      }
    });

    // Guard load with timeout
    const loadTimer = new Promise((_, reject) =>
      setTimeout(
        () => reject(new ConverCatError(ErrorCode.FFMPEG_TIMEOUT, 'Tempo limite excedido ao iniciar o FFmpeg.')),
        LIMITS.FFMPEG_LOAD_TIMEOUT_MS
      )
    );

    await Promise.race([ff.load(urls), loadTimer]);
    return inst;
  }

  async _ensureSlotInstance(slotIndex, onDownloadProgress) {
    const slot = this._getSlot(slotIndex);
    if (!slot.instancePromise) {
      slot.instancePromise = this._createWorkerInstance(onDownloadProgress).catch((err) => {
        slot.instancePromise = null;
        throw err;
      });
    }
    return slot.instancePromise;
  }

  _resetSlot(slotIndex) {
    const slot = this._slots.get(slotIndex);
    if (!slot) return;
    const prev = slot.instancePromise;
    slot.instancePromise = null;
    if (prev) {
      prev
        .then((inst) => {
          try {
            inst.ff.terminate();
          } catch {
            // Ignore terminate errors
          }
        })
        .catch(() => {});
    }
  }

  /**
   * Execute an FFmpeg job exclusively on a worker slot (serialized by slot mutex).
   * Writes input file, executes args (with optional fallback args), reads output, and always cleans up VFS.
   *
   * @param {{
   *   slotIndex?: number,
   *   inputName: string,
   *   inputData: Uint8Array,
   *   outputName: string,
   *   args: string[],
   *   fallbackArgs?: string[] | null,
   *   signal?: AbortSignal,
   *   timeoutMs?: number,
   *   onDownloadProgress?: (p: number) => void,
   *   onStage?: (stage: string) => void,
   *   onProgress?: (p: number) => void,
   * }} job
   * @returns {Promise<{ data: Uint8Array, logs: string[], usedFallback: boolean }>}
   */
  runJob(job) {
    const slotIndex = job.slotIndex ?? 0;
    const slot = this._getSlot(slotIndex);

    const run = async () => {
      if (job.signal?.aborted) {
        throw new ConverCatError(ErrorCode.CANCELLED);
      }

      job.onStage?.(this._urls ? 'Iniciando FFmpeg…' : 'Baixando motor FFmpeg…');
      const inst = await this._ensureSlotInstance(slotIndex, (dlProg) => {
        job.onDownloadProgress?.(dlProg);
        job.onStage?.(`Baixando motor… ${Math.round(dlProg * 100)}%`);
      });

      if (job.signal?.aborted) {
        throw new ConverCatError(ErrorCode.CANCELLED);
      }

      const { ff } = inst;
      const timeoutMs = job.timeoutMs ?? LIMITS.FFMPEG_DEFAULT_TIMEOUT_MS;
      let timeoutHandle = null;
      let timedOut = false;

      const onAbort = () => {
        this._resetSlot(slotIndex);
      };
      job.signal?.addEventListener('abort', onAbort, { once: true });

      try {
        job.onStage?.('Preparando arquivo…');
        await ff.writeFile(job.inputName, job.inputData);

        if (job.signal?.aborted) {
          throw new ConverCatError(ErrorCode.CANCELLED);
        }

        const execWithTimeout = async (cmdArgs) => {
          inst.logs.length = 0;
          inst.onProgress = (p) => job.onProgress?.(p);

          return await new Promise((resolve, reject) => {
            timeoutHandle = setTimeout(() => {
              timedOut = true;
              this._resetSlot(slotIndex);
              reject(new ConverCatError(ErrorCode.FFMPEG_TIMEOUT));
            }, timeoutMs);

            ff.exec(cmdArgs)
              .then(resolve, reject)
              .finally(() => {
                clearTimeout(timeoutHandle);
                timeoutHandle = null;
              });
          });
        };

        job.onStage?.('Convertendo…');
        let exitCode = await execWithTimeout(job.args);
        let usedFallback = false;

        if (exitCode !== 0 && job.fallbackArgs && !job.signal?.aborted && !timedOut) {
          // Clean any partial output before retrying with fallback args
          try {
            await ff.deleteFile(job.outputName);
          } catch {
            // Ignore
          }
          job.onStage?.('Re-codificando…');
          job.onProgress?.(0);
          exitCode = await execWithTimeout(job.fallbackArgs);
          usedFallback = true;
        }

        if (job.signal?.aborted) {
          throw new ConverCatError(ErrorCode.CANCELLED);
        }

        if (exitCode !== 0) {
          const logsCopy = [...inst.logs];
          throw new ConverCatError(
            ErrorCode.FFMPEG_EXEC_FAILED,
            this._extractFriendlyFailure(logsCopy, job.outputName),
            { details: logsCopy.slice(-15).join('\n') }
          );
        }

        const outputData = await ff.readFile(job.outputName);
        if (!outputData || outputData.length === 0) {
          throw new ConverCatError(
            ErrorCode.FFMPEG_EXEC_FAILED,
            'A conversão terminou sem gerar dados válidos.'
          );
        }

        return {
          data: outputData instanceof Uint8Array ? outputData : new Uint8Array(outputData),
          logs: [...inst.logs],
          usedFallback,
        };
      } catch (err) {
        if (timedOut) {
          throw new ConverCatError(ErrorCode.FFMPEG_TIMEOUT);
        }
        if (job.signal?.aborted) {
          throw new ConverCatError(ErrorCode.CANCELLED);
        }
        const rawMsg = String(err?.message || err || '');
        if (/abort|memory|OOM|terminate|out of bounds/i.test(rawMsg)) {
          this._resetSlot(slotIndex);
          throw new ConverCatError(ErrorCode.OUT_OF_MEMORY, undefined, { cause: err, details: rawMsg });
        }
        throw err;
      } finally {
        clearTimeout(timeoutHandle);
        inst.onProgress = null;
        job.signal?.removeEventListener('abort', onAbort);

        // Only delete VFS files if the worker wasn't terminated/reset
        if (slot.instancePromise) {
          try {
            await ff.deleteFile(job.inputName);
          } catch {
            // Ignore cleanup errors
          }
          try {
            await ff.deleteFile(job.outputName);
          } catch {
            // Ignore cleanup errors
          }
        }
      }
    };

    const next = slot.chain.then(run, run);
    // Keep chain alive regardless of individual job rejections
    slot.chain = next.catch(() => {});
    return next;
  }

  _extractFriendlyFailure(logs, outputName) {
    const joined = logs.join('\n');
    const isAudioTarget = /\.(mp3|wav)$/i.test(outputName);

    if (/does not contain any stream|matches no streams|output file .* does not contain/i.test(joined)) {
      return isAudioTarget
        ? 'Este arquivo não possui faixa de áudio para extrair.'
        : 'Nenhuma faixa de vídeo compatível foi encontrada neste arquivo.';
    }
    if (/invalid data found when processing input/i.test(joined)) {
      return 'O arquivo de entrada parece estar corrompido ou em um formato inválido.';
    }
    if (/decoder.*not found|unknown decoder|unsupported codec/i.test(joined)) {
      return 'Codec de entrada não suportado por esta compilação do FFmpeg.';
    }

    const errorLine = logs
      .filter((line) => /error|invalid|unsupported|failed|no such/i.test(line))
      .pop();

    return errorLine
      ? `FFmpeg: ${errorLine.slice(0, 140)}`
      : 'O FFmpeg não conseguiu converter este arquivo.';
  }

  /**
   * Terminate all active FFmpeg workers (e.g. batch cancellation).
   */
  terminateAll() {
    for (const slotIndex of this._slots.keys()) {
      this._resetSlot(slotIndex);
    }
  }

  /**
   * Full disposal including Blob URLs (called on page unload if needed).
   */
  dispose() {
    this.terminateAll();
    for (const url of this._blobUrls.splice(0)) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore
      }
    }
    this._urls = null;
    this._urlsPromise = null;
  }
}

export const ffmpegService = new FFmpegService();
