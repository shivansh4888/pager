const $ = id => document.getElementById(id);
const KEYS = ["sel", "delay", "max", "name"];

// remember last-used settings
KEYS.forEach(k => { const v = localStorage.getItem(k); if (v !== null) $(k).value = v; });
$("full").checked = localStorage.getItem("full") === "1";

const show = s => $("status").textContent = (s.running ? "⏺ " : "") + s.msg + (s.count ? ` (${s.count})` : "");

$("start").onclick = async () => {
  KEYS.forEach(k => localStorage.setItem(k, $(k).value));
  localStorage.setItem("full", $("full").checked ? "1" : "0");
  show(await browser.runtime.sendMessage({ cmd: "start", opts: {
    selector: $("sel").value.trim(), delay: +$("delay").value, max: +$("max").value,
    name: $("name").value.trim(), fullPage: $("full").checked, quality: 90
  }}));
};
$("stop").onclick = async () => show(await browser.runtime.sendMessage({ cmd: "stop" }));
setInterval(async () => show(await browser.runtime.sendMessage({ cmd: "status" })), 500);