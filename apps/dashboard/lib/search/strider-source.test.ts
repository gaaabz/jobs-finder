import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { laneMergeX, SOURCE_LANES } from '@/components/factory/scene/layout';
import { SEARCH_CONFIGS } from '@/components/search/source-configs';
import { formatSource } from '@/lib/format';
import {
  isKeywordsRequired,
  isRegisteredSearchSource,
  locationsForSource,
  REGISTERED_SEARCH_SOURCES,
  supportsSourcingUnit,
} from './options';

const locationKeys = (source: Parameters<typeof locationsForSource>[0]): string[] =>
  locationsForSource(source).map(({ key }) => key);

describe('Strider search source', () => {
  it('is registered after the existing sources, which keep their order', () => {
    assert.deepEqual(REGISTERED_SEARCH_SOURCES, [
      'LINKEDIN',
      'SOMEWHERE',
      'GETONBOARD',
      'ATS',
      'HOWDY',
      'STRIDER',
    ]);
    assert.equal(isRegisteredSearchSource('STRIDER'), true);
  });

  it('has a label and only offers optional keywords, with any location', () => {
    assert.equal(formatSource('STRIDER'), 'Strider');
    assert.equal(isKeywordsRequired('STRIDER'), false);
    assert.equal(supportsSourcingUnit('STRIDER'), false);
    assert.deepEqual(locationKeys('STRIDER'), ['any']);

    const config = SEARCH_CONFIGS.find((entry) => entry.source === 'STRIDER');
    assert.ok(config);
    assert.equal(config.title, 'Strider search');
    assert.deepEqual(
      config.fields.map((field) => `${field.kind}:${field.name}`),
      ['text:keywords'],
    );
    assert.equal(config.companiesEditor, undefined);
    assert.deepEqual(
      SEARCH_CONFIGS.map((entry) => entry.source),
      ['LINKEDIN', 'SOMEWHERE', 'GETONBOARD', 'ATS', 'HOWDY', 'STRIDER'],
    );
  });

  it('keeps the labels and locations of the existing sources', () => {
    assert.deepEqual(
      (['LINKEDIN', 'SOMEWHERE', 'GETONBOARD', 'ATS', 'HOWDY'] as const).map(formatSource),
      ['LinkedIn', 'Somewhere', 'Get on Board', 'ATS boards', 'Howdy'],
    );
    assert.deepEqual(locationKeys('HOWDY'), ['any']);
    assert.ok(locationKeys('LINKEDIN').length > 1);
  });

  it('has its own factory lane that crosses no other lane', () => {
    const lane = SOURCE_LANES.find((entry) => entry.source === 'STRIDER');
    assert.ok(lane);
    assert.equal(lane.label, 'Strider');
    assert.equal(new Set(SOURCE_LANES.map((entry) => entry.z)).size, SOURCE_LANES.length);
    assert.equal(new Set(SOURCE_LANES.map((entry) => entry.color)).size, SOURCE_LANES.length);

    const [lo, hi] = [Math.min(lane.z, 0), Math.max(lane.z, 0)];
    for (const other of SOURCE_LANES) {
      if (other === lane || other.z <= lo || other.z >= hi) continue;
      assert.ok(laneMergeX(lane.z) >= laneMergeX(other.z), `crosses ${other.source}`);
    }
    for (const other of SOURCE_LANES) {
      if (other === lane || Math.sign(other.z) !== Math.sign(lane.z)) continue;
      assert.notEqual(laneMergeX(other.z), laneMergeX(lane.z), `overlaps ${other.source}`);
    }
    assert.deepEqual(
      SOURCE_LANES.slice(0, 5).map((entry) => entry.source),
      ['LINKEDIN', 'SOMEWHERE', 'GETONBOARD', 'ATS', 'HOWDY'],
    );
  });
});
