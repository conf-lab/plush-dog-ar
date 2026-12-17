import meta from './models/herongi.json';
import modelFile from './models/herongi.glb?url';

/** 버튼으로 고르는 동작(Flight가 다루는 것) */
export type Motion = 'idle' | 'walk' | 'run' | 'fly';
export const MOTIONS: Motion[] = ['idle', 'walk', 'run', 'fly'];
export const LABELS: Record<Motion, string> = { idle: '쉬기', walk: '걷기', run: '뛰기', fly: '날기' };

/** 모델에 든 클립 전부: 동작 4개 + 쓰다듬기 반응(pet, 반복) + 손(pawL·pawR, 한 번). 설계 23.6 */
export type Clip = Motion | 'pet' | 'pawL' | 'pawR';
export const CLIPS: Clip[] = [...MOTIONS, 'pet', 'pawL', 'pawR'];
export type Side = 'L' | 'R';

/** 터치용 캡슐: 정지 자세 메시 좌표(glTF, m)의 선분 a~b와 반경 r. bone은 three.js가 정리한 뼈 이름. 설계 24.1 */
export interface Capsule {
  bone: string;
  part: string;
  a: [number, number, number];
  b: [number, number, number];
  r: number;
}

/**
 * 헤롱이 모델의 치수. 값은 scripts/rig_herongi.py가 만든 model.json을 그대로 쓴다(단위 m, 실제 크기 = 앉은 키 0.55m).
 * - sitHeight: 쉬기(앉은 자세) 키
 * - standLength: 선 자세 코~꼬리 끝 길이
 * - flyLift: 날기 클립이 몸을 띄워 둔 높이(3D 보기용). AR에서는 날기 비중만큼 빼고 Flight의 높이를 쓴다.
 * - rMax: 어떤 동작·섞기에서도 원점에서 정점까지 거리의 상한(설계 14절, 공룡 시대 안전 거리에 씀)
 * - reachH: 실측 최대 수평 거리 × 1.1(Rmax 이하, 현실 모드 최소 거리에 씀, 설계 16·23절)
 */
export const HERONGI = {
  name: '헤롱이',
  sitHeight: meta.sitHeight,
  standLength: meta.standLength,
  flyLift: meta.flyLift,
  rMax: meta.rMax,
  reachH: meta.reachH,
  /** 발이 미끄러지지 않는 이동 속도(m/s, 실제 크기 기준). 제자리 클립은 0 */
  speed: {
    idle: 0,
    walk: meta.clips.walk.speed,
    run: meta.clips.run.speed,
    fly: meta.clips.fly.speed,
    pet: 0,
    pawL: 0,
    pawR: 0,
  } satisfies Record<Clip, number>,
  /** 클립 길이(초) */
  seconds: Object.fromEntries(CLIPS.map((c) => [c, meta.clips[c].seconds])) as Record<Clip, number>,
  touch: meta.touch as Capsule[],
};

/** 공룡 시대에서 헤롱이의 앉은 키(m) */
export const ERA_SIT = 3;
/** 날 때 높이: 현실은 앉은 키의 배수, 공룡 시대는 미터 */
export const FLY_REAL = 1.2;
export const FLY_ERA = 3;

// Vite가 내용에 따라 파일 이름을 바꾸므로, 새로 배포하면 예전 파일이 캐시에서 나오지 않는다.
export const modelUrl = () => modelFile;
