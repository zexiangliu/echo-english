const {test}=require('node:test');
const assert=require('node:assert/strict');
const assembly=require('../extension/assembly.js');
const api=require('../extension/audio-export.js');
const voice=(id,start,end,capturedEnd=end)=>({id,start,end,capturedEnd,cueKey:`${start}-${end}`,createdAt:Number(id),capture:'vocal',speed:1,label:'段落'});
const groups=(takes,duration,cues=[],saved=[])=>{const rows=assembly.buildRows(takes,duration,saved,api);return {rows,groups:assembly.groupRows(rows,takes,cues)};};

test('same paragraph versions with subsecond recorded-end differences produce one display card',()=>{
 const takes=[voice('1',0,38),voice('2',0,38,37.97),voice('3',0,38,37.94)];
 const value=groups(takes,38);
 assert.equal(value.rows.length,3);assert.equal(value.groups.length,1);
 assert.deepEqual(value.groups[0].candidates.map(t=>t.id),['3','2','1']);
 assert.equal(value.groups[0].members.length,3);
});
test('lyric-linked early starts are collected into the same paragraph without discarding audio',()=>{
 const takes=[voice('1',.7,38),voice('2',1,38)];
 const value=groups(takes,40,[{start:1,end:18},{start:18,end:38}]);
 assert.deepEqual(value.groups.map(g=>[g.start,g.end]),[[0,38],[38,40]]);
 assert.equal(value.groups[0].label,'第 1–2 句');
 assert.deepEqual(assembly.candidateSelection(value.groups[0],'1').map(s=>[s.start,s.end,s.takeId]),[[0,.7,null],[.7,1,'1'],[1,38,'1']]);
});
test('same practice paragraph keeps versions together despite different lead edges without lyrics',()=>{
 const takes=[{...voice('1',0,10),cueKey:'paragraph-1-8'},{...voice('2',1.2,10),cueKey:'paragraph-1-8'}];
 const value=groups(takes,10);
 assert.equal(value.groups.length,1);assert.equal(value.groups[0].members.length,2);
 assert.deepEqual(assembly.candidateSelection(value.groups[0],'1').map(s=>s.takeId),['1','1']);
});
test('real paragraph overlaps remain independently selectable',()=>{
 const value=groups([voice('1',0,10),voice('2',6,16)],20);
 assert.deepEqual(value.groups.map(g=>[g.start,g.end]),[[0,6],[6,10],[10,16],[16,20]]);
 assert.deepEqual(value.groups[1].candidates.map(t=>t.id),['2','1']);
});
test('grouping never changes stored mixed versions, excluded tails or local adjustment anchors',()=>{
 const takes=[voice('1',0,10),voice('2',0,10,9.9)];
 const saved=[{start:0,end:9.9,choice:'1',enabled:true,adjustments:[{takeId:'1',volume:.8,delayMs:30}]},{start:9.9,end:10,choice:'1',enabled:true}];
 const {rows}=groups(takes,10,[],saved),before=assembly.choices(rows);
 const beforePlan=api.selectionPlan(takes,10,assembly.selections(rows));
 assembly.groupRows(rows,takes,[{start:0,end:10}]);
 assert.deepEqual(assembly.choices(rows),before);
 assert.deepEqual(api.selectionPlan(takes,10,assembly.selections(rows)),beforePlan);
 assert.equal(assembly.selections(rows)[0].adjustmentEnd,9.9);
});
test('candidate audition leaves unavailable tail silent and does not extend or modify recordings',()=>{
 const takes=[voice('1',0,10),voice('2',0,10,8)];
 const {rows,groups:display}=groups(takes,10),before=assembly.choices(rows);
 const selection=assembly.candidateSelection(display[0],'2');
 assert.deepEqual(selection.map(s=>[s.start,s.end,s.takeId]),[[0,8,'2'],[8,10,null]]);
 assert.deepEqual(api.selectionPlan(takes,10,selection).gaps,[{start:8,end:10}]);
 assert.deepEqual(assembly.choices(rows),before);
 const clip=assembly.candidateSelection(display[0],'2',5,9);
 assert.deepEqual(clip.map(s=>[s.start,s.end,s.takeId]),[[5,8,'2'],[8,9,null]]);
});
test('short lyrics retain their separate paragraph boundaries and source times remain untouched',()=>{
 const takes=[voice('1',0,.2),voice('2',.2,.4)];
 const value=groups(takes,.4,[{start:0,end:.2},{start:.2,end:.4}]);
 assert.deepEqual(value.groups.map(g=>[g.start,g.end]),[[0,.2],[.2,.4]]);
});

test('grouped UI chooses and auditions the same real ranges, persists them and opens precise adjustments',async()=>{
 class Element{
  constructor(){this.children=[];this.style={};this.dataset={};this.value='';this.attrs={};}
  append(...items){this.children.push(...items);} replaceChildren(...items){this.children=items;}
  setAttribute(key,value){this.attrs[key]=value;} getAttribute(key){return this.attrs[key];} removeAttribute(){} focus(){} load(){} pause(){} async play(){}
 }
 const nodes=new Map(),view={getElementById(id){if(!nodes.has(id))nodes.set(id,new Element());return nodes.get(id);}},$=id=>view.getElementById(id);
 const calls=[],changes=[];
 const env={EchoAudioExport:api,EchoBackingPitch:require('../extension/backing-pitch.js'),EchoVocalEffects:require('../extension/vocal-effects.js'),URL:{createObjectURL:()=> 'blob:preview',revokeObjectURL(){}}};
 const ui=assembly.attach({view,doc:{createElement:()=>new Element()},env,onRender:async value=>{calls.push(value);return {blob:new Blob()};},onChange:value=>changes.push(value)});
 const takes=[voice('1',0,10),voice('2',0,10,9.97)];
 ui.open({takes,duration:10,cues:[{start:0,end:10}]});
 const card=$('assemblyEditorList').children[0];
 assert.equal($('assemblyEditorList').children.length,1);assert.equal($('assemblyEditorTimeline').children.length,1);
 const details=card.children[2];assert.equal(details.open,undefined);assert.match(details.children[0].textContent,/精确选段/);
 const newer=card.children[1].children[0];
 await newer.children[1].onclick();
 assert.deepEqual(calls[0].selection.map(s=>s.takeId),['2',null]);assert.equal(changes.length,0);
 $('assemblyUseAudition').onclick();assert.equal(changes.length,1);assert.equal($('assemblyUseAudition').disabled,true);
 await $('assemblyPreview').onclick();assert.deepEqual(calls.at(-1).selection,calls[0].selection);
 card.children[0].children[2].onclick();assert.equal($('assemblyAdjustDialog').open,true);assert.equal($('assemblyLocalScope').value,'take');
 $('assemblyLocalVolume').value='120';$('assemblyLocalVolume').onchange();
 assert.equal(changes.at(-1)[0].adjustments[0].volume,1.2);
 assert.equal(takes[1].effects,undefined);ui.close();
});
