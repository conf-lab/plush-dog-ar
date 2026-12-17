import { describe, expect, it } from 'vitest';
import { Brain, HAND_MAX, orbitToward, PET_AFTER, PET_MIN, TURN_RATE, wrap, type Context, type Vec2 } from '../src/ar/brain';
import { circleThrough, eraPath, realPath, scaleFor, SIZES } from '../src/ar/stage';
import { HERONGI, type Clip } from '../src/herongi';
import { Vector3 } from 'three';

const DEG = Math.PI / 180;
const DT = 1 / 60;
const SIT = 0.3;
const SCALE = scaleFor(SIT);
const PAW = HERONGI.seconds.pawL;
const yawTo = (from: Vec2, to: Vec2) => Math.atan2(to.x - from.x, to.z - from.z);
const dist = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.z - b.z);

/** 현실 모드 헤롱이: 보는 사람 (0,0), 놓은 자리 (0,-1.5) 근처에서 쉬기로 시작 */
function make(opts: { random?: () => number; motion?: 'idle' | 'walk' | 'run' | 'fly' } = {}) {
  const rerouted: Vec2[] = [];
  const b = new Brain(0, SIT, PAW, HERONGI.standLength * SCALE, opts.random ?? (() => 0.3));
  b.reroute = (pos) => {
    rerouted.push({ ...pos });
    return circleThrough(pos, ctx.viewer, HERONGI.standLength * SCALE * 0.5);
  };
  const ctx: Context = { viewer: { x: 0, z: 0 }, mode: 'real', handDist: HERONGI.reachH * SCALE + 0.2, origin: { x: 0, z: 0 } };
  const p = realPath(new Vector3(0, 0, -1.5), new Vector3(0, 1, 0), SIT);
  b.place({ x: p.center.x, z: p.center.z }, p.radius, p.start, opts.motion ?? 'idle', p.hmax, SIT, ctx.viewer);
  /** speed: 보이는 클립의 이동 속도(믹서 섞기를 무시한 근사) */
  const run = (seconds: number, onStep?: () => void) => {
    for (let t = 0; t < seconds - 1e-9; t += DT) {
      const speed = HERONGI.speed[b.clip] * SCALE;
      b.step(DT, speed, ctx);
      onStep?.();
    }
  };
  return { b, ctx, run, rerouted };
}

describe('정면 보기', () => {
  it('쉬기로 놓으면 처음부터 보는 사람을 본다', () => {
    const { b, ctx } = make();
    expect(Math.abs(wrap(b.yaw - yawTo(b.pos, ctx.viewer)))).toBeLessThan(1e-9);
  });

  it('보는 사람이 8° 안에서 움직이면 돌지 않고, 그보다 많이 움직이면 초속 360° 이하로 따라 돈다', () => {
    const { b, ctx, run } = make();
    const y0 = b.yaw;
    const r = dist(b.pos, ctx.viewer);
    // 헤롱이 기준 5° 옆으로
    const a = yawTo(b.pos, ctx.viewer) + 5 * DEG;
    ctx.viewer = { x: b.pos.x + r * Math.sin(a), z: b.pos.z + r * Math.cos(a) };
    run(0.5);
    expect(b.yaw).toBe(y0);
    const a2 = yawTo(b.pos, ctx.viewer) + 40 * DEG;
    ctx.viewer = { x: b.pos.x + r * Math.sin(a2), z: b.pos.z + r * Math.cos(a2) };
    const before = b.yaw;
    b.step(DT, 0, ctx);
    expect(Math.abs(wrap(b.yaw - before))).toBeLessThanOrEqual(TURN_RATE * DT + 1e-9);
    run(0.5);
    expect(Math.abs(wrap(b.yaw - yawTo(b.pos, ctx.viewer)))).toBeLessThan(1 * DEG);
  });

  it('가장 짧은 쪽으로 돈다(179° → -171°는 +10°)', () => {
    const { b, ctx } = make();
    b.yaw = 179 * DEG;
    // 10° 차이(데드존 밖)로 ±180° 경계를 넘는 경우
    ctx.viewer = { x: b.pos.x + Math.sin(-171 * DEG), z: b.pos.z + Math.cos(-171 * DEG) };
    b.step(DT, 0, ctx);
    // +쪽으로 돌아 경계를 넘어야 한다(-쪽으로 350° 돌지 않음)
    expect(wrap(b.yaw - 179 * DEG)).toBeGreaterThan(0);
  });

  it('카메라와 헤롱이 수평 거리가 0.05m 안이면 방향을 유지한다', () => {
    const { b, ctx, run } = make();
    const y0 = b.yaw;
    ctx.viewer = { x: b.pos.x + 0.01, z: b.pos.z };
    run(0.5);
    expect(b.yaw).toBe(y0);
  });

  it('걷기·뛰기·날기에서 원 운동의 각속도는 돌기 속도의 절반보다 작다(모든 크기·공룡 시대)', () => {
    for (const size of SIZES) {
      const sit = size.sit ?? HERONGI.sitHeight;
      const p = realPath(new Vector3(0, 0, -1), new Vector3(0, 1, 0), sit);
      for (const m of ['walk', 'run', 'fly'] as const) expect((HERONGI.speed[m] * p.scale) / p.radius).toBeLessThan(TURN_RATE / 2);
    }
    const e = eraPath();
    for (const m of ['walk', 'run', 'fly'] as const) expect((HERONGI.speed[m] * e.scale) / e.radius).toBeLessThan(TURN_RATE / 2);
  });

  it('쉬다가 걷기를 누르면 방향 차가 30° 안이 될 때까지 제자리에서 돈다', () => {
    const { b, ctx, run } = make();
    const start = { ...b.pos };
    b.request('walk');
    // 보는 사람을 보던 방향과 접선 방향은 90° 차이 → 첫 프레임은 이동 없음
    b.step(DT, HERONGI.speed.walk * SCALE, ctx);
    expect(dist(b.pos, start)).toBe(0);
    run(1);
    expect(dist(b.pos, start)).toBeGreaterThan(0.05);
  });
});

describe('손', () => {
  it('보는 사람 앞 handDist까지 곧게 걸어와 앉아 정면을 본 뒤 앞발을 내밀고, 끝나면 쉬기', () => {
    const { b, ctx, run, rerouted } = make();
    b.hand(ctx);
    expect(b.behavior.kind).toBe('hand');
    const seen: Clip[] = [];
    run(12, () => {
      if (seen.at(-1) !== b.clip) seen.push(b.clip);
    });
    // 1.1m 남짓은 몸길이(0.41m)의 2배가 넘어 뛰어온다
    expect(seen).toEqual(['run', 'idle', 'pawL', 'idle']);
    expect(dist(b.pos, ctx.viewer)).toBeCloseTo(ctx.handDist, 3);
    expect(Math.abs(wrap(b.yaw - yawTo(b.pos, ctx.viewer)))).toBeLessThan(8 * DEG);
    expect(b.behavior.kind).toBe('normal');
    // 도착과 끝에서 그 자리로 길을 다시 잡았다
    expect(rerouted.length).toBeGreaterThanOrEqual(1);
    expect(dist(rerouted[0]!, b.pos)).toBeLessThan(1e-6);
  });

  it('이미 가까우면 다가가지 않고 바로 앉아 손을 내민다', () => {
    const { b, ctx } = make();
    ctx.handDist = dist(b.pos, ctx.viewer);
    const p0 = { ...b.pos };
    b.hand(ctx);
    expect(b.behavior.kind === 'hand' && b.behavior.phase).toBe('settle');
    b.step(DT, 0, ctx);
    expect(b.pos).toEqual(p0);
  });

  it('누른 뒤 보는 사람이 다가와도 쫓아오지 않는다(목표는 누른 순간 한 번)', () => {
    const { b, ctx, run } = make();
    b.hand(ctx);
    const target = b.behavior.kind === 'hand' ? { ...b.behavior.target! } : null;
    ctx.viewer = { x: 0.3, z: -0.4 };
    run(HAND_MAX);
    expect(dist(b.pos, target!)).toBeLessThan(1e-3);
  });

  it('날던 중이면 완전히 내려온 뒤 다가간다', () => {
    const { b, ctx, run } = make();
    b.request('fly');
    run(1.5);
    const p0 = { ...b.pos };
    b.hand(ctx);
    expect(b.behavior.kind === 'hand' && b.behavior.phase).toBe('landing');
    // 내려오는 동안(약 1초)은 아직 다가가지 않는다
    run(0.5);
    expect(b.behavior.kind === 'hand' && b.behavior.phase).toBe('landing');
    run(1);
    expect(b.flight.h).toBe(0);
    expect(b.behavior.kind === 'hand' && b.behavior.phase).not.toBe('landing');
    expect(dist(b.pos, p0)).toBeGreaterThan(0);
  });

  it('다가가는 데 8초가 넘으면 그 자리에서 손을 내민다', () => {
    const { b, ctx } = make();
    b.hand(ctx);
    for (let t = 0; t < HAND_MAX + 0.1; t += DT) b.step(DT, 0.001, ctx); // 아주 느리게
    expect(b.behavior.kind).toBe('hand');
    expect(b.behavior.kind === 'hand' && b.behavior.phase).not.toBe('approach');
  });

  it('추적을 잃은 동안(dt = 0)은 진행하지 않는다', () => {
    const { b, ctx } = make();
    b.hand(ctx);
    const p0 = { ...b.pos };
    for (let i = 0; i < 180; i++) b.step(0, HERONGI.speed.walk * SCALE, ctx);
    expect(b.pos).toEqual(p0);
    expect(b.behavior.kind === 'hand' && b.behavior.t).toBe(0);
  });

  it('settle 중 다시 손은 반대 손을 예약하고, paw 중 다시 손은 반대 손을 처음부터 다시', () => {
    const { b, ctx, run } = make();
    ctx.handDist = dist(b.pos, ctx.viewer); // 바로 settle
    b.hand(ctx);
    const side = b.behavior.kind === 'hand' ? b.behavior.side : null;
    b.hand(ctx);
    expect(b.behavior.kind === 'hand' && b.behavior.pending).toBe(side === 'L' ? 'R' : 'L');
    run(1.1);
    expect(b.clip).toBe(side === 'L' ? 'pawR' : 'pawL');
    run(1);
    const id = b.startId;
    const cur = b.clip;
    b.hand(ctx);
    expect(b.startId).toBe(id + 1);
    expect(b.clip).not.toBe(cur);
    expect(b.behavior.kind === 'hand' && b.behavior.t).toBe(0);
  });

  it('다가가는 중 다시 손은 무시한다', () => {
    const { b, ctx, run } = make();
    b.hand(ctx);
    run(0.5);
    const before = JSON.stringify(b.behavior);
    b.hand(ctx);
    expect(JSON.stringify(b.behavior)).toBe(before);
  });

  it('손 중 동작 버튼: 손을 멈추고 지금 자리에서 길을 다시 잡아 그 동작', () => {
    const { b, ctx, run, rerouted } = make();
    b.hand(ctx);
    run(1);
    const here = { ...b.pos };
    b.request('walk');
    expect(b.behavior.kind).toBe('normal');
    expect(dist(rerouted.at(-1)!, here)).toBeLessThan(1e-9);
    expect(b.flight.requested).toBe('walk');
    expect(dist(b.pos, here)).toBeLessThan(1e-9);
  });

  /** 손을 눌러 앞발을 실제로 내밀 때까지 돌리고, 내민 손을 돌려준다 */
  const pawOnce = (b: Brain, ctx: Context, extra?: () => void) => {
    b.hand(ctx);
    extra?.();
    for (let i = 0; i < 120 && b.clip !== 'pawL' && b.clip !== 'pawR'; i++) b.step(DT, 0, ctx);
    const c = b.clip;
    for (let i = 0; i < (PAW + 0.2) / DT; i++) b.step(DT, 0, ctx);
    return c;
  };

  it('같은 손은 세 번 연속 나오지 않는다(실제로 내민 손 기준)', () => {
    const { b, ctx } = make({ random: () => 0.1 }); // 늘 왼손을 고르려 함
    ctx.handDist = 100;
    const sides = Array.from({ length: 6 }, () => pawOnce(b, ctx));
    for (let i = 2; i < sides.length; i++) expect(sides[i] === sides[i - 1] && sides[i] === sides[i - 2]).toBe(false);
  });

  it('settle 중 다시 눌러 바뀐 손도 기록한다(0.1 → 0.9 + 다시 누름 → 0.1에서 왼손 세 번 안 나옴)', () => {
    const rs = [0.1, 0.9, 0.1, 0.1];
    let k = 0;
    const { b, ctx } = make({ random: () => rs[k++] ?? 0.1 });
    ctx.handDist = 100;
    const a = pawOnce(b, ctx);
    const c = pawOnce(b, ctx, () => b.hand(ctx)); // R을 골랐지만 settle 중 다시 눌러 L
    const d = pawOnce(b, ctx);
    expect([a, c]).toEqual(['pawL', 'pawL']);
    expect(d).toBe('pawR');
  });

  it('다가가다 취소된 손은 기록하지 않는다', () => {
    const { b, ctx, run } = make({ random: () => 0.1 });
    for (let i = 0; i < 3; i++) {
      b.hand(ctx);
      run(0.3);
      b.request('idle');
    }
    ctx.handDist = 100;
    expect(pawOnce(b, ctx)).toBe('pawL');
  });

  it('손 다음 크기 변경(settle)은 쉬기로 끝내고, 다가가던 중이면 그 자리를 새 기준점으로', () => {
    const { b, ctx, run, rerouted } = make();
    b.hand(ctx);
    run(0.8);
    const here = { ...b.pos };
    b.settle();
    expect(b.behavior.kind).toBe('normal');
    expect(b.flight.requested).toBe('idle');
    expect(rerouted.at(-1)).toEqual(here);
  });
});

describe('쓰다듬기', () => {
  it('최소 2초, 마지막 터치 뒤 1.5초가 지나면 끝나고 하던 동작(걷기)으로 돌아간다', () => {
    const { b, run, rerouted } = make({ motion: 'walk' });
    run(1);
    const here = { ...b.pos };
    b.touch();
    expect(b.clip).toBe('pet');
    run(1);
    expect(dist(b.pos, here)).toBe(0); // 쓰다듬는 동안 제자리
    b.touch(); // t = 1
    run(PET_AFTER - 0.1);
    expect(b.clip).toBe('pet');
    run(0.2);
    expect(b.behavior.kind).toBe('normal');
    expect(b.flight.requested).toBe('walk');
    expect(rerouted.at(-1)).toEqual(here);
  });

  it('한 번 톡 누르면 최소 2초 반응한다', () => {
    const { b, run } = make();
    b.touch();
    run(PET_MIN - 0.1);
    expect(b.clip).toBe('pet');
    run(0.2);
    expect(b.behavior.kind).toBe('normal');
  });

  it('pet 중 다시 터치해도 클립을 처음부터 다시 틀지 않는다', () => {
    const { b, run } = make();
    b.touch();
    const id = b.startId;
    run(0.5);
    b.touch();
    expect(b.startId).toBe(id);
  });

  it('날던 중이면 내려온 뒤 반응하고, 끝나면 다시 난다', () => {
    const { b, run } = make();
    b.request('fly');
    run(1.5);
    b.touch();
    expect(b.behavior.kind === 'pet' && b.behavior.phase).toBe('landing');
    expect(b.clip).toBe('fly');
    run(1.2);
    expect(b.clip).toBe('pet');
    run(2.1);
    expect(b.flight.requested).toBe('fly');
    expect(b.flight.visible).toBe('fly');
  });

  it('손 다가가는 중 쓰다듬기: 그 자리에서 멈추고 반응, 끝나면 쉬기', () => {
    const { b, ctx, run, rerouted } = make();
    b.hand(ctx);
    run(0.8);
    const here = { ...b.pos };
    b.touch();
    expect(b.clip).toBe('pet');
    expect(rerouted.at(-1)).toEqual(here);
    run(2.1);
    expect(b.behavior.kind).toBe('normal');
    expect(b.flight.requested).toBe('idle');
    expect(dist(b.pos, here)).toBeLessThan(1e-9);
  });

  it('pet 중 동작 버튼은 pet을 끝내고 지금 자리에서 길을 다시 잡아 그 동작, pet 중 손은 손을 시작', () => {
    const { b, ctx, rerouted } = make();
    b.touch();
    const n = rerouted.length;
    b.request('run');
    expect(b.behavior.kind).toBe('normal');
    expect(b.flight.requested).toBe('run');
    expect(rerouted.length).toBe(n + 1);
    b.touch();
    b.hand(ctx);
    expect(b.behavior.kind).toBe('hand');
  });

  it('paw 끝 직전 쓰다듬기는 손을 그만두고 반응한다', () => {
    const { b, ctx, run } = make();
    ctx.handDist = dist(b.pos, ctx.viewer);
    b.hand(ctx);
    let t = 0;
    while (b.clip !== 'pawL' && b.clip !== 'pawR' && t < 2) {
      run(DT);
      t += DT;
    }
    run(PAW - 0.1);
    expect(b.clip === 'pawL' || b.clip === 'pawR').toBe(true);
    b.touch();
    expect(b.clip).toBe('pet');
  });
});

describe('공룡 시대 손', () => {
  it('원 위에서 시작 원점에 가장 가까운 점까지 걸어온 뒤 손을 내민다(원은 그대로)', () => {
    const e = eraPath();
    const b = new Brain(0, HERONGI.sitHeight * e.scale, PAW, HERONGI.standLength * e.scale, () => 0.7);
    const ctx: Context = { viewer: { x: 0, z: 0 }, mode: 'era', handDist: 0, origin: { x: 0, z: 0 } };
    b.place({ x: e.center.x, z: e.center.z }, e.radius, Math.PI / 2 - 0.45, 'walk', e.hmax, HERONGI.sitHeight * e.scale, null);
    const r0 = b.orbit.radius;
    b.hand(ctx);
    expect(b.behavior.kind === 'hand' && b.behavior.phase).toBe('orbitToNear');
    for (let t = 0; t < 10; t += DT) b.step(DT, HERONGI.speed[b.clip] * e.scale, ctx);
    expect(b.orbit.radius).toBe(r0);
    const near = Math.atan2(-e.center.z, -e.center.x);
    expect(Math.abs(wrap(b.orbit.angle - near))).toBeLessThanOrEqual(0.1 + 1e-9);
    expect(dist(b.pos, ctx.origin)).toBeGreaterThanOrEqual(e.nearest - 0.01);
  });

  it('목표를 0.101rad 지나친 곳에서 누르면 거꾸로(가까운 쪽으로) 돌아온다, 8초 안에', () => {
    const e = eraPath();
    const b = new Brain(0, HERONGI.sitHeight * e.scale, PAW, HERONGI.standLength * e.scale, () => 0.7);
    const ctx: Context = { viewer: { x: 0, z: 0 }, mode: 'era', handDist: 0, origin: { x: 0, z: 0 } };
    const near = Math.atan2(-e.center.z, -e.center.x);
    b.place({ x: e.center.x, z: e.center.z }, e.radius, near + 0.101 + 1e-3, 'idle', e.hmax, HERONGI.sitHeight * e.scale, null);
    const a0 = b.orbit.angle;
    b.hand(ctx);
    expect(b.behavior.kind === 'hand' && b.behavior.dir).toBe(-1);
    let t = 0;
    while (b.behavior.kind === 'hand' && b.behavior.phase === 'orbitToNear' && t < 9) {
      b.step(DT, HERONGI.speed[b.clip] * e.scale, ctx);
      t += DT;
    }
    expect(t).toBeLessThan(1);
    expect(b.orbit.angle).toBeLessThan(a0);
    expect(Math.abs(wrap(b.orbit.angle - near))).toBeLessThanOrEqual(0.1 + 1e-9);
    // 손이 끝난 뒤 걷기를 누르면 다시 +방향으로 돈다
    for (let i = 0; i < (2 + PAW) / DT; i++) b.step(DT, HERONGI.speed[b.clip] * e.scale, ctx);
    expect(b.behavior.kind).toBe('normal');
    b.request('walk');
    const a1 = b.orbit.angle;
    for (let i = 0; i < 3 / DT; i++) b.step(DT, HERONGI.speed[b.clip] * e.scale, ctx);
    expect(b.orbit.angle).toBeGreaterThan(a1 + 0.1);
  });

  it('가장 먼 쪽(반대편)에서 눌러도 반 바퀴만 돌아 8초 안에 온다', () => {
    const e = eraPath();
    const b = new Brain(0, HERONGI.sitHeight * e.scale, PAW, HERONGI.standLength * e.scale, () => 0.7);
    const ctx: Context = { viewer: { x: 0, z: 0 }, mode: 'era', handDist: 0, origin: { x: 0, z: 0 } };
    const near = Math.atan2(-e.center.z, -e.center.x);
    b.place({ x: e.center.x, z: e.center.z }, e.radius, near + Math.PI - 0.01, 'idle', e.hmax, HERONGI.sitHeight * e.scale, null);
    b.hand(ctx);
    let t = 0;
    while (b.behavior.kind === 'hand' && b.behavior.phase === 'orbitToNear' && t < 9) {
      b.step(DT, HERONGI.speed[b.clip] * e.scale, ctx);
      t += DT;
    }
    expect(t).toBeLessThan(HAND_MAX - 2);
    expect(Math.abs(wrap(b.orbit.angle - near))).toBeLessThanOrEqual(0.1 + 1e-9);
  });

  it('남은 각이 0.1rad 안이면 그 자리, 한 걸음이 남은 각보다 크면 목표에서 정확히 멈춘다', () => {
    expect(orbitToward(0, 2 * DEG, 0.5)).toEqual({ angle: 0, stop: true });
    expect(orbitToward(0, -2 * DEG, 0.5)).toEqual({ angle: 0, stop: true });
    expect(orbitToward(0, 0.3, 0.5)).toEqual({ angle: 0.3, stop: true });
    expect(orbitToward(0, 0.3, 0.1)).toEqual({ angle: 0.1, stop: false });
  });

  it('359° → 1°처럼 경계를 넘어도 진행 방향으로 짧게 간다', () => {
    const r = orbitToward(359 * DEG - 0.2, 1 * DEG, 0.05);
    expect(r.stop).toBe(false);
    expect(r.angle).toBeCloseTo(359 * DEG - 0.15);
    // 반대쪽(목표를 지나친 뒤)이면 거의 한 바퀴를 돌아야 하지만, 0.1rad 안이면 멈춘다
    expect(orbitToward(0.05, 0, 0.01).stop).toBe(true);
  });
});
