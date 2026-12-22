// 영상 신호 감지(프로브) + 재생/화질/전체화면 제어.
// - installProbe: 페이지에 리스너를 심어 미디어 이벤트를 Node의 EventEmitter로 밀어준다.
// - VideoController: 스파이크로 검증된 동작(클릭재생 / 1080p / 전체화면 / 종료대기)을 캡슐화.

import { EventEmitter } from 'node:events';
import { log } from '../core/logger.js';

// ── 브라우저 컨텍스트(모든 프레임)에서 실행될 프로브 ──────────────────
function __installVideoProbe(selector) {
  if (window.__videoProbeInstalled) return;
  window.__videoProbeInstalled = true;
  try {
    const EVENTS = ['playing', 'pause', 'waiting', 'ended', 'error', 'durationchange', 'seeked', 'emptied', 'loadedmetadata', 'canplay'];
    const attached = new WeakSet();
    const send = (type, v) => {
      try {
        window.__videoEvent({
          type,
          t: +(v.currentTime || 0).toFixed(2),
          dur: Number.isFinite(v.duration) ? +v.duration.toFixed(2) : null,
          paused: v.paused, ended: v.ended, ready: v.readyState,
          vw: v.videoWidth, vh: v.videoHeight,
        });
      } catch (_) {}
    };
    const attach = (v) => {
      if (attached.has(v)) return;
      attached.add(v);
      EVENTS.forEach((type) => v.addEventListener(type, () => send(type, v)));
      send('attach', v);
    };
    const scan = () => { try { document.querySelectorAll('video').forEach((v) => { if (v.matches(selector)) attach(v); }); } catch (_) {} };
    const root = document.documentElement || document;
    scan();
    new MutationObserver(scan).observe(root, { childList: true, subtree: true });
  } catch (_) {}
}

// 컨텍스트에 프로브를 1회 설치하고, 정규화 이벤트를 내보내는 bus 반환.
export async function installProbe(context, selector) {
  const bus = new EventEmitter();
  bus.setMaxListeners(100);
  await context.exposeBinding('__videoEvent', (_src, ev) => bus.emit(ev.type, ev));
  await context.addInitScript(__installVideoProbe, selector);
  return bus;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class VideoController {
  constructor({ page, frame, bus, selectors, margin, maxRecordSec = 0 }) {
    this.page = page;
    this.frame = frame;
    this.bus = bus;
    this.sel = selectors;
    this.margin = margin;
    this.maxRecordSec = maxRecordSec;
  }

  loc(selector) { return this.frame.locator(selector).first(); }

  async state() {
    return this.frame.evaluate((s) => {
      const v = document.querySelector(s);
      if (!v) return null;
      return { t: v.currentTime, dur: v.duration, paused: v.paused, ended: v.ended, ready: v.readyState, vw: v.videoWidth, vh: v.videoHeight, err: v.error ? v.error.code : null, fs: !!document.fullscreenElement };
    }, this.sel.video);
  }

  // 좌표 클릭/호버(page.mouse)의 기준점. page.mouse 는 스크롤을 하지 않으므로,
  // 영상이 본문 아래쪽(첫 화면 밖)에 있는 글이면 뷰포트 밖 좌표로 이벤트를 쏘게 되고
  // 아무 일도 안 일어난다(예외조차 없음 — boundingBox 는 화면 밖이어도 값을 준다).
  // → 먼저 영상을 화면 중앙으로 끌어온다. 뷰포트 진입 시에만 초기화되는 플레이어도 이때 깨어난다.
  async centerPoint() {
    await this.loc(this.sel.video).scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => {});
    await this.frame.evaluate((s) => {
      document.querySelector(s)?.scrollIntoView({ block: 'center', inline: 'center' });
    }, this.sel.video).catch(() => {});
    await sleep(300); // 스크롤 정착(스티키 헤더/지연 로딩으로 좌표가 흔들림)

    const box = await this.loc(this.sel.video).boundingBox({ timeout: 5000 });
    if (!box) throw new Error('video boundingBox 없음');
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    // 창 크기를 그대로 쓰는 세션(viewport:null)이라 innerWidth/Height 로 실제 값을 읽는다
    const vp = await this.page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }));
    if (x < 0 || y < 0 || x > vp.w || y > vp.h) {
      throw new Error(`영상이 화면 밖 — 클릭지점(${Math.round(x)},${Math.round(y)}) 뷰포트(${vp.w}x${vp.h})`);
    }
    return { x, y };
  }

  async clickCenter() {
    const { x, y } = await this.centerPoint();
    await this.page.mouse.click(x, y);
  }

  // 컨트롤바를 띄우기 위한 마우스 올리기 — 클릭과 같은 이유로 스크롤이 먼저다.
  async hoverCenter() {
    const { x, y } = await this.centerPoint();
    await this.page.mouse.move(x, y);
  }

  // 클릭으로 재생 시작 → currentTime 증가로 확인, 안 되면 재시도
  async startPlayback() {
    for (let attempt = 1; attempt <= 3; attempt++) {
      await this.clickCenter();
      if (await this._waitAdvancing(this.timeoutPlay())) return;
      log(`  ↻ 재생 재시도(${attempt})`);
      await sleep(800);
    }
    const s = await this.state().catch(() => null);
    const detail = s ? ` · t=${s.t} ready=${s.ready} paused=${s.paused} ${s.vw}x${s.vh}${s.err ? ` err=${s.err}` : ''}` : ' · 상태읽기 실패';
    throw new Error(`재생 시작 실패 (currentTime 증가 없음${detail})`);
  }

  timeoutPlay() { return 12000; }

  async _waitAdvancing(timeout) {
    const s0 = await this.state();
    let last = s0 ? s0.t : 0;
    const start = Date.now();
    while (Date.now() - start < timeout) {
      await sleep(700);
      const s = await this.state();
      if (s && !s.paused && s.t > last + 0.25) return true;
      if (s) last = Math.max(last, s.t);
    }
    return false;
  }

  // PrismPlayer: 톱니바퀴 → 해상도 → 1080p, videoWidth로 반영 확인.
  // 요청한 화질이 목록에 없으면(원본이 더 낮은 영상) 있는 것 중 가장 높은 화질로 내려간다.
  // 실제로 선택한 라벨을 돌려준다.
  async setQuality(label = '1080p', timeout = 15000) {
    await this.hoverCenter(); // 컨트롤 표시 (스크롤 포함)
    await this.loc(this.sel.settingsButton).click({ timeout: 4000 });
    await sleep(350);
    await this.loc(this.sel.qualityHome).click({ timeout: 4000 });
    await sleep(350);

    const items = this.frame.locator(this.sel.qualityItem);
    let chosen = label;
    if (!(await items.filter({ hasText: label }).count())) {
      const texts = await items.allInnerTexts();
      const heights = texts.map((t) => ({ t: t.trim(), h: parseInt(t.match(/(\d{3,4})\s*p/i)?.[1] || '0', 10) }))
        .filter((x) => x.h > 0).sort((a, b) => b.h - a.h);
      if (!heights.length) throw new Error(`화질 ${label} 없음 (목록: ${texts.map((t) => t.trim()).join(', ') || '비어있음'})`);
      chosen = heights[0].t.match(/\d{3,4}\s*p/i)[0].replace(/\s/g, '');
    }
    await items.filter({ hasText: chosen }).first().click({ timeout: 4000 });

    const want = parseInt(chosen, 10) || 1080;
    const start = Date.now();
    while (Date.now() - start < timeout) {
      const s = await this.state();
      if (s && s.vh >= want) return chosen;
      await sleep(500);
    }
    const s = await this.state();
    throw new Error(`화질 ${chosen} 반영 확인 실패 (현재 ${s?.vw}x${s?.vh})`);
  }

  async enterFullscreen(timeout = 6000) {
    await this.loc(this.sel.fullscreenButton).click({ timeout: 4000 });
    const start = Date.now();
    while (Date.now() - start < timeout) {
      const s = await this.state();
      if (s && s.fs) return;
      await sleep(300);
    }
    throw new Error('전체화면 전환 확인 실패');
  }

  async exitFullscreen() {
    await this.frame.evaluate(() => { if (document.fullscreenElement) document.exitFullscreen?.(); }).catch(() => {});
  }

  async seek(t) {
    await this.frame.evaluate(([s, tt]) => { const v = document.querySelector(s); if (v) v.currentTime = tt; }, [this.sel.video, t]);
  }

  async pause() {
    const s = await this.state();
    if (s && s.paused) return;
    await this.clickCenter();
    await sleep(400);
  }

  async play() {
    const s = await this.state();
    if (s && !s.paused) return;
    await this.clickCenter();
    if (!(await this._waitAdvancing(8000))) throw new Error('재생 재개 실패');
  }

  async waitReady(timeout = 8000) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      const s = await this.state();
      if (s && s.ready >= 3) return;
      await sleep(300);
    }
  }

  // ended 이벤트 대기 + 감시견(duration+margin) + 5초 폴링 백업 + 테스트 캡
  async waitForEnd(durationSec) {
    const maxMs = (durationSec || 0) * 1000 + this.margin;
    return new Promise((resolve) => {
      let done = false;
      let poll;
      let wd;
      let cap;
      const onEnded = () => finish('ended');
      const finish = (reason) => {
        if (done) return;
        done = true;
        this.bus.off('ended', onEnded);
        clearInterval(poll);
        clearTimeout(wd);
        if (cap) clearTimeout(cap);
        resolve(reason);
      };
      this.bus.on('ended', onEnded);
      poll = setInterval(async () => {
        const s = await this.state().catch(() => null);
        if (s && s.ended) finish('ended(poll)');
      }, 5000);
      wd = setTimeout(() => finish('watchdog-timeout'), maxMs);
      cap = this.maxRecordSec > 0
        ? setTimeout(() => finish(`max-cap(${this.maxRecordSec}s)`), this.maxRecordSec * 1000)
        : null;
    });
  }
}
