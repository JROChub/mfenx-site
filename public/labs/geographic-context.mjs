/** Geographic context has its own disclosure lifecycle, separate from verification. */
const trigger = document.getElementById("world-open");
const dialog = document.getElementById("world-dialog");
const content = document.getElementById("world-content");
const loading = document.getElementById("context-loading");
const message = document.getElementById("context-load-message");
const retry = document.getElementById("context-retry");
let frame = null, ready = false, timer = null;

function clearTimer() { clearTimeout(timer); timer = null; }
function waitForInstrument() {
  clearTimer();
  if (ready) return;
  dialog.dataset.contextState = "loading";
  loading.hidden = false;
  retry.hidden = true;
  message.textContent = "Opening geographic context…";
  timer = setTimeout(() => {
    if (!dialog.open || ready) return;
    dialog.dataset.contextState = "waiting";
    message.textContent = "The instrument is taking longer to load. Retry or open it separately.";
    retry.hidden = false;
  }, 12000);
}
function acquire() {
  ready = false;
  frame = document.createElement("iframe");
  frame.src = "/labs/map/?instrument=geographic-context-v1";
  frame.title = "MFENX Geographic Context";
  frame.inert = true;
  frame.setAttribute("aria-hidden", "true");
  frame.referrerPolicy = "no-referrer";
  frame.setAttribute("sandbox", "allow-scripts allow-same-origin allow-downloads allow-popups allow-popups-to-escape-sandbox");
  frame.addEventListener("load", () => {
    frame.contentWindow?.postMessage({type: "mfenx.geographic-context/ping"}, location.origin);
  });
  content.replaceChildren(frame);
  waitForInstrument();
}
trigger.addEventListener("click", () => {
  if (dialog.open) return;
  dialog.showModal();
  trigger.setAttribute("aria-expanded", "true");
  document.body.classList.add("context-is-open");
  if (!frame) acquire(); else waitForInstrument();
});
retry.addEventListener("click", () => {
  acquire();
  document.getElementById("context-close").focus();
});
dialog.addEventListener("close", () => {
  clearTimer();
  trigger.setAttribute("aria-expanded", "false");
  document.body.classList.remove("context-is-open");
  trigger.focus({preventScroll: true});
});
dialog.addEventListener("click", event => {
  if (event.target !== dialog) return;
  const bounds = dialog.getBoundingClientRect();
  if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.close();
});
window.addEventListener("message", event => {
  if (event.origin !== location.origin || !frame || event.source !== frame.contentWindow) return;
  if (event.data?.type === "mfenx.geographic-context/close") {
    if (dialog.open) dialog.close();
    return;
  }
  if (event.data?.type !== "mfenx.geographic-context/state") return;
  if (event.data.status === "loading") {
    if (ready) return;
    waitForInstrument();
    if (Number.isSafeInteger(event.data.received) && event.data.received > 0)
      message.textContent = "Loading geographic data… " + Math.ceil(event.data.received / 1024).toLocaleString() + " KiB read.";
    return;
  }
  if (!["ready", "limited"].includes(event.data.status)) return;
  ready = true;
  frame.inert = false;
  frame.removeAttribute("aria-hidden");
  clearTimer();
  dialog.dataset.contextState = event.data.status;
  loading.hidden = true;
});
