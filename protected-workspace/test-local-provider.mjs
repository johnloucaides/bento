import { createSyntheticLibrary } from "./local-provider.mjs";
function runTests(createSyntheticLibrary) {
  let passed = 0;
  function check(value, message) { if (!value) throw new Error(message); }
  function throws(fn) { let failed = false; try { fn(); } catch { failed = true; }
    check(failed, "expected rejection"); }
  function test(name, fn) { fn(); passed++; return name; }
  const fixtures = [
    { id:"deck-a", title:"Alpha", revision:"rev-a", readers:["alice","viewer"], inspectors:["alice"],
      objects:[{id:"slide",type:"slide",size:50,refs:["media"]},
        {id:"media",type:"image",size:800,refs:["slide"]}] },
    { id:"deck-b", title:"Beta", revision:"rev-b", readers:["bob"], inspectors:["bob"],
      objects:[{id:"font",type:"font",size:100,refs:[]}] },
  ];
  const tests = [];
  tests.push(test("catalog scopes results", () => {
    const p=createSyntheticLibrary(fixtures);
    check(p.list("alice").items.map(x=>x.id).join() === "deck-a","leak");
    check(p.list("bob").items.map(x=>x.id).join() === "deck-b","leak");
    check(p.list("other").items.length === 0,"leak");
    check(p.list("alice",{query:"Beta"}).items.length === 0,"search leak");
  }));
  tests.push(test("open exact revision, deny cross-workspace access", () => {
    const p=createSyntheticLibrary(fixtures);
    throws(()=>p.open("alice","deck-b","rev-b"));
    throws(()=>p.open("alice","deck-a","old"));
    throws(()=>p.open("alice","missing","rev-a"));
    check(p.open("alice","deck-a","rev-a").workspace.id==="deck-a","open");
  }));
  tests.push(test("inspector shows object graph and paginates cycles without recursion", () => {
    const p=createSyntheticLibrary(fixtures), {handle}=p.open("alice","deck-a","rev-a");
    const first=p.inspect(handle,{limit:1}), second=p.inspect(handle,{offset:first.next,limit:1});
    check(first.items[0].refs[0]==="media" && second.items[0].refs[0]==="slide","graph");
    check(second.next===null,"end");
    check(first.items[0].encryption==="not-implemented","false encryption");
    throws(()=>p.inspect(handle,{limit:101}));
  }));
  tests.push(test("diagnostic permission and forged handles denied", () => {
    const p=createSyntheticLibrary(fixtures);
    throws(()=>p.inspect(p.open("viewer","deck-a","rev-a").handle));
    throws(()=>p.inspect({}));
  }));
  tests.push(test("close and revoke invalidate sessions and catalog", () => {
    const p=createSyntheticLibrary(fixtures);
    const {handle}=p.open("alice","deck-a","rev-a");
    p.close(handle); throws(()=>p.inspect(handle));
    const a=p.open("alice","deck-a","rev-a").handle;
    p.revoke("alice"); throws(()=>p.inspect(a));
    throws(()=>p.open("alice","deck-a","rev-a"));
    check(p.list("alice").items.length===0,"revoked catalog");
  }));
  tests.push(test("separate client sees separate scoped workspace", () => {
    const p=createSyntheticLibrary(fixtures);
    const a=p.open("alice","deck-a","rev-a").handle,b=p.open("bob","deck-b","rev-b").handle;
    check(p.inspect(a).items.length===2 && p.inspect(b).items[0].id==="font","scope");
    p.close(a); check(p.inspect(b).items.length===1,"unrelated close");
  }));
  tests.push(test("returned descriptors and references cannot mutate fixtures", () => {
    const p=createSyntheticLibrary(fixtures);
    const a=p.open("alice","deck-a","rev-a").handle;
    p.list("alice").items[0].title="altered";
    p.inspect(a).items[0].refs.push("foreign");
    check(p.list("alice").items[0].title==="Alpha","descriptor alias");
    check(p.inspect(a).items[0].refs.length===1,"reference alias");
  }));
  tests.push(test("bad fixtures and pagination rejected", () => {
    throws(()=>createSyntheticLibrary([fixtures[0],fixtures[0]]));
    throws(()=>createSyntheticLibrary([{...fixtures[0],objects:[{id:"s",type:"slide",size:1,refs:["missing"]}]}]));
    const p=createSyntheticLibrary(fixtures);
    throws(()=>p.list("alice",{offset:-1})); throws(()=>p.list("alice",{limit:0}));
  }));
  tests.push(test("provider never claims persistence, encryption or remote support", () => {
    const c=createSyntheticLibrary(fixtures).capabilities;
    check(!c.remote && !c.persistence && !c.encryption && !c.securityBoundary,"false capability");
  }));
  return {passed,tests};
}
const result = runTests(createSyntheticLibrary);
console.log(JSON.stringify(result, null, 2));
