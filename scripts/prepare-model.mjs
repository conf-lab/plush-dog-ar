// Blender가 뼈대를 넣은 헤롱이 GLB를 정리하고, 설계(9~14절, 23~24절)가 요구하는 조건을 점검한다.
// 사용: node scripts/prepare-model.mjs [원본.glb] [model.json] [출력 폴더]
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, prune } from '@gltf-transform/functions';
import { createHash } from 'node:crypto';
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [src = 'work/out3/herongi.glb', meta = 'work/out3/model.json', outDir = 'src/models'] = process.argv.slice(2);
// 시험용으로 PREP_LIMIT_BYTES로 줄일 수만 있다(늘릴 수는 없음).
const MAX_BYTES = 3 * 1024 * 1024;
const testLimit = Number(process.env.PREP_LIMIT_BYTES);
const LIMIT = Number.isSafeInteger(testLimit) && testLimit > 0 ? Math.min(testLimit, MAX_BYTES) : MAX_BYTES;
// 첫 클립이 쉬기여야 Scene Viewer가 앉은 모습을 보여 준다. 쓰다듬기(pet)·손(pawL·pawR)은 제자리 클립.
const CLIPS = ['idle', 'walk', 'run', 'fly', 'pet', 'pawL', 'pawR'];
const STILL = ['idle', 'pet', 'pawL', 'pawR'];

const fail = (m) => {
  throw new Error(m);
};
// model.json이 바로 이 GLB를 내보낼 때 함께 만든 것인지(예전 json과 새 GLB를 섞지 않았는지) 해시로 대조한다.
// 두 입력은 처음에 한 번만 읽고, 검사와 출력 모두 이 내용을 쓴다(도중에 파일이 바뀌어도 섞이지 않게).
const metaText = readFileSync(meta, 'utf8');
const m = JSON.parse(metaText);
const glb = readFileSync(src);
const sha = createHash('sha256').update(glb).digest('hex');
if (m.glbSha256 !== sha) fail('GLB와 model.json이 같은 내보내기 결과가 아닙니다(glbSha256 불일치).');

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const doc = await io.readBinary(new Uint8Array(glb.buffer, glb.byteOffset, glb.byteLength));
const root = doc.getRoot();
// 압축·정리(prune)가 대상 없는 채널을 조용히 지우기 전에 먼저 검사한다.
for (const a of root.listAnimations()) {
  for (const c of a.listChannels()) if (!c.getTargetNode()) fail(`대상 뼈가 없는 키: ${a.getName()} ${c.getTargetPath()}`);
}

// 털 텍스처는 Blender가 이미 1024 JPEG로 썼으므로 다시 압축하지 않는다(화질 손실 방지). 메시 압축도 쓰지 않는다.
await doc.transform(dedup(), prune());

// 첫 동작이 쉬기여야 Scene Viewer가 앉은 모습을 보여 준다(설계 12절).
// Blender는 이름순(fly 먼저)으로 쓰므로, 같은 내용의 동작을 CLIPS 순서대로 새로 만들고 옛것은 버린다.
const old = root.listAnimations();
if (old.map((a) => a.getName()).sort().join() !== [...CLIPS].sort().join()) fail(`동작 이름이 다릅니다: ${old.map((a) => a.getName())}`);
for (const name of CLIPS) {
  const a = old.find((x) => x.getName() === name);
  const b = doc.createAnimation(name);
  const map = new Map();
  for (const s of a.listSamplers()) {
    const t = doc.createAnimationSampler().setInput(s.getInput()).setOutput(s.getOutput()).setInterpolation(s.getInterpolation());
    map.set(s, t);
    b.addSampler(t);
  }
  for (const c of a.listChannels()) {
    b.addChannel(doc.createAnimationChannel().setTargetNode(c.getTargetNode()).setTargetPath(c.getTargetPath()).setSampler(map.get(c.getSampler())));
  }
}
for (const a of old) a.dispose();
const names = root.listAnimations().map((a) => a.getName());
if (names.join() !== CLIPS.join()) fail(`동작 순서가 다릅니다: ${names}`);

// 설계 14절: 이동은 골반(hips)만, 크기 키는 없음. Blender는 모든 뼈의 이동·크기를 정지 값 그대로 써 넣으므로,
// 정지 값과 같은 키는 지우고(효과 없음), 다른 값이 있으면 실패한다.
const same = (acc, rest) => {
  const el = [];
  for (let i = 0; i < acc.getCount(); i++) {
    acc.getElement(i, el);
    if (el.some((v, k) => !Number.isFinite(v) || !Number.isFinite(rest[k]) || Math.abs(v - rest[k]) > 1e-5)) return false;
  }
  return true;
};
// 아래 검사는 출력 값을 키프레임 값으로 읽으므로, 접선이 섞이는 CUBICSPLINE은 받지 않는다(Blender는 LINEAR로 씀).
// 키 시각은 0 이상·엄격히 증가, 값은 모두 유한, 키 수와 값 수가 맞아야 한다(glTF 규격).
// 채널마다 요구하는 형식(이동·크기 VEC3, 회전 VEC4, 모두 FLOAT)과 단위 길이 회전도 확인한다.
const SIZE = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
const EXPECT = { translation: 'VEC3', rotation: 'VEC4', scale: 'VEC3' };
const FLOAT = 5126;
for (const a of root.listAnimations()) {
  for (const c of a.listChannels()) {
    const s = c.getSampler();
    const path = c.getTargetPath();
    const interp = s.getInterpolation();
    if (!['LINEAR', 'STEP'].includes(interp)) fail(`지원하지 않는 보간: ${a.getName()} ${path} ${interp}`);
    const input = s.getInput();
    const output = s.getOutput();
    if (!input || !output || input.getCount() === 0) fail(`빈 키: ${a.getName()} ${path}`);
    if (!c.getTargetNode()) fail(`대상 뼈가 없는 키: ${a.getName()} ${path}`);
    if (input.getType() !== 'SCALAR' || input.getComponentType() !== FLOAT || input.getNormalized()) fail(`잘못된 키 시각 형식: ${a.getName()} ${path}`);
    if (!EXPECT[path] || output.getType() !== EXPECT[path] || output.getComponentType() !== FLOAT || output.getNormalized())
      fail(`잘못된 키 값 형식: ${a.getName()} ${path} ${output.getType()}`);
    let prev = -Infinity;
    for (let i = 0; i < input.getCount(); i++) {
      const t = input.getScalar(i);
      if (!Number.isFinite(t) || t < 0 || t <= prev) fail(`잘못된 키 시각: ${a.getName()} ${c.getTargetPath()}`);
      prev = t;
    }
    if (output.getCount() !== input.getCount()) fail(`키 수와 값 수가 다릅니다: ${a.getName()} ${c.getTargetPath()}`);
    const el = [];
    for (let i = 0; i < output.getCount(); i++) {
      output.getElement(i, el);
      if (el.length !== (SIZE[output.getType()] ?? -1) || !el.every(Number.isFinite)) fail(`잘못된 키 값: ${a.getName()} ${path}`);
      if (path === 'rotation' && Math.abs(Math.hypot(...el) - 1) > 1e-3) fail(`회전 값이 단위 길이가 아닙니다: ${a.getName()} ${c.getTargetNode().getName()}`);
    }
  }
}
let removed = 0;
for (const a of root.listAnimations()) {
  for (const c of a.listChannels()) {
    const path = c.getTargetPath();
    const node = c.getTargetNode();
    const name = node?.getName();
    if (path === 'translation' && name === 'hips') continue;
    if (path !== 'translation' && path !== 'scale') continue;
    const rest = path === 'scale' ? node.getScale() : node.getTranslation();
    if (!same(c.getSampler().getOutput(), rest)) fail(`${path === 'scale' ? '크기' : '골반 말고 이동'} 키가 움직입니다: ${a.getName()} ${name}`);
    const s = c.getSampler();
    c.dispose();
    // 같은 키를 다른 채널이 함께 쓰면 남겨 둔다.
    if (!a.listChannels().some((other) => other.getSampler() === s)) s.dispose();
    removed++;
  }
}
await doc.transform(prune());
console.log(`정지 값 그대로인 이동·크기 키 ${removed}개를 지웠습니다.`);
// model.json 값 검사(앱은 rMax·flyLift로 안전 거리와 부양 상쇄를 계산하므로).
for (const k of ['sitHeight', 'standLength', 'flyLift', 'rMax', 'reachMeasured', 'hipsMoveMax']) {
  if (!(Number.isFinite(m[k]) && m[k] > 0)) fail(`model.json 값이 이상합니다: ${k}=${m[k]}`);
}
if (Math.abs(m.sitHeight - 0.55) > 0.01) fail(`앉은 키가 0.55m가 아닙니다: ${m.sitHeight}`);
if (Math.abs(m.flyLift - 0.3 * m.sitHeight) > 1e-3) fail(`날기 부양이 앉은 키의 30%가 아닙니다: ${m.flyLift}`);
if (m.rMax < m.reachMeasured) fail(`외곽 상한이 실제 돌출보다 작습니다: ${m.rMax} < ${m.reachMeasured}`);
// 현실 모드 최소 거리에 쓰는 수평 돌출(설계 23.2): 0보다 크고 Rmax 이하.
if (!(Number.isFinite(m.reachH) && m.reachH > 0 && m.reachH <= m.rMax)) fail(`reachH가 이상합니다: ${m.reachH}`);
let hipsMove = 0;
for (const a of root.listAnimations()) {
  const name = a.getName();
  const clip = m.clips?.[name];
  const okSpeed = clip && Number.isFinite(clip.speed) && (STILL.includes(name) ? clip.speed === 0 : clip.speed > 0);
  if (!okSpeed || !Number.isFinite(clip.seconds) || clip.seconds <= 0) fail(`model.json 동작 정보가 잘못됐습니다: ${name}`);
  let end = 0;
  for (const s of a.listSamplers()) end = Math.max(end, s.getInput().getMax([])[0]);
  if (!Number.isFinite(end) || end <= 0 || Math.abs(end - clip.seconds) > 1 / 24 + 1e-3) fail(`동작 길이가 다릅니다: ${a.getName()} GLB ${end}s, model.json ${clip.seconds}s`);
  for (const c of a.listChannels()) {
    // Rmax 상한은 뼈 회전 + 골반 이동만 가정한다(모프 가중치 등 다른 변형은 받지 않음).
    if (!['rotation', 'translation'].includes(c.getTargetPath())) fail(`받지 않는 변형 채널: ${a.getName()} ${c.getTargetPath()}`);
    if (c.getTargetPath() !== 'translation') continue;
    const rest = c.getTargetNode().getTranslation();
    const acc = c.getSampler().getOutput();
    const el = [];
    for (let i = 0; i < acc.getCount(); i++) {
      acc.getElement(i, el);
      hipsMove = Math.max(hipsMove, Math.hypot(el[0] - rest[0], el[1] - rest[1], el[2] - rest[2]));
    }
  }
}
if (!Number.isFinite(hipsMove) || Math.abs(hipsMove - m.hipsMoveMax) > 2e-3) fail(`골반 이동 최대가 다릅니다: GLB ${hipsMove}, model.json ${m.hipsMoveMax}`);
if (root.listMeshes().some((x) => x.listPrimitives().some((p) => p.listTargets().length))) fail('모프 타깃은 받지 않습니다.');

// 터치 캡슐(설계 24.1): 뼈 이름은 three.js가 정리한 이름(. : / [ ] 제거)과 같아야 하고, 부위마다 하나 이상.
const PARTS = ['head', 'body', 'ear', 'front', 'hind', 'tail'];
// 앱(Actor)은 스킨 메시 skeleton.bones에서 찾으므로, 노드 전체가 아니라 스킨의 관절(joints)에 있어야 한다.
const skins = root.listSkins();
if (skins.length !== 1) fail(`스킨이 하나가 아닙니다: ${skins.length}`);
const boneNames = new Set(skins[0].listJoints().map((n) => n.getName().replace(/[.:/[\]]/g, '')));
if (!Array.isArray(m.touch) || m.touch.length === 0) fail('터치 캡슐이 없습니다.');
for (const c of m.touch) {
  const vec = (v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
  if (!boneNames.has(c.bone) || !PARTS.includes(c.part) || !vec(c.a) || !vec(c.b) || !(Number.isFinite(c.r) && c.r > 0 && c.r < 0.5))
    fail(`터치 캡슐이 잘못됐습니다: ${JSON.stringify(c)}`);
}
for (const p of PARTS) if (!m.touch.some((c) => c.part === p)) fail(`터치 캡슐이 없는 부위: ${p}`);

for (const t of root.listTextures()) {
  if (!['image/jpeg', 'image/png'].includes(t.getMimeType()) || (t.getName().startsWith('fur') && t.getMimeType() !== 'image/jpeg') || Math.max(...t.getSize()) > 1024) fail(`텍스처가 줄지 않았습니다: ${t.getName()} ${t.getMimeType()}`);
}

// 임시 파일에 쓰고 모든 검사를 마친 뒤에만 GLB·json 한 쌍을 함께 바꾼다.
// 바꾸는 도중 실패하면 백업으로 예전 쌍을 되돌리고, 되돌리기마저 실패하면 백업을 남겨 둔다.
mkdirSync(outDir, { recursive: true });
const out = join(outDir, 'herongi.glb');
const outJson = join(outDir, 'herongi.json');
const tmp = join(outDir, 'herongi.tmp.glb'); // 확장자가 .glb여야 한 파일(GLB)로 쓴다
const tmpJson = `${outJson}.tmp`;
const pairs = [
  [tmp, out, `${out}.bak`],
  [tmpJson, outJson, `${outJson}.bak`],
];
// 같은 폴더를 동시에 준비하지 않도록 잠근다. 예전에 되돌리지 못한 백업이 있으면 덮지 않고 멈춘다.
const lock = join(outDir, '.prepare.lock');
let lockFd;
try {
  lockFd = openSync(lock, 'wx');
} catch {
  fail(`다른 준비 작업이 실행 중이거나 지난 작업이 잠금을 남겼습니다: ${lock}`);
}
let keepBackups = false;
const madeBackups = [];
try {
  for (const [, , bak] of pairs) if (existsSync(bak)) fail(`지난 작업의 백업이 남아 있습니다. 확인해 되돌린 뒤 지우고 다시 실행하세요: ${bak}`);
  await io.write(tmp, doc);
  const size = statSync(tmp).size;
  const check = await io.read(tmp);
  const outNames = check.getRoot().listAnimations().map((a) => a.getName());
  if (outNames.join() !== CLIPS.join()) fail(`저장된 동작 순서가 다릅니다: ${outNames}`);
  if (size > LIMIT) fail(`파일이 3MB를 넘습니다: ${size}`);
  writeFileSync(tmpJson, metaText, 'utf8');
  for (const [, dst, bak] of pairs) {
    if (!existsSync(dst)) continue;
    copyFileSync(dst, bak);
    madeBackups.push(bak);
  }
  try {
    for (const [from, dst] of pairs) {
      if (process.env.PREP_TEST_FAIL_AT === dst.slice(-4)) fail('시험용으로 일부러 낸 교체 실패');
      renameSync(from, dst);
    }
  } catch (e) {
    try {
      for (const [, dst, bak] of pairs) {
        if (existsSync(bak)) copyFileSync(bak, dst);
        else rmSync(dst, { force: true });
      }
    } catch (restoreError) {
      keepBackups = true;
      console.error('예전 파일을 되돌리지 못했습니다. *.bak 파일을 확인하세요.', restoreError);
    }
    throw e;
  }
  console.log(`OK ${out} ${(size / 1024 / 1024).toFixed(2)}MB, 동작 ${outNames.join(' → ')}, 앉은 키 ${m.sitHeight}m`);
} finally {
  try {
    for (const f of [tmp, tmpJson]) rmSync(f, { force: true });
    // 이번 실행이 만든 백업만 지운다(지난 실행의 백업이 있으면 위에서 멈추므로 여기까지 오지 않음).
    if (!keepBackups) for (const bak of madeBackups) rmSync(bak, { force: true });
  } finally {
    try {
      closeSync(lockFd);
    } finally {
      rmSync(lock, { force: true });
    }
  }
}
