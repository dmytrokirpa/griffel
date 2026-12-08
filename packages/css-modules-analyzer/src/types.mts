import type { StyleBucketName } from '@griffel/core';

export type AtRules = {
  media: string;
  supports: string;
  container: string;
  layer: string;
  scope: string;
};

/**
 * One CSS declaration produced by a style object, in the same shape Griffel uses to build atomic classes.
 */
export type AtomicRule = {
  /** Property as authored (camelCase). */
  property: string;
  /** Nested selectors joined, relative to the element that gets the class (e.g. `:hover`, `>span`). */
  selector: string;
  atRules: AtRules;
  /** Stringified value; values that could not be resolved statically are kept as `{source text}`. */
  value: string;
  /** `true` for `RESET` values: Griffel removes the property instead of setting it. */
  reset: boolean;
  bucket: StyleBucketName;
  /** Shorthand priority, as Griffel uses it to order rules inside a bucket (shorthands are negative). */
  priority: number;
  /** Same as Griffel's property key: rules with the same key replace each other in `mergeClasses()`. */
  key: string;
  /** Position of the declaration inside its style object, in authoring order. */
  order: number;
};

export type SlotStyles = {
  rules: AtomicRule[];
  /** Some parts of the style object could not be resolved statically (spreads, computed keys). */
  incomplete: boolean;
};

export type StyleHook = {
  /** Variable name of the hook, e.g. `useRootStyles`. */
  name: string;
  kind: 'makeStyles' | 'makeResetStyles';
  /** Slot name → styles. `makeResetStyles()` hooks have one slot named `(reset)`. */
  slots: Map<string, SlotStyles>;
  node: unknown;
  /** `true` once slots were computed from evaluated styles instead of the AST. */
  evaluated: boolean;
};

export type SlotRef = { hook: string; slot: string };

/**
 * A condition an argument is applied under, from `cond && styles.x` or `cond ? styles.x : …`:
 * `x` → truthy, `!x` → falsy, `x === 'a'` → equals, `x !== 'a'` → not-equals.
 */
export type ConditionTerm = {
  expression: string;
  kind: 'truthy' | 'falsy' | 'equals' | 'not-equals';
  value?: string | number | boolean | null;
};

export type MergeArgument =
  | {
      kind: 'slots';
      candidates: SlotRef[];
      conditional: boolean;
      node: unknown;
      /** Source of the key for computed access (`styles[state.size]`), the slot is only known at runtime. */
      computedKey?: string;
      /** Conditions that must all hold for the argument to apply. */
      conditions?: ConditionTerm[];
    }
  | { kind: 'external'; source: string; node: unknown }
  | { kind: 'static'; source: string; node: unknown }
  | { kind: 'unknown'; source: string; node: unknown };

export type MergeCall = {
  node: unknown;
  args: MergeArgument[];
  /** Name of the enclosing function, e.g. `useButtonStyles_unstable`. */
  functionName: string | null;
  /** Source text of the assignment target, e.g. `state.root.className`. */
  target: string | null;
};

export type ClassNameUsage = {
  /** JSX element name, e.g. `Button` or `Menu.Item`. */
  component: string;
  /** Component slot that receives the class: `root` for `className`, `icon` for `icon={{ className }}`. */
  slot: string;
  candidates: SlotRef[];
  node: unknown;
};

export type FileModel = {
  filename: string;
  hooks: Map<string, StyleHook>;
  merges: MergeCall[];
  classNameUsages: ClassNameUsage[];
};

export type SourceLocation = { line: number; column: number };
