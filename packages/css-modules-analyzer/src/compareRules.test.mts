import { describe, expect, it } from 'vitest';

import { compareRules } from './compareRules.mjs';
import { flattenStyles } from './flattenStyles.mjs';
import type { AtomicRule } from './types.mjs';

function rule(styles: object, index = 0, reset = false): AtomicRule {
  return flattenStyles(styles, { reset }).rules[index];
}

describe('compareRules', () => {
  it('ignores rules on different elements or properties', () => {
    expect(compareRules(rule({ color: 'red' }), rule({ '> span': { color: 'blue' } }))).toBeNull();
    expect(compareRules(rule({ color: 'red' }), rule({ padding: '0' }))).toBeNull();
    expect(compareRules(rule({ color: 'red' }), rule({ color: 'red' }))).toBeNull();
  });

  it('later argument wins for the same property key', () => {
    expect(compareRules(rule({ color: 'red' }), rule({ color: 'blue' }))).toMatchObject({
      winner: 'later',
      reason: 'same-key',
    });
  });

  it('a later shorthand resets an earlier longhand', () => {
    expect(compareRules(rule({ paddingTop: '1px' }), rule({ padding: '2px' }))).toMatchObject({
      winner: 'later',
      reason: 'shorthand-reset',
      longhands: ['paddingTop'],
    });
  });

  it('an earlier shorthand loses to a later longhand by priority', () => {
    expect(compareRules(rule({ padding: '2px' }), rule({ paddingTop: '1px' }))).toMatchObject({
      winner: 'later',
      reason: 'priority',
    });
  });

  it('uses specificity first', () => {
    expect(compareRules(rule({ ':hover': { color: 'red' } }), rule({ color: 'blue' }))).toMatchObject({
      winner: 'earlier',
      reason: 'specificity',
    });
  });

  it('uses bucket order for equal specificity', () => {
    // :hover (h) is inserted after :focus (f)
    expect(compareRules(rule({ ':hover': { color: 'red' } }), rule({ ':focus': { color: 'blue' } }))).toMatchObject({
      winner: 'earlier',
      reason: 'bucket',
    });
    // @media (m) is inserted after the default bucket
    expect(compareRules(rule({ '@media (min-width: 1px)': { color: 'red' } }), rule({ color: 'blue' }))).toMatchObject({
      winner: 'earlier',
      reason: 'bucket',
    });
  });

  it('reports insertion order when nothing else decides', () => {
    expect(
      compareRules(
        rule({ '@media (min-width: 1px)': { color: 'red' } }),
        rule({ '@media (max-width: 9px)': { color: 'blue' } }),
      ),
    ).toMatchObject({ winner: null, reason: 'insertion-order' });
  });

  it('reset styles come before atomic styles, reset at-rules after them', () => {
    expect(compareRules(rule({ color: 'red' }, 0, true), rule({ color: 'blue' }))).toMatchObject({
      winner: 'later',
      reason: 'bucket',
    });
    expect(
      compareRules(rule({ '@media (min-width: 1px)': { color: 'red' } }, 0, true), rule({ color: 'blue' })),
    ).toMatchObject({ winner: 'earlier', reason: 'bucket' });
  });
});
