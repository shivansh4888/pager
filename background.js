let state = { running: false, msg: "Idle" };
let stopFlag = false;
let runTabId = null, runOpts = null, newTabId = null;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const MAX_PX = 16000; // tallest image allowed; taller pages are scaled down
const safe = s => s.replace(/[\\/:*?"<>|\r\n\t]+/g, "_").replace(/[_\s]+$/, "").slice(0, 120) || "capture";
const log = (...a) => console.log("[PageSnapper]", ...a);
const alts = sel => sel.split("||").map(s => s.trim()).filter(Boolean); // "a||b" = try a, then b

// ---------- code injected into the page ----------
const FIND = `
function __psFind(s) {
  s = s.trim();
  const ok = e => e.getClientRects().length > 0 && !e.disabled && e.getAttribute('aria-disabled') !== 'true';
  let els;
  if (s.startsWith("text:") || s.startsWith("contains:")) {
    const exact = s.startsWith("text:");
    const t = s.slice(exact ? 5 : 9).trim().toLowerCase();
    const match = x => exact ? x === t : x.includes(t);
    const txt = e => (e.innerText || e.value || '').trim().toLowerCase();
    els = [...document.querySelectorAll('a,button,[role=button],[role=link],[role=tab],input[type=button],input[type=submit],[onclick]')]
      .filter(e => match(txt(e)));
    if (!els.filter(ok).length) {
      const all = [...document.querySelectorAll('body *')].filter(e => match(txt(e)));
      const set = new Set(all);
      els = all.filter(e => ![...e.children].some(c => set.has(c)));
    }
    if (!exact) els.sort((a, b) => txt(a).length - txt(b).length); // prefer the smallest match (the tab itself)
  } else {
    els = [...document.querySelectorAll(s)];
  }
  return els.filter(ok);
}`;

const clickCode = sel => `${FIND}
(() => {
  const el = __psFind(${JSON.stringify(sel)})[0];
  if (!el) return false;
  if (el.removeAttribute) el.removeAttribute('target');
  el.scrollIntoView({block: 'center'}); el.click();
  return true;
})();`;

// Section tabs: click candidate #idx with a full mouse/pointer event sequence.
// Returns a short description of what was clicked, or false if there is no such candidate.
const sectionClickCode = (sel, idx) => `${FIND}
(() => {
  const el = __psFind(${JSON.stringify(sel)})[${idx}];
  if (!el) return false;
  if (el.removeAttribute) el.removeAttribute('target');
  el.scrollIntoView({ block: 'center' });
  const r = el.getBoundingClientRect();
  const o = { bubbles: true, cancelable: true, view: window, button: 0,
              clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
  for (const t of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
    const E = t.startsWith('pointer') && window.PointerEvent ? PointerEvent : MouseEvent;
    el.dispatchEvent(new E(t, o));
  }
  el.click();
  const cl = typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\\s+/).join('.') : '';
  return '<' + el.tagName.toLowerCase() + cl + '> "' + (el.innerText || el.value || '').trim().slice(0, 40) + '"';
})();`;

const pickCode = (sel, idx) => `${FIND}
(() => {
  const els = __psFind(${JSON.stringify(sel)});
  if (els.length <= ${idx}) return { clicked: false, count: els.length };
  const el = els[${idx}];
  let title = '';
  const tr = el.closest('tr');
  if (tr) {
    const cell = [...tr.cells].find(td => /[a-z]/i.test(td.innerText) && !td.contains(el));
    if (cell) title = cell.innerText.trim();
  }
  if (!title) {
    const box = el.closest('li,article,[class*=card],[class*=Card],[class*=item],[class*=row]') || el;
    title = (box.innerText || '').split('\\n').map(s => s.trim()).filter(Boolean)[0] || '';
  }
  el.removeAttribute('target'); el.scrollIntoView({block: 'center'}); el.click();
  return { clicked: true, count: els.length, title: title.slice(0, 80) };
})();`;

// strict = only real modal dialogs, never anything containing Next/Previous (used before each screenshot)
// loose  = also big fixed overlays, and hides popups with no close button (used by the "close" step)
const dismissCode = (strict, useEscape) => `(() => {
  const STRICT = ${!!strict};
  const vis = e => { const r = e.getBoundingClientRect(); const cs = getComputedStyle(e);
    return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && cs.opacity !== '0'; };
  const cls = e => (e.getAttribute('class') || '') + ' ' + (e.id || '');
  const modalCls = /modal|popup|pop-up|lightbox|interstitial/i;
  const hasNav = o => [...o.querySelectorAll('a,button,[role=button],input[type=button]')]
    .some(b => /^(next|previous|prev)\\b/i.test((b.innerText || b.value || '').trim()));
  const overlays = [...document.querySelectorAll('body *')].filter(e => {
    if (!vis(e)) return false;
    const cs = getComputedStyle(e), r = e.getBoundingClientRect();
    const floating = cs.position === 'fixed' || cs.position === 'absolute';
    if (e.matches('[role=dialog],[aria-modal=true],dialog[open]')) return true;
    if (modalCls.test(cls(e)) && floating) return true;
    if (STRICT) return false;
    return /dialog/i.test(cls(e)) || (cs.position === 'fixed' && (+cs.zIndex || 0) >= 100 && r.width > innerWidth * 0.3 && r.height > innerHeight * 0.3);
  }).filter(o => !hasNav(o));
  const words = ['×','✕','✖','x','close','skip','skip ad','no thanks','not now','dismiss','got it','maybe later'];
  const closeCls = /(^|[\\s_-])(close|btn-close|dismiss)([\\s_-]|$)/i;
  let n = 0;
  for (const o of overlays) {
    if (!vis(o)) continue;
    const btn = [...o.querySelectorAll('button,a,span,div,i,img,svg,[role=button]')].find(b => {
      if (!vis(b)) return false;
      const t = (b.innerText || b.getAttribute('aria-label') || b.getAttribute('title') || '').trim().toLowerCase();
      return words.includes(t) || closeCls.test(cls(b)) || /close/i.test(b.getAttribute('aria-label') || '');
    });
    if (btn) { btn.click(); n++; }
  }
  if (!n && !STRICT) {
    for (const o of overlays) {
      const pos = getComputedStyle(o).position;
      if ((pos === 'fixed' || pos === 'absolute') && modalCls.test(cls(o)) && vis(o)) {
        o.style.setProperty('display', 'none', 'important'); n++;
      }
    }
    if (n) {
      document.querySelectorAll('.modal-backdrop,[class*=backdrop]').forEach(b => b.style.setProperty('display', 'none', 'important'));
      document.body.style.overflow = ''; document.body.classList.remove('modal-open');
    }
  }
  if (!n && ${!!useEscape}) document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
  return n;
})();`;

const EXPAND = `(() => {
  const saved = window.__psSaved = window.__psSaved || [];
  const set = (el, props) => { saved.push([el, el.getAttribute('style')]);
    for (const k in props) el.style.setProperty(k, props[k], 'important'); };
  const isScroller = el => { const cs = getComputedStyle(el);
    return /(auto|scroll)/.test(cs.overflowY) && el.scrollHeight > el.clientHeight + 5; };
  const chain = new Set();
  for (const el of document.querySelectorAll('body *')) {
    if (!isScroller(el)) continue;
    for (let n = el; n && n !== document.body && !chain.has(n); n = n.parentElement) chain.add(n);
  }
  for (const n of chain) {
    const pos = getComputedStyle(n).position;
    const p = { height: 'auto', 'max-height': 'none', overflow: 'visible' };
    if (pos === 'fixed' || pos === 'absolute') Object.assign(p, { position: 'relative', top: 'auto', bottom: 'auto' });
    set(n, p);
  }
  for (const n of [document.documentElement, document.body]) set(n, { height: 'auto', overflow: 'visible' });
  window.scrollTo(0, 0);
  return chain.size;
})();`;

const FIT_IFRAMES = `(() => {
  const saved = window.__psSaved = window.__psSaved || [];
  const set = (el, props) => { saved.push([el, el.getAttribute('style')]);
    for (const k in props) el.style.setProperty(k, props[k], 'important'); };
  let n = 0;
  for (const f of document.querySelectorAll('iframe')) {
    try {
      const d = f.contentDocument;
      if (!d || !d.documentElement) continue;
      const h = Math.max(d.documentElement.scrollHeight, d.body ? d.body.scrollHeight : 0);
      if (h <= f.clientHeight + 5) continue;
      set(f, { height: h + 'px', 'max-height': 'none' });
      for (let p = f.parentElement; p && p !== document.body; p = p.parentElement) {
        const pos = getComputedStyle(p).position;
        const props = { height: 'auto', 'max-height': 'none', overflow: 'visible' };
        if (pos === 'fixed' || pos === 'absolute') Object.assign(props, { position: 'relative', top: 'auto', bottom: 'auto' });
        set(p, props);
      }
      n++;
    } catch (e) {}
  }
  window.scrollTo(0, 0);
  return n;
})();`;

const RESTORE = `(() => {
  (window.__psSaved || []).reverse().forEach(([el, s]) => s === null ? el.removeAttribute('style') : el.setAttribute('style', s));
  window.__psSaved = [];
})();`;

// ---------- frame-aware helpers ----------
async function frameIds(tabId, topFirst) {
  let ids = [0];
  try { ids = (await browser.webNavigation.getAllFrames({ tabId })).map(f => f.frameId); } catch (e) {}
  ids = ids.filter(id => id !== 0);
  return topFirst ? [0, ...ids] : [...ids, 0];
}

async function execIn(tabId, frameId, code) {
  const tries = frameId === 0 ? 5 : 1;
  for (let i = 0; i < tries; i++) {
    try { const [r] = await browser.tabs.executeScript(tabId, { code, frameId }); return r; }
    catch (e) {
      if (i === tries - 1) { if (frameId === 0) throw e; return undefined; }
      await sleep(700);
    }
  }
}
const exec = (tabId, code) => execIn(tabId, 0, code);

async function clickAny(tabId, sel) {
  const frames = await frameIds(tabId, true);
  for (const a of alts(sel)) {
    for (const f of frames) {
      if (await execIn(tabId, f, clickCode(a))) { log("clicked", a, "frame", f); return true; }
    }
  }
  return false;
}
async function countAny(tabId, sel) {
  const frames = await frameIds(tabId, true);
  let n = 0;
  for (const a of alts(sel))
    for (const f of frames) n += (await execIn(tabId, f, `${FIND}; __psFind(${JSON.stringify(a)}).length`)) || 0;
  return n;
}
async function dismissAny(tabId, strict, esc = false) {
  let n = 0;
  for (const f of await frameIds(tabId, true)) n += (await execIn(tabId, f, dismissCode(strict, esc))) || 0;
  if (n) log("closed popups:", n, strict ? "(strict)" : "(loose)");
  return n;
}

// ---------- section switching ----------
// Visible text of the page (all frames), digits removed so timers/counters don't count as a change.
async function pageSig(tabId) {
  let s = "";
  for (const f of await frameIds(tabId, true))
    s += (await execIn(tabId, f, `document.body ? document.body.innerText : ""`)) || "";
  return s.replace(/\d+/g, "");
}

// Clicks a section tab and checks that the page content actually changed.
// If the first matching element doesn't switch the section, tries the next one.
// tryAll = false for the first section (it is usually already open, so "no change" is fine).
async function openSection(tabId, sec, opts, tryAll) {
  const sel = sec.replace(/^\?/, "").trim();
  const before = await pageSig(tabId);
  let what = null;
  const t0 = Date.now();
  do {
    for (const a of alts(sel)) {
      for (const f of await frameIds(tabId, true)) {
        for (let k = 0; k < (tryAll ? 8 : 1) && !stopFlag; k++) {
          const r = await execIn(tabId, f, sectionClickCode(a, k));
          if (!r) break;
          what = r;
          log("section", a, "frame", f, "candidate", k, "->", r);
          await sleep(opts.delay);
          await waitForLoad(tabId);
          if ((await pageSig(tabId)) !== before) return { found: true, changed: true, what };
        }
        if (what && !tryAll) return { found: true, changed: false, what };
      }
    }
    if (what) return { found: true, changed: false, what };
    await sleep(500);
  } while (Date.now() - t0 < 10000 && !stopFlag);
  return { found: false };
}

async function waitForLoad(tabId, timeout = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    try { if ((await browser.tabs.get(tabId)).status === "complete") return; } catch (e) { return; }
    await sleep(200);
  }
}

// Step types: close / close:8000, wait:2000, waitfor:<sel>, or a click (<sel>). Prefix "?" = optional.
async function runStep(tabId, step, opts) {
  step = step.trim();
  if (!step) return true;
  let optional = false;
  if (step.startsWith("?")) { optional = true; step = step.slice(1).trim(); }
  log("step:", step);

  if (step === "close" || step.startsWith("close:")) {
    const ms = step.includes(":") ? +step.split(":")[1] : 5000;
    const t0 = Date.now();
    while (Date.now() - t0 < ms && !stopFlag) {
      if (await dismissAny(tabId, false)) {
        await sleep(800);
        await dismissAny(tabId, false);
        return true;
      }
      await sleep(500);
    }
    await dismissAny(tabId, false, true);
    return true;
  }

  if (step.startsWith("wait:")) { await sleep(+step.slice(5)); return true; }

  if (step.startsWith("waitfor:")) {
    const sel = step.slice(8), t0 = Date.now();
    while (Date.now() - t0 < 30000 && !stopFlag) {
      if (await countAny(tabId, sel)) return true;
      await sleep(400);
    }
    return optional;
  }

  const t0 = Date.now();
  let ok = false;
  while (!ok && Date.now() - t0 < 10000 && !stopFlag) {
    ok = await clickAny(tabId, step);
    if (!ok) await sleep(500);
  }
  if (ok) { await sleep(opts.delay); await waitForLoad(tabId); }
  return ok || optional;
}

async function captureOne(tabId, opts) {
  if (opts.autoClose && (await dismissAny(tabId, true))) await sleep(600);

  let frames = null;
  if (opts.mode === "expand") {
    frames = await frameIds(tabId, false);
    for (const f of frames) await execIn(tabId, f, EXPAND);
    await exec(tabId, FIT_IFRAMES);
    await sleep(400);
  }
  const d = await exec(tabId, `window.scrollTo(0,0); ({
    w: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
    h: Math.max(document.documentElement.scrollHeight, document.body.scrollHeight),
    dpr: window.devicePixelRatio })`);
  await sleep(150);

  let url = null;
  if (opts.mode !== "visible") {
    const scale = Math.min(d.dpr, MAX_PX / d.h, MAX_PX / d.w);
    try {
      url = await browser.tabs.captureTab(tabId, {
        format: "jpeg", quality: opts.quality, scale,
        rect: { x: 0, y: 0, width: d.w, height: d.h }
      });
    } catch (e) { log("full capture failed, using visible area", e); }
  }
  if (!url) url = await browser.tabs.captureTab(tabId, { format: "jpeg", quality: opts.quality });
  if (frames) for (const f of frames) await execIn(tabId, f, RESTORE);
  return url;
}

// Captures one mock: each section in turn (click its tab, then Next until the end), all into one PDF.
async function captureTest(tabId, opts, name) {
  const pages = [];
  const parts = [];
  const secs = (opts.sections || "").split("\n").map(s => s.trim()).filter(Boolean);
  const list = secs.length ? secs : [null];

  for (let si = 0; si < list.length; si++) {
    const sec = list[si];
    if (stopFlag) break;
    const label = sec ? alts(sec.replace(/^\?/, ""))[0].replace(/^(text|contains):/, "") : "";
    if (sec) {
      state.msg = `${name}: opening section ${label}…`;
      const r = await openSection(tabId, sec, opts, si > 0);
      if (!r.found) { parts.push(`${label}: tab not found`); continue; }
      if (!r.changed && si > 0) {
        parts.push(`${label}: clicked ${r.what} but page didn't change`);
        log(name, label, "section did not switch");
        continue;
      }
      log(name, label, "opened via", r.what);
    }

    let prev = null, count = 0, reason = "max pages reached";
    for (let i = 0; i < opts.max && !stopFlag; i++) {
      await waitForLoad(tabId);
      const dataUrl = await captureOne(tabId, opts);
      if (dataUrl === prev) { reason = "end"; break; }
      prev = dataUrl;

      const blob = await (await fetch(dataUrl)).blob();
      const bmp = await createImageBitmap(blob);
      pages.push({ bytes: new Uint8Array(await blob.arrayBuffer()), w: bmp.width, h: bmp.height });
      bmp.close();
      count++;
      state.msg = `${name}${label ? " · " + label : ""}: page ${count} (total ${pages.length})`;

      if (!(await clickAny(tabId, opts.selector))) { reason = "end (no Next)"; break; }
      await sleep(opts.delay);
    }
    if (stopFlag) reason = "stopped by you";
    parts.push(`${label || "pages"}: ${count} (${reason})`);
    log(name, label, count, reason);
  }

  if (pages.length) {
    state.msg = `${name}: building PDF (${pages.length} pages)…`;
    const url = URL.createObjectURL(buildPdf(pages));
    await browser.downloads.download({ url, filename: `page-snapper/${safe(name)}.pdf`, saveAs: false, conflictAction: "uniquify" });
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  return { n: pages.length, reason: parts.join(", ") };
}

// ---------- main ----------
async function run(tab, opts) {
  stopFlag = false;
  newTabId = null;
  state = { running: true, msg: "Starting…" };
  runTabId = tab.id;
  runOpts = opts;
  const tabId = tab.id;
  const makeName = (n, title) => opts.name.replace("{n}", String(n).padStart(2, "0")).replace("{title}", title || "");

  try {
    if (!opts.listUrl) {
      const r = await captureTest(tabId, opts, makeName(1, tab.title));
      state.msg = `Done: ${r.n} pages saved to Downloads/page-snapper/\n${r.reason}`;
    } else {
      let done = 0;
      const report = [];
      const limit = opts.maxTests > 0 ? opts.maxTests : Infinity; // 0 = every test on the list
      for (let idx = opts.startIdx - 1; done < limit && !stopFlag; idx++) {
        const n = idx + 1;
        let cur = tabId;
        const extraTabs = [];
        runTabId = tabId;
        newTabId = null;
        const follow = async () => {
          if (!newTabId) return;
          cur = newTabId; newTabId = null; runTabId = cur; extraTabs.push(cur);
          log("following new tab", cur);
          await sleep(1000);
          await waitForLoad(cur);
        };

        state.msg = `Opening test #${n}…`;
        await browser.tabs.update(tabId, { url: opts.listUrl });
        await sleep(1000);
        await waitForLoad(tabId);

        let info, t0 = Date.now();
        do {
          await sleep(500);
          info = await exec(tabId, pickCode(opts.testSel, idx));
        } while (!info.clicked && Date.now() - t0 < 15000 && !stopFlag);
        if (!info.clicked) { report.push(`No more tests after #${idx} (found ${info.count}).`); break; }

        state.msg = `Test #${n}: ${info.title} — opening…`;
        await sleep(opts.delay);
        await follow();
        await waitForLoad(cur);

        let ok = true;
        for (const s of opts.openSteps.split("\n")) {
          if (stopFlag) break;
          const res = await runStep(cur, s, opts);
          await follow();
          if (!res) { ok = false; report.push(`#${n} ${info.title}: skipped, step failed: ${s.trim()}`); break; }
        }
        if (ok && !stopFlag) {
          const name = makeName(n, info.title);
          const r = await captureTest(cur, opts, name);
          report.push(`#${n} ${name}: ${r.n} pages — ${r.reason}`);
          done++;
        }
        for (const t of extraTabs) await browser.tabs.remove(t).catch(() => {});
        runTabId = tabId;
      }
      state.msg = `Done: ${done} PDF(s) in Downloads/page-snapper/\n` + report.slice(-6).join("\n");
    }
  } catch (e) {
    state.msg = "Error: " + e.message;
    log(e);
  }
  state.running = false;
}

browser.tabs.onCreated.addListener(t => {
  if (!state.running || !runOpts || t.openerTabId !== runTabId) return;
  if (runOpts.closeTabs) { log("closing new tab", t.id); browser.tabs.remove(t.id).catch(() => {}); }
  else { log("site opened new tab", t.id); newTabId = t.id; }
});

// ---------- minimal PDF writer (one JPEG per page) ----------
function buildPdf(pages) {
  const enc = new TextEncoder();
  const parts = [], offsets = [];
  let offset = 0;
  const push = d => { const b = typeof d === "string" ? enc.encode(d) : d; parts.push(b); offset += b.length; };
  const obj = (num, body) => { offsets[num] = offset; push(`${num} 0 obj\n`); body(); push("\nendobj\n"); };

  const n = pages.length;
  push("%PDF-1.4\n");
  obj(1, () => push("<< /Type /Catalog /Pages 2 0 R >>"));
  const kids = pages.map((_, i) => `${3 + 3 * i} 0 R`).join(" ");
  obj(2, () => push(`<< /Type /Pages /Kids [${kids}] /Count ${n} >>`));
  pages.forEach((p, i) => {
    const po = 3 + 3 * i, io = po + 1, co = po + 2;
    obj(po, () => push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${p.w} ${p.h}] /Resources << /XObject << /Im0 ${io} 0 R >> >> /Contents ${co} 0 R >>`));
    obj(io, () => {
      push(`<< /Type /XObject /Subtype /Image /Width ${p.w} /Height ${p.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.bytes.length} >>\nstream\n`);
      push(p.bytes);
      push("\nendstream");
    });
    const cs = `q ${p.w} 0 0 ${p.h} 0 0 cm /Im0 Do Q`;
    obj(co, () => push(`<< /Length ${cs.length} >>\nstream\n${cs}\nendstream`));
  });
  const total = 3 + 3 * n, xref = offset;
  let x = `xref\n0 ${total}\n0000000000 65535 f \n`;
  for (let k = 1; k < total; k++) x += String(offsets[k]).padStart(10, "0") + " 00000 n \n";
  push(x);
  push(`trailer\n<< /Size ${total} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);
  return new Blob(parts, { type: "application/pdf" });
}

browser.runtime.onMessage.addListener(async m => {
  if (m.cmd === "start" && !state.running) {
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    run(tab, m.opts);
  }
  if (m.cmd === "stop") stopFlag = true;
  return state;
});