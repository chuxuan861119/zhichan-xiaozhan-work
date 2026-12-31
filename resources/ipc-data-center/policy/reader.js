(() => {
 const C=globalThis.PolicyCore,web=document.body.hasAttribute("data-policy-site");
 let background=!web;
 const host=document.createElement("section");
 host.id="policyReader";host.setAttribute("aria-label","专利政策中心");
 document.body.append(host);
 const shell=document.createElement("div");
 host.append(shell);
 if(!web)host.style.cssText="height:100vh;overflow:hidden";
 const root=shell.attachShadow({mode:"open"});
 const send=(action,extra={})=>parent.postMessage({source:"ipc-data-center",action,...extra},"*");
 const glyph=(path,size=18)=>'<svg width="'+size+'" height="'+size+'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+path+'"/></svg>';
 const starPath="M12 3l2.9 5.9 6.5.9-4.7 4.6 1.1 6.5-5.8-3-5.8 3 1.1-6.5-4.7-4.6 6.5-.9z";
 if(!web)root.innerHTML='<link rel="stylesheet" href="policy/desktop-reader.css">'+
 '<header><span class="book">'+glyph("M12 6C9 4 6 4 2 5v14q5-2 10 1 5-3 10-1V5q-6-2-10 1v14",21)+'</span>专利政策'+
 '<button id="expand" aria-label="最大化" title="最大化">'+glyph("M4 4h16v16H4z",16)+'</button><button id="close" aria-label="关闭" title="关闭">'+glyph("M5 5l14 14M19 5 5 19",18)+'</button></header>'+
 '<div class="workspace"><section><div class="tools"><div class="find">'+glyph("M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0m-2 5.5 5 5")+
 '<input type="search" id="search" placeholder="搜索政策或文号" aria-label="检索政策"><button id="more" title="地区、业务及日期筛选" aria-label="筛选" aria-expanded="false" aria-controls="advanced">'+glyph("M3 6h18M6 12h12m-9 6h6")+'</button></div>'+
 '<nav><button>全部</button><button>国家</button><button>地方</button><button>收藏</button></nav>'+
 '<div id="advanced" hidden><div id="regions"><label><input type="checkbox" id="national">含国家政策</label></div><div id="quick"></div><select id="by" aria-label="日期类型"><option value="published">发布日期</option><option value="effective">施行日期</option></select>'+
 '<input aria-label="起始日" id="from" type="date"><input aria-label="截止日" id="to" type="date"><button id="clear">清除筛选</button></div>'+
 '<div id="chips"></div><span id="count" class="sr" role="status"></span></div><main></main></section><article tabindex="0"></article></div>'+
 '<span id="sync" hidden></span><button hidden id="refresh"></button>';
 else root.innerHTML='<link rel="stylesheet" href="'+(web?'':'policy/')+'reader.css">'+
 '<header><strong><svg width="31" height="31" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 19V4Q5 2 7 2H19V22H7A2.5 2.5 0 0 1 7 17H19M9 7H15M9 11H13M17 17V22"/></svg>专利政策中心</strong><small id="sync" role="status"></small><button id="refresh">刷新</button><button id="close">返回</button></header>'+
 '<section><div class="top"><nav><button>最新</button><button>全部</button><button>国家</button><button>地方</button><button>收藏</button></nav>'+
 '<input type="search" id="search" placeholder="搜索政策、文号，如湖南优审" aria-label="检索政策"></div>'+
 '<div id="regions"><label><input type="checkbox" id="national">含国家政策</label></div>'+
 '<div class="options"><div id="quick"></div><button id="more" aria-expanded="false" aria-controls="advanced">更多筛选</button></div>'+
 '<div id="advanced" hidden><select id="by" aria-label="日期类型"><option value="published">发布日期</option><option value="effective">施行日期</option></select><input aria-label="起始日" id="from" type="date"> 至 <input aria-label="截止日" id="to" type="date"><small>年-月-日（YYYY-MM-DD）</small></div>'+
 '<div class="line"><span id="count" role="status"></span><div id="chips"></div><button id="clear">清除筛选</button></div><main></main>'+
 '<small>收录范围有限，请按原文及后续修订办理。分类号命中不代表符合个案条件。</small></section>';
 const $=k=>root.getElementById(k), main=root.querySelector("main"),section=root.querySelector("section");
 function el(parent,tag,label){const n=document.createElement(tag);n.textContent=label;parent.append(n);return n}
 const keys=["province","city","district","center","topic","kind"];
 const labels=["省级地区","市","区县","机构","业务类型","文件类型"];
 const provinces="北京 天津 河北 山西 内蒙古 辽宁 吉林 黑龙江 上海 江苏 浙江 安徽 福建 江西 山东 河南 湖北 湖南 广东 广西 海南 重庆 四川 贵州 云南 西藏 陕西 甘肃 青海 宁夏 新疆 香港 澳门 台湾".split(" ");
 let level=web?"最新":"全部",feed=null,limit=20,busy=false,last=0,stars=new Set();
 const key="patent-policies-v1";
 let legacy=false;
 try{stars=new Set(JSON.parse(localStorage.getItem(key+"-stars")||"[]"))}catch{}
 function pick(i,values){
   const s=$(keys[i]),old=s.value;
   s.replaceChildren(new Option("全部"+labels[i],""));
   for(const v of new Set(values.filter(Boolean))){
     const count=i===0?(feed?.items||[]).filter(r=>r.province===v).length:0;
     s.add(new Option(i===0?v+" ("+count+")":v,v));
   }
   if([...s.options].some(o=>o.value===old))s.value=old;
 }
 function filters(start=0){
   let list=feed?.items||[];
   for(let i=0;i<4;i++){
     const k=keys[i];
     if(i>=start)pick(i,i===0?[...provinces,...list.map(x=>x[k])]:list.map(x=>x[k]));
     if($(k).value)list=list.filter(r=>r[k]===$(k).value);
     $(k).hidden=i>0&&(!$("province").value||$(k).options.length<2||(i===2&&!$("city").value));
   }
 }
 function clearRegion(){for(const k of keys.slice(0,4))$(k).value="";$("national").checked=false;filters()}
 function reset(next="全部"){
   for(const k of [...keys,"search","from","to"])$(k).value="";
   $("by").value="published";level=next;clearRegion();draw();
 }
 keys.forEach((k,i)=>{
   const s=el(i<4?$("regions"):$("advanced"),"select","");s.id=k;s.setAttribute("aria-label",labels[i]);
   if(i<4)$("regions").insertBefore(s,$("national").parentElement);
   else $("advanced").insertBefore(s,$("by"));
   s.onchange=()=>{
     if(i<4){
       for(const lower of keys.slice(i+1,4))$(lower).value="";
       filters(i+1);level="地方";
     }else if(level==="最新")level="全部";
     draw();
   }
 });
 pick(4,C.topics);pick(5,C.kinds);filters();
 if(!web){
   $("expand").onclick=()=>{
     const max=$("expand").title==="最大化";
     $("expand").title=max?"还原":"最大化";
     $("expand").setAttribute("aria-label",$("expand").title);
     $("expand").innerHTML=glyph(max?"M8 7V3h13v13h-4M3 8h13v13H3z":"M4 4h16v16H4z",16);
     send("policy-maximize");
   };
   root.querySelector("header").ondblclick=e=>{if(!e.target.closest("button"))$("expand").click()};
 }
 $("more").onclick=()=>{const n=$("advanced");n.hidden=!n.hidden;$("more").setAttribute("aria-expanded",String(!n.hidden));if(web)$("more").textContent=n.hidden?"更多筛选":"收起筛选"};
 $("national").onchange=()=>draw();
 for(const k of ["search","from","to","by"])$(k).oninput=()=>{if(level==="最新")level="全部";draw()};
 for(const b of root.querySelectorAll("nav button"))b.onclick=()=>{
   level=b.textContent;clearRegion();
   if(!web)$("advanced").hidden=true;
   $("more").setAttribute("aria-expanded",String(!$("advanced").hidden));if(level==="最新")reset("最新");else draw();
 };
 $("clear").onclick=()=>{reset();if(!web&&!$("advanced").hidden)$("more").click()};
 for(const topic of C.topics.slice(0,3)){
   const b=el($("quick"),"button",topic);
   b.onclick=()=>{$("topic").value=$("topic").value===topic?"":topic;$("topic").onchange()};
 }
 function source(parent,label,url){
   if(!url)return;
   if(web){const a=el(parent,"a",label);a.href=url;a.rel="noopener noreferrer";a.target="_blank"}
   else el(parent,"button",label).onclick=()=>{
     if(C.official(url))window.parent.postMessage({source:"ipc-data-center",action:"policy-source",url},"*");
   };
 }
 function card(r,featured){
   const a=el(main,"article",""),head=el(a,"div","");
   head.className="meta";
   if(featured)a.className="featured";
   const state=C.status(r);
   const place=[r.province||"国家",r.city,r.district].filter(Boolean).join(" · ");
   if(featured)el(head,"em","重点").className="highlight";
   el(head,"em",place).className="place";
   el(head,"em",r.kind);
   if(state!==r.kind)el(head,"em",state).className=state==="将施行"?"highlight":"state";
   el(head,"small","发布 "+r.published).className="published";
   if(r.effective)el(head,"small","施行 "+r.effective);
   const title=el(a,"button",r.title);title.className="title";
   const abstract=el(a,"p",r.summary);
   const bar=el(a,"div","");bar.className="bar";
   el(bar,"small",r.agency);
   const toggle=el(bar,"button","详情");
   source(bar,"原文",r.url);
   const detail=el(a,"div","");detail.className="detail";detail.hidden=true;detail.id="record-"+r.id;
   title.onclick=toggle.onclick=()=>{
     detail.hidden=!detail.hidden;abstract.classList.toggle("full",!detail.hidden);
     toggle.textContent=detail.hidden?"详情":"收起";
     for(const b of [toggle,title])b.setAttribute("aria-expanded",String(!detail.hidden));
   };
   for(const b of [toggle,title]){b.setAttribute("aria-controls",detail.id);b.setAttribute("aria-expanded","false")}
   el(detail,"b","办理提示");el(detail,"p",r.impact);
   el(detail,"small",[r.verified||"历史记录",r.checked+" 核对",r.number,r.center,r.signed&&"落款 "+r.signed,r.expires&&"截至 "+r.expires].filter(Boolean).join(" · "));
   const links=el(detail,"footer","");
   source(links,"附件或配套资料",r.attachment);
   const related=feed.items.find(x=>x.id===r.related);
   if(related)source(links,"关联 · "+related.title,related.url);
   const star=el(links,"button",stars.has(r.id)?"取消收藏":"收藏");
   star.onclick=()=>{
     if(stars.has(r.id))stars.delete(r.id);else stars.add(r.id);
     try{localStorage.setItem(key+"-stars",JSON.stringify([...stars]))}catch{$("sync").textContent="收藏暂未持久保存"}
     star.textContent=stars.has(r.id)?"取消收藏":"收藏";
     if(level==="收藏")draw();
   };
 }
 let texts={},liveTexts=new Map(),textPages=[],selected="",current=null;
 // Extra content is inert text. Binary file requests remain restricted to local reviewed attachments.
 function indexTexts(rows,items){
   const byId=new Map(items.map(r=>[r.id,r])),result=new Map();
   for(const row of rows){
     const r=byId.get(row?.id);
     if(!r||result.has(r.id)||row.title!==r.title||row.published!==r.published||row.url!==r.url||
       Object.keys(row).some(k=>!["id","title","published","url","paragraphs","note"].includes(k))||
       (row.note!==undefined&&(typeof row.note!=="string"||row.note.length>600))||
       !Array.isArray(row.paragraphs)||!row.paragraphs.length||row.paragraphs.length>5000||
       row.paragraphs.some(v=>typeof v!=="string"||!v.trim()||v.length>40000||v.split("\t").length>40))
       throw Error("正文与政策目录不匹配");
     result.set(r.id,row);
   }
   return result;
 }
 const paper=root.querySelector("article");
 function articleFor(r){
   const t=Object.hasOwn(texts,r.id)&&texts[r.id];
   const local=t&&t.url===r.url&&t.published===r.published&&t.title===r.title&&
     (!r.attachment||t.files.some(f=>f.url===r.attachment))?t:null;
   const live=liveTexts.get(r.id);
   return live?{...live,files:local?.files||[]}:local;
 }
 function read(r){
   current=r;selected=r.id;
   for(const b of main.querySelectorAll(".entry"))b.setAttribute("aria-current",String(b.dataset.id===r.id));
   paper.replaceChildren();paper.scrollTop=0;
   const t=articleFor(r);
   const top=el(paper,"div","");top.className="paper-top";
   const list=el(top,"button","☰  政策目录");list.className="list";
   list.onclick=()=>{shell.classList.remove("reading");main.querySelector('[aria-current=true]')?.focus()};
   el(paper,"h1",r.title);
   const meta=el(paper,"div","");meta.className="byline";
   el(meta,"span",r.agency);
   el(meta,"time",r.published.replace(/-(0?)(\d+)-(0?)(\d+)/,"年$2月$4日"));
   const star=el(meta,"button","");star.className="star";star.innerHTML=glyph(starPath,21);
   const mark=()=>{
     star.title=stars.has(r.id)?"取消收藏":"收藏";
     star.setAttribute("aria-label",star.title);star.setAttribute("aria-pressed",String(stars.has(r.id)));
   };
   mark();star.onclick=()=>{
     if(stars.has(r.id))stars.delete(r.id);else stars.add(r.id);
     try{localStorage.setItem(key+"-stars",JSON.stringify([...stars]))}catch{star.title="未能保存到本机"}
     mark();if(level==="收藏")draw();
   };
   source(meta,"查看原文",r.url);
   meta.lastChild.insertAdjacentHTML("beforeend",glyph("M14 4h6v6m0-6-10 10M10 5H4v15h15v-6",16));
   const state=C.status(r);
   const notes=[r.number,r.kind!=="正式文件"&&r.kind,state!=="已到施行日"&&state!==r.kind&&state,
     r.effective&&r.effective!==r.published&&"施行 "+r.effective,r.expires&&"到期 "+r.expires].filter(Boolean);
   if(notes.length)el(paper,"div",notes.join("　·　")).className="notice";
   const content=el(paper,"div","");content.className="prose";
   if(t?.note)el(content,"aside",t.note);
   if(!t){
     el(content,"aside","此文件尚未收录全文，请点击「查看原文」阅读官方文件。");
     el(content,"h3","内容摘要");el(content,"p",r.summary);
   }
   let table;
   const lines=t?.paragraphs||[];
   for(const [i,line] of lines.entries()){
     if(line.includes("\t")){
       if(!table)table=el(content,"table","");
       const tr=el(table,"tr","");
       for(const text of line.split("\t"))el(tr,table.rows.length===1?"th":"td",text);
       continue;
     }
     table=null;
     if(t.files.some(file=>line.replace(/^附件[0-9]*[：:]\s*/,"").replace(/\.pdf$/i,"")===file.name.replace(/\.pdf$/i,"")))continue;
     const sign=(line===r.agency||/^\d{4}年\d+月\d+日。?$/.test(line))&&i>0;
     const para=el(content,/^第[一二三四五六七八九十]+章/.test(line)?"h3":"p",line);
     if(sign)para.className="signature";
     else if((i===0&&line.endsWith("："))||line.startsWith("附件"))para.className="flush";
   }
   const files=t?.files.length?t.files:r.attachment?[{name:"配套资料",url:r.attachment}]:[];
   files.forEach((file,index)=>{
     const row=el(paper,"div","");row.className="attachment";
     const kind=file.name.split(".").pop().toUpperCase();
     if(!t||!file.name.includes(".")){source(row,file.name,file.url);return}
     el(row,"b",kind);el(row,"span",file.name);
     const action=(label,op)=>{
       const b=el(row,"button",label);
       b.onclick=()=>send(op,{file:{id:r.id,index}});
     };
     if(["PDF","JPG"].includes(kind))action("预览","policy-preview");
     action("下载","policy-download");
     row.id="file-"+index;
   });
   const related=feed.items.find(x=>x.id===r.related);
   if(related){
     const link=el(paper,"button","关联文件　"+related.title);link.className="related";
     link.onclick=()=>{selected=related.id;reset();shell.classList.add("reading");read(related)};
   }
   const details=el(paper,"details","");el(details,"summary","办理提示与核验信息");
   el(details,"p",r.impact);
   el(details,"small",[r.verified,r.checked+" 核对",r.signed&&"落款 "+r.signed].filter(Boolean).join(" · "));
 }
 function renderList(hits,more,q){
   if(!more)main.scrollTop=0;
   const first=hits.find(r=>r.id===selected)||hits[0];
   $("count").textContent=level+" · "+hits.length+" 条";
   $("more").classList.toggle("active",!$("advanced").hidden||keys.some(k=>q[k])||!!q.from||!!q.to);
   if(!first){
     current=null;paper.replaceChildren();shell.classList.remove("reading");
     const empty=el(main,"div","");empty.className="empty";el(empty,"b","没有匹配的政策");
     el(empty,"p","请更换关键词或放宽筛选条件。");el(empty,"button","清除筛选").onclick=$("clear").onclick;
     el(paper,"div","暂未收录匹配的文件").className="empty";return;
   }
   for(const r of hits.slice(0,limit)){
     const entry=el(main,"button","");entry.className="entry";entry.dataset.id=r.id;
     el(entry,"strong",r.title);
     const meta=el(entry,"small",[r.city||r.province||"国家",r.published.slice(0,4)===C.today().slice(0,4)?r.published.slice(5):r.published].join("　"));
     if(C.featured(r))el(meta,"i","重点");
     entry.onclick=()=>{
       if(!$("advanced").hidden)$("more").click();
       shell.classList.add("reading");read(r);
       if(matchMedia("(max-width:680px)").matches)paper.focus();
     };
     entry.onkeydown=e=>{
       if(!["ArrowDown","ArrowUp"].includes(e.key))return;
       e.preventDefault();const next=e.key==="ArrowDown"?entry.nextElementSibling:entry.previousElementSibling;
       if(next?.classList.contains("entry")){next.focus();next.click()}
     };
   }
   if(limit<hits.length)el(main,"button","加载更多").onclick=()=>{limit+=20;draw(true)};
   if(more){for(const b of main.querySelectorAll(".entry"))b.setAttribute("aria-current",String(b.dataset.id===first.id))}
   else read(first);
 }
 function draw(more=false){
   if(!feed)return;
   if(web)document.getElementById("static")?.remove();
   if(!more){limit=20;section.scrollTop=0}
   const q=Object.fromEntries([...keys,"search","from","to","by"].map(k=>[k,$(k).value]));
   const includeNational=level==="地方"&&$("national").checked;
   const hits=C.select(feed.items,{...q,level,includeNational}).filter(r=>level!=="收藏"||stars.has(r.id));
   $("regions").hidden=web?level!=="地方":level==="国家";
   if(!web){
     $("national").parentElement.hidden=level!=="地方";
     $("by").title="按发布日期或施行日期筛选";
   }
   for(const b of root.querySelectorAll("nav button"))b.setAttribute("aria-pressed",b.textContent===level);
   for(const b of $("quick").children)b.setAttribute("aria-pressed",b.textContent===q.topic);
   $("chips").replaceChildren();
   for(const k of [...keys,"from","to"])if(q[k]){
     const text=(["from","to"].includes(k)?$("by").selectedOptions[0].textContent+(k==="from"?"起 ":"止 "):"")+q[k];
     el($("chips"),"button",text+" ×").onclick=()=>{$(k).value="";if($(k).onchange)$(k).onchange();else draw()};
   }
   main.replaceChildren();
   if(!web)return renderList(hits,more,q);
   const recent=level==="最新",featured=recent?hits.filter(r=>C.featured(r)).slice(0,3):[];
   const rows=recent?[...featured,...hits.filter(r=>!featured.includes(r)).slice(0,5)]:hits.slice(0,limit);
   const scope=level==="地方"?(includeNational?"国家 + ":"")+(q.province||"地方"):(recent?"重点与最新":level);
   $("count").textContent=scope+" · "+hits.length+" 条"+(level==="地方"&&!q.province?" · 已收录 "+new Set(feed.items.map(r=>r.province).filter(Boolean)).size+" 个省级地区":"");
   if(!hits.length){
     const empty=el(main,"article","");
     el(empty,"b",level==="收藏"?"暂无匹配的收藏":"暂未收录符合条件的文件");
     el(empty,"p","可以减少筛选条件，或查看国家政策。地方资料仍在补充，未收录不代表没有相关规定。");
     el(empty,"button","查看其他地区").onclick=()=>reset("地方");
     el(empty,"button","查看国家政策").onclick=()=>reset("国家");
   }
   for(const r of rows)card(r,featured.includes(r));
   if(recent)el(main,"button","查看全部").onclick=()=>{level="全部";draw()};
   else if(limit<hits.length)el(main,"button","再看 20 条").onclick=()=>{limit+=20;draw(true)};
 }

 function info(note){
   if(!web)return;
   $("sync").textContent=note+(feed?" · v"+feed.version:"")+(last?" · 上次成功 "+new Date(last).toLocaleString("zh-CN",{hour12:false}):"");
 }
 async function cache(value){
   const db=await new Promise((ok,fail)=>{
     const req=indexedDB.open("patent-policy-pages",1);
     req.onupgradeneeded=()=>req.result.createObjectStore("data");
     req.onerror=()=>fail(req.error);req.onsuccess=()=>ok(req.result);
   });
   try{
     return await new Promise((ok,fail)=>{
       const tx=db.transaction("data",value?"readwrite":"readonly");
       const store=tx.objectStore("data");
       const req=value?store.put(value,"live"):store.get("live");
       tx.oncomplete=()=>ok(req.result);tx.onabort=()=>fail(tx.error);
     });
   }finally{db.close()}
 }
 let chunks={},origin="",attempt=0,stored=true;
 const interval=20*60*1000;
 const failureKey=key+"-failed";
 function failed(){
   info(feed?(last?(stored?"同步失败 · 本地缓存":"同步失败 · 未缓存"):"同步失败 · 内置资料"):"暂时无法读取政策，请重试");
 }
 const newsKey=key+"-unread";
 let unread=0;
 try{unread=Number(localStorage.getItem(newsKey))||0}catch{}
 function badge(){
   if(web)return;
   if(!background||unread>(feed?.version||0))unread=0;
   try{localStorage.setItem(newsKey,String(unread))}catch{}
   if(parent!==window)parent.postMessage({source:"ipc-data-center",action:"policy-news",unread:!!unread},"*");
 }
 function noteworthy(next){
   const old=new Map((feed?.items||[]).map(r=>[r.id,r]));
   const today=C.today();
   return next.items.some(r=>{
     const prev=old.get(r.id);
     if(prev && ["title","impact","effective","status","summary","highlight"].every(k=>r[k]===prev[k]))return false;
     const age=(Date.parse(today)-Date.parse(r.published))/86400000;
     return C.featured(r)||(age>=0&&age<=7&&r.kind==="正式文件"&&r.status==="按原文"&&(!r.expires||r.expires>=today));
   });
 }
 function check(){
   if(Date.now()-attempt>=60000)void sync();
 }
 function schedule(){
   setInterval(check,interval);
   window.addEventListener("online",()=>{if(!busy)void sync()});
 }
 async function sync(){
   if(busy)return;
   const controller=new AbortController();
   const timeout=setTimeout(()=>controller.abort(),20000);
   attempt=Date.now();busy=true;$("refresh").disabled=true;info("同步中");
   try{
     const prefix=web?"":"policy/";
     const options={redirect:"error",referrerPolicy:"no-referrer",cache:"no-store",credentials:"omit",signal:controller.signal};
     const res=await fetch(prefix+"catalog.json",options);
     if(!res.ok)throw Error();
     const raw=await res.text();if(raw.length>60000)throw Error();
     const catalog=JSON.parse(raw),{version,updated,count,pages}=catalog;
     const extra=web?[]:(catalog.textPages===undefined?[]:catalog.textPages);
     if(!Array.isArray(extra)||extra.length>300||new Set(extra).size!==extra.length||
       extra.some(n=>typeof n!=="string"||!/^page-[a-f0-9]{64}\.json$/.test(n)||pages.includes(n)))throw Error();
     if(typeof updated!=="string"||!Number.isFinite(Date.parse(updated)))throw Error();
     if(!Number.isSafeInteger(count)||count<1||count>30000||!Array.isArray(pages)||
       pages.length!==Math.ceil(count/100)||new Set(pages).size!==pages.length||
       pages.some(n=>typeof n!=="string"||!/^page-[a-f0-9]{64}\.json$/.test(n))||!Number.isSafeInteger(version)||version<(feed?.version||1))throw Error();
     const items=[],newChunks={},bodies=[];
     let bytes=0;
     for(const name of [...pages,...extra]){
       controller.signal.throwIfAborted();
       let text=chunks[name];
       if(!text){
         const result=await fetch(prefix+name,options);
         if(!result.ok||result.headers.get("X-Policy-Origin")!==res.headers.get("X-Policy-Origin"))throw Error();
         text=await result.text();
       }
       const data=new TextEncoder().encode(text);
       bytes+=data.length;
       if(data.length>4000000||bytes>32000000)throw Error();
       const digest=await crypto.subtle.digest("SHA-256",data);
       if(Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,"0")).join("")!==name.slice(5,-5))throw Error();
       const part=JSON.parse(text);
       if(!Array.isArray(part)||!part.length||part.length>100)throw Error();
       if(extra.includes(name))bodies.push(...part);
       else{
         if(part.length!==Math.min(100,count-items.length))throw Error();
         items.push(...part);
       }
       newChunks[name]=text;
     }
     controller.signal.throwIfAborted();
     if(items.length!==count)throw Error();
     const next=C.validate({schema:1,version,updated,items});
     const nextTexts=indexTexts(bodies,items);
     if(!legacy&&next.version===feed?.version&&JSON.stringify(textPages)!==JSON.stringify(extra))throw Error();
     if(legacy&&next.version===feed.version){
       const byId=new Map(next.items.map(row=>[row.id,row]));
       if(feed.items.some(r=>!byId.has(r.id)||Object.keys(r).some(k=>byId.get(r.id)[k]!==r[k])))throw Error();
     }
     if(feed&&!legacy&&next.version===feed.version&&(next.updated!==feed.updated||JSON.stringify(next.items)!==JSON.stringify(feed.items)))throw Error();
     const changed=legacy||next.version!==feed?.version;
     const time=Date.now();
     let saved=true;
     origin=web?(location.hostname==="zcxzz.cn"?"官网数据":"本地预览"):res.headers.get("X-Policy-Origin")==="official"?"官网已同步":"本地联调";
     try{await cache({feed:next,time,chunks:newChunks,origin,textPages:extra})}catch{saved=false}
     if(!web&&changed&&noteworthy(next))unread=next.version;
     legacy=false;stored=saved;
     chunks=newChunks;feed=next;last=time;liveTexts=nextTexts;textPages=extra;
     badge();if(changed&&!background){filters();draw()}
     try{sessionStorage.removeItem(failureKey)}catch{}
     info(saved?origin:origin+"，未能缓存");
   }catch{
     try{sessionStorage.setItem(failureKey,String(attempt))}catch{}
     failed();
   }
   finally{clearTimeout(timeout);busy=false;$("refresh").disabled=false}
 }
 $("refresh").onclick=()=>sync();
 function closeReader(){
   if(web)return location.assign("/");
   background=true;
   parent.postMessage({source:"ipc-data-center",action:"policy-close"},"*");
 }
 $("close").onclick=closeReader;
 host.onkeydown=e=>{if(!web&&e.key==="Escape"&&!e.isComposing){e.preventDefault();if(!$("advanced").hidden)$("more").click();else closeReader()}};
 let init;
 async function start(province,center){
   if(!init)init=(async()=>{
     try{const c=JSON.parse(localStorage.getItem(key));feed=C.validate(c.feed);last=c.time;legacy=true}catch{}
     if(feed&&!feed.items.some(r=>r.verified))last=0;
     try{
       const c=await cache();
       if(c&&c.feed.version>=(feed?.version||0)){
         const cached=C.validate(c.feed),names=web?[]:(c.textPages||[]);
         const bodies=names.flatMap(name=>JSON.parse(c.chunks[name]));
         liveTexts=indexTexts(bodies,cached.items);textPages=names;
         feed=cached;legacy=false;last=c.time;chunks=c.chunks||{};origin=c.origin||"";
       }
     }catch{}
     if(!web)try{ texts=await (await fetch("policy/texts.json")).json() }catch{}
     if(!web)try{
       const seed=C.validate(await (await fetch("policy/seed.json")).json());
       if(!feed||seed.version>feed.version||(seed.version===feed.version&&!feed.items.some(r=>r.verified))){feed=seed;last=0;legacy=false;chunks={};liveTexts.clear();textPages=[]}
     }catch{}
     if(!background){filters();draw()}
     info(legacy?"旧版缓存":last?"本地缓存":feed?"内置资料":"等待同步");
     if(!web)try{
       const prior=Number(sessionStorage.getItem(failureKey));
       if(prior>last&&prior<=Date.now()&&Date.now()-prior<60000){
         attempt=prior;
         failed();
       }
     }catch{}
     schedule();
   })();
   await init;
   badge();
   if(province){
     reset();$("province").value=province;filters(1);level="地方";
     if([...$("center").options].some(o=>o.value===center))$("center").value=center;
     draw();
   }
   if(legacy||!last||Date.now()-last>=60000||web)check();
 }
 if(!web)window.addEventListener("message",async event=>{
   if(event.source!==parent||!(event.origin==="patent-app://app"||/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(event.origin)))return;
   const msg=event.data;
   if(msg?.source!=="ipc-data-host")return;
   if(msg.action==="policy-download-result"){
     if(current?.id===msg.file?.id){
       const row=$("file-"+msg.file.index);
       if(row){
         row.querySelector("small")?.remove();
         if(msg.status!=="cancel")el(row,"small",msg.status==="saved"?"已保存":"下载未成功，请查看原文").setAttribute("role","status");
       }
     }
     return;
   }
   if(msg.action==="hide-policy"){background=true;return}
   if(msg.action!=="show-policy")return;
   background=false;
   $("advanced").hidden=true;$("more").setAttribute("aria-expanded","false");
   shell.classList.toggle("reading",!!msg.province);
   await start(msg.province,msg.center);
   if(background)return;
   if(!msg.province){filters();draw()}
   if(msg.province)paper.focus();else $("search").focus();
 });
 void start();
})();
