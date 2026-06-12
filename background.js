const DEFAULT_SETTINGS = {
  pathTemplate: "ChromeImageSaver/{YEAR}/{MONTH}/{DAY}/{URL_DOMAIN}",
  widthFilter: 200,
  askWhereToSave: false
};

const DEFAULT_SHORTCUTS = {
  "batch-save": { code: "KeyQ", altKey: true, ctrlKey: false, shiftKey: false, metaKey: false },
  "visible-screenshot": { code: "KeyW", altKey: true, ctrlKey: false, shiftKey: false, metaKey: false },
  "full-screenshot": { code: "KeyE", altKey: true, ctrlKey: false, shiftKey: false, metaKey: false }
};

chrome.runtime.onInstalled.addListener(async () => {
  const existing = await chrome.storage.local.get(DEFAULT_SETTINGS);
  await chrome.storage.local.set({ ...DEFAULT_SETTINGS, ...existing });

  const { shortcuts } = await chrome.storage.local.get({ shortcuts: null });
  if (!shortcuts) {
    await chrome.storage.local.set({ shortcuts: DEFAULT_SHORTCUTS });
  }

  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "save-image-direct",
      title: "保存图片到指定目录",
      contexts: ["image"]
    });

    chrome.contextMenus.create({
      id: "add-image-to-batch",
      title: "添加到批量列表",
      contexts: ["image"]
    });
  });
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (!info.srcUrl) return;

  if (info.menuItemId === "save-image-direct") {
    const saverUrl = chrome.runtime.getURL(`saver.html?url=${encodeURIComponent(info.srcUrl)}&pageUrl=${encodeURIComponent(tab?.url || "")}`);
    await chrome.windows.create({
      url: saverUrl,
      type: "popup",
      width: 360,
      height: 180,
      focused: true
    });
  }

  if (info.menuItemId === "add-image-to-batch") {
    const { batchQueue = [] } = await chrome.storage.local.get({ batchQueue: [] });
    const exists = batchQueue.some((item) => item.url === info.srcUrl);
    if (!exists) {
      batchQueue.push({
        url: info.srcUrl,
        pageUrl: tab?.url || "",
        width: 0,
        height: 0,
        addedAt: Date.now()
      });
      await chrome.storage.local.set({ batchQueue });
    }
    showBadge("✓", "#1f8f4d");
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    try {
      if (message.type === "capture-visible-tab") {
        const dataUrl = await chrome.tabs.captureVisibleTab(message.windowId ?? sender.tab?.windowId, {
          format: "png"
        });
        sendResponse({ ok: true, dataUrl });
        return;
      }

      if (message.type === "shortcut-action") {
        handleShortcutAction(message.action, sender.tab);
        sendResponse({ ok: true });
        return;
      }

      if (message.type === "show-badge") {
        showBadge(message.text, message.color);
        sendResponse({ ok: true });
        return;
      }

      if (message.type === "batch-selection-confirmed") {
        await chrome.storage.local.set({
          pendingBatch: {
            items: message.items || [],
            pageUrl: message.pageUrl || sender.tab?.url || "",
            tabId: sender.tab?.id,
            createdAt: Date.now()
          }
        });
        await chrome.windows.create({
          url: chrome.runtime.getURL("saver.html?mode=batch"),
          type: "popup",
          width: 380,
          height: 220,
          focused: true
        });
        sendResponse({ ok: true });
        return;
      }

      if (message.type === "notify-tab-toast") {
        if (message.tabId) {
          chrome.tabs.sendMessage(message.tabId, {
            type: "show-page-toast",
            text: message.text,
            tone: message.tone
          }).catch(() => {});
        }
        sendResponse({ ok: true });
        return;
      }

      sendResponse({ ok: false, error: "未知消息类型" });
    } catch (error) {
      showBadge("✗", "#c83c32");
      sendResponse({ ok: false, error: error.message || String(error) });
    }
  })();

  return true;
});

async function handleShortcutAction(action, tab) {
  if (action === "batch-save") {
    try {
      const images = await chrome.tabs.sendMessage(tab.id, { type: "collect-images" });
      if (!images?.ok || !images.images?.length) {
        showBadge("✗", "#c83c32");
        return;
      }
      await chrome.tabs.sendMessage(tab.id, {
        type: "show-image-picker",
        images: images.images,
        pageUrl: tab.url || ""
      });
    } catch {
      showBadge("✗", "#c83c32");
    }
    return;
  }

  if (action === "visible-screenshot") {
    try {
      const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
      await chrome.storage.local.set({
        pendingSave: {
          type: "data-url",
          dataUrl,
          pageUrl: tab.url || "",
          tabId: tab.id,
          createdAt: Date.now()
        }
      });
      await chrome.windows.create({
        url: chrome.runtime.getURL("saver.html?mode=screenshot"),
        type: "popup",
        width: 300,
        height: 120,
        focused: false
      });
    } catch {
      showBadge("✗", "#c83c32");
    }
    return;
  }

  if (action === "full-screenshot") {
    let originalMetrics = null;
    try {
      const metricsResp = await chrome.tabs.sendMessage(tab.id, { type: "get-page-metrics" });
      if (!metricsResp?.ok) throw new Error("无法获取页面尺寸");
      originalMetrics = metricsResp.metrics;

      await chrome.tabs.sendMessage(tab.id, { type: "prepare-capture" });

      const captures = [];
      const viewportHeight = originalMetrics.viewportHeight;
      const stepHeight = Math.max(1, viewportHeight - 4);
      const steps = Math.max(1, Math.ceil(originalMetrics.totalHeight / stepHeight));

      for (let index = 0; index < steps; index += 1) {
        const y = Math.min(index * stepHeight, Math.max(0, originalMetrics.totalHeight - viewportHeight));
        await chrome.tabs.sendMessage(tab.id, { type: "scroll-to", y });
        await delay(700);
        const capture = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
        captures.push({ y, dataUrl: capture });
      }

      await chrome.tabs.sendMessage(tab.id, { type: "restore-scroll", x: originalMetrics.scrollX, y: originalMetrics.scrollY });
      await chrome.tabs.sendMessage(tab.id, { type: "finish-capture" });

      await chrome.storage.local.set({
        pendingSave: {
          type: "stitch",
          captures,
          metrics: originalMetrics,
          pageUrl: tab.url || "",
          tabId: tab.id,
          createdAt: Date.now()
        }
      });
      await chrome.windows.create({
        url: chrome.runtime.getURL("saver.html?mode=screenshot"),
        type: "popup",
        width: 300,
        height: 120,
        focused: false
      });
    } catch (error) {
      if (originalMetrics) {
        chrome.tabs.sendMessage(tab.id, { type: "restore-scroll", x: originalMetrics.scrollX, y: originalMetrics.scrollY }).catch(() => {});
      }
      chrome.tabs.sendMessage(tab.id, { type: "finish-capture" }).catch(() => {});
      showBadge("✗", "#c83c32");
    }
    return;
  }
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function downloadUrl(url, pageUrl = "", prefix = "image") {
  const settings = await getSettings();
  const filename = buildDownloadFilename(settings.pathTemplate, pageUrl, url, prefix);
  const id = await chrome.downloads.download({
    url,
    filename,
    saveAs: settings.askWhereToSave,
    conflictAction: "uniquify"
  });
  showBadge("✓", "#1f8f4d");
  return id;
}

async function downloadDataUrl(dataUrl, pageUrl = "", prefix = "screenshot") {
  const settings = await getSettings();
  const filename = buildDownloadFilename(settings.pathTemplate, pageUrl, "", prefix, "png");
  const id = await chrome.downloads.download({
    url: dataUrl,
    filename,
    saveAs: settings.askWhereToSave,
    conflictAction: "uniquify"
  });
  showBadge("✓", "#1f8f4d");
  return id;
}

async function getSettings() {
  const stored = await chrome.storage.local.get(DEFAULT_SETTINGS);
  return { ...DEFAULT_SETTINGS, ...stored };
}

function buildDownloadFilename(template, pageUrl, resourceUrl, prefix, forcedExt) {
  const now = new Date();
  const values = {
    YEAR: String(now.getFullYear()),
    MONTH: pad(now.getMonth() + 1),
    DAY: pad(now.getDate()),
    URL_DOMAIN: safePathSegment(getDomain(pageUrl || resourceUrl))
  };

  const folder = sanitizePath(
    Object.entries(values).reduce(
      (result, [key, value]) => result.replaceAll(`{${key}}`, value),
      template || DEFAULT_SETTINGS.pathTemplate
    )
  );

  const timestamp =
    `${values.YEAR}${values.MONTH}${values.DAY}_` +
    `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const ext = forcedExt || getExtension(resourceUrl) || "jpg";

  return `${folder}/${safePathSegment(prefix)}_${timestamp}.${ext}`;
}

function getDomain(url) {
  try {
    return new URL(url).hostname || "unknown";
  } catch {
    return "unknown";
  }
}

function getExtension(url) {
  try {
    const pathname = new URL(url).pathname;
    const match = pathname.match(/\.([a-zA-Z0-9]{2,5})$/);
    if (!match) return "";
    const ext = match[1].toLowerCase();
    return ext === "jpeg" ? "jpg" : ext;
  } catch {
    return "";
  }
}

function sanitizePath(path) {
  return path
    .split(/[\\/]+/)
    .map(safePathSegment)
    .filter(Boolean)
    .join("/");
}

function safePathSegment(value) {
  return String(value || "unknown")
    .replace(/[<>:"\\|?*\x00-\x1F]/g, "_")
    .replace(/^\.+$/, "_")
    .slice(0, 80);
}

function pad(value) {
  return String(value).padStart(2, "0");
}

function showBadge(text, color) {
  chrome.action.setBadgeText({ text });
  chrome.action.setBadgeBackgroundColor({ color: color || "#333333" });
  setTimeout(() => chrome.action.setBadgeText({ text: "" }), 1000);
}
