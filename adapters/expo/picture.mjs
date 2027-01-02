// Reading a screen picture: which step it shows, and the exact part of it that is wanted. Nothing is scaled.
import sharp from 'sharp';

const CELL = 12;
const BITS = 24;
export const MARKER = { w: CELL * BITS, h: CELL };
// the kit's colour around a box
const SURROUND = [255, 0, 255];

// A marker that names a step, with a fixed start and end so that a game's own picture is never taken for one.
export const markerAt = (x, y, step) => ({
  x, y, cell: CELL, bits: `1010${(step % 65536).toString(2).padStart(16, '0')}0101`,
});

const at = ({ data, w }, x, y) => data.subarray((y * w + x) * 3, (y * w + x) * 3 + 3);

// A PNG to { data, w, h }: three bytes a pixel, in sRGB, turned clockwise by `turn` degrees.
export async function decode(png, turn = 0) {
  const { data, info } = await sharp(png).removeAlpha().rotate(turn).raw().toBuffer({ resolveWithObject: true });
  return { data, w: info.width, h: info.height };
}

export function shows(picture, { x, y, cell, bits }) {
  return [...bits].every((bit, i) => {
    const px = x + i * cell + cell / 2;
    const py = y + cell / 2;
    if (px >= picture.w || py >= picture.h) return false;
    return at(picture, px, py).every((v) => (bit === '1' ? v > 180 : v < 75));
  });
}

const isSurround = (pixel) => SURROUND.every((v, i) => Math.abs(pixel[i] - v) < 40);

// Just outside the box must be the surround and just inside must not all be: the box is where it should be,
// to the pixel.
export function boxProblem(picture, { x, y, w, h }) {
  const across = [0.1, 0.5, 0.9].map((p) => x + Math.floor(w * p));
  const down = [0.1, 0.5, 0.9].map((p) => y + Math.floor(h * p));
  const sides = [
    ['top', across.map((px) => [px, y]), [0, -1]],
    ['bottom', across.map((px) => [px, y + h - 1]), [0, 1]],
    ['left', down.map((py) => [x, py]), [-1, 0]],
    ['right', down.map((py) => [x + w - 1, py]), [1, 0]],
  ];
  for (const [side, points, [dx, dy]] of sides) {
    const beyond = points.filter(([px, py]) => px + dx >= 0 && py + dy >= 0 && px + dx < picture.w && py + dy < picture.h);
    if (!beyond.every(([px, py]) => isSurround(at(picture, px + dx, py + dy)))) return `the scene is drawn past its ${side} edge`;
    if (points.every(([px, py]) => isSurround(at(picture, px, py)))) return `the scene does not reach its ${side} edge`;
  }
  return null;
}

// box null is the whole picture.
export function save(picture, box, file) {
  const whole = sharp(picture.data, { raw: { width: picture.w, height: picture.h, channels: 3 } });
  const part = box ? whole.extract({ left: box.x, top: box.y, width: box.w, height: box.h }) : whole;
  return part.png({ compressionLevel: 4 }).toFile(file);
}
