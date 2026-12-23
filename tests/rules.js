// The rules of a finished board, written out the slow, plain way, for both tests.
const WORDS = new Set(require("anna-gram").list("bananagrams"));

/** What's wrong with a finished board, or "" if nothing: every tile used once, every run a word, all joined up. */
function problems({ rows, cols, cells, tray }, tiles, banned = new Set()) {
  if (tray !== "") return `tiles left over: ${tray}`;
  const on = cells.filter((c) => c !== " ").sort().join("");
  if (on !== [...tiles].sort().join("")) return `the board's letters ${on} aren't the tiles`;
  const at = (r, c) => (r >= 0 && c >= 0 && r < rows && c < cols ? cells[r * cols + c] : " ");
  const runs = [];
  for (let r = 0; r < rows; r++) runs.push(...Array.from({ length: cols }, (_, c) => at(r, c)).join("").split(" "));
  for (let c = 0; c < cols; c++) runs.push(...Array.from({ length: rows }, (_, r) => at(r, c)).join("").split(" "));
  for (const run of runs) {
    if (run.length < 2) continue;
    if (!WORDS.has(run)) return `${run} isn't a word`;
    if (banned.has(run)) return `${run} is on the blacklist`;
  }
  // Every tile joined to the first, across and down.
  const filled = cells.map((c, i) => (c !== " " ? i : -1)).filter((i) => i >= 0);
  const seen = new Set([filled[0]]), todo = [filled[0]];
  while (todo.length) {
    const i = todo.pop(), r = Math.floor(i / cols), c = i % cols;
    for (const [dr, dc] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const j = (r + dr) * cols + c + dc;
      if (at(r + dr, c + dc) !== " " && !seen.has(j)) { seen.add(j); todo.push(j); }
    }
  }
  if (seen.size !== filled.length) return "the board is in pieces";
  // A tile alone in its row and column would be a one-letter "word".
  if (tiles.length > 1 && filled.some((i) => {
    const r = Math.floor(i / cols), c = i % cols;
    return at(r - 1, c) === " " && at(r + 1, c) === " " && at(r, c - 1) === " " && at(r, c + 1) === " ";
  })) return "a tile touches nothing";
  return "";
}

module.exports = problems;
