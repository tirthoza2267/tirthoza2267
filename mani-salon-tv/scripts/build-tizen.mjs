#!/usr/bin/env node
// Build the Mani Salon TV Samsung Tizen app package (.wgt).
//
//   node scripts/build-tizen.mjs --server https://mani-salon-tv.<you>.workers.dev [--out dist/ManiSalonTV.wgt]
//
// Produces an UNSIGNED .wgt (a zip). Samsung TVs only install signed packages: the installer
// tool (Apps2Samsung, or Tizen Studio) signs it with YOUR Samsung certificate, which is tied to
// your TV's DUID. See README "Install the TV app".
//
// No dependencies: the zip is written with Node's built-in zlib.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const arg = (name) => {
  const i = args.indexOf('--' + name);
  return i >= 0 ? args[i + 1] : undefined;
};

const server = (arg('server') || process.env.MANI_SERVER || '').replace(/\/+$/, '');
const out = arg('out') || join(root, 'dist', 'ManiSalonTV.wgt');
if (!/^https:\/\/[^/\s]+$/.test(server) && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(server)) {
  console.error('Usage: node scripts/build-tizen.mjs --server https://your-site.workers.dev');
  console.error('The server must be an https:// origin with no path.');
  process.exit(1);
}

// index.html: generated from the browser TV page so the two can never drift apart.
let html = readFileSync(join(root, 'public', 'index.html'), 'utf8');
const swap = (from, to) => {
  if (!html.includes(from)) throw new Error('index.html changed; update build-tizen.mjs: ' + from);
  html = html.replace(from, to);
};
swap(
  '<script src="tv.js"></script>',
  [
    '<script src="$WEBAPIS/webapis/webapis.js"></script>', // Samsung product info + screensaver APIs
    '<script src="config.js"></script>',
    '<script src="loader.js"></script>',
  ].join('\n  '),
);

const config = `window.MANI_CONFIG = { server: ${JSON.stringify(server)}, builtAt: ${JSON.stringify(new Date().toISOString())} };\n`;

const brandDir = join(root, 'public', 'brand');
const brandFiles = [];
for (const f of ['fonts/cormorant-500.woff2', 'fonts/cormorant-600.woff2', 'fonts/inter-400.woff2', 'fonts/inter-600.woff2', 'fonts/OFL-LICENSES.txt', 'logo.png', 'splash-bg.jpg']) {
  try { brandFiles.push(['brand/' + f, readFileSync(join(brandDir, f))]); } catch (e) { if (f !== 'logo.png' && f !== 'splash-bg.jpg') throw e; }
}

const files = [
  ['config.xml', readFileSync(join(root, 'tizen', 'config.xml'))],
  ['icon.png', readFileSync(join(root, 'tizen', 'icon.png'))],
  ['index.html', Buffer.from(html)],
  ['config.js', Buffer.from(config)],
  ['loader.js', readFileSync(join(root, 'tizen', 'loader.js'))],
  ['tv.js', readFileSync(join(root, 'public', 'tv.js'))],
  ['tv.css', readFileSync(join(root, 'public', 'tv.css'))],
  ...brandFiles,
];

// ---- minimal zip writer (deflate, no zip64; the package is a few hundred KB)
const CRC_TABLE = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function dosTime(d) {
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

const now = dosTime(new Date());
const locals = [];
const centrals = [];
let offset = 0;
for (const [name, data] of files) {
  const nameBuf = Buffer.from(name, 'utf8');
  const comp = deflateRawSync(data, { level: 9 });
  const crc = crc32(data);

  const lh = Buffer.alloc(30);
  lh.writeUInt32LE(0x04034b50, 0);
  lh.writeUInt16LE(20, 4); // version needed
  lh.writeUInt16LE(0x0800, 6); // UTF-8 names
  lh.writeUInt16LE(8, 8); // deflate
  lh.writeUInt16LE(now.time, 10);
  lh.writeUInt16LE(now.date, 12);
  lh.writeUInt32LE(crc, 14);
  lh.writeUInt32LE(comp.length, 18);
  lh.writeUInt32LE(data.length, 22);
  lh.writeUInt16LE(nameBuf.length, 26);
  locals.push(lh, nameBuf, comp);

  const ch = Buffer.alloc(46);
  ch.writeUInt32LE(0x02014b50, 0);
  ch.writeUInt16LE(0x0314, 4); // made by: unix, v2.0
  ch.writeUInt16LE(20, 6);
  ch.writeUInt16LE(0x0800, 8);
  ch.writeUInt16LE(8, 10);
  ch.writeUInt16LE(now.time, 12);
  ch.writeUInt16LE(now.date, 14);
  ch.writeUInt32LE(crc, 16);
  ch.writeUInt32LE(comp.length, 20);
  ch.writeUInt32LE(data.length, 24);
  ch.writeUInt16LE(nameBuf.length, 28);
  ch.writeUInt32LE((0o100644 << 16) >>> 0, 38); // -rw-r--r--
  ch.writeUInt32LE(offset, 42);
  centrals.push(ch, nameBuf);

  offset += lh.length + nameBuf.length + comp.length;
}
const centralBuf = Buffer.concat(centrals);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0);
end.writeUInt16LE(files.length, 8);
end.writeUInt16LE(files.length, 10);
end.writeUInt32LE(centralBuf.length, 12);
end.writeUInt32LE(offset, 16);

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, Buffer.concat([...locals, centralBuf, end]));
console.log(`Built ${out} for server ${server} (${files.length} files, unsigned)`);
