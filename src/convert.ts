import { compress, type CompressMime } from './compress';

const MIME_MAP: Record<string, CompressMime> = {
  webp: 'image/webp',
  jpeg: 'image/jpeg',
  png: 'image/png',
};

export async function convert(
  input: Blob,
  targetFormat: 'webp' | 'jpeg' | 'png',
  quality = 0.82,
): Promise<Blob> {
  const bitmap = await createImageBitmap(input);
  const { width, height } = bitmap;
  bitmap.close();

  const file = input instanceof File ? input : new File([input], 'image', { type: input.type });
  const result = await compress(file, {
    width,
    height,
    mode: 'stretch',
    mimeType: MIME_MAP[targetFormat] ?? 'image/webp',
    quality,
    originalSize: 0,
    targetBytes: 0,
  });
  return result.blob;
}
