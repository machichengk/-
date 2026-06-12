const DEFAULT_SETTINGS = {
  selectedDirectoryName: ""
};

const state = {
  tab: null,
  images: []
};

const elements = {
  pageInfo: document.querySelector("#pageInfo"),
  settingsBtn: document.querySelector("#settingsBtn"),
  batchBtn: document.querySelector("#batchBtn"),
  visibleShotBtn: document.querySelector("#visibleShotBtn"),
  fullShotBtn: document.querySelector("#fullShotBtn"),
  browseFolderBtn: document.querySelector("#browseFolderBtn"),
  savePathBtn: document.querySelector("#savePathBtn"),
  folderPathInput: document.querySelector("#folderPathInput"),
  folderInfo: document.querySelector("#folderInfo"),
  statusText: document.querySelector("#statusText"),
  progressBar: document.querySelector("#progressBar")
};

document.addEventListener("DOMContentLoaded", init);

async function init() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  state.tab = tab;

  const settings = await chrome.storage.local.get(DEFAULT_SETTINGS);
  updateFolderInfo(settings.selectedDirectoryName);

  bindEvents();
  await loadImages();
}

function bindEvents() {
  elements.settingsBtn.addEventListener("click", openSettings);
  elements.batchBtn.addEventListener("click", openBatchModal);
  elements.visibleShotBtn.addEventListener("click", captureVisible);
  elements.fullShotBtn.addEventListener("click", captureFullPage);
  elements.browseFolderBtn.addEventListener("click", chooseFolder);
  elements.savePathBtn.addEventListener("click", saveInputPath);
  elements.folderPathInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      saveInputPath();
    }
  });
}

async function loadImages() {
  setBusy(true);
  setStatus("正在读取页面图片", 20);
  try {
    const pageImages = await sendToTab({ type: "collect-images" });
    const { batchQueue = [] } = await chrome.storage.local.get({ batchQueue: [] });
    state.images = mergeImages(pageImages.images || [], batchQueue);
    elements.pageInfo.textContent = `${getHost(state.tab.url)} · ${state.images.length} 张图片`;
    setStatus("图片读取完成", 100);
  } catch (error) {
    setStatus(`读取失败：${error.message}`, 0);
    showBadge("✗", "#c83c32");
  } finally {
    setBusy(false);
  }
}

async function openBatchModal() {
  await ensureSavedDirectoryReady();
  await loadImages();
  await sendToTab({
    type: "show-image-picker",
    images: state.images,
    pageUrl: state.tab.url
  });
  setStatus("已在网页中打开图片选择弹窗", 100);
  window.close();
}

function mergeImages(pageImages, queueImages) {
  const map = new Map();
  [...pageImages, ...queueImages].forEach((image) => {
    if (!image.url) return;
    const key = canonicalUrl(image.url);
    if (map.has(key)) return;
    map.set(key, image);
  });
  return Array.from(map.values());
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

async function captureVisible() {
  setBusy(true);
  try {
    await ensureSavedDirectoryReady();
    setStatus("正在截取当前屏幕", 40);
    const result = await captureWithoutScrollbars();
    await writeBlobToDirectory(dataUrlToBlob(result.dataUrl), timestampName("screenshot", "png"));
    setStatus("当前屏幕截图已保存", 100);
    showPageToast("当前屏幕截图已保存", "success");
    showBadge("✓", "#1f8f4d");
  } catch (error) {
    setStatus(`截屏失败：${error.message}`, 0);
    showPageToast(`截屏失败：${error.message}`, "error");
    showBadge("✗", "#c83c32");
  } finally {
    setBusy(false);
  }
}

async function captureFullPage() {
  setBusy(true);
  let originalMetrics = null;
  try {
    await ensureSavedDirectoryReady();
    originalMetrics = (await sendToTab({ type: "get-page-metrics" })).metrics;
    await sendToTab({ type: "prepare-capture" });
    const captures = [];
    const viewportHeight = originalMetrics.viewportHeight;
    const stepHeight = Math.max(1, viewportHeight - 4);
    const steps = Math.max(1, Math.ceil(originalMetrics.totalHeight / stepHeight));

    for (let index = 0; index < steps; index += 1) {
      const y = Math.min(index * stepHeight, Math.max(0, originalMetrics.totalHeight - viewportHeight));
      const scrollResult = await sendToTab({ type: "scroll-to", y });
      await delay(700);
      const capture = await captureCurrentWindow();
      captures.push({ y: scrollResult.y ?? y, dataUrl: capture.dataUrl });
      setStatus(`长截屏进度 ${index + 1}/${steps}`, Math.round(((index + 1) / steps) * 85));
    }

    await sendToTab({ type: "restore-scroll", x: originalMetrics.scrollX, y: originalMetrics.scrollY });
    await sendToTab({ type: "finish-capture" });
    setStatus("正在拼接长图", 90);
    const fullImage = await stitchCaptures(captures, originalMetrics);
    await writeBlobToDirectory(dataUrlToBlob(fullImage), timestampName("fullpage", "png"));
    setStatus("长截屏已保存", 100);
    showPageToast("长截屏已保存", "success");
    showBadge("✓", "#1f8f4d");
  } catch (error) {
    if (originalMetrics) {
      sendToTab({ type: "restore-scroll", x: originalMetrics.scrollX, y: originalMetrics.scrollY }).catch(() => {});
    }
    sendToTab({ type: "finish-capture" }).catch(() => {});
    setStatus(`长截屏保存失败：${error.message}`, 0);
    showPageToast(`长截屏保存失败：${error.message}`, "error");
    showBadge("✗", "#c83c32");
  } finally {
    setBusy(false);
  }
}

async function stitchCaptures(captures, metrics) {
  const ratio = metrics.devicePixelRatio || 1;
  const width = Math.round(metrics.viewportWidth * ratio);
  const height = Math.round(metrics.totalHeight * ratio);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("浏览器无法创建拼接画布");

  for (const capture of captures) {
    const image = await loadBitmap(capture.dataUrl);
    const targetY = Math.round(capture.y * ratio);
    const sourceHeight = Math.min(image.height, height - targetY);
    if (sourceHeight > 0) {
      ctx.drawImage(image, 0, 0, width, sourceHeight, 0, targetY, width, sourceHeight);
    }
  }

  return canvas.toDataURL("image/png");
}

function loadBitmap(dataUrl) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("截图片段加载失败"));
    image.src = dataUrl;
  });
}

async function chooseFolder() {
  if (!window.showDirectoryPicker) {
    setStatus("当前浏览器不支持系统目录选择", 0);
    showBadge("✗", "#c83c32");
    return;
  }

  try {
    const handle = await window.showDirectoryPicker({ mode: "readwrite" });
    await saveDirectoryHandle(handle);
    const permitted = await ensureDirectoryPermission(handle, true);
    if (!permitted) throw new Error("目录授权失败");
    await chrome.storage.local.set({
      selectedDirectoryName: handle.name,
      hasDirectoryAccess: true
    });
    updateFolderInfo(handle.name);
    setStatus(`已选择保存目录：${handle.name}`, 100);
    showBadge("✓", "#1f8f4d");
  } catch (error) {
    if (error.name !== "AbortError") {
      setStatus(`选择目录失败：${error.message}`, 0);
      showBadge("✗", "#c83c32");
    }
  }
}

function saveInputPath() {
  const path = elements.folderPathInput.value.trim();
  if (!path) {
    setStatus("请先输入文件夹路径", 0);
    return;
  }
  chrome.storage.local.set({ selectedDirectoryName: path });
  updateFolderInfo(path);
  setStatus(`已记录路径：${path}`, 100);
  showBadge("✓", "#1f8f4d");
}

async function ensureSavedDirectoryReady() {
  const handle = await getDirectoryHandle();
  if (!handle) throw new Error('请先选择目录授权保存路径');
  const permitted = await ensureDirectoryPermission(handle, true);
  if (!permitted) throw new Error('保存目录授权已失效，请重新选择目录授权');
}

function updateFolderInfo(name) {
  elements.folderInfo.textContent = name
    ? `当前保存目录：${name}`
    : "未选择系统目录时，将无法直接保存到指定路径。";
  elements.folderPathInput.value = name || "";
}

function uniqueImageName(url, mimeType, index) {
  const ext = extensionFromUrl(url, mimeType);
  const now = new Date();
  const stamp =
    `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}_` +
    `${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`;
  return `image_${stamp}_${String(index).padStart(3, "0")}.${ext}`;
}

function extensionFromUrl(url, mimeType) {
  try {
    const match = new URL(url).pathname.match(/\.([a-zA-Z0-9]{2,5})$/);
    if (match) return match[1].toLowerCase() === "jpeg" ? "jpg" : match[1].toLowerCase();
  } catch {
  }
  if (mimeType === "image/png") return "png";
  if (mimeType === "image/webp") return "webp";
  if (mimeType === "image/gif") return "gif";
  return "jpg";
}

function dataUrlToBlob(dataUrl) {
  const [header, base64] = dataUrl.split(",");
  const mime = header.match(/data:([^;]+)/)?.[1] || "image/png";
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return new Blob([bytes], { type: mime });
}

function setBusy(isBusy) {
  [
    elements.batchBtn,
    elements.visibleShotBtn,
    elements.fullShotBtn,
    elements.browseFolderBtn,
    elements.savePathBtn
  ].forEach((button) => {
    button.disabled = isBusy;
  });
}

function setStatus(text, percent) {
  elements.statusText.textContent = text;
  elements.progressBar.style.width = `${Math.max(0, Math.min(100, percent || 0))}%`;
}

function showBadge(text, color) {
  sendToBackground({ type: "show-badge", text, color }).catch(() => {});
}

function showPageToast(text, tone) {
  sendToTab({ type: "show-page-toast", text, tone }).catch(() => {});
}

function captureCurrentWindow() {
  return sendToBackground({
    type: "capture-visible-tab",
    windowId: state.tab.windowId
  });
}

async function captureWithoutScrollbars() {
  await sendToTab({ type: "prepare-capture" });
  try {
    await delay(180);
    return await captureCurrentWindow();
  } finally {
    await sendToTab({ type: "finish-capture" }).catch(() => {});
  }
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sendToTab(message) {
  return new Promise((resolve, reject) => {
    chrome.tabs.sendMessage(state.tab.id, message, (response) => {
      const error = chrome.runtime.lastError;
      if (error) {
        reject(new Error(error.message));
        return;
      }
      if (!response?.ok) {
        reject(new Error(response?.error || "页面没有响应"));
        return;
      }
      resolve(response);
    });
  });
}

function sendToBackground(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, (response) => {
      const error = chrome.runtime.lastError;
      if (error) {
        reject(new Error(error.message));
        return;
      }
      if (!response?.ok) {
        reject(new Error(response?.error || "后台没有响应"));
        return;
      }
      resolve(response);
    });
  });
}

function getHost(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return "当前页面";
  }
}

function openSettings() {
  chrome.windows.create({
    url: chrome.runtime.getURL("settings.html"),
    type: "popup",
    width: 420,
    height: 520,
    focused: true
  });
}
