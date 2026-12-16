/**
 * 공룡 시대 안전 장치: 위치를 제대로 모른 시간이 limit초를 넘으면 현실로 돌려보낸다.
 * 화면이 가려진 동안에는 XR 프레임이 아예 오지 않을 수 있으므로, 시간은 프레임 간격을 더하지 않고
 * "잃기 시작한 시각"부터 잰다. 다시 제대로 추적한 첫 프레임에서도 먼저 그 시간을 검사한 뒤 초기화한다.
 * 시각은 XR 프레임 시각과 같은 시계(performance.now, 밀리초)를 쓴다.
 */
export class LostTimer {
  private since: number | null = null;

  constructor(readonly limit = 1.5) {}

  /** 화면이 가려지기 시작함(이미 잃고 있었으면 그 시각을 유지) */
  hide(now: number) {
    this.since ??= now;
  }

  /** 프레임마다 부른다. true면 너무 오래 잃었으니 현실로 돌려보내야 한다. */
  frame(now: number, tracking: boolean): boolean {
    if (!tracking) {
      this.since ??= now;
      return (now - this.since) / 1000 > this.limit;
    }
    const tooLong = this.since !== null && (now - this.since) / 1000 > this.limit;
    this.since = null;
    return tooLong;
  }

  reset() {
    this.since = null;
  }
}
