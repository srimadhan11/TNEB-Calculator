/**
 * calc.js — shared logic for the electricity bill calculators.
 *
 * Exposes window.Calc with:
 *   loadConfig(onReady, onError)  — fetch + validate slabs.json, then call onReady or onError
 *   calcForward(units)            — units  → { setLabel, rows, total }
 *   calcReverse(targetAmount)     — amount → { valid: [...candidates], fallback: bool }
 *   fmtNum(n)                     — money display: always 2 decimal places
 *   fmtUnits(n)                   — unit display: integer if whole, else 2dp
 *
 * slabs.json shape:
 * {
 *   selector: {
 *     rules: [{ upTo: number|null, use: string }, ...]  // ARRAY, order is priority order
 *   },
 *   slabSets: [                                         // ARRAY, not object — order guaranteed
 *     { key: string, label: string, slabs: [...] },
 *     ...
 *   ]
 * }
 *
 * slabSets is an array (not an object) so JSON key-insertion order is never relied upon.
 * Lookup by key is done via _findSet(key).
 */

'use strict';

// ─── Module state ─────────────────────────────────────────────────────────────

let _config = null;

// ─── Config loading ───────────────────────────────────────────────────────────

/**
 * Fetch slabs.json (must be a sibling URL), validate it, store internally.
 * Calls onReady() on success, onError(msg) on any failure.
 * The calculate button should stay disabled until onReady fires.
 */
async function loadConfig(onReady, onError) {
  let raw;
  try {
    const res = await fetch('slabs.json');
    if (!res.ok) throw new Error('HTTP ' + res.status + ' fetching slabs.json');
    raw = await res.json();
  } catch (e) {
    onError('Could not load slabs.json: ' + e.message);
    return;
  }

  const problem = _validateConfig(raw);
  if (problem) {
    onError('Invalid slabs.json — ' + problem);
    return;
  }

  _config = raw;
  onReady();
}

// ─── Config validation ────────────────────────────────────────────────────────

/**
 * Validate the full config object.
 * Returns a human-readable problem string, or null if valid.
 */
function _validateConfig(cfg) {
  if (!cfg || typeof cfg !== 'object') return 'root must be an object';

  // ── selector ──
  if (!cfg.selector)                      return 'missing "selector"';
  if (!Array.isArray(cfg.selector.rules)) return '"selector.rules" must be an array';
  if (cfg.selector.rules.length === 0)    return '"selector.rules" must not be empty';

  for (let i = 0; i < cfg.selector.rules.length; i++) {
    const rule = cfg.selector.rules[i];
    if (typeof rule.use !== 'string')
      return 'selector.rules[' + i + '].use must be a string';
    if (rule.upTo !== null && typeof rule.upTo !== 'number')
      return 'selector.rules[' + i + '].upTo must be a number or null';
    // Last rule must be a catch-all
    if (i === cfg.selector.rules.length - 1 && rule.upTo !== null)
      return 'last selector rule must have upTo: null (catch-all)';
  }

  // ── slabSets — must be an array ──
  if (!Array.isArray(cfg.slabSets) || cfg.slabSets.length === 0)
    return '"slabSets" must be a non-empty array';

  // Each entry must have a unique string key
  const seenKeys = new Set();
  for (let i = 0; i < cfg.slabSets.length; i++) {
    const set = cfg.slabSets[i];
    if (typeof set.key !== 'string')
      return 'slabSets[' + i + '].key must be a string';
    if (seenKeys.has(set.key))
      return 'duplicate slabSet key "' + set.key + '"';
    seenKeys.add(set.key);
  }

  // Every selector rule must reference an existing slabSet key
  for (const rule of cfg.selector.rules) {
    if (!seenKeys.has(rule.use))
      return 'selector references unknown slabSet key "' + rule.use + '"';
  }

  // Validate individual slab sets
  for (let si = 0; si < cfg.slabSets.length; si++) {
    const set = cfg.slabSets[si];
    const setLoc = 'slabSets[' + si + '] ("' + set.key + '")';

    if (typeof set.label !== 'string')
      return setLoc + '.label must be a string';
    if (!Array.isArray(set.slabs) || set.slabs.length === 0)
      return setLoc + '.slabs must be a non-empty array';

    for (let i = 0; i < set.slabs.length; i++) {
      const s   = set.slabs[i];
      const loc = setLoc + '.slabs[' + i + ']';

      if (typeof s.from !== 'number')   return loc + '.from must be a number';
      if (s.to !== null && typeof s.to !== 'number')
        return loc + '.to must be a number or null';
      if (typeof s.rate !== 'number')   return loc + '.rate must be a number';
      if (s.rate < 0)                   return loc + '.rate must be >= 0';
      if (typeof s.fixedCharge !== 'number')
        return loc + '.fixedCharge must be a number';
      if (s.fixedCharge < 0)            return loc + '.fixedCharge must be >= 0';
      // Only the last slab may be unbounded
      if (s.to === null && i !== set.slabs.length - 1)
        return loc + ': only the last slab may have to: null';
      // An unbounded free slab would produce Infinity units in reverse calc
      if (s.rate === 0 && s.to === null)
        return loc + ': unbounded slab (to: null) cannot have rate: 0';
    }
  }

  return null;
}

// ─── Internal helpers ─────────────────────────────────────────────────────────

/** Find a slabSet by its key field. Returns the set object or null. */
function _findSet(key) {
  return _config.slabSets.find(function(s) { return s.key === key; }) || null;
}

/**
 * Walk selector.rules IN ARRAY ORDER (order is the priority contract)
 * and return { key, set } for the first matching rule.
 */
function _resolveSlabSet(totalUnits) {
  for (const rule of _config.selector.rules) {
    if (rule.upTo === null || totalUnits <= rule.upTo) {
      return { key: rule.use, set: _findSet(rule.use) };
    }
  }
  return null;
}

/** "101–400" or "1001+" */
function _slabLabel(slab) {
  return slab.to === null
    ? slab.from + '+'
    : slab.from + '\u2013' + slab.to;
}

// ─── Formatting ───────────────────────────────────────────────────────────────

/** Money: always 2 decimal places. */
function fmtNum(n) {
  return n.toFixed(2);
}

/**
 * Units: whole number stays whole (e.g. 300 not 300.00),
 * fractional shows 2dp. Explicit string so toFixed trailing zeros are kept.
 */
function fmtUnits(n) {
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
}

// ─── Forward calculation (units → bill) ───────────────────────────────────────

/**
 * Given consumed units, compute the full bill breakdown.
 *
 * Fixed charge is applied the moment any unit enters a slab.
 * slabIndex on each row lets the renderer alternate colour per slab group.
 *
 * Returns: { setLabel, rows, total }
 */
function calcForward(units) {
  const { set } = _resolveSlabSet(units);

  let remaining = units;
  let total = 0;
  const rows = [];

  for (let si = 0; si < set.slabs.length; si++) {
    const slab = set.slabs[si];
    if (remaining <= 0) break;

    const slabSize = slab.to === null ? Infinity : (slab.to - slab.from + 1);
    const consumed = Math.min(remaining, slabSize);
    const fixedAmt = slab.fixedCharge || 0;

    // Fixed charge: applied as soon as this slab is entered (even for 1 unit)
    if (fixedAmt > 0) {
      rows.push({ slabIndex: si, label: _slabLabel(slab), type: 'fixed',
                  units: null, rate: null, amount: fixedAmt });
      total += fixedAmt;
    }

    const energyAmt = consumed * slab.rate;
    rows.push({ slabIndex: si, label: _slabLabel(slab), type: 'energy',
                units: consumed, rate: slab.rate, amount: energyAmt });
    total += energyAmt;

    remaining -= consumed;
  }

  return { setLabel: set.label, rows, total };
}

// ─── Reverse calculation (amount → units) ─────────────────────────────────────

/**
 * Given a bill amount, find how many units were consumed.
 *
 * Tries every slab set in selector.rules order. A result is self-consistent
 * when BOTH conditions hold:
 *   1. The solved units map back to the same slab set via the selector.
 *   2. leftover ≈ 0 — the amount was fully accounted for.
 *
 * Condition 2 is the key fix: without it, a bounded slab set (e.g. "upto500")
 * can appear to validate even when it ran out of slabs mid-amount, leaving a
 * large unaccounted remainder. Such a result is wrong regardless of what the
 * selector says about the unit count.
 *
 * If multiple results still tie (genuine boundary case), pick the one with
 * the smallest leftover. In practice this always resolves to one winner.
 *
 * Returns: { valid: [candidate], fallback: bool }
 *   fallback: true means no fully-consistent result found; valid[] holds all
 *   tried sets as best-estimates so the UI can explain the situation.
 */
function calcReverse(targetAmount) {
  // Tolerance for floating-point noise when comparing leftover to zero
  var LEFTOVER_TOLERANCE = 0.01;

  var tried = [];

  // Iterate selector.rules (array) — authoritative priority order
  for (var ri = 0; ri < _config.selector.rules.length; ri++) {
    var rule   = _config.selector.rules[ri];
    var set    = _findSet(rule.use);
    var result = _solveForSet(set.slabs, targetAmount);
    result.key      = rule.use;
    result.setLabel = set.label;
    tried.push(result);
  }

  // Consistent = selector agrees on the set AND amount is fully consumed
  var consistent = tried.filter(function(r) {
    var resolved       = _resolveSlabSet(r.units);
    var selectorAgrees = resolved && resolved.key === r.key;
    var fullyConsumed  = r.leftover <= LEFTOVER_TOLERANCE;
    return selectorAgrees && fullyConsumed;
  });

  if (consistent.length === 0) {
    return { valid: tried, fallback: true };
  }

  if (consistent.length === 1) {
    return { valid: consistent, fallback: false };
  }

  // Tie (amount on exact selector boundary): pick smallest leftover
  consistent.sort(function(a, b) { return a.leftover - b.leftover; });
  return { valid: [consistent[0]], fallback: false };
}

/**
 * Internal: walk slabs and consume targetAmount, returning unit count.
 *
 * FP-drift fix: maintain a running `consumed` sum and recompute
 * remaining = target - consumed fresh each iteration instead of
 * mutating remaining repeatedly.
 */
function _solveForSet(slabs, target) {
  let consumed   = 0;
  let totalUnits = 0;
  const rows     = [];

  for (let si = 0; si < slabs.length; si++) {
    const slab      = slabs[si];
    const remaining = target - consumed; // recompute each step to avoid FP drift

    if (remaining <= 0.001) break;

    const slabSize = slab.to === null ? Infinity : (slab.to - slab.from + 1);
    const fixedAmt = slab.fixedCharge || 0;

    // Can't afford this slab's fixed charge — bill simply doesn't reach here
    if (fixedAmt > 0 && remaining < fixedAmt) break;

    if (fixedAmt > 0) {
      rows.push({ slabIndex: si, label: _slabLabel(slab), type: 'fixed',
                  units: null, rate: null, amount: fixedAmt });
      consumed += fixedAmt;
    }

    const afterFixed = target - consumed;

    if (slab.rate === 0) {
      // Free slab: all units consumed, no money spent.
      // Validation guarantees free slabs are bounded (slabSize is finite).
      rows.push({ slabIndex: si, label: _slabLabel(slab), type: 'energy',
                  units: slabSize, rate: 0, amount: 0 });
      totalUnits += slabSize;

    } else {
      const maxUnits   = afterFixed / slab.rate;
      const unitsTaken = slabSize === Infinity ? maxUnits : Math.min(maxUnits, slabSize);
      const energyAmt  = unitsTaken * slab.rate;
      rows.push({ slabIndex: si, label: _slabLabel(slab), type: 'energy',
                  units: unitsTaken, rate: slab.rate, amount: energyAmt });
      totalUnits += unitsTaken;
      consumed   += energyAmt;

      if (unitsTaken < slabSize) break; // slab not filled — amount exhausted
    }
  }

  return { rows, units: totalUnits, billed: consumed, leftover: target - consumed };
}

// ─── Public API ───────────────────────────────────────────────────────────────

window.Calc = {
  loadConfig,
  calcForward,
  calcReverse,
  fmtNum,
  fmtUnits,
};
