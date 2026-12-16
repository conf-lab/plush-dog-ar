import meta from './models/herongi.json';
import modelFile from './models/herongi.glb?url';

export type Motion = 'idle' | 'walk' | 'run' | 'fly';
export const MOTIONS: Motion[] = ['idle', 'walk', 'run', 'fly'];
export const LABELS: Record<Motion, string> = { idle: '쉬기', walk: '걷기', run: '뛰기', fly: '날기' };

/**
 * 헤롱이 모델의 치수. 값은 scripts/make_herongi.py가 만든 model.json을 그대로 쓴다(단위 m, 실제 크기 = 앉은 키 0.55m).
 * - sitHeight: 쉬기(앉은 자세) 키
 * - standLength: 선 자세 코~꼬리 끝 길이
 * - flyLift: 날기 클립이 몸을 띄워 둔 높이(3D 보기용). AR에서는 날기 비중만큼 빼고 Flight의 높이를 쓴다.
 * - rMax: 어떤 동작·섞기에서도 원점에서 정점까지 거리의 상한(설계 14절)
 */
export const HERONGI = {
  name: '헤롱이',
  sitHeight: meta.sitHeight,
  standLength: meta.standLength,
  flyLift: meta.flyLift,
  rMax: meta.rMax,
  /** 발이 미끄러지지 않는 이동 속도(m/s, 실제 크기 기준) */
  speed: {
    idle: 0,
    walk: meta.clips.walk.speed,
    run: meta.clips.run.speed,
    fly: meta.clips.fly.speed,
  } satisfies Record<Motion, number>,
};

/** 공룡 시대에서 헤롱이의 앉은 키(m) */
export const ERA_SIT = 3;
/** 날 때 높이: 현실은 앉은 키의 배수, 공룡 시대는 미터 */
export const FLY_REAL = 1.2;
export const FLY_ERA = 3;

// Vite가 내용에 따라 파일 이름을 바꾸므로, 새로 배포하면 예전 파일이 캐시에서 나오지 않는다.
export const modelUrl = () => modelFile;
