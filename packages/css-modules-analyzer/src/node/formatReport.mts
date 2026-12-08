import * as path from 'node:path';

import type { ProjectReport } from './analyzeProject.mjs';

const CODE_DESCRIPTIONS: Record<string, string> = {
  'order-cycle': 'no rule order in a CSS Module reproduces the mergeClasses() results',
  'possible-order-cycle': 'same, if computed slot access (styles[size]) can pick these slots',
  'insertion-order': 'Griffel itself picks the winner by runtime insertion order',
  'reset-value': 'RESET values, which have no CSS Modules equivalent',
  'multiple-reset-classes': 'several makeResetStyles() classes merged together',
  'incomplete-styles': 'styles that could not be resolved statically',
  'unresolved-argument': 'mergeClasses() arguments that are not styles from the same file',
};

function percent(part: number, total: number): string {
  return total === 0 ? '0%' : `${Math.round((part / total) * 100)}%`;
}

export function formatReport(report: ProjectReport, options: { cwd: string; maxFindings: number }): string {
  const { cwd, maxFindings } = options;
  const relative = (file: string) => path.relative(cwd, file);
  const lines: string[] = [];
  const { merges, crossComponent, evaluation } = report;

  lines.push('Griffel → CSS Modules readiness report', '');
  lines.push(`Ordering strategy: ${report.ordering}`);
  lines.push(
    `Files: ${report.files} scanned, ${report.filesWithStyles} with Griffel styles; ` +
      `${report.hooks} style hooks, ${report.slots} slots`,
  );
  lines.push(
    `Evaluation: ${evaluation.succeeded}/${evaluation.attempted} files evaluated exactly` +
      (evaluation.failed.length > 0 ? `, ${evaluation.failed.length} fell back to static AST analysis` : ''),
  );
  lines.push('');
  lines.push(`mergeClasses() calls: ${merges.total}`);
  lines.push(
    `  fully resolved in their file:   ${merges.fullyResolved} (${percent(merges.fullyResolved, merges.total)})`,
  );
  lines.push(
    `  with a className from a parent: ${merges.withExternalClassName} (${percent(merges.withExternalClassName, merges.total)})`,
  );
  lines.push(
    `  with unresolved arguments:      ${merges.withUnknownArguments} (${percent(merges.withUnknownArguments, merges.total)})`,
  );
  lines.push('');
  lines.push('Conflicting declarations inside merges, by what decides the winner in Griffel:');

  for (const [reason, count] of Object.entries(report.conflictsByReason).sort((a, b) => b[1] - a[1])) {
    lines.push(`  ${reason.padEnd(16)} ${count}`);
  }

  lines.push('');
  lines.push('Findings:');

  for (const [code, description] of Object.entries(CODE_DESCRIPTIONS)) {
    lines.push(`  ${code.padEnd(24)} ${String(report.findingsByCode[code] ?? 0).padStart(6)}  ${description}`);
  }

  lines.push('');
  lines.push('Parent className vs component styles (cross-component overrides):');
  lines.push(`  className usages resolved to Griffel styles: ${crossComponent.usages}`);
  lines.push(`  matched to the component's styles:          ${crossComponent.matched}`);
  lines.push(`  conflicting declarations:                   ${crossComponent.conflicts}`);
  lines.push(`  different winner with cascade layers:       ${crossComponent.layerDivergent}`);
  lines.push(`  decided only by stylesheet order:           ${crossComponent.orderDependent}`);

  if (crossComponent.byComponent.length > 0) {
    lines.push('', '  Components with most layer divergences:');

    for (const entry of crossComponent.byComponent.slice(0, 15)) {
      lines.push(
        `    ${entry.component.padEnd(28)} usages ${String(entry.usages).padStart(4)}  ` +
          `layer-divergent ${String(entry.layerDivergent).padStart(4)}  order-dependent ${String(entry.orderDependent).padStart(4)}`,
      );
    }
  }

  const blocking = report.findings.filter(finding => finding.severity !== 'info');

  if (blocking.length > 0) {
    lines.push('', `Errors and warnings (first ${Math.min(maxFindings, blocking.length)} of ${blocking.length}):`);

    for (const finding of blocking.slice(0, maxFindings)) {
      lines.push(`  ${relative(finding.file)}:${finding.line}:${finding.column} [${finding.code}] ${finding.message}`);
    }
  }

  if (crossComponent.examples.length > 0) {
    lines.push('', `Cross-component examples (first ${Math.min(maxFindings, crossComponent.examples.length)}):`);

    for (const example of crossComponent.examples.slice(0, maxFindings)) {
      lines.push(
        `  ${relative(example.parentFile)}:${example.line} <${example.component}${example.slot === 'root' ? '' : ` ${example.slot}`}> parent "${example.parentRule}" vs ` +
          `component "${example.componentRule}": Griffel → ${example.griffelWinner} (${example.reason}), ` +
          'layers → parent',
      );
    }
  }

  if (evaluation.failed.length > 0) {
    lines.push('', `Evaluation failures (first ${Math.min(maxFindings, evaluation.failed.length)}):`);

    for (const failure of evaluation.failed.slice(0, maxFindings)) {
      lines.push(`  ${relative(failure.file)}: ${failure.error}`);
    }
  }

  return lines.join('\n');
}
