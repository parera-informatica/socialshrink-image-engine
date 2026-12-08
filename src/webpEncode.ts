type EncodeFn = (data: ImageData, opts?: { quality?: number }) => Promise<ArrayBuffer>;

let _encode: EncodeFn | null = null;
let _initFailed = false;

export async function webpEncodeWasm(
  imageData: ImageData,
  quality: number,
): Promise<Blob> {
  if (_initFailed) {
    throw new Error('WebP WASM init failed before, not retrying');
  }

  if (!_encode) {
    try {
      const mod = await import('@jsquash/webp/encode.js');
      _encode = mod.default as EncodeFn;
    } catch (err) {
      _initFailed = true;
      console.error('[webpEncode] Failed to load WASM module:', err);
      throw new Error(`WebP WASM load failed: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
    }
  }

  try {
    const buffer = await _encode(imageData, { quality: Math.round(quality * 100) });
    return new Blob([buffer], { type: 'image/webp' });
  } catch (err) {
    console.error('[webpEncode] Encode call failed:', err);
    throw new Error(`WebP WASM encode failed: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
  }
}
