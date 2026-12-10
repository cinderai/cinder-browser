const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../src/shared/schemas.js');

const EXPECTED = ['page_snapshot', 'read_page', 'click', 'type_text', 'select_option', 'press_key', 'scroll', 'go_to', 'go_back', 'go_forward', 'reload', 'search_web', 'list_tabs', 'switch_tab', 'open_tab', 'close_tab', 'wait'];

test('every promised action is registered with a snake_case name', () => {
  assert.deepEqual(S.ACTIONS.map((a) => a.name), EXPECTED);
  S.ACTIONS.forEach((a) => assert.match(a.name, /^[a-z]+(_[a-z]+)*$/));
});

test('descriptions are short and schemas are tiny and use supported keywords only', () => {
  S.ACTIONS.forEach((a) => {
    assert.ok(a.description.length > 10 && a.description.length <= 170, a.name);
    if (!a.schema) return;
    assert.equal(a.schema.type, 'object');
    assert.ok(Object.keys(a.schema.properties).length <= 4, a.name);
    Object.keys(a.schema).forEach((k) => assert.ok(['type', 'properties', 'required'].includes(k), a.name + ' ' + k));
    Object.values(a.schema.properties).forEach((p) => {
      Object.keys(p).forEach((k) => assert.ok(S.ALLOWED_KEYWORDS.includes(k), a.name + ' ' + k));
    });
  });
});

test('wire actions are JSON safe', () => {
  const wire = JSON.parse(JSON.stringify(S.wireActions()));
  assert.equal(wire.length, EXPECTED.length);
  assert.equal(wire.find((a) => a.name === 'list_tabs').schema, undefined);
});

test('parseActionData handles missing, bad and good data', () => {
  assert.deepEqual(S.parseActionData(undefined), { ok: true, value: {} });
  assert.deepEqual(S.parseActionData(''), { ok: true, value: {} });
  assert.deepEqual(S.parseActionData('{"a":1}'), { ok: true, value: { a: 1 } });
  assert.equal(S.parseActionData('{oops').ok, false);
});

const click = S.findAction('click').schema;
const typeText = S.findAction('type_text').schema;

test('validateArgs requires fields and rejects non objects', () => {
  assert.equal(S.validateArgs(click, {}).ok, false);
  assert.equal(S.validateArgs(click, 5).ok, false);
  assert.equal(S.validateArgs(click, [1]).ok, false);
  assert.equal(S.validateArgs(click, null).ok, false);
  assert.deepEqual(S.validateArgs(click, { element_id: 3 }), { ok: true, value: { element_id: 3 } });
});

test('validateArgs coerces what a small model sends and drops unknown keys', () => {
  assert.deepEqual(S.validateArgs(click, { element_id: '14', junk: 1 }).value, { element_id: 14 });
  assert.deepEqual(S.validateArgs(typeText, { element_id: 2, text: 'hi', submit: 'true' }).value, { element_id: 2, text: 'hi', submit: true });
  assert.equal(S.validateArgs(click, { element_id: '14' }, { coerce: false }).ok, false);
});

test('validateArgs checks types, ranges, lengths and enums', () => {
  assert.equal(S.validateArgs(click, { element_id: 1.5 }).ok, false);
  assert.equal(S.validateArgs(click, { element_id: 0 }).ok, false);
  assert.equal(S.validateArgs(click, { element_id: 'abc' }).ok, false);
  assert.equal(S.validateArgs(typeText, { element_id: 1, text: 'x'.repeat(501) }).ok, false);
  assert.equal(S.validateArgs(typeText, { element_id: 1, text: 5 }).ok, false);
  assert.equal(S.validateArgs(S.findAction('press_key').schema, { key: 'Delete' }).ok, false);
  assert.equal(S.validateArgs(S.findAction('press_key').schema, { key: 'Enter' }).ok, true);
  assert.equal(S.validateArgs(S.findAction('scroll').schema, { direction: 'sideways' }).ok, false);
  assert.equal(S.validateArgs(S.findAction('scroll').schema, { direction: 'down', amount: 99999 }).ok, false);
  assert.equal(S.validateArgs(S.findAction('wait').schema, { seconds: 6 }).ok, false);
  assert.equal(S.validateArgs(S.findAction('wait').schema, { seconds: 2.5 }).ok, true);
  assert.equal(S.validateArgs(S.findAction('search_web').schema, { query: '' }).ok, false);
});
