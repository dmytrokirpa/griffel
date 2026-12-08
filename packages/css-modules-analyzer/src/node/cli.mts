#!/usr/bin/env node
import * as fs from 'node:fs';
import { parseArgs } from 'node:util';

import { analyzeProject, parseSurfaces, serializeSurfaces } from './analyzeProject.mjs';
import { formatReport } from './formatReport.mjs';

const HELP = `Usage: griffel-css-modules-analyzer [options] <paths...>

Finds what changes when Griffel styles are migrated to CSS Modules.

Options:
  --ordering <slot|bucket>       How generated CSS Modules lay out rules (default: slot)
  --no-evaluate                  Only analyze the AST, don't evaluate styles with @griffel/transform
  --import-source <name>         Package exporting Griffel APIs (repeatable)
  --component-hook-pattern <p>   Style hook of a component (default: use{Component}Styles_unstable)
  --exclude <regex>              Skip paths matching this regular expression
  --json <file>                  Also write the full report as JSON
  --write-surfaces <file>        Write the styles each component applies before a parent's class
                                 (run on the component library, load in apps with --surfaces)
  --surfaces <file>              Load component surfaces written by --write-surfaces (repeatable)
  --max-findings <n>             Findings listed in the text report (default: 50)
  --fail-on-error                Exit with code 1 when errors are found
  -h, --help                     Show this help
`;

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      ordering: { type: 'string', default: 'slot' },
      'no-evaluate': { type: 'boolean', default: false },
      'import-source': { type: 'string', multiple: true },
      'component-hook-pattern': { type: 'string' },
      exclude: { type: 'string' },
      json: { type: 'string' },
      'write-surfaces': { type: 'string' },
      surfaces: { type: 'string', multiple: true },
      'max-findings': { type: 'string', default: '50' },
      'fail-on-error': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });

  if (values.help || positionals.length === 0) {
    process.stdout.write(HELP);
    process.exit(values.help ? 0 : 1);
  }

  if (values.ordering !== 'slot' && values.ordering !== 'bucket') {
    throw new Error(`--ordering must be "slot" or "bucket", got "${values.ordering}"`);
  }

  const report = analyzeProject({
    paths: positionals,
    ordering: values.ordering,
    evaluate: !values['no-evaluate'],
    importSources: values['import-source'],
    componentHookPattern: values['component-hook-pattern'],
    exclude: values.exclude ? new RegExp(values.exclude) : undefined,
    surfaces: (values.surfaces ?? []).map(file => parseSurfaces(fs.readFileSync(file, 'utf8'), file)),
    onFile: (_file, index, total) => {
      if (process.stderr.isTTY && index % 50 === 0) {
        process.stderr.write(`\rAnalyzing ${index}/${total}…`);
      }
    },
  });

  if (process.stderr.isTTY) {
    process.stderr.write('\r\x1b[K');
  }

  if (values.json) {
    fs.writeFileSync(values.json, JSON.stringify(report, null, 2));
  }

  if (values['write-surfaces']) {
    fs.writeFileSync(values['write-surfaces'], serializeSurfaces(report.surfaces));
  }

  process.stdout.write(
    formatReport(report, { cwd: process.cwd(), maxFindings: Number(values['max-findings']) }) + '\n',
  );

  if (values['fail-on-error'] && report.findings.some(finding => finding.severity === 'error')) {
    process.exit(1);
  }
}

main();
