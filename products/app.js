(function () {
  "use strict";

  const FAV_KEY = "xincheng_nanshan_favs_v1";
  const PAGE_SIZE = 24;

  // Global fulltext store populated by ft_*.js chunks
  const fulltextMap = Object.create(null);
  let loadedChunks = 0;
  let totalChunks = 0;
  let fulltextReady = false;

  const state = {
    query: "",
    scope: "all",       // all | meta | dm | prov
    category: "ALL",
    subCategory: "",
    mainFilter: "",
    currencyFilter: "",
    docFilter: "",
    statusFilter: "",
    sort: "relevance",
    onlyFav: false,
    visibleCount: PAGE_SIZE,
    favorites: new Set(),
    lastResults: [],
  };

  const modalState = {
    product: null,
    tab: "info",        // info | dm | prov
    docQuery: "",
    hitIndex: -1,
    hitNodes: [],
  };

  // DOM refs
  const $ = (id) => document.getElementById(id);
  const elStatsChip = $("catalog-stats-chip");
  const elFtChip = $("fulltext-status-chip");
  const elSearchInput = $("search-input");
  const elClearBtn = $("clear-search-btn");
  const elFavToggle = $("fav-toggle-btn");
  const elFavCount = $("fav-count");
  const elCatBar = $("category-bar");
  const elSubCatBar = $("subcat-bar");
  const elFilterMain = $("filter-main");
  const elFilterCurrency = $("filter-currency");
  const elFilterDoc = $("filter-doc");
  const elFilterStatus = $("filter-status");
  const elSortSelect = $("sort-select");
  const elResetBtn = $("reset-filters-btn");
  const elResultSummary = $("result-summary");
  const elGrid = $("product-grid");
  const elLoadMore = $("load-more-wrap");
  const elFooterInfo = $("footer-updated-info");
  const elToast = $("toast");

  // Modal DOM
  const elModal = $("reader-modal");
  const elModalCode = $("modal-prod-code");
  const elModalTitle = $("modal-prod-title");
  const elModalClose = $("modal-close-btn");
  const elModalPdfLinks = $("modal-pdf-links");
  const elModalSearchBar = $("modal-search-bar");
  const elModalSearchInput = $("modal-search-input");
  const elModalHitCount = $("modal-hit-count");
  const elModalPrev = $("modal-prev-hit");
  const elModalNext = $("modal-next-hit");
  const elModalBody = $("modal-body");
  const elTabBtnDm = $("tab-btn-dm");
  const elTabBtnProv = $("tab-btn-prov");

  // Utilities
  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function escapeRegex(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function tokenizeQuery(q) {
    return String(q || "")
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
  }

  function highlightHtml(text, tokens) {
    const safe = escapeHtml(text || "");
    if (!tokens || !tokens.length) return safe;
    const sorted = [...tokens].sort((a, b) => b.length - a.length);
    const re = new RegExp("(" + sorted.map(escapeRegex).join("|") + ")", "gi");
    return safe.replace(re, "<mark>$1</mark>");
  }

  let toastTimer = null;
  function showToast(msg) {
    elToast.textContent = msg;
    elToast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => elToast.classList.remove("show"), 2400);
  }

  function copyText(text, okMsg) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(
        () => showToast(okMsg || "已複製到剪貼簿"),
        () => fallbackCopy(text, okMsg)
      );
    } else {
      fallbackCopy(text, okMsg);
    }
  }

  function fallbackCopy(text, okMsg) {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand("copy");
      showToast(okMsg || "已複製到剪貼簿");
    } catch (e) {
      showToast("複製失敗，請手動選取");
    }
    document.body.removeChild(ta);
  }

  // Favorites persistence
  function loadFavorites() {
    try {
      const raw = localStorage.getItem(FAV_KEY);
      if (raw) {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) {
          state.favorites = new Set(arr.map(String));
        }
      }
    } catch (e) {}
    updateFavUI();
  }

  function saveFavorites() {
    try {
      localStorage.setItem(FAV_KEY, JSON.stringify([...state.favorites]));
    } catch (e) {}
    updateFavUI();
  }

  function updateFavUI() {
    elFavCount.textContent = state.favorites.size;
    elFavToggle.classList.toggle("active", state.onlyFav);
  }

  // Catalog validation
  const CATALOG = window.NANSHAN_CATALOG;
  if (!CATALOG || !Array.isArray(CATALOG.products)) {
    elStatsChip.textContent = "尚未產生商品資料";
    elFtChip.textContent = "請先執行 fetch_nanshan.py";
    elGrid.innerHTML = `
      <div class="empty-state" style="grid-column:1/-1;">
        <h3>尚未找到商品資料檔（data/catalog.js）</h3>
        <p>請先於終端機執行 <code>python products/scripts/fetch_nanshan.py</code> 抓取南山官網商品 DM 與保單條款。</p>
      </div>`;
    return;
  }

  const PRODUCTS = CATALOG.products;
  const CATEGORIES = CATALOG.categories || [];
  const PRODUCT_BY_ID = Object.create(null);

  // Pre-compute lowercase search fields on each product for instant filtering
  PRODUCTS.forEach((p, idx) => {
    p._idx = idx;
    p._titleLow = (p.title || "").toLowerCase();
    p._codeLow = (p.code || "").toLowerCase();
    p._codesLow = (p.codes || []).map((c) => c.toLowerCase());
    p._descLow = (p.desc || "").toLowerCase();
    p._assureLow = (p.assure_list || []).join(" ").toLowerCase();
    p._catsLow = (p.categories || []).map((c) => `${c.main} ${c.sub}`).join(" ").toLowerCase();
    p._metaAllLow = [
      p._titleLow,
      p._codeLow,
      p._codesLow.join(" "),
      p._descLow,
      p._assureLow,
      p._catsLow,
      (p.currency || "").toLowerCase(),
      (p.main_list || []).join(" ").toLowerCase(),
      (p.memo || "").toLowerCase(),
    ].join(" ");
    p._dmFiles = (p.files || []).filter((f) => f.category === "DM");
    p._provFiles = (p.files || []).filter((f) => f.category === "PROVISION");
    p._otherFiles = (p.files || []).filter((f) => f.category !== "DM" && f.category !== "PROVISION");
    PRODUCT_BY_ID[p.id] = p;
  });

  // Update header stats
  const st = CATALOG.stats || {};
  const discCount = PRODUCTS.filter((p) => p.discontinued).length;
  const discNote = discCount > 0 ? `（含 ${discCount} 項已下架）` : "";
  elStatsChip.textContent = `共 ${PRODUCTS.length} 項商品${discNote}｜DM ${st.total_dm_files || 0} 份｜條款 ${st.total_provision_files || 0} 份`;
  elFooterInfo.textContent = `最後抓取更新時間：${CATALOG.updated_at || "未知"}（索引總頁數：${(st.total_pages_indexed || 0).toLocaleString()} 頁）`;

  // Fulltext chunk callback & loader (works on both HTTPS and file://)
  window.__NANSHAN_FT_CHUNK__ = function (_chunkIdx, chunkData) {
    if (chunkData && typeof chunkData === "object") {
      for (const pid in chunkData) {
        if (Object.prototype.hasOwnProperty.call(chunkData, pid)) {
          const entry = chunkData[pid];
          fulltextMap[pid] = {
            dm: entry.dm || "",
            prov: entry.prov || "",
            dmLow: (entry.dm || "").toLowerCase(),
            provLow: (entry.prov || "").toLowerCase(),
          };
        }
      }
    }
    loadedChunks += 1;
    updateFulltextStatus();
    // Re-run search if user already typed a query or opened reader modal
    if (state.query.trim()) {
      runSearch(false);
    }
    if (modalState.product && (modalState.tab === "dm" || modalState.tab === "prov")) {
      renderModalContent();
    }
  };

  function updateFulltextStatus() {
    if (totalChunks === 0) {
      fulltextReady = true;
      elFtChip.textContent = "✓ 目錄已載入";
      elFtChip.className = "status-chip ready";
      return;
    }
    if (loadedChunks >= totalChunks) {
      fulltextReady = true;
      elFtChip.textContent = `✓ DM／條款全文檢索就緒（${(st.total_pages_indexed || 0).toLocaleString()} 頁）`;
      elFtChip.className = "status-chip ready";
    } else {
      elFtChip.textContent = `⏳ 載入條款全文索引 (${loadedChunks}/${totalChunks})…`;
      elFtChip.className = "status-chip loading";
    }
  }

  function loadFulltextChunks() {
    const chunks = CATALOG.fulltext_chunks || [];
    totalChunks = chunks.length;
    updateFulltextStatus();
    if (!chunks.length) return;

    // Load sequentially/gently so UI stays responsive on mobile & iPad
    let i = 0;
    function loadNext() {
      if (i >= chunks.length) return;
      const script = document.createElement("script");
      script.src = `./data/${chunks[i]}`;
      script.async = true;
      script.onload = () => {
        i += 1;
        setTimeout(loadNext, 25);
      };
      script.onerror = () => {
        loadedChunks += 1;
        updateFulltextStatus();
        i += 1;
        setTimeout(loadNext, 25);
      };
      document.body.appendChild(script);
    }
    setTimeout(loadNext, 60);
  }

  // Extract a readable snippet with [第N頁] around the first matching token
  function extractSnippet(rawText, lowText, tokens) {
    if (!rawText || !lowText || !tokens.length) return null;
    let firstPos = -1;
    let totalHits = 0;

    for (const tk of tokens) {
      let idx = lowText.indexOf(tk);
      if (idx !== -1 && (firstPos === -1 || idx < firstPos)) {
        firstPos = idx;
      }
      // Count up to 30 hits for speed
      let count = 0;
      let searchFrom = 0;
      while (idx !== -1 && count < 30) {
        count += 1;
        searchFrom = idx + tk.length;
        idx = lowText.indexOf(tk, searchFrom);
      }
      totalHits += count;
    }

    if (firstPos === -1) return null;

    // Find nearest preceding [第N頁] marker
    const before = rawText.slice(Math.max(0, firstPos - 2500), firstPos);
    const pageMatches = before.match(/\[第(\d+)頁\]/g);
    const pageLabel = pageMatches && pageMatches.length
      ? pageMatches[pageMatches.length - 1].replace(/[\[\]]/g, "")
      : "";

    const start = Math.max(0, firstPos - 42);
    const end = Math.min(rawText.length, firstPos + 110);
    let snippet = rawText.slice(start, end).replace(/\[第\d+頁\]/g, " ").replace(/\s+/g, " ").trim();
    if (start > 0) snippet = "…" + snippet;
    if (end < rawText.length) snippet = snippet + "…";

    return {
      page: pageLabel,
      hits: totalHits >= 30 ? "30+" : String(totalHits),
      snippet,
    };
  }

  // Evaluate one product against current filters & query
  function scoreProduct(p, tokens) {
    // 1. Category / Sub-category filter
    if (state.category !== "ALL") {
      const catMatch = (p.categories || []).some((c) => {
        if (c.main !== state.category) return false;
        if (state.subCategory && c.sub !== state.subCategory) return false;
        return true;
      });
      if (!catMatch) return null;
    }

    // 2. Favorites filter
    if (state.onlyFav && !state.favorites.has(p.id)) return null;

    // 3. Main/Rider filter
    if (state.mainFilter) {
      if (!(p.main_list || []).includes(state.mainFilter)) return null;
    }

    // 4. Currency filter
    if (state.currencyFilter) {
      const cur = (p.currency || "") + " " + (p.tag_list || []).join(" ");
      if (!cur.includes(state.currencyFilter)) return null;
    }

    // 5. Doc availability filter
    if (state.docFilter === "dm" && !p._dmFiles.length) return null;
    if (state.docFilter === "prov" && !p._provFiles.length) return null;
    if (state.docFilter === "both" && (!p._dmFiles.length || !p._provFiles.length)) return null;

    // 5b. Active / Discontinued status filter
    if (state.statusFilter === "active" && p.discontinued) return null;
    if (state.statusFilter === "discontinued" && !p.discontinued) return null;

    // 6. Keyword search (AND across tokens)
    if (!tokens.length) {
      return { product: p, score: p.is_popular ? 10 : 0, dmMatch: null, provMatch: null };
    }

    const ft = fulltextMap[p.id];
    const dmLow = ft ? ft.dmLow : "";
    const provLow = ft ? ft.provLow : "";

    let totalScore = 0;
    let dmMatchedAny = false;
    let provMatchedAny = false;

    for (const tk of tokens) {
      let tkScore = 0;

      if (state.scope === "all" || state.scope === "meta") {
        // Exact code match gets top priority!
        if (p._codeLow === tk || p._codesLow.includes(tk)) {
          tkScore = Math.max(tkScore, 1200);
        } else if (p._codeLow.startsWith(tk) || p._codesLow.some((c) => c.startsWith(tk))) {
          tkScore = Math.max(tkScore, 900);
        } else if (p._codeLow.includes(tk) || p._codesLow.some((c) => c.includes(tk))) {
          tkScore = Math.max(tkScore, 700);
        }

        if (p._titleLow.includes(tk)) {
          tkScore = Math.max(tkScore, 500);
        } else if (p._assureLow.includes(tk) || p._catsLow.includes(tk)) {
          tkScore = Math.max(tkScore, 260);
        } else if (p._metaAllLow.includes(tk)) {
          tkScore = Math.max(tkScore, 180);
        }
      }

      if ((state.scope === "all" || state.scope === "dm") && dmLow && dmLow.includes(tk)) {
        dmMatchedAny = true;
        tkScore = Math.max(tkScore, 110);
      }

      if ((state.scope === "all" || state.scope === "prov") && provLow && provLow.includes(tk)) {
        provMatchedAny = true;
        tkScore = Math.max(tkScore, 90);
      }

      if (tkScore === 0) {
        return null; // All space-separated tokens must match
      }
      totalScore += tkScore;
    }

    // Bonus for popular items on ties
    if (p.is_popular) totalScore += 5;

    const dmMatch = dmMatchedAny && ft ? extractSnippet(ft.dm, dmLow, tokens) : null;
    const provMatch = provMatchedAny && ft ? extractSnippet(ft.prov, provLow, tokens) : null;

    return { product: p, score: totalScore, dmMatch, provMatch };
  }

  // Render Category Bar
  function renderCategories() {
    const counts = Object.create(null);
    PRODUCTS.forEach((p) => {
      const seenMain = new Set();
      (p.categories || []).forEach((c) => {
        if (!seenMain.has(c.main)) {
          seenMain.add(c.main);
          counts[c.main] = (counts[c.main] || 0) + 1;
        }
      });
    });

    const tabs = [{ name: "ALL", label: "全部商品", count: PRODUCTS.length }];
    CATEGORIES.forEach((cat) => {
      tabs.push({ name: cat.name, label: cat.name, count: counts[cat.name] || 0 });
    });

    elCatBar.innerHTML = tabs
      .map(
        (t) => `
        <button type="button" class="cat-tab ${state.category === t.name ? "active" : ""}" data-cat="${escapeHtml(t.name)}">
          <span>${escapeHtml(t.label)}</span>
          <span class="cat-count">${t.count}</span>
        </button>`
      )
      .join("");
  }

  function renderSubCategories() {
    if (state.category === "ALL") {
      elSubCatBar.classList.remove("visible");
      elSubCatBar.innerHTML = "";
      return;
    }
    const catObj = CATEGORIES.find((c) => c.name === state.category);
    const subs = (catObj && catObj.subs) || [];
    if (subs.length <= 1) {
      elSubCatBar.classList.remove("visible");
      elSubCatBar.innerHTML = "";
      return;
    }

    const subCounts = Object.create(null);
    PRODUCTS.forEach((p) => {
      (p.categories || []).forEach((c) => {
        if (c.main === state.category) {
          subCounts[c.sub] = (subCounts[c.sub] || 0) + 1;
        }
      });
    });

    const html = [
      `<button type="button" class="subcat-pill ${state.subCategory === "" ? "active" : ""}" data-sub="">全部子分類</button>`,
      ...subs.map(
        (s) => `
        <button type="button" class="subcat-pill ${state.subCategory === s ? "active" : ""}" data-sub="${escapeHtml(s)}">
          ${escapeHtml(s)} (${subCounts[s] || 0})
        </button>`
      ),
    ].join("");

    elSubCatBar.innerHTML = html;
    elSubCatBar.classList.add("visible");
  }

  // Build LINE-friendly share text for one product
  function buildShareText(p) {
    const lines = [];
    const discTag = p.discontinued ? "【已下架】" : "";
    lines.push(`【${p.title}】${discTag}${p.code ? `（${p.code}）` : ""}`);
    if (p.desc) lines.push(p.desc);
    p._dmFiles.forEach((f) => lines.push(`📄 ${f.name || "商品DM"}：${f.url}`));
    p._provFiles.forEach((f) => lines.push(`📜 ${f.name || "保單條款"}：${f.url}`));
    if (p.detail_url) lines.push(`🌐 官網商品頁：${p.detail_url}`);
    return lines.join("\n");
  }

  // Render a single product card
  function renderCard(item, tokens) {
    const p = item.product;
    const isFav = state.favorites.has(p.id);
    const mainBadges = (p.main_list || [])
      .map((m) => {
        const cls = m === "主約" ? "pill pill-main" : "pill pill-rider";
        return `<span class="${cls}">${escapeHtml(m)}</span>`;
      })
      .join("");

    const catBadges = (p.categories || [])
      .filter((c) => c.main !== "熱門商品推薦")
      .slice(0, 3)
      .map((c) => `<span class="cat-badge">${escapeHtml(c.main)}${c.sub && c.sub !== c.main ? " · " + escapeHtml(c.sub) : ""}</span>`)
      .join("");

    const metaParts = [];
    if (p.age) metaParts.push(`<span><strong>年齡：</strong>${escapeHtml(p.age)}</span>`);
    if (p.payment_period && p.payment_period !== "-") metaParts.push(`<span><strong>年期：</strong>${escapeHtml(p.payment_period)}</span>`);
    if (p.payment_method && p.payment_method !== "-") metaParts.push(`<span><strong>繳別：</strong>${escapeHtml(p.payment_method)}</span>`);

    const assureHtml = (p.assure_list || [])
      .slice(0, 8)
      .map((a) => `<span class="assure-tag">${highlightHtml(a, tokens)}</span>`)
      .join("");

    // Fulltext match excerpts
    let matchBoxHtml = "";
    if (item.dmMatch || item.provMatch) {
      const rows = [];
      if (item.dmMatch) {
        rows.push(
          `<div><span class="match-item-label dm">DM 命中 ${escapeHtml(item.dmMatch.hits)} 處${item.dmMatch.page ? " · " + escapeHtml(item.dmMatch.page) : ""}</span>${highlightHtml(item.dmMatch.snippet, tokens)}</div>`
        );
      }
      if (item.provMatch) {
        rows.push(
          `<div><span class="match-item-label prov">條款命中 ${escapeHtml(item.provMatch.hits)} 處${item.provMatch.page ? " · " + escapeHtml(item.provMatch.page) : ""}</span>${highlightHtml(item.provMatch.snippet, tokens)}</div>`
        );
      }
      matchBoxHtml = `<div class="match-box">${rows.join("")}</div>`;
    }

    // Action buttons
    const actionBtns = [];
    if (p._dmFiles.length) {
      p._dmFiles.forEach((f, idx) => {
        const lbl = p._dmFiles.length > 1 ? `商品DM ${idx + 1}` : "商品DM";
        const pg = f.pages ? ` (${f.pages}頁)` : "";
        actionBtns.push(
          `<a href="${escapeHtml(f.url)}" target="_blank" rel="noopener" class="action-btn btn-dm" title="${escapeHtml(f.name || lbl)}">📄 ${escapeHtml(lbl)}${pg}</a>`
        );
      });
    }
    if (p._provFiles.length) {
      p._provFiles.forEach((f, idx) => {
        const lbl = p._provFiles.length > 1 ? `保單條款 ${idx + 1}` : "保單條款";
        const pg = f.pages ? ` (${f.pages}頁)` : "";
        actionBtns.push(
          `<a href="${escapeHtml(f.url)}" target="_blank" rel="noopener" class="action-btn btn-prov" title="${escapeHtml(f.name || lbl)}">📜 ${escapeHtml(lbl)}${pg}</a>`
        );
      });
    }

    const defaultReaderTab = item.provMatch ? "prov" : item.dmMatch ? "dm" : p.has_dm_text ? "dm" : p.has_prov_text ? "prov" : "info";
    actionBtns.push(
      `<button type="button" class="action-btn btn-reader" data-action="reader" data-id="${escapeHtml(p.id)}" data-tab="${defaultReaderTab}">🔍 檢視全文／詳情</button>`
    );

    if (p.detail_url) {
      actionBtns.push(
        `<a href="${escapeHtml(p.detail_url)}" target="_blank" rel="noopener" class="action-btn btn-other">🌐 官網頁</a>`
      );
    }

    actionBtns.push(
      `<button type="button" class="action-btn btn-other" data-action="share" data-id="${escapeHtml(p.id)}" title="複製商品名稱與 DM／條款連結">🔗 複製連結</button>`
    );

    return `
      <article class="product-card ${p.discontinued ? "is-discontinued" : ""}" data-pid="${escapeHtml(p.id)}">
        <div class="card-header-row">
          <div class="badge-row">
            ${p.code ? `<button type="button" class="code-badge" data-action="copy-code" data-code="${escapeHtml(p.code)}" title="點擊複製英文商品代號">${highlightHtml(p.code, tokens)}</button>` : ""}
            ${mainBadges}
            ${p.currency ? `<span class="pill pill-currency">${escapeHtml(p.currency)}</span>` : ""}
            ${p.is_popular ? `<span class="pill pill-popular">🔥 熱門</span>` : ""}
          </div>
          <button type="button" class="star-btn ${isFav ? "active" : ""}" data-action="fav" data-id="${escapeHtml(p.id)}" aria-label="收藏商品" title="${isFav ? "取消收藏" : "加入常用收藏"}">${isFav ? "★" : "☆"}</button>
        </div>

        <h3 class="prod-title" data-action="reader" data-id="${escapeHtml(p.id)}" data-tab="${defaultReaderTab}">${highlightHtml(p.title, tokens)}${p.discontinued ? `<span class="discontinued-inline" title="${p.discontinued_at ? "偵測下架日期：" + escapeHtml(p.discontinued_at) : "此商品已自官網商品一覽下架"}">已下架</span>` : ""}</h3>

        ${catBadges ? `<div class="prod-cats">${catBadges}</div>` : ""}
        ${p.desc ? `<p class="prod-desc">${highlightHtml(p.desc, tokens)}</p>` : ""}
        ${metaParts.length ? `<div class="prod-meta-grid">${metaParts.join("")}</div>` : ""}
        ${assureHtml ? `<div class="assure-tags">${assureHtml}</div>` : ""}
        ${matchBoxHtml}

        <div class="card-actions">
          ${actionBtns.join("")}
        </div>
      </article>
    `;
  }

  function renderResults() {
    const tokens = tokenizeQuery(state.query);
    const list = state.lastResults;

    let summaryText = `共找到 <strong>${list.length}</strong> 項商品`;
    if (state.query.trim()) {
      summaryText += `（關鍵字：「${escapeHtml(state.query.trim())}」`;
      if (!fulltextReady && state.scope !== "meta") {
        summaryText += `，條款全文持續載入中…`;
      }
      summaryText += `）`;
    }
    elResultSummary.innerHTML = summaryText;

    if (!list.length) {
      elGrid.innerHTML = `
        <div class="empty-state" style="grid-column:1/-1;">
          <h3>找不到符合條件的商品</h3>
          <p>建議嘗試縮短關鍵字、確認英文商品代號拼寫，或點擊「重設篩選」放寬分類與幣別條件。</p>
        </div>`;
      elLoadMore.innerHTML = "";
      return;
    }

    const slice = list.slice(0, state.visibleCount);
    elGrid.innerHTML = slice.map((item) => renderCard(item, tokens)).join("");

    const remaining = list.length - slice.length;
    if (remaining > 0) {
      elLoadMore.innerHTML = `
        <button type="button" class="load-more-btn" id="btn-load-more">顯示更多商品（還有 ${remaining} 筆）</button>
        <button type="button" class="load-more-btn" id="btn-load-all">一次顯示全部（${list.length} 筆）</button>
      `;
      $("btn-load-more").onclick = () => {
        state.visibleCount += PAGE_SIZE;
        renderResults();
      };
      $("btn-load-all").onclick = () => {
        state.visibleCount = list.length;
        renderResults();
      };
    } else {
      elLoadMore.innerHTML = "";
    }
  }

  function runSearch(resetPagination = true) {
    if (resetPagination) {
      state.visibleCount = PAGE_SIZE;
    }
    const tokens = tokenizeQuery(state.query);
    const matched = [];

    for (let i = 0; i < PRODUCTS.length; i++) {
      const res = scoreProduct(PRODUCTS[i], tokens);
      if (res) matched.push(res);
    }

    // Sort results
    matched.sort((a, b) => {
      if (state.sort === "code") {
        const ca = a.product.code || "ZZZ";
        const cb = b.product.code || "ZZZ";
        return ca.localeCompare(cb) || a.product._idx - b.product._idx;
      }
      if (state.sort === "popular") {
        if (a.product.is_popular !== b.product.is_popular) {
          return a.product.is_popular ? -1 : 1;
        }
        return b.score - a.score || a.product._idx - b.product._idx;
      }
      if (state.sort === "default") {
        return a.product._idx - b.product._idx;
      }
      // relevance (default)
      if (b.score !== a.score) return b.score - a.score;
      return a.product._idx - b.product._idx;
    });

    state.lastResults = matched;
    renderResults();
  }

  // ===== Modal Reader =====
  function openReaderModal(productId, initialTab) {
    const p = PRODUCT_BY_ID[productId];
    if (!p) return;
    modalState.product = p;
    modalState.tab = initialTab || "info";
    modalState.docQuery = state.query.trim();
    modalState.hitIndex = -1;
    modalState.hitNodes = [];

    elModalCode.textContent = p.code || "南山商品";
    elModalTitle.innerHTML = escapeHtml(p.title) + (p.discontinued ? `<span class="discontinued-modal-inline">已下架</span>` : "");
    elModalSearchInput.value = modalState.docQuery;

    elTabBtnDm.disabled = !p.has_dm_text;
    elTabBtnProv.disabled = !p.has_prov_text;
    if (modalState.tab === "dm" && !p.has_dm_text) modalState.tab = p.has_prov_text ? "prov" : "info";
    if (modalState.tab === "prov" && !p.has_prov_text) modalState.tab = p.has_dm_text ? "dm" : "info";

    // Header PDF links
    const pdfBtns = [];
    if (p._dmFiles[0]) {
      pdfBtns.push(`<a href="${escapeHtml(p._dmFiles[0].url)}" target="_blank" rel="noopener" class="action-btn btn-dm">📄 開啟 DM PDF</a>`);
    }
    if (p._provFiles[0]) {
      pdfBtns.push(`<a href="${escapeHtml(p._provFiles[0].url)}" target="_blank" rel="noopener" class="action-btn btn-prov">📜 開啟條款 PDF</a>`);
    }
    pdfBtns.push(`<button type="button" class="action-btn btn-other" id="modal-share-btn">🔗 複製 LINE 分享</button>`);
    elModalPdfLinks.innerHTML = pdfBtns.join("");
    $("modal-share-btn").onclick = () => copyText(buildShareText(p), "已複製商品摘要與 DM／條款連結！");

    updateModalTabsUI();
    renderModalContent();

    elModal.classList.add("open");
    document.body.style.overflow = "hidden";
  }

  function closeReaderModal() {
    elModal.classList.remove("open");
    document.body.style.overflow = "";
    modalState.product = null;
  }

  function updateModalTabsUI() {
    document.querySelectorAll(".modal-tab").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.tab === modalState.tab);
    });
    const isDocTab = modalState.tab === "dm" || modalState.tab === "prov";
    elModalSearchBar.classList.toggle("visible", isDocTab);
  }

  function renderModalContent() {
    const p = modalState.product;
    if (!p) return;

    if (modalState.tab === "info") {
      const catText = (p.categories || []).map((c) => `${c.main}${c.sub && c.sub !== c.main ? " / " + c.sub : ""}`).join("、");
      const filesHtml = (p.files || []).length
        ? p.files
            .map((f) => {
              const badge = f.category === "DM" ? "商品DM" : f.category === "PROVISION" ? "保單條款" : f.category === "NOTICE" ? "投保須知" : f.category === "PROSPECTUS" ? "公開說明書" : "相關文件";
              const btnCls = f.category === "DM" ? "btn-dm" : f.category === "PROVISION" ? "btn-prov" : "btn-other";
              return `
                <div class="file-row">
                  <div>
                    <strong>[${badge}]</strong> ${escapeHtml(f.name || badge)}
                    ${f.pages ? `<span style="color:#64748b;font-size:12.5px;margin-left:6px;">(${f.pages} 頁)</span>` : ""}
                  </div>
                  <div style="display:flex;gap:6px;">
                    <a href="${escapeHtml(f.url)}" target="_blank" rel="noopener" class="action-btn ${btnCls}">開啟 PDF ↗</a>
                    <button type="button" class="action-btn btn-other" data-copy-url="${escapeHtml(f.url)}">複製網址</button>
                  </div>
                </div>`;
            })
            .join("")
        : `<p style="color:#64748b;">此商品目前無直接附檔，請點擊官網頁檢視。</p>`;

      const statusHtml = p.discontinued
        ? `<strong style="color:#dc2626;">已下架</strong>${p.discontinued_at ? `（偵測下架日期：${escapeHtml(p.discontinued_at)}）` : ""}`
        : `<strong style="color:#15803d;">販售中</strong>${p.last_seen_at ? `（最後確認：${escapeHtml(p.last_seen_at)}）` : ""}`;

      elModalBody.innerHTML = `
        <table class="info-table">
          <tr><th>銷售狀態</th><td>${statusHtml}</td></tr>
          <tr><th>商品代號</th><td><code>${escapeHtml(p.code || "—")}</code> ${p.codes && p.codes.length > 1 ? `（關聯代號：${escapeHtml(p.codes.join("、"))}）` : ""}</td></tr>
          <tr><th>所屬分類</th><td>${escapeHtml(catText || "—")}</td></tr>
          <tr><th>主附約別</th><td>${escapeHtml((p.main_list || []).join("、") || "—")}</td></tr>
          <tr><th>幣別</th><td>${escapeHtml(p.currency || "—")}</td></tr>
          <tr><th>投保年齡</th><td>${escapeHtml(p.age || "—")}</td></tr>
          <tr><th>繳費年期</th><td>${escapeHtml(p.payment_period || "—")}</td></tr>
          <tr><th>繳費方式</th><td>${escapeHtml(p.payment_method || "—")}</td></tr>
          <tr><th>給付項目</th><td>${escapeHtml((p.assure_list || []).join("、") || "—")}</td></tr>
          ${p.desc ? `<tr><th>商品特色</th><td>${escapeHtml(p.desc)}</td></tr>` : ""}
          ${p.memo ? `<tr><th>備註說明</th><td>${escapeHtml(p.memo)}</td></tr>` : ""}
          ${p.detail_url ? `<tr><th>官網商品頁</th><td><a href="${escapeHtml(p.detail_url)}" target="_blank" rel="noopener">${escapeHtml(p.detail_url)}</a></td></tr>` : ""}
        </table>
        <h3 style="margin:14px 0 10px;font-size:15.5px;color:#0f2540;">📎 官網文件連結（點擊直接開啟最新 PDF）</h3>
        <div class="file-list-box">${filesHtml}</div>
      `;

      elModalBody.querySelectorAll("[data-copy-url]").forEach((btn) => {
        btn.onclick = () => copyText(btn.dataset.copyUrl, "已複製 PDF 網址");
      });
      return;
    }

    // DM or Provision Fulltext tab
    const ft = fulltextMap[p.id];
    if (!ft) {
      elModalBody.innerHTML = fulltextReady
        ? `<p style="color:#64748b;">此商品暫無可檢視之文字萃取內容，請點擊上方按鈕直接開啟原始 PDF。</p>`
        : `<p style="color:#b45309;font-weight:700;">⏳ 條款與 DM 全文索引正在背景載入中（${loadedChunks}/${totalChunks}），載入完成將自動顯示…</p>`;
      elModalHitCount.textContent = "0 筆命中";
      return;
    }

    const rawText = modalState.tab === "dm" ? ft.dm : ft.prov;
    if (!rawText) {
      elModalBody.innerHTML = `<p style="color:#64748b;">此頁籤無文字內容，請切換另一頁籤或直接開啟原始 PDF。</p>`;
      elModalHitCount.textContent = "0 筆命中";
      return;
    }

    const tokens = tokenizeQuery(modalState.docQuery);
    let html = highlightHtml(rawText, tokens);
    // Format [第N頁] badges nicely
    html = html.replace(/\[第(\d+)頁\]/g, '<span class="page-divider">第 $1 頁</span>');

    elModalBody.innerHTML = `<div class="doc-text-view">${html}</div>`;
    modalState.hitNodes = Array.from(elModalBody.querySelectorAll("mark"));
    modalState.hitIndex = modalState.hitNodes.length ? 0 : -1;
    updateModalHitJump(true);
  }

  function updateModalHitJump(scrollToHit) {
    const total = modalState.hitNodes.length;
    modalState.hitNodes.forEach((n) => n.classList.remove("active-hit"));
    if (!total) {
      elModalHitCount.textContent = modalState.docQuery ? "0 筆命中" : "未輸入關鍵字";
      return;
    }
    if (modalState.hitIndex < 0) modalState.hitIndex = total - 1;
    if (modalState.hitIndex >= total) modalState.hitIndex = 0;

    const target = modalState.hitNodes[modalState.hitIndex];
    target.classList.add("active-hit");
    elModalHitCount.textContent = `第 ${modalState.hitIndex + 1} / ${total} 筆`;
    if (scrollToHit) {
      target.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }

  // ===== Event Bindings =====
  let searchTimer = null;
  elSearchInput.addEventListener("input", () => {
    state.query = elSearchInput.value;
    elClearBtn.classList.toggle("visible", state.query.length > 0);
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => runSearch(true), 140);
  });

  elClearBtn.addEventListener("click", () => {
    state.query = "";
    elSearchInput.value = "";
    elClearBtn.classList.remove("visible");
    elSearchInput.focus();
    runSearch(true);
  });

  elFavToggle.addEventListener("click", () => {
    state.onlyFav = !state.onlyFav;
    updateFavUI();
    runSearch(true);
  });

  document.querySelectorAll(".scope-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".scope-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.scope = btn.dataset.scope;
      runSearch(true);
    });
  });

  document.querySelectorAll(".quick-chip").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.query = btn.dataset.q;
      elSearchInput.value = state.query;
      elClearBtn.classList.add("visible");
      runSearch(true);
    });
  });

  elCatBar.addEventListener("click", (e) => {
    const btn = e.target.closest(".cat-tab");
    if (!btn) return;
    state.category = btn.dataset.cat;
    state.subCategory = "";
    renderCategories();
    renderSubCategories();
    runSearch(true);
  });

  elSubCatBar.addEventListener("click", (e) => {
    const btn = e.target.closest(".subcat-pill");
    if (!btn) return;
    state.subCategory = btn.dataset.sub;
    renderSubCategories();
    runSearch(true);
  });

  elFilterMain.addEventListener("change", () => {
    state.mainFilter = elFilterMain.value;
    runSearch(true);
  });

  elFilterCurrency.addEventListener("change", () => {
    state.currencyFilter = elFilterCurrency.value;
    runSearch(true);
  });

  elFilterDoc.addEventListener("change", () => {
    state.docFilter = elFilterDoc.value;
    runSearch(true);
  });

  if (elFilterStatus) {
    elFilterStatus.addEventListener("change", () => {
      state.statusFilter = elFilterStatus.value;
      runSearch(true);
    });
  }

  elSortSelect.addEventListener("change", () => {
    state.sort = elSortSelect.value;
    runSearch(true);
  });

  elResetBtn.addEventListener("click", () => {
    state.query = "";
    state.scope = "all";
    state.category = "ALL";
    state.subCategory = "";
    state.mainFilter = "";
    state.currencyFilter = "";
    state.docFilter = "";
    state.statusFilter = "";
    state.sort = "relevance";
    state.onlyFav = false;
    elSearchInput.value = "";
    elClearBtn.classList.remove("visible");
    elFilterMain.value = "";
    elFilterCurrency.value = "";
    elFilterDoc.value = "";
    if (elFilterStatus) elFilterStatus.value = "";
    elSortSelect.value = "relevance";
    document.querySelectorAll(".scope-btn").forEach((b) => b.classList.toggle("active", b.dataset.scope === "all"));
    updateFavUI();
    renderCategories();
    renderSubCategories();
    runSearch(true);
  });

  // Delegated card actions
  elGrid.addEventListener("click", (e) => {
    const target = e.target.closest("[data-action]");
    if (!target) return;
    const action = target.dataset.action;
    const pid = target.dataset.id;

    if (action === "copy-code") {
      copyText(target.dataset.code, `已複製商品代號：${target.dataset.code}`);
    } else if (action === "fav") {
      if (state.favorites.has(pid)) {
        state.favorites.delete(pid);
        showToast("已取消收藏");
      } else {
        state.favorites.add(pid);
        showToast("已加入我的收藏 ★");
      }
      saveFavorites();
      if (state.onlyFav) {
        runSearch(false);
      } else {
        target.classList.toggle("active", state.favorites.has(pid));
        target.textContent = state.favorites.has(pid) ? "★" : "☆";
      }
    } else if (action === "reader") {
      openReaderModal(pid, target.dataset.tab);
    } else if (action === "share") {
      const p = PRODUCT_BY_ID[pid];
      if (p) copyText(buildShareText(p), "已複製商品摘要與 DM／條款連結！");
    }
  });

  // Modal events
  elModalClose.addEventListener("click", closeReaderModal);
  elModal.addEventListener("click", (e) => {
    if (e.target === elModal) closeReaderModal();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && elModal.classList.contains("open")) {
      closeReaderModal();
    }
  });

  document.querySelectorAll(".modal-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (btn.disabled) return;
      modalState.tab = btn.dataset.tab;
      updateModalTabsUI();
      renderModalContent();
    });
  });

  let modalSearchTimer = null;
  elModalSearchInput.addEventListener("input", () => {
    modalState.docQuery = elModalSearchInput.value.trim();
    clearTimeout(modalSearchTimer);
    modalSearchTimer = setTimeout(() => renderModalContent(), 160);
  });

  elModalPrev.addEventListener("click", () => {
    if (!modalState.hitNodes.length) return;
    modalState.hitIndex -= 1;
    updateModalHitJump(true);
  });

  elModalNext.addEventListener("click", () => {
    if (!modalState.hitNodes.length) return;
    modalState.hitIndex += 1;
    updateModalHitJump(true);
  });

  // Support ?q=... URL parameter
  try {
    const params = new URLSearchParams(window.location.search);
    const qParam = params.get("q");
    if (qParam) {
      state.query = qParam;
      elSearchInput.value = qParam;
      elClearBtn.classList.add("visible");
    }
  } catch (e) {}

  // Init!
  loadFavorites();
  renderCategories();
  renderSubCategories();
  runSearch(true);
  loadFulltextChunks();
})();
