# socialshrink-image-engine

The image compressor I use on [socialshrink.app](https://socialshrink.app), pulled out into its own package.

Everything runs in the browser. The file never leaves the tab.

## why

Canvas `toBlob` is fine for a quick resize, but the files come out big and PNG barely shrinks at all. I wanted results close to TinyPNG or Squoosh without sending anybody's photos to a server, so this puts a few good encoders behind one function:

- MozJPEG for jpg
- palette PNG (UPNG) and then oxipng
- WebP, native when the browser can do it, wasm when it can't
- AVIF

There is also a "make it fit in N KB" mode. It lowers quality first and only starts shrinking the picture when that is not enough.

If the result would be heavier than the file you gave it, you get your file back.

## some numbers

Chrome on my MacBook, using the example page in this repo.

| file | output | before | after | time |
|---|---|---|---|---|
| screenshot 1440x900 | png, 256 colours | 345 KB | 101.6 KB | 1.1 s |
| same screenshot | webp q80 | 345 KB | 33.6 KB | 0.2 s |
| same screenshot | avif q80 | 345 KB | 35 KB | 0.6 s |
| phone photo 4000x3000 | jpg q80 | 1.89 MB | 1.49 MB | 4.7 s |
| same photo | avif q80 | 1.89 MB | 1.14 MB | 3.6 s |
| same photo | jpg, 100 KB limit | 1.89 MB | 89.7 KB (1760x1320) | 4.5 s |

The photo was already a compressed jpg, that is why q80 only takes a fifth off. With phone photos most of the weight is pixels you don't need.

## install

Not on npm yet. From git:

```bash
npm i github:parera-informatica/socialshrink-image-engine
```

## usage

```ts
import { compress } from 'socialshrink-image-engine';

const bitmap = await createImageBitmap(file);
const { width, height } = bitmap;
bitmap.close();

const result = await compress(file, {
  width,
  height,
  mode: 'stretch',
  mimeType: 'image/jpeg',
  quality: 0.8,
  originalSize: file.size,
  targetBytes: 0,
});

console.log(result.blob.size);
```

For a size limit set `targetBytes`, for example `100 * 1024`.

## options

- `width`, `height`: output size. Pass the original size to keep it.
- `mode`: `stretch`, `cover` or `contain`.
- `mimeType`: `image/jpeg`, `image/png`, `image/webp`, `image/avif`.
- `quality`: 0 to 1. I tuned the scale per codec so 0.8 looks about the same in all of them.
- `originalSize`: size of the input in bytes. Used for the "never make it bigger" check. Pass 0 if you are changing format.
- `targetBytes`: size limit in bytes, 0 to turn it off.
- `lossyPng`: `true` to reduce PNG to a palette. Without it PNG stays lossless.

Third and fourth arguments are an `AbortSignal` and a progress callback.

The result has `blob`, `usedMime`, `finalQuality`, `finalWidth`, `finalHeight`, `hitTarget` and `alreadyOptimized`.

There are also `convert`, `resize`, `cropToRatio`, `cropRect` and a tiny `zip` for downloading a batch.

## things to know

- It needs a bundler that understands `new Worker(new URL(...))`. I only use it with Vite. webpack 5 should work, I have not tried it.
- It ships `.ts` files. There is no build step.
- Encoders are wasm and load the first time you use them. If you only do jpg you never download the AVIF one.
- AVIF is slow on big photos.
- Animated GIF and WebP: only the first frame.
- Old Safari without `OffscreenCanvas` falls back to the browser encoders on the main thread.

## example

```bash
npm install
npm run example
```

## todo

- JPEG XL
- publish to npm
- real tests. For now I test by hand with the example page.

## license

MIT.

The encoders are not mine: [jSquash](https://github.com/jamsinclair/jSquash) (MozJPEG, libwebp, libavif and oxipng builds, Apache 2.0), [UPNG.js](https://github.com/photopea/UPNG.js) (MIT) and [pako](https://github.com/nodeca/pako) (MIT).
