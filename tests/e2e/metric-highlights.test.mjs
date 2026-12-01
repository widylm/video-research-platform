import assert from 'node:assert/strict';
import {test} from 'node:test';
import {metricTone} from '../../lib/metric-highlights.ts';
test('metric colors distinguish unknown values, zero, thresholds and disabled highlights',()=>{
  assert.equal(metricTone(null,100),'metric-neutral');
  assert.equal(metricTone(undefined,100),'metric-neutral');
  assert.equal(metricTone(1000,null),'metric-neutral');
  assert.equal(metricTone(0,100),'metric-low');
  assert.equal(metricTone(49,100),'metric-low');
  assert.equal(metricTone(50,100),'metric-medium');
  assert.equal(metricTone(100,100),'metric-high');
});
