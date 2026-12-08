import { getStyleBucketName, RESET } from '@griffel/core';

import { getPropertyPriority } from './properties.mjs';
import type { AtomicRule, AtRules, SlotStyles } from './types.mjs';

/** A value that could not be resolved statically; `source` is its source text. */
export class UnknownValue {
  constructor(public readonly source: string) {}
}

/** Set on style objects that contain parts that could not be resolved (unknown spreads, computed keys). */
export const INCOMPLETE = Symbol.for('@griffel/css-modules-analyzer/incomplete');

const EMPTY_AT_RULES: AtRules = { media: '', supports: '', container: '', layer: '', scope: '' };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof UnknownValue);
}

function isNestedSelector(property: string): boolean {
  return /^(:|\[|>|&)/.test(property);
}

function combine(current: string, next: string, separator = ' and '): string {
  return current.length === 0 ? next : `${current}${separator}${next}`;
}

function stringifyValue(value: unknown): string {
  if (value instanceof UnknownValue) {
    return `{${value.source}}`;
  }

  if (Array.isArray(value)) {
    return value.map(stringifyValue).join(';');
  }

  if (isPlainObject(value)) {
    return JSON.stringify(value);
  }

  return String(value).trim();
}

function getRuleKey(selector: string, atRules: AtRules, property: string): string {
  return [selector, atRules.media, atRules.supports, atRules.container, atRules.layer, atRules.scope, property].join(
    '|',
  );
}

/**
 * Flattens a Griffel style object into atomic rules, following the same nesting rules as Griffel's
 * `resolveStyleRules()`.
 */
export function flattenStyles(styles: unknown, options: { reset?: boolean } = {}): SlotStyles {
  const rules: AtomicRule[] = [];
  let incomplete = false;
  let order = 0;

  function walk(style: unknown, selectors: string[], atRules: AtRules): void {
    if (!isPlainObject(style)) {
      return;
    }

    if ((style as Record<symbol, unknown>)[INCOMPLETE]) {
      incomplete = true;
    }

    for (const property of Object.keys(style)) {
      const value = style[property];

      // eslint-disable-next-line eqeqeq
      if (value == null) {
        continue;
      }

      if (isPlainObject(value) && property !== 'animationName') {
        if (isNestedSelector(property)) {
          walk(value, selectors.concat(property.charAt(0) === '&' ? property.slice(1) : property), atRules);
        } else if (property.startsWith('@media')) {
          walk(value, selectors, { ...atRules, media: combine(atRules.media, property.slice(6).trim()) });
        } else if (property.startsWith('@supports')) {
          walk(value, selectors, { ...atRules, supports: combine(atRules.supports, property.slice(9).trim()) });
        } else if (property.startsWith('@container')) {
          walk(value, selectors, { ...atRules, container: property.slice(10).trim() });
        } else if (property.startsWith('@layer')) {
          walk(value, selectors, { ...atRules, layer: combine(atRules.layer, property.slice(6).trim(), '.') });
        } else if (property.startsWith('@scope')) {
          walk(value, selectors, { ...atRules, scope: property.slice(6).trim() });
        }

        continue;
      }

      const selector = selectors.join('').replace(/>\s+/g, '>');
      const hasAtRules = Boolean(atRules.media || atRules.supports || atRules.container || atRules.layer);

      rules.push({
        property,
        selector,
        atRules,
        value: stringifyValue(value),
        reset: value === RESET,
        bucket: options.reset ? (hasAtRules ? 's' : 'r') : getStyleBucketName(selectors, atRules),
        priority: getPropertyPriority(property),
        // mergeClasses() never drops reset classes, so their rules don't share keys with atomic rules
        key: (options.reset ? 'reset|' : '') + getRuleKey(selector, atRules, property),
        order: order++,
      });
    }
  }

  walk(styles, [], EMPTY_AT_RULES);

  return { rules, incomplete };
}
