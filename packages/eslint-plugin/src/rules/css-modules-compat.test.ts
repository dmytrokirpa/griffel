import { RuleTester } from '@typescript-eslint/rule-tester';
import * as tsParser from '@typescript-eslint/parser';

import { cssModulesCompatRule, RULE_NAME } from './css-modules-compat';

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tsParser,
    ecmaVersion: 2020,
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

ruleTester.run(RULE_NAME, cssModulesCompatRule, {
  valid: [
    {
      name: 'merges that a slot order can reproduce',
      code: `
import { makeStyles, mergeClasses } from '@griffel/react';

const useStyles = makeStyles({
  root: { color: 'red', ':hover': { color: 'pink' } },
  primary: { color: 'blue' },
});

export function useFooStyles(state) {
  const styles = useStyles();
  state.root.className = mergeClasses(styles.root, state.primary && styles.primary, state.root.className);
}
`,
    },
    {
      name: '@media overrides with the bucket ordering',
      options: [{ ordering: 'bucket' }],
      code: `
import { makeStyles, mergeClasses } from '@griffel/react';

const useStyles = makeStyles({
  root: { color: 'red', '@media (forced-colors: active)': { color: 'CanvasText' } },
  primary: { color: 'blue' },
});

export const Foo = () => {
  const styles = useStyles();
  return <div className={mergeClasses(styles.root, styles.primary)} />;
};
`,
    },
    {
      name: 'unresolved arguments are not reported by default',
      code: `
import { makeStyles, mergeClasses } from '@griffel/react';
import { getClassName } from './utils';

const useStyles = makeStyles({ root: { color: 'red' } });

export const Foo = () => {
  const styles = useStyles();
  return <div className={mergeClasses(styles.root, getClassName())} />;
};
`,
    },
  ],

  invalid: [
    {
      name: 'merges in opposite orders',
      code: `
import { makeStyles, mergeClasses } from '@griffel/react';

const useStyles = makeStyles({ a: { color: 'red' }, b: { color: 'blue' } });

export const A = () => {
  const styles = useStyles();
  return <div className={mergeClasses(styles.a, styles.b)} />;
};

export const B = () => {
  const styles = useStyles();
  return <div className={mergeClasses(styles.b, styles.a)} />;
};
`,
      errors: [{ messageId: 'orderCycle', line: 8 }],
    },
    {
      name: '@media overrides with the slot ordering',
      code: `
import { makeStyles, mergeClasses } from '@griffel/react';

const useStyles = makeStyles({
  root: { color: 'red', '@media (forced-colors: active)': { color: 'CanvasText' } },
  primary: { color: 'blue' },
});

export const Foo = () => {
  const styles = useStyles();
  return <div className={mergeClasses(styles.root, styles.primary)} />;
};
`,
      errors: [{ messageId: 'orderCycle' }],
    },
    {
      name: 'RESET values and unresolved arguments when asked',
      options: [{ reportUnresolved: true }],
      code: `
import { makeStyles, mergeClasses, RESET } from '@griffel/react';
import { getClassName } from './utils';

const useStyles = makeStyles({ root: { color: RESET } });

export const Foo = () => {
  const styles = useStyles();
  return <div className={mergeClasses(styles.root, getClassName())} />;
};
`,
      errors: [
        { messageId: 'resetValue', line: 5 },
        { messageId: 'unresolvedArgument', line: 9 },
      ],
    },
  ],
});
