let state = { running: false, count: 0, msg: "Idle" };
let stopFlag = false;
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Click the Next button. Supports a CSS selector, or "text:Next" to match by visible text.
const clickCode = sel => `(() => {
  const s = ${JSON.stringify(sel)};
  let el;
  if (s.startsWith("text:")) {
    const t = s.slice(5).trim().toLowerCase();
    el = [...document.querySelectorAll('a,button,[role=button],input[type=button],input[type=submit]')]
      .find(e => (e.innerText || e.value || '').trim().toLowerCase() === t);
  } else {
    el = document.querySelector(s);
  }
  if (!el || el.disabled || el.getAttribute('aria-disabled') === 'true') return false;
  el.click();
  return true;
})();`;

async function waitForLoad(tabId, timeout = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    if ((await browser.tabs.get(tabId)).status === "complete") return;
    await sleep(200);
  }
}

async function run(tabId, opts) {
  state = { running: true, count: 0, msg: "Starting…" };
  stopFlag = false;
  const pages = [];
  let prev = null;

  try {
    for (let i = 0; i < opts.max && !stopFlag; i++) {
      await waitForLoad(tabId);
      const [dims] = await browser.tabs.executeScript(tabId, {
        code: `window.scrollTo(0,0); ({w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight})`
      });
      await sleep(150);

      let dataUrl = null;
      if (opts.fullPage) {
        try {
          dataUrl = await browser.tabs.captureTab(tabId, {
            format: "jpeg", quality: opts.quality,
            rect: { x: 0, y: 0, width: dims.w, height: dims.h }
          });
        } catch (e) { dataUrl = null; } // fall back to visible area
      }
      if (!dataUrl) dataUrl = await browser.tabs.captureTab(tabId, { format: "jpeg", quality: opts.quality });

      if (dataUrl === prev) { state.msg = "Page unchanged, stopping."; break; }
      prev = dataUrl;

      const blob = await (await fetch(dataUrl)).blob();
      const bmp = await createImageBitmap(blob);
      pages.push({ bytes: new Uint8Array(await blob.arrayBuffer()), w: bmp.width, h: bmp.height });
      bmp.close();
      state.count = pages.length;
      state.msg = `Captured page ${pages.length}`;

      const [clicked] = await browser.tabs.executeScript(tabId, { code: clickCode(opts.selector) });
      if (!clicked) { state.msg = "No Next button, finished."; break; }
      await sleep(opts.delay);
    }

    if (pages.length) {
      state.msg = `Building PDF (${pages.length} pages)…`;
      const url = URL.createObjectURL(buildPdf(pages));
      await browser.downloads.download({ url, filename: `${opts.name || "capture"}.pdf`, saveAs: true });
      state.msg = `Saved ${pages.length} pages.`;
    }
  } catch (e) {
    state.msg = "Error: " + e.message;
  }
  state.running = false;
}

// Minimal PDF writer: one JPEG per page, embedded as-is (no re-encoding).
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
    run(tab.id, m.opts);
  }
  if (m.cmd === "stop") stopFlag = true;
  return state;
});