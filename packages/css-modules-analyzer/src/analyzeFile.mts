import { compareRules, type RuleConflict } from './compareRules.mjs';
import type { AtomicRule, ConditionTerm, FileModel, MergeArgument, MergeCall, SlotRef, StyleHook } from './types.mjs';

/**
 * How a codemod would lay out rules in a generated CSS Module:
 * - `slot`: one block per slot (`.root { …; &:hover { … } }`), slots ordered to satisfy merges;
 * - `bucket`: rules grouped by Griffel bucket (all base rules, then `:focus`, then `:hover`, …, then `@media`),
 *   slots ordered inside each group. Matches Griffel more closely, but a slot's rules are split across the file.
 */
export type OrderingStrategy = 'slot' | 'bucket';

export type FindingCode =
  | 'order-cycle'
  | 'possible-order-cycle'
  | 'insertion-order'
  | 'reset-value'
  | 'multiple-reset-classes'
  | 'incomplete-styles'
  | 'unresolved-argument';

export type Finding = {
  code: FindingCode;
  severity: 'error' | 'warning' | 'info';
  message: string;
  /** AST node to report on (a `mergeClasses()` call or a style hook). */
  node: unknown;
};

export type OverrideSurface = {
  /** Function that sets the class, e.g. `useButtonStyles_unstable`. */
  functionName: string;
  /** Slot that receives the external class name, e.g. `root` for `state.root.className`. */
  slot: string;
  /** Rules applied by the component before the external class name. */
  rules: AtomicRule[];
};

export type FileStats = {
  hooks: number;
  slots: number;
  merges: number;
  mergesFullyResolved: number;
  mergesWithExternalClassName: number;
  mergesWithUnknownArguments: number;
  conflictingPairs: number;
  /** Argument pairs skipped because both use computed access with different keys (`styles[size]`, `styles[shape]`). */
  uncertainPairs: number;
  /** Argument pairs skipped because their conditions exclude each other. */
  exclusivePairs: number;
  conflictsByReason: Record<string, number>;
};

export type FileAnalysis = {
  filename: string;
  findings: Finding[];
  stats: FileStats;
  surfaces: OverrideSurface[];
};

type Edge = {
  from: string;
  to: string;
  conflict: RuleConflict;
  merge: MergeCall;
  /** `false` when a side comes from computed access (`styles[size]`) and may never be that slot. */
  certain: boolean;
};

const MAX_EXPLAINED_EDGES = 4;

function nodeId(ref: SlotRef): string {
  return ref.hook + '.' + ref.slot;
}

function describeRule(rule: AtomicRule): string {
  const conditions = [
    rule.selector,
    rule.atRules.media && `@media ${rule.atRules.media}`,
    rule.atRules.supports && `@supports ${rule.atRules.supports}`,
    rule.atRules.container && `@container ${rule.atRules.container}`,
    rule.atRules.layer && `@layer ${rule.atRules.layer}`,
  ].filter(Boolean);

  const declaration = `${rule.property}: ${rule.value}`;

  return conditions.length > 0 ? `${declaration} (${conditions.join(' ')})` : declaration;
}

function getSlot(model: FileModel, ref: SlotRef) {
  return model.hooks.get(ref.hook)?.slots.get(ref.slot);
}

/** Tarjan's strongly connected components; returns components with more than one node. */
function findCycles(nodes: Set<string>, edges: Edge[]): string[][] {
  const adjacency = new Map<string, string[]>();

  for (const edge of edges) {
    adjacency.set(edge.from, [...(adjacency.get(edge.from) ?? []), edge.to]);
  }

  let index = 0;
  const indices = new Map<string, number>();
  const lowLinks = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const components: string[][] = [];

  function visit(node: string) {
    indices.set(node, index);
    lowLinks.set(node, index);
    index++;
    stack.push(node);
    onStack.add(node);

    for (const next of adjacency.get(node) ?? []) {
      if (!indices.has(next)) {
        visit(next);
        lowLinks.set(node, Math.min(lowLinks.get(node)!, lowLinks.get(next)!));
      } else if (onStack.has(next)) {
        lowLinks.set(node, Math.min(lowLinks.get(node)!, indices.get(next)!));
      }
    }

    if (lowLinks.get(node) === indices.get(node)) {
      const component: string[] = [];
      let current: string;

      do {
        current = stack.pop()!;
        onStack.delete(current);
        component.push(current);
      } while (current !== node);

      if (component.length > 1) {
        components.push(component.reverse());
      }
    }
  }

  for (const node of nodes) {
    if (!indices.has(node)) {
      visit(node);
    }
  }

  return components;
}

function termsExclude(a: ConditionTerm, b: ConditionTerm): boolean {
  if (a.expression !== b.expression) {
    return false;
  }

  const kinds = new Set([a.kind, b.kind]);

  if (kinds.has('truthy') && kinds.has('falsy')) {
    return true;
  }

  if (a.kind === 'equals' && b.kind === 'equals') {
    return a.value !== b.value;
  }

  if (kinds.has('equals') && kinds.has('not-equals')) {
    return a.value === b.value;
  }

  // `x === 'a'` with a truthy string literal can't hold together with `!x`
  if (kinds.has('equals') && kinds.has('falsy')) {
    const equals = a.kind === 'equals' ? a : b;

    return Boolean(equals.value);
  }

  return false;
}

/** `true` when two arguments can never apply together (`disabled && …` vs `!disabled && …`). */
function mutuallyExclusive(a: MergeArgument, b: MergeArgument): boolean {
  if (a.kind !== 'slots' || b.kind !== 'slots') {
    return false;
  }

  return (a.conditions ?? []).some(termA => (b.conditions ?? []).some(termB => termsExclude(termA, termB)));
}

function slotNameFromTarget(target: string | null): string {
  const match = target?.match(/\.(\w+)\.className$/);

  return match ? match[1] : 'root';
}

export function analyzeFile(model: FileModel, options: { ordering?: OrderingStrategy } = {}): FileAnalysis {
  const ordering = options.ordering ?? 'slot';
  const findings: Finding[] = [];
  const surfaces: OverrideSurface[] = [];
  const stats: FileStats = {
    hooks: model.hooks.size,
    slots: 0,
    merges: model.merges.length,
    mergesFullyResolved: 0,
    mergesWithExternalClassName: 0,
    mergesWithUnknownArguments: 0,
    conflictingPairs: 0,
    uncertainPairs: 0,
    exclusivePairs: 0,
    conflictsByReason: {},
  };

  // Ordering constraints: graph key → edges ("from" must be emitted before "to")
  const graphs = new Map<string, Edge[]>();
  const graphNodes = new Map<string, Set<string>>();

  function addEdge(graphKey: string, edge: Edge) {
    graphs.set(graphKey, [...(graphs.get(graphKey) ?? []), edge]);
    const nodes = graphNodes.get(graphKey) ?? new Set();
    nodes.add(edge.from);
    nodes.add(edge.to);
    graphNodes.set(graphKey, nodes);
  }

  const reportedIncomplete = new Set<StyleHook>();

  for (const hook of model.hooks.values()) {
    stats.slots += hook.slots.size;

    for (const [slotName, slot] of hook.slots) {
      for (const rule of slot.rules) {
        if (rule.reset) {
          findings.push({
            code: 'reset-value',
            severity: 'warning',
            message:
              `"${hook.name}.${slotName}" sets ${describeRule(rule)} to RESET. CSS Modules can't remove a ` +
              `declaration set by another class; replace RESET with an explicit value or split the slot.`,
            node: hook.node,
          });
        }
      }

      if (slot.incomplete && !reportedIncomplete.has(hook)) {
        reportedIncomplete.add(hook);
        findings.push({
          code: 'incomplete-styles',
          severity: 'info',
          message: `Styles of "${hook.name}" use values or spreads that can't be resolved statically, results may be incomplete.`,
          node: hook.node,
        });
      }
    }
  }

  const insertionOrderReported = new Set<string>();

  for (const merge of model.merges) {
    const slotArgs = merge.args.filter(arg => arg.kind === 'slots');
    // A slot passed several times: the last applied occurrence wins, which depends on conditions
    const occurrences = new Map<string, number>();

    for (const arg of slotArgs) {
      for (const ref of arg.candidates) {
        occurrences.set(nodeId(ref), (occurrences.get(nodeId(ref)) ?? 0) + 1);
      }
    }

    const external = merge.args.findIndex(arg => arg.kind === 'external');
    const unknown = merge.args.filter(arg => arg.kind === 'unknown');

    if (external !== -1) {
      stats.mergesWithExternalClassName++;
    }

    if (unknown.length > 0) {
      stats.mergesWithUnknownArguments++;

      for (const arg of unknown) {
        findings.push({
          code: 'unresolved-argument',
          severity: 'info',
          message: `mergeClasses() argument "${arg.source}" can't be resolved to Griffel styles of this file.`,
          node: arg.node,
        });
      }
    }

    if (external === -1 && unknown.length === 0) {
      stats.mergesFullyResolved++;
    }

    const resetArgs = slotArgs.filter(arg =>
      arg.candidates.some(ref => model.hooks.get(ref.hook)?.kind === 'makeResetStyles'),
    );

    if (resetArgs.length > 1) {
      findings.push({
        code: 'multiple-reset-classes',
        severity: 'error',
        message:
          'mergeClasses() receives more than one makeResetStyles() class, the result depends on insertion order.',
        node: merge.node,
      });
    }

    // Surface: what a parent's className competes with
    if (external !== -1 && merge.functionName) {
      const rules = new Set<AtomicRule>();

      merge.args.slice(0, external).forEach(arg => {
        if (arg.kind === 'slots') {
          for (const ref of arg.candidates) {
            getSlot(model, ref)?.rules.forEach(rule => rules.add(rule));
          }
        }
      });

      surfaces.push({ functionName: merge.functionName, slot: slotNameFromTarget(merge.target), rules: [...rules] });
    }

    for (let i = 0; i < slotArgs.length; i++) {
      for (let j = i + 1; j < slotArgs.length; j++) {
        const earlierKey = slotArgs[i].computedKey;
        const laterKey = slotArgs[j].computedKey;

        // `styles[appearance]` and `styles[size]` pick from different sets of slots, which can't be known
        // without types: comparing every candidate with every other one would report impossible combinations
        if (earlierKey && laterKey && earlierKey !== laterKey) {
          stats.uncertainPairs++;
          continue;
        }

        if (mutuallyExclusive(slotArgs[i], slotArgs[j])) {
          stats.exclusivePairs++;
          continue;
        }

        for (const earlierRef of slotArgs[i].candidates) {
          for (const laterRef of slotArgs[j].candidates) {
            const earlierId = nodeId(earlierRef);
            const laterId = nodeId(laterRef);

            if (earlierId === laterId) {
              continue;
            }

            const earlierRules = getSlot(model, earlierRef)?.rules ?? [];
            const laterRules = getSlot(model, laterRef)?.rules ?? [];

            for (const earlierRule of earlierRules) {
              for (const laterRule of laterRules) {
                const conflict = compareRules(earlierRule, laterRule);

                if (!conflict) {
                  continue;
                }

                stats.conflictingPairs++;
                stats.conflictsByReason[conflict.reason] = (stats.conflictsByReason[conflict.reason] ?? 0) + 1;

                if (conflict.reason === 'specificity') {
                  // The cascade picks the same winner in CSS Modules
                  continue;
                }

                if (conflict.winner === null) {
                  const reportKey = [earlierId, laterId, describeRule(earlierRule), describeRule(laterRule)].join();

                  if (!insertionOrderReported.has(reportKey)) {
                    insertionOrderReported.add(reportKey);
                    findings.push({
                      code: 'insertion-order',
                      severity: 'warning',
                      message:
                        `"${earlierId}" ${describeRule(earlierRule)} and "${laterId}" ${describeRule(laterRule)} ` +
                        'conflict and Griffel picks the winner by insertion order at runtime. A CSS Module will ' +
                        'make this deterministic, which may change what renders.',
                      node: merge.node,
                    });
                  }

                  continue;
                }

                const [from, to] = conflict.winner === 'later' ? [earlierId, laterId] : [laterId, earlierId];
                const certain =
                  !slotArgs[i].computedKey &&
                  !slotArgs[j].computedKey &&
                  occurrences.get(earlierId) === 1 &&
                  occurrences.get(laterId) === 1;

                if (ordering === 'slot') {
                  addEdge('*', { from, to, conflict, merge, certain });
                } else if (conflict.reason === 'same-key' || conflict.reason === 'shorthand-reset') {
                  // Bucket and priority ordering are reproduced by grouping rules; only same-bucket overrides need
                  // slots in the right order inside a group
                  addEdge(laterRule.bucket, { from, to, conflict, merge, certain });
                }
              }
            }
          }
        }
      }
    }
  }

  const explain = (edges: Edge[]): string => {
    const examples = new Map<string, Edge>();

    for (const edge of edges) {
      const exampleKey = edge.from + '→' + edge.to;

      if (!examples.has(exampleKey)) {
        examples.set(exampleKey, edge);
      }
    }

    const explained = [...examples.values()].slice(0, MAX_EXPLAINED_EDGES).map(edge => {
      const winnerRule = edge.conflict.winner === 'later' ? edge.conflict.later : edge.conflict.earlier;
      const loserRule = edge.conflict.winner === 'later' ? edge.conflict.earlier : edge.conflict.later;

      return (
        `"${edge.to}" must come after "${edge.from}": ${describeRule(winnerRule)} beats ` +
        `${describeRule(loserRule)} (${edge.conflict.reason})`
      );
    });

    const rest = examples.size - explained.length;

    return explained.join('; ') + (rest > 0 ? `; and ${rest} more` : '');
  };

  for (const [graphKey, edges] of graphs) {
    const certainEdges = edges.filter(edge => edge.certain);
    const certainCycles = findCycles(graphNodes.get(graphKey)!, certainEdges);
    const coveredNodes = new Set(certainCycles.flat());
    const bucketNote = ordering === 'bucket' ? ` (rules in bucket "${graphKey}")` : '';

    for (const cycle of certainCycles) {
      const members = new Set(cycle);
      const cycleEdges = certainEdges.filter(edge => members.has(edge.from) && members.has(edge.to));

      findings.push({
        code: 'order-cycle',
        severity: 'error',
        message:
          `No order of ${cycle.map(id => `"${id}"`).join(', ')} in a CSS Module${bucketNote} reproduces ` +
          `mergeClasses(): ${explain(cycleEdges)}.`,
        node: cycleEdges[0].merge.node,
      });
    }

    for (const cycle of findCycles(graphNodes.get(graphKey)!, edges)) {
      if (cycle.every(id => coveredNodes.has(id))) {
        continue;
      }

      const members = new Set(cycle);
      const cycleEdges = edges.filter(edge => members.has(edge.from) && members.has(edge.to));
      const computedKeys = new Set(
        cycleEdges
          .flatMap(edge => edge.merge.args)
          .flatMap(arg => (arg.kind === 'slots' && arg.computedKey ? [arg.computedKey] : [])),
      );
      const condition =
        computedKeys.size > 0
          ? `If computed access (${[...computedKeys].map(key => `[${key}]`).join(', ')}) can pick these slots`
          : 'If the conditions of repeated mergeClasses() arguments allow it';

      findings.push({
        code: 'possible-order-cycle',
        severity: 'warning',
        message:
          `${condition}, no order of ${cycle.map(id => `"${id}"`).join(', ')} in a CSS Module${bucketNote} reproduces ` +
          `mergeClasses(): ${explain(cycleEdges)}.`,
        node: cycleEdges[0].merge.node,
      });
    }
  }

  return { filename: model.filename, findings, stats, surfaces };
}
