const test = require("node:test");
const assert = require("node:assert/strict");
const fs=require("node:fs"), vm=require("node:vm"), ts=require("typescript");
function load(file) {
  const exports={};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file,"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText,{exports,Map,Set,Math,Promise});
  return exports;
}
const {miniSwipeTargets,miniSwipeCommit}=load("src/lib/miniSwipe.ts");
const {bulkDownloadSummary}=load("src/lib/bulkDownloadSummary.ts");
const song=(id,fileSize)=>({id,title:id,fileSize});
test("mini swipe resolves the actual queued neighbor, excluding unavailable offline songs",()=>{
  const q=[song("a"),song("b"),song("c"),song("d")];
  const targets=miniSwipeTargets(q,1,true,new Set(["a","b","d"]),false,false,false);
  assert.equal(targets.prev.id,"a");assert.equal(targets.next.id,"d");
  assert.equal(miniSwipeCommit(-100,220,false,targets).id,"d");
  assert.equal(miniSwipeCommit(-100,220,true,targets),null);
  assert.equal(miniSwipeCommit(-20,220,false,targets),null);
});
test("shuffle preview commits the selected random destination; repeat wraps",()=>{
  const q=[song("a"),song("b"),song("c")];
  const shuffled=miniSwipeTargets(q,0,false,new Set(),true,false,false,()=>.99);
  assert.equal(shuffled.next.id,"c");assert.equal(miniSwipeCommit(-100,200,false,shuffled).id,"c");
  assert.equal(miniSwipeTargets(q,2,false,new Set(),false,false,true).next.id,"a");
});
test("bulk summary uses deduplicated real records and known bytes, not invented sizes",()=>{
  const tracks=[song("a",100),song("a",100),song("b",200),song("c",300)];
  const result=bulkDownloadSummary(tracks,{records:[{id:"a"}],jobs:[{id:"b",status:"paused"}]});
  assert.equal(result.total,3);assert.equal(result.completed,1);assert.equal(result.pending,1);assert.equal(result.remaining,1);assert.equal(result.size,300);
  assert.equal(bulkDownloadSummary([song("x")],{records:[],jobs:[]}).size,null);
});
