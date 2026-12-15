import assert from 'node:assert/strict';
import { parseCarrierDate, repairSwappedDate } from '../utils/carrierDate.js';
import { EVENT_SOURCES } from '../models/Event.js';

const iso = (v) => {
    const d = parseCarrierDate(v);
    return d ? d.toISOString() : null;
};

function testParseDdMm() {
    assert.equal(iso('15/12/2026'), '2026-12-15T05:00:00.000Z');
    assert.equal(iso('07/12/2026 12:37 '), '2026-12-07T17:37:00.000Z');
    assert.equal(iso('14/12/2026 17:18'), '2026-12-14T22:18:00.000Z');
    assert.equal(iso('05-12-2026 08:05:09'), '2026-12-05T13:05:09.000Z');
    assert.equal(iso('05.12.2026'), '2026-12-05T05:00:00.000Z');
    // dd/mm, never mm/dd
    assert.equal(iso('01/02/2026'), '2026-02-01T05:00:00.000Z');
}

function testParseAmPm() {
    assert.equal(iso('05/12/2026 3:15 pm'), '2026-12-05T20:15:00.000Z');
    assert.equal(iso('05/12/2026 12:00 a.m.'), '2026-12-05T05:00:00.000Z');
}

function testParseIso() {
    assert.equal(iso('2026-12-14T20:29:39-05:00'), '2026-12-15T01:29:39.000Z');
    assert.equal(iso('2026-12-14T10:00:00Z'), '2026-12-14T10:00:00.000Z');
    assert.equal(iso('2026-12-14'), '2026-12-14T05:00:00.000Z');
    assert.equal(iso('2026-12-14 08:30'), '2026-12-14T13:30:00.000Z');
}

function testParseInvalid() {
    for (const v of [null, '', undefined, 'abc', '31/02/2026', '10/13/2026', '10/12/2026 25:00', new Date('x')]) {
        assert.equal(parseCarrierDate(v), null, `expected null for ${String(v)}`);
    }
}

function testParseDateInstance() {
    const d = new Date('2026-12-01T00:00:00Z');
    assert.equal(parseCarrierDate(d).getTime(), d.getTime());
}

const created = new Date('2026-12-05T00:00:00Z');
const now = new Date('2026-12-15T15:00:00Z');

function testRepair() {
    assert.equal(repairSwappedDate(new Date('2026-07-12T17:37:00Z'), created, now).toISOString(), '2026-12-07T17:37:00.000Z');
    assert.equal(repairSwappedDate(new Date('2026-07-12T12:37:00Z'), created, now).toISOString(), '2026-12-07T12:37:00.000Z');
    assert.equal(repairSwappedDate(new Date('2026-11-12T00:00:00Z'), created, now).toISOString(), '2026-12-11T05:00:00.000Z');
}

function testRepairNull() {
    assert.equal(repairSwappedDate(new Date('2026-12-11T16:10:00Z'), created, now), null);
    assert.equal(repairSwappedDate(new Date('2026-07-15T00:00:00Z'), created, now), null);
    assert.equal(repairSwappedDate(new Date('2026-03-04T10:00:00Z'), created, now), null);
    assert.equal(repairSwappedDate(null, created, now), null);
    assert.equal(repairSwappedDate(new Date('2026-07-12T17:37:00Z'), null, now), null);
}

function testRealSamples() {
    // coordinadora yyyy/mm/dd hh:mm AM/PM
    assert.equal(iso('2026/12/09 04:43 PM'), '2026-12-09T21:43:00.000Z');
    assert.equal(iso('2026/11/04 04:51 PM'), '2026-11-04T21:51:00.000Z');
    // veloenvios yyyy-mm-dd HH:mm
    assert.equal(iso('2026-12-07 10:49'), '2026-12-07T15:49:00.000Z');
    assert.equal(iso('2026-11-19 17:04'), '2026-11-19T22:04:00.000Z');
    // haceb dd/mm/yyyy HH:mm
    assert.equal(iso('09/11/2026 16:40'), '2026-11-09T21:40:00.000Z');
    assert.equal(iso('11/09/2025 11:19'), '2025-09-11T16:19:00.000Z');
    // hora de 1 digito y am/pm
    assert.equal(iso('2026-12-11 9:30'), '2026-12-11T14:30:00.000Z');
    assert.equal(iso('2026-12-11 10:30 am'), '2026-12-11T15:30:00.000Z');
    // fallback con zona explicita (independiente del servidor)
    assert.equal(iso('Tue, 15 Dec 2026 10:00:00 GMT'), '2026-12-15T10:00:00.000Z');
}

function withWarnCapture(fn) {
    const orig = console.warn;
    const calls = [];
    console.warn = (...args) => calls.push(args.join(' '));
    try {
        fn();
    } finally {
        console.warn = orig;
    }
    return calls;
}

function testWarnOnNull() {
    for (const v of ['13/13/2026', 'xx']) {
        const calls = withWarnCapture(() => {
            assert.equal(parseCarrierDate(v), null, `expected null for ${v}`);
        });
        assert.ok(calls.some((c) => c.includes('Fecha no reconocida')), `no warn for ${v}`);
    }
}

function testRepairWrittenAt() {
    const c1 = new Date('2026-11-05T00:00:00Z');
    const n = new Date('2026-12-15T15:00:00Z');
    const stored = new Date('2026-12-11T22:30:00Z');
    // fecha posterior al momento de escritura prueba el swap
    assert.equal(repairSwappedDate(stored, c1, n, new Date('2026-11-20T00:00:00Z')).toISOString(), '2026-11-12T22:30:00.000Z');
    // sin writtenAt, la cota es now: no se repara
    assert.equal(repairSwappedDate(stored, c1, n), null);
    assert.equal(
        repairSwappedDate(new Date('2026-05-03T10:00:00Z'), new Date('2026-03-01T00:00:00Z'), n, new Date('2026-03-06T00:00:00Z')).toISOString(),
        '2026-03-05T10:00:00.000Z'
    );
}

function testEventSources() {
    assert.ok(EVENT_SOURCES.includes('cron_exxe_guides'));
}

testParseDdMm();
console.log('parseCarrierDate dd/mm: OK');
testParseAmPm();
console.log('parseCarrierDate am/pm: OK');
testParseIso();
console.log('parseCarrierDate iso: OK');
testParseInvalid();
console.log('parseCarrierDate invalid: OK');
testParseDateInstance();
console.log('parseCarrierDate Date: OK');
testRepair();
console.log('repairSwappedDate repair: OK');
testRepairNull();
console.log('repairSwappedDate null cases: OK');
testRealSamples();
console.log('parseCarrierDate real samples: OK');
testWarnOnNull();
console.log('parseCarrierDate warn on null: OK');
testRepairWrittenAt();
console.log('repairSwappedDate writtenAt: OK');
testEventSources();
console.log('EVENT_SOURCES cron_exxe_guides: OK');
process.exit(0);
