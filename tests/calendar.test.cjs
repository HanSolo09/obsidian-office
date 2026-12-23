const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const read = name=>fs.readFileSync(path.join(__dirname,"..",name),"utf8");
const view = new Function("dv","input","Date","setInterval","clearInterval",read("90-系统/组件/calendar.js"));
const day = "2026-12-23";
const ms = t=>Date.parse(day+"T"+t+":00+08:00");
const data = (from,to,title,id="1")=>({id,title,start:new Date(ms(from)).toISOString(),end:new Date(ms(to)).toISOString()});
class Node {
  constructor(tag) { this.tag=tag; this.children=[];this.isConnected=true; }
  appendChild(n) {this.children.push(n);}
  replaceChildren(...nodes) {this.children=nodes;}
  setAttribute(key,value) {this[key]=value;}
  set textContent(t){this.text=t;}
  get textContent(){return this.tag==="style" ? "" : (this.text||"")+this.children.map(c=>c.textContent).join(" ");}
  all(tag){return this.children.flatMap(c=>[...(c.tag===tag?[c]:[]),...c.all(tag)]);}
}
async function render(mode,name=day) {
  const now = ms("09:15");
  const files = {};
  const set = (key,json)=>files["80-数据/日程/"+key+".json"] = JSON.stringify(json);
  function put(key,events) {set(key,{date:key,events});}
  for (let i=21; i<=27; i++) put("2026-12-"+i,[]);
  set("sync-status",{ok:true,lastSuccess:new Date(now).toISOString()});
  put(day,[
    {...data("10:00","11:00","会议甲"),url:"javascript:alert(1)",meetingUrl:"https://example.invalid/join"},
    data("09:00","10:30","会议乙","2"),
    data("08:00","08:30","会议丙","3")
  ]);
  const root = new Node("root");
  root.ownerDocument={createElement:t=>new Node(t),createDocumentFragment:()=>new Node("fragment")};
  const clock = {now};
  const dv = {current:()=>({file:{name}}), container:root, component:{register:f=>clock.stop=f},
    app:{vault:{adapter:{exists:p=>p in files, read:p=>files[p]}}}};
  await view(dv,{mode},class extends Date {static now(){return clock.now;}},
    fn=>{clock.tick=fn;return 15;}, id=>{assert.equal(id,15);clock.cleared=true;});
  return {root,clock,set,put};
}
test("只分发公共视图，保留原章节",()=>{
  const manifest=JSON.parse(read("managed.json"));
  assert.equal(manifest.filter(x=>x.endsWith("/calendar.js")).length,1);
  assert(!manifest.some(x=>x.includes("80-数据") || x.startsWith("calendar/")));
  assert.match(read("00-工作台/工作看板.md"),/mode: "week"[\s\S]*## 01 管理关注/);
  assert.match(read("90-系统/模板/日记模板.md"),/mode: "day"[\s\S]*## 01　待办任务/);
});
test("日记日期固定，排序、冲突、链接、倒计时和卸载",async()=>{
  const {root,clock} = await render("day");
  const rows = root.all("tr").slice(1);
  assert.equal(rows.length,3);
  assert.match(rows[0].className,/cal-past/);
  assert.match(rows[1].className,/cal-now/);
  assert.match(rows[1].textContent,/冲突/);
  assert.match(rows[2].textContent,/会议甲/);
  assert.equal(root.all("a").length,1);
  assert.equal(root.all("a")[0].href,"https://example.invalid/join");
  assert.match(root.textContent,/下一场还有 45 分钟/);
  clock.now = ms("09:30");
  await clock.tick();
  assert.match(root.textContent,/下一场还有 30 分钟/);
  clock.now = ms("09:45")+86400000;
  await clock.tick();
  assert.match(root.textContent,/会议乙/);
  assert.doesNotMatch(root.textContent,/下一场/);
  clock.stop();
  assert(clock.cleared);
});
test("周切换，周末隐藏，保持折叠，跨日切换",async()=>{
  const {root,clock} = await render("week");
  assert.equal(root.all("details").length,5);
  const today=root.all("details")[2];
  assert(today.open);
  today.open=false;
  today.ontoggle();
  await root.all("button")[0].onclick();
  assert.match(root.textContent,/12\/14 – 12\/20/);
  await root.all("button")[2].onclick();
  assert.match(root.textContent,/12\/28 – 01\/03/);
  await root.all("button")[1].onclick();
  assert.equal(root.all("details")[2].open,false);
  clock.now+=86400000;
  await clock.tick();
  assert(root.all("details")[3].open);
});
test("未同步、空日程、异常数据、同步失败及模板预览",async()=>{
  assert.match((await render("day","日记模板")).root.textContent,/创建日期日记/);
  assert.match((await render("day","2026-12-30")).root.textContent,/未同步/);
  const {root,clock,put,set}=await render("day","2026-12-24");
  assert.match(root.textContent,/当天暂无会议/);
  put("2026-12-24",[{}]);
  await clock.tick();
  assert.match(root.textContent,/数据异常/);
  const row = data("23:00","23:59","<img>跨天");
  row.end = "2026-12-24T00:30:00+08:00";
  put("2026-12-24",[row]);
  set("sync-status",{ok:false});
  await clock.tick();
  assert.match(root.textContent,/00:00–00:30/);
  assert.match(root.textContent,/同步失败/);
  assert.equal(root.all("img").length,0);
});
