import { RESET, shorthands } from '@griffel/core';

import { flattenStyles, INCOMPLETE, UnknownValue } from './flattenStyles.mjs';
import type {
  ClassNameUsage,
  ConditionTerm,
  FileModel,
  MergeArgument,
  MergeCall,
  SlotRef,
  StyleHook,
} from './types.mjs';

/**
 * Minimal ESTree node shape, compatible with both `@typescript-eslint` (TSESTree) and `oxc-parser` ASTs.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyNode = any;

export type ExtractOptions = {
  filename: string;
  sourceText: string;
  /** Packages that export Griffel APIs. */
  importSources?: string[];
};

export const DEFAULT_IMPORT_SOURCES = ['@griffel/react', '@griffel/core', '@fluentui/react-components'];

const SKIPPED_KEYS = new Set(['parent', 'loc', 'range', 'start', 'end', 'tokens', 'comments', 'typeAnnotation']);
const FUNCTION_TYPES = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);
const WRAPPER_TYPES = new Set([
  'TSAsExpression',
  'TSNonNullExpression',
  'TSSatisfiesExpression',
  'TSTypeAssertion',
  'ParenthesizedExpression',
]);

type Binding = { kind: 'hook-result'; hook: string } | { kind: 'slot'; ref: SlotRef };

function isNode(value: unknown): value is AnyNode {
  return typeof value === 'object' && value !== null && typeof (value as { type?: unknown }).type === 'string';
}

function unwrap(node: AnyNode): AnyNode {
  let current = node;

  while (WRAPPER_TYPES.has(current.type)) {
    current = current.expression;
  }

  return current;
}

export function extractFromAst(program: AnyNode, options: ExtractOptions): FileModel {
  const { filename, sourceText } = options;
  const importSources = new Set(options.importSources ?? DEFAULT_IMPORT_SOURCES);

  const getText = (node: AnyNode): string => {
    const [start, end] = node.range ?? [node.start, node.end];

    return sourceText.slice(start, end);
  };

  // local name → imported name
  const griffelImports = new Map<string, string>();
  const topLevelObjects = new Map<string, AnyNode>();
  const hooks = new Map<string, StyleHook>();
  const merges: MergeCall[] = [];
  const classNameUsages: ClassNameUsage[] = [];

  const isImported = (node: AnyNode | undefined, name: string): boolean =>
    !!node && node.type === 'Identifier' && griffelImports.get(node.name) === name;

  // ---
  // Pass 1: imports, top-level objects and style hooks

  const topLevelDeclarators: AnyNode[] = [];

  for (const statement of program.body as AnyNode[]) {
    if (statement.type === 'ImportDeclaration' && importSources.has(statement.source.value)) {
      for (const specifier of statement.specifiers as AnyNode[]) {
        if (specifier.type === 'ImportSpecifier') {
          const imported =
            specifier.imported.type === 'Identifier' ? specifier.imported.name : specifier.imported.value;
          griffelImports.set(specifier.local.name, imported);
        }
      }
    }

    const declaration =
      statement.type === 'ExportNamedDeclaration' && statement.declaration ? statement.declaration : statement;

    if (declaration.type === 'VariableDeclaration') {
      topLevelDeclarators.push(...declaration.declarations);
    }
  }

  for (const declarator of topLevelDeclarators) {
    if (declarator.id.type !== 'Identifier' || !declarator.init) {
      continue;
    }

    const init = unwrap(declarator.init);

    if (init.type === 'ObjectExpression') {
      topLevelObjects.set(declarator.id.name, init);
    }
  }

  function evaluateValue(node: AnyNode, depth: number): unknown {
    const value = unwrap(node);

    switch (value.type) {
      case 'Literal':
        return value.value;
      case 'StringLiteral':
      case 'NumericLiteral':
        return value.value;
      case 'TemplateLiteral':
        return value.expressions.length === 0 ? value.quasis[0].value.cooked : new UnknownValue(getText(value));
      case 'UnaryExpression':
        if (value.operator === '-' && unwrap(value.argument).type === 'Literal') {
          return -unwrap(value.argument).value;
        }
        return new UnknownValue(getText(value));
      case 'ObjectExpression':
        return evaluateObject(value, depth + 1);
      case 'ArrayExpression':
        return value.elements.map((element: AnyNode | null) =>
          element ? evaluateValue(element, depth) : new UnknownValue('<hole>'),
        );
      case 'Identifier':
        if (value.name === 'undefined') {
          return undefined;
        }
        if (isImported(value, 'RESET')) {
          return RESET;
        }
        if (topLevelObjects.has(value.name) && depth < 10) {
          return evaluateObject(topLevelObjects.get(value.name)!, depth + 1);
        }
        return new UnknownValue(getText(value));
      default:
        return new UnknownValue(getText(value));
    }
  }

  function evaluateShorthandCall(call: AnyNode): Record<string, unknown> | null {
    const callee = unwrap(call.callee);

    if (callee.type !== 'MemberExpression' || callee.computed || !isImported(callee.object, 'shorthands')) {
      return null;
    }

    const shorthand = (shorthands as Record<string, (...args: unknown[]) => Record<string, unknown>>)[
      callee.property.name
    ];

    if (!shorthand) {
      return null;
    }

    const placeholders = new Map<string, string>();
    const args = (call.arguments as AnyNode[]).map((arg, index) => {
      const value = evaluateValue(arg, 0);

      if (value instanceof UnknownValue || typeof value === 'object') {
        const placeholder = `__griffel_unknown_${index}__`;
        placeholders.set(placeholder, getText(arg));

        return placeholder;
      }

      return value;
    });

    try {
      const result = shorthand(...args);

      return Object.fromEntries(
        Object.entries(result).map(([property, value]) => {
          const text = String(value);

          return [property, text.includes('__griffel_unknown_') ? new UnknownValue(getText(call)) : value];
        }),
      );
    } catch {
      return null;
    }
  }

  function evaluateObject(node: AnyNode, depth: number): Record<string | symbol, unknown> {
    const result: Record<string | symbol, unknown> = {};

    for (const property of node.properties as AnyNode[]) {
      if (property.type === 'SpreadElement') {
        const argument = unwrap(property.argument);
        let spread: unknown = null;

        if (argument.type === 'CallExpression') {
          spread = evaluateShorthandCall(argument);
        } else if (argument.type === 'Identifier' && topLevelObjects.has(argument.name) && depth < 10) {
          spread = evaluateObject(topLevelObjects.get(argument.name)!, depth + 1);
        }

        if (spread && typeof spread === 'object') {
          Object.assign(result, spread);

          if ((spread as Record<symbol, unknown>)[INCOMPLETE]) {
            result[INCOMPLETE] = true;
          }
        } else {
          result[INCOMPLETE] = true;
        }

        continue;
      }

      let key: string | null = null;

      if (!property.computed && property.key.type === 'Identifier') {
        key = property.key.name;
      } else if (property.key.type === 'Literal' || property.key.type === 'StringLiteral') {
        key = String(property.key.value);
      } else if (property.key.type === 'TemplateLiteral' && property.key.expressions.length === 0) {
        key = property.key.quasis[0].value.cooked;
      }

      if (key === null) {
        result[INCOMPLETE] = true;
        continue;
      }

      const value = evaluateValue(property.value, depth);

      if (value && typeof value === 'object' && (value as Record<symbol, unknown>)[INCOMPLETE]) {
        result[INCOMPLETE] = true;
      }

      result[key] = value;
    }

    return result;
  }

  for (const declarator of topLevelDeclarators) {
    if (declarator.id.type !== 'Identifier' || !declarator.init) {
      continue;
    }

    const init = unwrap(declarator.init);

    if (init.type !== 'CallExpression' || init.arguments.length !== 1) {
      continue;
    }

    const kind = isImported(init.callee, 'makeStyles')
      ? 'makeStyles'
      : isImported(init.callee, 'makeResetStyles')
        ? 'makeResetStyles'
        : null;

    if (!kind) {
      continue;
    }

    const argument = unwrap(init.arguments[0]);
    const slots = new Map();

    if (kind === 'makeResetStyles') {
      slots.set('(reset)', flattenStyles(evaluateValue(argument, 0), { reset: true }));
    } else if (argument.type === 'ObjectExpression') {
      const stylesBySlot = evaluateObject(argument, 0);

      for (const slotName of Object.keys(stylesBySlot)) {
        const slot = flattenStyles(stylesBySlot[slotName]);

        if (stylesBySlot[INCOMPLETE]) {
          slot.incomplete = true;
        }

        slots.set(slotName, slot);
      }
    }

    hooks.set(declarator.id.name, { name: declarator.id.name, kind, slots, node: init, evaluated: false });
  }

  // ---
  // Pass 2: bindings, mergeClasses() calls and className props, with lexical scopes

  const scopes: Map<string, Binding>[] = [new Map()];
  const functionNames: (string | null)[] = [];
  const nestedMerges = new Set<AnyNode>();
  // hook → slots referenced by name (`styles.disabled`), used to narrow computed access (`styles[size]`)
  const explicitSlots = new Map<string, Set<string>>();

  const lookup = (name: string): Binding | undefined => {
    for (let i = scopes.length - 1; i >= 0; i--) {
      if (scopes[i].has(name)) {
        return scopes[i].get(name);
      }
    }

    return undefined;
  };

  const getHookCall = (node: AnyNode): StyleHook | undefined => {
    const call = unwrap(node);

    if (call.type === 'CallExpression' && call.callee.type === 'Identifier' && !lookup(call.callee.name)) {
      return hooks.get(call.callee.name);
    }

    return undefined;
  };

  const allSlots = (hook: StyleHook): SlotRef[] => [...hook.slots.keys()].map(slot => ({ hook: hook.name, slot }));

  const isMergeCall = (node: AnyNode): boolean =>
    node.type === 'CallExpression' && isImported(node.callee, 'mergeClasses');

  function resolveHookMember(node: AnyNode): { refs: SlotRef[]; computedKey?: string } | null {
    let hook: StyleHook | undefined;
    const object = unwrap(node.object);

    if (object.type === 'Identifier') {
      const binding = lookup(object.name);

      if (binding?.kind === 'hook-result') {
        hook = hooks.get(binding.hook);
      }
    } else {
      hook = getHookCall(object);
    }

    if (!hook || hook.kind !== 'makeStyles') {
      return null;
    }

    const property = unwrap(node.property);
    const slot =
      !node.computed && property.type === 'Identifier'
        ? property.name
        : property.type === 'Literal' && typeof property.value === 'string'
          ? property.value
          : null;

    if (slot !== null) {
      explicitSlots.set(hook.name, (explicitSlots.get(hook.name) ?? new Set()).add(slot));

      return { refs: [{ hook: hook.name, slot }] };
    }

    // styles[size]: any slot can be used, narrowed after the whole file is visited
    return { refs: allSlots(hook), computedKey: getText(property) };
  }

  function getConditionTerms(node: AnyNode, negate = false): ConditionTerm[] {
    const condition = unwrap(node);

    if (!negate && condition.type === 'LogicalExpression' && condition.operator === '&&') {
      return [...getConditionTerms(condition.left), ...getConditionTerms(condition.right)];
    }

    if (condition.type === 'UnaryExpression' && condition.operator === '!') {
      return getConditionTerms(condition.argument, !negate);
    }

    if (condition.type === 'BinaryExpression' && ['===', '==', '!==', '!='].includes(condition.operator)) {
      const [literal, other] =
        unwrap(condition.right).type === 'Literal'
          ? [unwrap(condition.right), condition.left]
          : unwrap(condition.left).type === 'Literal'
            ? [unwrap(condition.left), condition.right]
            : [null, null];

      if (literal) {
        const equals = condition.operator.startsWith('=') !== negate;

        return [{ expression: getText(unwrap(other)), kind: equals ? 'equals' : 'not-equals', value: literal.value }];
      }
    }

    return [{ expression: getText(condition), kind: negate ? 'falsy' : 'truthy' }];
  }

  function withConditions(args: MergeArgument[], terms: ConditionTerm[]): MergeArgument[] {
    for (const arg of args) {
      if (arg.kind === 'slots') {
        arg.conditions = [...terms, ...(arg.conditions ?? [])];
      }
    }

    return args;
  }

  function resolveArgument(node: AnyNode, conditional = false): MergeArgument[] {
    const arg = unwrap(node);
    const source = getText(arg);

    switch (arg.type) {
      case 'Literal':
        return typeof arg.value === 'string' && arg.value !== '' ? [{ kind: 'static', source, node: arg }] : [];
      case 'TemplateLiteral':
        return [{ kind: 'static', source, node: arg }];
      case 'LogicalExpression':
        if (arg.operator === '&&') {
          return withConditions(resolveArgument(arg.right, true), getConditionTerms(arg.left));
        }
        return [...resolveArgument(arg.left, true), ...resolveArgument(arg.right, true)];
      case 'ConditionalExpression': {
        const branches = [
          ...withConditions(resolveArgument(arg.consequent, true), getConditionTerms(arg.test)),
          ...withConditions(resolveArgument(arg.alternate, true), getConditionTerms(arg.test, true)),
        ];
        const slotBranches = branches.filter(branch => branch.kind === 'slots');

        if (slotBranches.length === branches.length && slotBranches.length > 0) {
          // Only one branch applies: a single argument with several candidates
          // Conditions differ per branch, the merged argument keeps none
          return [
            {
              kind: 'slots',
              candidates: slotBranches.flatMap(branch => (branch.kind === 'slots' ? branch.candidates : [])),
              conditional: true,
              node: arg,
            },
          ];
        }

        return branches;
      }
      case 'CallExpression': {
        if (isMergeCall(arg)) {
          nestedMerges.add(arg);

          return (arg.arguments as AnyNode[]).flatMap(nested => resolveArgument(nested, conditional));
        }

        const hook = getHookCall(arg);

        if (hook?.kind === 'makeResetStyles') {
          return [{ kind: 'slots', candidates: allSlots(hook), conditional, node: arg }];
        }

        return [{ kind: 'unknown', source, node: arg }];
      }
      case 'MemberExpression': {
        const member = resolveHookMember(arg);

        if (member) {
          return [{ kind: 'slots', candidates: member.refs, conditional, node: arg, computedKey: member.computedKey }];
        }

        if (/\.className$/.test(source)) {
          return [{ kind: 'external', source, node: arg }];
        }

        const object = unwrap(arg.object);

        if (object.type === 'Identifier' && /ClassNames?$/.test(object.name)) {
          return [{ kind: 'static', source, node: arg }];
        }

        return [{ kind: 'unknown', source, node: arg }];
      }
      case 'Identifier': {
        if (arg.name === 'undefined') {
          return [];
        }

        const binding = lookup(arg.name);

        if (binding?.kind === 'slot') {
          return [{ kind: 'slots', candidates: [binding.ref], conditional, node: arg }];
        }

        if (/className$/i.test(arg.name)) {
          return [{ kind: 'external', source, node: arg }];
        }

        return [{ kind: 'unknown', source, node: arg }];
      }
      default:
        return [{ kind: 'unknown', source, node: arg }];
    }
  }

  function recordDeclarator(node: AnyNode) {
    if (!node.init) {
      return;
    }

    const hook = getHookCall(node.init);

    if (!hook) {
      return;
    }

    if (node.id.type === 'Identifier') {
      if (hook.kind === 'makeResetStyles') {
        scopes[scopes.length - 1].set(node.id.name, { kind: 'slot', ref: { hook: hook.name, slot: '(reset)' } });
      } else {
        scopes[scopes.length - 1].set(node.id.name, { kind: 'hook-result', hook: hook.name });
      }
    } else if (node.id.type === 'ObjectPattern' && hook.kind === 'makeStyles') {
      for (const property of node.id.properties as AnyNode[]) {
        if (
          property.type === 'Property' &&
          property.key.type === 'Identifier' &&
          property.value.type === 'Identifier'
        ) {
          scopes[scopes.length - 1].set(property.value.name, {
            kind: 'slot',
            ref: { hook: hook.name, slot: property.key.name },
          });
        }
      }
    }
  }

  function getFunctionName(node: AnyNode, parent: AnyNode | null): string | null {
    if (node.id?.type === 'Identifier') {
      return node.id.name;
    }

    if (parent?.type === 'VariableDeclarator' && parent.id.type === 'Identifier') {
      return parent.id.name;
    }

    return functionNames[functionNames.length - 1] ?? null;
  }

  function getJSXName(node: AnyNode): string | null {
    if (node.type === 'JSXIdentifier') {
      return /^[A-Z]/.test(node.name) ? node.name : null;
    }

    if (node.type === 'JSXMemberExpression') {
      const object = getJSXName(node.object);

      return object ? `${object}.${node.property.name}` : null;
    }

    return null;
  }

  const pendingUsages: { component: string; slot: string; args: MergeArgument[]; node: AnyNode }[] = [];

  function visit(node: AnyNode, parent: AnyNode | null) {
    const isFunction = FUNCTION_TYPES.has(node.type);
    const isScope = isFunction || node.type === 'BlockStatement';

    if (isFunction) {
      functionNames.push(getFunctionName(node, parent));
    }

    if (isScope) {
      scopes.push(new Map());
    }

    if (node.type === 'VariableDeclarator') {
      recordDeclarator(node);
    }

    if (isMergeCall(node) && !nestedMerges.has(node)) {
      let target: string | null = null;

      if (parent?.type === 'AssignmentExpression' && parent.right === node) {
        target = getText(parent.left);
      } else if (parent?.type === 'VariableDeclarator' && parent.id.type === 'Identifier') {
        target = parent.id.name;
      }

      merges.push({
        node,
        args: (node.arguments as AnyNode[]).flatMap(arg => resolveArgument(arg)),
        functionName: functionNames[functionNames.length - 1] ?? null,
        target,
      });
    }

    if (node.type === 'JSXOpeningElement') {
      const component = getJSXName(node.name);

      if (component) {
        for (const attribute of node.attributes as AnyNode[]) {
          if (attribute.type !== 'JSXAttribute' || attribute.value?.type !== 'JSXExpressionContainer') {
            continue;
          }

          const attributeName = attribute.name.type === 'JSXIdentifier' ? attribute.name.name : null;
          const value = unwrap(attribute.value.expression);
          let slot: string | null = null;
          let expression: AnyNode | null = null;

          if (attributeName === 'className') {
            // <Button className={…} />
            slot = 'root';
            expression = value;
          } else if (attributeName && value.type === 'ObjectExpression') {
            // Fluent slot props: <Button icon={{ className: … }} />
            const classNameProperty = (value.properties as AnyNode[]).find(
              property =>
                property.type === 'Property' &&
                !property.computed &&
                property.key.type === 'Identifier' &&
                property.key.name === 'className',
            );

            if (classNameProperty) {
              slot = attributeName;
              expression = unwrap(classNameProperty.value);
            }
          }

          if (slot === null || expression === null) {
            continue;
          }

          const args = resolveArgument(expression);

          // A mergeClasses() call in className is visited (and recorded) as a merge of its own
          nestedMerges.delete(expression);

          if (args.some(arg => arg.kind === 'slots')) {
            pendingUsages.push({ component, slot, args, node: attribute });
          }
        }
      }
    }

    for (const key of Object.keys(node)) {
      if (SKIPPED_KEYS.has(key)) {
        continue;
      }

      const child = node[key];

      if (Array.isArray(child)) {
        for (const item of child) {
          if (isNode(item)) {
            visit(item, node);
          }
        }
      } else if (isNode(child)) {
        visit(child, node);
      }
    }

    if (isScope) {
      scopes.pop();
    }

    if (isFunction) {
      functionNames.pop();
    }
  }

  visit(program, null);

  // Computed access (`styles[state.size]`) rarely targets slots that are also used by name (`styles.disabled`)
  const narrow = (arg: MergeArgument) => {
    if (arg.kind !== 'slots' || !arg.computedKey) {
      return arg;
    }

    const narrowed = arg.candidates.filter(ref => !explicitSlots.get(ref.hook)?.has(ref.slot));

    if (narrowed.length > 0) {
      arg.candidates = narrowed;
    }

    return arg;
  };

  for (const merge of merges) {
    merge.args.forEach(narrow);
  }

  for (const usage of pendingUsages) {
    classNameUsages.push({
      component: usage.component,
      slot: usage.slot,
      candidates: usage.args.map(narrow).flatMap(arg => (arg.kind === 'slots' ? arg.candidates : [])),
      node: usage.node,
    });
  }

  return { filename, hooks, merges, classNameUsages };
}
