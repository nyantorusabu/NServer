// Just% — a precision metric for leaderboards, independent of the score.
//
// Specification (kept pure and testable here):
// - Per judgement: 0 ms error = 100, the Missable boundary (MISS = 133 ms in
//   src/lib.rs, exported as WASM miss_window_ms) = 0, linear in between:
//       max(0, 1 - |errorMs| / missBoundaryMs) * 100
// - Signed error comes from WASM judgment_error_ms: t - note.time, so early is
//   negative and late is positive. Only the absolute error affects Just%.
// - Misses (kind 4), unjudged/empty input (null/absent) and unknown kinds are 0.
//   A manual hit beyond the boundary never occurs (it becomes a Miss), and any
//   |errorMs| >= missBoundaryMs clamps to 0 for imported judgement data.
// - Link targets completed while held have no separate press; WASM records
//   their error as 0 ms (100%). Broken or missed links are Misses (0%).
// - Denominator is every judgement event logged by WASM (JUST + EARLY + LATE
//   + MISS, including each link target), i.e. the same count as the score's
//   chart combo at the end of a completed run. Empty taps that hit no note
//   create no judgement event and are not in the denominator.
// - Just% displayed/stored is rounded half-up to two decimal places; the
//   underlying tracker keeps the unrounded sum and count.
export const JUST_PERCENT_MISS_MS = 133;
export const JUST_PERCENT_DECIMALS = 2;
export const JUST_PERCENT_PREF_KEY = 'rustlaser-just-percent-display';

export function justAccuracy(kind, errorMs, missMs = JUST_PERCENT_MISS_MS) {
  if (kind !== 1 && kind !== 2 && kind !== 3) return 0;
  if (typeof missMs !== 'number' || !Number.isFinite(missMs) || !(missMs > 0)) return 0;
  if (typeof errorMs !== 'number' || !Number.isFinite(errorMs)) return 0;
  return Math.max(0, 1 - Math.abs(errorMs) / missMs) * 100;
}

// A null/undefined entry represents an unjudged or empty input: 0%.
export function justAccuracyOf(entry, missMs = JUST_PERCENT_MISS_MS) {
  if (!entry || typeof entry !== 'object') return 0;
  return justAccuracy(entry.kind, entry.errorMs, missMs);
}

export function summarizeJustPercent(entries, missMs = JUST_PERCENT_MISS_MS) {
  const list = Array.isArray(entries) ? entries : [];
  if (!list.length) return { count: 0, percent: null };
  let sum = 0;
  for (const entry of list) sum += justAccuracyOf(entry, missMs);
  return { count: list.length, percent: sum / list.length };
}

export function createJustPercentTracker(missMs = JUST_PERCENT_MISS_MS) {
  let sum = 0;
  let count = 0;
  return {
    reset() { sum = 0; count = 0; },
    add(kind, errorMs) { sum += justAccuracy(kind, errorMs, missMs); count += 1; },
    get count() { return count; },
    get sum() { return sum; },
    percent() { return count ? sum / count : null; },
  };
}

export function roundJustPercent(percent, decimals = JUST_PERCENT_DECIMALS) {
  if (typeof percent !== 'number' || !Number.isFinite(percent)) return null;
  if (percent <= 0) return 0;
  if (percent >= 100) return 100;
  const scale = 10 ** decimals;
  // Half-up with a tiny epsilon so exact decimal halves survive binary floats.
  return Math.floor(percent * scale + 0.5 + 1e-9) / scale;
}

export function formatJustPercent(percent, decimals = JUST_PERCENT_DECIMALS) {
  const rounded = roundJustPercent(percent, decimals);
  return rounded === null ? '--' : rounded.toFixed(decimals) + '%';
}

export function readJustDisplayPreference(storage) {
  try { return storage?.getItem(JUST_PERCENT_PREF_KEY) === '1'; } catch { return false; }
}

export function writeJustDisplayPreference(storage, enabled) {
  try { storage?.setItem(JUST_PERCENT_PREF_KEY, enabled ? '1' : '0'); } catch {}
}
