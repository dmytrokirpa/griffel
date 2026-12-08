import { parseSync } from 'oxc-parser';
import { describe, expect, it } from 'vitest';

import { analyzeFile, type OrderingStrategy } from './analyzeFile.mjs';
import { extractFromAst, type AnyNode } from './extractFromAst.mjs';

function analyze(code: string, ordering: OrderingStrategy = 'slot') {
  const filename = 'test.styles.tsx';
  const program = parseSync(filename, code).program as unknown as AnyNode;
  const model = extractFromAst(program, { filename, sourceText: code });

  return { model, ...analyzeFile(model, { ordering }) };
}

const codes = (findings: { code: string }[]) => findings.map(finding => finding.code);

describe('extractFromAst', () => {
  it('resolves hooks, slots, conditional and computed arguments', () => {
    const { model } = analyze(`
      import { makeStyles, makeResetStyles, mergeClasses, shorthands } from '@griffel/react';
      import { tokens } from '@fluentui/react-theme';

      const useBase = makeResetStyles({ display: 'flex' });
      const useStyles = makeStyles({
        root: { color: tokens.colorNeutralForeground1, ...shorthands.padding('4px', tokens.spacingHorizontalS) },
        small: { fontSize: '10px' },
        large: { fontSize: '20px' },
        disabled: { color: 'grey' },
      });

      export const useFooStyles_unstable = (state) => {
        const base = useBase();
        const styles = useStyles();
        state.root.className = mergeClasses('fui-Foo', base, styles.root, styles[state.size], state.disabled && styles.disabled, state.root.className);
      };
    `);

    expect([...model.hooks.keys()]).toEqual(['useBase', 'useStyles']);
    expect(
      model.hooks
        .get('useStyles')!
        .slots.get('root')!
        .rules.map(rule => `${rule.property}: ${rule.value}`),
    ).toEqual([
      'color: {tokens.colorNeutralForeground1}',
      'paddingTop: 4px',
      "paddingRight: {shorthands.padding('4px', tokens.spacingHorizontalS)}",
      'paddingBottom: 4px',
      "paddingLeft: {shorthands.padding('4px', tokens.spacingHorizontalS)}",
    ]);

    const [merge] = model.merges;

    expect(merge.functionName).toBe('useFooStyles_unstable');
    expect(merge.target).toBe('state.root.className');
    expect(
      merge.args.map(arg => (arg.kind === 'slots' ? arg.candidates.map(c => c.slot).join('|') : arg.kind)),
    ).toEqual(['static', '(reset)', 'root', 'small|large', 'disabled', 'external']);
  });

  it('keeps bindings in their own function scope', () => {
    const { model } = analyze(`
      import { makeStyles, mergeClasses } from '@griffel/react';

      const useA = makeStyles({ root: { color: 'red' } });
      const useB = makeStyles({ root: { color: 'blue' } });

      function A() { const styles = useA(); return mergeClasses(styles.root); }
      function B() { const styles = useB(); return mergeClasses(styles.root); }
    `);

    expect(model.merges.map(merge => merge.args.map(arg => arg.kind === 'slots' && arg.candidates[0].hook))).toEqual([
      ['useA'],
      ['useB'],
    ]);
  });

  it('collects className props of components', () => {
    const { model } = analyze(`
      import { makeStyles } from '@griffel/react';
      import { Button } from '@fluentui/react-components';

      const useStyles = makeStyles({ button: { color: 'red' } });

      export const Foo = () => {
        const styles = useStyles();
        return <div><Button className={styles.button} /><span className={styles.button} /></div>;
      };
    `);

    expect(model.classNameUsages.map(usage => usage.component)).toEqual(['Button']);
  });

  it('collects className of slot props', () => {
    const { model } = analyze(`
      import { makeStyles, mergeClasses } from '@griffel/react';
      import { Button } from '@fluentui/react-components';

      const useStyles = makeStyles({ root: { color: 'red' }, icon: { color: 'blue' }, other: { color: 'pink' } });

      export const Foo = () => {
        const styles = useStyles();
        return (
          <Button
            className={styles.root}
            icon={{ className: mergeClasses(styles.icon, styles.other), children: null }}
            content={{ [key]: styles.other }}
          />
        );
      };
    `);

    expect(
      model.classNameUsages.map(usage => `${usage.component}.${usage.slot}: ${usage.candidates.map(c => c.slot)}`),
    ).toEqual(['Button.root: root', 'Button.icon: icon,other']);
    expect(model.merges).toHaveLength(1);
  });
});

describe('analyzeFile', () => {
  it('accepts merges that a slot order can reproduce', () => {
    const { findings, stats } = analyze(`
      import { makeStyles, mergeClasses } from '@griffel/react';

      const useStyles = makeStyles({
        root: { color: 'red', ':hover': { color: 'pink' } },
        primary: { color: 'blue' },
      });

      function A() { const s = useStyles(); return mergeClasses(s.root, s.primary); }
    `);

    expect(findings).toEqual([]);
    expect(stats.conflictsByReason).toEqual({ 'same-key': 1, specificity: 1 });
  });

  it('reports merges in opposite orders', () => {
    const { findings } = analyze(`
      import { makeStyles, mergeClasses } from '@griffel/react';

      const useStyles = makeStyles({ a: { color: 'red' }, b: { color: 'blue' } });

      function A() { const s = useStyles(); return mergeClasses(s.a, s.b); }
      function B() { const s = useStyles(); return mergeClasses(s.b, s.a); }
    `);

    expect(codes(findings)).toEqual(['order-cycle']);
    expect(findings[0].message).toContain('"useStyles.a", "useStyles.b"');
  });

  it('reports cycles that depend on computed slot access as possible', () => {
    const { findings } = analyze(`
      import { makeStyles, mergeClasses } from '@griffel/react';

      const useStyles = makeStyles({ small: { padding: '2px' }, withIcon: { paddingTop: '0' }, rounded: {} });

      function A(state) {
        const s = useStyles();
        return mergeClasses(s[state.size], state.icon && s.withIcon, s[state.shape]);
      }
    `);

    expect(codes(findings)).toEqual(['possible-order-cycle']);
    expect(findings[0].message).toContain('[state.size], [state.shape]');
  });

  it('ignores arguments whose conditions exclude each other', () => {
    const { findings, stats } = analyze(`
      import { makeStyles, mergeClasses } from '@griffel/react';

      const useStyles = makeStyles({ a: { color: 'red' }, b: { color: 'blue' }, c: { color: 'green' } });

      function A(state) {
        const s = useStyles();
        return mergeClasses(state.disabled && s.a, !state.disabled && s.b, state.size === 'small' && s.c);
      }
      function B(state) {
        const s = useStyles();
        return mergeClasses(!state.disabled && s.b, state.disabled && s.a, state.size === 'large' ? s.c : undefined);
      }
      function C(state) {
        const s = useStyles();
        return mergeClasses(state.size === 'large' && s.c, state.size === 'small' && s.a);
      }
    `);

    expect(findings).toEqual([]);
    expect(stats.exclusivePairs).toBe(3);
  });

  it('reports cycles from a slot passed twice as possible', () => {
    const { findings } = analyze(`
      import { makeStyles, mergeClasses } from '@griffel/react';

      const useStyles = makeStyles({ a: { color: 'red' }, b: { color: 'blue' } });

      function A(state) {
        const s = useStyles();
        return mergeClasses(state.x && s.a, state.y && s.b, state.z && s.a);
      }
    `);

    expect(codes(findings)).toEqual(['possible-order-cycle']);
  });

  it('reports @media overrides that only a bucket ordering can keep', () => {
    const code = `
      import { makeStyles, mergeClasses } from '@griffel/react';

      const useStyles = makeStyles({
        root: { color: 'red', '@media (forced-colors: active)': { color: 'CanvasText' } },
        primary: { color: 'blue' },
      });

      function A() { const s = useStyles(); return mergeClasses(s.root, s.primary); }
    `;

    expect(codes(analyze(code, 'slot').findings)).toEqual(['order-cycle']);
    expect(analyze(code, 'slot').findings[0].message).toContain('(bucket)');
    expect(analyze(code, 'bucket').findings).toEqual([]);
  });

  it('reports RESET values, several reset classes and unresolved arguments', () => {
    const { findings } = analyze(`
      import { makeStyles, makeResetStyles, mergeClasses, RESET } from '@griffel/react';

      const useA = makeResetStyles({ color: 'red' });
      const useB = makeResetStyles({ color: 'blue' });
      const useStyles = makeStyles({ root: { color: RESET } });

      function A(props) {
        const a = useA();
        const b = useB();
        const s = useStyles();
        return mergeClasses(a, b, s.root, props.getClassName());
      }
    `);

    expect(codes(findings).sort()).toEqual(['multiple-reset-classes', 'reset-value', 'unresolved-argument']);
  });

  it('collects what a parent className competes with', () => {
    const { surfaces } = analyze(`
      import { makeStyles, mergeClasses } from '@griffel/react';

      const useStyles = makeStyles({ root: { ':hover': { backgroundColor: 'red' } }, icon: { color: 'red' } });

      export const useButtonStyles_unstable = state => {
        const s = useStyles();
        state.root.className = mergeClasses(s.root, state.root.className);
        state.icon.className = mergeClasses(s.icon, state.icon.className);
      };
    `);

    expect(surfaces.map(surface => [surface.functionName, surface.slot, surface.rules.length])).toEqual([
      ['useButtonStyles_unstable', 'root', 1],
      ['useButtonStyles_unstable', 'icon', 1],
    ]);
  });
});
