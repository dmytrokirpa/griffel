import { cssShorthandDefinitions } from '@griffel/core';

const definitions = cssShorthandDefinitions as Record<string, [number, string[]] | undefined>;
const leavesCache = new Map<string, Set<string>>();

/**
 * Returns the longhand properties a property sets, expanding shorthands recursively (`border` →
 * `borderTopColor`, …). A longhand returns itself.
 */
export function getLonghands(property: string): Set<string> {
  const cached = leavesCache.get(property);

  if (cached) {
    return cached;
  }

  const leaves = new Set<string>();
  const definition = definitions[property];

  if (definition) {
    for (const longhand of definition[1]) {
      for (const leaf of getLonghands(longhand)) {
        leaves.add(leaf);
      }
    }
  } else {
    leaves.add(property);
  }

  leavesCache.set(property, leaves);

  return leaves;
}

/** Griffel's shorthand priority: shorthands are inserted before longhands inside a bucket. */
export function getPropertyPriority(property: string): number {
  return definitions[property]?.[0] ?? 0;
}

/** Returns longhands both properties set, empty if they don't overlap. */
export function getOverlappingLonghands(a: string, b: string): string[] {
  if (a === b) {
    return [...getLonghands(a)];
  }

  const leavesA = getLonghands(a);
  const overlap: string[] = [];

  for (const leaf of getLonghands(b)) {
    if (leavesA.has(leaf)) {
      overlap.push(leaf);
    }
  }

  return overlap;
}
