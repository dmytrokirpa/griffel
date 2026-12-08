# @griffel/css-modules-analyzer

Finds what would change if Griffel styles were migrated to CSS Modules, before any code is migrated.

> **Experimental**: the API and the report format may change.

## Why

In Griffel, `mergeClasses()` decides which declaration wins: for each property the last argument wins, and rules
are inserted in a fixed order (base rules, then `:link`, `:visited`, `:focus-within`, `:focus`,
`:focus-visible`, `:hover`, `:active`, then at-rules and `@media`). In a CSS Module, the cascade decides: specificity
first, then the order of rules in the file. Most merges keep their result once rules are in the right order; some
can't, and a parent's `className` override can behave differently once components live in separate stylesheets or
cascade layers.

## CLI

```bash
npx griffel-css-modules-analyzer packages/ --json report.json
```

| Option                         | Description                                                                    |
| ------------------------------ | ------------------------------------------------------------------------------ |
| `--ordering <slot\|bucket>`    | How generated CSS Modules lay out rules (default `slot`, see below)            |
| `--no-evaluate`                | Only use the AST; by default styles are evaluated with `@griffel/transform`    |
| `--import-source <name>`       | Package exporting Griffel APIs (repeatable)                                    |
| `--component-hook-pattern <p>` | Style hook of a component, default `use{Component}Styles_unstable` (Fluent UI) |
| `--exclude <regex>`            | Skip matching paths                                                            |
| `--json <file>`                | Write the full report as JSON                                                  |
| `--max-findings <n>`           | Findings listed in the text report (default 50)                                |
| `--fail-on-error`              | Exit with code 1 when errors are found (for CI)                                |

Styles are evaluated with `@griffel/transform` when their imports can be resolved (build workspace packages
first); otherwise the analyzer falls back to the AST, where spreads of imported objects and computed keys are
unknown.

### Ordering strategies

- `slot`: one block per slot (`.root { color: red; &:hover { … } }`), slots ordered to satisfy merges. This is
  how people write CSS Modules.
- `bucket`: rules grouped like Griffel's buckets, slots ordered inside each group. Reproduces more merges, at the
  cost of splitting a slot's rules across the file.

Run both to see how many problems the choice of layout solves.

### Report

- **mergeClasses() calls**: how many are fully resolved in their file, take a `className` from a parent, or have
  arguments the analyzer can't resolve.
- **Conflicting declarations by reason**: for each pair of conflicting declarations in a merge, what decides the
  winner in Griffel (`same-key`, `shorthand-reset`, `specificity`, `bucket`, `priority`, `insertion-order`).
  `specificity` conflicts keep their result in CSS Modules; the others depend on rule order.
- **Findings** (the same as the `@griffel/css-modules-compat` ESLint rule): `order-cycle`, `possible-order-cycle`
  (depends on which slots a computed `styles[key]` can pick), `insertion-order`,
  `reset-value`, `multiple-reset-classes`, `incomplete-styles`, `unresolved-argument`.
- **Cross-component overrides**: a parent passing `className={styles.x}` to a component is compared with the
  component's own styles (found through `--component-hook-pattern`, from the `mergeClasses()` call that takes
  `state.root.className`):
  - _different winner with cascade layers_: Griffel lets the component win (e.g. its `:hover` or `@media` rule)
    but a layer order that puts parents above components would let the parent win;
  - _decided only by stylesheet order_: same specificity, so without layers the result depends on the order in
    which the bundler loads two CSS files.

## API

```js
import { extractFromAst, analyzeFile } from '@griffel/css-modules-analyzer';
import { analyzeProject, formatReport } from '@griffel/css-modules-analyzer/node';
```

`extractFromAst()` accepts any ESTree AST (`oxc-parser`, `@typescript-eslint/parser`). The ESLint rule
`@griffel/css-modules-compat` is built on `analyzeFile()`.

## Limitations

- Computed slot access (`styles[state.size]`) can mean any slot not used by name elsewhere in the file; pairs of
  computed accesses with different keys (`styles[size]` and `styles[shape]`) are skipped.
- Cross-component analysis only covers `className` on the root slot of components found by the hook pattern;
  slot props (`icon={{ className }}`) are not followed.
- Selectors are compared by the element they style and by specificity, with an approximate parser.
