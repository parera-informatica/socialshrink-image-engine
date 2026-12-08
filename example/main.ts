import { compress, type CompressMime } from '../src/index';

const input = document.querySelector<HTMLInputElement>('#file')!;
const out = document.querySelector<HTMLOutputElement>('#out')!;

function kb(bytes: number): string {
  return `${(bytes / 1024).toFixed(1)} KB`;
}

async function run(file: File, mimeType: CompressMime, targetBytes: number): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const { width, height } = bitmap;
  bitmap.close();
  const started = performance.now();
  const result = await compress(file, {
    width,
    height,
    mode: 'stretch',
    mimeType,
    quality: 0.8,
    originalSize: mimeType === file.type ? file.size : 0,
    targetBytes,
    lossyPng: true,
  });
  const label = targetBytes ? `${mimeType} to ${kb(targetBytes)}` : `${mimeType} at quality 80`;
  return `${label}: ${kb(file.size)} -> ${kb(result.blob.size)} (${result.finalWidth} x ${result.finalHeight}, ${Math.round(performance.now() - started)} ms)`;
}

input.addEventListener('change', async () => {
  const file = input.files?.[0];
  if (!file) return;
  const same = (['image/png', 'image/webp'].includes(file.type) ? file.type : 'image/jpeg') as CompressMime;
  out.textContent = 'Working...';
  const lines: string[] = [];
  for (const [mime, target] of [[same, 0], ['image/webp', 0], ['image/avif', 0], [same, 100 * 1024]] as Array<[CompressMime, number]>) {
    lines.push(await run(file, mime, target));
    out.textContent = lines.join('\n');
  }
  out.dataset.done = 'true';
});
