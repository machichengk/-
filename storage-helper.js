const DIRECTORY_DB_NAME = "chrome-image-helper";
const DIRECTORY_STORE_NAME = "handles";
const DIRECTORY_HANDLE_KEY = "selected-directory";

function openDirectoryDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DIRECTORY_DB_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(DIRECTORY_STORE_NAME);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function saveDirectoryHandle(handle) {
  const db = await openDirectoryDb();
  await transactDirectoryStore(db, "readwrite", (store) => store.put(handle, DIRECTORY_HANDLE_KEY));
  db.close();
}

async function getDirectoryHandle() {
  const db = await openDirectoryDb();
  const handle = await transactDirectoryStore(db, "readonly", (store) => store.get(DIRECTORY_HANDLE_KEY));
  db.close();
  return handle || null;
}

function transactDirectoryStore(db, mode, action) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(DIRECTORY_STORE_NAME, mode);
    const request = action(transaction.objectStore(DIRECTORY_STORE_NAME));
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    transaction.onerror = () => reject(transaction.error);
  });
}

async function ensureDirectoryPermission(handle, writable) {
  if (!handle) return false;
  const options = { mode: writable ? "readwrite" : "read" };
  if ((await handle.queryPermission(options)) === "granted") return true;
  if ((await handle.requestPermission(options)) === "granted") return true;
  return false;
}

async function hasDirectoryPermission(handle, writable) {
  if (!handle) return false;
  const options = { mode: writable ? "readwrite" : "read" };
  return (await handle.queryPermission(options)) === "granted";
}

async function writeBlobToDirectory(blob, filename) {
  const handle = await getDirectoryHandle();
  if (!handle) throw new Error("请先选择保存目录");
  const permitted = await hasDirectoryPermission(handle, true);
  if (!permitted) throw new Error("PERMISSION_EXPIRED");
  const fileHandle = await handle.getFileHandle(sanitizeFileName(filename), { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(blob);
  await writable.close();
}

function sanitizeFileName(filename) {
  return String(filename || "image")
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, "_")
    .replace(/^\.+$/, "_")
    .slice(0, 160);
}

function timestampName(prefix, ext) {
  const now = new Date();
  const stamp =
    `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}_` +
    `${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`;
  return `${prefix}_${stamp}.${ext}`;
}

function pad2(value) {
  return String(value).padStart(2, "0");
}
