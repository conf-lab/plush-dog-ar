import meta from '../src/models/herongi.json';
import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { Flight } from '../src/ar/flight';
import { LostTimer } from '../src/ar/lost';
import {
  circleThrough,
  clearance,
  elevation,
  ERA_MARGIN,
  ERA_MAX_ANGLE,
  eraPath,
  REAL_MARGIN,
  realNearest,
  realPath,
  SAFE_DISTANCE,
  scaleFor,
  SIZES,
} from '../src/ar/stage';
import { CLIPS, ERA_SIT, FLY_ERA, FLY_REAL, HERONGI, LABELS, MOTIONS } from '../src/herongi';


describe('헤롱이 데이터', () => {
  it('model.json 값을 그대로 쓴다', () => {
    expect(HERONGI.sitHeight).toBe(meta.sitHeight);
    expect(HERONGI.rMax).toBe(meta.rMax);
    expect(HERONGI.reachH).toBe(meta.reachH);
    expect(HERONGI.flyLift).toBe(meta.flyLift);
    for (const m of ['walk', 'run', 'fly'] as const) expect(HERONGI.speed[m]).toBe(meta.clips[m].speed);
    for (const c of CLIPS) expect(HERONGI.seconds[c]).toBe(meta.clips[c].seconds);
  });

  it('실제 크기는 앉은 키 55cm, 날기 클립은 앉은 키의 30%를 띄워 둔다', () => {
    expect(HERONGI.sitHeight).toBeCloseTo(0.55, 2);
    expect(HERONGI.flyLift).toBeCloseTo(0.3 * HERONGI.sitHeight, 3);
  });

  it('동작 버튼은 쉬기·걷기·뛰기·날기, 클립은 여기에 쓰다듬기·왼손·오른손(쉬기가 맨 앞)', () => {
    expect(MOTIONS).toEqual(['idle', 'walk', 'run', 'fly']);
    expect(Object.values(LABELS)).toEqual(['쉬기', '걷기', '뛰기', '날기']);
    expect(CLIPS).toEqual(['idle', 'walk', 'run', 'fly', 'pet', 'pawL', 'pawR']);
    expect(Object.keys(meta.clips)).toEqual(CLIPS);
  });

  it('쉬기·쓰다듬기·손은 제자리, 걷기 < 뛰기 순으로 빠르다', () => {
    for (const c of ['idle', 'pet', 'pawL', 'pawR'] as const) expect(HERONGI.speed[c]).toBe(0);
    expect(HERONGI.speed.walk).toBeGreaterThan(0);
    expect(HERONGI.speed.run).toBeGreaterThan(HERONGI.speed.walk);
    expect(HERONGI.speed.fly).toBeGreaterThan(0);
  });

  it('외곽 상한은 실제로 잰 최대 돌출보다 크고, reachH는 0보다 크고 상한 이하', () => {
    expect(meta.rMax).toBeGreaterThanOrEqual(meta.reachMeasured);
    expect(HERONGI.reachH).toBeGreaterThan(0);
    expect(HERONGI.reachH).toBeLessThanOrEqual(HERONGI.rMax);
  });

  it('터치 캡슐은 부위 6개를 모두 덮는다', () => {
    const parts = new Set(HERONGI.touch.map((c) => c.part));
    for (const p of ['head', 'body', 'ear', 'front', 'hind', 'tail']) expect(parts.has(p)).toBe(true);
    for (const c of HERONGI.touch) {
      expect(c.r).toBeGreaterThan(0);
      expect(c.bone).not.toMatch(/[.:/[\]]/);
    }
  });
});

describe('크기', () => {
  it('기본은 30cm, 앉은 키 기준이고 실제 크기는 55cm', () => {
    expect(SIZES.map((s) => s.label)).toEqual(['30cm', '1m', '실제 크기', '15cm']);
    expect(scaleFor(HERONGI.sitHeight)).toBeCloseTo(1);
    expect(scaleFor(0.3)).toBeCloseTo(0.3 / HERONGI.sitHeight);
  });
});

describe('현실 모드 길', () => {
  const camera = new Vector3(0, 1.4, 0);
  for (const size of SIZES) {
    const sit = size.sit ?? HERONGI.sitHeight;
    it(`${size.label}: 바로 앞에 놓아도 최소 거리(reachH × 배율 + ${REAL_MARGIN}m)만큼 떨어진다`, () => {
      const p = realPath(new Vector3(0, 0.7, -0.1), camera, sit);
      expect(p.nearest).toBeCloseTo(HERONGI.reachH * p.scale + REAL_MARGIN);
      expect(p.distance).toBeCloseTo(p.nearest);
      // 원의 가장 가까운 점까지의 수평 거리 = distance
      const centerDist = Math.hypot(p.center.x - camera.x, p.center.z - camera.z);
      expect(centerDist - p.radius).toBeCloseTo(p.distance);
      expect(p.radius).toBeCloseTo(HERONGI.standLength * p.scale * 0.5);
      expect(p.hmax).toBeCloseTo(sit * FLY_REAL);
    });
  }

  it('여유는 네 크기 모두 0.2m', () => {
    expect(REAL_MARGIN).toBe(0.2);
    expect(realNearest(1)).toBeCloseTo(HERONGI.reachH + 0.2);
  });

  it('멀리 놓으면 그 자리에서 시작하고, 어느 크기든 누른 면 높이에 놓는다(바닥으로 내리지 않음)', () => {
    for (const size of SIZES) {
      const p = realPath(new Vector3(0, 0.7, -3), camera, size.sit ?? HERONGI.sitHeight);
      expect(p.distance).toBeCloseTo(3);
      expect(p.center.y).toBeCloseTo(0.7);
    }
  });

  // 설계 23.1: 같은 자리를 눌렀을 때 화면 속 앉은 키(시야각)는 15cm < 30cm < 실제 크기 < 1m.
  const seen = (sit: number, d: number, e: number) => Math.atan2(sit - e, d) - Math.atan2(-e, d);
  for (const e of [0.2, 0.45, 0.8, 1.2, 1.6]) {
    it(`높이 차 ${e}m: 누른 거리와 상관없이 15cm < 30cm < 실제 크기 < 1m 순으로 크게 보인다`, () => {
      for (const D of [0.3, 0.5, 1, 1.5, 2, 3]) {
        const cam = new Vector3(0.3, e, -0.2);
        const anchor = new Vector3(0.3, 0, -0.2 - D);
        const angles = [0.15, 0.3, HERONGI.sitHeight, 1].map((sit) => {
          const p = realPath(anchor, cam, sit);
          return seen(sit, p.distance, e);
        });
        for (let i = 1; i < angles.length; i++) expect(angles[i]!).toBeGreaterThan(angles[i - 1]!);
      }
    });
  }

  it('지금 자리를 지나는 새 원은 보는 사람 반대쪽으로 돈다(최소 거리 보정 없음)', () => {
    const c = circleThrough({ x: 0.1, z: -0.3 }, { x: 0, z: 0 }, 0.2);
    const sx = c.center.x + c.radius * Math.cos(c.angle);
    const sz = c.center.z + c.radius * Math.sin(c.angle);
    expect(sx).toBeCloseTo(0.1);
    expect(sz).toBeCloseTo(-0.3);
    expect(Math.hypot(c.center.x, c.center.z)).toBeGreaterThan(Math.hypot(0.1, 0.3));
  });
});

describe('공룡 시대 길', () => {
  const p = eraPath();
  it('앉은 키 3m, 날기 높이 3m', () => {
    expect(p.scale).toBeCloseTo(scaleFor(ERA_SIT));
    expect(p.hmax).toBe(FLY_ERA);
  });
  it('보는 사람과 여유 3m 이상', () => {
    expect(clearance(p.nearest, p.scale)).toBeGreaterThanOrEqual(ERA_MARGIN);
    expect(-p.center.z - p.radius).toBeCloseTo(p.nearest);
  });
  it('가장 높이 날 때도 올려다보는 각도 40도 이하', () => {
    expect(elevation(p.nearest, p.scale, FLY_ERA)).toBeLessThanOrEqual(ERA_MAX_ANGLE);
    expect(elevation(p.nearest, p.scale, 0)).toBeLessThanOrEqual(ERA_MAX_ANGLE);
  });
  it('보는 사람이 허용 범위(1.2m) 끝까지 다가와도 여유 3m 이상·고도각 40도 이하', () => {
    const D = p.nearest - SAFE_DISTANCE;
    expect(clearance(D, p.scale)).toBeGreaterThanOrEqual(ERA_MARGIN);
    expect(elevation(D, p.scale, FLY_ERA)).toBeLessThanOrEqual(ERA_MAX_ANGLE);
  });
});

describe('날기 상태', () => {
  const sit = 0.3;
  const make = () => new Flight(sit * FLY_REAL, sit);
  const run = (f: Flight, seconds: number) => {
    for (let t = 0; t < seconds; t += 1 / 60) f.step(1 / 60);
  };

  it('날기를 누르면 바로 날기 동작으로 바뀌고 약 1초에 목표 높이까지 오른다', () => {
    const f = make();
    f.request('fly');
    expect(f.visible).toBe('fly');
    run(f, 0.5);
    expect(f.h).toBeGreaterThan(0.4 * f.hmax);
    expect(f.h).toBeLessThan(0.6 * f.hmax);
    run(f, 0.6);
    expect(f.h).toBeCloseTo(f.hmax);
  });

  it('날다가 걷기를 누르면 내려올 때까지 날기를 보여 주고, 앉은 키 5% 아래에서 걷기로 바뀐다', () => {
    const f = make();
    f.request('fly');
    run(f, 1.2);
    f.request('walk');
    expect(f.visible).toBe('fly');
    expect(f.requested).toBe('walk');
    let switchedAt = -1;
    for (let i = 0; i < 120 && switchedAt < 0; i++) {
      f.step(1 / 60);
      if (f.visible === 'walk') switchedAt = f.h;
    }
    expect(switchedAt).toBeGreaterThanOrEqual(0);
    expect(switchedAt).toBeLessThan(0.05 * sit);
    run(f, 0.2);
    expect(f.h).toBe(0);
  });

  it('내려오는 중에 다시 날기를 누르면 그 높이에서 다시 오른다', () => {
    const f = make();
    f.request('fly');
    run(f, 1.2);
    f.request('idle');
    run(f, 0.5);
    const mid = f.h;
    expect(mid).toBeGreaterThan(0);
    f.request('fly');
    expect(f.visible).toBe('fly');
    f.step(0.1);
    expect(f.h).toBeGreaterThan(mid);
  });

  it('연타하면 마지막으로 누른 동작만 남는다', () => {
    const f = make();
    f.request('fly');
    run(f, 1.2);
    for (const m of ['walk', 'fly', 'run', 'idle', 'run'] as const) f.request(m);
    expect(f.requested).toBe('run');
    expect(f.visible).toBe('fly');
    run(f, 1.5);
    expect(f.visible).toBe('run');
    expect(f.h).toBe(0);
  });

  it('날다가 크기를 바꾸면 상태는 그대로, 높이만 비례한다', () => {
    const f = make();
    f.request('fly');
    run(f, 0.5);
    const h = f.h;
    f.rescale(2);
    expect(f.visible).toBe('fly');
    expect(f.h).toBeCloseTo(h * 2);
    expect(f.hmax).toBeCloseTo(sit * FLY_REAL * 2);
    expect(f.H).toBeCloseTo(sit * FLY_REAL * 2);
  });

  it('다시 놓기·현실 복귀·위치 재설정(reset)은 높이 0에서 시작한다', () => {
    const f = make();
    f.request('fly');
    run(f, 1.2);
    f.reset('idle');
    expect(f.h).toBe(0);
    expect(f.H).toBe(0);
    expect(f.visible).toBe('idle');
    expect(f.requested).toBe('idle');
    f.reset('walk', FLY_ERA, ERA_SIT);
    expect(f.hmax).toBe(FLY_ERA);
    expect(f.visible).toBe('walk');
  });

  it('멈춘 프레임(dt = 0)에는 높이가 변하지 않는다', () => {
    const f = make();
    f.request('fly');
    f.step(0);
    expect(f.h).toBe(0);
  });
});

describe('공룡 시대 위치 상실 시간', () => {
  it('1초 잃었다 돌아오면 그대로 둔다', () => {
    const t = new LostTimer(1.5);
    expect(t.frame(0, true)).toBe(false);
    expect(t.frame(100, false)).toBe(false);
    expect(t.frame(1100, false)).toBe(false);
    expect(t.frame(1200, true)).toBe(false);
  });
  it('1.5초 넘게 잃으면(프레임이 계속 와도) 돌려보낸다', () => {
    const t = new LostTimer(1.5);
    t.frame(0, true);
    expect(t.frame(100, false)).toBe(false);
    expect(t.frame(1700, false)).toBe(true);
  });
  it('화면이 가려져 프레임이 5초 동안 없다가 제대로 추적하며 돌아와도 돌려보낸다', () => {
    const t = new LostTimer(1.5);
    t.frame(0, true);
    t.hide(100);
    expect(t.frame(5100, true)).toBe(true);
  });
  it('가려졌다가 곧(1초 안에) 돌아오면 그대로 둔다', () => {
    const t = new LostTimer(1.5);
    t.frame(0, true);
    t.hide(100);
    expect(t.frame(900, true)).toBe(false);
    expect(t.frame(3000, true)).toBe(false);
  });
  it('이미 잃고 있던 중에 가려지면 처음 잃은 시각부터 잰다', () => {
    const t = new LostTimer(1.5);
    t.frame(0, false);
    t.hide(1000);
    expect(t.frame(1600, true)).toBe(true);
  });
  it('정확히 1.5초면 유지, 1ms 넘으면 돌려보낸다', () => {
    const a = new LostTimer(1.5);
    a.hide(100);
    expect(a.frame(1600, true)).toBe(false);
    const b = new LostTimer(1.5);
    b.hide(100);
    expect(b.frame(1601, true)).toBe(true);
  });
  it('reset 뒤에는 새로 잰다', () => {
    const t = new LostTimer(1.5);
    t.frame(0, false);
    t.reset();
    expect(t.frame(1000, false)).toBe(false);
    expect(t.frame(2000, false)).toBe(false);
    expect(t.frame(2600, false)).toBe(true);
  });
});
