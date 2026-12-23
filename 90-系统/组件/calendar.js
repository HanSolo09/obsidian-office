// Dataview 只读视图。时间和日期边界均按北京时间计算，不依赖系统时区。
return (async () => {
  const week = input.mode === "week";
  const fileDay = week ? "" : dv.current()?.file?.name;
  const minute = 60000, day = 1440 * minute, offset = 480 * minute;
  const local = ms => new Date(ms + offset).toISOString();
  const date = ms => local(ms).slice(0, 10);
  const clock = ms => local(ms).slice(11, 16);
  const midnight = key => Date.parse(key + "T00:00:00+08:00");
  const short = key => key.slice(5).replace("-", "/");
  const duration = ms => {
    const m = Math.round(ms / minute);
    return m >= 60 ? Math.floor(m / 60) + "h" + (m % 60 ? " " + m % 60 + "m" : "") : m + "m";
  };
  const doc = dv.container.ownerDocument;
  const el = (parent, tag, cls, text) => {
    const node = doc.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    parent.appendChild(node);
    return node;
  };
  const root = el(dv.container, "div", "office-cal");
  if (!week && (!/^\d{4}-\d{2}-\d{2}$/.test(fileDay) ||
      !Number.isFinite(midnight(fileDay)) || date(midnight(fileDay)) !== fileDay)) {
    root.textContent = "创建日期日记后显示对应日程。";
    return;
  }
  el(root, "style", "", `
    .office-cal {font-size:.91em; font-variant-numeric:tabular-nums; container-type:inline-size}
    .office-cal .cal-bar,.office-cal .cal-row,.office-cal .cal-meta {
      display:flex; align-items:center; gap:8px; flex-wrap:wrap; padding:6px 0}
    .office-cal .cal-meta,.office-cal .cal-bar {justify-content:space-between; color:var(--text-muted); font-size:.92em}
    .office-cal .cal-tabs {display:flex; gap:4px}
    .office-cal .cal-tabs button {font-size:.95em; height:26px; padding:0 9px}
    .office-cal .cal-day {border-bottom:1px solid var(--background-modifier-border); margin:0}
    .office-cal .cal-day summary {display:flex; cursor:pointer; align-items:center; gap:8px; padding:8px 0; list-style:none}
    .office-cal .cal-day summary::before {content:"▸"; color:var(--text-muted)}
    .office-cal .cal-day[open] summary::before {content:"▾"}
    .office-cal .cal-count {margin-left:auto; font-size:.9em; font-weight:400; color:var(--text-muted)}
    .office-cal .cal-today {color:var(--text-accent); font-weight:600}
    .office-cal .cal-row {padding:6px 4px; align-items:baseline; flex-wrap:nowrap}
    .office-cal .cal-time {white-space:nowrap; font-size:.92em}
    .office-cal .cal-name {min-width:0; flex:1; overflow-wrap:anywhere}
    .office-cal .cal-badge {display:inline-block; margin-left:6px; font-size:.85em; color:var(--text-accent)}
    .office-cal .cal-warn {color:var(--text-warning,var(--color-orange))}
    .office-cal .cal-past, .office-cal .cal-past a {color:var(--text-muted)}
    .office-cal .cal-now {background:var(--background-modifier-hover); box-shadow:inset 3px 0 var(--interactive-accent);font-weight:600}
    .office-cal table.cal-table {display:table;table-layout:fixed; width:100%;margin:4px 0; font-size:inherit}
    .office-cal table.cal-table :is(td,th) {padding:6px 5px; overflow-wrap:anywhere; vertical-align:top; border-width:0 0 1px}
    .office-cal table.cal-table th:first-child {width:7.9em}
    .office-cal table.cal-table th:nth-child(3) {width:20%}
    .office-cal table.cal-table th:last-child {width:5.4em}
    .office-cal .cal-compact {display:none}
    @container (max-width:395px) {
      .office-cal table.cal-table :is(th,td):nth-child(n+3) {display:none}
      .office-cal .cal-compact {display:block;font-size:.85em;color:var(--text-muted)}
    }
  `);
  const panel = el(root, "div");
  const store = dv.app.vault.adapter;
  async function read(name) {
    const path = "80-数据/日程/" + name + ".json";
    try {
      if (!await store.exists(path)) return null;
      return JSON.parse((await store.read(path)).replace(/^\uFEFF/, ""));
    } catch { return { invalid:true }; }
  }
  function parse(key, data) {
    if (!data) return {key, error:"未同步", rows:[]};
    const start = midnight(key), end = start + day;
    try {
      if (data.date !== key || !Array.isArray(data.events)) throw Error();
      const rows = data.events.map(event => {
        const a = Date.parse(event.start), b = Date.parse(event.end);
        const from = Math.max(start, a), to = Math.min(end, b);
        if (!(to > from) || typeof event.title !== "string" || !event.id) throw Error();
        const time = event.allDay ? "全天" : clock(from) + "–" + (to === end ? "24:00" : clock(to));
        return {...event, a, b, from, to, time};
      }).sort((x,y) => x.from-y.from || x.to-y.to);
      for (const row of rows) {
        row.conflict = rows.some(other => other !== row && other.from < row.to && row.from < other.to);
      }
      return {key, rows};
    } catch { return {key, error:"数据异常", rows:[]}; }
  }
  function link(parent, text, url, cls) {
    let href;
    try {
      const u = new URL(url);
      if (u.protocol === "https:" && !u.username && !u.password) href = u.href;
    } catch {}
    const node = el(parent, href ? "a" : "span", cls, text);
    if (href) {
      node.href = href;
      node.target = "_blank";
      node.rel = "noopener noreferrer";
    }
    return node;
  }
  const stats = rows => new Set(rows.map(r=>r.id)).size + " 场 · " +
      duration(rows.reduce((n,r)=>n+r.to-r.from,0));
  let shift = 0, generation = 0, closed = false, previous = "", lastToday;
  const expanded = new Map();
  async function paint() {
    const ticket = ++generation;
    const now = Date.now(), today = date(now);
    const weekday = (new Date(now + offset).getUTCDay()+6)%7;
    const first = week ? midnight(today) + (7*shift-weekday)*day : midnight(fileDay);
    const keys = Array.from({length:week ? 7 : 1}, (_,i)=>date(first+i*day));
    const [status, ...raw] = await Promise.all([read("sync-status"), ...keys.map(read)]);
    if (closed || ticket !== generation) return;
    const signature = JSON.stringify([keys, raw, status, Math.floor(now/minute)]);
    if (signature === previous) return;
    if (lastToday !== today) expanded.clear();
    lastToday = today;
    const days = keys.map((k,i)=>parse(k,raw[i]));
    const rows = days.flatMap(d=>d.rows);
    const next = rows.find(r => r.a > now && date(r.a) === today);
    const wait = next ? Math.ceil((next.a-now)/minute) + " 分钟" : "";
    const content = doc.createDocumentFragment();
    function meeting(parent, row) {
      const tr = el(parent, week ? "div" : "tr", (week ? "cal-row " : "") +
        (row.b <= now ? "cal-past" : row.a <= now ? "cal-now" : ""));
      const cell = week ? "div" : "td";
      el(tr,cell,"cal-time",row.time);
      const name = el(tr,cell,"cal-name");
      link(name,row.title,row.url,"").title = row.title;
      const badge = (label, warn=false) => el(name,"span","cal-badge"+(warn?" cal-warn":""),label);
      if (row.status === "tentative") badge("暂定");
      if (row.conflict) badge("冲突",true);
      if (row.a <= now && now < row.b) badge("进行中");
      if (week && row === next) badge(wait+"后");
      if (row.meetingUrl && row.b > now) link(name,"入会",row.meetingUrl,"cal-badge");
      if (!week) {
        const place = row.location || (row.meetingUrl ? "线上" : "—");
        const len = duration(row.to-row.from);
        el(name,"span","cal-compact",place+" · "+len);
        el(tr,"td","",place);
        el(tr,"td","",len);
      }
    }
    if (week) {
      const bar = el(content,"div","cal-bar");
      const tabs = el(bar,"div","cal-tabs");
      ["上周","本周","下周"].forEach((label,i)=>{
        const button = el(tabs,"button",i-1 === shift ? "mod-cta" : "",label);
        button.type = "button";
        button.setAttribute("aria-pressed", String(i-1 === shift));
        button.onclick = () => { shift = i-1; return paint(); };
      });
      el(bar,"span","",short(keys[0])+" – "+short(keys[6]));
      days.forEach(({key,rows,error},i)=>{
        if (i >= 5 && !rows.length && !error && key !== today) return;
        const box = el(content,"details","cal-day");
        box.open = expanded.get(key) ?? (key === today);
        box.ontoggle = () => { if (box.isConnected) expanded.set(key,box.open); };
        const summary = el(box,"summary", key === today ? "cal-today" : "");
        el(summary,"span","","周"+"一二三四五六日"[i]+"　"+short(key)+(key === today ? " · 今天" : ""));
        el(summary,"span","cal-count",error || (rows.length ? stats(rows) : "暂无会议"));
        rows.forEach(row=>meeting(box,row));
        if (!rows.length) el(box,"div","cal-meta",error ? "该日期"+error : "当天暂无会议");
      });
    } else if (rows.length) {
      const table = el(content,"table","cal-table");
      const head = el(el(table,"thead"),"tr");
      for (const label of ["时间","会议","地点","时长"]) el(head,"th","",label);
      const body = el(table,"tbody");
      rows.forEach(row=>meeting(body,row));
    } else {
      const msg = days[0].error;
      el(content,"div","cal-meta", msg ? "日程"+msg : fileDay === today ? "今日暂无会议" : "当天暂无会议");
    }
    const footer = el(content,"div","cal-meta");
    const partial = days.some(d=>d.error);
    if (rows.length || !partial && week) {
      const label = week ? ["上周","本周","下周"][shift+1] : (fileDay === today ? "今日" : "当日");
      el(footer,"span","", (partial ? "已读取" : label)+" "+stats(rows));
    }
    if (!week && next) el(footer,"span","cal-today","下一场还有 "+wait);
    const last = Date.parse(status?.lastSuccess);
    const stale = now-last > Math.max(30,2*(status?.intervalMinutes || 15))*minute;
    const warning = status?.invalid ? "同步状态异常" : status?.ok === false ? "同步失败" :
      !Number.isFinite(last) ? "尚未同步" : stale ? "同步延迟" : "";
    const stamp = Number.isFinite(last) ? "最近同步 "+(date(last)===today?"":short(date(last))+" ")+clock(last) : "";
    el(footer,"span",warning?"cal-warn":"",[warning,stamp].filter(Boolean).join(" · "));
    panel.replaceChildren(content);
    previous = signature;
  }
  await paint();
  const timer = setInterval(() => {
    if (!root.isConnected) return stop();
    return paint();
  }, 30000);
  function stop() { closed = true; clearInterval(timer); }
  dv.component?.register?.(stop);
})();
