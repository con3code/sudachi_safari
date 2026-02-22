import { analyzeText } from "./analysis-service.js";
import { formatErrorMessage } from "../shared/error-utils.js";
import {
  BACKGROUND_ANALYZE_MESSAGE_TYPE,
  BACKGROUND_PREPARE_MESSAGE_TYPE
} from "./message-types.js";
import {
  callRuntimeSendMessage,
  getRuntimeAPI
} from "./runtime-utils.js";
import {
  clearDictionaryBytesCache,
  hasFullDictionary,
  loadDictionaryBytesFromNative,
  loadHostDictionaryStatus
} from "./native-bridge.js";

const ui = {
  input: document.getElementById("text"),
  mode: document.getElementById("mode"),
  runButton: document.getElementById("run"),
  output: document.getElementById("output")
};

const REMOTE_FULL_ASSET_ENDPOINTS = [
  "https://api.github.com/repos/WorksApplications/SudachiDict/releases/latest",
  "https://api.github.com/repos/WorksApplications/SudachiDict/releases?per_page=20"
];
const OFFICIAL_FULL_ZIP_BASE_URL = "https://sudachi.s3.ap-northeast-1.amazonaws.com/sudachidict/";
const OFFICIAL_FULL_ZIP_URL = "https://sudachi.s3.ap-northeast-1.amazonaws.com/sudachidict/sudachi-dictionary-latest-full.zip";

let adapterModule = null;
let adapterModulePromise = null;
let initError = null;
let initialized = false;
let hostState = {
  preferredEngine: "wasm",
  dictionaryInfo: null,
  dictionaryWarning: null,
  nativeAvailable: true,
  persistentCacheEnabled: false
};
let fullWasmDictionaryCache = {
  key: null,
  bytes: null
};
let remoteFullDictionaryAssetCache = null;
let remoteFullArchiveDictionaryCache = {
  key: null,
  bytes: null
};
let latestAnalyzeRequestId = 0;
const LOCAL_EMBEDDED_WASM_COOLDOWN_MS = 30 * 1000;
let localEmbeddedWasmDisabledUntil = 0;

function isLatestAnalyzeRequest(requestId) {
  return requestId === latestAnalyzeRequestId;
}

function prependWarningLines(output, warnings) {
  const filtered = warnings.filter((line) => typeof line === "string" && line.trim().length > 0);
  if (!filtered.length) {
    return output;
  }
  return `${filtered.map((line) => `[警告] ${line}`).join("\n")}\n\n${output}`;
}

function clearLocalDictionaryCaches(dictionaryInfo = null) {
  fullWasmDictionaryCache = {
    key: null,
    bytes: null
  };
  remoteFullArchiveDictionaryCache = {
    key: null,
    bytes: null
  };
  remoteFullDictionaryAssetCache = null;
  clearDictionaryBytesCache(dictionaryInfo);
}

async function sendRuntimeMessage(payload) {
  const runtime = getRuntimeAPI();
  if (!runtime) {
    throw new Error("runtime.sendMessage is unavailable.");
  }
  return callRuntimeSendMessage(runtime, payload);
}

async function prepareBackgroundAnalyzer() {
  const response = await sendRuntimeMessage({
    type: BACKGROUND_PREPARE_MESSAGE_TYPE
  });
  if (!response?.ok) {
    throw new Error(response?.error ?? "background prepare failed");
  }
}

async function analyzeInBackground(text, mode) {
  const response = await sendRuntimeMessage({
    type: BACKGROUND_ANALYZE_MESSAGE_TYPE,
    text,
    mode
  });
  if (!response?.ok || typeof response.output !== "string") {
    throw new Error(response?.error ?? "background analyze failed");
  }
  return response.output;
}

function wait(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, Math.max(0, ms));
  });
}

function isTransientBackgroundStartupError(error) {
  const reason = formatErrorMessage(error);
  return reason.includes("Receiving end does not exist")
    || reason.includes("message port closed")
    || reason.includes("context invalidated")
    || reason.includes("runtime.sendMessage is unavailable");
}

function shouldFallbackToLocalAnalyzer(error) {
  const reason = formatErrorMessage(error);
  if (isExpectedNativeBridgeUnavailable(reason)) {
    return true;
  }
  if (reason.includes("Full辞書が未ダウンロードです。")) {
    return true;
  }
  if (reason.includes("Full辞書の状態取得に失敗しました。")) {
    return true;
  }
  return reason.includes("runtime.sendMessage is unavailable")
    || reason.includes("Receiving end does not exist")
    || reason.includes("message port closed")
    || reason.includes("context invalidated");
}

function isEmbeddedWasmTrapError(error) {
  const reason = formatErrorMessage(error);
  if (!reason.includes("Unreachable code should not be executed")) {
    return false;
  }
  return reason.includes("wasm.tokenize(")
    || reason.includes("__wbindgen_malloc")
    || reason.includes("malloc(arg.length");
}

function shouldSkipLocalEmbeddedWasm() {
  return Date.now() < localEmbeddedWasmDisabledUntil;
}

function markLocalEmbeddedWasmTemporarilyBroken() {
  localEmbeddedWasmDisabledUntil = Date.now() + LOCAL_EMBEDDED_WASM_COOLDOWN_MS;
}

async function analyzeInBackgroundWithWarmRetry(text, mode) {
  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (attempt > 0) {
      await wait(80 * attempt);
    }

    try {
      await prepareBackgroundAnalyzer();
    } catch (error) {
      if (!isTransientBackgroundStartupError(error)) {
        throw error;
      }
      lastError = error;
      continue;
    }

    try {
      return await analyzeInBackground(text, mode);
    } catch (error) {
      if (!isTransientBackgroundStartupError(error)) {
        throw error;
      }
      lastError = error;
    }
  }
  throw lastError ?? new Error("background analyze failed");
}

async function analyzeInBackgroundResilient(text, mode) {
  try {
    return await analyzeInBackgroundWithWarmRetry(text, mode);
  } catch (error) {
    if (isTransientBackgroundStartupError(error)) {
      throw error;
    }
  }

  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await prepareBackgroundAnalyzer();
      if (attempt > 0) {
        await wait(120 * (attempt + 1));
      }
      return await analyzeInBackground(text, mode);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError ?? new Error("background analyze failed");
}

async function recoverViaBackgroundAfterLocalTrap(text, mode) {
  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await prepareBackgroundAnalyzer();
      if (attempt > 0) {
        await wait(140 * (attempt + 1));
      }
      return await analyzeInBackgroundResilient(text, mode);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError ?? new Error("background recovery failed");
}

function isExpectedNativeBridgeUnavailable(reason) {
  if (typeof reason !== "string") {
    return false;
  }
  return reason.includes("Invalid call to runtime.sendNativeMessage")
    || reason.includes("runtime.sendNativeMessage is unavailable")
    || reason.includes("Native messaging API is unavailable.")
    || reason.includes("Native host app was not reachable.");
}

function shouldRetryWithCacheResetForResult(result) {
  if (result?.fellBackFromFull !== true) {
    return false;
  }
  const reason = typeof result?.fullDictionaryInitError === "string"
    ? result.fullDictionaryInitError.toLowerCase()
    : "";
  if (!reason) {
    return true;
  }
  if (reason.includes("out of memory")) {
    return false;
  }
  if (reason.includes("malloc(arg.length") || reason.includes("__wbindgen_malloc")) {
    return false;
  }
  if (reason.includes("sudachistateless_new")) {
    return false;
  }
  if (reason.includes("full dictionary unavailable")) {
    return false;
  }
  if (reason.includes("full辞書の状態取得に失敗")) {
    return false;
  }
  return true;
}

function applyModePolicy(state) {
  if (!["A", "B", "C"].includes(ui.mode.value)) {
    ui.mode.value = "C";
  }
  ui.mode.disabled = false;
  ui.mode.title = "";
}

function buildReadyMessage(state) {
  if (state.preferredEngine === "full" && hasFullDictionary(state.dictionaryInfo)) {
    if (state.dictionaryWarning) {
      return `準備完了（設定: Full辞書 / WASM。注記: ${state.dictionaryWarning}）。解析ボタンを押してください。`;
    }
    return `準備完了（設定: Full辞書 / WASM。辞書: ${state.dictionaryInfo.path}）。解析ボタンを押してください。`;
  }
  if (state.preferredEngine === "full" && !hasFullDictionary(state.dictionaryInfo)) {
    return "準備完了（設定: Full辞書 / 未ダウンロード。ホストアプリからダウンロードしてください）。";
  }
  if (state.dictionaryWarning) {
    return `準備完了（警告: ホスト連携不可のためWASMで実行します: ${state.dictionaryWarning}）。`;
  }
  return "準備完了（設定: WASM内蔵辞書）。解析ボタンを押してください。";
}

function makeDictionaryKey(info) {
  const path = typeof info?.path === "string" ? info.path : "";
  const size = Number(info?.size ?? 0);
  const updatedAt = typeof info?.updated_at === "string" ? info.updated_at : "";
  return `${path}|${size}|${updatedAt}`;
}

function detectAssetKind(name, url) {
  const lower = `${name}|${url}`.toLowerCase();
  if (lower.includes(".dic")) {
    return "dic";
  }
  if (lower.includes(".zip") || lower.includes(".whl")) {
    return "archive";
  }
  return null;
}

function scoreRemoteAsset(name, url) {
  const kind = detectAssetKind(name, url);
  if (!kind) {
    return -1;
  }
  let score = 0;
  const lower = name.toLowerCase();
  if (kind === "dic") score += 800;
  if (kind === "archive") score += 400;
  if (lower.includes("system_full")) score += 300;
  if (lower.includes("full")) score += 200;
  if (lower.includes("dictionary")) score += 40;
  if (lower.endsWith(".zip")) score += 20;
  if (lower.endsWith(".whl")) score += 10;
  return score;
}

function selectBestRemoteAsset(assets) {
  if (!Array.isArray(assets)) {
    return null;
  }
  let best = null;
  for (const asset of assets) {
    const name = typeof asset?.name === "string" ? asset.name : "";
    const url = typeof asset?.browser_download_url === "string" ? asset.browser_download_url : "";
    const score = scoreRemoteAsset(name, url);
    if (score < 0 || !/^https?:\/\//i.test(url)) {
      continue;
    }
    if (!best || score > best.score) {
      best = {
        score,
        name,
        url,
        kind: detectAssetKind(name, url)
      };
    }
  }
  return best;
}

function parseReleasePayload(payload) {
  if (Array.isArray(payload)) {
    for (const release of payload) {
      const selected = selectBestRemoteAsset(release?.assets);
      if (selected) {
        return selected;
      }
    }
    return null;
  }

  return selectBestRemoteAsset(payload?.assets);
}

function extractDictionaryVersionDate(remoteAsset) {
  const candidates = [
    typeof remoteAsset?.name === "string" ? remoteAsset.name : "",
    typeof remoteAsset?.url === "string" ? remoteAsset.url : ""
  ];

  for (const candidate of candidates) {
    const zipMatch = candidate.match(/sudachi-dictionary-(\d{8})-full\.zip/i);
    if (zipMatch) {
      return zipMatch[1];
    }
    const whlMatch = candidate.match(/sudachidict_full-(\d{8})-py3-none-any\.whl/i);
    if (whlMatch) {
      return whlMatch[1];
    }
  }
  return null;
}

function buildOfficialVersionedArchiveAsset(remoteAsset) {
  const versionDate = extractDictionaryVersionDate(remoteAsset);
  if (!versionDate) {
    return null;
  }
  return {
    name: `sudachi-dictionary-${versionDate}-full.zip`,
    kind: "archive",
    url: `${OFFICIAL_FULL_ZIP_BASE_URL}sudachi-dictionary-${versionDate}-full.zip`
  };
}

async function resolveRemoteFullDictionaryAsset() {
  if (remoteFullDictionaryAssetCache && typeof remoteFullDictionaryAssetCache.url === "string") {
    return remoteFullDictionaryAssetCache;
  }

  for (const endpoint of REMOTE_FULL_ASSET_ENDPOINTS) {
    try {
      const response = await fetch(endpoint, {
        method: "GET",
        headers: {
          Accept: "application/vnd.github+json"
        }
      });
      if (!response.ok) {
        continue;
      }
      const json = await response.json();
      const selected = parseReleasePayload(json);
      if (selected) {
        remoteFullDictionaryAssetCache = selected;
        return selected;
      }
    } catch {
      // Try next endpoint.
    }
  }

  return null;
}

function findEndOfCentralDirectoryOffset(view) {
  const minOffset = Math.max(0, view.byteLength - (0xffff + 22));
  for (let offset = view.byteLength - 22; offset >= minOffset; offset -= 1) {
    if (view.getUint32(offset, true) === 0x06054b50) {
      return offset;
    }
  }
  return -1;
}

function parseZipEntries(zipBytes) {
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  const eocdOffset = findEndOfCentralDirectoryOffset(view);
  if (eocdOffset < 0) {
    throw new Error("ZIP終端(EOCD)が見つかりません。");
  }

  const centralDirectorySize = view.getUint32(eocdOffset + 12, true);
  const centralDirectoryOffset = view.getUint32(eocdOffset + 16, true);
  const centralDirectoryEnd = centralDirectoryOffset + centralDirectorySize;

  const decoder = new TextDecoder();
  const entries = [];
  let offset = centralDirectoryOffset;

  while (offset + 46 <= view.byteLength && offset < centralDirectoryEnd) {
    const signature = view.getUint32(offset, true);
    if (signature !== 0x02014b50) {
      break;
    }
    const compressionMethod = view.getUint16(offset + 10, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const uncompressedSize = view.getUint32(offset + 24, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const localHeaderOffset = view.getUint32(offset + 42, true);

    const nameStart = offset + 46;
    const nameEnd = nameStart + nameLength;
    if (nameEnd > view.byteLength) {
      break;
    }

    const name = decoder.decode(zipBytes.subarray(nameStart, nameEnd));
    entries.push({
      name,
      compressionMethod,
      compressedSize,
      uncompressedSize,
      localHeaderOffset
    });

    offset = nameEnd + extraLength + commentLength;
  }

  return entries;
}

function selectBestDicEntry(entries) {
  let best = null;
  for (const entry of entries) {
    const lower = entry.name.toLowerCase();
    if (!lower.endsWith(".dic")) {
      continue;
    }
    let score = 0;
    if (lower.includes("system_full.dic")) score += 500;
    if (lower.includes("full")) score += 200;
    if (lower.includes("system")) score += 50;
    if (!best || score > best.score) {
      best = { score, entry };
    }
  }
  return best?.entry ?? null;
}

async function inflateDeflateRaw(compressedBytes) {
  if (typeof DecompressionStream !== "function") {
    throw new Error("このブラウザではZIP展開(DecompressionStream)をサポートしていません。");
  }
  const stream = new Blob([compressedBytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  const buffer = await new Response(stream).arrayBuffer();
  return new Uint8Array(buffer);
}

async function extractDicBytesFromArchive(archiveBytes) {
  const entries = parseZipEntries(archiveBytes);
  const target = selectBestDicEntry(entries);
  if (!target) {
    throw new Error("ZIP内に .dic ファイルが見つかりません。");
  }

  const view = new DataView(archiveBytes.buffer, archiveBytes.byteOffset, archiveBytes.byteLength);
  const localHeaderOffset = target.localHeaderOffset;
  if (localHeaderOffset + 30 > view.byteLength || view.getUint32(localHeaderOffset, true) !== 0x04034b50) {
    throw new Error("ZIPのローカルヘッダが不正です。");
  }

  const nameLength = view.getUint16(localHeaderOffset + 26, true);
  const extraLength = view.getUint16(localHeaderOffset + 28, true);
  const dataStart = localHeaderOffset + 30 + nameLength + extraLength;
  const dataEnd = dataStart + target.compressedSize;
  if (dataEnd > archiveBytes.byteLength) {
    throw new Error("ZIPの圧縮データ領域が不正です。");
  }
  const compressed = archiveBytes.subarray(dataStart, dataEnd);

  if (target.compressionMethod === 0) {
    return compressed.slice();
  }
  if (target.compressionMethod === 8) {
    return inflateDeflateRaw(compressed);
  }
  throw new Error(`未対応の圧縮方式です (method=${target.compressionMethod})。`);
}

async function fetchBytes(url) {
  const response = await fetch(url, {
    method: "GET"
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}: ${url}`);
  }
  const buffer = await response.arrayBuffer();
  return new Uint8Array(buffer);
}

async function resolveDictionaryInputFromRemoteAsset(remoteAsset, nativeReason) {
  if (!remoteAsset?.kind || typeof remoteAsset.url !== "string" || remoteAsset.url.length === 0) {
    throw new Error("remote asset is invalid");
  }

  const fallbackWarning = isExpectedNativeBridgeUnavailable(nativeReason)
    ? null
    : `Swift辞書の受け渡しに失敗したため、リモート辞書を使用します: ${nativeReason}`;

  if (remoteAsset.kind === "dic") {
    return {
      dictionaryURL: remoteAsset.url,
      dictionaryBytes: null,
      dictionaryKey: `remote:${remoteAsset.url}`,
      warning: fallbackWarning
    };
  }

  if (remoteAsset.kind === "archive") {
    if (remoteFullArchiveDictionaryCache.key === remoteAsset.url && remoteFullArchiveDictionaryCache.bytes) {
      return {
        dictionaryURL: null,
        dictionaryBytes: remoteFullArchiveDictionaryCache.bytes,
        dictionaryKey: `remote-archive:${remoteAsset.url}`,
        warning: fallbackWarning
      };
    }

    const archiveBytes = await fetchBytes(remoteAsset.url);
    const extractedDicBytes = await extractDicBytesFromArchive(archiveBytes);
    remoteFullArchiveDictionaryCache = {
      key: remoteAsset.url,
      bytes: extractedDicBytes
    };

    return {
      dictionaryURL: null,
      dictionaryBytes: extractedDicBytes,
      dictionaryKey: `remote-archive:${remoteAsset.url}`,
      warning: fallbackWarning
    };
  }

  throw new Error(`unsupported remote asset kind: ${remoteAsset.kind}`);
}

async function resolveWasmDictionaryInput(state) {
  if (state.preferredEngine !== "full" || !hasFullDictionary(state.dictionaryInfo)) {
    return {
      dictionaryURL: null,
      dictionaryBytes: null,
      dictionaryKey: null,
      warning: null
    };
  }

  const dictionaryKey = makeDictionaryKey(state.dictionaryInfo);

  if (fullWasmDictionaryCache.key === dictionaryKey && fullWasmDictionaryCache.bytes) {
    return {
      dictionaryURL: null,
      dictionaryBytes: fullWasmDictionaryCache.bytes,
      dictionaryKey: dictionaryKey,
      warning: null
    };
  }

  let nativeBytesError = null;

  try {
    const loaded = await loadDictionaryBytesFromNative(state.dictionaryInfo);
    fullWasmDictionaryCache = {
      key: loaded.key,
      bytes: loaded.bytes
    };
    return {
      dictionaryURL: null,
      dictionaryBytes: loaded.bytes,
      dictionaryKey: loaded.key,
      warning: null
    };
  } catch (error) {
    nativeBytesError = error;
  }

  const nativeReason = formatErrorMessage(nativeBytesError);

  const remoteCandidates = [];
  const discoveredAsset = await resolveRemoteFullDictionaryAsset();
  const officialVersionedAsset = buildOfficialVersionedArchiveAsset(discoveredAsset);
  if (officialVersionedAsset?.url) {
    remoteCandidates.push(officialVersionedAsset);
  }
  if (discoveredAsset?.url) {
    remoteCandidates.push(discoveredAsset);
  }
  remoteCandidates.push({
    name: "sudachi-dictionary-latest-full.zip",
    url: OFFICIAL_FULL_ZIP_URL,
    kind: "archive"
  });

  const remoteErrors = [];
  const visitedURLs = new Set();
  for (const remoteAsset of remoteCandidates) {
    if (!remoteAsset?.url || visitedURLs.has(remoteAsset.url)) {
      continue;
    }
    visitedURLs.add(remoteAsset.url);
    try {
      return await resolveDictionaryInputFromRemoteAsset(remoteAsset, nativeReason);
    } catch (error) {
      remoteErrors.push(`${remoteAsset.url}: ${formatErrorMessage(error)}`);
    }
  }

  return {
    dictionaryURL: null,
    dictionaryBytes: null,
    dictionaryKey: dictionaryKey,
    warning: `Full辞書WASM向け辞書の取得に失敗しました: native=${nativeReason}; remote=${remoteErrors.join(" / ")}`
  };
}

async function refreshHostState() {
  hostState = await loadHostDictionaryStatus();
  applyModePolicy(hostState);
}

async function ensureInitialized() {
  if (initialized || initError) {
    return;
  }
  ui.output.textContent = "初期化中...";

  try {
    await refreshHostState();
    void prepareBackgroundAnalyzer().catch(() => {
      // Ignore warm-up errors. Fallback path handles runtime differences.
    });
    initialized = true;
    ui.output.textContent = buildReadyMessage(hostState);
  } catch (error) {
    initError = error;
    ui.output.textContent = `初期化に失敗しました: ${formatErrorMessage(error)}`;
  }
}

async function ensureAdapterLoaded() {
  if (adapterModule) {
    return adapterModule;
  }
  if (adapterModulePromise) {
    return adapterModulePromise;
  }
  adapterModulePromise = import("../sudachi-adapter.js")
    .then((module) => {
      adapterModule = module;
      return module;
    })
    .finally(() => {
      adapterModulePromise = null;
    });
  return adapterModulePromise;
}

async function analyzeLocallyWithRetry(text, mode, requestId) {
  await refreshHostState();
  if (!isLatestAnalyzeRequest(requestId)) {
    return null;
  }
  const adapter = await ensureAdapterLoaded();
  if (!isLatestAnalyzeRequest(requestId)) {
    return null;
  }

  let stateForAttempt = hostState;
  let didRetryAfterCacheReset = false;
  let retryRefreshWarning = null;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const wasmInput = await resolveWasmDictionaryInput(stateForAttempt);
    if (!isLatestAnalyzeRequest(requestId)) {
      return null;
    }
    const result = await analyzeText({
      adapterModule: adapter,
      text,
      mode,
      wasmDictionaryURL: wasmInput.dictionaryURL,
      wasmDictionaryBytes: wasmInput.dictionaryBytes,
      wasmDictionaryKey: wasmInput.dictionaryKey,
      preferredEngine: stateForAttempt.preferredEngine,
      dictionaryInfo: stateForAttempt.dictionaryInfo,
      dictionaryWarning: stateForAttempt.dictionaryWarning
    });
    if (!isLatestAnalyzeRequest(requestId)) {
      return null;
    }

    const shouldRetryWithCacheReset = (
      attempt === 0
      && stateForAttempt.preferredEngine === "full"
      && hasFullDictionary(stateForAttempt.dictionaryInfo)
      && shouldRetryWithCacheResetForResult(result)
    );
    if (shouldRetryWithCacheReset) {
      didRetryAfterCacheReset = true;
      clearLocalDictionaryCaches(stateForAttempt.dictionaryInfo);
      try {
        await refreshHostState();
        if (!isLatestAnalyzeRequest(requestId)) {
          return null;
        }
        stateForAttempt = hostState;
      } catch (error) {
        retryRefreshWarning = `キャッシュ破棄後の辞書状態再取得に失敗しました: ${formatErrorMessage(error)}`;
      }
      continue;
    }

    const warnings = [];
    if (wasmInput.warning) {
      warnings.push(wasmInput.warning);
    }
    if (didRetryAfterCacheReset) {
      if (result.fellBackFromFull) {
        warnings.push("Full辞書初期化失敗を検知したためキャッシュを自動破棄して再取得を1回再試行しましたが、改善しませんでした。");
      } else {
        warnings.push("Full辞書初期化失敗を検知したためキャッシュを自動破棄して再取得を1回再試行し、復旧しました。");
      }
      if (retryRefreshWarning) {
        warnings.push(retryRefreshWarning);
      }
    }
    return prependWarningLines(result.output, warnings);
  }

  throw new Error("local analysis retry exhausted");
}

void ensureInitialized();

ui.runButton.addEventListener("click", async () => {
  const requestId = ++latestAnalyzeRequestId;
  const text = ui.input.value.trim();
  if (!text) {
    if (isLatestAnalyzeRequest(requestId)) {
      ui.output.textContent = "解析するテキストを入力してください。";
    }
    return;
  }

  ui.runButton.disabled = true;
  ui.output.textContent = "解析中...";

  try {
    await ensureInitialized();
    if (!isLatestAnalyzeRequest(requestId) || initError) {
      return;
    }

    try {
      const backgroundOutput = await analyzeInBackgroundResilient(text, ui.mode.value);
      if (!isLatestAnalyzeRequest(requestId)) {
        return;
      }
      ui.output.textContent = backgroundOutput;
      return;
    } catch (backgroundError) {
      if (!isLatestAnalyzeRequest(requestId)) {
        return;
      }
      if (!shouldFallbackToLocalAnalyzer(backgroundError)) {
        throw backgroundError;
      }
    }

    if (shouldSkipLocalEmbeddedWasm()) {
      const recoveredOutput = await recoverViaBackgroundAfterLocalTrap(text, ui.mode.value);
      if (!isLatestAnalyzeRequest(requestId)) {
        return;
      }
      ui.output.textContent = prependWarningLines(
        recoveredOutput,
        ["内蔵WASMの一時障害を検知したため、background経路で復旧しました。"]
      );
      return;
    }

    let localOutput;
    try {
      localOutput = await analyzeLocallyWithRetry(text, ui.mode.value, requestId);
    } catch (localError) {
      if (!isEmbeddedWasmTrapError(localError)) {
        throw localError;
      }
      markLocalEmbeddedWasmTemporarilyBroken();
      const recoveredOutput = await recoverViaBackgroundAfterLocalTrap(text, ui.mode.value);
      if (!isLatestAnalyzeRequest(requestId)) {
        return;
      }
      ui.output.textContent = prependWarningLines(
        recoveredOutput,
        ["内蔵WASMが不安定なため、一時的にbackground経路へ切り替えました。"]
      );
      return;
    }
    if (!isLatestAnalyzeRequest(requestId) || typeof localOutput !== "string") {
      return;
    }
    ui.output.textContent = localOutput;
  } catch (error) {
    if (isLatestAnalyzeRequest(requestId)) {
      ui.output.textContent = `解析に失敗しました: ${formatErrorMessage(error)}`;
    }
  } finally {
    if (isLatestAnalyzeRequest(requestId)) {
      ui.runButton.disabled = false;
    }
  }
});
