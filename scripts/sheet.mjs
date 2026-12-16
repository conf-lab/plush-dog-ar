// 미리보기 그림 여러 장을 한 장으로 붙인다(검토용). 사용: node scripts/sheet.mjs <출력.png> <그림...>
import sharp from 'sharp';
const [out, ...files] = process.argv.slice(2);
const metas = await Promise.all(files.map((f) => sharp(f).metadata()));
const h = 400;
const ws = metas.map((m) => Math.round((m.width / m.height) * h));
const comps = [];
let x = 0;
for (let i = 0; i < files.length; i++) {
  comps.push({ input: await sharp(files[i]).resize(ws[i], h).toBuffer(), left: x, top: 0 });
  x += ws[i];
}
await sharp({ create: { width: x, height: h, channels: 3, background: '#ffffff' } }).composite(comps).png().toFile(out);
