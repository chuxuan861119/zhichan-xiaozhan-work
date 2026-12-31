// Shared by the offline reader, the publication tool and the public catalog.
(function (root) {
  const kinds = ["正式文件", "办理指南", "政策解读", "征求意见", "分类资料", "情况报道"];
  const topics = ["快速预审", "优先审查", "分类调整", "申请与审查", "费用与资助", "代理与管理", "其他专利实务"];
  const date = s => typeof s === "string" && /^\d{4}-\d\d-\d\d$/.test(s) &&
    Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0,10) === s;
  const today = () => new Date(Date.now()+28800000).toISOString().slice(0,10);
  const official = root.isTrustedPolicySource;
  const optional = ["signed","wording","verified","highlight"];
  const fields = "id title province city district center agency topic kind published effective expires number summary impact url attachment checked status related".split(" ");
  function validate(feed) {
    if (feed?.schema !== 1 || !Number.isSafeInteger(feed.version) || feed.version < 1 ||
        !Array.isArray(feed.items) || feed.items.length > 30000 || typeof feed.updated !== "string" ||
        !Number.isFinite(Date.parse(feed.updated))) throw Error("目录版本或格式异常");
    const ids = new Set(), urls = new Set();
    for (const row of feed.items) {
      if (!row || fields.some(k => typeof row[k] !== "string" || row[k].length > 1500) ||
          Object.keys(row).some(k => !fields.includes(k) && (!optional.includes(k) || typeof row[k]!=="string" || row[k].length>160)) ||
          !/^[a-z0-9-]{2,70}$/.test(row.id) || ids.has(row.id) || urls.has(row.url) ||
          !official(row.url) || (row.attachment && !official(row.attachment)) ||
          ![row.title,row.agency,row.summary,row.impact].every(s => s.trim()) ||
          (row.signed && !date(row.signed)) || (row.verified && !["原文已核","原表已核","官网配图已核"].includes(row.verified)) ||
          !date(row.published) || !date(row.checked) || row.checked < row.published ||
          (row.effective && !date(row.effective)) || (row.expires && (!date(row.expires) || row.expires < row.effective)) ||
          (!row.province && (row.city || row.center)) || (!row.city && row.district) ||
          !topics.includes(row.topic) || !kinds.includes(row.kind) ||
          !["待核实","已废止","按原文","资料"].includes(row.status) ||
          (row.status === "按原文" && (!row.effective || row.kind !== "正式文件")))
        throw Error("政策字段、来源或唯一性校验失败 " + (row?.id || ""));
      ids.add(row.id); urls.add(row.url);
    }
    return feed;
  }
  function status(r, now=today()) {
    if (r.status === "已废止") return r.status;
    if (r.expires && r.expires < now) return "已到期";
    if (r.status === "资料") return r.kind;
    if (r.status !== "按原文") return r.wording || "未注明施行日";
    return r.effective > now ? "将施行" : "已到施行日";
  }
  const norm = text => text.normalize("NFKC").toLowerCase().replace(/[〔【［]/g,"[").replace(/[〕】］]/g,"]");
  function matches(r,text) {
    const terms=norm(text||"").trim().split(/\s+/);
    const region=[r.province,r.city,r.district].filter(Boolean);
    const data=norm([r.title,r.number,r.summary,r.impact,r.agency,r.center,r.topic,r.kind,...region].join("|")).replace(/\s/g,"");
    return terms.every(word=>{
      if(data.includes(word))return true;
      for(const place of region)if(word.startsWith(place))word=word.slice(place.length).replace(/^(省|市|自治区|区|县)/,"");
      if(!word)return true;
      for(const [alias,topic] of [["优先审查","优先审查"],["优审","优先审查"],["快速预审","快速预审"],["预审","快速预审"]]){
        if(word.includes(alias))return r.topic===topic && word.split(alias).every(v=>data.includes(v));
      }
      return data.includes(word);
    });
  }
  function select(rows, q) {
    return rows.filter(r =>
      (q.level !== "国家" || !r.province) && (q.level !== "地方" || r.province || q.includeNational) &&
      ((!r.province && q.includeNational) || ["province","city","district","center"].every(k=>!q[k] || q[k]===r[k])) &&
      ["topic","kind"].every(k=>!q[k] || q[k]===r[k]) &&
      (!q.from || r[q.by] >= q.from) && (!q.to || (r[q.by] && r[q.by] <= q.to)) &&
      matches(r,q.search)
    ).sort((a,b)=>b.published.localeCompare(a.published));
  }
  function featured(r, now=today()){
    const age=(Date.parse(now)-Date.parse(r.published))/86400000;
    const days=(Date.parse(r.effective)-Date.parse(now))/86400000;
    return r.highlight==="重点" && r.kind==="正式文件" && r.status==="按原文" &&
      (!r.expires||r.expires>=now) && ((age>=0&&age<=30)||(days>=0&&days<=14));
  }
  root.PolicyCore = { validate, select, featured, status, topics, kinds, today, official };
})(globalThis);
