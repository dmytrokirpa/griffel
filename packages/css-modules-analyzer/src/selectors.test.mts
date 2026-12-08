import { describe, expect, it } from 'vitest';

import { getSelectorSpecificity, getSelectorSubject } from './selectors.mjs';

describe('getSelectorSubject', () => {
  it.each([
    ['', ''],
    [':hover', ''],
    [':focus-visible', ''],
    [':hover:not(:disabled)', ''],
    ['[data-active]', ''],
    ['.foo', ''],
    [':hover > span', '>span'],
    ['>span:hover', '>span'],
    [' span', 'span'],
    [' .fui-Button__icon', '*'],
    ['> .icon:hover', '>*'],
    ['::before', '::before'],
    [':hover::after', '::after'],
    [':before', '::before'],
    [':is(.a, .b) > svg', '>svg'],
    [':hover,:focus', ','],
  ])('"%s" → "%s"', (selector, subject) => {
    expect(getSelectorSubject(selector)).toBe(subject);
  });
});

describe('getSelectorSpecificity', () => {
  it.each([
    ['', [0, 0, 0]],
    [':hover', [0, 1, 0]],
    [':hover:focus', [0, 2, 0]],
    ['::before', [0, 0, 1]],
    ['>span', [0, 0, 1]],
    [':where(:hover)', [0, 0, 0]],
    [':not(.a)', [0, 1, 0]],
    [':is(#id, .a)', [1, 0, 0]],
    ['[dir="rtl"]', [0, 1, 0]],
  ] as const)('"%s"', (selector, specificity) => {
    expect(getSelectorSpecificity(selector)).toEqual(specificity);
  });
});
