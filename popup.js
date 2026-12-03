const $ = id => document.getElementById(id);
const P = "v3_";
const FIELDS = ["sel", "sections", "mode", "delay", "max", "name", "listUrl", "testSel", "openSteps", "startIdx", "maxTests"];
const CHECKS = ["autoClose", "closeTabs", "allTests"];

FIELDS.forEach(k => { const v = localStorage.getItem(P + k); if (v !== null) $(k).value = v; });
CHECKS.forEach(k => { const v = localStorage.getItem(P + k); if (v !== null) $(k).checked = v === "1"; });

const syncAll = () => { $("maxTests").disabled = $("allTests").checked; };
$("allTests").onchange = syncAll;
syncAll();

const show = s => $("status").textContent = (s.running ? "⏺ " : "") + s.msg;

$("useCur").onclick = async () => {
  const [t] = await browser.tabs.query({ active: true, currentWindow: true });
  $("listUrl").value = t.url;
};

$("start").onclick = async () => {
  FIELDS.forEach(k => localStorage.setItem(P + k, $(k).value));
  CHECKS.forEach(k => localStorage.setItem(P + k, $(k).checked ? "1" : "0"));
  show(await browser.runtime.sendMessage({ cmd: "start", opts: {
    selector: $("sel").value.trim(),
    sections: $("sections").value,
    mode: $("mode").value,
    delay: +$("delay").value,
    max: +$("max").value,
    name: $("name").value.trim() || "capture",
    autoClose: $("autoClose").checked,
    closeTabs: $("closeTabs").checked,
    listUrl: $("listUrl").value.trim(),
    testSel: $("testSel").value.trim(),
    openSteps: $("openSteps").value,
    startIdx: Math.max(1, +$("startIdx").value),
    maxTests: $("allTests").checked ? 0 : +$("maxTests").value,   // 0 = all
    quality: 90
  }}));
};
$("stop").onclick = async () => show(await browser.runtime.sendMessage({ cmd: "stop" }));
setInterval(async () => show(await browser.runtime.sendMessage({ cmd: "status" })), 500);