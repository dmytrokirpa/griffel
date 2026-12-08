# Report styles that change behavior when migrated to CSS Modules (`@griffel/css-modules-compat`)

`mergeClasses()` decides which declaration wins: for each property the last argument wins, and Griffel inserts
rules in a fixed order (base rules, then `:focus`, `:hover`, …, then `@media`). A CSS Module has none of that:
the cascade picks the winner by specificity, then by the order of rules in the file.

This rule finds `mergeClasses()` calls in a file that no order of rules in a generated CSS Module can reproduce,
and other styles that have no CSS Modules equivalent. Fix them while the code still uses Griffel, so a later
migration doesn't change what renders.

The rule only sees one file. For a whole project, including `className` overrides passed from parents to
components, use the `griffel-css-modules-analyzer` CLI from `@griffel/css-modules-analyzer`.

## Reported problems

- **`order-cycle`**: two slots must come in opposite orders. For example `mergeClasses(styles.a, styles.b)` in
  one place and `mergeClasses(styles.b, styles.a)` in another, both setting `color`. Or a slot with an `@media`
  override merged before a slot setting the same property, while another property needs the opposite order.
- **`possible-order-cycle`**: the same, but only if computed slot access (`styles[state.size]`) can pick the slots
  involved. The rule can't know which slots a computed key reaches; check the types of the key.
- **`insertion-order`**: Griffel itself picks the winner by insertion order at runtime (e.g. two different
  `@media` queries setting the same property). A CSS Module makes it deterministic, which may change rendering.
- **`reset-value`**: `RESET` removes a declaration set by an earlier class; CSS Modules can't do that.
- **`multiple-reset-classes`**: several `makeResetStyles()` classes in one `mergeClasses()` call.

With `reportUnresolved: true`, it also reports styles and `mergeClasses()` arguments it can't resolve statically
(spreads of imported objects, calls). Those are skipped otherwise.

Examples of **incorrect** code for this rule:

```js
import { makeStyles, mergeClasses } from '@griffel/react';

const useStyles = makeStyles({
  root: { color: 'red', '@media (forced-colors: active)': { color: 'CanvasText' } },
  primary: { color: 'blue' },
});

function Component() {
  const styles = useStyles();

  // Griffel: "blue" by default, "CanvasText" in forced colors (@media rules are inserted last).
  // A CSS Module with ".root { color: red; @media … { color: CanvasText } } .primary { color: blue }" always
  // renders "blue"; with ".primary" first it always renders "red" outside forced colors.
  return <div className={mergeClasses(styles.root, styles.primary)} />;
}
```

## Options

- `ordering` (`"slot"` by default): how the generated CSS Module lays out rules.
  - `"slot"`: one block per slot (`.root { color: red; &:hover { … } }`), the natural way to write CSS Modules.
  - `"bucket"`: rules grouped like Griffel's buckets (all base rules, then `:hover`, …, then `@media`). It
    reproduces more merges, but a slot's rules are split across the file.
- `importSources`: packages that export Griffel APIs (default: `@griffel/react`, `@griffel/core`,
  `@fluentui/react-components`).
- `reportUnresolved` (`false` by default).

## Configuration

The rule is not part of `recommended`; use the `css-modules-migration` config or enable it directly:

```js
import griffel from '@griffel/eslint-plugin';

export default [griffel.configs['css-modules-migration']];
```
