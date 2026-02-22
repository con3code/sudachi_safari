import { TokenizeMode as LegacyTokenizeMode, tokenize as legacyTokenize } from "sudachi";
import { SudachiStateless, TokenizeMode as FullTokenizeMode } from "sudachi-wasm333";
import {
  formatSudachiTokenRows,
  normalizeSudachiMode
} from "./shared/sudachi-text-utils.js";

const LEGACY_MODE_MAP = {
  A: LegacyTokenizeMode.A,
  B: LegacyTokenizeMode.B,
  C: LegacyTokenizeMode.C
};

const FULL_MODE_MAP = {
  A: FullTokenizeMode.A,
  B: FullTokenizeMode.B,
  C: FullTokenizeMode.C
};

let fullTokenizer = null;
let fullTokenizerInitKey = null;
let fullTokenizerInitPromise = null;
let fullTokenizerWorkQueue = Promise.resolve();

function normalizeLegacyTokens(result) {
  if (typeof result === "string") {
    return JSON.parse(result);
  }
  return result;
}

function isNodeRuntime() {
  return typeof process !== "undefined" && Boolean(process.versions?.node);
}

function importNodeBuiltin(specifier) {
  return Function("s", "return import(s)")(specifier);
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

function enqueueFullTokenizerOperation(operation) {
  const run = fullTokenizerWorkQueue.then(operation, operation);
  fullTokenizerWorkQueue = run.catch(() => {});
  return run;
}

function disposeFullTokenizer() {
  if (fullTokenizer && typeof fullTokenizer.free === "function") {
    try {
      fullTokenizer.free();
    } catch {
      // Ignore disposal failure and recreate tokenizer from scratch.
    }
  }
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

function cloneWasmToken(token) {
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
    const cloned = cloneWasmToken(token);
    releaseWasmToken(token);
    return cloned;
  });
}

async function ensureFullTokenizerInitialized({
  dictionaryURL,
  dictionaryPath,
  dictionaryBytes,
  dictionaryKey
}) {
  const key = dictionaryBytes
    ? (dictionaryKey || `bytes:${dictionaryBytes.length}`)
    : dictionaryPath
      ? `node:${dictionaryPath}`
      : dictionaryURL
        ? `browser:${dictionaryURL}`
        : "node:default";
  if (fullTokenizerInitKey === key && fullTokenizer) {
    return;
  }

  if (fullTokenizerInitPromise) {
    await fullTokenizerInitPromise;
    if (fullTokenizerInitKey === key && fullTokenizer) {
      return;
    }
  }

  fullTokenizerInitPromise = (async () => {
    if (!fullTokenizer) {
      fullTokenizer = new SudachiStateless();
    } else {
      fullTokenizer.reset();
    }

    if (dictionaryBytes instanceof Uint8Array) {
      fullTokenizer.initialize_from_bytes(dictionaryBytes);
    } else if (isNodeRuntime()) {
      const { promises: fs } = await importNodeBuiltin("node:fs");
      const { fileURLToPath } = await importNodeBuiltin("node:url");
      let resolvedPath = dictionaryPath;
      if (!resolvedPath && dictionaryURL?.startsWith("file://")) {
        resolvedPath = fileURLToPath(dictionaryURL);
      }
      if (!resolvedPath) {
        throw new Error("dictionaryPath is required on Node.js runtime.");
      }
      await fullTokenizer.initialize_node(fs.readFile, resolvedPath);
    } else {
      if (!dictionaryURL) {
        throw new Error("dictionaryURL is required on browser runtime.");
      }
      await fullTokenizer.initialize_browser(dictionaryURL);
    }

    fullTokenizerInitKey = key;
  })();

  try {
    await fullTokenizerInitPromise;
  } finally {
    fullTokenizerInitPromise = null;
  }
}

async function reinitializeFullTokenizer(options) {
  disposeFullTokenizer();
  fullTokenizer = null;
  fullTokenizerInitKey = null;
  fullTokenizerInitPromise = null;
  await ensureFullTokenizerInitialized(options);
}

export async function tokenizeSudachi(text, options = {}) {
  const mode = normalizeSudachiMode(options.mode);
  const dictionaryURL = typeof options.dictionaryURL === "string" && options.dictionaryURL ? options.dictionaryURL : null;
  const dictionaryPath = typeof options.dictionaryPath === "string" && options.dictionaryPath ? options.dictionaryPath : null;
  const dictionaryBytes = options.dictionaryBytes instanceof Uint8Array
    ? options.dictionaryBytes
    : null;
  const dictionaryKey = typeof options.dictionaryKey === "string" && options.dictionaryKey
    ? options.dictionaryKey
    : null;

  if (dictionaryBytes || dictionaryURL || dictionaryPath) {
    const fullTokenizerOptions = {
      dictionaryURL,
      dictionaryPath,
      dictionaryBytes,
      dictionaryKey
    };
    return enqueueFullTokenizerOperation(async () => {
      try {
        await ensureFullTokenizerInitialized(fullTokenizerOptions);
      } catch (error) {
        if (!isRecoverableTokenizerRuntimeError(error)) {
          throw error;
        }
        await reinitializeFullTokenizer(fullTokenizerOptions);
      }
      const selectedMode = FULL_MODE_MAP[mode] ?? FullTokenizeMode.C;
      try {
        const tokens = fullTokenizer.tokenize_raw(text, selectedMode);
        return materializeWasmTokens(tokens);
      } catch (error) {
        if (!isRecoverableTokenizerRuntimeError(error)) {
          throw error;
        }
        await reinitializeFullTokenizer(fullTokenizerOptions);
        const retryTokens = fullTokenizer.tokenize_raw(text, selectedMode);
        return materializeWasmTokens(retryTokens);
      }
    });
  }

  const selectedMode = LEGACY_MODE_MAP[mode] ?? LegacyTokenizeMode.C;
  const raw = legacyTokenize(text, selectedMode);
  return normalizeLegacyTokens(raw);
}

export function formatTokenRows(tokens) {
  return formatSudachiTokenRows(tokens);
}
