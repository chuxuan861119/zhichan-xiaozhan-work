(() => {
  const icons = {
    search: "M20.5 20.5 16 16 M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0",
    shield:
      "M12 2 3.5 5v6c0 6 5 9.5 8.5 11 3.5-1.5 8.5-5 8.5-11V5z M8 12l3 3 5-6",
    x: "M6 6l12 12M18 6 6 18",
    right: "m9 6 6 6-6 6",
    book: "M12 6Q7 3 2 5v15q5-2 10 1 5-3 10-1V5Q17 3 12 6v15",
    bank: "m2 8 10-5 10 5H2zM5 11v7m5-7v7m4-7v7m5-7v7M2 21h20",
    clear:
      "m3 13 10-10a2 2 0 0 1 3 0l5 5a2 2 0 0 1 0 3L11 21H8l-5-5a2 2 0 0 1 0-3ZM7 9l9 7M11 21h11",
    info: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M12 11v5M12 7.5v.5",
    check: "m5 12 4 4L19 6",
    back: "M20 12H4m7-7-7 7 7 7",
  };
  const i = (k) =>
    '<svg viewBox="0 0 24 24" class="i" aria-hidden="true"><path d="' +
    icons[k] +
    '"/></svg>';
  function productArt(serial, name) {
    const label = "小类代表产品 · " + e(name);
    return `<img class="art" src="locarno-products/${serial}.svg" alt="${label}" title="${label}">`;
  }

  const host = document.getElementById("locarnoView");
  const root = host.attachShadow({ mode: "open" });
  const toggle = document.getElementById("locMode");
  const ipcMode = document.getElementById("ipcMode");
  const editionControl = document.getElementById("locEdition");
  const effective = Date.parse("2027-01-01T00:00:00+08:00");
  const escapeHtml = (s) =>
    String(s ?? "").replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c],
    );
  const e = escapeHtml;
  const button = (target, label, style = "") =>
    `<button type="button" data-go="${e(target)}" class="${style}">${label}</button>`;
  const note = (s) => '<div class="note">' + i("info") + s + "</div>";
  const panel = (title, sub, content, action = "") =>
    `<section class="box"><div class="head"><div class="between"><div><h2>${title}</h2><div class="sub">${sub}</div></div>${action}</div></div><div class="body">${content}</div></section>`;
  function group(title, desc, body, open = false) {
    return `<details ${open ? "open" : ""}><summary>${i("right")}${title}<span class="end">${desc}</span></summary>${body}</details>`;
  }
  function setLabels() {
    const preview = Date.now() < effective;
    editionControl.options[0].textContent = preview
      ? "第 16 版预览"
      : "第 16 版";
    editionControl.options[1].textContent = preview
      ? "第 15 版"
      : "第 15 版（旧版）";
    if (preview)
      setTimeout(
        () => {
          setLabels();
          if (!host.hidden) render();
        },
        Math.min(86400000, effective - Date.now() + 20),
      );
  }
  setLabels();
  let edition = 16,
    dict = null,
    page = "home",
    code = "",
    tab = 0,
    revision = 0,
    scrollIPC = 0;
  let result = null,
    centerInfo = null,
    priorSearch = null;
  const classes = () =>
    Object.keys(dict)
      .filter((k) => k.length === 2)
      .sort();
  const children = (k) =>
    Object.keys(dict)
      .filter((v) => v.startsWith(k + "-") && v !== "32-00")
      .sort();
  const title = (k) => (dict[k] || "未收录").split("注：")[0];
  const desc = (k) => (dict[k] || "").split("注：").slice(1).join("注：");
  const version = () =>
    "洛迦诺分类 · " + editionControl.selectedOptions[0].textContent;
  const vacant = (k) =>
    k === "32-00" || k === "23-02" || title(k).includes("空缺");

  const api = (op, arg) => requestQuery("locarno", [op, edition, arg]);
  const isActive = () => !host.hidden;
  function productRow([, id, en, zh], illustrated = false) {
    const art = illustrated
      ? `<button class="thumb" data-art="${id}" aria-label="放大查看${e(zh)}"><img class="${id === result.illustration?.[1] ? "wide-art" : ""}" loading="lazy" decoding="async" src="locarno-products/${id}.svg" alt="${e(zh)}"></button>`
      : "";
    return `<div class="product">${art}<div><b>${e(zh)}</b><div class="sub">${e(en)}</div></div><span class="small">${id}</span></div>`;
  }
  function productList(items) {
    return '<div class="product-list">' +
      items.map((item) => productRow(item, edition === 16)).join("") +
      "</div>";
  }
  const row = (k, target = "detail", end = "") =>
    button(
      target + ":" + k,
      `<b>${k}</b><span>${e(title(k))}</span>${end}${i("right")}`,
      "line",
    );
  const listGroup = (k, open) =>
    group(
      "<b>" + k + "</b><span>" + e(title(k)) + "</span>",
      children(k).length + " 个小类",
      (desc(k) ? '<p class="class-note">' + e(desc(k)) + "</p>" : "") +
        children(k)
          .map((v) => row(v))
          .join(""),
      open,
    );
  function lookupCenters(key) {
    const selected = getPreferredRegion();
    return Object.entries(protectionCenterDatabase)
      .map(([p, group]) => [
        p,
        Object.keys(group).filter((n) => group[n].locarno?.includes(key)),
      ])
      .filter(([, names]) => names.length)
      .sort(([a], [b]) => Number(b === selected) - Number(a === selected));
  }
  function preexam() {
    const data = lookupCenters(code);
    const amount = data.reduce((n, [, names]) => n + names.length, 0);
    const rows = data
      .map(([p, names], idx) => {
        const entries =
          '<div class="matched">' +
          names
            .map((n) =>
              button("center:" + p + ":" + n, i("check") + e(n), "match"),
            )
            .join("") +
          "</div>";
        if (
          ["上海", "天津", "北京", "重庆"].includes(p) &&
          Object.keys(protectionCenterDatabase[p]).length === 1
        )
          return '<div class="direct">' + p + entries + "</div>";
        return group(
          e(p) + (p === getPreferredRegion() ? " · 默认" : ""),
          names.length + " 家",
          entries,
          idx === 0 || names.length > 1,
        );
      })
      .join("");
    return panel(
      code + "　" + e(title(code)),
      amount + " 家中心收录此分类号 · 涉及 " + data.length + " 个省市",
      (vacant(code)
        ? '<p class="sample">当前版本未使用此号，以下仅反映地方原表。</p>'
        : "") +
        (amount
          ? '<div class="info"><span>按省市查看</span>' +
            (rows.includes("<details")
              ? button("expand", "全部展开", "plain")
              : "") +
            '</div><div class="stack">' +
            rows +
            "</div>"
          : "<p>已收录的中心中，未找到列有该号码的原表。</p>") +
        note(
          "仅按地方原表中的分类号匹配。请另行核实备案、受理条件和最新公告。",
        ),
      button("detail:" + code, i("back") + "查看分类", "plain"),
    );
  }
  function center() {
    const [p, n] = centerInfo,
      { locarno: syms = [], scopeNote } = protectionCenterDatabase[p][n];
    return panel(
      e(n),
      e(p) + " · 洛迦诺分类号 " + syms.length + " 个",
      (scopeNote ? '<p class="sample">' + e(scopeNote) + "</p>" : "") +
        syms
          .slice()
          .sort()
          .map((k) => row(k))
          .join(""),
      code
        ? button("pre:" + code, i("back") + "返回预审", "plain")
        : button("centers", "切换中心", "plain"),
    );
  }
  function historyTab() {
    const { changes, removed, fresh, renamed, newTitle, oldTitle } = result;
    const link = (k) =>
      dict[k]
        ? button("detail:" + k, k, "alink")
        : button("latest:" + k, k + "（第16版）", "alink");
    let html =
      '<p class="sub">第 15 版与第 16 版对照 · 产品转移记录追溯至第 10 版</p>';
    if (!oldTitle && newTitle) html += '<p class="sample">第 16 版新增小类</p>';
    if (!newTitle)
      html += '<p class="sample">历史分类号，未列入第 15、16 版。</p>';
    if (oldTitle && newTitle && oldTitle !== newTitle)
      html += group(
        "分类表原文对照",
        "第 15 → 16 版",
        '<div class="compare"><p>第 15 版　' +
          e(oldTitle) +
          "</p><p>第 16 版　" +
          e(newTitle) +
          "</p></div>",
      );
    if (changes.length)
      html +=
        "<h3>产品项转移</h3>" +
        changes
          .slice()
          .sort((a, b) => b[2] - a[2])
          .map(
            ([id, name, v, from, to, printed, former, flag, now, ambiguous]) =>
              `<div class="change"><div>${e(name)} <span class="small">${id} · 第 ${v} 版</span></div>${ambiguous ? '<p class="warning">原转移表中，这个序列号对应两个产品名称。请以所选版本的产品项列表为准。</p>' : ""}${flag ? `<p class="warning">原表字段不一致，待核实。变化栏 ${from} → ${to}，曾用号 ${former}，分类号 ${printed}。第 16 版产品表列为 ${link(now)}。</p>` : '<span class="transfer-links">' + link(from) + " → " + link(to) + "</span>"}</div>`,
          )
          .join("");
    if (renamed.length)
      html += group(
        "中文名称变化",
        renamed.length + " 项",
        renamed
          .map(
            ([id, old, next]) =>
              '<div class="product">' +
              e(old) +
              " → " +
              e(next) +
              ' <span class="small">' +
              id +
              "</span></div>",
          )
          .join(""),
      );
    if (fresh.length)
      html += group(
        "第 16 版新增序列号",
        fresh.length + " 项",
        productList(fresh),
      );
    if (removed.length)
      html += group(
        "第 16 版未再列出的序列号",
        removed.length + " 项",
        removed.map((item) => productRow(item)).join(""),
      );
    if (
      !changes.length &&
      !fresh.length &&
      !removed.length &&
      !renamed.length &&
      oldTitle === newTitle
    )
      html += "<p>所收录的对照表中暂无此小类的变更记录。</p>";
    return (
      '<div class="stack">' +
      html +
      note("分类号变化仅用于检索，不自动改变地方预审范围。") +
      "</div>"
    );
  }
  function productsTab() {
    const list = result.list;
    const ids = new Set(
      priorSearch?.hits.find((h) => h.code === code)?.ids || [],
    );
    const selected = list.filter((r) => ids.has(r[1]));
    const query = priorSearch?.q.normalize("NFKC").toLowerCase().trim();
    const exact = (r) =>
      [r[1], r[2], r[3]].some(
        (s) => s.normalize("NFKC").toLowerCase() === query,
      );
    selected.sort((a, b) => Number(exact(b)) - Number(exact(a)));
    const former = result.changes.filter((r) => ids.has(r[0]) && r[3] === code);
    const historic = former.length
      ? button("tab:2", "该产品涉及转类，查看版本记录" + i("right"), "go")
      : "";
    const first =
      selected.length && selected.length < list.length
        ? "<h3>命中产品项</h3>" + productList(selected)
        : "";
    const body = list.length
      ? "<h3>全部产品项 · " +
        list.length +
        "</h3>" +
        productList(list)
      : "<p>本版未在该小类下列出具体产品项。</p>";
    return first + historic + body;
  }
  function detail() {
    const major = code.slice(0, 2);
    const count = lookupCenters(code).reduce(
      (n, [, names]) => n + names.length,
      0,
    );
    const art = result.illustration;
    const labels = ["产品列表", "分类说明", "版本记录"];
    let content;
    if (tab === 0) content = productsTab();
    if (tab === 1)
      content =
        "<h3>" +
        code +
        "　" +
        e(title(code)) +
        "</h3><p>" +
        e(desc(code) || "此小类没有单列注释。") +
        "</p>" +
        (result.alias && edition === 16
          ? "<p>产品项表名称　" + e(result.alias) + "</p>"
          : "") +
        "<h3>" +
        major +
        "　" +
        e(title(major)) +
        "</h3><p>" +
        e(desc(major) || "该大类没有单列注释。") +
        "</p>";
    if (tab === 2) content = historyTab();
    return `<section class="box">${priorSearch ? '<div class="return">' + button("results", i("back") + "返回检索结果", "plain") + "</div>" : ""}
 <div class="hero"><div class="text"><div class="crumb">${button("class:" + major, major + "　" + e(title(major)))}${i("right")}<span>${code}</span></div>
 <h1 class="title"><span class="code">${code}</span>${e(title(code))}</h1><div class="version">${version()}${vacant(code) ? " · 本版空缺或已停用" : ""}</div>
 ${button("pre:" + code, i("shield") + (count ? "查看 " + count + " 家预审中心" : "查看预审范围") + i("right"), "go")}</div>${art ? productArt(art[1], art[3]) : ""}</div>
 <div class="tabs">${labels.map((s, j) => button("tab:" + j, s, tab === j ? "on" : "")).join("")}</div>
 <div class="body">${content}</div></section>`;
  }
  function searchResults() {
    const { hits, q, pre } = priorSearch;
    return panel(
      e(q) + " · " + hits.length + " 个匹配分类",
      pre ? "请选择具体小类查看预审中心" : "选择分类号查看产品与版本记录",
      hits.length
        ? hits
            .map(({ code: k, samples = [], old = [] }) => {
              const action =
                k.length === 2
                  ? "class"
                  : old.length && !samples.length
                    ? "history"
                    : pre
                      ? "pre"
                      : "detail";
              const description =
                (samples.length
                  ? "<small>" + e(samples.join("、")) + "</small>"
                  : "") +
                (old.length
                  ? '<small class="warning">历史产品项　' +
                    e(old.join("、")) +
                    "</small>"
                  : "");
              return button(
                action + ":" + k,
                "<b>" +
                  k +
                  "</b><span>" +
                  e(title(k)) +
                  description +
                  "</span>" +
                  i("right"),
                "line",
              );
            })
            .join("")
        : "<p>没有匹配的分类或产品。请尝试更短的产品名称，或切换分类表版本。</p>" +
            button("dict", "浏览分类号词典", "go"),
    );
  }
  function drawHome() {
    return (
      '<section class="box blank">' +
      productArt("100529", "扶手椅") +
      '<h2>外观设计分类查询</h2><div class="sub">' +
      version() +
      '</div><div class="row">' +
      button("detail:06-01", "06-01 座椅", "go") +
      button("example:眼镜", "眼镜", "go") +
      button("dict", "分类号词典", "go") +
      "</div></section>"
    );
  }
  function draw() {
    switch (page) {
      case "detail":
        return detail();
      case "pre":
        return preexam();
      case "center":
        return center();
      case "results":
        return searchResults();
      case "dict":
        return panel(
          "分类号词典",
          version() +
            " · " +
            classes().length +
            " 个大类 · " +
            classes().reduce((sum, k) => sum + children(k).length, 0) +
            " 个小类",
          '<div class="stack">' +
            classes()
              .map((k) => listGroup(k, false))
              .join("") +
            "</div>",
        );
      case "class":
        return panel(
          code + "　" + e(title(code)),
          version(),
          '<div class="stack">' + listGroup(code, true) + "</div>",
          priorSearch
            ? button("results", "返回检索结果", "plain")
            : button("dict", "全部大类", "plain"),
        );
      case "error":
        return panel(
          "暂时无法加载外观设计数据",
          "请重试或切换至 IPC 查询。",
          button("retry", "重新加载", "go"),
        );
      case "busy":
        return '<div class="box blank">正在载入分类表…</div>';
      default:
        return drawHome();
    }
  }
  root.innerHTML = `<link rel="stylesheet" href="locarno.css">
<header><div class="wrap"><div class="search"><div class="field">${i("search")}<input placeholder="输入分类号、产品名称或序列号" aria-label="外观设计查询" maxlength="120" spellcheck="false" autocomplete="off"><button type="button" data-go="clear" aria-label="清空">${i("x")}</button></div>
${button("lookup", i("search") + "查询分类号", "act")}${button("review", i("shield") + "预审查询", "outline")}</div></div></header>
<main class="wrap" aria-live="polite"></main>
<dialog class="art-view" aria-labelledby="art-name">
  <form method="dialog"><button aria-label="关闭大图">${i("x")}</button></form>
  <img alt="">
  <b id="art-name"></b><div class="sub"></div>
</dialog>
<nav class="nav">${button("dict", i("book") + "分类号词典")}${button("centers", i("bank") + "保护中心")}${button("clear", i("clear") + "清屏", "clear")}</nav>`;
  const main = root.querySelector("main"),
    field = root.querySelector("input");
  const viewer = root.querySelector(".art-view");
  viewer.addEventListener("click", (event) => {
    if (event.target === viewer) viewer.close();
  });
  viewer.addEventListener("keydown", (event) => {
    if (event.key === "Escape") event.stopPropagation();
  });
  main.addEventListener("click", (event) => {
    const thumb = event.target.closest(".thumb");
    if (!thumb) return;
    const item = thumb.closest(".product");
    viewer.querySelector("img").src = thumb.querySelector("img").src;
    viewer.querySelector("b").textContent = item.querySelector("b").textContent;
    viewer.querySelector(".sub").textContent =
      item.querySelector(".sub").textContent + " · " + thumb.dataset.art;
    viewer.showModal();
  });
  function render(reset = false) {
    viewer.close();
    main.innerHTML = draw();
    if (reset) main.scrollTop = 0;
    for (const el of root.querySelectorAll("header [data-go],nav [data-go]")) {
      const type = el.dataset.go;
      el.classList.toggle(
        "on",
        (type === "dict" && ["dict", "class"].includes(page)) ||
          (type === "centers" && page === "center"),
      );
      if (type === "lookup" || type === "review")
        el.className =
          (type === "review") ===
          (page === "pre" || (page === "results" && priorSearch.pre))
            ? "act"
            : "outline";
    }
  }
  async function setPage(action, key) {
    const seq = ++revision;
    if (!dict) {
      page = "busy";
      field.disabled = true;
      render();
      const data = await api("titles");
      if (seq !== revision) return;
      field.disabled = false;
      if (!data) {
        page = "error";
        render();
        return;
      }
      dict = data;
    }
    if (action === "lookup" || action === "review") {
      const q = field.value.trim();
      if (!q) {
        if (page === "busy") {
          page = "home";
          render(true);
        }
        field.focus();
        field.setCustomValidity("请输入分类号、产品名称或序列号");
        field.reportValidity();
        return;
      }
      const hits = await api("search", q);
      if (seq !== revision) return;
      if (field.value.trim() !== q) {
        page = "home";
        render(true);
        return;
      }
      if (!hits) {
        page = "error";
        render();
        return;
      }
      priorSearch = { q, hits, pre: action === "review" };
      if (hits.length !== 1 || !hits[0].exact) {
        page = "results";
        render(true);
        return;
      }
      priorSearch = null;
      key = hits[0].code;
      action =
        key.length === 2 ? "class" : action === "review" ? "pre" : "detail";
    }
    if (["detail", "pre", "history", "class"].includes(action)) {
      if (!dict[key]) {
        field.value = key;
        return setPage("lookup");
      }
      if (action === "detail" || action === "history") {
        const next = await api("detail", key);
        if (seq !== revision) return;
        if (!next) {
          page = "error";
          render();
          return;
        }
        result = next;
        tab = action === "history" || vacant(key) ? 2 : 0;
        action = "detail";
      }
      field.value = key;
      code = key;
    }
    if (action === "dict" || action === "home") {
      priorSearch = null;
      field.value = "";
      code = "";
    }
    if (action === "results") field.value = priorSearch.q;
    if (action === "home" && isActive()) field.focus({ preventScroll: true });
    field.setCustomValidity("");
    page = action;
    render(true);
  }
  function navigate(target) {
    const [action, key, centerName] = target.split(":");
    if (
      ["pre", "review", "centers", "center"].includes(action) &&
      showPreexamDataNoticeOnce(() => navigate(target))
    )
      return;
    switch (action) {
      case "tab":
        tab = Number(key);
        render();
        return;
      case "expand": {
        const groups = [...main.querySelectorAll("details")],
          open = groups.some((el) => !el.open);
        groups.forEach((el) => (el.open = open));
        return;
      }
      case "example":
        field.value = key;
        setPage("lookup");
        return;
      case "latest":
        editionControl.value = "16";
        edition = 16;
        dict = null;
        priorSearch = null;
        setPage("detail", key);
        return;
      case "center":
        centerInfo = [key, centerName];
        setPage("center");
        return;
      case "centers":
        openProtectionCenterModal();
        return;
      case "retry":
        dict = null;
        setPage(field.value.trim() ? "lookup" : "home");
        return;
      case "clear":
        setPage("home");
        field.focus();
        return;
      default:
        setPage(action, key);
    }
  }
  main.addEventListener(
    "toggle",
    () => {
      const toggleAll = main.querySelector("[data-go=expand]");
      if (toggleAll)
        toggleAll.textContent = main.querySelector("details:not([open])")
          ? "全部展开"
          : "全部收起";
    },
    true,
  );
  root.addEventListener("click", (event) => {
    const target = event.target.closest("[data-go]");
    if (target) navigate(target.dataset.go);
  });
  field.addEventListener("input", () => {
    field.setCustomValidity("");
    revision++;
    if (page === "busy") {
      page = "home";
      render(true);
    }
  });
  field.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      navigate("lookup");
    }
  });
  editionControl.addEventListener("change", () => {
    edition = Number(editionControl.value);
    dict = null;
    priorSearch = null;
    if (page === "center") setPage("center");
    else if (field.value.trim()) setPage("lookup");
    else setPage(page === "dict" ? "dict" : "home");
  });
  function switchMode(loc, key, openCenter = false) {
    if (isActive() === loc && !key) return;
    if (loc) {
      scrollIPC = window.scrollY;
      if (activeMainQueryRevision === viewRevision)
        document
          .getElementById("classificationInput")
          .dispatchEvent(new Event("input"));
    }
    host.hidden = !loc;
    editionControl.hidden = !loc;
    document.body.classList.toggle("loc-active", loc);
    toggle.setAttribute("aria-pressed", String(loc));
    ipcMode.setAttribute("aria-pressed", String(!loc));
    if (loc) {
      if (openCenter) setPage("center");
      else if (key) {
        priorSearch = null;
        setPage("detail", key);
      } else if (!dict || page === "busy") setPage("home");
      field.focus({ preventScroll: true });
    } else {
      syncMainContentOffset();
      window.scrollTo(0, scrollIPC);
      document
        .getElementById("classificationInput")
        .focus({ preventScroll: true });
    }
  }
  toggle.onclick = () => switchMode(true);
  ipcMode.onclick = () => switchMode(false);
  document.getElementById("contentArea").addEventListener("click", (event) => {
    const el = event.target.closest("[data-open-loc]");
    if (el) switchMode(true, el.dataset.openLoc);
  });
  window.locarnoView = {
    active: isActive,
    center(p, n) {
      centerInfo = [p, n];
      code = "";
      priorSearch = null;
      field.value = "";
      if (isActive()) setPage("center");
      else switchMode(true, null, true);
    },
  };
})();
