# 鑫成通訊處 行政輔助功能模組

本專案整合鑫成通訊處日常行政輔助工具，採純前端靜態網頁架構，可直接部署於 **GitHub Pages**，讓電腦、iPad 與手機隨時開啟使用（亦支援離線直接開啟）。

## 目錄結構

```text
.
├── index.html                  # 通訊處行政功能模組總入口首頁
├── portal.css                  # 首頁樣式
├── manifest.json               # 首頁 PWA 設定（支援手機／iPad 加入主畫面）
├── icon.svg                    # 「鑫成」APP 向量圖示
├── icon-180.png                # iOS / iPad 主畫面圖示（180x180）
├── icon-192.png                # Android / 瀏覽器圖示（192x192）
├── icon-512.png                # 高解析度 PWA 圖示（512x512）
├── .nojekyll                   # GitHub Pages 靜態檔案設定
├── libs/                       # 共用離線函式庫（html2canvas、jsPDF）
├── schedule/                   # 週會／晨會課表系統（116年～後續年度）
│   ├── schedule.html           # 課表主程式（建議直接連此檔或資料夾）
│   ├── index.html              # 自動導向至 schedule.html
│   ├── styles.css
│   └── app.js
└── SAM/                        # SAM 百分卡活動量管理系統
    ├── index.html              # 活動量管理主程式（含 Google 行事曆雙向同步）
    ├── manifest.json
    ├── icon.svg / icon-*.png
    └── README.md
```

> **SAM 模組 Google 同步提醒**：上架至 GitHub Pages 後，請記得至 Google Cloud Console 的 OAuth 用戶端設定，將 `https://<您的帳號>.github.io` 加入「**已授權的 JavaScript 來源**」，SAM 的「連結 Google」雙向同步即可於正式網址正常運作。

## 部署至 GitHub Pages 步驟

1. 將整個資料夾推送到您的 GitHub Repository（例如 `xincheng-admin`）。
2. 進入 Repository 的 **Settings → Pages**。
3. 在 **Build and deployment → Source** 選擇 **Deploy from a branch**，Branch 選 `main`、資料夾選 `/ (root)` 後按 **Save**。
4. 等待約 1～2 分鐘，即可透過 `https://<您的帳號>.github.io/<儲存庫名稱>/` 在電腦、iPad 與手機開啟使用。

## 新增其他通訊處模組

1. 在根目錄新增一個英文小寫命名的資料夾（例如 `birthday-poster/`、`event-checkin/`）。
2. 將該模組的 HTML、CSS、JS 放在該資料夾內（共用函式庫可引用 `../libs/...`）。
3. 在根目錄的 `index.html` 中新增一張對應的模組卡片連結即可。
