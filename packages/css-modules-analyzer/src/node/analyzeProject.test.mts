import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

import { analyzeProject } from './analyzeProject.mjs';
import { formatReport } from './formatReport.mjs';

const fixturesDir = path.resolve(__dirname, '__fixtures__', 'project');

describe('analyzeProject', () => {
  it('evaluates styles and reports merges and cross-component overrides', () => {
    const report = analyzeProject({ paths: [fixturesDir] });

    expect(report.files).toBe(2);
    expect(report.evaluation).toEqual({ attempted: 2, succeeded: 2, failed: [] });
    expect(report.merges).toEqual({ total: 2, fullyResolved: 1, withExternalClassName: 1, withUnknownArguments: 0 });
    expect(report.findingsByCode).toEqual({});

    expect(report.crossComponent).toMatchObject({ usages: 1, matched: 1, layerDivergent: 4 });
    expect(
      report.crossComponent.examples.map(
        example => `${example.parentRule} vs ${example.componentRule} (${example.reason})`,
      ),
    ).toEqual([
      'backgroundColor: transparent vs backgroundColor: darkblue (:hover) (specificity)',
      'backgroundColor: yellow vs backgroundColor: darkblue (:hover) (specificity)',
      'backgroundColor: transparent vs backgroundColor: GrayText (@media (forced-colors: active)) (bucket)',
      'backgroundColor: yellow vs backgroundColor: GrayText (@media (forced-colors: active)) (bucket)',
    ]);
  });

  it('formats a text report', () => {
    const report = analyzeProject({ paths: [fixturesDir], evaluate: false });
    const text = formatReport(report, { cwd: fixturesDir, maxFindings: 5 });

    expect(text).toContain('mergeClasses() calls: 2');
    expect(text).toContain('different winner with cascade layers:       4');
    expect(text).toContain('Toolbar.tsx:13 <Button>');
  });
});
