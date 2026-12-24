#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
南山人壽「商品一覽」全分類商品 DM 與保單條款抓取與全文索引產生器
----------------------------------------------------------------
功能：
1. 透過南山人壽官網公開 portal-api 抓取全部 11 大分類商品（含旅行險與網路投保商品）。
2. 自動從網路投保商品頁（eCommerce / Fundrich）解析保單條款與投保須知 PDF 連結。
3. 下載所有商品 DM 與商品條款 PDF（具本機快取）並高速萃取中文全文與頁碼標記。
4. 輸出純靜態前端資料檔：
   - ../data/catalog.js      （輕量商品目錄，開啟頁面即刻載入）
   - ../data/ft_0.js ...     （分片 DM＋條款全文索引，相容 GitHub Pages 與本機 file:// 直接開啟）

使用方式：
  python fetch_nanshan.py
  python fetch_nanshan.py --refresh-pdfs   # 強制重新下載所有 PDF
"""

import argparse
import concurrent.futures
import hashlib
import json
import os
import re
import sys
import time
from datetime import datetime, timezone, timedelta
from email.utils import formatdate
from pathlib import Path
from urllib.parse import urljoin

import requests

# Prefer PyMuPDF for blazing-fast C-level PDF extraction; fallback to pdfplumber
try:
    import pymupdf as fitz
    PDF_ENGINE = "pymupdf"
except ImportError:
    fitz = None
    try:
        import pdfplumber
        PDF_ENGINE = "pdfplumber"
    except ImportError:
        pdfplumber = None
        PDF_ENGINE = None

if sys.stdout and hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")

BASE_SITE = "https://www.nanshanlife.com.tw"
BASE_PORTAL = f"{BASE_SITE}/nanshanlife"
BASE_API = f"{BASE_PORTAL}/portal-api"

SCRIPT_DIR = Path(__file__).resolve().parent
DATA_DIR = SCRIPT_DIR.parent / "data"
CACHE_DIR = SCRIPT_DIR / ".pdf_cache"
TEXT_CACHE_DIR = SCRIPT_DIR / ".text_cache"

CHUNK_TARGET_BYTES = 2_400_000  # ~2.4 MB per fulltext JS chunk (fast load & GitHub-friendly)

COMMON_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
    ),
    "Accept": "application/json, text/plain, */*",
    "Content-Type": "application/json",
    "Referer": f"{BASE_PORTAL}/",
    "Origin": BASE_SITE,
}


def make_api_headers(csrf=None):
    h = {
        "Content-Type": "application/json",
        "X-Date": formatdate(usegmt=True),
        "X-Request-ID": str(int(time.time() * 1000)),
    }
    if csrf:
        h["X-CSRF-TOKEN"] = csrf
    return h


def create_session():
    s = requests.Session()
    s.headers.update(COMMON_HEADERS)
    r = s.get(f"{BASE_API}/api/csrf-token", headers=make_api_headers(), timeout=20)
    r.raise_for_status()
    csrf = r.json().get("token")
    return s, csrf


def strip_html(html_text):
    if not html_text:
        return ""
    text = re.sub(r"<br\s*/?>", "\n", html_text, flags=re.I)
    text = re.sub(r"</p>|</div>|</li>|</tr>", "\n", text, flags=re.I)
    text = re.sub(r"<[^>]+>", "", text)
    text = (
        text.replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", '"')
    )
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def extract_codes_from_text(*values):
    """Extract alphanumeric English product codes (e.g. WEHS, AYUPL5, ECISA3RP)."""
    found = []
    seen = set()

    def add(c):
        c = (c or "").strip().upper()
        if not c or len(c) < 2 or len(c) > 25:
            return
        if c not in seen:
            seen.add(c)
            found.append(c)

    for v in values:
        if not v:
            continue
        s = str(v).strip()
        # Direct code token (like system_id / eng_name)
        if re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_\-\+/]{1,24}", s):
            add(s)
            for part in re.split(r"[\+/,_\s]+", s):
                if re.fullmatch(r"[A-Za-z0-9\-]{2,20}", part) and re.search(r"[A-Za-z]", part):
                    add(part)
        # Parenthesized codes inside Chinese product titles, e.g. (AOTA), （WEHS）
        for m in re.findall(r"[(\（]([A-Za-z][A-Za-z0-9\-]{1,18})[)\）]", s):
            add(m)
    return found


def normalize_url(url):
    if not url:
        return ""
    u = url.strip()
    if u.startswith("http://") or u.startswith("https://"):
        return u
    # Clean accidental double slashes in path (e.g. /portal-api//File/8171)
    u = re.sub(r"/{2,}", "/", u)
    if u.startswith("/nanshanlife/"):
        return BASE_SITE + u
    if u.startswith("/eCommerce/") or u.startswith("/ecommWeb/") or u.startswith("/public_promotion/"):
        return BASE_SITE + u
    if u.startswith("/"):
        return BASE_PORTAL + u
    return f"{BASE_PORTAL}/{u}"


def discover_online_pdfs(detail_url, eng_name, title, html_cache):
    """Parse PDF links from Nanshan eCommerce / Fundrich online product pages."""
    if not detail_url:
        return []
    base_url = detail_url.split("#")[0]
    if base_url not in html_cache:
        try:
            r = requests.get(
                base_url,
                headers={"User-Agent": COMMON_HEADERS["User-Agent"]},
                timeout=20,
            )
            r.encoding = "utf-8"
            html_cache[base_url] = r.text if r.status_code == 200 else ""
        except Exception as e:
            print(f"  [WARN] Failed to fetch online page {base_url}: {e}")
            html_cache[base_url] = ""

    html = html_cache[base_url]
    if not html:
        return []

    links = re.findall(
        r'<a[^>]+href=["\']([^"\']*\.pdf(?:\?[^"\']*)?)["\'][^>]*>(.*?)</a>',
        html,
        flags=re.I | re.S,
    )
    seen_urls = set()
    candidates = []
    for href, inner in links:
        full_url = urljoin(base_url, href.strip())
        if full_url in seen_urls:
            continue
        seen_urls.add(full_url)
        label = re.sub(r"<[^>]+>", "", inner).strip()
        label = re.sub(r"\s+", " ", label)
        # Skip generic e-commerce rules / fee disclosures if not product-specific
        if "register_01_01.pdf" in full_url or "additional.pdf" in full_url or "fees.pdf" in full_url:
            continue
        candidates.append((full_url, label))

    code_upper = (eng_name or "").strip().upper()

    # If multiple products share a page (e.g. FR1DD_FRTDD.html), filter to this product's PDFs when possible
    if code_upper:
        specific = [
            (u, lbl)
            for (u, lbl) in candidates
            if code_upper in u.upper() or code_upper in lbl.upper()
        ]
        # Keep specific ones if found; otherwise keep all product policy/notice PDFs on the page
        if specific:
            candidates = specific

    files = []
    for full_url, label in candidates:
        low_u = full_url.lower()
        cat = "OTHER"
        name = label
        if "條款" in label or "policy01" in low_u or "_01.pdf" in low_u or "rule" in low_u or "a1.pdf" in low_u:
            cat = "PROVISION"
            name = label if label and label != "這裡" else "商品條款"
        elif "須知" in label or "policy02" in low_u or "_02.pdf" in low_u or "_b2.pdf" in low_u:
            cat = "NOTICE"
            name = label if label and label != "這裡" else "投保人須知"
        elif "dm" in low_u or "dm" in label.lower() or "簡介" in label or "coverage" in low_u:
            cat = "DM"
            name = label if label and label != "這裡" else "商品DM／保障說明"
        elif "qa" in low_u:
            cat = "OTHER"
            name = "常見問答(Q&A)"
        else:
            name = label if label and label != "這裡" else os.path.basename(full_url)

        files.append({"category": cat, "name": name, "url": full_url})
    return files


def fetch_all_products():
    """Fetch all 11 categories from Nanshan portal-api."""
    s, csrf = create_session()
    home = s.get(f"{BASE_API}/ProductHome", headers=make_api_headers(csrf), timeout=20).json().get("datas", [])
    print(f"Found {len(home)} top-level categories from ProductHome.")

    products = {}
    category_tree = []
    online_html_cache = {}

    def ensure_product(pid, base_obj):
        if pid not in products:
            products[pid] = base_obj
        return products[pid]

    def add_category(prod, main_name, sub_name):
        entry = {"main": main_name, "sub": sub_name}
        if entry not in prod["categories"]:
            prod["categories"].append(entry)

    def merge_files(prod, file_list):
        existing_urls = {f["url"] for f in prod["files"]}
        for f in file_list:
            raw_u = (f.get("file_url") or f.get("url") or "").strip()
            if not raw_u:
                continue
            u = normalize_url(raw_u)
            if u in existing_urls:
                continue
            existing_urls.add(u)
            prod["files"].append({
                "category": (f.get("category") or "OTHER").upper(),
                "name": (f.get("file_name") or f.get("name") or "").strip(),
                "url": u,
            })

    for cat in home:
        cid = str(cat["id"])
        cname = cat["name"].strip()
        curl = normalize_url((cat.get("url") or {}).get("url", ""))
        cat_subs = []

        if cid == "140":
            # 熱門商品推薦 (product_area 122, 123, 124)
            areas = [
                ("122", "個人保險商品"),
                ("123", "團體保險商品"),
                ("124", "銀行保險商品"),
            ]
            for area_id, area_label in areas:
                cat_subs.append(area_label)
                ra = s.get(
                    f"{BASE_API}/DataSource/product_area/{area_id}?page=1&page_size=&keyword=",
                    headers=make_api_headers(csrf),
                    timeout=20,
                ).json()
                for d in ra.get("datas") or []:
                    for item in d.get("product_list") or []:
                        pinfo = item.get("product_info") or {}
                        pid = str(pinfo.get("id"))
                        code = (pinfo.get("eng_name") or pinfo.get("system_id") or "").strip()
                        title = (pinfo.get("title") or "").strip()
                        detail_url = normalize_url((pinfo.get("detail_url") or {}).get("url", ""))
                        prod = ensure_product(pid, {
                            "id": pid,
                            "code": code,
                            "codes": extract_codes_from_text(code, pinfo.get("system_id"), title),
                            "title": title,
                            "desc": (pinfo.get("product_description") or "").strip(),
                            "age": (pinfo.get("age") or "").strip(),
                            "payment_method": (pinfo.get("payment_method") or "").strip(),
                            "payment_period": (pinfo.get("payment_period") or "").strip(),
                            "currency": (pinfo.get("currency") or "").strip(),
                            "main_list": [x.strip() for x in (pinfo.get("main_list") or []) if x and x.strip()],
                            "assure_list": [x.strip() for x in (pinfo.get("assure_list") or []) if x and x.strip()],
                            "tag_list": [x.strip() for x in (pinfo.get("tag_list") or []) if x and x.strip()],
                            "memo": (pinfo.get("memo") or "").strip(),
                            "detail_url": detail_url,
                            "categories": [],
                            "is_popular": False,
                            "files": [],
                        })
                        prod["is_popular"] = True
                        add_category(prod, cname, area_label)
                        merge_files(prod, item.get("file_list") or [])
            category_tree.append({"id": cid, "name": cname, "url": curl, "subs": cat_subs})
            continue

        if cid == "1":
            # 旅行險: uses /TravelProducts
            cat_subs.append("旅行險")
            rtv = s.get(f"{BASE_API}/TravelProducts", headers=make_api_headers(csrf), timeout=20).json()
            for td in rtv.get("datas") or []:
                pid = f"travel_{td.get('id')}"
                title = (td.get("product_name") or "").strip()
                codes = extract_codes_from_text(title)
                code = "+".join(codes) if codes else ""
                spec_text = strip_html(td.get("spec") or "")
                desc = (td.get("description") or "").strip()
                prod = ensure_product(pid, {
                    "id": pid,
                    "code": code,
                    "codes": codes,
                    "title": title,
                    "desc": desc,
                    "age": desc if "投保年齡" in desc else "",
                    "payment_method": "一次繳費",
                    "payment_period": "依旅遊天數",
                    "currency": "新台幣",
                    "main_list": ["套裝型" if "＋" in title else "主約"],
                    "assure_list": ["旅行平安", "海外突發疾病", "傷害醫療"],
                    "tag_list": ["新台幣", "旅行險"],
                    "memo": spec_text[:300] if spec_text else "",
                    "detail_url": f"{BASE_PORTAL}/products-travel",
                    "categories": [],
                    "is_popular": False,
                    "files": [],
                })
                add_category(prod, cname, "旅行險")
                merge_files(prod, td.get("file_list") or [])
            category_tree.append({"id": cid, "name": cname, "url": curl, "subs": cat_subs})
            continue

        # Standard product_type categories
        rt = s.get(
            f"{BASE_API}/DataSource/product_type/{cid}?page=1&page_size=&keyword=",
            headers=make_api_headers(csrf),
            timeout=20,
        ).json()
        for td in rt.get("datas") or []:
            for sub in td.get("type_list") or []:
                sid = str(sub["type_id"])
                sname = (sub.get("type_name") or "").strip()
                if sname not in cat_subs:
                    cat_subs.append(sname)
                page = 1
                while True:
                    rs = s.post(
                        f"{BASE_API}/ProductSearch/{sid}?sec_type_id={sid}",
                        headers=make_api_headers(csrf),
                        json={"keyword": "", "filter_list": [], "page": page, "page_size": 100},
                        timeout=25,
                    )
                    sj = rs.json()
                    datas = sj.get("datas") or []
                    for item in datas:
                        pinfo = item.get("product_info") or {}
                        pid = str(pinfo.get("id"))
                        code = (pinfo.get("eng_name") or pinfo.get("system_id") or "").strip()
                        title = (pinfo.get("title") or "").strip()
                        detail_url = normalize_url((pinfo.get("detail_url") or {}).get("url", ""))
                        currency = (pinfo.get("currency") or "").strip()
                        tags = [x.strip() for x in (pinfo.get("tag_list") or []) if x and x.strip()]
                        if not currency and tags:
                            for t in tags:
                                if t in ("新台幣", "美元", "澳幣", "人民幣", "歐元"):
                                    currency = t
                                    break
                        prod = ensure_product(pid, {
                            "id": pid,
                            "code": code,
                            "codes": extract_codes_from_text(code, pinfo.get("system_id"), title),
                            "title": title,
                            "desc": (pinfo.get("product_description") or "").strip(),
                            "age": (pinfo.get("age") or "").strip(),
                            "payment_method": (pinfo.get("payment_method") or "").strip(),
                            "payment_period": (pinfo.get("payment_period") or "").strip(),
                            "currency": currency,
                            "main_list": [x.strip() for x in (pinfo.get("main_list") or []) if x and x.strip()],
                            "assure_list": [x.strip() for x in (pinfo.get("assure_list") or []) if x and x.strip()],
                            "tag_list": tags,
                            "memo": (pinfo.get("memo") or "").strip(),
                            "detail_url": detail_url,
                            "categories": [],
                            "is_popular": False,
                            "files": [],
                        })
                        add_category(prod, cname, sname)
                        flist = item.get("file_list") or []
                        merge_files(prod, flist)
                        # Online products store PDF links on their eCommerce/Fundrich page
                        if cid == "127" and not prod["files"] and detail_url:
                            online_files = discover_online_pdfs(detail_url, code, title, online_html_cache)
                            merge_files(prod, online_files)
                    p_info = sj.get("page_info") or {}
                    if page >= (p_info.get("total_page_size") or 1) or not datas:
                        break
                    page += 1

        category_tree.append({"id": cid, "name": cname, "url": curl, "subs": cat_subs})

    print(f"Total unique products collected: {len(products)}")
    return list(products.values()), category_tree


def clean_pdf_text(raw_text):
    if not raw_text:
        return ""
    # Remove control characters except newline/tab
    t = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\ufeff]", "", raw_text)
    # Normalize spaces on each line
    lines = []
    for line in t.splitlines():
        line = re.sub(r"[ \t\u3000]+", " ", line).strip()
        if line:
            lines.append(line)
    return "\n".join(lines)


def extract_pdf_bytes(pdf_bytes):
    """Extract text with [第N頁] markers using PyMuPDF (or pdfplumber fallback)."""
    if not pdf_bytes or not pdf_bytes.startswith(b"%PDF"):
        return 0, ""

    if PDF_ENGINE == "pymupdf":
        doc = fitz.open(stream=pdf_bytes, filetype="pdf")
        pages = len(doc)
        parts = []
        for idx, page in enumerate(doc, start=1):
            txt = clean_pdf_text(page.get_text("text") or "")
            if txt:
                parts.append(f"[第{idx}頁]\n{txt}")
        doc.close()
        return pages, "\n".join(parts)

    if PDF_ENGINE == "pdfplumber":
        import io
        with pdfplumber.open(io.BytesIO(pdf_bytes)) as pdf:
            pages = len(pdf.pages)
            parts = []
            for idx, page in enumerate(pdf.pages, start=1):
                txt = clean_pdf_text(page.extract_text() or "")
                if txt:
                    parts.append(f"[第{idx}頁]\n{txt}")
            return pages, "\n".join(parts)

    raise RuntimeError("No PDF engine installed. Please install pymupdf or pdfplumber.")


def process_single_pdf(url, refresh=False):
    """Download (with cache) and extract text (with cache) for one PDF URL."""
    url_hash = hashlib.sha1(url.encode("utf-8")).hexdigest()[:16]
    pdf_path = CACHE_DIR / f"{url_hash}.pdf"
    txt_path = TEXT_CACHE_DIR / f"{url_hash}.json"

    if not refresh and txt_path.exists():
        try:
            with open(txt_path, "r", encoding="utf-8") as f:
                return url, json.load(f)
        except Exception:
            pass

    pdf_bytes = None
    if not refresh and pdf_path.exists() and pdf_path.stat().st_size > 100:
        pdf_bytes = pdf_path.read_bytes()
    else:
        last_err = None
        for attempt in range(3):
            try:
                r = requests.get(
                    url,
                    headers={"User-Agent": COMMON_HEADERS["User-Agent"], "Referer": f"{BASE_PORTAL}/"},
                    timeout=35,
                )
                if r.status_code == 200 and r.content[:4] == b"%PDF":
                    pdf_bytes = r.content
                    pdf_path.write_bytes(pdf_bytes)
                    break
                else:
                    last_err = f"HTTP {r.status_code} ct={r.headers.get('Content-Type')}"
            except Exception as e:
                last_err = str(e)
            time.sleep(0.5 * (attempt + 1))

        if pdf_bytes is None:
            return url, {"pages": 0, "text": "", "error": last_err or "download failed"}

    try:
        pages, text = extract_pdf_bytes(pdf_bytes)
        result = {"pages": pages, "text": text, "error": ""}
        with open(txt_path, "w", encoding="utf-8") as f:
            json.dump(result, f, ensure_ascii=False)
        return url, result
    except Exception as e:
        return url, {"pages": 0, "text": "", "error": str(e)}


def load_existing_data():
    """Load previously generated catalog.js and ft_*.js so discontinued products are preserved."""
    existing_products = {}
    existing_fulltext = {}

    catalog_path = DATA_DIR / "catalog.js"
    if catalog_path.exists():
        try:
            raw = catalog_path.read_text(encoding="utf-8").strip()
            prefix = "window.NANSHAN_CATALOG="
            if raw.startswith(prefix):
                payload = raw[len(prefix):].rstrip(";")
                old_catalog = json.loads(payload)
                for p in old_catalog.get("products") or []:
                    pid = str(p.get("id", ""))
                    if pid:
                        existing_products[pid] = p
                print(f"Loaded {len(existing_products)} existing products from previous catalog.js.")
        except Exception as e:
            print(f"  [WARN] Failed to read previous catalog.js: {e}")

    for ft_path in sorted(DATA_DIR.glob("ft_*.js")):
        try:
            raw = ft_path.read_text(encoding="utf-8").strip()
            m = re.match(r"^window\.__NANSHAN_FT_CHUNK__\(\d+,(.*)\);?$", raw, flags=re.S)
            if m:
                chunk = json.loads(m.group(1))
                for pid, obj in chunk.items():
                    existing_fulltext[str(pid)] = obj
        except Exception as e:
            print(f"  [WARN] Failed to read previous {ft_path.name}: {e}")

    if existing_fulltext:
        print(f"Loaded {len(existing_fulltext)} existing fulltext entries from previous ft_*.js.")

    return existing_products, existing_fulltext


def write_outputs(products, category_tree, pdf_results, existing_products=None, existing_fulltext=None):
    existing_products = existing_products or {}
    existing_fulltext = existing_fulltext or {}

    if len(products) < 50:
        raise RuntimeError(
            f"本次僅抓到 {len(products)} 項商品，低於安全門檻（50），已中止寫入以避免誤將現有商品標記為已下架。"
        )

    DATA_DIR.mkdir(parents=True, exist_ok=True)
    # Remove any old ft_*.js files (existing fulltext is already loaded in memory)
    for old_ft in DATA_DIR.glob("ft_*.js"):
        old_ft.unlink()

    tz_tw = timezone(timedelta(hours=8))
    now_tw = datetime.now(tz_tw)
    updated_at = now_tw.strftime("%Y-%m-%d %H:%M")
    today_str = now_tw.strftime("%Y-%m-%d")

    fulltext_by_pid = {}
    stats = {
        "total_products": 0,
        "active_products": len(products),
        "discontinued_products": 0,
        "total_dm_files": 0,
        "total_provision_files": 0,
        "indexed_dm_products": 0,
        "indexed_provision_products": 0,
        "total_pages_indexed": 0,
        "total_chars_indexed": 0,
    }

    fresh_ids = set()
    catalog_products = []
    for p in products:
        pid = str(p["id"])
        fresh_ids.add(pid)
        old_ft = existing_fulltext.get(pid) or {}
        dm_texts = []
        prov_texts = []
        enriched_files = []

        for f in p["files"]:
            cat = f["category"]
            url = f["url"]
            info = pdf_results.get(url)
            pages = info["pages"] if info else 0
            text = info["text"] if info else ""
            tlen = len(text)

            if cat == "DM":
                stats["total_dm_files"] += 1
                if text:
                    dm_texts.append(f"【{f['name'] or '商品DM'}】\n{text}")
            elif cat == "PROVISION":
                stats["total_provision_files"] += 1
                if text:
                    prov_texts.append(f"【{f['name'] or '商品條款'}】\n{text}")

            if info and pages:
                stats["total_pages_indexed"] += pages
                stats["total_chars_indexed"] += tlen

            enriched_files.append({
                "category": cat,
                "name": f["name"],
                "url": url,
                "pages": pages,
                "text_len": tlen,
            })

        dm_joined = "\n\n".join(dm_texts) or old_ft.get("dm", "")
        prov_joined = "\n\n".join(prov_texts) or old_ft.get("prov", "")
        if dm_joined:
            stats["indexed_dm_products"] += 1
        if prov_joined:
            stats["indexed_provision_products"] += 1

        # Extra code discovery from first 400 chars of provision/DM if code was missing
        if not p["code"] and (dm_joined or prov_joined):
            extra_codes = extract_codes_from_text((prov_joined[:400] + " " + dm_joined[:400]))
            if extra_codes:
                p["code"] = extra_codes[0]
                for ec in extra_codes:
                    if ec not in p["codes"]:
                        p["codes"].append(ec)

        # Short preview snippet for quick display before fulltext loads
        preview_src = p["desc"] or ""
        if not preview_src and dm_joined:
            preview_src = re.sub(r"\[第\d+頁\]|【[^】]+】", " ", dm_joined)
            preview_src = re.sub(r"\s+", " ", preview_src).strip()[:120]

        catalog_products.append({
            "id": pid,
            "code": p["code"],
            "codes": p["codes"],
            "title": p["title"],
            "desc": preview_src,
            "age": p["age"],
            "payment_method": p["payment_method"],
            "payment_period": p["payment_period"],
            "currency": p["currency"],
            "main_list": p["main_list"],
            "assure_list": p["assure_list"],
            "tag_list": p["tag_list"],
            "memo": p["memo"],
            "detail_url": p["detail_url"],
            "categories": p["categories"],
            "is_popular": p["is_popular"],
            "discontinued": False,
            "discontinued_at": "",
            "last_seen_at": today_str,
            "files": enriched_files,
            "has_dm_text": bool(dm_joined),
            "has_prov_text": bool(prov_joined),
        })

        if dm_joined or prov_joined:
            fulltext_by_pid[pid] = {
                "dm": dm_joined,
                "prov": prov_joined,
            }

    # Preserve previously stored products that are no longer on Nanshan's website and mark them discontinued
    newly_discontinued = 0
    for pid, old_p in existing_products.items():
        if pid in fresh_ids:
            continue

        was_discontinued = bool(old_p.get("discontinued"))
        if not was_discontinued:
            newly_discontinued += 1

        old_cats = list(old_p.get("categories") or [])
        non_pop_cats = [c for c in old_cats if c.get("main") != "熱門商品推薦"]
        kept_cats = non_pop_cats if non_pop_cats else old_cats

        old_files = list(old_p.get("files") or [])
        for f in old_files:
            cat = (f.get("category") or "").upper()
            if cat == "DM":
                stats["total_dm_files"] += 1
            elif cat == "PROVISION":
                stats["total_provision_files"] += 1
            if f.get("pages"):
                stats["total_pages_indexed"] += int(f.get("pages") or 0)
            if f.get("text_len"):
                stats["total_chars_indexed"] += int(f.get("text_len") or 0)

        old_ft = existing_fulltext.get(pid) or {}
        dm_text = old_ft.get("dm", "")
        prov_text = old_ft.get("prov", "")
        if dm_text:
            stats["indexed_dm_products"] += 1
        if prov_text:
            stats["indexed_provision_products"] += 1

        preserved = dict(old_p)
        preserved["id"] = pid
        preserved["categories"] = kept_cats
        preserved["is_popular"] = False
        preserved["discontinued"] = True
        preserved["discontinued_at"] = old_p.get("discontinued_at") or today_str
        preserved["last_seen_at"] = old_p.get("last_seen_at") or ""
        preserved["has_dm_text"] = bool(dm_text)
        preserved["has_prov_text"] = bool(prov_text)
        catalog_products.append(preserved)
        stats["discontinued_products"] += 1

        if dm_text or prov_text:
            fulltext_by_pid[pid] = {
                "dm": dm_text,
                "prov": prov_text,
            }

    stats["total_products"] = len(catalog_products)
    if stats["discontinued_products"]:
        print(
            f"Preserved {stats['discontinued_products']} discontinued products "
            f"(newly discontinued in this run: {newly_discontinued})."
        )

    # Sort products cleanly: active before discontinued within category order, then code/title
    cat_order = {c["name"]: i for i, c in enumerate(category_tree)}

    def sort_key(p):
        cats = p.get("categories") or []
        non_pop = [c["main"] for c in cats if c.get("main") != "熱門商品推薦"]
        primary = non_pop[0] if non_pop else (cats[0]["main"] if cats else "")
        return (
            cat_order.get(primary, 99),
            1 if p.get("discontinued") else 0,
            p.get("code") or "ZZZ",
            p.get("title") or "",
        )

    catalog_products.sort(key=sort_key)

    # Split fulltext into manageable JS chunks
    chunks = []
    cur_chunk = {}
    cur_size = 0
    for pid, obj in fulltext_by_pid.items():
        encoded_size = len(json.dumps({pid: obj}, ensure_ascii=False).encode("utf-8"))
        if cur_chunk and cur_size + encoded_size > CHUNK_TARGET_BYTES:
            chunks.append(cur_chunk)
            cur_chunk = {}
            cur_size = 0
        cur_chunk[pid] = obj
        cur_size += encoded_size
    if cur_chunk:
        chunks.append(cur_chunk)

    chunk_files = []
    for i, ch in enumerate(chunks):
        fname = f"ft_{i}.js"
        chunk_files.append(fname)
        out_path = DATA_DIR / fname
        payload = json.dumps(ch, ensure_ascii=False, separators=(",", ":"))
        out_path.write_text(f"window.__NANSHAN_FT_CHUNK__({i},{payload});\n", encoding="utf-8")
        print(f"  Wrote {fname}: {len(ch)} products, {out_path.stat().st_size / 1024:.1f} KB")

    catalog_obj = {
        "updated_at": updated_at,
        "source_url": f"{BASE_PORTAL}/",
        "pdf_engine": PDF_ENGINE,
        "stats": stats,
        "categories": category_tree,
        "fulltext_chunks": chunk_files,
        "products": catalog_products,
    }
    catalog_path = DATA_DIR / "catalog.js"
    catalog_json = json.dumps(catalog_obj, ensure_ascii=False, separators=(",", ":"))
    catalog_path.write_text(f"window.NANSHAN_CATALOG={catalog_json};\n", encoding="utf-8")
    print(f"  Wrote catalog.js: {len(catalog_products)} products, {catalog_path.stat().st_size / 1024:.1f} KB")
    print("Stats:", json.dumps(stats, ensure_ascii=False, indent=2))


def main():
    parser = argparse.ArgumentParser(description="抓取南山人壽全部商品 DM 與保單條款並建立全文索引")
    parser.add_argument("--refresh-pdfs", action="store_true", help="忽略本機快取重新下載與解析 PDF")
    parser.add_argument("--workers", type=int, default=8, help="同時下載與解析 PDF 的執行緒數量")
    args = parser.parse_args()

    if not PDF_ENGINE:
        print("ERROR: 請先安裝 pymupdf 或 pdfplumber：pip install pymupdf")
        sys.exit(1)

    print(f"Using PDF engine: {PDF_ENGINE}")
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    TEXT_CACHE_DIR.mkdir(parents=True, exist_ok=True)

    t0 = time.time()
    existing_products, existing_fulltext = load_existing_data()
    products, category_tree = fetch_all_products()

    # Collect unique DM and PROVISION PDF URLs to download & extract
    target_urls = []
    seen = set()
    for p in products:
        for f in p["files"]:
            if f["category"] in ("DM", "PROVISION") and f["url"] not in seen:
                seen.add(f["url"])
                target_urls.append(f["url"])

    print(f"Downloading & extracting {len(target_urls)} unique DM & PROVISION PDFs (workers={args.workers})...")
    pdf_results = {}
    ok_count = 0
    err_count = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as ex:
        futures = [ex.submit(process_single_pdf, u, args.refresh_pdfs) for u in target_urls]
        for idx, fut in enumerate(concurrent.futures.as_completed(futures), start=1):
            url, res = fut.result()
            pdf_results[url] = res
            if res.get("error"):
                err_count += 1
                print(f"  [ERR] ({idx}/{len(target_urls)}) {url} -> {res['error']}")
            else:
                ok_count += 1
            if idx % 50 == 0 or idx == len(target_urls):
                print(f"  Progress: {idx}/{len(target_urls)} (ok={ok_count}, err={err_count}, elapsed={time.time()-t0:.1f}s)")

    write_outputs(products, category_tree, pdf_results, existing_products, existing_fulltext)
    print(f"Done in {time.time() - t0:.1f}s!")


if __name__ == "__main__":
    main()
