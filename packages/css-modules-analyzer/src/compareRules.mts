import { styleBucketOrdering } from '@griffel/core';

import { getLonghands, getOverlappingLonghands } from './properties.mjs';
import { compareSpecificity, getSelectorSpecificity, getSelectorSubject } from './selectors.mjs';
import type { AtomicRule } from './types.mjs';

/**
 * Why a rule wins over another one in Griffel:
 * - `same-key`: both rules have the same property key, `mergeClasses()` drops the earlier class;
 * - `shorthand-reset`: the later rule is a shorthand that resets the earlier longhand in `mergeClasses()`;
 * - `specificity`: selectors have different specificity, the cascade decides (same in CSS Modules);
 * - `bucket`: Griffel inserts rules of different buckets (pseudo-classes, at-rules) in a fixed order;
 * - `priority`: Griffel inserts shorthands before longhands inside a bucket;
 * - `insertion-order`: nothing decides, the result depends on insertion order at runtime (already fragile today).
 */
export type WinReason = 'same-key' | 'shorthand-reset' | 'specificity' | 'bucket' | 'priority' | 'insertion-order';

export type RuleConflict = {
  earlier: AtomicRule;
  later: AtomicRule;
  longhands: string[];
  winner: 'earlier' | 'later' | null;
  reason: WinReason;
};

const bucketIndex = new Map(styleBucketOrdering.map((bucket, index) => [bucket, index]));

function subjectsOverlap(a: string, b: string): boolean {
  const subjectsA = getSelectorSubject(a).split(',');
  const subjectsB = new Set(getSelectorSubject(b).split(','));

  return subjectsA.some(subject => subjectsB.has(subject));
}

function sameConditions(a: AtomicRule, b: AtomicRule): boolean {
  return (
    a.selector === b.selector &&
    a.atRules.media === b.atRules.media &&
    a.atRules.supports === b.atRules.supports &&
    a.atRules.container === b.atRules.container &&
    a.atRules.layer === b.atRules.layer &&
    a.atRules.scope === b.atRules.scope
  );
}

/**
 * Compares two rules that end up on the same element, `earlier` coming from an earlier `mergeClasses()` argument.
 * Returns `null` if the rules can't conflict (different elements, different properties or identical declarations).
 */
export function compareRules(earlier: AtomicRule, later: AtomicRule): RuleConflict | null {
  if (!subjectsOverlap(earlier.selector, later.selector)) {
    return null;
  }

  const longhands = getOverlappingLonghands(earlier.property, later.property);

  if (longhands.length === 0) {
    return null;
  }

  if (earlier.property === later.property && earlier.value === later.value && earlier.reset === later.reset) {
    return null;
  }

  const conflict = (winner: RuleConflict['winner'], reason: WinReason): RuleConflict => ({
    earlier,
    later,
    longhands,
    winner,
    reason,
  });

  if (earlier.key === later.key) {
    return conflict('later', 'same-key');
  }

  if (later.priority < 0 && sameConditions(earlier, later) && getLonghands(later.property).has(earlier.property)) {
    return conflict('later', 'shorthand-reset');
  }

  const specificity = compareSpecificity(
    getSelectorSpecificity(earlier.selector),
    getSelectorSpecificity(later.selector),
  );

  if (specificity !== 0) {
    return conflict(specificity > 0 ? 'earlier' : 'later', 'specificity');
  }

  const bucketDiff = (bucketIndex.get(earlier.bucket) ?? 0) - (bucketIndex.get(later.bucket) ?? 0);

  if (bucketDiff !== 0) {
    return conflict(bucketDiff > 0 ? 'earlier' : 'later', 'bucket');
  }

  if (earlier.priority !== later.priority) {
    return conflict(earlier.priority > later.priority ? 'earlier' : 'later', 'priority');
  }

  return conflict(null, 'insertion-order');
}
