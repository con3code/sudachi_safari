const SUPPORTED_MODES = new Set(["A", "B", "C"]);

export function normalizeSudachiMode(value) {
  const normalized = typeof value === "string" ? value.trim().toUpperCase() : "";
  return SUPPORTED_MODES.has(normalized) ? normalized : "C";
}

function hasKana(text) {
  return /[\u3040-\u30ff]/.test(text);
}

function hiraToKata(text) {
  return text.replace(/[\u3041-\u3096]/g, (char) =>
    String.fromCharCode(char.charCodeAt(0) + 0x60)
  );
}

function kataToHira(text) {
  return text.replace(/[\u30a1-\u30f6]/g, (char) =>
    String.fromCharCode(char.charCodeAt(0) - 0x60)
  );
}

export function toKanaReadings(token) {
  if (token.reading_katakana || token.reading_hiragana) {
    return {
      katakana: token.reading_katakana ?? "",
      hiragana: token.reading_hiragana ?? ""
    };
  }

  const dict = token.dictionary_form ?? "";
  const read = token.reading_form ?? "";

  // sudachi-wasmでは語によってdictionary_formがカタカナ/漢字で揺れるため、
  // kanaを含む候補を優先して読みを作る。
  const base = hasKana(dict) ? dict : hasKana(read) ? read : "";
  return {
    katakana: base ? hiraToKata(base) : "",
    hiragana: base ? kataToHira(base) : ""
  };
}

export function formatSudachiTokenRows(tokens) {
  return tokens.map((token) => {
    const surface = token.surface ?? "";
    const reading = toKanaReadings(token);
    const normalized = token.normalized_form ?? token.dictionary_form ?? "";
    const posList = token.poses ?? token.part_of_speech;
    const pos = Array.isArray(posList) ? posList.join("/") : "";
    return `${surface}\t${reading.katakana}\t${reading.hiragana}\t${normalized}\t${pos}`;
  });
}
