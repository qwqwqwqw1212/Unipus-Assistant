import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
const code=fs.readFileSync(new URL('../userscripts/unipus.user.js',import.meta.url),'utf8');
const snippet=code.slice(code.indexOf('  // Live evidence:'),code.indexOf("  const host = document.createElement('div');"));
const ctx={text:e=>e?.textContent?.trim()||'',setTimeout:fn=>{queueMicrotask(fn)}};
vm.createContext(ctx);vm.runInContext(snippet+';globalThis.adapter={readChoiceState,checkChoicePlan,applyChoice};',ctx);
const {readChoiceState,checkChoicePlan,applyChoice}=ctx.adapter;
function fixture({initial=[],multiple=true,knownSingle=false,aria=false,review=false,disabled=false,ignored=false,rerender=false}={}) {
 let selection=new Set(initial),clicks=0,current;
 function render(){
  current={classList:{contains:c=>(multiple&&c==='multipleChoice')||(knownSingle&&c==='question-common-abs-choice')},matches:()=>disabled,closest:()=>null,querySelectorAll:()=>options};
  const options=['A','B','C','D','E','F'].map(label=>({
   classList:{contains:c=>c==='isNotReview'?!review:c==='selected'?selection.has(label):false},
   matches:()=>false,closest:()=>null,getAttribute:name=>name==='aria-checked'&&aria?String(selection.has(label)):null,
   querySelector:()=>({textContent:label}),click(){clicks++;if(ignored)return;if(!multiple)selection=new Set([label]);else if(selection.has(label))selection.delete(label);else selection.add(label);if(rerender)render();}
  }));
 }
 render();return {get:()=>current,selected:()=>[...selection].sort(),clicks:()=>clicks};
}
let f=fixture({initial:['A','B'],rerender:true});
await applyChoice(f.get,['A','C','E','F']);assert.deepEqual(f.selected(),['A','C','E','F']);assert.equal(f.clicks(),4);
await applyChoice(f.get,['A','C','E','F']);assert.equal(f.clicks(),4);
console.log('PASS: add/remove selections; re-rendered nodes; repeated fill is idempotent');
f=fixture({multiple:false,aria:true,initial:['B']});await applyChoice(f.get,['C']);assert.deepEqual(f.selected(),['C']);assert.equal(f.clicks(),1);
assert.throws(()=>checkChoicePlan(f.get(),['A','C']),/多选/);
console.log('PASS: ARIA single-choice switches with one click; rejects multiple answers');
for(const config of [{review:true},{disabled:true},{multiple:false}]){f=fixture(config);await assert.rejects(()=>applyChoice(f.get,['A']));assert.equal(f.clicks(),0);}
f=fixture();assert.throws(()=>checkChoicePlan(f.get(),['Z']));assert.throws(()=>checkChoicePlan(f.get(),['A','A']));
console.log('PASS: review, disabled, unknown controls and invalid labels rejected before clicks');
f=fixture({ignored:true});await assert.rejects(()=>applyChoice(f.get,['A','C']),/未确认/);assert.equal(f.clicks(),1);
f=fixture();await assert.rejects(()=>applyChoice(f.get,['A'],()=>{throw Error('changed question')}),/changed question/);assert.equal(f.clicks(),0);
console.log('PASS: missing readback stops remaining clicks; changed-question guard');

f=fixture({multiple:false,knownSingle:true,rerender:true});
assert.equal(readChoiceState(f.get().querySelectorAll()[0],f.get()),false);
await applyChoice(f.get,['A']);
await applyChoice(f.get,['B']);
await applyChoice(f.get,['B']);
assert.deepEqual(f.selected(),['B']);
assert.equal(f.clicks(),2);
console.log('PASS: observed Unipus single-choice class switches A to B and avoids a repeat click');
