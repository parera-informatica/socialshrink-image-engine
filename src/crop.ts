export interface CropOffset {
  x: number;
  y: number;
}

export async function cropToRatio(
  file: Blob,
  targetW: number,
  targetH: number,
  offset: CropOffset = { x: 0, y: 0 },
): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const sw = bitmap.width;
  const sh = bitmap.height;

  const targetRatio = targetW / targetH;
  const sourceRatio = sw / sh;

  let cropW: number, cropH: number;
  if (sourceRatio > targetRatio) {
    cropH = sh;
    cropW = Math.round(sh * targetRatio);
  } else {
    cropW = sw;
    cropH = Math.round(sw / targetRatio);
  }

  let sx = Math.round((sw - cropW) / 2);
  let sy = Math.round((sh - cropH) / 2);

  const maxShiftX = Math.floor((sw - cropW) / 2);
  const maxShiftY = Math.floor((sh - cropH) / 2);
  sx += Math.round(offset.x * maxShiftX);
  sy += Math.round(offset.y * maxShiftY);
  sx = Math.max(0, Math.min(sw - cropW, sx));
  sy = Math.max(0, Math.min(sh - cropH, sy));

  const result = steppedDownscale(bitmap, sx, sy, cropW, cropH, targetW, targetH);
  bitmap.close();

  return new Promise<Blob>((resolve, reject) => {
    result.toBlob(
      (b) => (b && b.size > 0 ? resolve(b) : reject(new Error('crop toBlob failed'))),
      'image/png',
    );
  });
}

export async function cropRect(
  file: Blob,
  rect: { x: number; y: number; w: number; h: number },
  type = 'image/png',
): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const x = Math.round(Math.max(0, rect.x));
  const y = Math.round(Math.max(0, rect.y));
  const w = Math.round(Math.min(rect.w, bitmap.width - x));
  const h = Math.round(Math.min(rect.h, bitmap.height - y));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, x, y, w, h, 0, 0, w, h);
  bitmap.close();

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b && b.size > 0 ? resolve(b) : reject(new Error('crop toBlob failed'))),
      type,
      0.92,
    );
  });
}

function steppedDownscale(
  source: ImageBitmap,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  targetW: number,
  targetH: number,
): HTMLCanvasElement {
  if (sw <= targetW * 2 && sh <= targetH * 2) {
    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d')!;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, sx, sy, sw, sh, 0, 0, targetW, targetH);
    return canvas;
  }

  const halfW = Math.round(sw / 2);
  const halfH = Math.round(sh / 2);
  const step = document.createElement('canvas');
  step.width = halfW;
  step.height = halfH;
  const stepCtx = step.getContext('2d')!;
  stepCtx.imageSmoothingEnabled = true;
  stepCtx.imageSmoothingQuality = 'high';
  stepCtx.drawImage(source, sx, sy, sw, sh, 0, 0, halfW, halfH);

  let current = step;
  let curW = halfW;
  let curH = halfH;

  while (curW > targetW * 2 && curH > targetH * 2) {
    const nextW = Math.round(curW / 2);
    const nextH = Math.round(curH / 2);
    const next = document.createElement('canvas');
    next.width = nextW;
    next.height = nextH;
    const nextCtx = next.getContext('2d')!;
    nextCtx.imageSmoothingEnabled = true;
    nextCtx.imageSmoothingQuality = 'high';
    nextCtx.drawImage(current, 0, 0, curW, curH, 0, 0, nextW, nextH);
    current = next;
    curW = nextW;
    curH = nextH;
  }

  const final = document.createElement('canvas');
  final.width = targetW;
  final.height = targetH;
  const finalCtx = final.getContext('2d')!;
  finalCtx.imageSmoothingEnabled = true;
  finalCtx.imageSmoothingQuality = 'high';
  finalCtx.drawImage(current, 0, 0, curW, curH, 0, 0, targetW, targetH);
  return final;
}
