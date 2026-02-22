import { hasFullDictionary } from "./native-bridge.js";
import { formatErrorMessage } from "../shared/error-utils.js";
import { normalizeSudachiMode } from "../shared/sudachi-text-utils.js";

async function tokenizeRows(adapterModule, text, mode, wasmOptions) {
  const tokens = await adapterModule.tokenizeSudachi(text, {
    mode,
    dictionaryURL: wasmOptions.dictionaryURL ?? null,
    dictionaryBytes: wasmOptions.dictionaryBytes ?? null,
    dictionaryKey: wasmOptions.dictionaryKey ?? null
  });
  const rows = adapterModule.formatTokenRows(tokens);
  return { tokens, rows };
}

async function runWasm(adapterModule, text, mode, wasmOptions = {}) {
  const requestedMode = normalizeSudachiMode(mode);
  let primary;
  const warnings = [];
  let executionRoute = "embedded";
  let fullDictionaryInitError = null;
  let appliedMode = requestedMode;
  const fullWasmRequested = Boolean(
    wasmOptions.dictionaryBytes || wasmOptions.dictionaryURL
  );

  try {
    primary = await tokenizeRows(adapterModule, text, requestedMode, wasmOptions);
    executionRoute = fullWasmRequested ? "full" : "embedded";
  } catch (error) {
    if (!fullWasmRequested) {
      throw error;
    }
    const reason = formatErrorMessage(error);
    fullDictionaryInitError = reason;
    warnings.push(`Full辞書WASMの初期化に失敗したため内蔵WASM辞書にフォールバックしました: ${reason}`);
    primary = await tokenizeRows(adapterModule, text, requestedMode, {});
    executionRoute = "embedded";
  }

  if (
    executionRoute === "embedded"
    && (requestedMode === "A" || requestedMode === "B")
    && Array.isArray(primary.tokens)
    && primary.tokens.length === 0
  ) {
    const cModeFallback = await tokenizeRows(adapterModule, text, "C", {});
    if (Array.isArray(cModeFallback.tokens) && cModeFallback.tokens.length > 0) {
      warnings.push(`内蔵WASM辞書では mode=${requestedMode} が空結果のため mode=C で再解析しました。`);
      primary = cModeFallback;
      appliedMode = "C";
    }
  }

  return {
    output: primary.rows.join("\n"),
    appliedMode,
    warnings,
    executionRoute,
    fullDictionaryInitError,
    fellBackFromFull: fullWasmRequested && executionRoute !== "full"
  };
}

function prependWarnings(output, warnings) {
  if (!warnings.length) {
    return output;
  }
  return `${warnings.map((line) => `[警告] ${line}`).join("\n")}\n\n${output}`;
}

function buildExecutionLabel(preferredEngine, executionRoute) {
  if (executionRoute === "full") {
    return "WASM(Full辞書)";
  }
  if (preferredEngine === "full") {
    return "WASM(内蔵辞書フォールバック)";
  }
  return "WASM(内蔵辞書)";
}

export async function analyzeText({
  adapterModule,
  text,
  mode,
  wasmDictionaryURL = null,
  wasmDictionaryBytes = null,
  wasmDictionaryKey = null,
  preferredEngine,
  dictionaryInfo,
  dictionaryWarning
}) {
  const effectiveMode = normalizeSudachiMode(mode);

  if (preferredEngine === "full") {
    const warnings = [];
    if (!hasFullDictionary(dictionaryInfo)) {
      warnings.unshift("Full辞書が未ダウンロードです。");
    }

    if (!wasmDictionaryBytes && !wasmDictionaryURL) {
      warnings.unshift(
        dictionaryWarning
          ? `Full辞書の受け渡しに失敗したため内蔵WASM辞書で継続します: ${dictionaryWarning}`
          : "Full辞書の受け渡しに失敗したため内蔵WASM辞書で継続します。"
      );

      const embeddedResult = await runWasm(adapterModule, text, effectiveMode, {});
      return {
        output: prependWarnings(
          `[実行] ${buildExecutionLabel(preferredEngine, embeddedResult.executionRoute)} mode=${embeddedResult.appliedMode}\n\n${embeddedResult.output}`,
          [...warnings, ...embeddedResult.warnings]
        ),
        executionRoute: embeddedResult.executionRoute,
        fellBackFromFull: true,
        fullDictionaryInitError: "full dictionary unavailable"
      };
    }

    const wasmResult = await runWasm(adapterModule, text, effectiveMode, {
      dictionaryURL: wasmDictionaryURL,
      dictionaryBytes: wasmDictionaryBytes,
      dictionaryKey: wasmDictionaryKey
    });
    return {
      output: prependWarnings(
        `[実行] ${buildExecutionLabel(preferredEngine, wasmResult.executionRoute)} mode=${wasmResult.appliedMode}\n\n${wasmResult.output}`,
        [...warnings, ...wasmResult.warnings]
      ),
      executionRoute: wasmResult.executionRoute,
      fellBackFromFull: wasmResult.fellBackFromFull,
      fullDictionaryInitError: wasmResult.fullDictionaryInitError
    };
  }

  const wasmResult = await runWasm(adapterModule, text, effectiveMode, {
    dictionaryURL: wasmDictionaryURL,
    dictionaryBytes: wasmDictionaryBytes,
    dictionaryKey: wasmDictionaryKey
  });
  const warnings = [...wasmResult.warnings];

  if (dictionaryWarning) {
    warnings.unshift(
      `ホスト辞書の状態取得に警告がありました: ${dictionaryWarning}`
    );
  }

  return {
    output: prependWarnings(
      `[実行] ${buildExecutionLabel(preferredEngine, wasmResult.executionRoute)} mode=${wasmResult.appliedMode}\n\n${wasmResult.output}`,
      warnings
    ),
    executionRoute: wasmResult.executionRoute,
    fellBackFromFull: wasmResult.fellBackFromFull,
    fullDictionaryInitError: wasmResult.fullDictionaryInitError
  };
}
