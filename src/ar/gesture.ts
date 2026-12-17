/**
 * 쓰다듬기 입력(설계 24.2·25.3). 포인터 이벤트를 대기열에 쌓아 두었다가, XR 프레임에서 뼈·카메라가 갱신된 뒤 처리한다.
 * 화면과 상관없는 순수 계산이라 단위 시험을 한다.
 * - 활성 제스처는 첫 손가락 하나. 다른 손가락의 이벤트(취소 포함)는 무시한다.
 * - down이 헤롱이에 닿은 제스처만 쓰다듬기가 된다(배경에서 누르고 끌어오면 반응 없음).
 * - 탭: 시작점에서 최대 이탈 12px 이하, 0.5초 안에 떼면 1회.
 * - 쓰다듬기: 처음 12px를 넘는 move는 바로 검사, 그 뒤 move는 0.1초에 한 번. 닿으면 1회씩.
 * - 한 제스처에서 쓰다듬기가 한 번이라도 나면 up은 탭으로 치지 않는다.
 */
export type GestureKind = 'down' | 'move' | 'up' | 'cancel';

export interface PointerEv {
  kind: GestureKind;
  id: number;
  x: number;
  y: number;
  /** ms */
  t: number;
}

export const TAP_MOVE = 12;
export const TAP_TIME = 500;
export const STROKE_EVERY = 100;

interface Active {
  id: number;
  sx: number;
  sy: number;
  t0: number;
  hit: boolean;
  maxDev: number;
  crossed: boolean;
  stroked: boolean;
  lastCheck: number;
}

/** 쓰다듬기가 난 자리(하트 표시용) */
export interface Pet {
  x: number;
  y: number;
}

export class Gestures {
  private queue: PointerEv[] = [];
  private active: Active | null = null;
  /** 받는 쪽에서 본 지금 누르고 있는 첫 손가락(다른 손가락은 대기열에 넣지도 않는다) */
  private holding: number | null = null;

  /** 반환: 이 이벤트를 받았는가(down이면 새 제스처를 시작했는가) */
  push(ev: PointerEv): boolean {
    if (ev.kind === 'down') {
      if (this.holding !== null) return false; // 두 번째 손가락
      this.holding = ev.id;
    } else if (ev.id !== this.holding) {
      // 다른 손가락, 또는 이미 끝난 제스처의 뒤늦은 취소(정상 up 뒤 lostpointercapture)
      return false;
    }
    if (ev.kind === 'cancel') {
      // 이 제스처의 아직 처리하지 않은 항목을 버린다(처리된 down이 있으면 cancel이 활성 제스처를 지운다).
      let start = -1;
      this.queue.forEach((e, i) => {
        if (e.id === ev.id && e.kind === 'down') start = i;
      });
      if (start >= 0) this.queue = this.queue.slice(0, start);
      // down이 이미 처리됐으면 대기열에 남은 이 포인터의 항목은 모두 이 제스처의 것이다(앞 제스처는 down보다 먼저 처리됨).
      else this.queue = this.queue.filter((e) => e.id !== ev.id);
    }
    this.queue.push(ev);
    if (ev.kind === 'up' || ev.kind === 'cancel') this.holding = null;
    return true;
  }

  /** 추적 상실·숨김·세션 종료·위치 재설정·다시 놓기: 전부 버린다. */
  clear() {
    this.queue = [];
    this.active = null;
    this.holding = null;
  }

  get pending() {
    return this.queue.length;
  }

  /**
   * 쌓인 이벤트를 순서대로 처리한다. hit은 화면 좌표가 헤롱이에 닿는지(이번 프레임 기준). null이면 지금은 쓰다듬을 수 없음.
   * 반환: 이번에 난 쓰다듬기들.
   */
  process(hit: ((x: number, y: number) => boolean) | null): Pet[] {
    const out: Pet[] = [];
    const test = (x: number, y: number) => (hit ? hit(x, y) : false);
    for (const e of this.queue) {
      const a = this.active;
      if (e.kind === 'down') {
        if (a) continue; // 두 번째 손가락
        this.active = { id: e.id, sx: e.x, sy: e.y, t0: e.t, hit: test(e.x, e.y), maxDev: 0, crossed: false, stroked: false, lastCheck: e.t };
        continue;
      }
      if (!a || e.id !== a.id) continue;
      if (e.kind === 'cancel') {
        this.active = null;
        continue;
      }
      a.maxDev = Math.max(a.maxDev, Math.hypot(e.x - a.sx, e.y - a.sy));
      if (e.kind === 'move') {
        if (!a.hit) continue;
        const first = !a.crossed && a.maxDev > TAP_MOVE;
        if (first) a.crossed = true;
        if (first || (a.crossed && e.t - a.lastCheck >= STROKE_EVERY)) {
          a.lastCheck = e.t;
          if (test(e.x, e.y)) {
            a.stroked = true;
            out.push({ x: e.x, y: e.y });
          }
        }
        continue;
      }
      // up
      if (a.hit && !a.stroked && a.maxDev <= TAP_MOVE && e.t - a.t0 <= TAP_TIME) out.push({ x: e.x, y: e.y });
      this.active = null;
    }
    this.queue = [];
    return out;
  }
}
