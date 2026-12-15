/**
 * Business-name normalization + similarity, shared by the SOS tenure and ABC
 * license matchers.
 *
 * The matching problem is the same in both: a restaurant's trade name rarely
 * equals the registered/licensed legal name, so we tokenize (dropping legal
 * suffixes, keeping descriptive words), singularize, and compare with a
 * symmetric Dice coefficient.
 */

/** Legal-entity suffixes / articles stripped before comparison (NOT descriptive
 *  words like "bar"/"grill"/"bistro" — stripping those causes false matches). */
const SUFFIX_TOKENS = new Set([
  'inc', 'incorporated', 'llc', 'corp', 'corporation', 'co', 'company', 'ltd',
  'limited', 'lp', 'llp', 'pllc', 'plc', 'the',
]);

/**
 * Tokenize a business name for comparison: lowercase, expand `&`→`and`, drop
 * apostrophes (so possessives collapse: "anchorline's"→"anchorlines"), split
 * on non-alphanumerics, and drop legal suffix tokens. Descriptive words stay.
 */
export function nameTokens(name: string): string[] {
  return name
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((t) => t.length > 0 && !SUFFIX_TOKENS.has(t));
}

/** Singularize a token for fuzzy comparison ("anchorlines"→"anchorline"). */
function singularize(t: string): string {
  return t.length > 3 && t.endsWith('s') ? t.slice(0, -1) : t;
}

/**
 * Symmetric token-set similarity (Dice coefficient) between the two names,
 * after singularizing: 2·|overlap| / (|a| + |b|). 1.0 = same token set.
 *
 * Symmetric on purpose. A purely asymmetric containment (matched ÷ a-tokens)
 * would score a single-token name 1.0 against ANY candidate containing that
 * word — e.g. "Hook" → "Rod Reel and Bobber LLC" = false positive. Counting
 * the other name's extra words penalizes that: "Hook" vs that ≈ 0.4 (below
 * threshold), while "Anchorlines Raw Bar" vs "…Raw Bar Inc" stays 1.0.
 * Conservative: an unusual legal name with many extra tokens may under-score —
 * better a missed match than a confident wrong one.
 */
export function nameMatchScore(aTokens: string[], bTokens: string[]): number {
  if (aTokens.length === 0 || bTokens.length === 0) return 0;
  const a = new Set(aTokens.map(singularize));
  const b = new Set(bTokens.map(singularize));
  let overlap = 0;
  for (const t of a) if (b.has(t)) overlap++;
  return (2 * overlap) / (a.size + b.size);
}
