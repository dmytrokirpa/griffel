import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

import { analyzeProject, parseSurfaces, serializeSurfaces } from './analyzeProject.mjs';
import { formatReport } from './formatReport.mjs';

const fixturesDir = path.resolve(__dirname, '__fixtures__', 'project');

describe('analyzeProject', () => {
  it('evaluates styles and reports merges and cross-component overrides', () => {
    const report = analyzeProject({ paths: [fixturesDir] });

    expect(report.files).toBe(2);
    expect(report.evaluation).toEqual({ attempted: 2, succeeded: 2, failed: [] });
    expect(report.merges).toEqual({ total: 3, fullyResolved: 1, withExternalClassName: 2, withUnknownArguments: 0 });
    expect(report.findingsByCode).toEqual({});

    expect(report.crossComponent).toMatchObject({ usages: 2, matched: 2, layerDivergent: 5 });
    expect(
      report.crossComponent.examples.map(
        example => `${example.slot}: ${example.parentRule} vs ${example.componentRule} (${example.reason})`,
      ),
    ).toEqual([
      'root: backgroundColor: transparent vs backgroundColor: darkblue (:hover) (specificity)',
      'root: backgroundColor: yellow vs backgroundColor: darkblue (:hover) (specificity)',
      'root: backgroundColor: transparent vs backgroundColor: GrayText (@media (forced-colors: active)) (bucket)',
      'root: backgroundColor: yellow vs backgroundColor: GrayText (@media (forced-colors: active)) (bucket)',
      'icon: color: green vs color: blue (:hover) (specificity)',
    ]);
  });

  it('exports component surfaces and uses them in a run without the component sources', () => {
    const library = analyzeProject({ paths: [path.join(fixturesDir, 'useButtonStyles.styles.ts')] });

    expect(Object.keys(library.surfaces.surfaces)).toEqual(['useButtonStyles_unstable']);
    expect(Object.keys(library.surfaces.surfaces['useButtonStyles_unstable']).sort()).toEqual(['icon', 'root']);

    const json = serializeSurfaces(library.surfaces);
    const appOnly = analyzeProject({ paths: [path.join(fixturesDir, 'Toolbar.tsx')] });
    const app = analyzeProject({ paths: [path.join(fixturesDir, 'Toolbar.tsx')], surfaces: [parseSurfaces(json)] });
    const full = analyzeProject({ paths: [fixturesDir] });

    expect(appOnly.crossComponent).toMatchObject({ usages: 2, matched: 0 });
    expect(app.crossComponent).toEqual(full.crossComponent);
    expect(app.surfaces.surfaces).toEqual({});
  });

  it('rejects malformed surfaces files', () => {
    expect(() => parseSurfaces('{"surfaces": {}}', 'x.json')).toThrow('x.json: expected');
  });

  it('formats a text report', () => {
    const report = analyzeProject({ paths: [fixturesDir], evaluate: false });
    const text = formatReport(report, { cwd: fixturesDir, maxFindings: 5 });

    expect(text).toContain('mergeClasses() calls: 3');
    expect(text).toContain('different winner with cascade layers:       5');
    expect(text).toContain('Toolbar.tsx:17 <Button icon>');
    expect(text).toContain('Toolbar.tsx:16 <Button>');
  });
});
