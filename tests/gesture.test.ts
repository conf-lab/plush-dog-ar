import { describe, expect, it } from 'vitest';
import { Gestures, type GestureKind } from '../src/ar/gesture';

const ev = (kind: GestureKind, id: number, x: number, y: number, t: number) => ({ kind, id, x, y, t });
/** 헤롱이는 화면 x 100~200 사이에 있다고 친다. */
const onDog = (x: number) => x >= 100 && x <= 200;
const hit = (x: number) => onDog(x);

describe('쓰다듬기 입력', () => {
  it('헤롱이를 톡 누르면 한 번', () => {
    const g = new Gestures();
    g.push(ev('down', 1, 150, 300, 0));
    g.push(ev('up', 1, 152, 301, 120));
    expect(g.process(hit)).toHaveLength(1);
  });

  it('한 프레임 사이 down → up → lostpointercapture(취소)도 한 번', () => {
    const g = new Gestures();
    g.push(ev('down', 1, 150, 300, 0));
    g.push(ev('up', 1, 150, 300, 80));
    g.push(ev('cancel', 1, 150, 300, 81));
    expect(g.process(hit)).toHaveLength(1);
  });

  it('down → cancel은 0번', () => {
    const g = new Gestures();
    g.push(ev('down', 1, 150, 300, 0));
    g.push(ev('cancel', 1, 150, 300, 50));
    g.push(ev('up', 1, 150, 300, 60));
    expect(g.process(hit)).toHaveLength(0);
  });

  it('오래 누르면(0.5초 넘게) 탭이 아니다', () => {
    const g = new Gestures();
    g.push(ev('down', 1, 150, 300, 0));
    g.push(ev('up', 1, 150, 300, 600));
    expect(g.process(hit)).toHaveLength(0);
  });

  it('50ms 안에 20px 문지르면 바로 한 번(처음 12px를 넘는 move는 시간 제한 없이 검사)', () => {
    const g = new Gestures();
    g.push(ev('down', 1, 150, 300, 0));
    g.push(ev('move', 1, 170, 300, 50));
    g.push(ev('up', 1, 170, 300, 60));
    expect(g.process(hit)).toHaveLength(1); // 쓰다듬기 1, up은 탭으로 치지 않음
  });

  it('누른 채 문지르면 0.1초에 한 번씩', () => {
    const g = new Gestures();
    g.push(ev('down', 1, 110, 300, 0));
    let x = 110;
    for (let t = 16; t <= 1000; t += 16) {
      x = x === 110 ? 190 : 110;
      g.push(ev('move', 1, x, 300, t));
    }
    const n = g.process(hit).length;
    expect(n).toBeGreaterThanOrEqual(9);
    expect(n).toBeLessThanOrEqual(11);
  });

  it('배경에서 누르고 헤롱이 위로 끌어오면 반응하지 않는다', () => {
    const g = new Gestures();
    g.push(ev('down', 1, 20, 300, 0));
    g.push(ev('move', 1, 150, 300, 100));
    g.push(ev('move', 1, 160, 300, 250));
    g.push(ev('up', 1, 160, 300, 300));
    expect(g.process(hit)).toHaveLength(0);
  });

  it('헤롱이에서 누르고 밖으로 문지르면 밖에서는 반응하지 않는다', () => {
    const g = new Gestures();
    g.push(ev('down', 1, 150, 300, 0));
    g.push(ev('move', 1, 300, 300, 50));
    g.push(ev('move', 1, 320, 300, 200));
    expect(g.process(hit)).toHaveLength(0);
  });

  it('두 번째 손가락과 그 취소는 무시한다', () => {
    const g = new Gestures();
    g.push(ev('down', 1, 150, 300, 0));
    g.push(ev('down', 2, 160, 300, 10));
    g.push(ev('cancel', 2, 160, 300, 20));
    g.push(ev('up', 1, 150, 300, 100));
    expect(g.process(hit)).toHaveLength(1);
  });

  it('첫 손가락을 취소해도 두 번째 손가락은 살아나지 않는다(down1 → down2 → cancel1 → up2)', () => {
    const g = new Gestures();
    g.push(ev('down', 1, 150, 300, 0));
    expect(g.push(ev('down', 2, 160, 300, 10))).toBe(false);
    g.push(ev('cancel', 1, 150, 300, 20));
    g.push(ev('up', 2, 160, 300, 100));
    expect(g.process(hit)).toHaveLength(0);
  });

  it('처리된 down을 다음 프레임에 취소하면 그 제스처는 끝(그 뒤 up은 탭 아님)', () => {
    const g = new Gestures();
    g.push(ev('down', 1, 150, 300, 0));
    expect(g.process(hit)).toHaveLength(0);
    g.push(ev('cancel', 1, 150, 300, 30));
    g.push(ev('up', 1, 150, 300, 60));
    expect(g.process(hit)).toHaveLength(0);
  });

  it('처리된 down 뒤 아직 처리하지 않은 move를 취소하면 0번(프레임 경계)', () => {
    const g = new Gestures();
    g.push(ev('down', 1, 150, 300, 0));
    g.process(hit);
    g.push(ev('move', 1, 170, 300, 30));
    g.push(ev('cancel', 1, 170, 300, 31));
    expect(g.process(hit)).toHaveLength(0);
  });

  it('처리된 move 뒤 취소: 이미 난 쓰다듬기는 그대로, 그 뒤는 없음', () => {
    const g = new Gestures();
    g.push(ev('down', 1, 150, 300, 0));
    g.push(ev('move', 1, 170, 300, 30));
    expect(g.process(hit)).toHaveLength(1);
    g.push(ev('move', 1, 120, 300, 200));
    g.push(ev('cancel', 1, 120, 300, 210));
    expect(g.process(hit)).toHaveLength(0);
  });

  it('취소 뒤 새로 누르면 다시 받는다', () => {
    const g = new Gestures();
    g.push(ev('down', 1, 150, 300, 0));
    g.push(ev('cancel', 1, 150, 300, 20));
    g.push(ev('down', 3, 150, 300, 40));
    g.push(ev('up', 3, 150, 300, 90));
    expect(g.process(hit)).toHaveLength(1);
  });

  it('처리된 탭은 뒤에 온 다른 포인터의 취소와 상관없다', () => {
    const g = new Gestures();
    g.push(ev('down', 1, 150, 300, 0));
    g.push(ev('up', 1, 150, 300, 100));
    expect(g.process(hit)).toHaveLength(1);
    g.push(ev('cancel', 2, 150, 300, 150));
    expect(g.process(hit)).toHaveLength(0);
  });

  it('추적 상실 등으로 clear하면 쌓인 것과 누르던 것을 모두 버린다', () => {
    const g = new Gestures();
    g.push(ev('down', 1, 150, 300, 0));
    g.process(hit);
    g.clear();
    g.push(ev('up', 1, 150, 300, 100));
    expect(g.process(hit)).toHaveLength(0);
    expect(g.pending).toBe(0);
  });

  it('지금 쓰다듬을 수 없으면(hit = null) 반응하지 않는다', () => {
    const g = new Gestures();
    g.push(ev('down', 1, 150, 300, 0));
    g.push(ev('up', 1, 150, 300, 100));
    expect(g.process(null)).toHaveLength(0);
  });
});
