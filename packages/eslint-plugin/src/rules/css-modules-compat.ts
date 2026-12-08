import { ESLintUtils, type TSESTree } from '@typescript-eslint/utils';
import { analyzeFile, extractFromAst, DEFAULT_IMPORT_SOURCES, type FindingCode } from '@griffel/css-modules-analyzer';

import { getDocsUrl } from '../utils/getDocsUrl.js';

export const RULE_NAME = 'css-modules-compat';

type Options = [
  {
    /** How a codemod lays out rules in generated CSS Modules, see the rule docs. */
    ordering?: 'slot' | 'bucket';
    /** Packages that export Griffel APIs. */
    importSources?: string[];
    /** Also report styles and arguments that can't be resolved statically. */
    reportUnresolved?: boolean;
  },
];

const MESSAGE_IDS: Record<FindingCode, string> = {
  'order-cycle': 'orderCycle',
  'possible-order-cycle': 'possibleOrderCycle',
  'insertion-order': 'insertionOrder',
  'reset-value': 'resetValue',
  'multiple-reset-classes': 'multipleResetClasses',
  'incomplete-styles': 'incompleteStyles',
  'unresolved-argument': 'unresolvedArgument',
};

const UNRESOLVED_CODES = new Set<FindingCode>(['incomplete-styles', 'unresolved-argument']);

export const cssModulesCompatRule = ESLintUtils.RuleCreator(getDocsUrl)<Options, string>({
  name: RULE_NAME,
  meta: {
    docs: {
      description:
        'Reports Griffel styles whose behavior would change when migrated to CSS Modules (mergeClasses() ' +
        'overrides that no rule order reproduces, RESET values, order-dependent conflicts)',
    },
    messages: {
      orderCycle: '{{ message }}',
      possibleOrderCycle: '{{ message }}',
      insertionOrder: '{{ message }}',
      resetValue: '{{ message }}',
      multipleResetClasses: '{{ message }}',
      incompleteStyles: '{{ message }}',
      unresolvedArgument: '{{ message }}',
    },
    type: 'problem',
    schema: [
      {
        type: 'object',
        properties: {
          ordering: { type: 'string', enum: ['slot', 'bucket'] },
          importSources: { type: 'array', items: { type: 'string' } },
          reportUnresolved: { type: 'boolean' },
        },
        additionalProperties: false,
      },
    ],
  },
  defaultOptions: [{ ordering: 'slot', importSources: DEFAULT_IMPORT_SOURCES, reportUnresolved: false }],
  create(context, [options]) {
    return {
      'Program:exit'(program: TSESTree.Program) {
        const model = extractFromAst(program, {
          filename: context.filename,
          sourceText: context.sourceCode.text,
          importSources: options.importSources,
        });

        if (model.hooks.size === 0) {
          return;
        }

        const { findings } = analyzeFile(model, { ordering: options.ordering });

        for (const finding of findings) {
          if (UNRESOLVED_CODES.has(finding.code) && !options.reportUnresolved) {
            continue;
          }

          context.report({
            node: finding.node as TSESTree.Node,
            messageId: MESSAGE_IDS[finding.code],
            data: { message: finding.message },
          });
        }
      },
    };
  },
});
