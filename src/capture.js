// 진입점(캡처) — pnpm shot <catalog이름> [reverse]  (catalog 하나면 이름 생략 가능)
// 녹화(pnpm start)와 같은 인자 규칙. OBS 없이 페이지 스크린샷만 찍어 드라이브에 올린다.
import { run } from './captureOrchestrator.js';
import { listCatalogNames } from './core/catalog.js';
import { accountFromArgv, modeMismatch } from './core/sources.js';

const argv = process.argv.slice(2);
const isReverseTok = (a) => /^(--reverse|-r|reverse|desc)$/i.test(a);
const reverse = argv.some(isReverseTok);
let name = argv.find((a) => !a.startsWith('-') && !isReverseTok(a)); // 첫 비플래그·비방향 인자 = catalog 이름
const names = await listCatalogNames();

if (!name) {
  if (names.length === 1) name = names[0];
  else if (names.length === 0) { console.error('catalog 없음.  pnpm urls "<카테고리URL>" <이름>  으로 먼저 만드세요.'); process.exit(1); }
  else { console.error(`catalog 이름을 지정하세요.  있는 것: ${names.join(', ')}`); process.exit(1); }
}
if (!names.includes(name)) { console.error(`catalog '${name}' 없음.  있는 것: ${names.join(', ') || '(없음)'}`); process.exit(1); }
// catalog 용도(sources.json 의 mode)와 안 맞으면 시작하지 않는다 — 예: 캡처 전용을 녹화로 돌리는 실수.
const mismatch = await modeMismatch(name, 'shot');
if (mismatch) { console.error(mismatch); process.exit(1); }

try {
  await run(name, { reverse, account: accountFromArgv(argv) });
  process.exit(0);
} catch (e) {
  console.error('실행 오류:', e.message);
  process.exit(1);
}
