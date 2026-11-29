// Unit tests for the userscript's structural identity and existing-answer detection.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';

const code = fs.readFileSync(fileURLToPath(new URL('../userscripts/unipus.user.js', import.meta.url)), 'utf8');
const identityStart = code.indexOf('function stablePlayerText');
const identityEnd = code.indexOf('function download', identityStart);
if (identityStart < 0 || identityEnd < 0) throw Error('identity() not found in userscript');
const hasStart = code.indexOf('const hasAnswers =');
const hasEnd = code.indexOf('\n', hasStart);
if (hasStart < 0 || hasEnd < 0) throw Error('hasAnswers not found in userscript');

const context = vm.createContext({JSON});
vm.runInContext(
  code.slice(identityStart, identityEnd) + '\n' + code.slice(hasStart, hasEnd)
    + '\nglobalThis.matchesExerciseId=matchesExerciseId;globalThis.identity=identity;globalThis.hasAnswers=hasAnswers;',
  context
);
const {identity, hasAnswers} = context;

const snapshot = (patch = {}) => ({
  pageUrl: 'https://ucontent.unipus.cn/#/course/exercise-1',
  mainText: 'Directions: listen. 00:00 02:13',
  choices: [{
    index: 0, type: 'multiple-choice', title: 'Q1',
    options: [
      {index: 0, label: 'A', text: 'alpha', selected: false},
      {index: 1, label: 'B', text: 'beta', selected: false}
    ]
  }],
  blanks: [{index: 0, tag: 'input', label: '', placeholder: '', value: '', readonly: false}],
  ...patch
});

let checks = 0;
function check(name, fn) { fn(); checks++; console.log('PASS ' + name); }

check('different prompts on the same URL have different identities', () => {
  const a = identity(snapshot());
  const b = identity(snapshot({mainText: 'Directions: read the passage.'}));
  assert.notEqual(a, b);
});

check('blank values do not change identity', () => {
  const a = identity(snapshot());
  const b = snapshot();
  b.blanks[0].value = 'typed answer';
  assert.equal(identity(b), a);
});

check('option text changes do change identity', () => {
  const b = snapshot();
  b.choices[0].options[1].text = 'changed';
  assert.notEqual(identity(b), identity(snapshot()));
});

check('question type changes do change identity', () => {
  const b = snapshot();
  b.choices[0].type = 'choice-unknown';
  assert.notEqual(identity(b), identity(snapshot()));
});

check('readonly flag does not change identity', () => {
  const b = snapshot();
  b.blanks[0].readonly = true;
  assert.equal(identity(b), identity(snapshot()));
});

check('page url changes do change identity', () => {
  assert.notEqual(identity(snapshot({pageUrl: 'https://ucontent.unipus.cn/#/other'})), identity(snapshot()));
});

check('existing selection and typed blank are detected', () => {
  const b = snapshot();
  assert.equal(hasAnswers(b), false);
  b.choices[0].options[0].selected = true;
  assert.equal(hasAnswers(b), true);
  const c = snapshot();
  c.blanks[0].value = '  ';
  assert.equal(hasAnswers(c), false);
  c.blanks[0].value = 'x';
  assert.equal(hasAnswers(c), true);
});

console.log(`\n${checks} identity checks passed`);

const mediaStart = code.indexOf('function selectedMediaIndexes');
const mediaEnd = code.indexOf('function capture', mediaStart);
const match = vm.runInContext('(' + code.slice(mediaStart,mediaEnd).trim() + ')',context);
const box = {value:'https://example.test/listening.mp3',dataset:{mediaType:'audio'}};
const audio = {url:box.value,type:'audio',index:3};
assert.equal(JSON.stringify(match([box],[{...audio,url:'other',index:0},audio])),'[3]');
assert.throws(()=>match([box],[]),/所选媒体/);
assert.throws(()=>match([box],[audio,{...audio,index:4}]),/唯一匹配/);
const shifted = snapshot();
shifted.blanks[0].path = [['INPUT','','',2]];
assert.notEqual(identity(shifted),identity(snapshot()));
console.log('PASS media reorder, disappearance, ambiguity and input path changes');

const playback = snapshot({mainText:'Directions: listen. 00:00 / 00:14 倍速 I have a 1) social life.',media:[{type:'video'}]});
const later = {...playback,mainText:playback.mainText.replace('00:00','00:07')};
assert.equal(identity(playback),identity(later));
const legacy = JSON.parse(identity(playback));
legacy.text = playback.mainText;
assert.equal(context.matchesExerciseId(JSON.stringify(legacy),later),true);
assert.equal(context.matchesExerciseId(JSON.stringify(legacy),{...later,mainText:later.mainText.replace('social life','busy day')}),false);
assert.notEqual(identity(later),identity({...later,mainText:later.mainText.replace('00:14','00:24')}));
assert.notEqual(identity({...playback,media:[]}),identity({...later,media:[]}));
console.log('PASS playback clock does not invalidate answers, but exercise text and duration still do');
