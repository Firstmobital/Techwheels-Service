// Cuts a page picture (JPEG) into wide, overlapping, enlarged strips, so that
// small handwriting and ticks on a photographed form can be read.
const WIDTH = 1500; // the model scales larger pictures down again
const STRIPS = 5;
const OVERLAP = 0.25; // of a strip, so that no line is only seen cut in half

export async function enlargedStrips(bytes) {
  const { default: jpeg } = await import("jpeg-js"); // agent host only
  const src = jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true, maxResolutionInMP: 40, maxMemoryUsageInMB: 512 });
  const step = src.height / STRIPS;
  const scale = WIDTH / src.width;
  const out = [];
  for (let n = 0; n < STRIPS; n++) {
    const top = Math.max(0, Math.round(step * (n - OVERLAP / 2)));
    const bottom = Math.min(src.height, Math.round(step * (n + 1 + OVERLAP / 2)));
    const height = Math.max(1, Math.round((bottom - top) * scale));
    const data = Buffer.alloc(WIDTH * height * 4);
    for (let y = 0; y < height; y++) {
      const fy = Math.min(src.height - 1, top + Math.max(0, (y + 0.5) / scale - 0.5));
      const y0 = Math.floor(fy), y1 = Math.min(src.height - 1, y0 + 1), wy = fy - y0;
      for (let x = 0; x < WIDTH; x++) {
        const fx = Math.min(src.width - 1, Math.max(0, (x + 0.5) / scale - 0.5));
        const x0 = Math.floor(fx), x1 = Math.min(src.width - 1, x0 + 1), wx = fx - x0;
        const a = (y0 * src.width + x0) * 4, b = (y0 * src.width + x1) * 4, c = (y1 * src.width + x0) * 4, d = (y1 * src.width + x1) * 4;
        const o = (y * WIDTH + x) * 4;
        for (let k = 0; k < 3; k++) {
          data[o + k] = (src.data[a + k] * (1 - wx) + src.data[b + k] * wx) * (1 - wy) + (src.data[c + k] * (1 - wx) + src.data[d + k] * wx) * wy;
        }
        data[o + 3] = 255;
      }
    }
    out.push(jpeg.encode({ data, width: WIDTH, height }, 85).data);
  }
  return out;
}
