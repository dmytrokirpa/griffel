import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseSync } from 'oxc-parser';
import { ResolverFactory } from 'oxc-resolver';
import { transformSync, type TransformResolver } from '@griffel/transform';

import { analyzeFile, type Finding, type OrderingStrategy, type OverrideSurface } from '../analyzeFile.mjs';
import { compareRules } from '../compareRules.mjs';
import { extractFromAst, DEFAULT_IMPORT_SOURCES, type AnyNode } from '../extractFromAst.mjs';
import { flattenStyles } from '../flattenStyles.mjs';
import type { AtomicRule, ClassNameUsage, FileModel, SlotStyles } from '../types.mjs';

export type AnalyzeProjectOptions = {
  /** Files or directories to analyze. */
  paths: string[];
  ordering?: OrderingStrategy;
  /** Evaluate styles with `@griffel/transform` (exact results, needs resolvable imports). @default true */
  evaluate?: boolean;
  importSources?: string[];
  /**
   * How to find the style hook of a JSX component, to compare a parent's `className` with the component's own
   * styles. `{Component}` is replaced by the JSX name. @default "use{Component}Styles_unstable" (Fluent UI)
   */
  componentHookPattern?: string;
  /** Paths matching this pattern are skipped. */
  exclude?: RegExp;
  onFile?: (filename: string, index: number, total: number) => void;
};

export type ReportedFinding = Omit<Finding, 'node'> & { file: string; line: number; column: number };

export type CrossComponentExample = {
  parentFile: string;
  line: number;
  component: string;
  parentRule: string;
  componentRule: string;
  griffelWinner: 'component' | 'parent' | 'insertion order';
  reason: string;
};

export type ProjectReport = {
  ordering: OrderingStrategy;
  files: number;
  filesWithStyles: number;
  hooks: number;
  slots: number;
  merges: {
    total: number;
    fullyResolved: number;
    withExternalClassName: number;
    withUnknownArguments: number;
  };
  conflictsByReason: Record<string, number>;
  evaluation: {
    attempted: number;
    succeeded: number;
    failed: { file: string; error: string }[];
  };
  findingsByCode: Record<string, number>;
  findings: ReportedFinding[];
  crossComponent: {
    /** `className={…}` on a component, resolved to Griffel styles of the parent file. */
    usages: number;
    /** Usages for which the component's own styles were found. */
    matched: number;
    /** Conflicting declarations between a parent's className and the component's styles. */
    conflicts: number;
    /** Conflicts where cascade layers (parent above component) pick a different winner than Griffel. */
    layerDivergent: number;
    /** Conflicts decided only by stylesheet order without layers (CSS Modules can't guarantee it across files). */
    orderDependent: number;
    byComponent: { component: string; usages: number; layerDivergent: number; orderDependent: number }[];
    examples: CrossComponentExample[];
  };
};

const SOURCE_EXTENSIONS = /\.(m|c)?(t|j)sx?$/;
const DEFAULT_EXCLUDE = /(^|\/)(node_modules|dist|lib|lib-commonjs|\.git|temp|coverage)\//;
const QUICK_FILTER = /makeStyles|makeResetStyles|mergeClasses/;

function collectFiles(paths: string[], exclude: RegExp): string[] {
  const files: string[] = [];

  function walk(entry: string) {
    const stat = fs.statSync(entry);

    if (stat.isDirectory()) {
      for (const child of fs.readdirSync(entry)) {
        const childPath = path.join(entry, child);

        if (!DEFAULT_EXCLUDE.test(childPath + '/') && !exclude.test(childPath)) {
          walk(childPath);
        }
      }
    } else if (SOURCE_EXTENSIONS.test(entry) && !entry.endsWith('.d.ts')) {
      files.push(entry);
    }
  }

  for (const entry of paths) {
    walk(path.resolve(entry));
  }

  return files.sort();
}

function createResolver(): TransformResolver {
  const options = {
    conditionNames: ['import', 'require'],
    mainFields: ['module', 'main'],
    extensions: ['.js', '.jsx', '.cjs', '.mjs', '.ts', '.tsx', '.json'],
  };
  const resolver = new ResolverFactory(options);

  return (id, { filename }) => {
    const resolved = resolver.sync(path.dirname(filename), id);

    if (resolved.error || !resolved.path) {
      throw new Error(resolved.error ?? `Failed to resolve "${id}"`);
    }

    return { path: resolved.path, builtin: !!resolved.builtin };
  };
}

function createLocator(sourceText: string) {
  const lineStarts = [0];

  for (let i = 0; i < sourceText.length; i++) {
    if (sourceText.charCodeAt(i) === 10) {
      lineStarts.push(i + 1);
    }
  }

  return (node: unknown): { line: number; column: number } => {
    const offset = (node as AnyNode | null)?.start ?? 0;
    let low = 0;
    let high = lineStarts.length - 1;

    while (low < high) {
      const mid = (low + high + 1) >> 1;

      if (lineStarts[mid] <= offset) {
        low = mid;
      } else {
        high = mid - 1;
      }
    }

    return { line: low + 1, column: offset - lineStarts[low] + 1 };
  };
}

function describeRule(rule: AtomicRule): string {
  const conditions = [rule.selector, rule.atRules.media && `@media ${rule.atRules.media}`].filter(Boolean).join(' ');

  return `${rule.property}: ${rule.value}${conditions ? ` (${conditions})` : ''}`;
}

/** Replaces AST-derived slots with slots computed from styles evaluated by `@griffel/transform`. */
function applyEvaluatedStyles(
  model: FileModel,
  sourceText: string,
  resolveModule: TransformResolver,
  importSources: string[],
): void {
  const result = transformSync(sourceText, {
    filename: model.filename,
    resolveModule,
    collectEvaluatedStyles: true,
    importsToTransform: importSources,
  });

  for (const evaluated of result.evaluatedStyles ?? []) {
    const hook = model.hooks.get(evaluated.declaratorId);

    if (!hook) {
      continue;
    }

    const slots = new Map<string, SlotStyles>();

    if (evaluated.functionKind === 'makeResetStyles') {
      slots.set('(reset)', flattenStyles(evaluated.styles, { reset: true }));
    } else if (evaluated.functionKind === 'makeStyles') {
      for (const [slotName, styles] of Object.entries(evaluated.styles as Record<string, unknown>)) {
        slots.set(slotName, flattenStyles(styles));
      }
    }

    hook.slots = slots;
    hook.evaluated = true;
  }
}

export function analyzeProject(options: AnalyzeProjectOptions): ProjectReport {
  const ordering = options.ordering ?? 'slot';
  const evaluate = options.evaluate ?? true;
  const importSources = options.importSources ?? DEFAULT_IMPORT_SOURCES;
  const componentHookPattern = options.componentHookPattern ?? 'use{Component}Styles_unstable';
  const files = collectFiles(options.paths, options.exclude ?? /$^/);
  const resolveModule = createResolver();

  const report: ProjectReport = {
    ordering,
    files: files.length,
    filesWithStyles: 0,
    hooks: 0,
    slots: 0,
    merges: { total: 0, fullyResolved: 0, withExternalClassName: 0, withUnknownArguments: 0 },
    conflictsByReason: {},
    evaluation: { attempted: 0, succeeded: 0, failed: [] },
    findingsByCode: {},
    findings: [],
    crossComponent: {
      usages: 0,
      matched: 0,
      conflicts: 0,
      layerDivergent: 0,
      orderDependent: 0,
      byComponent: [],
      examples: [],
    },
  };

  const surfaces = new Map<string, OverrideSurface[]>();
  const usages: { file: string; usage: ClassNameUsage; rules: AtomicRule[]; line: number }[] = [];

  files.forEach((filename, index) => {
    options.onFile?.(filename, index, files.length);

    const sourceText = fs.readFileSync(filename, 'utf8');

    if (!QUICK_FILTER.test(sourceText)) {
      return;
    }

    const parsed = parseSync(filename, sourceText);

    if (parsed.errors.length > 0) {
      return;
    }

    const model = extractFromAst(parsed.program as unknown as AnyNode, { filename, sourceText, importSources });

    if (model.hooks.size === 0 && model.merges.length === 0) {
      return;
    }

    report.filesWithStyles++;

    if (evaluate && model.hooks.size > 0) {
      report.evaluation.attempted++;

      try {
        applyEvaluatedStyles(model, sourceText, resolveModule, importSources);
        report.evaluation.succeeded++;
      } catch (error) {
        report.evaluation.failed.push({
          file: filename,
          error: String((error as Error)?.message ?? error).split('\n')[0],
        });
      }
    }

    const analysis = analyzeFile(model, { ordering });
    const locate = createLocator(sourceText);

    report.hooks += analysis.stats.hooks;
    report.slots += analysis.stats.slots;
    report.merges.total += analysis.stats.merges;
    report.merges.fullyResolved += analysis.stats.mergesFullyResolved;
    report.merges.withExternalClassName += analysis.stats.mergesWithExternalClassName;
    report.merges.withUnknownArguments += analysis.stats.mergesWithUnknownArguments;

    for (const [reason, count] of Object.entries(analysis.stats.conflictsByReason)) {
      report.conflictsByReason[reason] = (report.conflictsByReason[reason] ?? 0) + count;
    }

    for (const finding of analysis.findings) {
      const { node, ...rest } = finding;
      report.findingsByCode[finding.code] = (report.findingsByCode[finding.code] ?? 0) + 1;
      report.findings.push({ ...rest, file: filename, ...locate(node) });
    }

    for (const surface of analysis.surfaces) {
      surfaces.set(surface.functionName, [...(surfaces.get(surface.functionName) ?? []), surface]);
    }

    for (const usage of model.classNameUsages) {
      const rules = usage.candidates.flatMap(ref => model.hooks.get(ref.hook)?.slots.get(ref.slot)?.rules ?? []);
      usages.push({ file: filename, usage, rules, line: locate(usage.node).line });
    }
  });

  // ---
  // Cross-component: a parent's className against the component's own styles

  const byComponent = new Map<string, { usages: number; layerDivergent: number; orderDependent: number }>();

  for (const { file, usage, rules, line } of usages) {
    report.crossComponent.usages++;

    const componentName = usage.component.split('.').pop()!;
    const hookName = componentHookPattern.replace('{Component}', componentName);
    const componentSurfaces = (surfaces.get(hookName) ?? []).filter(surface => surface.slot === 'root');

    if (componentSurfaces.length === 0) {
      continue;
    }

    report.crossComponent.matched++;

    const stats = byComponent.get(usage.component) ?? { usages: 0, layerDivergent: 0, orderDependent: 0 };
    stats.usages++;

    const componentRules = componentSurfaces.flatMap(surface => surface.rules);

    for (const componentRule of componentRules) {
      for (const parentRule of rules) {
        const conflict = compareRules(componentRule, parentRule);

        if (!conflict) {
          continue;
        }

        report.crossComponent.conflicts++;

        const layerDivergent = conflict.winner !== 'later';
        const orderDependent = conflict.reason !== 'specificity';

        if (layerDivergent) {
          report.crossComponent.layerDivergent++;
          stats.layerDivergent++;

          if (report.crossComponent.examples.length < 200) {
            report.crossComponent.examples.push({
              parentFile: file,
              line,
              component: usage.component,
              parentRule: describeRule(parentRule),
              componentRule: describeRule(componentRule),
              griffelWinner: conflict.winner === 'earlier' ? 'component' : 'insertion order',
              reason: conflict.reason,
            });
          }
        }

        if (orderDependent) {
          report.crossComponent.orderDependent++;
          stats.orderDependent++;
        }
      }
    }

    byComponent.set(usage.component, stats);
  }

  report.crossComponent.byComponent = [...byComponent.entries()]
    .map(([component, stats]) => ({ component, ...stats }))
    .sort((a, b) => b.layerDivergent - a.layerDivergent || b.usages - a.usages);

  return report;
}
