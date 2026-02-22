import { NATIVE_RELAY_MESSAGE_TYPE } from "./message-types.js";
import { buildNativeHostIds } from "./native-host-utils.js";
import {
  callRuntimeSendMessage,
  callRuntimeSendNativeMessage,
  getRuntimeAPI,
  getRuntimeCandidates
} from "./runtime-utils.js";

const FALLBACK_WASM_FULL_DICTIONARY_INFO = {
  exists: true,
  path: "wasm://embedded-full",
  size: 0,
  source: "wasm-embedded",
  updated_at: ""
};

const dictionaryBytesCache = new Map();

export function hasFullDictionary(info) {
  if (!info) {
    return false;
  }
  if (info.exists === false) {
    return false;
  }
  if (info.exists === true) {
    return true;
  }
  return typeof info.path === "string" && info.path.length > 0;
}

function withTimeout(promise, timeoutMs, actionLabel) {
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      setTimeout(() => {
        reject(new Error(`${actionLabel} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
    })
  ]);
}

function normalizeRuntimeError(error) {
  if (error instanceof Error) {
    return error;
  }
  if (typeof error === "string") {
    return new Error(error);
  }
  if (error && typeof error === "object" && typeof error.message === "string") {
    return new Error(error.message);
  }
  return new Error(String(error));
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

function makeDictionaryCacheKey(dictionaryInfo) {
  const path = typeof dictionaryInfo?.path === "string" ? dictionaryInfo.path : "";
  const size = Number(dictionaryInfo?.size ?? 0);
  const updatedAt = typeof dictionaryInfo?.updated_at === "string" ? dictionaryInfo.updated_at : "";
  return `${path}|${size}|${updatedAt}`;
}

export function clearDictionaryBytesCache(dictionaryInfo = null) {
  if (!dictionaryInfo) {
    dictionaryBytesCache.clear();
    return;
  }
  const cacheKey = makeDictionaryCacheKey(dictionaryInfo);
  dictionaryBytesCache.delete(cacheKey);
}

function decodeBase64ToUint8Array(base64) {
  if (typeof base64 !== "string" || base64.length === 0) {
    return new Uint8Array(0);
  }
  if (typeof globalThis.atob === "function") {
    const binary = globalThis.atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
  }
  if (typeof globalThis.Buffer !== "undefined") {
    return new Uint8Array(globalThis.Buffer.from(base64, "base64"));
  }
  throw new Error("Base64 decoder is unavailable on this runtime.");
}

export async function sendNativeMessage(payload, options = {}) {
  const explicitRuntime = options.runtime ?? null;
  const runtimes = explicitRuntime
    ? [explicitRuntime]
    : getRuntimeCandidates();
  const hostIds = buildNativeHostIds(runtimes, options.hostIds);
  const allowRelay = options.allowRelay !== false;
  const preferRelay = options.preferRelay !== false;
  const hostSummary = hostIds.join(", ");

  if (runtimes.length === 0) {
    throw new Error("Native messaging API is unavailable.");
  }

  const tryRelay = async () => {
    if (!allowRelay) {
      return { ok: false, error: null };
    }
    let lastError = null;
    for (const runtime of runtimes) {
      if (typeof runtime?.sendMessage !== "function") {
        continue;
      }
      for (const hostId of hostIds) {
        try {
          const response = await callRuntimeSendMessage(runtime, {
            type: NATIVE_RELAY_MESSAGE_TYPE,
            hostId,
            payload
          });
          if (response?.ok) {
            return { ok: true, result: response.result };
          }
          const relayErrorMessage = typeof response?.error === "string"
            ? response.error
            : "Native message relay failed.";
          lastError = new Error(relayErrorMessage);
        } catch (error) {
          lastError = normalizeRuntimeError(error);
        }
      }
    }
    return { ok: false, error: lastError };
  };

  const tryDirect = async () => {
    let lastError = null;
    for (const runtime of runtimes) {
      if (typeof runtime?.sendNativeMessage !== "function") {
        continue;
      }
      for (const hostId of hostIds) {
        try {
          return { ok: true, result: await callRuntimeSendNativeMessage(runtime, hostId, payload) };
        } catch (error) {
          lastError = normalizeRuntimeError(error);
        }
      }
    }
    return { ok: false, error: lastError };
  };

  let relayResult = { ok: false, error: null };
  let directResult = { ok: false, error: null };

  if (preferRelay) {
    relayResult = await tryRelay();
    if (relayResult.ok) {
      return relayResult.result;
    }
    directResult = await tryDirect();
    if (directResult.ok) {
      return directResult.result;
    }
  } else {
    directResult = await tryDirect();
    if (directResult.ok) {
      return directResult.result;
    }
    relayResult = await tryRelay();
    if (relayResult.ok) {
      return relayResult.result;
    }
  }

  if (relayResult.error && directResult.error) {
    throw new Error(`Native bridge failed (relay: ${relayResult.error.message}; direct: ${directResult.error.message}; hosts: ${hostSummary})`);
  }
  if (relayResult.error) {
    throw new Error(`${relayResult.error.message} (hosts: ${hostSummary})`);
  }
  if (directResult.error) {
    throw new Error(`${directResult.error.message} (hosts: ${hostSummary})`);
  }
  throw new Error(`Native host app was not reachable. hosts=${hostSummary}`);
}

export async function loadHostDictionaryStatus(sendMessage = sendNativeMessage) {
  const runtime = getRuntimeAPI();
  if (!runtime) {
    return {
      preferredEngine: "full",
      dictionaryInfo: FALLBACK_WASM_FULL_DICTIONARY_INFO,
      dictionaryWarning: null,
      nativeAvailable: false,
      persistentCacheEnabled: false
    };
  }

  try {
    const response = await withTimeout(
      sendMessage({ action: "dictionary_status" }),
      5000,
      "dictionary_status"
    );
    if (!response?.ok) {
      throw new Error(response?.error ?? "Unknown native error.");
    }

    return {
      preferredEngine: "full",
      dictionaryInfo: response.dictionary ?? FALLBACK_WASM_FULL_DICTIONARY_INFO,
      dictionaryWarning: null,
      nativeAvailable: false,
      persistentCacheEnabled: response.persistent_cache_enabled === true
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return {
      preferredEngine: "full",
      dictionaryInfo: FALLBACK_WASM_FULL_DICTIONARY_INFO,
      dictionaryWarning: isExpectedNativeBridgeUnavailable(reason) ? null : reason,
      nativeAvailable: false,
      persistentCacheEnabled: false
    };
  }
}

export async function loadDictionaryBytesFromNative(
  dictionaryInfo,
  options = {}
) {
  if (!hasFullDictionary(dictionaryInfo)) {
    throw new Error("Full dictionary is unavailable.");
  }

  const cacheKey = makeDictionaryCacheKey(dictionaryInfo);
  if (dictionaryBytesCache.has(cacheKey)) {
    return {
      bytes: dictionaryBytesCache.get(cacheKey),
      key: cacheKey
    };
  }

  const sendMessage = options.sendMessage ?? sendNativeMessage;
  const chunkSize = Number(options.chunkSize ?? (1024 * 1024));
  if (!Number.isFinite(chunkSize) || chunkSize <= 0) {
    throw new Error("chunkSize must be a positive number.");
  }

  let offset = 0;
  let totalSize = null;
  let merged = null;
  let writeOffset = 0;

  while (true) {
    const response = await withTimeout(
      sendMessage({
        action: "read_dictionary_chunk",
        offset,
        length: chunkSize
      }),
      10000,
      "read_dictionary_chunk"
    );

    if (!response?.ok) {
      throw new Error(response?.error ?? "read_dictionary_chunk failed");
    }

    const partBytes = decodeBase64ToUint8Array(response.chunk_base64 ?? "");
    if (totalSize === null) {
      const sizeCandidate = Number(response.total_size ?? 0);
      totalSize = Number.isFinite(sizeCandidate) && sizeCandidate >= 0
        ? sizeCandidate
        : 0;
      merged = new Uint8Array(totalSize);
    }

    if (!merged) {
      throw new Error("Dictionary byte buffer initialization failed.");
    }

    if (writeOffset + partBytes.length > merged.length) {
      throw new Error("Dictionary chunk stream exceeded declared total size.");
    }

    merged.set(partBytes, writeOffset);
    writeOffset += partBytes.length;

    const nextOffsetCandidate = Number(response.next_offset ?? (offset + partBytes.length));
    const nextOffset = Number.isFinite(nextOffsetCandidate)
      ? nextOffsetCandidate
      : offset + partBytes.length;
    const eof = response.eof === true || (totalSize !== null && nextOffset >= totalSize);

    if (eof) {
      if (writeOffset !== merged.length) {
        throw new Error(`Dictionary stream size mismatch (expected ${merged.length}, got ${writeOffset}).`);
      }
      dictionaryBytesCache.set(cacheKey, merged);
      return {
        bytes: merged,
        key: cacheKey
      };
    }

    if (nextOffset <= offset && partBytes.length === 0) {
      throw new Error("Dictionary chunk stream stalled.");
    }
    offset = nextOffset;
  }
}
