// Dataview 自定义视图。两个面板只读原笔记，按 Obsidian 解析后的文件路径归属。
const root = dv.container.ownerDocument.createElement("div");
dv.container.appendChild(root);
return (async () => {
  const project = dv.current().file;
  const tasks = input.panel === "tasks";
  if (project.path.startsWith("90-系统/模板/")) {
    root.textContent = tasks ? "插入专项笔记后显示关联待办。" : "插入专项笔记后显示关联日记。";
    return;
  }
  const daily = /^10-日记\/(?:.*\/)?(\d{4}-\d{2}-\d{2})\.md$/;
  const legacy = {管理:"想法", 资源:"信息"};
  const tag = /(?<![\p{L}\p{N}_/#\\-])#(信息|沟通|决策|风险|想法|管理|资源)(?![\p{L}\p{N}_-])(?:\/[\p{L}\p{N}_/-]+)?/gu;
  const tokens = /!?(?:\[\[([^\]]+)\]\]|\[([^\]]+)\]\(([^)]+)\))|`([^`]+)`|https?:\/\/[^\s<>，。；、）]+/g;
  const clean = text => text.replace(tokens, " ");
  const bullet = /^(?:[-*+]|\d+[.)])\s+/;
  const category = tasks ? ["全部","个人","委派","等待"] : ["全部","信息","沟通","决策","风险","想法"];
  const tint = {个人:"blue",委派:"purple",等待:"orange",信息:"blue",沟通:"cyan",决策:"purple",风险:"red",想法:"pink"};
  const iso = value => value?.toISODate?.() || "";
  const today = iso(dv.date("today"));
  const cache = dv.app.metadataCache;

  // 使用缓存中的链接位置。相近文件名、别名、标题锚点、代码里的示例不会凭文本误匹配。
  function projectRefs(path) {
    const file = dv.app.vault.getAbstractFileByPath(path);
    const refs = new Map();
    if (!file) return refs;
    for (const link of cache.getFileCache(file)?.links || []) {
      const target = link.link.split("#")[0];
      if (!target) continue;
      const dest = cache.getFirstLinkpathDest(target, path)?.path;
      if (!dest || !(dest === project.path || dest.startsWith("20-专项/"))) continue;
      const n = link.position.start.line;
      if (!refs.has(n)) refs.set(n, new Set());
      refs.get(n).add(dest);
    }
    return refs;
  }

  async function collect(path) {
    const date = daily.exec(path)?.[1];
    const page = dv.page(path);
    if (!page || (!tasks && !date)) return [];
    const taskRows = new Map();
    if (tasks) {
      for (const t of page.file.tasks) {
        if ([" ", "/"].includes(t.status) && t.text.includes("task")) taskRows.set(t.line,t);
      }
      if (!taskRows.size) return [];
    }
    const source = await dv.io.load(path);
    if (source == null) throw Error("未读取 " + path);
    const links = projectRefs(path);
    const lines = source.replace(/^\uFEFF/,"").split(/\r?\n/);
    const output = [];
    let inMeetings=false, meeting="", inherited=false, fence="", comment=false;
    let item=null, skip=null;
    for (let n=0; n<lines.length; n++) {
      if (n===0 && lines[0].trim()==="---") {
        const end=lines.findIndex((s,i)=>i>0 && /^(---|\.\.\.)\s*$/.test(s));
        if (end>0) {n=end;continue;}
      }
      let line=lines[n].replace(/^(?:\s*>[ \t]?)+/,"");
      const block=line.trimStart().match(/^(`{3,}|~{3,})/);
      if (fence) { if (block?.[1].startsWith(fence)) fence=""; continue; }
      if (block) { fence=block[1]; continue; }
      line=line.split("%%").map((part,i)=>{if(i)comment=!comment;return comment?"":part;}).join("");
      const s=line.trim();
      if (!s) { if (item) item.gap=true; continue; }
      const h=s.match(/^(#{1,6})\s+(.+)/);
      const refs=links.get(n);
      if (h) {
        skip=null;
        item=null;
        if (h[1].length<=2) {
          inMeetings=h[1].length===2 && h[2].includes("会议记录");
          meeting=""; inherited=false;
        } else if (h[1].length===3) {
          meeting=inMeetings ? h[2] : "";
          inherited=!!meeting && !!refs?.has(project.path);
        }
        continue;
      }
      if (meeting && /^(?:关联项目|关联专项)\s*[:：]/.test(s)) {
        inherited=!!refs?.has(project.path);
        item=null;skip=null;continue;
      }
      // 显式项目链接优先于整场会议。专项自己的待办不必再写指向自己的链接。
      const matches=refs ? refs.has(project.path) : (inherited || path===project.path);
      const body=s.replace(bullet,"");
      const row={path,date,meeting,n,body,more:[]};
      if (tasks) {
        const task=taskRows.get(n);
        if (!matches || !task) continue;
        const tags=["委派","等待"].filter(k=>task.tags.includes("#"+k));
        const due=iso(task.due), plan=iso(task.scheduled);
        output.push({...row, tags:tags.length?tags:["个人"], due, plan,
          body:body.replace(/^\[.\]\s*/u,"").replace(/(^|\s)#(?:task|委派|等待)(?=\s|$)/g," ").trim()});
        continue;
      }
      const level=line.match(/^\s*/)[0].replace(/\t/g,"    ").length;
      if (skip!==null && level>skip) continue;
      skip=null;
      if ((bullet.test(s) && /^\[.\](?:\s|$)/u.test(body)) || /(?:^|\s)#task(?=\s|$)/i.test(clean(body))) {
        skip=level;
        if (item && level<=item.level) item=null;
        continue;
      }
      const tags=[...new Set(Array.from(clean(body).matchAll(tag),m=>legacy[m[1]]||m[1]))];
      if (tags.length) {
        item=matches ? {...row,tags,level} : null;
        if(item) output.push(item);
      } else if (item) {
        if (level<item.level || (level===item.level && (bullet.test(s)||item.gap)) || (refs && !matches)) {
          item=null;
        } else {
          item.more.push(s);
          item.gap=false;
        }
      }
    }
    return output;
  }

  const sources=new Set([project.path]);
  for (const link of project.inlinks) sources.add(link.path);
  const paths=[...sources].filter(path=>!path.startsWith("90-系统/") && (tasks || daily.test(path)));
  const rows=[], failed=[];
  for(let i=0;i<paths.length;i+=8) {
    const batch=await Promise.all(paths.slice(i,i+8).map(path=>collect(path).catch(()=>{
      failed.push(path);return [];
    })));
    for(const result of batch)rows.push(...result);
  }
  const byDate=(a,b)=>(a||"9999-12-31").localeCompare(b||"9999-12-31");
  rows.sort((a,b)=>(tasks ? byDate(a.due,b.due)||byDate(a.plan,b.plan) : b.date.localeCompare(a.date))
    || a.path.localeCompare(b.path)||a.n-b.n);

  const el=(p,t,text="",css="")=>{
    const node=p.ownerDocument.createElement(t);
    node.textContent=text;
    node.style.cssText=css;
    p.appendChild(node);
    return node;
  };
  const muted="font-size:.84em;color:var(--text-muted)";
  function link(p,label,target,source,line) {
    const a=el(p,"a",label);
    a.href="#"; a.title=target;
    a.onclick=e=>{
      e.preventDefault();e.stopPropagation();
      const state=line==null ? {} : {eState:{line}};
      dv.app.workspace.openLinkText(target,source,e.ctrlKey||e.metaKey,state);
    };
  }
  function inline(parent,text,path,strip=false) {
    const add=s=>el(parent,"span",strip?s.replace(tag,""):s);
    let last=0;
    for(const m of text.matchAll(tokens)){
      add(text.slice(last,m.index));last=m.index+m[0].length;
      if(m[1]){
        const [dest,alias]=m[1].split("|");
        link(parent,alias||dest.split("/").pop(),dest,path);
      }else if(m[4]) el(parent,"code",m[4]);
      else {
        const target=m[3]||m[0], label=m[2]||target;
        if(/^https?:\/\//i.test(target)){
          const a=el(parent,"a",label);a.href=target;a.rel="noopener noreferrer";a.target="_blank";
        }else if(!/^[a-z][\w+.-]*:/i.test(target)){
          let dest=target;
          try { dest=decodeURIComponent(target); } catch {}
          link(parent,label,dest,path);
        }else el(parent,"span",label);
      }
    }
    add(text.slice(last));
  }

  if(failed.length) el(root,"div","未能读取 "+failed.length+" 篇笔记",muted).title=failed.join("\n");
  if(!rows.length){
    el(root,"div",tasks ? "暂无待办。在这里写任务，或在其他笔记的任务行中链接本专项。" :
      "暂无动态。在日记中输入 #信息，再用内部链接关联本专项。",muted);
    return;
  }
  const bar=el(root,"div","","display:flex;gap:6px;flex-wrap:wrap;margin:0 0 10px");
  const groups=category.map(k=>k==="全部"?rows:rows.filter(r=>r.tags.includes(k)));
  const buttons=category.map((k,i)=>{
    const b=el(bar,"button",k+" "+groups[i].length,"font-size:.85em;cursor:pointer;height:30px");
    b.onclick=()=>draw(i);
    return b;
  });
  const list=el(root,"div");
  function draw(idx,limit=12){
    list.replaceChildren();
    buttons.forEach((b,i)=>{b.classList.toggle("mod-cta",idx===i);b.setAttribute("aria-pressed",String(idx===i));});
    const items=groups[idx];
    if(!items.length)el(list,"div","此分类暂无记录。",muted);
    for(const r of items.slice(0,limit)){
      const box=el(list,"div","","border-bottom:1px solid var(--background-modifier-border);padding:9px 0;overflow-wrap:anywhere");
      const meta=el(box,"div","",muted+";display:flex;flex-wrap:wrap;gap:8px;align-items:center");
      for(const k of r.tags) el(meta,"span",k,"font-weight:600;color:var(--color-"+tint[k]+",var(--text-normal))");
      if(r.due && r.due<today)el(meta,"span","已逾期","color:var(--color-red)");
      if(r.due===today)el(meta,"span","今日截止","color:var(--color-orange)");
      link(meta,r.date||r.path.split("/").pop().replace(/\.md$/,""),r.path,project.path,r.n);
      if(r.meeting)inline(meta,r.meeting,r.path);
      inline(el(box,"div"),r.body,r.path,!tasks);
      if(r.more.length){
        const d=el(box,"details","",muted);
        el(d,"summary","展开详情","cursor:pointer");
        for(const s of r.more)inline(el(d,"div"),s,r.path);
      }
    }
    if(items.length>limit)el(list,"button","显示更多 · 余 "+(items.length-limit)+" 条","margin-top:10px").onclick=()=>draw(idx,limit+12);
  }
  draw(0);
})().catch(error => {
  root.textContent="专项面板加载失败 · " + error.message;
});
