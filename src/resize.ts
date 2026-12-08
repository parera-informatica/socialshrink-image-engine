export async function resize(
  input: Blob,
  targetWidth: number,
  targetHeight: number,
  options?: { fit?: 'cover' | 'contain' | 'fill' },
): Promise<Blob> {
  const bitmap = await createImageBitmap(input);
  const canvas = document.createElement('canvas');
  canvas.width = targetWidth;
  canvas.height = targetHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Failed to get 2d context');

  const sw = bitmap.width;
  const sh = bitmap.height;
  const fit = options?.fit ?? 'cover';
  let dx = 0, dy = 0, dw = targetWidth, dh = targetHeight;

  if (fit === 'cover') {
    const s = Math.max(targetWidth / sw, targetHeight / sh);
    dw = sw * s; dh = sh * s;
    dx = (targetWidth - dw) / 2; dy = (targetHeight - dh) / 2;
  } else if (fit === 'contain') {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, targetWidth, targetHeight);
    const s = Math.min(targetWidth / sw, targetHeight / sh);
    dw = sw * s; dh = sh * s;
    dx = (targetWidth - dw) / 2; dy = (targetHeight - dh) / 2;
  }

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, dx, dy, dw, dh);
  bitmap.close();

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b && b.size > 0 ? resolve(b) : reject(new Error('resize failed'))),
      input.type || 'image/jpeg',
      0.92,
    );
  });
}
