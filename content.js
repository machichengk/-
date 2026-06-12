const DEFAULT_SHORTCUTS = {
  "batch-save": { code: "KeyQ", altKey: true, ctrlKey: false, shiftKey: false, metaKey: false },
  "visible-screenshot": { code: "KeyW", altKey: true, ctrlKey: false, shiftKey: false, metaKey: false },
  "full-screenshot": { code: "KeyE", altKey: true, ctrlKey: false, shiftKey: false, metaKey: false }
};

const KEY_TO_CODE = { "a":"KeyA","b":"KeyB","c":"KeyC","d":"KeyD","e":"KeyE","f":"KeyF","g":"KeyG","h":"KeyH","i":"KeyI","j":"KeyJ","k":"KeyK","l":"KeyL","m":"KeyM","n":"KeyN","o":"KeyO","p":"KeyP","q":"KeyQ","r":"KeyR","s":"KeyS","t":"KeyT","u":"KeyU","v":"KeyV","w":"KeyW","x":"KeyX","y":"KeyY","z":"KeyZ","0":"Digit0","1":"Digit1","2":"Digit2","3":"Digit3","4":"Digit4","5":"Digit5","6":"Digit6","7":"Digit7","8":"Digit8","9":"Digit9" };

let shortcutConfig = { ...DEFAULT_SHORTCUTS };

(async function initShortcuts() {
  const { shortcuts } = await chrome.storage.local.get({ shortcuts: DEFAULT_SHORTCUTS });
  const migrated = migrateShortcuts(shortcuts || DEFAULT_SHORTCUTS);
  shortcutConfig = migrated;
})();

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

chrome.storage.onChanged.addListener((changes) => {
  if (changes.shortcuts) {
    shortcutConfig = migrateShortcuts(changes.shortcuts.newValue || DEFAULT_SHORTCUTS);
  }
});

document.addEventListener("keydown", (event) => {
  const target = event.target;
  if (
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT" ||
    target.isContentEditable
  ) {
    return;
  }

  for (const [action, config] of Object.entries(shortcutConfig)) {
    const targetCode = config.code || "";
    if (
      (event.code === targetCode || event.key.toLowerCase() === targetCode.toLowerCase()) &&
      event.altKey === !!config.altKey &&
      event.ctrlKey === !!config.ctrlKey &&
      event.shiftKey === !!config.shiftKey &&
      event.metaKey === !!config.metaKey &&
      hasRealModifier(config)
    ) {
      event.preventDefault();
      event.stopPropagation();
      chrome.runtime.sendMessage({ type: "shortcut-action", action }).catch(() => {});
      return;
    }
  }
});

function hasRealModifier(config) {
  return config.altKey || config.ctrlKey || config.shiftKey || config.metaKey;
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.type === "collect-images") {
    sendResponse({
      ok: true,
      images: collectImages()
    });
    return true;
  }

  if (message.type === "show-image-picker") {
    showImagePicker(message.images || [], message.pageUrl || location.href);
    sendResponse({ ok: true });
    return true;
  }

  if (message.type === "show-page-toast") {
    showPageToast(message.text, message.tone);
    sendResponse({ ok: true });
    return true;
  }

  if (message.type === "get-page-metrics") {
    sendResponse({
      ok: true,
      metrics: getPageMetrics()
    });
    return true;
  }

  if (message.type === "prepare-capture") {
    hidePageScrollbars();
    requestAnimationFrame(() => {
      setTimeout(() => sendResponse({ ok: true }), 120);
    });
    return true;
  }

  if (message.type === "finish-capture") {
    restorePageScrollbars();
    sendResponse({ ok: true });
    return true;
  }

  if (message.type === "scroll-to") {
    window.scrollTo(0, message.y || 0);
    requestAnimationFrame(() => {
      setTimeout(() => sendResponse({ ok: true, y: window.scrollY }), 220);
    });
    return true;
  }

  if (message.type === "restore-scroll") {
    window.scrollTo(message.x || 0, message.y || 0);
    sendResponse({ ok: true });
    return true;
  }

  return false;
});

let captureStyleElement = null;
let pickerHost = null;
let toastHost = null;

function collectImages() {
  const found = new Map();

  scanRoot(document, found);
  collectStylesheetUrls().forEach((url) => addImage(found, url, document.documentElement));
  collectPerformanceImageUrls().forEach((url) => addImage(found, url, document.documentElement));

  return Array.from(found.values());
}

function scanRoot(root, found) {
  const elements = root.querySelectorAll("*");
  elements.forEach((element) => {
    collectElementImageUrls(element).forEach((url) => addImage(found, url, element));
    collectStyleImages(element).forEach((url) => addImage(found, url, element));
    if (element.shadowRoot) scanRoot(element.shadowRoot, found);
  });
}

function collectElementImageUrls(element) {
  const urls = [];
  const tag = element.tagName ? element.tagName.toLowerCase() : "";

  [
    "currentSrc",
    "src",
    "data-src",
    "data-original",
    "data-lazy",
    "data-url",
    "data-bg",
    "data-background",
    "data-background-image",
    "data-image",
    "data-img",
    "data-thumb",
    "data-thumbnail",
    "data-original-src",
    "data-lazy-src",
    "poster"
  ].forEach((name) => {
    const value = name in element ? element[name] : element.getAttribute(name);
    if (value) urls.push(value);
  });

  if (tag === "image" || tag === "use") {
    const href = element.getAttribute("href") || element.href;
    if (href) urls.push(href);
  }
  if (tag === "link") {
    const rel = (element.getAttribute("rel") || "").toLowerCase();
    const as = (element.getAttribute("as") || "").toLowerCase();
    if (/\b(icon|apple-touch-icon|image_src|shortcut icon)\b/i.test(rel) || as === "image") {
      const href = element.getAttribute("href") || element.href;
      if (href) urls.push(href);
    }
  }

  ["srcset", "data-srcset"].forEach((name) => {
    const value = element.getAttribute(name);
    if (value) urls.push(...parseSrcset(value));
  });

  const inlineStyle = element.getAttribute("style");
  if (inlineStyle) urls.push(...collectCssImageUrls(inlineStyle));

  return urls.map(resolveImageUrl).filter(Boolean);
}

function collectStyleImages(element) {
  const urls = [];
  [null, "::before", "::after"].forEach((pseudo) => {
    const style = pseudo ? getComputedStyle(element, pseudo) : getComputedStyle(element);
    [
      "backgroundImage",
      "borderImageSource",
      "listStyleImage",
      "content"
    ].forEach((property) => {
      urls.push(...collectCssImageUrls(style[property]));
    });
  });
  return urls;
}

function addImage(map, rawUrl, element) {
  const url = resolveImageUrl(rawUrl);
  if (!url || !isUsableImageUrl(url) || !isLikelyImageUrl(url)) return;

  const key = canonicalUrl(url);
  if (map.has(key)) return;

  const rect = element.getBoundingClientRect();
  const isImg = element instanceof HTMLImageElement;
  map.set(key, {
    url,
    width: isImg ? element.naturalWidth || Math.round(rect.width) || 0 : Math.round(rect.width) || 0,
    height: isImg ? element.naturalHeight || Math.round(rect.height) || 0 : Math.round(rect.height) || 0,
    displayWidth: Math.round(rect.width) || 0,
    displayHeight: Math.round(rect.height) || 0
  });
}

function canonicalUrl(url) {
  try {
    const u = new URL(url);
    u.hash = "";
    u.search = "";
    return u.href;
  } catch {
    return url;
  }
}

function parseSrcset(srcset) {
  return srcset
    .split(",")
    .map((part) => part.trim().split(/\s+/)[0])
    .filter(Boolean);
}

function collectCssImageUrls(value) {
  if (!value || value === "none") return [];
  const urls = [];
  const pattern = /url\((['"]?)(.*?)\1\)/g;
  let match = pattern.exec(value);
  while (match) {
    urls.push(match[2]);
    match = pattern.exec(value);
  }
  return urls;
}

function resolveImageUrl(url) {
  if (!url || typeof url !== "string") return "";
  const trimmed = url.trim();
  if (!trimmed || trimmed.startsWith("#")) return "";
  try {
    return new URL(trimmed, location.href).href;
  } catch {
    return "";
  }
}

function isUsableImageUrl(url) {
  return /^(https?:|data:image\/)/i.test(url);
}

function isLikelyImageUrl(url) {
  if (/\.(js|css|html?|php|asp|jsp|xml|json|woff2?|ttf|eot|otf|mp[34]|webm|avi|mov|pdf|docx?|zip|tar|gz|rar)(\?|#|$)/i.test(url)) return false;
  if (/\/(collect|beacon|track|pixel|analytics)\b.*[?&](id|uid|tid|ea|ec|el|ev|cd|v|u)=/i.test(url)) return false;
  return true;
}

function collectStylesheetUrls() {
  const urls = [];
  Array.from(document.styleSheets).forEach((sheet) => {
    try {
      Array.from(sheet.cssRules || []).forEach((rule) => {
        urls.push(...collectCssRuleUrls(rule));
      });
    } catch {
    }
  });
  return urls;
}

function collectCssRuleUrls(rule) {
  const urls = collectCssImageUrls(rule.cssText || "");
  Array.from(rule.cssRules || []).forEach((childRule) => {
    urls.push(...collectCssRuleUrls(childRule));
  });
  return urls;
}

function collectPerformanceImageUrls() {
  return performance
    .getEntriesByType("resource")
    .map((entry) => entry.name)
    .filter((url) => /\.(png|jpe?g|webp|gif|avif|svg)(\?|#|$)/i.test(url));
}

function showImagePicker(images, pageUrl) {
  closeImagePicker();
  pickerHost = document.createElement("div");
  pickerHost.id = "chrome-image-helper-picker-host";
  const shadow = pickerHost.attachShadow({ mode: "closed" });
  const selected = new Set();
  const visibleImages = [];

  const seen = new Set();
  images = images.filter((image) => {
    if (!isLikelyImageUrl(image.url)) return false;
    const key = canonicalUrl(image.url);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  shadow.innerHTML = `
    <style>
      :host {
        all: initial;
        position: fixed;
        inset: 0;
        z-index: 2147483647;
        display: grid;
        place-items: center;
        background: rgba(0, 0, 0, 0.52);
        font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      }

      * {
        box-sizing: border-box;
      }

      .panel {
        display: flex;
        flex-direction: column;
        width: 720px;
        height: 540px;
        overflow: hidden;
        border-radius: 8px;
        background: #f6f7f9;
        color: #17202a;
        box-shadow: 0 18px 46px rgba(0, 0, 0, 0.32);
      }

      .header,
      .footer {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 10px 12px;
        border-bottom: 1px solid #d9dee6;
        background: #fff;
      }

      .footer {
        border-top: 1px solid #d9dee6;
        border-bottom: 0;
      }

      h2 {
        margin: 0;
        font-size: 16px;
        line-height: 1.2;
      }

      .count {
        color: #657180;
        font-size: 13px;
      }

      .grid {
        flex: 1;
        display: grid;
        grid-template-columns: repeat(4, 1fr);
        grid-auto-rows: max-content;
        align-content: start;
        gap: 6px;
        overflow: auto;
        padding: 6px;
        scrollbar-width: none;
      }

      .grid::-webkit-scrollbar {
        display: none;
      }

      .card {
        position: relative;
        min-width: 0;
        overflow: hidden;
        border: 1px solid #d9dee6;
        border-radius: 8px;
        background: #fff;
      }

      .card input {
        position: absolute;
        top: 6px;
        left: 6px;
        z-index: 2;
        width: 18px;
        height: 18px;
        margin: 0;
        accent-color: #176b87;
      }

      .thumb {
        width: 100%;
        height: 88px;
        display: block;
        object-fit: contain;
        background: #eef2f6;
      }

      .meta {
        padding: 5px 7px 7px;
      }

      .url {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-size: 12px;
        color: #17202a;
      }

      .dims {
        margin-top: 2px;
        font-size: 12px;
        color: #657180;
      }

      button {
        height: 34px;
        padding: 0 14px;
        border: 1px solid #176b87;
        border-radius: 6px;
        background: #176b87;
        color: #fff;
        font: 650 13px system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        cursor: pointer;
      }

      button:hover {
        border-color: #0f5068;
        background: #0f5068;
      }

      .ghost {
        border-color: #d9dee6;
        background: #fff;
        color: #17202a;
      }

      .empty {
        padding: 40px 12px;
        text-align: center;
        color: #657180;
      }
    </style>
    <section class="panel" role="dialog" aria-modal="true" aria-label="批量保存图片">
      <header class="header">
        <h2>批量保存图片</h2>
        <button class="ghost close" type="button">关闭</button>
      </header>
      <main class="grid"></main>
      <footer class="footer">
        <span class="count">已选 0 / 0</span>
        <button class="confirm" type="button">确认下载</button>
      </footer>
    </section>
  `;

  const grid = shadow.querySelector(".grid");
  const count = shadow.querySelector(".count");
  const confirm = shadow.querySelector(".confirm");
  const close = shadow.querySelector(".close");
  const panel = shadow.querySelector(".panel");

  if (!images.length) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = "当前页面没有可识别图片";
    grid.append(empty);
  }

  function refreshCount() {
    count.textContent = `已选 ${selected.size} / ${visibleImages.length}`;
  }

  images.forEach((image) => {
    const card = document.createElement("label");
    card.className = "card";

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.addEventListener("change", () => {
      if (checkbox.checked) selected.add(image.url);
      else selected.delete(image.url);
      refreshCount();
    });

    const thumb = document.createElement("img");
    thumb.className = "thumb";
    thumb.loading = "lazy";
    thumb.src = image.url;
    thumb.alt = "";
    thumb.addEventListener("load", () => {
      if (!visibleImages.some((item) => item.url === image.url)) {
        visibleImages.push(image);
        refreshCount();
      }
    });
    thumb.addEventListener("error", () => {
      selected.delete(image.url);
      card.remove();
      const index = visibleImages.findIndex((item) => item.url === image.url);
      if (index >= 0) visibleImages.splice(index, 1);
      refreshCount();
      if (!grid.querySelector(".card") && !grid.querySelector(".empty")) {
        const empty = document.createElement("div");
        empty.className = "empty";
        empty.textContent = "当前页面没有可预览图片";
        grid.append(empty);
      }
    });

    const meta = document.createElement("div");
    meta.className = "meta";

    const url = document.createElement("div");
    url.className = "url";
    url.title = image.url;
    url.textContent = image.url;

    const dims = document.createElement("div");
    dims.className = "dims";
    dims.textContent = `${image.width || "未知"} × ${image.height || "未知"}`;

    meta.append(url, dims);
    card.append(checkbox, thumb, meta);
    grid.append(card);
  });

  close.addEventListener("click", closeImagePicker);
  panel.addEventListener("click", (event) => event.stopPropagation());
  pickerHost.addEventListener("click", closeImagePicker);
  confirm.addEventListener("click", async () => {
    const items = visibleImages.filter((image) => selected.has(image.url));
    if (!items.length) return;
    confirm.disabled = true;
    confirm.textContent = "正在保存...";
    await chrome.runtime.sendMessage({
      type: "batch-selection-confirmed",
      items,
      pageUrl
    });
    closeImagePicker();
  });

  document.documentElement.append(pickerHost);
}

function showPageToast(text, tone) {
  toastHost?.remove();
  toastHost = document.createElement("div");
  toastHost.id = "chrome-image-helper-toast";
  const isError = tone === "error";
  toastHost.attachShadow({ mode: "open" }).innerHTML = `
    <style>
      :host {
        all: initial;
        position: fixed;
        top: 18px;
        left: 50%;
        z-index: 2147483647;
        transform: translateX(-50%);
        max-width: min(520px, calc(100vw - 48px));
        padding: 10px 24px;
        border-radius: 8px;
        background: ${isError ? "rgba(183, 64, 54, 0.96)" : "rgba(31, 143, 77, 0.96)"};
        color: #fff;
        box-shadow: 0 12px 30px rgba(10, 18, 28, 0.28);
        font: 14px/1.45 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        text-align: center;
      }

      .content {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 8px;
      }

      .icon {
        flex-shrink: 0;
        width: 22px;
        height: 22px;
        border-radius: 50%;
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 13px;
        font-weight: 700;
        background: rgba(255, 255, 255, 0.24);
        color: #fff;
      }
    </style>
    <div class="content">
      <span class="icon">${isError ? "!" : "✓"}</span>
      <span></span>
    </div>
  `;
  toastHost.shadowRoot.querySelector("span:last-child").textContent = text || "";
  document.documentElement.append(toastHost);
  setTimeout(() => {
    toastHost?.remove();
    toastHost = null;
  }, 2000);
}

function closeImagePicker() {
  pickerHost?.remove();
  pickerHost = null;
}

function hidePageScrollbars() {
  if (captureStyleElement) return;
  captureStyleElement = document.createElement("style");
  captureStyleElement.id = "chrome-image-helper-capture-style";
  captureStyleElement.textContent = `
    html,
    body {
      overflow: hidden !important;
      scrollbar-width: none !important;
    }

    html::-webkit-scrollbar,
    body::-webkit-scrollbar,
    *::-webkit-scrollbar {
      display: none !important;
      width: 0 !important;
      height: 0 !important;
    }
  `;
  document.documentElement.append(captureStyleElement);
}

function restorePageScrollbars() {
  captureStyleElement?.remove();
  captureStyleElement = null;
}

function getPageMetrics() {
  const doc = document.documentElement;
  const body = document.body;
  return {
    scrollX: window.scrollX,
    scrollY: window.scrollY,
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight,
    devicePixelRatio: window.devicePixelRatio || 1,
    totalWidth: Math.max(doc.scrollWidth, body?.scrollWidth || 0, doc.clientWidth),
    totalHeight: Math.max(doc.scrollHeight, body?.scrollHeight || 0, doc.clientHeight)
  };
}
