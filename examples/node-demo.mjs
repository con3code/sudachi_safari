import { formatTokenRows, tokenizeSudachi } from "../src/sudachi-adapter.js";

const input = process.argv.slice(2).join(" ") || "すもももももももものうち";
const tokens = await tokenizeSudachi(input);
const rows = formatTokenRows(tokens);

console.log(rows.join("\n"));
