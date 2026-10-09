// catalog 진행 상황 — 기준은 드라이브 폴더(로컬 파일·catalog 스냅샷이 아님).
//   녹화(pnpm start) → <GDRIVE_ROOT>/<catalog>
//   캡처(pnpm shot)  → <GDRIVE_ROOT>/<catalog>-shots
// 폴더를 나눠둔 덕에 두 기능이 서로의 완료 판정에 간섭하지 않는다.

export const videoFolderName = (catalogName) => catalogName;
export const shotsFolderName = (catalogName) => `${catalogName}-shots`;

// 녹화: 그 콘텐츠 파일이 있으면 완료.
export const videoDoneIds = (files) =>
  new Set(files.map((f) => f.appProperties?.contentId).filter(Boolean));

// 캡처: complete 표식이 붙은 파일이 있어야 완료. 분할 캡처가 중간에 끊긴 항목(표식 없음)은
// 완료로 치지 않고 다음에 다시 캡처한다.
export const shotDoneIds = (files) =>
  new Set(files.filter((f) => f.appProperties?.complete === '1').map((f) => f.appProperties.contentId).filter(Boolean));
