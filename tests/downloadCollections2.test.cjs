const test = require("node:test");
const assert=require("node:assert/strict"),fs=require("node:fs"),vm=require("node:vm"),ts=require("typescript");
test("collection registry preserves original membership after shared offline deletion and restarts",async()=>{
  const db=new Map(),exports={};
  const code=ts.transpileModule(fs.readFileSync("src/lib/downloadCollections.ts","utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
  const makeStore=()=>{const exports={};vm.runInNewContext(code,{exports,require:n=>n==="./audioStorage"?{collectionStorage:{list:async()=>[...db.values()],save:async c=>db.set(c.id,structuredClone(c)),clear:async()=>db.clear()}}:{getDefaultArtworkFallbackUrl:()=>""},Map,Set,Date,Promise});return exports.downloadCollections};
  const store=makeStore(),song=id=>({id,title:id,artist:"Test",album:"Test",coverUrl:"",duration:1});
  await store.hydrate();await store.registerGroup({kind:"playlist",id:"playlist:A",title:"A"},[song("shared"),song("unique"),song("not-downloaded")]);
  await store.registerGroup({kind:"album",id:"album:B",title:"B"},[song("shared")]);
  const remove=await store.releaseCollection("playlist:A",["shared","unique"]);
  assert.deepEqual(Array.from(remove),["unique"]);
  await store.purgeTrack("unique");
  const restarted=makeStore();await restarted.hydrate();
  const a=restarted.getSnapshot().find(c=>c.id==="playlist:A");
  assert.deepEqual(Array.from(a.trackIds),["shared","unique","not-downloaded"]);
  assert.ok(a.excludedTrackIds.includes("shared"));assert.ok(a.excludedTrackIds.includes("unique"));
});
