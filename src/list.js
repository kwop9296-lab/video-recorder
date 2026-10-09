// 목록 가져오기 — 카테고리 목록 페이지에서 콘텐츠(제목+URL)를 긁어 종류별 catalog에 병합.
//   pnpm urls "<목록페이지URL>" <catalog이름>   ← URL을 data/sources.json 에 자동 등록
//   ... --account=<이름>                       ← 같은 사이트의 두 번째 아이디로 (한 번 등록하면 이후 자동)
//   ... --mode=<video|shot|both>               ← 용도: 녹화만(기본)·캡처만·둘 다 (한 번 정하면 이후 자동)
//   pnpm urls <catalog이름> [이름...]           ← 등록된 URL로 갱신 (여러 개 나열 가능)
//   pnpm urls all                               ← 등록된 전부를 브라우저 한 번만 띄워 순차 갱신
//   pnpm urls                                   ← 등록 목록 보기
// 완료 여부는 Drive 기준이라, 병합해도 진행상황이 안 날아간다. 출력에 ✅/⬜/⏭(영상없음) 로 보여줌.
// 진행은 용도(mode)에 맞는 폴더만 본다 — 녹화 <catalog>, 캡처 <catalog>-shots.
// 폴더는 찾기만 하고 만들지 않는다(실제로 올리는 pnpm start / shot 이 만든다) → 안 쓰는 빈 폴더가 안 생긴다.
// 순서는 매번 사이트 목록 순서(최신이 위)로 다시 잡는다 → 새 콘텐츠가 맨 위 + 최신부터 녹화.

import 'dotenv/config';
import { config } from './core/config.js';
import { log } from './core/logger.js';
import { launchSession, ensureLoggedIn } from './browser/session.js';
import { mergeCatalog, saveCatalog, catalogPath } from './core/catalog.js';
import { loadSources, setSource, sourcesPath, accountFromArgv, modeFromArgv, modeAllows, MODE_LABEL, MODES } from './core/sources.js';
import { siteForUrl } from './sites/index.js';
import { DriveClient } from './drive/driveClient.js';
import { videoFolderName, shotsFolderName, videoDoneIds, shotDoneIds } from './drive/progress.js';

const USAGE = [
  '사용법:',
  '  pnpm urls <이름> [이름...]              등록된 URL로 갱신  (예: pnpm urls hong)',
  '  pnpm urls all                          등록된 전부 갱신',
  '  pnpm urls "<카테고리 목록URL>" <이름>    URL 등록 + 갱신 (최초 1회)',
  '  pnpm urls                              등록 목록 보기',
  '',
  '  --account=<이름>   같은 사이트의 다른 아이디로 (등록 시 기록 → 이후엔 안 붙여도 됨)',
  '  --mode=<용도>      video(녹화만, 기본) · shot(캡처만) · both  (기록 → 이후엔 안 붙여도 됨)',
].join('\n');

const isUrl = (s) => /^https?:\/\//i.test(s);
const accountFlag = accountFromArgv();
const modeFlag = modeFromArgv();
if (modeFlag === null) { console.error(`--mode 값은 ${MODES.join(' / ')} 중 하나입니다.`); process.exit(1); }
const argv = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const sources = await loadSources();
const known = Object.keys(sources);

// ── 대상 결정: [{ name, url }]
let targets = [];
if (!argv.length) {
  console.log(USAGE);
  if (known.length) {
    console.log('\n등록된 catalog:');
    for (const n of known) {
      const acc = sources[n].account ? `  [계정: ${sources[n].account}]` : '';
      console.log(`  ${n.padEnd(14)} [${MODE_LABEL[sources[n].mode]}] ${sources[n].url}${acc}`);
    }
    console.log(`\n📄 ${sourcesPath()}`);
  } else {
    console.log('\n(등록된 URL 없음 — URL과 이름을 함께 한 번 실행하면 자동 등록됩니다)');
  }
  process.exit(0);
} else if (isUrl(argv[0])) {
  const [url, name] = argv;
  if (!name) { console.error('catalog 이름이 없습니다.\n\n' + USAGE); process.exit(1); }
  const mode = modeFlag || sources[name]?.mode || 'video';
  if (await setSource(name, url, accountFlag || null, mode)) {
    log(`📌 '${name}' 등록 [${MODE_LABEL[mode]}]${accountFlag ? ` (계정 ${accountFlag})` : ''} — 다음부터는  pnpm urls ${name}`);
  }
  targets = [{ name, url, account: accountFlag, mode }];
} else if (argv.length === 1 && /^all$/i.test(argv[0]) && !sources.all) {
  // 'all'이라는 이름의 catalog가 실제로 등록돼 있으면 그건 이름으로 취급(아래 분기)
  if (!known.length) { console.error('등록된 URL이 없습니다.\n\n' + USAGE); process.exit(1); }
  if (modeFlag) { console.error('--mode 는 all 과 함께 쓸 수 없습니다 — catalog 이름을 지정하세요.'); process.exit(1); }
  targets = known.map((name) => ({ name, url: sources[name].url, account: accountFlag || sources[name].account, mode: sources[name].mode }));
} else {
  for (const name of argv) {
    const url = sources[name]?.url;
    if (!url) {
      console.error(`'${name}' 은 등록되어 있지 않습니다.  등록된 것: ${known.join(', ') || '(없음)'}`);
      console.error(`\n최초 1회만:  pnpm urls "<카테고리 목록URL>" ${name}`);
      process.exit(1);
    }
    // --mode 로 용도 변경 (URL·계정은 그대로)
    if (modeFlag && await setSource(name, url, null, modeFlag)) log(`📌 '${name}' 용도 → ${MODE_LABEL[modeFlag]}`);
    targets.push({ name, url, account: accountFlag || sources[name].account, mode: modeFlag || sources[name].mode });
  }
}

if (!config.drive.rootFolder) {
  console.error('GDRIVE_ROOT 미설정 — .env 에 GDRIVE_ROOT 를 지정하세요.');
  process.exit(1);
}

// ── 목록 페이지 수집
// 대상을 사이트별로 묶어, 사이트마다 브라우저를 한 번만 띄워 순차 수집한다.
// (사이트마다 프로필이 달라서 한 창으로는 두 사이트를 볼 수 없다)
// 계정이 다르면 프로필이 달라 한 창으로 못 본다 → (사이트, 계정) 조합으로 묶는다.
const bySite = new Map(); // "siteId/account" -> { site, account, targets[] }
for (const t of targets) {
  const site = siteForUrl(t.url);
  const key = `${site.id}/${t.account || ''}`;
  if (!bySite.has(key)) bySite.set(key, { site, account: t.account || '', targets: [] });
  bySite.get(key).targets.push(t);
}

const collected = []; // { name, items }
for (const { site, account, targets: group } of bySite.values()) {
  if (bySite.size > 1) log(`\n════ ${site.label}${account ? ` (${account})` : ''} ════`);
  const context = await launchSession({ headless: config.headless, site, account });
  try {
    // 로그인이 필요하면 첫 대상 목록으로 돌아오게 한다 — 최초 등록 때 바로 확인이 된다.
    await ensureLoggedIn(context, { returnTo: group[0].url });
    const page = context.pages()[0] || (await context.newPage());
    // 한 대상이 실패해도 나머지는 계속 진행 (all 로 여러 개 돌 때 중간에 멈추지 않게)
    for (let i = 0; i < group.length; i++) {
      const t = group[i];
      if (targets.length > 1) log(`\n──── ${t.name} (${i + 1}/${group.length}) ────`);
      try {
        collected.push({ name: t.name, items: await site.collectList(page, t.url) });
      } catch (e) {
        console.error(`❌ '${t.name}' 수집 실패 —`, e.message);
      }
    }
  } finally {
    await context.close();
  }
}

// ── catalog 병합 + 완료 표시 (브라우저는 이미 닫힘)
// Drive 클라이언트는 한 번만 만들고, 대상별로 하위폴더만 조회한다.
let drive = null;
let rootId = null;
try {
  drive = new DriveClient();
  rootId = await drive.findFolder(config.drive.rootFolder);
} catch (e) {
  log('(드라이브 연결 실패 —', e.message, '· done 표시는 이전 스냅샷 유지)');
  drive = null;
}

// 완료 ID 조회 — 폴더는 찾기만 한다. 아직 없으면(한 번도 안 올림) 빈 Set, 조회 실패면 null.
async function doneIdsIn(folderName, pick) {
  if (!drive) return null;
  try {
    const folderId = rootId && (await drive.findFolder(folderName, rootId));
    return folderId ? pick(await drive.listFiles(folderId)) : new Set();
  } catch (e) {
    log(`(드라이브 완료조회 실패 '${folderName}' —`, e.message, '· done 표시는 이전 스냅샷 유지)');
    return null;
  }
}

const modeOf = new Map(targets.map((t) => [t.name, t.mode || 'video']));
const summary = [];
for (const { name, items } of collected) {
  // catalog 병합 (사이트 순서로 재정렬 + 새 항목 추가, 기존 항목은 유실 없음)
  const { merged, added } = await mergeCatalog(name, items);
  const mode = modeOf.get(name);
  const wantVideo = modeAllows(mode, 'video');
  const wantShot = modeAllows(mode, 'shot');

  // Drive에서 완료 목록 조회 (best-effort) — 용도에 해당하는 폴더만
  const videoDone = wantVideo ? await doneIdsIn(videoFolderName(name), videoDoneIds) : null;
  const shotDone = wantShot ? await doneIdsIn(shotsFolderName(name), shotDoneIds) : null;

  // 완료 스냅샷을 파일에도 남김(눈으로 확인용. 실제 기준은 Drive라 병합해도 안전).
  // done = 녹화, shot = 캡처. 조회 실패 시엔 덮어쓰지 않는다 — 전부 미완료로 보이는 오해 방지.
  if (videoDone) for (const m of merged) m.done = videoDone.has(m.id);
  if (shotDone) for (const m of merged) m.shot = shotDone.has(m.id);
  await saveCatalog(name, merged);

  if (collected.length > 1) console.log(`\n════ ${name} ════`);
  if (added.length) {
    console.log(`\n🆕 신규 ${added.length}개`);
    added.slice(0, 20).forEach((a) => console.log(`  + ${a.title}`));
    if (added.length > 20) console.log(`  ... 외 ${added.length - 20}개`);
  } else {
    console.log('\n🆕 신규 없음 (사이트 목록과 동일)');
  }

  // 녹화: 영상없음(skip)은 큐에서 빠지므로 '남음'에서도 뺀다 — pnpm start 의 집계와 숫자를 맞춘다.
  // 캡처: 영상 유무와 무관하게 전 항목이 대상 — pnpm shot 의 집계와 같다.
  const vMark = (m) => (m.skip === 'novideo' ? '⏭' : m.done ? '✅' : '⬜');
  const sMark = (m) => (m.shot ? '✅' : '⬜');
  const mark = (m) => [wantVideo && vMark(m), wantShot && sMark(m)].filter(Boolean).join('');
  const doneN = merged.filter((m) => m.done).length;
  const novideoN = merged.filter((m) => m.skip === 'novideo').length;
  const todoN = merged.filter((m) => !m.done && m.skip !== 'novideo').length;
  const shotN = merged.filter((m) => m.shot).length;
  const shotTodoN = merged.length - shotN;
  const videoText = `완료 ${doneN} · 영상없음 ${novideoN} · 남음 ${todoN}`;
  const shotText = `완료 ${shotN} · 남음 ${shotTodoN}`;
  const progress = mode === 'both' ? `녹화 ${videoText}  |  캡처 ${shotText}` : wantShot ? shotText : videoText;
  const stale = (wantVideo && !videoDone) || (wantShot && !shotDone) ? ' · (완료수=이전 스냅샷)' : '';
  console.log(`\ncatalog '${name}' [${MODE_LABEL[mode]}]: 총 ${merged.length} · ${progress}${stale}`);
  if (mode === 'both') console.log('  (앞: 녹화 · 뒤: 캡처)');
  const limit = collected.length > 1 ? 10 : 40; // 여러 개 갱신할 땐 목록을 짧게
  merged.slice(0, limit).forEach((m) => console.log(`  ${mark(m)} ${m.title}`));
  if (merged.length > limit) console.log(`  ... 외 ${merged.length - limit}개`);
  console.log(`\n📄 ${catalogPath(name)}`);
  const todoText = mode === 'both' ? `녹화 ${todoN} / 캡처 ${shotTodoN}` : String(wantShot ? shotTodoN : todoN);
  summary.push({ name, mode, added: added.length, todo: todoText });
}

// 다음 명령 안내 — 용도에 맞는 것만
const nextCmds = (name, mode) => [
  modeAllows(mode, 'video') && `녹화: pnpm start ${name}`,
  modeAllows(mode, 'shot') && `캡처: pnpm shot ${name}`,
].filter(Boolean).join('  ·  ');

if (summary.length > 1) {
  console.log('\n════ 전체 요약 ════');
  for (const s of summary) {
    console.log(`  ${s.name.padEnd(14)} [${MODE_LABEL[s.mode]}] 신규 ${String(s.added).padStart(3)} · 남음 ${s.todo}`);
  }
  console.log('\n→ 녹화:  pnpm start <이름>  ·  캡처:  pnpm shot <이름>');
} else if (summary.length === 1) {
  console.log('→ ' + nextCmds(summary[0].name, summary[0].mode));
}

process.exit(0);
