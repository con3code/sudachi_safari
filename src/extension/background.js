import { SudachiStateless, TokenizeMode as FullTokenizeMode } from "sudachi-wasm333";
import { formatErrorMessage } from "../shared/error-utils.js";
import {
  formatSudachiTokenRows,
  normalizeSudachiMode
} from "../shared/sudachi-text-utils.js";
import {
  BACKGROUND_ANALYZE_MESSAGE_TYPE,
  BACKGROUND_PREPARE_MESSAGE_TYPE,
  NATIVE_RELAY_MESSAGE_TYPE
} from "./message-types.js";
import { buildNativeHostIds } from "./native-host-utils.js";
import {
  callRuntimeSendNativeMessage,
  getRuntimeAPI,
  getRuntimeCandidates
} from "./runtime-utils.js";
import {
  loadDictionaryBytesFromNative,
  loadHostDictionaryStatus,
  sendNativeMessage
} from "./native-bridge.js";

const PERSISTENT_CACHE_DB_NAME = "sudachi-dictionary-cache";
const PERSISTENT_CACHE_DB_VERSION = 1;
const PERSISTENT_CACHE_STORE = "dictionary";
const PERSISTENT_CACHE_RECORD_ID = "active";
const PERSISTENT_WARMUP_RECORD_ID = "warmup-state";
const STARTUP_WARMUP_DELAY_MS = 1200;
const STARTUP_WARMUP_MIN_INTERVAL_MS = 10 * 60 * 1000;
const HOST_STATE_CACHE_TTL_MS = 15 * 1000;

let preparedDictionary = {
  key: null,
  bytes: null
};
let preparePromise = null;
let backgroundTokenizer = null;
let backgroundTokenizerKey = null;
let backgroundAnalyzeQueue = Promise.resolve();
let persistentCacheDbPromise = null;
let lastPersistentCacheEnabled = null;
let startupWarmupPromise = null;
let startupWarmupTimer = null;
let hostStateCache = null;
let hostStateCacheAt = 0;
let hostStateCachePromise = null;

const FULL_MODE_MAP = {
  A: FullTokenizeMode.A,
  B: FullTokenizeMode.B,
  C: FullTokenizeMode.C
};

function wait(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, Math.max(0, ms));
  });
}

function isUnsafeAliasingError(error) {
  const reason = error instanceof Error ? error.message : String(error);
  return reason.includes("recursive use of an object")
    || reason.includes("unsafe aliasing");
}

function isRecoverableTokenizerRuntimeError(error) {
  const reason = (error instanceof Error ? error.message : String(error)).toLowerCase();
  if (isUnsafeAliasingError(error)) {
    return true;
  }
  if (!reason.includes("unreachable code should not be executed")) {
    return false;
  }
  return reason.includes("sudachistateless_new")
    || reason.includes("sudachistateless_initialize")
    || reason.includes("malloc(arg.length")
    || reason.includes("__wbindgen_malloc");
}

function enqueueBackgroundAnalyze(operation) {
  const run = backgroundAnalyzeQueue.then(operation, operation);
  backgroundAnalyzeQueue = run.catch(() => {});
  return run;
}

function releaseWasmToken(token) {
  if (token && typeof token.free === "function") {
    try {
      token.free();
    } catch {
      // Ignore token disposal failure.
    }
  }
}

function materializeWasmToken(token) {
  const cloned = {
    surface: token?.surface ?? "",
    dictionary_form: token?.dictionary_form ?? "",
    normalized_form: token?.normalized_form ?? "",
    reading_form: token?.reading_form ?? "",
    reading_katakana: token?.reading_katakana ?? "",
    reading_hiragana: token?.reading_hiragana ?? ""
  };

  const poses = token?.poses;
  if (Array.isArray(poses)) {
    cloned.poses = [...poses];
  }

  const partOfSpeech = token?.part_of_speech;
  if (Array.isArray(partOfSpeech)) {
    cloned.part_of_speech = [...partOfSpeech];
  }

  return cloned;
}

function materializeWasmTokens(tokens) {
  if (!Array.isArray(tokens)) {
    return [];
  }
  return tokens.map((token) => {
    const cloned = materializeWasmToken(token);
    releaseWasmToken(token);
    return cloned;
  });
}

function hasNativeFullDictionary(info) {
  if (!info || info.exists !== true) {
    return false;
  }
  const path = typeof info.path === "string" ? info.path : "";
  if (!path || path.startsWith("wasm://")) {
    return false;
  }
  return true;
}

function isDictionaryDefinitelyMissing(info) {
  return info?.exists === false;
}

function isBridgeFallbackDictionary(info) {
  const path = typeof info?.path === "string" ? info.path : "";
  return path.startsWith("wasm://");
}

function makeDictionaryStateKey(info) {
  const path = typeof info?.path === "string" ? info.path : "";
  const size = Number(info?.size ?? 0);
  const updatedAt = typeof info?.updated_at === "string" ? info.updated_at : "";
  return `${path}|${size}|${updatedAt}`;
}

function requestToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed."));
  });
}

function transactionToPromise(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error("IndexedDB transaction aborted."));
    transaction.onerror = () => reject(transaction.error ?? new Error("IndexedDB transaction failed."));
  });
}

function toArrayBuffer(bytes) {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

async function openPersistentCacheDb() {
  if (typeof indexedDB === "undefined") {
    return null;
  }
  if (persistentCacheDbPromise) {
    return persistentCacheDbPromise;
  }

  persistentCacheDbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(PERSISTENT_CACHE_DB_NAME, PERSISTENT_CACHE_DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(PERSISTENT_CACHE_STORE)) {
        db.createObjectStore(PERSISTENT_CACHE_STORE, { keyPath: "id" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB open failed."));
  });

  persistentCacheDbPromise = persistentCacheDbPromise.catch((error) => {
    persistentCacheDbPromise = null;
    throw error;
  });

  return persistentCacheDbPromise;
}

async function readPersistentDictionaryBytes(dictionaryKey) {
  const db = await openPersistentCacheDb();
  if (!db) {
    return null;
  }
  const transaction = db.transaction(PERSISTENT_CACHE_STORE, "readonly");
  const store = transaction.objectStore(PERSISTENT_CACHE_STORE);
  const record = await requestToPromise(store.get(PERSISTENT_CACHE_RECORD_ID));
  await transactionToPromise(transaction);

  if (!record || record.dictionaryKey !== dictionaryKey) {
    return null;
  }
  if (record.bytes instanceof ArrayBuffer) {
    return new Uint8Array(record.bytes);
  }
  if (ArrayBuffer.isView(record.bytes)) {
    return new Uint8Array(record.bytes.buffer.slice(record.bytes.byteOffset, record.bytes.byteOffset + record.bytes.byteLength));
  }
  return null;
}

async function writePersistentDictionaryBytes(dictionaryKey, bytes) {
  const db = await openPersistentCacheDb();
  if (!db) {
    return;
  }
  const transaction = db.transaction(PERSISTENT_CACHE_STORE, "readwrite");
  const store = transaction.objectStore(PERSISTENT_CACHE_STORE);
  store.put({
    id: PERSISTENT_CACHE_RECORD_ID,
    dictionaryKey,
    bytes: toArrayBuffer(bytes),
    updatedAt: Date.now()
  });
  await transactionToPromise(transaction);
}

async function readPersistentWarmupState() {
  const db = await openPersistentCacheDb();
  if (!db) {
    return null;
  }
  const transaction = db.transaction(PERSISTENT_CACHE_STORE, "readonly");
  const store = transaction.objectStore(PERSISTENT_CACHE_STORE);
  const record = await requestToPromise(store.get(PERSISTENT_WARMUP_RECORD_ID));
  await transactionToPromise(transaction);

  if (!record || typeof record !== "object") {
    return null;
  }

  const dictionaryKey = typeof record.dictionaryKey === "string"
    ? record.dictionaryKey
    : "";
  const warmedAt = Number(record.warmedAt ?? 0);
  return {
    dictionaryKey,
    warmedAt: Number.isFinite(warmedAt) ? warmedAt : 0
  };
}

async function writePersistentWarmupState(dictionaryKey) {
  const db = await openPersistentCacheDb();
  if (!db) {
    return;
  }
  const transaction = db.transaction(PERSISTENT_CACHE_STORE, "readwrite");
  const store = transaction.objectStore(PERSISTENT_CACHE_STORE);
  store.put({
    id: PERSISTENT_WARMUP_RECORD_ID,
    dictionaryKey,
    warmedAt: Date.now()
  });
  await transactionToPromise(transaction);
}

async function clearPersistentDictionaryBytes() {
  const db = await openPersistentCacheDb();
  if (!db) {
    return;
  }
  const transaction = db.transaction(PERSISTENT_CACHE_STORE, "readwrite");
  const store = transaction.objectStore(PERSISTENT_CACHE_STORE);
  store.delete(PERSISTENT_CACHE_RECORD_ID);
  await transactionToPromise(transaction);
}

async function clearPersistentWarmupState() {
  const db = await openPersistentCacheDb();
  if (!db) {
    return;
  }
  const transaction = db.transaction(PERSISTENT_CACHE_STORE, "readwrite");
  const store = transaction.objectStore(PERSISTENT_CACHE_STORE);
  store.delete(PERSISTENT_WARMUP_RECORD_ID);
  await transactionToPromise(transaction);
}

function sendNativeMessageWithoutRelay(payload) {
  return sendNativeMessage(payload, {
    allowRelay: false,
    preferRelay: false
  });
}

function isHostStateCacheValid() {
  return Boolean(
    hostStateCache
    && Date.now() - hostStateCacheAt < HOST_STATE_CACHE_TTL_MS
  );
}

async function getHostState(options = {}) {
  const force = options.force === true;
  if (!force && isHostStateCacheValid()) {
    return hostStateCache;
  }

  if (hostStateCachePromise) {
    return hostStateCachePromise;
  }

  hostStateCachePromise = (async () => {
    const state = await loadHostDictionaryStatus(sendNativeMessageWithoutRelay);
    hostStateCache = state;
    hostStateCacheAt = Date.now();
    return state;
  })();

  try {
    return await hostStateCachePromise;
  } finally {
    hostStateCachePromise = null;
  }
}

function invalidateHostStateCache() {
  hostStateCache = null;
  hostStateCacheAt = 0;
}

async function ensurePreparedDictionary() {
  if (preparePromise) {
    return preparePromise;
  }

  preparePromise = (async () => {
    let hostState = await getHostState();

    if (!hasNativeFullDictionary(hostState.dictionaryInfo) && isBridgeFallbackDictionary(hostState.dictionaryInfo)) {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        await wait(90 * (attempt + 1));
        hostState = await getHostState({ force: true });
        if (hasNativeFullDictionary(hostState.dictionaryInfo) || isDictionaryDefinitelyMissing(hostState.dictionaryInfo)) {
          break;
        }
      }
    }

    if (!hasNativeFullDictionary(hostState.dictionaryInfo)) {
      if (preparedDictionary.bytes && preparedDictionary.key) {
        return preparedDictionary;
      }
      invalidateHostStateCache();
      if (isDictionaryDefinitelyMissing(hostState.dictionaryInfo)) {
        throw new Error("Full辞書が未ダウンロードです。");
      }
      throw new Error("Full辞書の状態取得に失敗しました。少し待って再試行してください。");
    }
    const dictionaryKey = makeDictionaryStateKey(hostState.dictionaryInfo);
    const persistentCacheEnabled = hostState.persistentCacheEnabled === true;

    if (!persistentCacheEnabled && lastPersistentCacheEnabled !== false) {
      try {
        await clearPersistentDictionaryBytes();
        await clearPersistentWarmupState();
        invalidateHostStateCache();
      } catch (error) {
        console.warn("Failed to clear persistent dictionary cache:", error);
      }
    }
    lastPersistentCacheEnabled = persistentCacheEnabled;

    if (preparedDictionary.bytes && preparedDictionary.key === dictionaryKey) {
      return preparedDictionary;
    }

    if (persistentCacheEnabled) {
      try {
        const persistedBytes = await readPersistentDictionaryBytes(dictionaryKey);
        if (persistedBytes) {
          preparedDictionary = {
            key: dictionaryKey,
            bytes: persistedBytes
          };
          return preparedDictionary;
        }
      } catch (error) {
        console.warn("Failed to read persistent dictionary cache:", error);
      }
    }

    const loaded = await loadDictionaryBytesFromNative(hostState.dictionaryInfo, {
      sendMessage: sendNativeMessageWithoutRelay
    });
    preparedDictionary = {
      key: loaded.key,
      bytes: loaded.bytes
    };

    if (persistentCacheEnabled) {
      try {
        await writePersistentDictionaryBytes(preparedDictionary.key, preparedDictionary.bytes);
      } catch (error) {
        console.warn("Failed to write persistent dictionary cache:", error);
      }
    }
    return preparedDictionary;
  })();

  try {
    return await preparePromise;
  } finally {
    preparePromise = null;
  }
}

async function runStartupWarmup(trigger) {
  if (startupWarmupPromise) {
    return startupWarmupPromise;
  }

  startupWarmupPromise = (async () => {
    try {
      const hostState = await getHostState();
      if (!hasNativeFullDictionary(hostState.dictionaryInfo)) {
        return;
      }

      // Automatic startup warmup is only useful when persistent cache is enabled.
      if (hostState.persistentCacheEnabled !== true) {
        return;
      }

      const dictionaryKey = makeDictionaryStateKey(hostState.dictionaryInfo);
      if (preparedDictionary.bytes && preparedDictionary.key === dictionaryKey) {
        return;
      }

      try {
        const warmupState = await readPersistentWarmupState();
        if (
          warmupState
          && warmupState.dictionaryKey === dictionaryKey
          && Date.now() - warmupState.warmedAt < STARTUP_WARMUP_MIN_INTERVAL_MS
        ) {
          return;
        }
      } catch (error) {
        console.warn("Failed to read startup warmup state:", error);
      }

      await ensurePreparedDictionary();

      try {
        await writePersistentWarmupState(dictionaryKey);
      } catch (error) {
        console.warn("Failed to write startup warmup state:", error);
      }
    } catch (error) {
      console.warn(`Startup warmup skipped (${trigger}):`, error);
    }
  })();

  try {
    await startupWarmupPromise;
  } finally {
    startupWarmupPromise = null;
  }
}

function scheduleStartupWarmup(trigger, delayMs = STARTUP_WARMUP_DELAY_MS) {
  if (startupWarmupTimer !== null) {
    clearTimeout(startupWarmupTimer);
  }

  startupWarmupTimer = setTimeout(() => {
    startupWarmupTimer = null;
    void runStartupWarmup(trigger);
  }, Math.max(0, delayMs));
}

function getExtensionApiRoot() {
  if (globalThis.browser) {
    return globalThis.browser;
  }
  if (globalThis.chrome) {
    return globalThis.chrome;
  }
  return null;
}

function ensureBackgroundTokenizer(dictionary) {
  if (!backgroundTokenizer) {
    backgroundTokenizer = new SudachiStateless();
  }
  if (backgroundTokenizerKey === dictionary.key) {
    return;
  }
  backgroundTokenizer.reset();
  backgroundTokenizer.initialize_from_bytes(dictionary.bytes);
  backgroundTokenizerKey = dictionary.key;
}

function disposeBackgroundTokenizer() {
  if (backgroundTokenizer && typeof backgroundTokenizer.free === "function") {
    try {
      backgroundTokenizer.free();
    } catch {
      // Ignore disposal failure and force recreation.
    }
  }
}

function forceReinitializeBackgroundTokenizer(dictionary) {
  disposeBackgroundTokenizer();
  backgroundTokenizer = null;
  backgroundTokenizerKey = null;
  ensureBackgroundTokenizer(dictionary);
}

function resetBackgroundTokenizer() {
  disposeBackgroundTokenizer();
  backgroundTokenizer = null;
  backgroundTokenizerKey = null;
}

function tokenizeWithBackgroundWasm(text, mode, dictionary) {
  ensureBackgroundTokenizer(dictionary);
  const selectedMode = FULL_MODE_MAP[mode] ?? FullTokenizeMode.C;
  const tokens = backgroundTokenizer.tokenize_raw(text, selectedMode);
  return materializeWasmTokens(tokens);
}

function tokenizeWithBackgroundWasmRetryOnce(text, mode, dictionary) {
  try {
    return tokenizeWithBackgroundWasm(text, mode, dictionary);
  } catch (error) {
    if (!isRecoverableTokenizerRuntimeError(error)) {
      throw error;
    }
    forceReinitializeBackgroundTokenizer(dictionary);
    return tokenizeWithBackgroundWasm(text, mode, dictionary);
  }
}

async function runBackgroundWasmAnalysis(text, mode) {
  return enqueueBackgroundAnalyze(async () => {
    const dictionary = await ensurePreparedDictionary();
    const requestedMode = normalizeSudachiMode(mode);
    const appliedMode = requestedMode;
    const tokens = tokenizeWithBackgroundWasmRetryOnce(text, requestedMode, dictionary);
    const rows = formatSudachiTokenRows(tokens).join("\n");
    return `[実行] WASM(Full辞書) mode=${appliedMode}\n\n${rows}`;
  });
}

async function sendNativeMessageDirect(runtime, hostIds, payload) {
  if (typeof runtime.sendNativeMessage !== "function") {
    throw new Error("runtime.sendNativeMessage is unavailable.");
  }

  let lastError = null;
  for (const hostId of hostIds) {
    try {
      return await callRuntimeSendNativeMessage(runtime, hostId, payload);
    } catch (error) {
      lastError = error;
    }
  }

  if (lastError) {
    throw new Error(`${formatErrorMessage(lastError)} (hosts: ${hostIds.join(", ")})`);
  }
  throw new Error(`Native host app was not reachable. hosts=${hostIds.join(", ")}`);
}

function registerRelayListener(runtime) {
  if (typeof runtime?.onMessage?.addListener !== "function") {
    return;
  }

  runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message.type !== "string") {
      return false;
    }

    if (message.type === NATIVE_RELAY_MESSAGE_TYPE) {
      const hostIds = buildNativeHostIds([runtime], message.hostId);

      void sendNativeMessageDirect(runtime, hostIds, message.payload)
        .then((result) => {
          sendResponse({
            ok: true,
            result
          });
        })
        .catch((error) => {
          sendResponse({
            ok: false,
            error: formatErrorMessage(error)
          });
        });
      return true;
    }

    if (message.type === BACKGROUND_PREPARE_MESSAGE_TYPE) {
      void ensurePreparedDictionary()
        .then((prepared) => {
          sendResponse({
            ok: true,
            dictionary_key: prepared.key
          });
        })
        .catch((error) => {
          sendResponse({
            ok: false,
            error: formatErrorMessage(error)
          });
        });
      return true;
    }

    if (message.type === BACKGROUND_ANALYZE_MESSAGE_TYPE) {
      const text = typeof message.text === "string" ? message.text : "";
      const mode = typeof message.mode === "string" ? message.mode : "C";

      if (text.trim().length === 0) {
        sendResponse({
          ok: false,
          error: "text is empty"
        });
        return false;
      }

      void runBackgroundWasmAnalysis(text, mode)
        .then((output) => {
          sendResponse({
            ok: true,
            output
          });
        })
        .catch((error) => {
          sendResponse({
            ok: false,
            error: formatErrorMessage(error)
          });
        });
      return true;
    }

    return false;
  });
}

function registerWarmupHooks(runtime) {
  if (typeof runtime?.onStartup?.addListener === "function") {
    runtime.onStartup.addListener(() => {
      scheduleStartupWarmup("runtime.onStartup");
    });
  }

  if (typeof runtime?.onInstalled?.addListener === "function") {
    runtime.onInstalled.addListener(() => {
      scheduleStartupWarmup("runtime.onInstalled", 0);
    });
  }
}

function registerForegroundWarmupHooks() {
  const api = getExtensionApiRoot();
  if (!api) {
    return;
  }

  const tabsApi = api.tabs;
  if (typeof tabsApi?.onActivated?.addListener === "function") {
    tabsApi.onActivated.addListener(() => {
      scheduleStartupWarmup("tabs.onActivated", 0);
    });
  }

  const windowsApi = api.windows;
  if (typeof windowsApi?.onFocusChanged?.addListener === "function") {
    windowsApi.onFocusChanged.addListener((windowId) => {
      const noneWindowId = typeof windowsApi.WINDOW_ID_NONE === "number"
        ? windowsApi.WINDOW_ID_NONE
        : -1;
      if (typeof windowId === "number" && windowId === noneWindowId) {
        return;
      }
      scheduleStartupWarmup("windows.onFocusChanged", 0);
    });
  }
}

const candidates = getRuntimeCandidates();
if (candidates.length === 0) {
  const runtime = getRuntimeAPI();
  if (runtime) {
    registerRelayListener(runtime);
    registerWarmupHooks(runtime);
    registerForegroundWarmupHooks();
    scheduleStartupWarmup("service-worker-start");
  }
} else {
  for (const runtime of candidates) {
    registerRelayListener(runtime);
    registerWarmupHooks(runtime);
  }
  registerForegroundWarmupHooks();
  scheduleStartupWarmup("service-worker-start");
}
