const statusEl = document.querySelector("#status");
const retryBtn = document.querySelector("#retryBtn");
const params = new URLSearchParams(location.search);

if (params.get("mode") === "batch") {
  retryBtn.addEventListener("click", () => reauthorizeAndSave(saveBatchImages));
  saveBatchImages();
} else if (params.get("mode") === "screenshot") {
  retryBtn.addEventListener("click", () => reauthorizeAndSave(saveScreenshotFromShortcut));
  saveScreenshotFromShortcut();
} else {
  retryBtn.addEventListener("click", () => reauthorizeAndSave(saveRightClickImage));
  saveRightClickImage();
}

async function reauthorizeAndSave(saveFn) {
  retryBtn.hidden = true;
  const handle = await getDirectoryHandle();
  if (!handle) {
    statusEl.textContent = "请先选择保存目录";
    retryBtn.hidden = false;
    return;
  }
  const permitted = await ensureDirectoryPermission(handle, true);
  if (!permitted) {
    statusEl.textContent = "目录授权失败，请重新在插件弹窗中选择目录";
    retryBtn.textContent = "重试保存";
    retryBtn.hidden = false;
    return;
  }
  await saveFn();
}

async function saveScreenshotFromShortcut() {
  retryBtn.hidden = true;
  try {
    const { pendingSave } = await chrome.storage.local.get({ pendingSave: null });
    if (!pendingSave) throw new Error("没有待保存的截图");

    let dataUrl;
    if (pendingSave.type === "data-url") {
      dataUrl = pendingSave.dataUrl;
    } else if (pendingSave.type === "stitch") {
      statusEl.textContent = "正在拼接长图...";
      dataUrl = await stitchCaptures(pendingSave.captures, pendingSave.metrics);
    } else {
      throw new Error("未知保存类型");
    }

    await writeBlobToDirectory(dataUrlToBlob(dataUrl), timestampName("screenshot", "png"));
    await chrome.storage.local.remove("pendingSave");
    await chrome.runtime.sendMessage({ type: "show-badge", text: "✓", color: "#1f8f4d" });
    await notifyPageToast(pendingSave.tabId, "截图已保存", "success");
    window.close();
  } catch (error) {
    await chrome.runtime.sendMessage({ type: "show-badge", text: "✗", color: "#c83c32" });
    const { pendingSave } = await chrome.storage.local.get({ pendingSave: null });
    await notifyPageToast(pendingSave?.tabId, error.message === "PERMISSION_EXPIRED" ? "目录授权已失效，请点击重试" : (error.message || "截图保存失败"), "error");
    statusEl.textContent = error.message === "PERMISSION_EXPIRED"
      ? "目录授权已失效，请点击下方按钮重新授权"
      : (error.message || "截图保存失败");
    retryBtn.textContent = error.message === "PERMISSION_EXPIRED" ? "授权并保存" : "重试保存";
    retryBtn.hidden = false;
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
  if (!ctx) throw new Error("无法创建拼接画布");

  for (const capture of captures) {
    const image = await loadBitmap(capture.dataUrl);
    const targetY = Math.round((capture.y || 0) * ratio);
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

async function saveRightClickImage() {
  retryBtn.hidden = true;
  const url = params.get("url");
  if (!url) {
    statusEl.textContent = "没有找到要保存的图片地址";
    return;
  }

  try {
    statusEl.textContent = "正在保存图片...";
    const response = await fetch(url);
    if (!response.ok) throw new Error(`图片读取失败：${response.status}`);
    const blob = await response.blob();
    const ext = extensionFromUrl(url, blob.type);
    await writeBlobToDirectory(blob, timestampName("image", ext));
    await chrome.runtime.sendMessage({ type: "show-badge", text: "✓", color: "#1f8f4d" });
    statusEl.textContent = "图片已保存";
    setTimeout(() => window.close(), 700);
  } catch (error) {
    await chrome.runtime.sendMessage({ type: "show-badge", text: "✗", color: "#c83c32" });
    statusEl.textContent = error.message === "PERMISSION_EXPIRED"
      ? "目录授权已失效，请点击下方按钮重新授权"
      : (error.message || "保存失败");
    retryBtn.textContent = error.message === "PERMISSION_EXPIRED" ? "授权并保存" : "重试保存";
    retryBtn.hidden = false;
  }
}

async function saveBatchImages() {
  retryBtn.hidden = true;
  let failedCount = 0;
  try {
    const { pendingBatch } = await chrome.storage.local.get({ pendingBatch: null });
    const items = pendingBatch?.items || [];
    if (!items.length) throw new Error("没有选择要保存的图片");

    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      statusEl.textContent = `正在保存 ${index + 1}/${items.length}...`;
      try {
        const response = await fetch(item.url);
        if (!response.ok) {
          failedCount += 1;
          continue;
        }
        const blob = await response.blob();
        await writeBlobToDirectory(blob, batchImageName(item.url, blob.type, index + 1));
      } catch (err) {
        if (err.message === "PERMISSION_EXPIRED") throw err;
        failedCount += 1;
      }
    }

    await chrome.storage.local.remove("pendingBatch");
    await chrome.runtime.sendMessage({ type: "show-badge", text: "✓", color: "#1f8f4d" });
    const msg = failedCount > 0
      ? `已保存 ${items.length - failedCount}/${items.length} 张图片`
      : "选中图片已保存";
    await notifyPageToast(pendingBatch?.tabId, msg, failedCount > 0 ? "error" : "success");
    statusEl.textContent = msg;
    setTimeout(() => window.close(), 900);
  } catch (error) {
    await chrome.runtime.sendMessage({ type: "show-badge", text: "✗", color: "#c83c32" });
    const { pendingBatch } = await chrome.storage.local.get({ pendingBatch: null });
    await notifyPageToast(pendingBatch?.tabId, error.message || "批量保存失败", "error");
    statusEl.textContent = error.message === "PERMISSION_EXPIRED"
      ? "目录授权已失效，请点击下方按钮重新授权"
      : (error.message || "批量保存失败");
    retryBtn.textContent = error.message === "PERMISSION_EXPIRED" ? "授权并保存" : "重试保存";
    retryBtn.hidden = false;
  }
}

function notifyPageToast(tabId, text, tone) {
  return chrome.runtime.sendMessage({
    type: "notify-tab-toast",
    tabId,
    text,
    tone
  }).catch(() => {});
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

function batchImageName(url, mimeType, index) {
  const ext = extensionFromUrl(url, mimeType);
  const now = new Date();
  const stamp =
    `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}_` +
    `${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`;
  return `image_${stamp}_${String(index).padStart(3, "0")}.${ext}`;
}
