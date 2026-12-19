import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/**
 * Generates platform application and tray icons from the transparent snowflake in `logo.svg`:
 * - `build/icon.icns` (macOS, 16..1024)
 * - `build/icon.ico`  (Windows, multi-size PNG-encoded ICO: 16..256)
 * - `build/icon.png`  (Linux & runtime window icon, 512x512)
 * - `build/tray-template*.png` (macOS menu bar template icons, 18px @1x / 36px @2x)
 * - `build/tray-win*.png`      (Windows / Linux tray icons, 16px @1x / 24px @1.5x / 32px @2x)
 *
 * Uses the installed Electron binary's Chromium engine for consistent SVG rendering at each size.
 */

const root = resolve(import.meta.dirname, '..');
const sourceSvgPath = join(root, 'logo.svg');
const monoSvgPath = join(root, 'logo-mono.svg');
const buildDir = join(root, 'build');
const rendererLogoPath = join(root, 'src/renderer/public/logo.svg');

/** Keep the snowflake transparent on every platform, with a badge only for unread tray icons. */
function buildTraySvg(svg, state, mono) {
  if (state === 'normal') return svg;
  if (state === 'offline') {
    return svg
      .replace('<g ', '<g opacity="0.58" ')
      .replace(/stroke="#[a-f0-9]+"/i, mono ? 'stroke="#000"' : 'stroke="#8490a1"');
  }
  const mark = svg.replace(/^<svg[^>]*>/i, '').replace(/<\/svg>\s*$/i, '');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">
    <defs>
      <mask id="unreadCut">
        <rect width="24" height="24" fill="#fff"/>
        <circle cx="19.75" cy="4.25" r="4" fill="#000"/>
      </mask>
    </defs>
    <g mask="url(#unreadCut)">${mark}</g>
    <circle cx="19.75" cy="4.25" r="2.75" fill="${mono ? '#000' : '#ef4444'}"/>
  </svg>`;
}

/** Encodes an array of `{ size, png: Buffer }` into a multi-resolution Windows `.ico` file. */
function encodeIco(entries) {
  const headerSize = 6;
  const dirEntrySize = 16;
  const header = Buffer.alloc(headerSize + dirEntrySize * entries.length);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(entries.length, 4);

  let offset = header.length;
  for (let i = 0; i < entries.length; i++) {
    const { size, png } = entries[i];
    const base = headerSize + i * dirEntrySize;
    header.writeUInt8(size >= 256 ? 0 : size, base);
    header.writeUInt8(size >= 256 ? 0 : size, base + 1);
    header.writeUInt8(0, base + 2); // color palette
    header.writeUInt8(0, base + 3); // reserved
    header.writeUInt16LE(1, base + 4); // color planes
    header.writeUInt16LE(32, base + 6); // bits per pixel
    header.writeUInt32LE(png.length, base + 8);
    header.writeUInt32LE(offset, base + 12);
    offset += png.length;
  }

  return Buffer.concat([header, ...entries.map((entry) => entry.png)]);
}

/** Encodes PNG buffers into a macOS `.icns` container when `iconutil` is unavailable. */
function encodeIcns(entries) {
  // Type codes for PNG-based ICNS icons (supported since macOS 10.7+).
  const chunks = entries.map(({ type, png }) => {
    const chunk = Buffer.alloc(8 + png.length);
    chunk.write(type, 0, 4, 'ascii');
    chunk.writeUInt32BE(8 + png.length, 4);
    png.copy(chunk, 8);
    return chunk;
  });
  const totalLength = 8 + chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const header = Buffer.alloc(8);
  header.write('icns', 0, 4, 'ascii');
  header.writeUInt32BE(totalLength, 4);
  return Buffer.concat([header, ...chunks]);
}

async function runRendererMode() {
  const { app, BrowserWindow } = await import('electron');
  const jobFile = process.env.PRIMERANIEVE_ICON_JOB;
  if (!jobFile) throw new Error('Missing PRIMERANIEVE_ICON_JOB');
  const jobs = JSON.parse(readFileSync(jobFile, 'utf8'));

  app.dock?.hide();
  await app.whenReady();

  const win = new BrowserWindow({
    width: 1024,
    height: 1024,
    show: false,
    webPreferences: { offscreen: true, sandbox: true },
  });

  await win.loadURL('data:text/html;charset=utf-8,<!doctype html><html><body></body></html>');

  for (const job of jobs) {
    const dataUrl = await win.webContents.executeJavaScript(
      `new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => {
          const canvas = document.createElement('canvas');
          canvas.width = ${job.size};
          canvas.height = ${job.size};
          const ctx = canvas.getContext('2d');
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(img, 0, 0, ${job.size}, ${job.size});
          resolve(canvas.toDataURL('image/png'));
        };
        img.onerror = () => reject(new Error('Failed to load SVG'));
        img.src = ${JSON.stringify(`data:image/svg+xml;base64,${Buffer.from(job.svg).toString('base64')}`)};
      })`,
    );
    const png = Buffer.from(dataUrl.replace(/^data:image\/png;base64,/, ''), 'base64');
    writeFileSync(job.output, png);
  }

  win.destroy();
  app.exit(0);
}

async function main() {
  if (process.versions.electron) {
    await runRendererMode();
    return;
  }

  const { default: electronBin } = await import('electron');
  const rawSvg = readFileSync(sourceSvgPath, 'utf8');
  const rawMonoSvg = rawSvg.replace(/stroke="#[a-f0-9]+"/i, 'stroke="#000"');
  const trayStates = [
    { key: 'normal', suffix: '' },
    { key: 'unread', suffix: '-unread' },
    { key: 'offline', suffix: '-offline' },
  ];
  const macTraySizes = [
    { suffix: '', size: 18 },
    { suffix: '@2x', size: 36 },
  ];
  const winTraySizes = [
    { suffix: '', size: 16 },
    { suffix: '@1.5x', size: 24 },
    { suffix: '@2x', size: 32 },
  ];

  const workDir = mkdtempSync(join(tmpdir(), 'primeranieve-icons-'));
  try {
    const iconsetDir = join(workDir, 'icon.iconset');
    mkdirSync(iconsetDir, { recursive: true });
    mkdirSync(buildDir, { recursive: true });
    mkdirSync(resolve(rendererLogoPath, '..'), { recursive: true });
    writeFileSync(rendererLogoPath, rawSvg);
    writeFileSync(monoSvgPath, rawMonoSvg);

    const macSizes = [
      { file: 'icon_16x16.png', size: 16 },
      { file: 'icon_16x16@2x.png', size: 32 },
      { file: 'icon_32x32.png', size: 32 },
      { file: 'icon_32x32@2x.png', size: 64 },
      { file: 'icon_128x128.png', size: 128 },
      { file: 'icon_128x128@2x.png', size: 256 },
      { file: 'icon_256x256.png', size: 256 },
      { file: 'icon_256x256@2x.png', size: 512 },
      { file: 'icon_512x512.png', size: 512 },
      { file: 'icon_512x512@2x.png', size: 1024 },
    ];
    const icoSizes = [16, 24, 32, 48, 64, 128, 256];

    const trayJobs = [
      ...trayStates.flatMap((state) => {
        const svg = buildTraySvg(rawMonoSvg, state.key, true);
        return macTraySizes.map(({ suffix, size }) => ({
          svg,
          size,
          output: join(buildDir, `tray-template${state.suffix}${suffix}.png`),
        }));
      }),
      ...trayStates.flatMap((state) => {
        const svg = buildTraySvg(rawSvg, state.key, false);
        return winTraySizes.map(({ suffix, size }) => ({
          svg,
          size,
          output: join(buildDir, `tray-win${state.suffix}${suffix}.png`),
        }));
      }),
    ];

    const jobs = [
      ...macSizes.map(({ file, size }) => ({ svg: rawSvg, size, output: join(iconsetDir, file) })),
      ...icoSizes.map((size) => ({ svg: rawSvg, size, output: join(workDir, `ico-${size}.png`) })),
      { svg: rawSvg, size: 512, output: join(buildDir, 'icon.png') },
      ...trayJobs,
    ];

    const jobFile = join(workDir, 'jobs.json');
    writeFileSync(jobFile, JSON.stringify(jobs));

    const result = spawnSync(String(electronBin), [import.meta.filename], {
      env: { ...process.env, PRIMERANIEVE_ICON_JOB: jobFile, ELECTRON_RUN_AS_NODE: undefined },
      stdio: 'inherit',
    });
    if (result.status !== 0) {
      throw new Error(`Electron icon renderer exited with status ${result.status}`);
    }

    // Windows .ico
    const icoEntries = icoSizes.map((size) => ({
      size,
      png: readFileSync(join(workDir, `ico-${size}.png`)),
    }));
    writeFileSync(join(buildDir, 'icon.ico'), encodeIco(icoEntries));

    // macOS .icns
    const icnsPath = join(buildDir, 'icon.icns');
    if (process.platform === 'darwin' && existsSync('/usr/bin/iconutil')) {
      execFileSync('/usr/bin/iconutil', ['-c', 'icns', iconsetDir, '-o', icnsPath]);
    } else {
      const icnsEntries = [
        { type: 'icp4', file: 'icon_16x16.png' },
        { type: 'icp5', file: 'icon_32x32.png' },
        { type: 'icp6', file: 'icon_32x32@2x.png' },
        { type: 'ic07', file: 'icon_128x128.png' },
        { type: 'ic08', file: 'icon_256x256.png' },
        { type: 'ic09', file: 'icon_512x512.png' },
        { type: 'ic10', file: 'icon_512x512@2x.png' },
        { type: 'ic11', file: 'icon_16x16@2x.png' },
        { type: 'ic12', file: 'icon_32x32@2x.png' },
        { type: 'ic13', file: 'icon_128x128@2x.png' },
        { type: 'ic14', file: 'icon_256x256@2x.png' },
      ].map(({ type, file }) => ({ type, png: readFileSync(join(iconsetDir, file)) }));
      writeFileSync(icnsPath, encodeIcns(icnsEntries));
    }

    console.log('Generated app icons and tray icons in build/');
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
