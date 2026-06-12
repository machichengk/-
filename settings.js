const DEFAULT_SHORTCUTS = {
  "batch-save": { code: "KeyQ", altKey: true, ctrlKey: false, shiftKey: false, metaKey: false },
  "visible-screenshot": { code: "KeyW", altKey: true, ctrlKey: false, shiftKey: false, metaKey: false },
  "full-screenshot": { code: "KeyE", altKey: true, ctrlKey: false, shiftKey: false, metaKey: false }
};

const KEY_TO_CODE = { "a":"KeyA","b":"KeyB","c":"KeyC","d":"KeyD","e":"KeyE","f":"KeyF","g":"KeyG","h":"KeyH","i":"KeyI","j":"KeyJ","k":"KeyK","l":"KeyL","m":"KeyM","n":"KeyN","o":"KeyO","p":"KeyP","q":"KeyQ","r":"KeyR","s":"KeyS","t":"KeyT","u":"KeyU","v":"KeyV","w":"KeyW","x":"KeyX","y":"KeyY","z":"KeyZ","0":"Digit0","1":"Digit1","2":"Digit2","3":"Digit3","4":"Digit4","5":"Digit5","6":"Digit6","7":"Digit7","8":"Digit8","9":"Digit9" };

const ACTION_LABELS = {
  "batch-save": "批量保存图片",
  "visible-screenshot": "截取当前屏幕",
  "full-screenshot": "滚动长截屏"
};

let shortcuts = { ...DEFAULT_SHORTCUTS };
let recordingAction = null;

document.addEventListener("DOMContentLoaded", init);

async function init() {
  const stored = await chrome.storage.local.get({ shortcuts: DEFAULT_SHORTCUTS });
  shortcuts = migrateShortcuts(stored.shortcuts || DEFAULT_SHORTCUTS);
  renderAll();

  document.querySelectorAll(".shortcut-btn").forEach((btn) => {
    btn.addEventListener("click", () => startRecording(btn.dataset.action, btn));
  });

  document.querySelector("#saveBtn").addEventListener("click", saveShortcuts);
  document.querySelector("#resetBtn").addEventListener("click", resetShortcuts);
}

function migrateShortcuts(data) {
  let changed = false;
  const result = { ...data };
  for (const [action, config] of Object.entries(result)) {
    if (!config.code && config.key) {
      result[action] = {
        code: KEY_TO_CODE[String(config.key).toLowerCase()] || ("Key" + String(config.key).toUpperCase()),
        altKey: !!config.altKey,
        ctrlKey: !!config.ctrlKey,
        shiftKey: !!config.shiftKey,
        metaKey: !!config.metaKey
      };
      changed = true;
    }
  }
  if (changed) {
    chrome.storage.local.set({ shortcuts: result });
  }
  return result;
}

function startRecording(action, btn) {
  if (recordingAction) {
    stopRecording();
  }
  recordingAction = { action, btn };
  btn.classList.add("recording");
  btn.textContent = "按下组合键...";
  setStatus(`正在为「${ACTION_LABELS[action]}」录制快捷键，请按下组合键...`);
}

function stopRecording() {
  if (!recordingAction) return;
  recordingAction.btn.classList.remove("recording");
  recordingAction = null;
}

document.addEventListener("keydown", (event) => {
  if (!recordingAction) return;
  event.preventDefault();
  event.stopPropagation();

  const code = event.code;
  if (["ControlLeft","ControlRight","AltLeft","AltRight","ShiftLeft","ShiftRight",
       "MetaLeft","MetaRight","Tab","Escape"].includes(code)) return;

  const config = {
    code: code,
    altKey: event.altKey,
    ctrlKey: event.ctrlKey,
    shiftKey: event.shiftKey,
    metaKey: event.metaKey
  };

  if (!config.altKey && !config.ctrlKey && !config.shiftKey && !config.metaKey) {
    setStatus("请使用组合键（必须包含 Ctrl / Alt / Shift / Meta 之一）");
    return;
  }

  shortcuts[recordingAction.action] = config;
  renderBtn(recordingAction.action, recordingAction.btn);
  stopRecording();
  setStatus(`「${ACTION_LABELS[recordingAction.action]}」快捷键已更新`);
});

document.addEventListener("click", (event) => {
  if (recordingAction && !event.target.closest(".shortcut-btn")) {
    stopRecording();
    renderBtn(recordingAction.action, recordingAction.btn);
    setStatus("");
  }
});

function codeToKeyName(code) {
  // "KeyQ"→"Q", "Digit1"→"1", "Space"→"Space", "Comma"→",", etc.
  const map = {
    "Space": "Space",
    "Comma": ",",
    "Period": ".",
    "Slash": "/",
    "Semicolon": ";",
    "Quote": "'",
    "BracketLeft": "[",
    "BracketRight": "]",
    "Backslash": "\\",
    "Minus": "-",
    "Equal": "=",
    "Backquote": "`",
    "Enter": "Enter",
    "Delete": "Delete",
    "Backspace": "Backspace",
    "Insert": "Insert",
    "Home": "Home",
    "End": "End",
    "PageUp": "PageUp",
    "PageDown": "PageDown",
    "ArrowUp": "↑",
    "ArrowDown": "↓",
    "ArrowLeft": "←",
    "ArrowRight": "→",
    "Escape": "Esc",
    "CapsLock": "CapsLock",
    "NumLock": "NumLock"
  };
  if (map[code]) return map[code];
  if (code.startsWith("Key")) return code.slice(3);
  if (code.startsWith("Digit")) return code.slice(5);
  if (code.startsWith("Numpad")) return "Num" + code.slice(6);
  return code;
}

function shortcutToString(config) {
  const parts = [];
  if (config.ctrlKey) parts.push("Ctrl");
  if (config.altKey) parts.push("Alt");
  if (config.shiftKey) parts.push("Shift");
  if (config.metaKey) parts.push("Meta");
  parts.push(codeToKeyName(config.code || ""));
  return parts.join("+");
}

function renderAll() {
  document.querySelectorAll(".shortcut-btn").forEach((btn) => {
    renderBtn(btn.dataset.action, btn);
  });
}

function renderBtn(action, btn) {
  const config = shortcuts[action] || DEFAULT_SHORTCUTS[action];
  btn.textContent = shortcutToString(config);
}

async function saveShortcuts() {
  await chrome.storage.local.set({ shortcuts });
  setStatus("快捷键设置已保存");
  setTimeout(() => window.close(), 800);
}

async function resetShortcuts() {
  shortcuts = { ...DEFAULT_SHORTCUTS };
  renderAll();
  await chrome.storage.local.set({ shortcuts: DEFAULT_SHORTCUTS });
  setStatus("已恢复默认快捷键");
}

function setStatus(text) {
  document.querySelector("#status").textContent = text;
}
