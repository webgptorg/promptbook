/**
 * Generate checked-in PWA icon assets from the unmodified Promptbook cube vector.
 *
 * Usage (Node.js and Inkscape installed; build-time only):
 *   node scripts/generate-pwa-icons.mjs <path-to-engine-ui-src/assets/favicon.svg> src/app/web/pwa-assets
 *
 * Source: webgptorg/app, apps/engine-ui/src/assets/favicon.svg,
 * last changed in ecd03aba03bde429f0a5c240f7cad72693dc5d4c.
 * Paths and transforms are unchanged. Only the fill and scale are adapted for
 * launcher icons, whose colors must not vary with page color scheme.
 */
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

const [source, output] = process.argv.slice(2);
if (!source || !output) throw new Error('Provide the favicon SVG path and output directory');
const originalSvg = readFileSync(source, 'utf8');
if (!originalSvg.includes('viewBox="0 0 128 128"')) throw new Error('Unexpected favicon artboard');
const paths = (originalSvg.match(/<path\b[^>]*\/>/g) || []).map((path) =>
  path.replace(/fill="[^"]*"/, 'fill="#FFFFFF"'),
).join('');
if ((paths.match(/<path\b/g) || []).length !== 3) throw new Error('Unexpected favicon path count');
const temp = mkdtempSync(join(tmpdir(), 'promptbook-pwa-icons-'));
mkdirSync(output, { recursive: true });

try {
  for (const [name, size, scale] of [
    ['icon-192-v1.png', 192, 0.8],
    ['icon-512-v1.png', 512, 0.8],
    ['icon-maskable-512-v1.png', 512, 0.625],
  ]) {
    // At 0.625 scale, the source logo's 103.923 x 120 bounding box fits
    // inside the circle of radius 51.2 (40% of the 128-unit artboard):
    // sqrt(51.9615² + 60²) * 0.625 = 49.61.
    const inset = (128 - 128 * scale) / 2;
    const iconSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128"><rect width="128" height="128" fill="#17386C"/><g transform="translate(${inset} ${inset}) scale(${scale})">${paths}</g></svg>`;
    const svgPath = join(temp, name + '.svg');
    writeFileSync(svgPath, iconSvg);
    execFileSync('inkscape', [svgPath, '--export-filename=' + join(output, name), '--export-width=' + size, '--export-height=' + size], { stdio: 'pipe' });
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}
