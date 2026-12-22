// 使用 fixtures/FAKE-*.json（虛構資料）測試，不連網、不需金鑰。執行：node --test scripts/fetch-tdx.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { convert, fetchTimetable, parseArgs, parseTime, requestJson, sameTimetable, unwrapStops } from './fetch-tdx.mjs';

const fake = () => JSON.parse(readFileSync(new URL('./fixtures/FAKE-daily-train-timetable.json', import.meta.url)));
const section = { name: '假區間', stations: ['測試甲', '測試乙', '測試丙', '測試丁'], siding: '測試丙' };
const opts = { trainDate: '2000-01-01', fetchedAt: '2000-01-01T00:00:00Z' };
const build = (r = fake()) => convert(r, section, opts);
const find = (d, no) => d.trains.find(t => t.trainNo === no);

test('基本欄位、方向篩選與排除原因', () => {
  const d = build();
  assert.deepEqual(d.trains.map(t => t.trainNo), ['FAKE-L1', 'FAKE-E1', 'FAKE-X1', 'FAKE-N1']);
  assert.deepEqual(d.trains.map(t => t.id), [0, 1, 2, 3]);
  assert.deepEqual(d.excluded.map(e => e.trainNo), ['FAKE-S1', 'FAKE-O1']);
  assert.equal(d.siding, 2);
  assert.deepEqual(d.stations[0], { id: 'T1', name: '測試甲' });
  const l = find(d, 'FAKE-L1');
  assert.equal(l.start, 480);
  assert.deepEqual(l.run, [6, 4, 8]);
  assert.deepEqual(l.dwell, [1, 1, 8, 0]);
});

test('不停靠站為 null，行駛時間按比例推估且總和不變', () => {
  const e = find(build(), 'FAKE-E1');
  assert.deepEqual(e.stops, [0, 2, 3]);
  assert.equal(e.arr[1], null);
  assert.deepEqual(e.run, [5.4, 3.6, 5]);
  assert.deepEqual(e.runEstimated, [true, true, false]);
});

test('末站通過時不捏造時間', () => {
  const x = find(build(), 'FAKE-X1');
  assert.equal(x.continuesLater, true);
  assert.equal(x.run[2], null);
});

test('跨午夜時間持續遞增', () => {
  const n = find(build(), 'FAKE-N1');
  assert.deepEqual(n.arr, [1430, 1437, 1442, 1451]);
  assert.throws(() => unwrapStops([{ StopSequence: 1, ArrivalTime: '08:10', DepartureTime: '08:05' }]), /順序/);
  assert.throws(() => parseTime('8點'), /無法解析/);
});

test('偵測待避（先到後開）', () => {
  assert.deepEqual(build().overtakes, [{ train: 'FAKE-L1', by: 'FAKE-E1', from: 2, to: 2 }]);
});

test('回應不完整、日期不符或站序有誤時報錯', () => {
  assert.throws(() => build({}), /TrainTimetables/);
  assert.throws(() => build({ ...fake(), Count: 99 }), /不完整/);
  assert.throws(() => build({ ...fake(), TrainDate: '2000-01-02' }), /不同/);
  assert.throws(() => convert(fake(), { ...section, stations: ['測試甲', '測試丙', '測試乙', '測試丁'] }, opts), /站序/);
});

test('只有日期或擷取時間不同時視為沒變動', () => {
  const a = build(), b = build();
  b.source.fetchedAt = 'x'; b.source.trainDate = 'y';
  assert.ok(sameTimetable(a, b));
  b.trains[0].dep[0]++;
  assert.ok(!sameTimetable(a, b));
  assert.ok(!sameTimetable(null, a));
});

test('429 依 Retry-After 重試，5xx 指數退避', async () => {
  const replies = [
    new Response('', { status: 429, headers: { 'retry-after': '7' } }),
    new Response('', { status: 503 }), new Response('{"a":1}')];
  const waits = [];
  const r = await requestJson('測試', 'https://example.test', {}, { fetchImpl: async () => replies.shift(), wait: async ms => waits.push(ms) });
  assert.deepEqual(r, { a: 1 });
  assert.deepEqual(waits, [7000, 4000]);
});

test('錯誤訊息不含金鑰，401 不重試，持續 429 會停止', async () => {
  const creds = { clientId: 'fake-id', clientSecret: 'fake-secret', trainDate: '2000-01-01' };
  const clean = e => !/fake-(id|secret)/.test(`${e.stack}${e.cause ?? ''}`);
  let calls = 0;
  const respond = status => async () => { calls++; return new Response('fake-secret', { status }); };
  await assert.rejects(fetchTimetable(creds, { fetchImpl: respond(401) }), e => clean(e) && /401/.test(e.message));
  assert.equal(calls, 1);
  calls = 0;
  await assert.rejects(fetchTimetable(creds, { fetchImpl: respond(429), wait: async () => {} }), e => clean(e) && /429/.test(e.message));
  assert.equal(calls, 5);
  await assert.rejects(fetchTimetable(creds, { fetchImpl: async () => { throw new Error('fake-secret'); }, wait: async () => {} }), clean);
});

test('token 用 POST body 傳送，網址不含金鑰', async () => {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push([url, init]);
    return new Response(JSON.stringify(seen.length === 1 ? { access_token: 'fake-token' } : fake()));
  };
  await fetchTimetable({ clientId: 'fake-id', clientSecret: 'fake-secret', trainDate: '2000-01-01' }, { fetchImpl });
  assert.equal(seen[0][1].body.get('grant_type'), 'client_credentials');
  assert.ok(seen.every(([u]) => !u.includes('fake')));
  assert.match(seen[1][0], /DailyTrainTimetable\/TrainDate\/2000-01-01\?/);
  assert.equal(seen[1][1].headers.authorization, 'Bearer fake-token');
});

test('參數檢查', () => {
  assert.equal(parseArgs([], { TDX_TRAIN_DATE: '2026-01-02' }).date, '2026-01-02');
  assert.throws(() => parseArgs(['--date', '2026-02-30']), /日期/);
  assert.throws(() => parseArgs(['--section', 'toString']), /未知區間/);
});
