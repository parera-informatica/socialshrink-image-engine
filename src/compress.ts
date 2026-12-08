import type { CompressResponse, CompressErrorResponse } from './compress.worker';

export type CompressMime = 'image/jpeg' | 'image/webp' | 'image/png' | 'image/avif';

let _webpSupported: boolean | null = null;

export function canEncodeWebP(): boolean {
  if (_webpSupported !== null) return _webpSupported;
  try {
    const c = document.createElement('canvas');
    c.width = 1;
    c.height = 1;
    _webpSupported = c.toDataURL('image/webp').startsWith('data:image/webp');
  } catch {
    _webpSupported = false;
  }
  return _webpSupported;
}

export interface CompressOptions {
  width: number;
  height: number;
  mode: 'cover' | 'contain' | 'stretch';
  mimeType: CompressMime;
  quality: number;
  originalSize: number;
  targetBytes: number;
  lossyPng?: boolean;
}

export interface CompressResult {
  blob: Blob;
  usedMime: string;
  finalQuality: number;
  hitTarget: boolean;
  alreadyOptimized: boolean;
  finalWidth: number;
  finalHeight: number;
}

let _seq = 0;

const STEP_DOWN = 0.85;
const STEP_UP = 1.18;
const MIN_SHORT_SIDE = 256;
const SAFETY_MARGIN = 0.90;

function workerSupported(): boolean {
  return typeof Worker !== 'undefined' && typeof OffscreenCanvas !== 'undefined';
}

function clampDims(w: number, h: number): { w: number; h: number } | null {
  if (Math.min(w, h) < MIN_SHORT_SIDE) return null;
  return { w, h };
}

export async function compress(
  file: File,
  options: CompressOptions,
  signal?: AbortSignal,
  onProgress?: (pct: number) => void,
): Promise<CompressResult> {
  signal?.throwIfAborted();
  onProgress?.(5);

  const bitmap = await createImageBitmap(file);
  bitmap.close();

  signal?.throwIfAborted();
  onProgress?.(10);

  let curW = options.width;
  let curH = options.height;
  let result = await compressSinglePass(file, { ...options, width: curW, height: curH }, signal, onProgress);

  const isTargetMode = options.targetBytes > 0;
  const isLossy = options.mimeType !== 'image/png' || !!options.lossyPng;

  if (!isTargetMode || !isLossy || result.hitTarget || result.alreadyOptimized) {
    onProgress?.(100);
    return result;
  }

  const ratio = options.targetBytes / result.blob.size;
  const estScale = Math.sqrt(ratio) * SAFETY_MARGIN;
  const estW = Math.max(1, Math.round(curW * estScale));
  const estH = Math.max(1, Math.round(curH * estScale));
  const estDims = clampDims(estW, estH);

  onProgress?.(35);
  signal?.throwIfAborted();

  let bestHit: CompressResult | null = null;

  if (estDims) {
    curW = estDims.w;
    curH = estDims.h;

    onProgress?.(40);
    result = await compressSinglePass(file, { ...options, width: curW, height: curH }, signal);

    if (result.hitTarget) {
      bestHit = result;

      for (let up = 0; up < 3; up++) {
        signal?.throwIfAborted();
        const upW = Math.round(curW * STEP_UP);
        const upH = Math.round(curH * STEP_UP);
        if (upW >= options.width && upH >= options.height) break;

        onProgress?.(50 + up * 10);
        const upResult = await compressSinglePass(file, { ...options, width: upW, height: upH }, signal);

        if (upResult.hitTarget) {
          bestHit = upResult;
          curW = upW;
          curH = upH;
        } else {
          break;
        }
      }
    }
  }

  if (!bestHit) {
    if (!estDims) {
      const aspect = options.width / options.height;
      if (aspect >= 1) {
        curH = MIN_SHORT_SIDE;
        curW = Math.round(MIN_SHORT_SIDE * aspect);
      } else {
        curW = MIN_SHORT_SIDE;
        curH = Math.round(MIN_SHORT_SIDE / aspect);
      }
      onProgress?.(60);
      signal?.throwIfAborted();
      result = await compressSinglePass(file, { ...options, width: curW, height: curH }, signal);
      if (result.hitTarget) bestHit = result;
    } else {
      let step = 0;
      while (!bestHit) {
        signal?.throwIfAborted();
        const nextW = Math.round(curW * STEP_DOWN);
        const nextH = Math.round(curH * STEP_DOWN);
        const nextDims = clampDims(nextW, nextH);

        if (!nextDims) {
          const aspect = options.width / options.height;
          let floorW: number, floorH: number;
          if (aspect >= 1) {
            floorH = MIN_SHORT_SIDE;
            floorW = Math.round(MIN_SHORT_SIDE * aspect);
          } else {
            floorW = MIN_SHORT_SIDE;
            floorH = Math.round(MIN_SHORT_SIDE / aspect);
          }
          onProgress?.(80);
          result = await compressSinglePass(file, { ...options, width: floorW, height: floorH }, signal);
          if (result.hitTarget) bestHit = result;
          break;
        }

        curW = nextDims.w;
        curH = nextDims.h;
        step++;
        onProgress?.(55 + Math.min(step * 5, 30));

        result = await compressSinglePass(file, { ...options, width: curW, height: curH }, signal);
        if (result.hitTarget) {
          bestHit = result;
          break;
        }
      }
    }
  }

  onProgress?.(100);
  return bestHit ?? result;
}

async function compressSinglePass(
  file: File,
  options: CompressOptions,
  signal?: AbortSignal,
  onProgress?: (pct: number) => void,
): Promise<CompressResult> {
  let workerResult: { blob: Blob; usedMime: string; finalQuality: number; hitTarget: boolean };

  const bitmap = await createImageBitmap(file);
  const origW = bitmap.width;
  const origH = bitmap.height;

  const _worker = workerSupported();

  if (_worker) {
    try {
      workerResult = await compressViaWorker(bitmap, options, signal, onProgress);
    } catch (err) {
      if (err instanceof Error && err.message === 'WEBP_NOT_SUPPORTED_IN_WORKER') {
        const fallbackBitmap = await createImageBitmap(file);
        workerResult = await compressMainThread(file, fallbackBitmap, options);
      } else {
        throw err;
      }
    }
  } else {
    workerResult = await compressMainThread(file, bitmap, options);
  }

  signal?.throwIfAborted();

  const actualDimsChanged = options.width !== origW || options.height !== origH;

  if (options.originalSize > 0 && !actualDimsChanged && workerResult.blob.size >= options.originalSize) {
    return {
      blob: file,
      usedMime: file.type || workerResult.usedMime,
      finalQuality: workerResult.finalQuality,
      hitTarget: workerResult.hitTarget,
      alreadyOptimized: true,
      finalWidth: origW,
      finalHeight: origH,
    };
  }

  return {
    ...workerResult,
    alreadyOptimized: false,
    finalWidth: options.width,
    finalHeight: options.height,
  };
}

function compressViaWorker(
  bitmap: ImageBitmap,
  options: CompressOptions,
  signal?: AbortSignal,
  onProgress?: (pct: number) => void,
): Promise<{ blob: Blob; usedMime: string; finalQuality: number; hitTarget: boolean }> {
  return new Promise((resolve, reject) => {
    const id = String(++_seq);

    const worker = new Worker(
      new URL('./compress.worker.ts', import.meta.url),
      { type: 'module' },
    );

    let settled = false;

    const cleanup = () => {
      settled = true;
      worker.terminate();
      signal?.removeEventListener('abort', onAbort);
    };

    const onAbort = () => {
      if (!settled) {
        cleanup();
        reject(new DOMException('Compression cancelled', 'AbortError'));
      }
    };

    signal?.addEventListener('abort', onAbort);

    worker.onmessage = ({ data }: MessageEvent<CompressResponse | CompressErrorResponse>) => {
      if (settled || data.id !== id) return;

      if ('error' in data) {
        cleanup();
        reject(new Error(data.error));
        return;
      }

      onProgress?.(90);
      cleanup();
      resolve({
        blob: data.blob,
        usedMime: data.usedMime,
        finalQuality: data.finalQuality,
        hitTarget: data.hitTarget,
      });
    };

    worker.onerror = (e) => {
      if (!settled) {
        cleanup();
        reject(new Error(e.message || 'Worker error'));
      }
    };

    onProgress?.(20);

    worker.postMessage(
      {
        id,
        imageBitmap: bitmap,
        targetW: options.width,
        targetH: options.height,
        mode: options.mode,
        mimeType: options.mimeType,
        quality: options.quality,
        originalSize: options.originalSize,
        targetBytes: options.targetBytes,
        lossyPng: options.lossyPng,
      },
      [bitmap],
    );

    onProgress?.(30);
  });
}

async function encodeBlob(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  mimeType: string,
  quality: number,
): Promise<Blob> {
  if (mimeType === 'image/webp' && !canEncodeWebP()) {
    try {
      const { webpEncodeWasm } = await import('./webpEncode');
      const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const blob = await webpEncodeWasm(imageData, quality);
      return blob;
    } catch (err) {
      console.error('[compress] encodeBlob: WebP WASM FAILED, falling back to JPEG:', err);
      return new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (b) => (b && b.size > 0 ? resolve(b) : reject(new Error('JPEG fallback failed'))),
          'image/jpeg',
          quality,
        );
      });
    }
  }

  if (mimeType === 'image/webp') {
  }
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b && b.size > 0 ? resolve(b) : reject(new Error('canvas.toBlob failed'))),
      mimeType,
      quality,
    );
  });
}

async function compressMainThread(
  file: File,
  bitmap: ImageBitmap,
  options: CompressOptions,
): Promise<{ blob: Blob; usedMime: string; finalQuality: number; hitTarget: boolean }> {
  const canvas = document.createElement('canvas');
  canvas.width = options.width;
  canvas.height = options.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Failed to get 2d context');

  const sw = bitmap.width;
  const sh = bitmap.height;
  let dx = 0, dy = 0, dw = options.width, dh = options.height;

  if (options.mode === 'cover') {
    const s = Math.max(options.width / sw, options.height / sh);
    dw = sw * s; dh = sh * s;
    dx = (options.width - dw) / 2; dy = (options.height - dh) / 2;
  } else if (options.mode === 'contain') {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, options.width, options.height);
    const s = Math.min(options.width / sw, options.height / sh);
    dw = sw * s; dh = sh * s;
    dx = (options.width - dw) / 2; dy = (options.height - dh) / 2;
  }

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, dx, dy, dw, dh);
  bitmap.close();

  const blob = await encodeBlob(canvas, ctx, options.mimeType, options.quality);
  const actualMime = blob.type || options.mimeType;

  let result = blob;
  if (options.originalSize > 0 && result.size > options.originalSize) {
    let q = Math.max(0.50, options.quality - 0.10);
    for (let attempt = 0; attempt < 3 && result.size > options.originalSize && q >= 0.50; attempt++) {
      const retry = await encodeBlob(canvas, ctx, options.mimeType, q);
      if (retry && retry.size > 0 && retry.size < result.size) result = retry;
      q = Math.max(0.50, q - 0.10);
    }
  }

  const finalMime = result.type || actualMime;

  return {
    blob: result,
    usedMime: finalMime,
    finalQuality: options.quality,
    hitTarget: options.targetBytes > 0 ? result.size <= options.targetBytes : true,
  };
}
