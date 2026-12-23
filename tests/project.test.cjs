// 仅模拟 Dataview 视图与 Obsidian 链接索引，不读取个人笔记。
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const test = require("node:test");
const read = name => fs.readFileSync(path.join(__dirname, "..", name), "utf8");
const view = new Function("dv", "input", read("90-系统/组件/project.js"));
const p = "20-专项/专项甲.md", other="20-专项/专项甲二期.md";
const diary="10-日记/2026-12-23.md";
const files = {
  [p]: "- [ ] #task 整理台账",
  [other]: "",
  "旧档/专项甲.md":"",
  "会后笔记.md":"- [/] #task #等待 [[专项甲]] 等回复\n- #信息 [[专项甲]] 非日记",
  "10-日记/2025-01-02.md":"- #管理 [[专项甲]] 旧记录\n- #资源 [[专项甲]] 参考资料",
  [diary]:[
    "---","备注: '#信息 [[专项甲]] 不收录'","---",
    "## 02　工作记录 · Work Log",
    "- #沟通 #风险 [[20-专项/专项甲#重点|甲别名]] 资源未确认",
    "  - 详情内容",
    "- #信息 [[专项甲]] [[专项甲二期]] 两个专项",
    "- #信息 [[旧档/专项甲]] 路径不同",
    "- #风险 [[专项甲二期]] 近似名称",
    "- #决策 `[[专项甲]]` 示例",
    "- [ ] #task #委派 [[专项甲]] 核对进展",
    "- [x] #task [[专项甲]] 已处理",
    "## 03　会议记录 · Meetings",
    "### 例会 [[专项甲]]",
    "#### 会议结论",
    "- #决策 先验证",
    "- [ ] #task 跟进窗口",
    "- [ ] #task [[专项甲二期]] 另一项工作",
    "- #风险 [[专项甲二期]] 另一项风险",
    "- #信息 [[示例成员]] 分工明确",
    "### 下场会",
    "- #决策 不继承",
    "### 例会二",
    "关联项目：[[专项甲]]",
    "- #想法 独立讨论",
    "- [ ] #task #风险 暂不纳入信息",
    "  - #信息 子任务说明",
    "```text","- #信息 代码示例","```",
    "## 04　技术学习与思考 · Research",
    "- #信息 学习记录未关联"
  ].join("\n")
};
class Element {
  constructor(tag) {
    this.tag=tag; this.nodes=[]; this.style={}; this.classList={toggle(){}};
    this.ownerDocument={createElement:t=>new Element(t)};
  }
  set textContent(v){this.value=v;this.nodes=[];}
  get textContent(){return (this.value||"")+this.nodes.map(n=>n.textContent).join(" ");}
  appendChild(n){this.nodes.push(n);}
  replaceChildren(){this.nodes=[];}
  setAttribute(k,v){this[k]=v;}
  all(tag){return this.nodes.flatMap(n=>[...(n.tag===tag?[n]:[]),...n.all(tag)]);}
}
async function render(panel,active=p) {
  const container=new Element("root"), opened=[];
  const lines = f=>files[f].split("\n");
  const dv={
    container,
    current:()=>({file:{path:active,inlinks:Object.keys(files).map(path=>({path}))}}),
    date:()=>({toISODate:()=>"2026-12-23"}),
    io:{load:async f=>files[f]},
    page:f=>({file:{tasks:lines(f).flatMap((s,line)=>{
      const hit=s.match(/^- \[(.)\] (.*)/);
      return hit?[{line,status:hit[1],text:hit[2],tags:s.match(/#[^ ]+/g)||[]}]:[];
    })}}),
    app:{
      vault:{getAbstractFileByPath:f=>f},
      workspace:{openLinkText:(...a)=>opened.push(a)},
      metadataCache:{
        getFileCache:f=>({links:lines(f).flatMap((s,line)=>
          [...s.replace(/`[^`]*`/g,"").matchAll(/\[\[([^|\]]+)(?:\|.*?)?\]\]/g)]
            .map(m=>({link:m[1],position:{start:{line}}})))}),
        getFirstLinkpathDest:target=>({path:target.includes("/")?target+".md":
          target==="示例成员"?"30-人员/示例成员.md":"20-专项/"+target+".md"})
      }
    }
  };
  await view(dv,{panel});
  assert.doesNotMatch(container.textContent,/加载失败|未能读取/);
  return {container,opened};
}
test("模板与部署清单",()=>{
  const manifest=JSON.parse(read("managed.json"));
  for(const name of manifest)assert.ok(read(name).length);
  const template=read("90-系统/模板/专项模板.md");
  assert.ok(template.startsWith("---\n类型: 专项"));
  assert.equal((template.match(/^## /gm)||[]).length,5);
  for(const panel of ["tasks","timeline"])
    assert.ok(template.includes('await dv.view("90-系统/组件/project", { panel: "'+panel+'" })'));
  assert.ok(manifest.includes("90-系统/组件/project.js"));
  assert.ok(manifest.includes("90-系统/模板/专项模板.md"));
  assert.ok(!manifest.some(name=>name.startsWith("20-专项/")));
});
test("待办按行、会议和本页关联，支持委派、等待和跳回原文", async()=>{
  const {container:c,opened}=await render("tasks");
  assert.deepEqual(c.all("button").map(x=>x.textContent),["全部 5","个人 3","委派 1","等待 1"]);
  assert.match(c.textContent,/整理台账/);
  assert.match(c.textContent,/跟进窗口/);
  assert.doesNotMatch(c.textContent,/已处理|另一项工作/);
  c.all("button")[2].onclick();
  assert.match(c.textContent,/核对进展/);
  assert.doesNotMatch(c.textContent,/等回复/);
  c.all("a").find(a=>a.textContent==="2026-12-23").onclick({preventDefault(){},stopPropagation(){}});
  assert.equal(opened[0][0],diary);
  assert.equal(opened[0][3].eState.line,files[diary].split("\n").findIndex(s=>s.includes("核对进展")));
});
test("只读日记，五类动态、旧标签、多标签、别名、跨专项和会议继承",async()=>{
  const {container:c}=await render("timeline");
  assert.deepEqual(c.all("button").map(x=>x.textContent),["全部 7","信息 3","沟通 1","决策 1","风险 1","想法 2"]);
  for(const key of ["甲别名","详情内容","先验证","两个专项","分工明确","独立讨论","旧记录","参考资料"])assert.ok(c.textContent.includes(key));
  assert.doesNotMatch(c.textContent,/不收录|另一项风险|不继承|路径不同|近似名称|非日记|未关联|纳入信息|子任务说明|代码示例/);
  c.all("button")[4].onclick();
  assert.match(c.textContent,/资源未确认/);
  assert.doesNotMatch(c.textContent,/两个专项/);
  const {container:d}=await render("timeline",other);
  assert.match(d.textContent,/另一项风险/);
  assert.match(d.textContent,/两个专项/);
  assert.doesNotMatch(d.textContent,/先验证/);
});
test("模板预览不会扫描日记或显示其他项目数据",async()=>{
  const {container}=await render("tasks","90-系统/模板/专项模板.md");
  assert.match(container.textContent,/插入专项笔记/);
});
