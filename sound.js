// 반복 재생과 메트로놈이 함께 쓰는 소리 장치.
let context;

// 처음 부를 때는 누르는 동작 안에서 불러야 Safari가 소리를 낸다.
export function audio() {
  if (!context) {
    // 무음 모드에서도 음악 앱처럼 소리를 낸다.
    if (navigator.audioSession) navigator.audioSession.type = 'playback';
    context = new AudioContext({ latencyHint: 'interactive' });
  }
  if (context.state !== 'running') void context.resume().catch(() => {});
  return context;
}

// 지금 귀에 들리는 소리의 context 시각. 화면은 이 시각에 맞춘다.
export const heardAt = () => context ? context.currentTime - (context.outputLatency || context.baseLatency || 0) : 0;
