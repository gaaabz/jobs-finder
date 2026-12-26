import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ALL_DAYS, dueSlot, nextSlot, parseSchedule } from './schedule';

const at = (day: number, hours: number, minutes = 0) => new Date(2026, 11, day, hours, minutes);
const friday = at(25, 0);
const weekdays = [1, 2, 3, 4, 5];

test('parses times and days, sorted and without repeats', () => {
  assert.deepEqual(parseSchedule(['18:00', '08:30', '18:00'], [5, 1, 1]), {
    times: ['08:30', '18:00'],
    days: [1, 5],
  });
});

test('refuses empty lists, bad times, bad days and too many times', () => {
  assert.equal(parseSchedule([], ALL_DAYS), null);
  assert.equal(parseSchedule(['08:00'], []), null);
  assert.equal(parseSchedule(['24:00'], ALL_DAYS), null);
  assert.equal(parseSchedule(['8:00'], ALL_DAYS), null);
  assert.equal(parseSchedule(['08:00'], [7]), null);
  assert.equal(parseSchedule('08:00', ALL_DAYS), null);
  const many = Array.from({ length: 25 }, (_, i) => `10:${String(i).padStart(2, '0')}`);
  assert.equal(parseSchedule(many, ALL_DAYS), null);
});

test('the next search skips the days that are off', () => {
  assert.equal(friday.getDay(), 5);
  const schedule = { times: ['08:00', '18:00'], days: weekdays };
  assert.deepEqual(nextSlot(schedule, at(25, 9)), at(25, 18));
  assert.deepEqual(nextSlot(schedule, at(25, 18)), at(28, 8));
  assert.deepEqual(nextSlot({ times: ['08:00'], days: [5] }, at(25, 9)), new Date(2027, 0, 1, 8));
});

test('a search is due once per slot', () => {
  const schedule = { times: ['08:00', '18:00'], days: ALL_DAYS };
  assert.equal(dueSlot({ ...schedule, since: at(25, 7) }, at(25, 7, 59)), null);
  assert.deepEqual(dueSlot({ ...schedule, since: at(25, 7) }, at(25, 8)), at(25, 8));
  assert.equal(dueSlot({ ...schedule, since: at(25, 8) }, at(25, 9)), null);
});

test('a schedule set after its time does not search until the next one', () => {
  const schedule = { times: ['08:00'], days: ALL_DAYS, since: at(25, 15) };
  assert.equal(dueSlot(schedule, at(25, 15, 1)), null);
  assert.deepEqual(dueSlot(schedule, at(26, 8)), at(26, 8));
});

test('only the last of several missed searches is due', () => {
  const schedule = { times: ['08:00'], days: ALL_DAYS, since: at(22, 8) };
  assert.deepEqual(dueSlot(schedule, at(25, 11)), at(25, 8));
});
