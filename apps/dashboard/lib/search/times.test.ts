import assert from 'node:assert/strict';
import { it } from 'node:test';
import { describeSchedule, everyHours } from './times';

it('spreads the times over the day from the first one', () => {
  assert.deepEqual(everyHours(24, '09:15'), ['09:15']);
  assert.deepEqual(everyHours(6, '08:30'), ['02:30', '08:30', '14:30', '20:30']);
  assert.equal(everyHours(1, '08:00').length, 24);
});

it('sums up a schedule in one line', () => {
  const line = (days: number[], times = ['08:00']) => describeSchedule({ days, times });
  assert.equal(line([0, 1, 2, 3, 4, 5, 6]), 'Every day · 08:00');
  assert.equal(line([1, 2, 3, 4, 5], ['08:00', '18:00']), 'Weekdays · 08:00, 18:00');
  assert.equal(line([0, 6]), 'Weekends · 08:00');
  assert.equal(line([0, 1, 3]), 'Mon, Wed, Sun · 08:00');
  assert.equal(line([1], everyHours(3, '08:00')), 'Mon · 8 times, 02:00 to 23:00');
});
