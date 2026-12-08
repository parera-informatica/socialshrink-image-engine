export interface CompressRequest {
  id: string;
  imageBitmap: ImageBitmap;
  targetW: number;
  targetH: number;
  mode: 'cover' | 'contain' | 'stretch';
  mimeType: 'image/jpeg' | 'image/webp' | 'image/png' | 'image/avif';
  quality: number;
  originalSize: number;
  targetBytes: number;
  lossyPng?: boolean;
}

export interface CompressResponse {
  id: string;
  blob: Blob;
  usedMime: string;
  finalQuality: number;
  hitTarget: boolean;
}

export interface CompressErrorResponse {
  id: string;
  error: string;
}

self.onmessage = async ({ data }: MessageEvent<CompressRequest>) => {
  const { id, imageBitmap, targetW, targetH, mode, mimeType, quality, originalSize, targetBytes, lossyPng } = data;
  try {
    const result = await processImage(
      imageBitmap, targetW, targetH, mode, mimeType, quality,
      originalSize || 0, targetBytes || 0, !!lossyPng,
    );
    self.postMessage({
      id,
      blob: result.blob,
      usedMime: result.usedMime,
      finalQuality: result.finalQuality,
      hitTarget: result.hitTarget,
    } satisfies CompressResponse);
  } catch (err) {
    self.postMessage({
      id,
      error: err instanceof Error ? err.message : String(err),
    } satisfies CompressErrorResponse);
  } finally {
    try { imageBitmap.close(); } catch {}
  }
};

type WasmEncode = (data: ImageData, opts?: Record<string, unknown>) => Promise<ArrayBuffer>;
type PngOptimise = (data: ArrayBuffer, opts?: Record<string, unknown>) => Promise<ArrayBuffer>;
interface Upng { encode(frames: ArrayBuffer[], w: number, h: number, colors: number): ArrayBuffer }

const PNG_STEPS = [256, 128, 64, 32, 16];
const OXIPNG_MAX_PIXELS = 6_000_000;

let nativeWebp: boolean | null = null;
let webpEncode: WasmEncode | null = null;
let jpegEncode: WasmEncode | null = null;
let avifEncode: WasmEncode | null = null;
let pngOptimise: PngOptimise | null = null;
let upng: Upng | null = null;
let mozFailed = false;
let pngFailed = false;

async function canEncodeWebpNatively(): Promise<boolean> {
  if (nativeWebp === null) {
    try {
      const probe = await new OffscreenCanvas(2, 2).convertToBlob({ type: 'image/webp', quality: 0.8 });
      nativeWebp = probe.type === 'image/webp';
    } catch {
      nativeWebp = false;
    }
  }
  return nativeWebp;
}

function pngColorsFor(quality: number): number {
  if (quality >= 0.995) return 0;
  if (quality >= 0.7) return 256;
  if (quality >= 0.55) return 128;
  if (quality >= 0.4) return 64;
  return 32;
}

async function encodeMozJpeg(pixels: ImageData, quality: number): Promise<Blob> {
  if (!jpegEncode) jpegEncode = (await import('@jsquash/jpeg/encode.js')).default as WasmEncode;
  const buffer = await jpegEncode(pixels, { quality: Math.max(1, Math.min(100, Math.round(quality * 100))) });
  return new Blob([buffer], { type: 'image/jpeg' });
}

async function encodeAvif(pixels: ImageData, quality: number): Promise<Blob> {
  if (!avifEncode) avifEncode = (await import('@jsquash/avif/encode.js')).default as WasmEncode;
  const buffer = await avifEncode(pixels, { quality: Math.max(1, Math.min(100, Math.round(quality * 70))), speed: 8 });
  return new Blob([buffer], { type: 'image/avif' });
}

async function encodePalettePng(pixels: ImageData, colors: number): Promise<Blob> {
  if (!upng) {
    const scope = globalThis as unknown as { window?: unknown; pako?: unknown };
    scope.window ??= globalThis;
    scope.pako ??= ((await import('pako')) as unknown as { default: unknown }).default;
    upng = ((await import('upng-js')) as unknown as { default: Upng }).default;
  }
  const source = pixels.data.buffer.slice(pixels.data.byteOffset, pixels.data.byteOffset + pixels.data.byteLength) as ArrayBuffer;
  let bytes = upng.encode([source], pixels.width, pixels.height, colors);
  if (pixels.width * pixels.height <= OXIPNG_MAX_PIXELS) {
    try {
      if (!pngOptimise) pngOptimise = (await import('@jsquash/oxipng/optimise.js')).default as unknown as PngOptimise;
      const smaller = await pngOptimise(bytes, { level: 2, interlace: false, optimiseAlpha: true });
      if (smaller.byteLength < bytes.byteLength) bytes = smaller;
    } catch {
      pngOptimise = null;
    }
  }
  return new Blob([bytes], { type: 'image/png' });
}

interface Encoder {
  (quality: number, fast?: boolean): Promise<Blob>;
  png(colors: number): Promise<Blob>;
}

function makeEncoder(canvas: OffscreenCanvas, ctx: OffscreenCanvasRenderingContext2D, mimeType: string, lossyPng: boolean): Encoder {
  let pixels: ImageData | null = null;
  const read = () => (pixels ??= ctx.getImageData(0, 0, canvas.width, canvas.height));
  const native = (quality: number) => canvas.convertToBlob({ type: mimeType, quality });

  const png = async (colors: number): Promise<Blob> => {
    if (pngFailed) return native(1);
    try {
      return await encodePalettePng(read(), colors);
    } catch {
      pngFailed = true;
      return native(1);
    }
  };

  const encode = (async (quality: number, fast = false): Promise<Blob> => {
    if (mimeType === 'image/jpeg') {
      if (fast || mozFailed) return native(quality);
      try {
        return await encodeMozJpeg(read(), quality);
      } catch {
        mozFailed = true;
        return native(quality);
      }
    }
    if (mimeType === 'image/avif') return encodeAvif(read(), quality);
    if (mimeType === 'image/png') return lossyPng ? png(pngColorsFor(quality)) : native(1);
    const tuned = quality >= 0.995 ? quality : quality * 0.92;
    if (await canEncodeWebpNatively()) return native(tuned);
    if (!webpEncode) webpEncode = (await import('@jsquash/webp/encode.js')).default as WasmEncode;
    const buffer = await webpEncode(read(), { quality: Math.round(tuned * 100) });
    return new Blob([buffer], { type: 'image/webp' });
  }) as Encoder;
  encode.png = png;
  return encode;
}

interface ProcessResult {
  blob: Blob;
  usedMime: string;
  finalQuality: number;
  hitTarget: boolean;
}

async function searchQuality(
  encode: Encoder,
  targetBytes: number,
  rounds: number,
  fast: boolean,
): Promise<{ blob: Blob | null; quality: number }> {
  let low = 0.30;
  let high = 0.95;
  let best: Blob | null = null;
  let bestQ = 0;
  for (let i = 0; i < rounds; i++) {
    const mid = (low + high) / 2;
    const blob = await encode(mid, fast);
    if (blob.size <= targetBytes) {
      best = blob;
      bestQ = mid;
      low = mid;
    } else {
      high = mid;
    }
  }
  return { blob: best, quality: bestQ };
}

async function hitTargetSize(encode: Encoder, mimeType: string, targetBytes: number, lossyPng: boolean): Promise<{ blob: Blob; quality: number }> {
  if (mimeType === 'image/png') {
    if (!lossyPng) return { blob: await encode(1), quality: 1 };
    let last: Blob | null = null;
    for (const colors of PNG_STEPS) {
      last = await encode.png(colors);
      if (last.size <= targetBytes) return { blob: last, quality: colors / 256 };
    }
    return { blob: last!, quality: 16 / 256 };
  }

  if (mimeType === 'image/jpeg' && !mozFailed) {
    const rough = await searchQuality(encode, targetBytes, 7, true);
    let quality = rough.blob ? rough.quality : 0.30;
    let best = await encode(quality);
    if (best.size > targetBytes && rough.blob) return { blob: rough.blob, quality };
    for (let climb = 0; climb < 3 && quality < 0.95; climb++) {
      const next = Math.min(0.95, quality + 0.05);
      const blob = await encode(next);
      if (blob.size > targetBytes) break;
      best = blob;
      quality = next;
    }
    return { blob: best, quality };
  }

  const found = await searchQuality(encode, targetBytes, mimeType === 'image/avif' ? 4 : 7, false);
  if (found.blob) return { blob: found.blob, quality: found.quality };
  return { blob: await encode(0.30), quality: 0.30 };
}

async function processImage(
  bitmap: ImageBitmap,
  targetW: number,
  targetH: number,
  mode: 'cover' | 'contain' | 'stretch',
  mimeType: string,
  quality: number,
  originalSize: number,
  targetBytes: number,
  lossyPng: boolean,
): Promise<ProcessResult> {
  const canvas = new OffscreenCanvas(targetW, targetH);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Failed to get 2d context from OffscreenCanvas');

  drawWithMode(ctx, bitmap, targetW, targetH, mode);
  const encode = makeEncoder(canvas, ctx, mimeType, lossyPng);

  const searchable = mimeType !== 'image/png' || lossyPng;

  if (targetBytes > 0 && searchable) {
    const { blob, quality: found } = await hitTargetSize(encode, mimeType, targetBytes, lossyPng);
    if (originalSize > 0 && blob.size >= originalSize) {
      return { blob, usedMime: mimeType, finalQuality: found, hitTarget: false };
    }
    return { blob, usedMime: mimeType, finalQuality: found, hitTarget: blob.size <= targetBytes };
  }

  let blob = await encode(quality);
  if (!blob || blob.size === 0) throw new Error(`convertToBlob failed for ${mimeType}`);

  if (originalSize > 0 && blob.size > originalSize && mimeType !== 'image/png') {
    let q = Math.max(0.50, quality - 0.10);
    for (let attempt = 0; attempt < 3 && blob.size > originalSize && q >= 0.50; attempt++) {
      const retry = await encode(q);
      if (retry && retry.size > 0 && retry.size < blob.size) blob = retry;
      q = Math.max(0.50, q - 0.10);
    }
  }

  if (mimeType === 'image/webp' && blob.type !== 'image/webp') {
    throw new Error('WEBP_NOT_SUPPORTED_IN_WORKER');
  }

  return { blob, usedMime: mimeType, finalQuality: quality, hitTarget: true };
}

function drawWithMode(
  ctx: OffscreenCanvasRenderingContext2D,
  bitmap: ImageBitmap,
  w: number,
  h: number,
  mode: 'cover' | 'contain' | 'stretch',
): void {
  const sw = bitmap.width;
  const sh = bitmap.height;
  let dx = 0;
  let dy = 0;
  let dw = w;
  let dh = h;

  if (mode === 'cover') {
    const s = Math.max(w / sw, h / sh);
    dw = sw * s;
    dh = sh * s;
    dx = (w - dw) / 2;
    dy = (h - dh) / 2;
  } else if (mode === 'contain') {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    const s = Math.min(w / sw, h / sh);
    dw = sw * s;
    dh = sh * s;
    dx = (w - dw) / 2;
    dy = (h - dh) / 2;
  }

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, dx, dy, dw, dh);
}
