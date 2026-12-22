import { hasManagedSite, managedSite } from "./published-site";
import {
  liveComments,
  liveInteractions,
  readOnlyComments,
  readOnlyFriends,
} from "./live-mode";
import { icon } from "./icons";
import { safeMarkdown } from "./published-blog";
import { workAnchor, workRelease } from "./published-works";
import { toRoutePath, safePage, calendarMonth } from "./routing";
import {
  projects,
  articles,
  moments,
  groups,
  cats,
  workNames,
  slugs,
  specs,
  galleries,
  histories,
  getProjects,
  getProjectBySlug,
  hasWorksSnapshot,
  inWork,
  blogPath,
  social,
} from "./content";
export const heartKey = (id) => (id === "m1" ? "like" : "love" + id);
export function makeView({
  route = "",
  q = new URLSearchParams(),
  reading = 17,
  currentMonth = "",
  art,
  get = (_key) => null,
  last = {},
}) {
  const esc = (v) =>
    String(v).replace(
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
  const btn = (action, body, cls = "", label = "") =>
    `<button class="${cls}" data-action="${esc(action)}" ${label ? 'aria-label="' + esc(label) + '"' : ""}>${body}</button>`;
  const link = (to, body, cls = "") =>
    `<a ${body === icon("back") ? 'aria-label="' + (cls === "reverse" ? "下一页" : "上一页") + '"' : ""} href="${esc(toRoutePath(to))}" data-portal class="${cls}">${body}</a>`;
  const ext = (url, body, cls = "") =>
    `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer" class="${cls}">${body}</a>`;
  const img = (key, alt = "") =>
    `<img src="${art(key)}" data-art="${key}" alt="${esc(alt)}">`;
  const pad = (n) => String(n).padStart(2, "0");
  const dateText = (d) => d.replace(/^(\d+)-(\d+)-(\d+)$/, "$1 年 $2 月 $3 日");
  const join = (arr, f) => arr.map(f).join("");
  const url = (path, fields = {}) => {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(fields)) if (v) params.set(k, v);
    return path + (params.size ? "?" + params : "");
  };
  const apply = (fields) =>
    url(route, { ...Object.fromEntries(q), page: "", ...fields });
  const back = (to, label) => btn("back:" + to, icon("back") + label, "return");
  const genericTitle = (name, n) =>
    `<h1>${name} ${n == null ? "" : "<small>" + n + "</small>"}</h1>`;
  const wrap = (s, k = "") => `<div class="glass pane ${k}">${s}</div>`;
  function works() {
    const type = q.get("type"),
      list = hasWorksSnapshot
        ? getProjects()
            .map((work, i) => [work, i])
            .filter(([work]) => work.catalog && (!type || work.group === type))
            .map(([, i]) => i)
        : [0, 1, 2, 3].filter(
            (i) => !type || (i < 2 ? "game" : "windows") === type,
          );
    return (
      genericTitle("我的作品", list.length) +
      `<div class="lineTabs">${join(["全部", "游戏", "Windows 工具"], (t, i) => link(url("works", { type: ["", "game", "windows"][i] }), t, (type || "") === ["", "game", "windows"][i] ? "current" : ""))}</div><div class="two">${join(list, (i) => link(inWork(i), img(hasWorksSnapshot ? getProjects()[i].icon : slugs[i], workNames[i]) + `<span><b>${esc(workNames[i])}</b><small>${esc(projects[i][0])} · ${esc(hasWorksSnapshot ? getProjects()[i].listLabel : ["多人在线地产桌游", "经典 2.5D 牌桌", "桌面整理", "快捷操作"][i])}</small><strong>查看详情 ${icon("right")}</strong></span>${icon("out")}`, "glass work pane"))}</div>`
    );
  }
  function detail(i) {
    const work = getProjects()[i];
    const p = projects[i],
      s = specs[i],
      gallery = galleries[i],
      logs = [[p[2], p[3]], ...histories[i]],
      selected = q.get("release") || "1";
    const isPortal = hasWorksSnapshot ? work.slug === "portal" : i === 5;
    const isPolytour = hasWorksSnapshot ? work.slug === "polytour" : i === 0;
    const activeRelease = hasWorksSnapshot
      ? workRelease(work, q.get("release"))
      : undefined;
    const splits = [
      1,
      s.findIndex(
        (x, j) =>
          j > 1 &&
          ["游戏地图", "桌面设计", "实现方式", "操作方式", "界面"].includes(x),
      ),
      s.length,
    ];
    const factItems =
      hasWorksSnapshot && work.parameters.length
        ? join(
            work.parameters,
            (param) =>
              "<div><small>" +
              esc(param.label) +
              "</small>" +
              join(param.values, (v) => "<span>" + esc(v) + "</span>") +
              "</div>",
          )
        : join(
            [0, 1],
            (j) =>
              "<div><small>" +
              esc(s[splits[j]] ?? "") +
              "</small>" +
              join(
                s.slice(splits[j] + 1, splits[j + 1]),
                (v, k) =>
                  "<span>" +
                  (isPolytour
                    ? icon(
                        j
                          ? ["layers", "peak", "spark"][k]
                          : ["game", "people"][k],
                      )
                    : "") +
                  esc(v) +
                  "</span>",
              ) +
              "</div>",
          );
    const releaseItems = hasWorksSnapshot
      ? (activeRelease ? "" : "<small>此版本暂无记录</small>") +
        join(work.changelog, (entry, j) => {
          const ver = entry.version
            ? "<small>" + esc(entry.version) + "</small>"
            : "";
          const published = entry.date
            ? '<time datetime="' +
              entry.date +
              '">' +
              esc(dateText(entry.date)) +
              "</time>"
            : "";
          const external = entry.releaseUrl
            ? ext(entry.releaseUrl, "查看 Release", "pill")
            : "";
          return (
            '<details id="' +
            workAnchor(entry) +
            '" data-log-id="' +
            esc(entry.id) +
            '" ' +
            (entry === activeRelease ? "open" : "") +
            "><summary>" +
            (!j ? "<mark>最新</mark>" : "") +
            esc(entry.title) +
            ver +
            "</summary><p>" +
            esc(entry.description) +
            "</p>" +
            published +
            (entry.markdown ? safeMarkdown(entry.markdown) : "") +
            external +
            "</details>"
          );
        })
      : (logs.some((_, j) => String(j + 1) === selected)
          ? ""
          : "<small>此版本暂无记录</small>") +
        "\n " +
        join(
          logs,
          (entry, j) =>
            '<details id="rel' +
            (j + 1) +
            '" ' +
            (String(j + 1) === selected ? "open" : "") +
            "><summary>" +
            (!j ? "<mark>最新</mark>" : "") +
            entry[0] +
            "</summary><p>" +
            entry[1] +
            "</p></details>",
        );
    return (
      back("works", "返回作品") +
      `<div class="detail">
 ${wrap(
   `<button class="mainPic" data-action="projectZoom" aria-label="放大插画">${img(gallery[0], p[0])}</button>
 <div class="thumbs">${gallery.length > 1 ? join(gallery, (key, j) => btn("thumb:" + j, img(key), j ? "" : "chosen", "查看插画 " + (j + 1))) : ""}</div>`,
   "gallery",
 )}
 <div class="glass pane info"><div class="identity">${img(hasWorksSnapshot ? work.icon : gallery[0])}<div><h1>${isPortal && !hasWorksSnapshot ? "个人主页" : esc(isPortal ? workNames[i] : p[0] + " " + workNames[i])}</h1><p>${esc(s[0])}</p></div></div>
 <div class="acts">${work.online ? ext(work.online, (isPolytour ? "开始游戏 " : "在线体验 ") + icon("out"), "solid") : ""}${isPortal ? link("", "回到首页", "pill") : work.github ? ext(work.github, "GitHub " + icon("out"), "pill") : ""}${work.download ? ext(work.download, "下载", "pill") : ""}${btn("release", "更新日志", "accent")}</div>
 <div class="facts">${factItems}</div></div></div>${hasWorksSnapshot && work.description ? '<section class="glass pane"><h3>详细介绍</h3>' + safeMarkdown(work.description) + "</section>" : ""}
 <section class="glass pane releases"><h3>更新日志</h3>${releaseItems}</section>`
    );
  }

  function cloud(items) {
    const words = [...new Set(items.flatMap((a) => a.tags))];
    return wrap(
      join(words, (w) =>
        link(
          apply({
            tag: q.get("tag") === w ? "" : w,
            date: "",
            category: "",
            month: "",
          }),
          esc(w),
          q.get("tag") === w ? "current" : "",
        ),
      ),
      "wordcloud",
    );
  }
  function calendar(items) {
    const dt = calendarMonth(
      currentMonth || q.get("date")?.slice(0, 7) || q.get("month"),
      items[0]?.date.slice(0, 7) || new Date().toISOString().slice(0, 7),
    );
    let [y, m] = dt.split("-").map(Number);
    const days = new Date(y, m, 0).getDate(),
      off = (new Date(y, m - 1, 1).getDay() + 6) % 7;
    const dates = items.map((a) => a.date);
    return `<div class="calendar" data-month="${dt}"><div>${btn("month:-1", icon("back"), "", "上个月")}<b>${y} 年 ${m} 月</b>${btn("month:1", icon("back"), "reverse", "下个月")}</div>
 <section>${join([..."一二三四五六日"], (w) => "<small>" + w + "</small>")}${"<span></span>".repeat(off)}${join(
   Array.from({ length: days }),
   (_, i) => {
     const d = dt + "-" + pad(i + 1);
     return dates.includes(d)
       ? link(
           apply({
             date: d === q.get("date") ? "" : d,
             month: "",
             tag: "",
             category: "",
           }),
           i + 1,
           q.get("date") === d ? "picked" : "hasPost",
         )
       : "<span>" + (i + 1) + "</span>";
   },
 )}</section></div>`;
  }
  function sidebar(items, isBlog) {
    return `<aside>${cloud(items)}${wrap(calendar(items), "calbox")}<div><h2>精选${isBlog ? "文章" : "动态"}</h2>${wrap(
      join(items.slice(0, 3), (a) =>
        link(
          (isBlog ? "blog/" : social + "/") + a.id,
          (isBlog ? "" : img(a.photos[0] || "ocean")) +
            "<span>" +
            esc(a.title) +
            "</span>" +
            (isBlog ? "" : "<small>" + a.date.slice(5) + "</small>"),
          "featured",
        ),
      ),
      "features",
    )}</div></aside>`;
  }
  function cardPost(a) {
    return link(
      "blog/" + a.id,
      (a.cover ? img(a.cover) : "") +
        `<div><b>${esc(a.title)}</b><p>${a.snapshot ? esc(a.snapshot.excerpt) : a.body[0][1]}</p><small>${dateText(a.date).replace(/^.*?年 /, "")}　 ·　${a.category}</small></div>`,
      "glass pane postCard",
    );
  }
  function responses(id) {
    try {
      return JSON.parse(get("reply" + id) || "[]");
    } catch {
      return [];
    }
  }
  function love(id) {
    if (liveInteractions)
      return btn("love:" + id, icon("heart") + "—", "", "正在读取点赞");
    const liked = get(heartKey(id)) === "true";
    return btn(
      "love:" + id,
      icon("heart") + (moments.find((a) => a.id === id).likes + Number(liked)),
      liked ? "loved" : "",
      liked ? "取消点赞" : "点赞",
    );
  }
  function moment(a) {
    const replies = liveComments ? [] : responses(a.id);
    return `<article class="glass pane status"><div class="author">${img("leaf")}<b>duanfq</b> <time>${dateText(a.date)}</time></div><p>${esc(a.text).replaceAll("\n", "<br>")}</p>
 <div class="photos">${join(a.photos, (name, j) => btn("zoom:" + a.id + ":" + j, img(name, a.title + " " + (j + 1))))}</div>
 <div class="reaction">${btn("share:" + social + "/" + a.id, icon("share"), "", "分享动态")}${readOnlyComments ? "" : '<span data-love="' + a.id + '">' + love(a.id) + "</span>"}${btn("reply:" + a.id, icon("comment") + "<span>" + (liveComments ? "—" : replies.length) + "</span>", "", "评论")}</div>
 <div id="reply-${a.id}" hidden class="discussion"><div>${join(replies, (r) => "<p>我 · " + esc(r) + "</p>")}</div>${liveComments ? "" : '<form data-id="' + a.id + '"><input required maxlength="200" placeholder="写条评论，仅在本机保存" aria-label="评论内容"><button class="pill">保存</button></form>'}</div></article>`;
  }
  function feed(isBlog, id) {
    const path = isBlog ? blogPath : social,
      items = isBlog ? articles : moments;
    const tag = q.get("tag"),
      cat = q.get("category"),
      date = q.get("date"),
      month = q.get("month");
    const list = items.filter(
      (a) =>
        (!id || a.id === id) &&
        (!tag || a.tags.includes(tag)) &&
        (!cat || a.category === cat) &&
        (!date || a.date === date) &&
        (!month || a.date.startsWith(month)),
    );
    const max = Math.ceil(list.length / (isBlog ? 5 : 3)),
      num = safePage(q.get("page"), list.length, isBlog ? 5 : 3),
      count = isBlog ? 5 : 3;
    const pager =
      max <= 1
        ? ""
        : `<div class="pager">${num > 1 ? link(apply({ page: num - 1 }), icon("back")) : ""}${join(Array.from({ length: max }), (_, i) => link(apply({ page: i + 1 }), i + 1, i + 1 === num ? "picked" : ""))}${num < max ? link(apply({ page: num + 1 }), icon("back"), "reverse") : ""}</div>`;
    const toTab = (to) =>
      tag ? url(to, { tag }) : to === path ? path : last[to] || to;
    return `<div class="glass switch">${link(toTab(social), "朋友圈", isBlog ? "" : "picked")}${link(toTab(blogPath), "博客", isBlog ? "picked" : "")}</div>
 <div class="columns"><div class="stream">${isBlog ? `<div class="lineTabs">${join(["全部", ...new Set(cats)], (c, i) => link(url(blogPath, { category: i ? c : "" }), c, (cat || "全部") === c ? "current" : ""))}${link(blogPath + "/archive", icon("calendar") + "归档", "archive")}</div>` : ""}
 ${id ? back(social, "全部朋友圈") : ""}
 ${tag || date || month ? link(path, esc([tag, date, month].filter(Boolean).join(" · ")) + "　×", "pill filter") : ""}
 <div class="${isBlog ? "postList" : "timeline"}">${join(list.slice((num - 1) * count, num * count), isBlog ? cardPost : moment) || wrap("没有符合条件的内容。" + link(path, "清空筛选", "accent"))}</div>${pager}</div>${sidebar(items, isBlog)}</div>`;
  }
  function archive() {
    return (
      back(blogPath, "返回博客") +
      genericTitle("文章归档", articles.length) +
      wrap(
        join(
          [...new Set(articles.map((a) => a.date.slice(0, 7)))],
          (m) =>
            link(url(blogPath, { month: m }), m, "accent") +
            join(
              articles.filter((a) => a.date.startsWith(m)),
              (a) =>
                link(
                  "blog/" + a.id,
                  esc(a.title) + "<small>" + a.date + "</small>",
                  "archiveItem",
                ),
            ),
        ),
        "archiveList",
      )
    );
  }
  function toc(a) {
    return join(a.body, ([title], i) =>
      btn("chapter:" + i, esc(title), "chapter"),
    );
  }
  function read(a) {
    const i = articles.indexOf(a);
    return `<div class="columns reader"><div><div class="readingBar">${back(blogPath, "返回博客")}${btn("toc", icon("book") + "目录", "pill mobileOnly")}${btn("font", "Aa", "pill", "调整字号")}${btn("share:blog/" + a.id, icon("share"), "pill", "分享文章")}</div>
 <article class="glass pane paper"><h1>${esc(a.title)}</h1><div class="metadata">duanfq　 ·　${dateText(a.date)}　 ·　${a.category}</div>
 ${a.cover ? img(i === 0 ? "pet-wide" : a.cover) : ""}
 <div class="copy" style="font-size:${reading}px">${join(a.body, ([title, text], j) => `<section id="ch${j}"><h3>${esc(title)}</h3>${a.snapshot ? safeMarkdown(text) : "<p>" + text + "</p>"}</section>`)}</div>
 <div class="articleTags">${join(a.tags, (t) => link(url(blogPath, { tag: t }), "# " + esc(t)))}</div></article>
 <div class="related">${i > 0 ? link("blog/" + articles[i - 1].id, "上一篇 · " + esc(articles[i - 1].title)) : "<span></span>"}${i < articles.length - 1 ? link("blog/" + articles[i + 1].id, "下一篇 · " + esc(articles[i + 1].title)) : ""}</div></div>
 <aside class="contents">${wrap("<h3>文章目录</h3>" + toc(a))}${btn("top", icon("right"), "pill up", "回到顶部")}</aside></div>`;
  }
  const glyphs = [
    "atom",
    "spark",
    "heart",
    "git",
    "peak",
    "code",
    "book",
    "pen",
    "compass",
    "layers",
    "pen",
    "search",
    "pane",
    "game",
    "orbit",
    "compass",
    "rss",
    "book",
  ];
  function siteCard([title, desc, host]) {
    const j = groups.flatMap((g) => g[1]).findIndex((x) => x[0] === title);
    const hue = [
      194, 263, 350, 158, 24, 213, 96, 28, 181, 305, 252, 203, 157, 29, 144,
      179, 120, 207,
    ][j];
    return ext(
      "https://" + host,
      `<i style="--h:${hue}">${icon(glyphs[j])}</i><span><b>${title}</b><small>${desc}</small></span>${icon("out")}`,
      "glass pane resource",
    );
  }
  function links() {
    const index = Number(q.get("group") || 0);
    const categories =
      readOnlyFriends && !groups.some(([label]) => label === "友链")
        ? [...groups, ["友链", []]]
        : groups;
    return (
      '<h1 class="linkTitle">' +
      icon("compass") +
      " 好站</h1>" +
      `<div class="lineTabs groups">${join(categories, ([label], i) => link(url("links", { group: i }), label, index === i ? "current" : ""))}</div>
 ${join(categories, ([label, rows], i) => {
   const onlyApproved = readOnlyFriends && label === "友链";
   const items = onlyApproved ? [] : rows;
   const empty = onlyApproved
     ? "正在读取已审核友链…"
     : "暂未收录友链。" +
       (readOnlyFriends ? "" : btn("friend", "交换友链", "pill"));
   return `<section class="linkGroup" id="group${i}"${(liveInteractions || readOnlyFriends) && label === "友链" ? " data-live-friends" : ""}><h2>${label}　${items.length}</h2>${items.length ? '<div class="resources">' + join(items, siteCard) + "</div>" : wrap(empty, "emptyFriend")}</section>`;
 })}${readOnlyFriends ? "" : btn("friend", "交换友链", "pill swap")}`
    );
  }
  function about() {
    const profile = managedSite.profile;
    const aboutText = hasManagedSite
      ? safeMarkdown(profile.about)
      : "<p>喜欢做能和朋友一起玩的游戏，<br>也写一些让日常操作更顺手的小工具。</p>";
    const contact =
      hasManagedSite && profile.showContact
        ? ext(esc(profile.contactUrl), "公开联系入口", "pill")
        : "";
    return `<section class="glass pane aboutHero">${img(profile.illustration, "窗边的书桌和三花猫")}<div><small>关于我</small><h1>你好，我是 <em>${esc(profile.name)}</em></h1>${aboutText}${ext(esc(profile.github), icon("git") + (hasManagedSite ? " GitHub " : " GitHub · duanap ") + icon("out"), "pill")}${contact}</div></section>
 <h2 class="aboutHeading">我在做的事</h2><div class="two">${join([0, 2], (i) => wrap(`<div class="collage">${img(i ? "autohidecn" : "board")}${img(i ? "mouseside" : "cards")}</div><div><h3>${i ? "让桌面更顺手" : "和朋友玩一局"}</h3><p>${i ? "把重复的桌面操作，变成一个顺手的小动作。" : "掷骰子、买地，或者围坐在一张牌桌旁。"}</p>${hasWorksSnapshot ? join((i ? ["autohidecn", "mouseside"] : ["polytour", "hearts"]).map(getProjectBySlug).filter(Boolean), (work) => link("works/" + work.slug, esc(work.name) + " " + icon("out"), "accent")) : join([i, i + 1], (n) => link(inWork(n), projects[n][0] + " " + icon("out"), "accent"))}</div>`, "aboutItem"))}</div>
 ${wrap(img("leaf") + "偶尔写写设计和开发中的小事。" + link(blogPath, "读我的博客", "accent"), "aboutEnd")}`;
  }

  function markup() {
    let html = "",
      title = "",
      focus = "";
    const [main, sub, id] = route.split("/");
    const activeWork = slugs.indexOf(sub);
    const activeArticle = articles.find((a) => a.id === sub);
    let section = "";
    if (!route) {
      section = "首页";
    } else if (route === "works") {
      section = title = "作品";
      html = works();
    } else if (main === "works" && activeWork >= 0 && !id) {
      section = "作品";
      const work = getProjects()[activeWork];
      title =
        (hasWorksSnapshot ? work.seoTitle : null) || projects[activeWork][0];
      html = detail(activeWork);
      if (q.has("release")) {
        const release = hasWorksSnapshot
          ? workRelease(work, q.get("release"))
          : undefined;
        focus = hasWorksSnapshot
          ? release
            ? workAnchor(release)
            : ""
          : "rel" + Number(q.get("release"));
      }
    } else if (route === blogPath + "/archive") {
      section = "动态";
      title = "文章归档";
      html = archive();
    } else if (
      main === "activity" &&
      !route.split("/")[3] &&
      ((sub === "moments" && (!id || moments.some((item) => item.id === id))) ||
        (sub === "blog" && !id))
    ) {
      section = "动态";
      title = sub === "blog" ? "博客" : "朋友圈";
      html = feed(sub === "blog", id);
    } else if (main === "blog" && activeArticle && !id) {
      section = "动态";
      title = activeArticle.title;
      html = read(activeArticle);
      if (q.has("chapter")) focus = "ch" + Number(q.get("chapter"));
    } else if (route === "links") {
      section = title = "好站";
      html = links();
      if (q.has("group")) focus = "group" + Number(q.get("group"));
    } else if (route === "about") {
      section = title = "关于";
      html = about();
    } else {
      section = "";
      title = "找不到页面";
      html = wrap("没有找到这个页面。" + link("", "返回首页", "accent"));
    }
    return { html, title, focus, section, activeWork, activeArticle };
  }
  return {
    markup,
    esc,
    btn,
    link,
    ext,
    img,
    pad,
    dateText,
    join,
    url,
    calendar,
    toc,
    love,
    responses,
  };
}
