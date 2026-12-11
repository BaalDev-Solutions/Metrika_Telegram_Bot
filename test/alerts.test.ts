import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Alerter, alertOnErrors, diskAlert, errorAlert, storageAlert } from '../src/core/alerts.js';

const GB = 1024 ** 3;

test('alerts: a problem is told at once, then at most every 30 minutes with how often it happened', () => {
  const sent: string[] = [];
  let now = 1_000_000;
  const alerter = new Alerter(async (html) => void sent.push(html), { now: () => now });
  assert.equal(alerter.problem('jobs', 'jobs failed'), true);
  for (let i = 0; i < 900; i++) {
    now += 2_000; // the same error every two seconds, as when the disk was full
    alerter.problem('jobs', 'jobs failed');
  }
  assert.deepEqual(sent, ['jobs failed', 'jobs failed\n<i>It happened 899 more times since the last alert.</i>'], 'two alerts in half an hour, not nine hundred');
  // Another problem is not held back by the first.
  assert.equal(alerter.problem('feed', 'feed failed'), true);
  assert.equal(sent.length, 3);
});

test('alerts: never more than 12 in an hour; the start and the end of an outage are always told', () => {
  const sent: string[] = [];
  let now = 0;
  const alerter = new Alerter(async (html) => void sent.push(html), { now: () => now });
  for (let i = 0; i < 40; i++) alerter.problem(`p${i}`, `problem ${i}`);
  assert.equal(sent.length, 12);
  assert.match(sent[11]!, /12 alerts in an hour: no more for now/);
  alerter.urgent('the bot cannot save');
  assert.equal(sent.length, 13);
  now += 3_600_001;
  assert.equal(alerter.problem('p39', 'problem 39'), true, 'an hour later they are told again');
  // A notify that fails never breaks what was running.
  new Alerter(async () => Promise.reject(new Error('telegram down'))).problem('x', 'y');
});

test('alerts: every logged error reaches the owners, except what is not a problem of ours', () => {
  assert.equal(errorAlert(['Bot error:', new Error('Forbidden: bot was blocked by the user')]), null);
  assert.equal(errorAlert(["language message not updated Call to 'editMessageText' failed! (400: Bad Request: message is not modified)"]), null);
  assert.equal(errorAlert(['Bot error: Bad Request: query is too old and response timeout expired or query ID is invalid']), null);
  const disk = errorAlert(['jobs failed', new Error('database or disk is full')])!;
  assert.equal(disk.html, '⚠️ <b>Problem in the bot</b>\njobs failed database or disk is full');
  // The same error with other numbers or ids is the same problem, and a page of HTML is cut and made safe.
  const a = errorAlert(['Kunfupay poll failed Kunfupay GET /sessions/6b19d2123a038785620091ce → 500: <!DOCTYPE html><html>' + 'x'.repeat(500)])!;
  const b = errorAlert(['Kunfupay poll failed Kunfupay GET /sessions/6b1b0201a82c051ad2fde20f → 500: <!DOCTYPE html><html>'])!;
  assert.equal(a.key, b.key);
  assert.ok(a.html.length < 300 && a.html.includes('&lt;!DOCTYPE') && !a.html.includes('<!DOCTYPE'));

  const sent: string[] = [];
  const logged: unknown[][] = [];
  const log = { error: (...args: unknown[]) => void logged.push(args) };
  alertOnErrors(new Alerter(async (html) => void sent.push(html)), log);
  log.error('reconcile failed', new Error('database or disk is full'));
  log.error('Bot error: Forbidden: bot was blocked by the user');
  assert.equal(logged.length, 2, 'the log still gets every line');
  assert.deepEqual(sent, ['⚠️ <b>Problem in the bot</b>\nreconcile failed database or disk is full']);
});

test('alerts: the disk is told at 80% and again at 90%; saving that stops and comes back', () => {
  assert.equal(diskAlert(null), null);
  assert.equal(diskAlert({ totalBytes: 5 * GB, usedBytes: 3.9 * GB, pct: 78 }), null);
  const warn = diskAlert({ totalBytes: 5 * GB, usedBytes: 4.1 * GB, pct: 82 })!;
  assert.equal(warn.key, 'disk:80');
  assert.match(warn.html, /^⚠️ <b>Disk 82% full<\/b> \(4\.1 of 5\.0 GB\)/);
  const high = diskAlert({ totalBytes: 5 * GB, usedBytes: 4.75 * GB, pct: 95 })!;
  assert.equal(high.key, 'disk:90');
  assert.match(high.html, /^🚨 <b>Disk 95% full/);
  const down = storageAlert('down', 'database or disk is full', { totalBytes: GB, usedBytes: GB, pct: 100 });
  assert.match(down, /^🚨 <b>The bot cannot save<\/b>\nAll sending is stopped[\s\S]*Error: database or disk is full\nDisk: 1\.0 of 1\.0 GB used \(100%\)\.$/);
  assert.match(storageAlert('up', '12 min', null), /^✅ <b>Saving works again<\/b>\nSending has resumed\. It was stopped for 12 min\.$/);
});
