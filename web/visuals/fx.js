// 頁面動態效果層：只在既有頁面上加裝飾與動畫，不改表單功能。任何失敗都保持內容可見可操作。
import { prefersReducedMotion, lowPowerHint } from './capability.js';
import { createSphere } from './hero.js';

const SPRING = { type: 'spring', stiffness: 220, damping: 22 };

export function startEffects({ win = globalThis, load = () => import('./vendor/motion-fx.js') } = {}) {
  const doc = win.document;
  const masthead = doc?.querySelector('.masthead');
  if (!masthead) return { destroy() {} };
  const cleanups = [];
  const timers = new Set();
  let destroyed = false;
  const media = win.matchMedia('(prefers-reduced-motion: reduce)');
  const later = (fn, ms) => {
    const id = win.setTimeout(() => { timers.delete(id); fn(); }, ms);
    timers.add(id);
  };
  const listen = (target, type, fn, options) => {
    target.addEventListener(type, fn, options);
    cleanups.push(() => target.removeEventListener(type, fn, options));
  };
  const make = (tag, className, text) => {
    const node = doc.createElement(tag);
    node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  // 1. 首屏粒子球（減少動態或低效能時只畫一張靜態圖）
  const still = prefersReducedMotion(win) || lowPowerHint(win.navigator);
  const canvas = make('canvas', 'fx-sphere');
  canvas.setAttribute('aria-hidden', 'true');
  masthead.prepend(canvas);
  const intro = masthead.querySelector('.intro');
  const kicker = make('p', 'fx-kicker', '教室 A／B · 08:00–22:00');
  kicker.setAttribute('aria-hidden', 'true');
  intro?.prepend(kicker);
  const sphere = createSphere(win, canvas, { still });
  cleanups.push(() => { sphere.destroy(); canvas.remove(); kicker.remove(); });
  if (!still && sphere.active && intro) {
    const pause = make('button', 'fx-pause', '暫停背景動畫');
    pause.type = 'button';
    listen(pause, 'click', () => {
      const paused = sphere.toggle();
      pause.textContent = paused ? '播放背景動畫' : '暫停背景動畫';
    });
    intro.append(pause);
    cleanups.push(() => pause.remove());
  }

  // 2. 卡片游標光暈（只改 CSS 變數）
  listen(doc, 'pointermove', (e) => {
    if (e.pointerType !== 'mouse') return;
    const card = e.target.closest?.('.panel, .room');
    if (!card) return;
    const box = card.getBoundingClientRect();
    card.style.setProperty('--mx', `${e.clientX - box.left}px`);
    card.style.setProperty('--my', `${e.clientY - box.top}px`);
  }, { passive: true });

  // 3. 浮動導覽：捲過頁首後往上捲時出現，並標示目前區塊
  const nav = masthead.querySelector('nav');
  const progress = make('div', 'fx-progress');
  progress.setAttribute('aria-hidden', 'true');
  doc.body.append(progress);
  cleanups.push(() => { progress.remove(); nav?.classList.remove('fx-float', 'fx-away'); });
  const links = [...(nav?.querySelectorAll('a[href^="#"]') ?? [])];
  let lastY = win.scrollY;
  const onScroll = () => {
    const y = win.scrollY;
    const max = doc.documentElement.scrollHeight - win.innerHeight;
    progress.style.transform = `scaleX(${max > 0 ? Math.min(1, y / max) : 0})`;
    const past = y > masthead.offsetHeight;
    nav?.classList.toggle('fx-float', past);
    if (!past) nav?.classList.remove('fx-away');
    else if (Math.abs(y - lastY) > 4) nav?.classList.toggle('fx-away', y > lastY);
    lastY = y;
    let current;
    for (const link of links) {
      const section = doc.getElementById(link.hash.slice(1));
      if (section && section.getBoundingClientRect().top < win.innerHeight * 0.4) current = link;
    }
    for (const link of links) {
      if (link === current) link.setAttribute('aria-current', 'true');
      else link.removeAttribute('aria-current');
    }
  };
  listen(win, 'scroll', onScroll, { passive: true });
  onScroll();

  // 以下需要 Motion；減少動態時不下載
  if (!prefersReducedMotion(win)) {
    load().then((m) => {
      if (destroyed || prefersReducedMotion(win)) return;
      const mark = cleanups.length;
      try { motionEffects(m); } catch (error) {
        // 部分初始化失敗：撤銷已做的隱藏、拆字、監聽與觀察器，靜態內容照常可用
        undo(cleanups.splice(mark));
        win.console?.warn('動態效果啟用失敗，已改回靜態畫面。', error);
      }
    }, () => { /* 下載失敗：維持靜態畫面 */ });
  }

  function motionEffects({ animate, stagger, inView }) {
    const running = new Set();
    // 保險：分頁未繪製時動畫可能停住，時間到一律清掉暫時樣式
    const play = (targets, keyframes, options, ms = 1400) => {
      const list = [targets].flat().filter(Boolean);
      if (!list.length || doc.hidden) { list.forEach(clear); return; }
      let controls;
      try { controls = animate(list, keyframes, options); } catch { list.forEach(clear); return; }
      const item = { stop() { if (!running.delete(item)) return; try { controls.stop(); } catch { /* 已結束 */ } list.forEach(clear); } };
      running.add(item);
      later(item.stop, ms);
    };
    function clear(el) { el.style.opacity = ''; el.style.transform = ''; }
    cleanups.push(() => { for (const item of [...running]) item.stop(); });

    // 標題逐字彈入
    const title = intro?.querySelector('h1');
    if (title && win.scrollY < 100) {
      const text = title.textContent;
      title.setAttribute('aria-label', text);
      const chars = [...text].map((c) => { const s = make('span', 'fx-char', c); s.setAttribute('aria-hidden', 'true'); return s; });
      title.replaceChildren(...chars);
      cleanups.push(() => { title.textContent = text; title.removeAttribute('aria-label'); });
      play(chars, { opacity: [0, 1], y: [48, 0], rotate: [8, 0] }, { ...SPRING, delay: stagger(0.045) }, 2200);
      play([kicker, intro.querySelector(':scope > p:not(.fx-kicker)')], { opacity: [0, 1], y: [20, 0] }, { ...SPRING, delay: stagger(0.12, { startDelay: 0.35 }) }, 2000);
    }

    // 捲動進場：只隱藏目前在畫面下方的區塊
    const reveals = [...doc.querySelectorAll('main > section > h2, .section-heading, main > section > form.panel, #admin > details')]
      .filter((el) => !el.hidden && el.getBoundingClientRect().top > win.innerHeight);
    // 動畫只用透明度與位移：縮放含按鈕、欄位的外層會讓可點區域變小
    for (const el of reveals) {
      let shown = false;
      let stop;
      const show = () => {
        if (shown) return;
        shown = true;
        stop?.();
        play(el, { opacity: [0, 1], y: [56, 0] }, SPRING);
      };
      stop = inView(el, show, { amount: 0.05 });
      cleanups.push(() => { stop(); clear(el); });
      listen(el, 'focusin', show);
      if (!shown) el.style.opacity = '0'; // 觀察器註冊成功後才隱藏
    }

    // 按下按鈕的彈性回饋
    listen(doc, 'pointerdown', (e) => {
      const button = e.target.closest?.('button:not(:disabled):not(.sc-slot), .top nav a');
      if (button) play(button, { opacity: [0.55, 1] }, { duration: 0.35 }, 700);
    });
    // 滑鼠靠近主要按鈕時輕微吸附
    listen(doc, 'pointermove', (e) => {
      if (e.pointerType !== 'mouse') return;
      const button = e.target.closest?.('form button[type="submit"]:not(.danger)');
      if (!button) return;
      const box = button.getBoundingClientRect();
      animate(button, { x: (e.clientX - box.left - box.width / 2) * 0.08, y: (e.clientY - box.top - box.height / 2) * 0.2 }, SPRING);
      if (!button.dataset.fxMagnet) {
        button.dataset.fxMagnet = '1';
        button.addEventListener('pointerleave', () => {
          delete button.dataset.fxMagnet;
          animate(button, { x: 0, y: 0 }, SPRING);
        }, { once: true });
      }
    }, { passive: true });

    // 展開區塊內容滑入
    listen(doc, 'toggle', (e) => {
      if (e.target.open) play([...e.target.children].filter((c) => c.tagName !== 'SUMMARY'), { opacity: [0, 1], y: [-12, 0] }, SPRING);
    }, true);

    // 課表重畫時逐列浮現
    const host = doc.getElementById('schedule');
    if (host) {
      const seen = new WeakSet();
      const observer = new win.MutationObserver(() => {
        const table = host.querySelector('.sc-table');
        if (!table || seen.has(table)) return;
        seen.add(table);
        const box = host.querySelector('.sc-scroll').getBoundingClientRect();
        const rows = [...table.tBodies[0].rows].filter((row) => {
          const r = row.getBoundingClientRect();
          return r.bottom > box.top && r.top < box.bottom;
        });
        play(rows.flatMap((row) => [...row.cells]), { opacity: [0, 1], y: [14, 0] }, { ...SPRING, delay: stagger(0.016) }, 1800);
      });
      observer.observe(host, { childList: true, subtree: true });
      cleanups.push(() => observer.disconnect());
    }

    // 登記成功：收據彈出並灑出彩點
    const receipt = doc.getElementById('receipt');
    if (receipt) {
      const observer = new win.MutationObserver(() => {
        if (receipt.hidden) return;
        play(receipt, { opacity: [0, 1], y: [64, 0] }, { type: 'spring', stiffness: 260, damping: 15 });
        later(() => burst(receipt), 80);
      });
      observer.observe(receipt, { attributes: true, attributeFilter: ['hidden'] });
      cleanups.push(() => observer.disconnect());
    }

    function burst(anchor) {
      if (destroyed || doc.hidden) return;
      const box = anchor.getBoundingClientRect();
      const layer = make('div', 'fx-burst');
      layer.setAttribute('aria-hidden', 'true');
      const x = box.left + box.width / 2;
      const y = Math.min(Math.max(box.top + 40, 80), win.innerHeight - 80);
      const dots = Array.from({ length: 36 }, (_, i) => {
        const dot = make('i', `fx-dot fx-dot-${i % 3}`);
        dot.style.left = `${x}px`;
        dot.style.top = `${y}px`;
        layer.append(dot);
        return dot;
      });
      doc.body.append(layer);
      dots.forEach((dot, i) => {
        const angle = (i / dots.length) * Math.PI * 2;
        const far = 80 + Math.random() * 140;
        animate(dot, { x: Math.cos(angle) * far, y: [0, Math.sin(angle) * far - 40, Math.sin(angle) * far + 90],
          rotate: Math.random() * 540, opacity: [1, 1, 0] }, { duration: 1.1, ease: 'easeOut' });
      });
      later(() => layer.remove(), 1300);
      cleanups.push(() => layer.remove());
    }
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    for (const id of timers) win.clearTimeout(id);
    timers.clear();
    undo(cleanups.splice(0));
  }
  function undo(list) {
    for (const fn of list.reverse()) { try { fn(); } catch { /* 繼續清理 */ } }
  }
  // 中途開啟「減少動態」：全部拆掉後以靜態版重建
  let restarted;
  const onChange = () => { destroy(); media.removeEventListener('change', onChange); restarted = startEffects({ win, load }); };
  media.addEventListener('change', onChange);

  return {
    destroy() { media.removeEventListener('change', onChange); destroy(); restarted?.destroy(); },
  };
}
