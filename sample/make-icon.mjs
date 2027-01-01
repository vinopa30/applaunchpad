// Draws the sample app's icon: a sprout on a plain ground, 1024x1024, no transparency.
// Run it again only to change the icon: node sample/make-icon.mjs
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024">
  <rect width="1024" height="1024" fill="#1f5c46"/>
  <ellipse cx="512" cy="840" rx="330" ry="90" fill="#7a4a2b"/>
  <rect x="487" y="430" width="50" height="400" rx="25" fill="#9bd65a"/>
  <ellipse cx="350" cy="430" rx="190" ry="105" transform="rotate(30 350 430)" fill="#b7e86f"/>
  <ellipse cx="674" cy="350" rx="190" ry="105" transform="rotate(-35 674 350)" fill="#9bd65a"/>
  <circle cx="760" cy="180" r="80" fill="#ffd54a"/>
</svg>`;

await sharp(Buffer.from(svg)).removeAlpha().png()
  .toFile(fileURLToPath(new URL('./template/art/icon.png', import.meta.url)));
