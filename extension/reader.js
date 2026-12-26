// PDF reader: the server extracts paragraphs and headings from the PDF, this page lays them out as an
// article, then article.js translates it like any web page (Alt+A toggles the original).
(async () => {
  const I = globalThis.YTT_I18N;
  const { uiLang } = await chrome.storage.sync.get({ uiLang: "auto" });
  I.setLang(uiLang);
  I.apply();
  const t = I.t;
  const src = new URLSearchParams(location.search).get("src") || "";
  const $ = (id) => document.getElementById(id);
  $("orig").href = src;

  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };

  const fail = (msg) => {
    $("state").textContent = msg;
    $("state").classList.add("err");
  };

  if (!/^(https?|file):/i.test(src)) return fail(t("readerError", t("readerNoSrc")));

  let doc;
  try {
    doc = await new Promise((resolve, reject) =>
      chrome.runtime.sendMessage({ type: "api", path: "/pdf", method: "POST", body: { url: src } }, (r) =>
        r && r.ok ? resolve(r.data) : reject(new Error(r ? r.error : t("noResponse")))));
  } catch (e) {
    return fail(t("readerError", e.message));
  }

  const main = $("doc");
  main.textContent = "";
  const title = doc.title || decodeURIComponent(src.split("/").pop() || "PDF");
  document.title = title + " · Linvo";
  main.append(el("h1", "", title), el("div", "meta notranslate", t("readerPages", doc.pages)));

  let page = 1, refs = null;
  for (const b of doc.blocks) {
    if (b.page !== page) {
      page = b.page;
      main.append(el("div", "pg notranslate", `— ${page} —`));
    }
    if (b.kind === "h" && b.text === title && b.page === 1) continue; // already the page title
    const parent = refs || main;
    if (b.kind === "h") {
      const h = el("h2", "", b.text);
      if (/^(?:\d+\.?\s+)?(references|bibliography|kaynakça|literature cited)$/i.test(b.text)) {
        refs = el("section", "references");
        main.append(h, refs);
      } else {
        refs = null;
        main.append(h);
      }
    } else if (b.kind === "authors") {
      parent.append(el("p", "authors notranslate", b.text));
    } else if (b.kind === "raw") {
      parent.append(el("p", "raw notranslate", b.text));
    } else {
      parent.append(el("p", "", b.text));
    }
  }

  // Translate right away: the reader is only opened to read the paper in your language.
  sessionStorage.setItem("linvo-article", "1");
  const s = document.createElement("script");
  s.src = "article.js";
  document.body.append(s);
})();
