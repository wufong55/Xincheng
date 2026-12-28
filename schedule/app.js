(() => {
  'use strict';

  // =========================================================
  // 常數、年度設定與國定假日資料來源
  // =========================================================
  const DEFAULT_ROC_YEAR = 116;
  const DEFAULT_FLOW = '(1)09:00–09:30 視訊 →09:30–10:00 講師時間 →各主委佈達，明日課程佈達';
  const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];
  const HOLIDAY_CACHE_KEY = 'xincheng_official_holidays_cache_v1';

  // 內建已驗證之 116 年（2027）行政院正式公告國定假日（離線亦可直接使用）
  const BUILTIN_OFFICIAL_HOLIDAYS = {
    2027: {
      '1-1': { isHoliday: true, topic: '開國紀念日（元旦）', speaker: '假日愉快' },
      '2-4': { isHoliday: true, topic: '農曆小年夜', speaker: '假日愉快' },
      '2-5': { isHoliday: true, topic: '農曆除夕', speaker: '假日愉快' },
      '2-6': { isHoliday: true, topic: '春節（農曆初一）', speaker: '假日愉快' },
      '2-7': { isHoliday: true, topic: '春節（農曆初二）', speaker: '假日愉快' },
      '2-8': { isHoliday: true, topic: '春節（農曆初三）', speaker: '假日愉快' },
      '2-9': { isHoliday: true, topic: '春節補假', speaker: '假日愉快' },
      '2-10': { isHoliday: true, topic: '春節補假', speaker: '假日愉快' },
      '2-28': { isHoliday: true, topic: '和平紀念日', speaker: '假日愉快' },
      '3-1': { isHoliday: true, topic: '和平紀念日補假一天', speaker: '假日愉快' },
      '4-4': { isHoliday: true, topic: '兒童節', speaker: '假日愉快' },
      '4-5': { isHoliday: true, topic: '清明節', speaker: '假日愉快' },
      '4-6': { isHoliday: true, topic: '兒童節補假一天', speaker: '假日愉快' },
      '4-30': { isHoliday: true, topic: '勞動節補假一天', speaker: '假日愉快' },
      '5-1': { isHoliday: true, topic: '勞動節', speaker: '假日愉快' },
      '6-9': { isHoliday: true, topic: '端午節', speaker: '假日愉快' },
      '9-15': { isHoliday: true, topic: '中秋節', speaker: '假日愉快' },
      '9-28': { isHoliday: true, topic: '教師節', speaker: '假日愉快' },
      '10-10': { isHoliday: true, topic: '國慶日', speaker: '假日愉快' },
      '10-11': { isHoliday: true, topic: '國慶日補假一天', speaker: '假日愉快' },
      '10-25': { isHoliday: true, topic: '臺灣光復節', speaker: '假日愉快' },
      '12-24': { isHoliday: true, topic: '行憲紀念日補假一天', speaker: '假日愉快' },
      '12-25': { isHoliday: true, topic: '行憲紀念日', speaker: '假日愉快' },
      '12-31': { isHoliday: true, topic: '117年開國紀念日補假一天', speaker: '假日愉快' }
    }
  };

  const PAPER_SIZES = {
    a4: { label: 'A4', widthMm: 210, heightMm: 297, cssPage: '210mm 297mm' },
    b4: { label: 'B4海報', widthMm: 257, heightMm: 364, cssPage: '257mm 364mm' },
    a3: { label: 'A3海報', widthMm: 297, heightMm: 420, cssPage: '297mm 420mm' }
  };

  // =========================================================
  // 狀態變數
  // =========================================================
  let currentRocYear = DEFAULT_ROC_YEAR;
  let state = null;
  let currentMonth = 0; // 0 ~ 11
  let activePopoverTarget = null;
  let activeRowStyleTarget = null;
  let toastTimer = null;
  let syncSeq = 0;
  let pendingExportPayload = null; // { blob, url, filename, mimeType }

  function isAppleTouchDevice() {
    const ua = navigator.userAgent || '';
    const isIOS = /iPad|iPhone|iPod/.test(ua);
    const isIPadOSDesktopUA = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
    return isIOS || isIPadOSDesktopUA;
  }

  function isStandaloneAppMode() {
    return Boolean(
      (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
      window.navigator.standalone === true
    );
  }

  function getAdYear(rocYear = currentRocYear) {
    return rocYear + 1911;
  }

  function getStorageKey(rocYear = currentRocYear) {
    // 116 年維持原始鍵值 xincheng_schedule_116_v1，確保已輸入資料 100% 保留
    return `xincheng_schedule_${rocYear}_v1`;
  }

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function getDaysInMonth(adYear, monthIdx) {
    return new Date(adYear, monthIdx + 1, 0).getDate();
  }

  // =========================================================
  // 國定假日快取、線上自動抓取（行政院辦公日曆表）與推算備援
  // =========================================================
  function loadHolidayCache() {
    try {
      const raw = localStorage.getItem(HOLIDAY_CACHE_KEY);
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  }

  function saveHolidayCache(cache) {
    try {
      localStorage.setItem(HOLIDAY_CACHE_KEY, JSON.stringify(cache));
    } catch (err) {
      console.warn('無法寫入假日快取：', err);
    }
  }

  function getCachedOfficialHolidays(adYear) {
    const cache = loadHolidayCache();
    const entry = cache[String(adYear)];
    if (entry && entry.map && typeof entry.map === 'object') {
      return entry;
    }
    if (BUILTIN_OFFICIAL_HOLIDAYS[adYear]) {
      return {
        source: 'official',
        fetchedAt: null,
        map: BUILTIN_OFFICIAL_HOLIDAYS[adYear]
      };
    }
    return null;
  }

  // 解析 ruyut/TaiwanCalendar JSON（來源：行政院人事行政總處政府行政機關辦公日曆表）
  function parseTaiwanCalendarJson(items) {
    if (!Array.isArray(items) || items.length < 300) {
      throw new Error('回傳日曆資料格式不完整');
    }
    const map = {};
    items.forEach(item => {
      if (!item || typeof item.date !== 'string' || item.date.length !== 8) return;
      const month = parseInt(item.date.slice(4, 6), 10);
      const day = parseInt(item.date.slice(6, 8), 10);
      if (!month || !day) return;
      const key = `${month}-${day}`;
      const desc = (item.description || '').trim();
      const isHoliday = Boolean(item.isHoliday);

      if (isHoliday && desc) {
        map[key] = {
          isHoliday: true,
          topic: desc,
          speaker: '假日愉快'
        };
      } else if (!isHoliday) {
        // 紀錄平日或週末補行上班日（若週六/日 isHoliday=false 代表補班日）
        map[key] = {
          isHoliday: false,
          topic: desc,
          speaker: ''
        };
      }
    });
    return map;
  }

  async function fetchWithTimeout(url, timeoutMs = 6000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, { signal: controller.signal, cache: 'no-cache' });
      return res;
    } finally {
      clearTimeout(timer);
    }
  }

  async function fetchOfficialHolidaysOnline(adYear) {
    const endpoints = [
      `https://cdn.jsdelivr.net/gh/ruyut/TaiwanCalendar/data/${adYear}.json`,
      `https://raw.githubusercontent.com/ruyut/TaiwanCalendar/master/data/${adYear}.json`
    ];

    let notPublished = false;
    let lastError = null;

    for (const url of endpoints) {
      try {
        const res = await fetchWithTimeout(url, 6500);
        if (res.status === 404) {
          notPublished = true;
          continue;
        }
        if (!res.ok) {
          lastError = new Error(`HTTP ${res.status}`);
          continue;
        }
        const json = await res.json();
        const map = parseTaiwanCalendarJson(json);
        const cache = loadHolidayCache();
        cache[String(adYear)] = {
          source: 'official',
          fetchedAt: new Date().toISOString(),
          map
        };
        saveHolidayCache(cache);
        return { status: 'official', map };
      } catch (err) {
        lastError = err;
      }
    }

    if (notPublished) {
      return { status: 'not_published' };
    }
    return { status: 'offline', error: lastError };
  }

  // 當未來年度尚未由行政院正式公告時，推算臺灣固定國曆＋農曆國定假日與補假
  function estimateTaiwanHolidays(adYear) {
    const map = {};
    const rocYear = adYear - 1911;

    const addHoliday = (dateObj, topic) => {
      if (dateObj.getFullYear() !== adYear) return;
      const key = `${dateObj.getMonth() + 1}-${dateObj.getDate()}`;
      if (map[key] && map[key].topic && map[key].topic !== topic) {
        if (!map[key].topic.includes(topic)) {
          map[key].topic = `${map[key].topic}／${topic}`;
        }
      } else {
        map[key] = { isHoliday: true, topic, speaker: '假日愉快' };
      }
    };

    const addOffsetDay = (baseDate, offsetDays) => {
      return new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate() + offsetDays);
    };

    // 1. 清明節計算公式（適用西元 2000～2099 年）
    const qingmingDay = Math.floor((adYear - 2000) * 0.2422 + 4.81) - Math.floor((adYear - 2000) / 4);

    // 2. 固定國曆國定假日（含 114 年修法新增之教師節、光復節、行憲紀念日）
    const solarHolidays = [
      { m: 1, d: 1, name: '開國紀念日（元旦）' },
      { m: 2, d: 28, name: '和平紀念日' },
      { m: 4, d: 4, name: '兒童節' },
      { m: 4, d: qingmingDay, name: '清明節' },
      { m: 5, d: 1, name: '勞動節' },
      { m: 9, d: 28, name: '教師節' },
      { m: 10, d: 10, name: '國慶日' },
      { m: 10, d: 25, name: '臺灣光復節' },
      { m: 12, d: 25, name: '行憲紀念日' }
    ];

    solarHolidays.forEach(h => {
      addHoliday(new Date(adYear, h.m - 1, h.d), h.name);
    });

    // 3. 農曆國定假日（使用瀏覽器內建農曆引擎，時區 Asia/Taipei）
    let lunarNewYear = null;
    try {
      const lunarFmt = new Intl.DateTimeFormat('en-u-ca-chinese', {
        timeZone: 'Asia/Taipei',
        month: 'numeric',
        day: 'numeric'
      });

      for (let m = 0; m < 12; m++) {
        const total = getDaysInMonth(adYear, m);
        for (let d = 1; d <= total; d++) {
          const utcNoonTaipei = new Date(Date.UTC(adYear, m, d, 4, 0, 0));
          const parts = lunarFmt.formatToParts(utcNoonTaipei);
          const lm = (parts.find(p => p.type === 'month') || {}).value;
          const ld = Number((parts.find(p => p.type === 'day') || {}).value);

          if (lm === '1' && ld === 1 && !lunarNewYear) {
            lunarNewYear = new Date(adYear, m, d);
          } else if (lm === '5' && ld === 5) {
            addHoliday(new Date(adYear, m, d), '端午節');
          } else if (lm === '8' && ld === 15) {
            addHoliday(new Date(adYear, m, d), '中秋節');
          }
        }
      }
    } catch (err) {
      console.warn('無法以瀏覽器農曆引擎推算農曆節日：', err);
    }

    if (lunarNewYear) {
      const cnyDays = [
        { offset: -2, name: '農曆小年夜' },
        { offset: -1, name: '農曆除夕' },
        { offset: 0, name: '春節（農曆初一）' },
        { offset: 1, name: '春節（農曆初二）' },
        { offset: 2, name: '春節（農曆初三）' }
      ];
      let weekendOverlap = 0;
      cnyDays.forEach(item => {
        const dt = addOffsetDay(lunarNewYear, item.offset);
        addHoliday(dt, item.name);
        if (item.offset >= -1 && (dt.getDay() === 0 || dt.getDay() === 6)) {
          weekendOverlap++;
        }
      });
      // 除夕～初三遇週六、日則於初四起順位補假
      let nextOffset = 3;
      for (let i = 0; i < weekendOverlap; i++) {
        let dt = addOffsetDay(lunarNewYear, nextOffset);
        while (dt.getDay() === 0 || dt.getDay() === 6) {
          nextOffset++;
          dt = addOffsetDay(lunarNewYear, nextOffset);
        }
        addHoliday(dt, '春節補假');
        nextOffset++;
      }
    }

    // 4. 依紀念日及節日實施辦法推算一般補假（週六補週五、週日補週一）
    const singleDayCompTargets = [
      { m: 1, d: 1, label: '開國紀念日補假一天' },
      { m: 2, d: 28, label: '和平紀念日補假一天' },
      { m: 5, d: 1, label: '勞動節補假一天' },
      { m: 9, d: 28, label: '教師節補假一天' },
      { m: 10, d: 10, label: '國慶日補假一天' },
      { m: 10, d: 25, label: '臺灣光復節補假一天' },
      { m: 12, d: 25, label: '行憲紀念日補假一天' }
    ];

    singleDayCompTargets.forEach(item => {
      const dt = new Date(adYear, item.m - 1, item.d);
      const dow = dt.getDay();
      if (dow === 6) {
        const prev = addOffsetDay(dt, -1);
        const k = `${prev.getMonth() + 1}-${prev.getDate()}`;
        if (!map[k]) addHoliday(prev, item.label);
      } else if (dow === 0) {
        const next = addOffsetDay(dt, 1);
        const k = `${next.getMonth() + 1}-${next.getDate()}`;
        if (!map[k]) addHoliday(next, item.label);
      }
    });

    // 兒童節與清明節補假推算
    const childDt = new Date(adYear, 3, 4);
    const qmDt = new Date(adYear, 3, qingmingDay);
    let aprilWeekendCount = 0;
    if (childDt.getDay() === 0 || childDt.getDay() === 6) aprilWeekendCount++;
    if (qingmingDay !== 4 && (qmDt.getDay() === 0 || qmDt.getDay() === 6)) aprilWeekendCount++;
    if (qingmingDay === 4) {
      // 同日時依規定前一日（週四時則後一日）放假一天
      const compDt = childDt.getDay() === 4 ? new Date(adYear, 3, 5) : new Date(adYear, 3, 3);
      addHoliday(compDt, '兒童節及清明節補假');
    } else if (aprilWeekendCount > 0) {
      let cursor = new Date(adYear, 3, Math.max(4, qingmingDay) + 1);
      for (let i = 0; i < aprilWeekendCount; i++) {
        while (cursor.getDay() === 0 || cursor.getDay() === 6 || map[`${cursor.getMonth() + 1}-${cursor.getDate()}`]) {
          cursor = addOffsetDay(cursor, 1);
        }
        addHoliday(cursor, '兒童節／清明節補假');
      }
    }

    // 次年元旦若遇週六，則當年 12/31（五）補假
    const nextNewYear = new Date(adYear + 1, 0, 1);
    if (nextNewYear.getDay() === 6) {
      addHoliday(new Date(adYear, 11, 31), `${rocYear + 1}年開國紀念日補假一天`);
    }

    return map;
  }

  function getInitialHolidayBundle(adYear) {
    const cachedOfficial = getCachedOfficialHolidays(adYear);
    if (cachedOfficial) {
      return { source: 'official', map: cachedOfficial.map };
    }
    return { source: 'estimated', map: estimateTaiwanHolidays(adYear) };
  }

  // =========================================================
  // 年度資料建立、載入、儲存與無痛合併國定假日
  // =========================================================
  function createDefaultMonthData(adYear, monthIdx, holidayMap) {
    const monthNum = monthIdx + 1;
    const totalDays = getDaysInMonth(adYear, monthIdx);
    const rows = [];

    for (let day = 1; day <= totalDays; day++) {
      const dateObj = new Date(adYear, monthIdx, day);
      const dow = dateObj.getDay();
      const isWeekend = dow === 0 || dow === 6;
      const hInfo = holidayMap ? holidayMap[`${monthNum}-${day}`] : null;

      let isYellow = isWeekend;
      let topic = '';
      let speaker = '';
      let isAutoHoliday = false;

      if (hInfo) {
        if (hInfo.isHoliday) {
          isYellow = true;
          topic = hInfo.topic || '';
          speaker = hInfo.topic ? (hInfo.speaker || '假日愉快') : '';
          isAutoHoliday = Boolean(hInfo.topic);
        } else {
          // 明確為上班日（例如週六補行上班）
          isYellow = false;
          if (hInfo.topic) {
            topic = hInfo.topic;
            isAutoHoliday = true;
          }
        }
      }

      rows.push({
        day,
        dow,
        weekday: WEEKDAYS[dow],
        topic,
        speaker,
        host: '',
        av: '',
        isYellow,
        isRedTopic: false,
        isAutoHoliday
      });
    }

    return {
      monthIdx,
      dutyManagers: '',
      dutyOfficers: '',
      meetingFlow: DEFAULT_FLOW,
      rows
    };
  }

  function createDefaultYearState(rocYear, holidayBundle) {
    const adYear = getAdYear(rocYear);
    const bundle = holidayBundle || getInitialHolidayBundle(adYear);
    const months = [];
    for (let m = 0; m < 12; m++) {
      months.push(createDefaultMonthData(adYear, m, bundle.map));
    }
    return {
      version: 1,
      rocYear,
      adYear,
      holidaySource: bundle.source,
      months
    };
  }

  function loadYearState(rocYear) {
    const adYear = getAdYear(rocYear);
    const key = getStorageKey(rocYear);
    const bundle = getInitialHolidayBundle(adYear);

    try {
      const raw = localStorage.getItem(key);
      if (!raw) return createDefaultYearState(rocYear, bundle);
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.months) || parsed.months.length !== 12) {
        return createDefaultYearState(rocYear, bundle);
      }

      parsed.rocYear = rocYear;
      parsed.adYear = adYear;
      parsed.holidaySource = parsed.holidaySource || bundle.source;

      parsed.months = parsed.months.map((mData, idx) => {
        const def = createDefaultMonthData(adYear, idx, bundle.map);
        const rows = def.rows.map((defRow, rIdx) => {
          const savedRow = (mData.rows && mData.rows[rIdx]) || {};
          return {
            ...defRow,
            topic: typeof savedRow.topic === 'string' ? savedRow.topic : defRow.topic,
            speaker: typeof savedRow.speaker === 'string' ? savedRow.speaker : defRow.speaker,
            host: typeof savedRow.host === 'string' ? savedRow.host : '',
            av: typeof savedRow.av === 'string' ? savedRow.av : '',
            isYellow: typeof savedRow.isYellow === 'boolean' ? savedRow.isYellow : defRow.isYellow,
            isRedTopic: Boolean(savedRow.isRedTopic),
            isAutoHoliday:
              typeof savedRow.isAutoHoliday === 'boolean'
                ? savedRow.isAutoHoliday
                : (savedRow.speaker === '假日愉快')
          };
        });
        return {
          monthIdx: idx,
          dutyManagers: typeof mData.dutyManagers === 'string' ? mData.dutyManagers : '',
          dutyOfficers: typeof mData.dutyOfficers === 'string' ? mData.dutyOfficers : '',
          meetingFlow: typeof mData.meetingFlow === 'string' ? mData.meetingFlow : DEFAULT_FLOW,
          rows
        };
      });
      return parsed;
    } catch (err) {
      console.warn(`無法載入 ${rocYear} 年已儲存資料，使用預設值：`, err);
      return createDefaultYearState(rocYear, bundle);
    }
  }

  function saveState() {
    try {
      localStorage.setItem(getStorageKey(currentRocYear), JSON.stringify(state));
      const statusEl = document.getElementById('save-status');
      if (statusEl) {
        const now = new Date();
        statusEl.textContent = `✓ 已自動儲存（${pad2(now.getHours())}:${pad2(now.getMinutes())}:${pad2(now.getSeconds())}）`;
      }
    } catch (err) {
      console.error('儲存失敗：', err);
    }
  }

  // 安全合併最新公告國定假日：絕不覆蓋使用者已輸入的自訂課程、講師、主持或視訊音效
  function mergeOfficialHolidaysIntoState(targetState, holidayMap) {
    let updatedDays = 0;

    targetState.months.forEach((mData, mIdx) => {
      const monthNum = mIdx + 1;
      mData.rows.forEach(row => {
        const key = `${monthNum}-${row.day}`;
        const isWeekend = row.dow === 0 || row.dow === 6;
        const hInfo = holidayMap[key] || null;
        const hasUserCourse =
          (row.host && row.host.trim() !== '') ||
          (row.av && row.av.trim() !== '') ||
          (row.topic && row.topic.trim() !== '' && !row.isAutoHoliday && row.speaker !== '假日愉快');

        if (hasUserCourse) {
          // 保留使用者已填課程，絕不覆蓋
          return;
        }

        if (hInfo && hInfo.isHoliday) {
          const nextTopic = hInfo.topic || '';
          const nextSpeaker = nextTopic ? (hInfo.speaker || '假日愉快') : '';
          if (row.topic !== nextTopic || row.speaker !== nextSpeaker || !row.isYellow) {
            row.topic = nextTopic;
            row.speaker = nextSpeaker;
            row.isYellow = true;
            row.isAutoHoliday = Boolean(nextTopic);
            updatedDays++;
          }
        } else if (hInfo && hInfo.isHoliday === false) {
          // 明確為上班日（含週末補班）
          const nextTopic = hInfo.topic || '';
          if (row.isYellow || row.isAutoHoliday || row.speaker === '假日愉快') {
            row.isYellow = false;
            row.topic = nextTopic;
            row.speaker = '';
            row.isAutoHoliday = Boolean(nextTopic);
            updatedDays++;
          }
        } else if (!isWeekend && (row.isAutoHoliday || row.speaker === '假日愉快')) {
          // 先前推算為假日但正式公告非假日 → 還原為空白工作日
          row.isYellow = false;
          row.topic = '';
          row.speaker = '';
          row.isAutoHoliday = false;
          updatedDays++;
        }
      });
    });

    targetState.holidaySource = 'official';
    return updatedDays;
  }

  // =========================================================
  // 假日來源狀態列顯示與自動同步邏輯
  // =========================================================
  function updateHolidayBadge(mode, customText) {
    const el = els.holidaySourceBadge;
    if (!el) return;
    const adYear = getAdYear(currentRocYear);
    el.classList.remove('is-official', 'is-estimated', 'is-loading');

    if (mode === 'loading') {
      el.classList.add('is-loading');
      el.textContent = customText || `🔄 正在查詢 ${currentRocYear} 年（${adYear}）最新公告國定假日...`;
    } else if (mode === 'official') {
      el.classList.add('is-official');
      el.textContent = customText || `✓ 已套用 ${currentRocYear} 年（${adYear}）行政院正式公告國定假日`;
    } else {
      el.classList.add('is-estimated');
      el.textContent =
        customText ||
        `⏳ ${currentRocYear} 年（${adYear}）行政院尚未正式公告，目前先套用推算假日（可隨時點「同步國定假日」）`;
    }
  }

  async function syncHolidaysForCurrentYear({ manual = false } = {}) {
    const rocYear = currentRocYear;
    const adYear = getAdYear(rocYear);
    const mySeq = ++syncSeq;

    // 非手動觸發時，若已有該年正式公告快取（或 116 年內建正式資料）且狀態已是 official，則直接顯示不重複打擾
    const cached = getCachedOfficialHolidays(adYear);
    if (!manual && cached && state.holidaySource === 'official') {
      updateHolidayBadge('official');
      return;
    }

    if (els.btnSyncHolidays) els.btnSyncHolidays.disabled = true;
    updateHolidayBadge('loading');

    const result = await fetchOfficialHolidaysOnline(adYear);

    // 若請求返回時使用者已切換到其他年份，忽略舊回應
    if (mySeq !== syncSeq || rocYear !== currentRocYear) {
      if (els.btnSyncHolidays) els.btnSyncHolidays.disabled = false;
      return;
    }

    if (els.btnSyncHolidays) els.btnSyncHolidays.disabled = false;

    if (result.status === 'official') {
      const updatedDays = mergeOfficialHolidaysIntoState(state, result.map);
      saveState();
      renderCurrentMonth();
      updateHolidayBadge('official', `✓ 已即時同步 ${rocYear} 年（${adYear}）行政院正式公告國定假日`);
      if (manual) {
        showToast(
          updatedDays > 0
            ? `✓ 已同步 ${rocYear} 年行政院正式國定假日（更新 ${updatedDays} 天，已填課程完整保留）`
            : `✓ ${rocYear} 年國定假日已是行政院最新公告版本`
        );
      }
    } else if (result.status === 'not_published') {
      // 該年度行政院尚未正式公告，維持推算假日並清楚告知
      if (state.holidaySource !== 'official') {
        state.holidaySource = 'estimated';
        saveState();
      }
      updateHolidayBadge('estimated');
      if (manual) {
        showToast(`ℹ️ ${rocYear} 年（${adYear}）行政院尚未正式公告日曆，目前先套用推算版國定假日`);
      }
    } else {
      // 離線或網路無法連線
      if (cached) {
        updateHolidayBadge('official', `✓ 離線模式：已套用本機快取之 ${rocYear} 年行政院正式國定假日`);
      } else {
        updateHolidayBadge('estimated', `ℹ️ 目前無法連線查詢，已先套用 ${rocYear} 年推算國定假日`);
      }
      if (manual) {
        showToast('無法連線至假日資料庫（目前為離線狀態），已保留現有假日設定');
      }
    }
  }

  // =========================================================
  // 值星名單解析
  // =========================================================
  function parseNames(text) {
    if (!text || !text.trim()) return [];
    const parts = text
      .split(/[、,，;；/\n\r]+|\s{2,}/)
      .map(s => s.trim())
      .filter(Boolean);
    return Array.from(new Set(parts));
  }

  function getDutyCandidates(monthData) {
    const officers = parseNames(monthData.dutyOfficers);
    const managers = parseNames(monthData.dutyManagers);
    return { officers, managers };
  }

  function isMonthCustomized(monthData) {
    if (monthData.dutyManagers.trim() || monthData.dutyOfficers.trim()) return true;
    return monthData.rows.some(r => {
      if (r.host.trim() || r.av.trim()) return true;
      if (r.topic.trim() && !r.isAutoHoliday && r.speaker !== '假日愉快') return true;
      return false;
    });
  }

  // =========================================================
  // Toast 訊息提示
  // =========================================================
  function showToast(msg) {
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.remove('hidden');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.classList.add('hidden');
    }, 3400);
  }

  // =========================================================
  // DOM 參照
  // =========================================================
  const els = {
    brandBadge: document.getElementById('brand-badge'),
    appTitle: document.getElementById('app-title'),
    yearSelect: document.getElementById('year-select'),
    btnSyncHolidays: document.getElementById('btn-sync-holidays'),
    holidaySourceBadge: document.getElementById('holiday-source-badge'),
    monthTabs: document.getElementById('month-tabs'),
    inputDutyManagers: document.getElementById('input-duty-managers'),
    inputDutyOfficers: document.getElementById('input-duty-officers'),
    inputMeetingFlow: document.getElementById('input-meeting-flow'),
    parsedDutyChips: document.getElementById('parsed-duty-chips'),
    posterTitleCell: document.getElementById('poster-title-cell'),
    posterDutyCell: document.getElementById('poster-duty-cell'),
    posterFlowCell: document.getElementById('poster-flow-cell'),
    scheduleTbody: document.getElementById('schedule-tbody'),
    dutyPopover: document.getElementById('duty-popover'),
    rowStylePopover: document.getElementById('row-style-popover'),
    paperSizeSelect: document.getElementById('paper-size-select'),
    btnExportMonthPdf: document.getElementById('btn-export-month-pdf'),
    btnExportYearPdf: document.getElementById('btn-export-year-pdf'),
    btnPrintPoster: document.getElementById('btn-print-poster'),
    btnToggleBatch: document.getElementById('btn-toggle-batch'),
    btnCloseBatch: document.getElementById('btn-close-batch'),
    batchPanel: document.getElementById('batch-panel'),
    batchStartDay: document.getElementById('batch-start-day'),
    batchEndDay: document.getElementById('batch-end-day'),
    batchHost: document.getElementById('batch-host'),
    batchAv: document.getElementById('batch-av'),
    batchDutyDatalist: document.getElementById('batch-duty-datalist'),
    batchSkipHolidays: document.getElementById('batch-skip-holidays'),
    batchWedKeepHost: document.getElementById('batch-wed-keep-host'),
    btnApplyBatch: document.getElementById('btn-apply-batch'),
    btnApplyFixed: document.getElementById('btn-apply-fixed'),
    btnTogglePreview: document.getElementById('btn-toggle-preview'),
    btnExportJson: document.getElementById('btn-export-json'),
    btnImportJson: document.getElementById('btn-import-json'),
    fileImportJson: document.getElementById('file-import-json'),
    btnResetMonth: document.getElementById('btn-reset-month'),
    exportOverlay: document.getElementById('export-overlay'),
    exportStatusText: document.getElementById('export-status-text'),
    exportSubText: document.getElementById('export-sub-text'),
    exportReadyOverlay: document.getElementById('export-ready-overlay'),
    exportReadyTitle: document.getElementById('export-ready-title'),
    exportReadyFilename: document.getElementById('export-ready-filename'),
    exportReadyHint: document.getElementById('export-ready-hint'),
    btnExportReadyShare: document.getElementById('btn-export-ready-share'),
    btnExportReadyDownload: document.getElementById('btn-export-ready-download'),
    btnExportReadyClose: document.getElementById('btn-export-ready-close'),
    printStage: document.getElementById('print-stage'),
    pdfRenderSandbox: document.getElementById('pdf-render-sandbox')
  };

  // =========================================================
  // 介面渲染
  // =========================================================
  function updateYearBranding() {
    if (els.brandBadge) els.brandBadge.textContent = String(currentRocYear);
    if (els.appTitle) els.appTitle.textContent = `鑫成通訊處 ${currentRocYear}年 週會／晨會課表系統`;
    document.title = `鑫成通訊處 ${currentRocYear}年 週會/晨會課表系統`;
    if (els.yearSelect && els.yearSelect.value !== String(currentRocYear)) {
      // 若為選單外年份，自動加入選項
      let opt = els.yearSelect.querySelector(`option[value="${currentRocYear}"]`);
      if (!opt) {
        opt = document.createElement('option');
        opt.value = String(currentRocYear);
        opt.textContent = `${currentRocYear}年（${getAdYear(currentRocYear)}）`;
        els.yearSelect.appendChild(opt);
      }
      els.yearSelect.value = String(currentRocYear);
    }
    updateHolidayBadge(state.holidaySource === 'official' ? 'official' : 'estimated');
  }

  function renderMonthTabs() {
    els.monthTabs.innerHTML = '';
    for (let m = 0; m < 12; m++) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'month-tab' + (m === currentMonth ? ' active' : '');
      btn.textContent = `${pad2(m + 1)}月`;
      if (isMonthCustomized(state.months[m])) {
        const dot = document.createElement('span');
        dot.className = 'filled-dot';
        dot.title = '此月份已有輸入資料';
        btn.appendChild(dot);
      }
      btn.addEventListener('click', () => {
        if (currentMonth === m) return;
        closeDutyPopover();
        closeRowStylePopover();
        currentMonth = m;
        renderCurrentMonth();
      });
      els.monthTabs.appendChild(btn);
    }
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatDutyHeaderHtml(monthData, forExport = false) {
    const mStr = monthData.dutyManagers.trim();
    const oStr = monthData.dutyOfficers.trim();

    if (forExport) {
      const mDisplay = mStr || '　　　　　　';
      const oDisplay = oStr || '　　　　　　　　　　';
      return `值星經理：${escapeHtml(mDisplay)}　　值星襄理/主任：${escapeHtml(oDisplay)}`;
    }

    const mPart = mStr
      ? escapeHtml(mStr)
      : '<span class="duty-placeholder">（未輸入）</span>';
    const oPart = oStr
      ? escapeHtml(oStr)
      : '<span class="duty-placeholder">（未輸入）</span>';
    return `值星經理：${mPart}　　值星襄理/主任：${oPart}`;
  }

  function renderDutyChipsAndHeader() {
    const monthData = state.months[currentMonth];
    const monthNumStr = pad2(currentMonth + 1);

    els.posterTitleCell.textContent = `鑫成通訊處 ${currentRocYear}年${monthNumStr}月 週會/晨會課表`;
    els.posterDutyCell.innerHTML = formatDutyHeaderHtml(monthData, false);
    els.posterFlowCell.textContent = `晨會流程：${monthData.meetingFlow || ''}`;

    const { officers, managers } = getDutyCandidates(monthData);

    els.parsedDutyChips.innerHTML = '';
    if (officers.length === 0 && managers.length === 0) {
      const emptySpan = document.createElement('span');
      emptySpan.className = 'duty-chip-empty';
      emptySpan.textContent = '尚未輸入值星名字（輸入上方欄位後將即時連動至下方「主持」與「視訊/音效」選單）';
      els.parsedDutyChips.appendChild(emptySpan);
    } else {
      officers.forEach(name => {
        const chip = document.createElement('span');
        chip.className = 'duty-chip officer';
        chip.textContent = name;
        chip.title = '值星襄理/主任';
        els.parsedDutyChips.appendChild(chip);
      });
      managers.forEach(name => {
        const chip = document.createElement('span');
        chip.className = 'duty-chip manager';
        chip.textContent = `${name}（經理）`;
        chip.title = '值星經理';
        els.parsedDutyChips.appendChild(chip);
      });
    }

    els.batchDutyDatalist.innerHTML = '';
    const allChoices = [...officers, ...managers, '新高峰團隊'];
    Array.from(new Set(allChoices)).forEach(name => {
      const opt = document.createElement('option');
      opt.value = name;
      els.batchDutyDatalist.appendChild(opt);
    });
  }

  function renderBatchDaySelectors() {
    const totalDays = getDaysInMonth(getAdYear(currentRocYear), currentMonth);
    const monthNum = currentMonth + 1;
    els.batchStartDay.innerHTML = '';
    els.batchEndDay.innerHTML = '';
    for (let d = 1; d <= totalDays; d++) {
      const opt1 = document.createElement('option');
      opt1.value = String(d);
      opt1.textContent = `${monthNum}月${d}日`;
      els.batchStartDay.appendChild(opt1);

      const opt2 = document.createElement('option');
      opt2.value = String(d);
      opt2.textContent = `${monthNum}月${d}日`;
      els.batchEndDay.appendChild(opt2);
    }
    els.batchStartDay.value = '1';
    els.batchEndDay.value = String(totalDays);
  }

  function renderScheduleTable() {
    const monthData = state.months[currentMonth];
    const monthNum = currentMonth + 1;
    els.scheduleTbody.innerHTML = '';

    monthData.rows.forEach((row, idx) => {
      const tr = document.createElement('tr');
      if (row.isYellow) tr.classList.add('is-yellow');
      tr.dataset.rowIdx = String(idx);

      // 1. 日期（桌機懸浮鈕 + 平板/手機點擊開啟列樣式選單）
      const tdDate = document.createElement('td');
      tdDate.className = 'cell-date';
      tdDate.textContent = `${monthNum}月${row.day}日`;
      tdDate.title = '點擊切換黃底或紅字強調';
      tdDate.addEventListener('click', (e) => {
        if (document.body.classList.contains('preview-mode')) return;
        e.stopPropagation();
        closeDutyPopover();
        openRowStylePopover(tdDate, idx);
      });

      const rowTools = document.createElement('div');
      rowTools.className = 'row-tools no-print';

      const btnYellow = document.createElement('button');
      btnYellow.type = 'button';
      btnYellow.className = 'row-tool-btn btn-yellow' + (row.isYellow ? ' active' : '');
      btnYellow.textContent = '黃';
      btnYellow.title = '切換整列黃底（假日／活動標示）';
      btnYellow.addEventListener('click', (e) => {
        e.stopPropagation();
        row.isYellow = !row.isYellow;
        tr.classList.toggle('is-yellow', row.isYellow);
        btnYellow.classList.toggle('active', row.isYellow);
        saveState();
      });

      const btnRed = document.createElement('button');
      btnRed.type = 'button';
      btnRed.className = 'row-tool-btn btn-red' + (row.isRedTopic ? ' active' : '');
      btnRed.textContent = '紅';
      btnRed.title = '切換主題紅字強調（如特別活動）';
      btnRed.addEventListener('click', (e) => {
        e.stopPropagation();
        row.isRedTopic = !row.isRedTopic;
        btnRed.classList.toggle('active', row.isRedTopic);
        const topicInput = tr.querySelector('input[data-field="topic"]');
        if (topicInput) topicInput.classList.toggle('is-red', row.isRedTopic);
        saveState();
      });

      rowTools.appendChild(btnYellow);
      rowTools.appendChild(btnRed);
      tdDate.appendChild(rowTools);
      tr.appendChild(tdDate);

      // 2. 星期
      const tdWeek = document.createElement('td');
      tdWeek.className = 'cell-weekday';
      tdWeek.textContent = row.weekday;
      tr.appendChild(tdWeek);

      // 3~6. 主題 / 講師 / 主持 / 視訊音效
      tr.appendChild(createTextCell(row, idx, 'topic', false));
      tr.appendChild(createTextCell(row, idx, 'speaker', false));
      tr.appendChild(createTextCell(row, idx, 'host', true));
      tr.appendChild(createTextCell(row, idx, 'av', true));

      els.scheduleTbody.appendChild(tr);
    });
  }

  function createTextCell(row, rowIdx, field, isCombo) {
    const td = document.createElement('td');
    const wrap = document.createElement('div');
    wrap.className = 'cell-input-wrap' + (isCombo ? ' combo-cell' : '');

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'cell-input' + (field === 'topic' && row.isRedTopic ? ' is-red' : '');
    input.value = row[field] || '';
    input.dataset.rowIdx = String(rowIdx);
    input.dataset.field = field;
    input.autocomplete = 'off';

    input.addEventListener('input', () => {
      row[field] = input.value;
      if (field === 'topic' || field === 'speaker') {
        row.isAutoHoliday = false;
      }
      saveState();
      updateCurrentMonthDot();
    });

    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        closeDutyPopover();
        const nextInput = els.scheduleTbody.querySelector(
          `input[data-row-idx="${rowIdx + 1}"][data-field="${field}"]`
        );
        if (nextInput) nextInput.focus();
      } else if (e.key === 'Escape') {
        closeDutyPopover();
      }
    });

    if (isCombo) {
      input.addEventListener('focus', () => {
        if (document.body.classList.contains('preview-mode')) return;
        openDutyPopover(input, rowIdx, field);
      });
      input.addEventListener('click', (e) => {
        e.stopPropagation();
        if (document.body.classList.contains('preview-mode')) return;
        openDutyPopover(input, rowIdx, field);
      });

      const caretBtn = document.createElement('button');
      caretBtn.type = 'button';
      caretBtn.className = 'combo-caret no-print';
      caretBtn.tabIndex = -1;
      caretBtn.textContent = '▾';
      caretBtn.title = '從本月值星名單快速選擇';
      caretBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        closeRowStylePopover();
        input.focus();
        openDutyPopover(input, rowIdx, field);
      });
      wrap.appendChild(input);
      wrap.appendChild(caretBtn);
    } else {
      input.addEventListener('focus', () => {
        closeDutyPopover();
        closeRowStylePopover();
      });
      wrap.appendChild(input);
    }

    td.appendChild(wrap);
    return td;
  }

  function updateCurrentMonthDot() {
    const tabs = els.monthTabs.querySelectorAll('.month-tab');
    const tab = tabs[currentMonth];
    if (!tab) return;
    const customized = isMonthCustomized(state.months[currentMonth]);
    const existingDot = tab.querySelector('.filled-dot');
    if (customized && !existingDot) {
      const dot = document.createElement('span');
      dot.className = 'filled-dot';
      dot.title = '此月份已有輸入資料';
      tab.appendChild(dot);
    } else if (!customized && existingDot) {
      existingDot.remove();
    }
  }

  function renderCurrentMonth() {
    const monthData = state.months[currentMonth];
    els.inputDutyManagers.value = monthData.dutyManagers;
    els.inputDutyOfficers.value = monthData.dutyOfficers;
    els.inputMeetingFlow.value = monthData.meetingFlow;

    updateYearBranding();
    renderMonthTabs();
    renderDutyChipsAndHeader();
    renderBatchDaySelectors();
    renderScheduleTable();
  }

  function switchYear(newRocYear) {
    const parsed = parseInt(newRocYear, 10);
    if (!parsed || parsed < 100 || parsed > 200) return;
    closeDutyPopover();
    closeRowStylePopover();
    currentRocYear = parsed;
    state = loadYearState(currentRocYear);
    renderCurrentMonth();
    // 自動查詢該年度是否已有行政院正式公告國定假日
    syncHolidaysForCurrentYear({ manual: false });
  }

  // =========================================================
  // 浮動值星快速選擇選單 & 列樣式選單（桌機 / iPad / 手機友善）
  // =========================================================
  function openDutyPopover(inputEl, rowIdx, field) {
    closeRowStylePopover();
    activePopoverTarget = { inputEl, rowIdx, field };
    const monthData = state.months[currentMonth];
    const { officers, managers } = getDutyCandidates(monthData);
    const currentVal = inputEl.value.trim();
    const fieldLabel = field === 'host' ? '主持' : '視訊/音效';

    els.dutyPopover.innerHTML = '';

    const header = document.createElement('div');
    header.className = 'popover-header';
    header.innerHTML = `<span>選擇「${fieldLabel}」</span>`;
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'popover-close-btn';
    closeBtn.textContent = '關閉';
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      closeDutyPopover();
    });
    header.appendChild(closeBtn);
    els.dutyPopover.appendChild(header);

    const bindSelect = (btn, value) => {
      btn.addEventListener('mousedown', (e) => {
        e.preventDefault();
      });
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        applyPopoverSelection(value);
      });
    };

    const addGroup = (title, items) => {
      if (!items.length) return;
      const gTitle = document.createElement('div');
      gTitle.className = 'popover-group-title';
      gTitle.textContent = title;
      els.dutyPopover.appendChild(gTitle);

      items.forEach(name => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'popover-item' + (currentVal === name ? ' active' : '');
        btn.innerHTML = `<span>${escapeHtml(name)}</span>${currentVal === name ? '<span>✓</span>' : ''}`;
        bindSelect(btn, name);
        els.dutyPopover.appendChild(btn);
      });
    };

    addGroup('值星襄理／主任', officers);
    if (officers.length && managers.length) {
      const div = document.createElement('div');
      div.className = 'popover-divider';
      els.dutyPopover.appendChild(div);
    }
    addGroup('值星經理', managers);

    if (officers.length || managers.length) {
      const div = document.createElement('div');
      div.className = 'popover-divider';
      els.dutyPopover.appendChild(div);
    }

    addGroup('常用項目', ['新高峰團隊']);

    if (currentVal) {
      const div = document.createElement('div');
      div.className = 'popover-divider';
      els.dutyPopover.appendChild(div);

      const clearBtn = document.createElement('button');
      clearBtn.type = 'button';
      clearBtn.className = 'popover-item danger';
      clearBtn.textContent = '清除此格內容';
      bindSelect(clearBtn, '');
      els.dutyPopover.appendChild(clearBtn);
    }

    const hint = document.createElement('div');
    hint.className = 'popover-hint';
    hint.textContent =
      officers.length || managers.length
        ? '點選名單直接填入，或直接於格子內打字自訂'
        : '請先於上方輸入「值星名單」，或直接打字自訂';
    els.dutyPopover.appendChild(hint);

    els.dutyPopover.classList.remove('hidden');
    positionFloatingPopover(els.dutyPopover, inputEl);
  }

  function positionFloatingPopover(popoverEl, anchorEl) {
    const rect = anchorEl.getBoundingClientRect();
    const popRect = popoverEl.getBoundingClientRect();
    const vv = window.visualViewport;
    const vw = vv ? vv.width : window.innerWidth;
    const vh = vv ? vv.height : window.innerHeight;
    const vLeft = vv ? vv.offsetLeft : 0;
    const vTop = vv ? vv.offsetTop : 0;

    let left = rect.left + (rect.width - popRect.width) / 2;
    if (left < vLeft + 8) left = vLeft + 8;
    if (left + popRect.width > vLeft + vw - 8) left = vLeft + vw - popRect.width - 8;

    let top = rect.bottom + 6;
    if (top + popRect.height > vTop + vh - 8 && rect.top - popRect.height - 6 > vTop + 8) {
      top = rect.top - popRect.height - 6;
    } else if (top + popRect.height > vTop + vh - 8) {
      top = Math.max(vTop + 8, vTop + vh - popRect.height - 8);
    }

    popoverEl.style.left = `${Math.round(left)}px`;
    popoverEl.style.top = `${Math.round(top)}px`;
  }

  function applyPopoverSelection(value) {
    if (!activePopoverTarget) return;
    const { inputEl, rowIdx, field } = activePopoverTarget;
    const row = state.months[currentMonth].rows[rowIdx];
    row[field] = value;
    inputEl.value = value;
    saveState();
    updateCurrentMonthDot();
    closeDutyPopover();
  }

  function closeDutyPopover() {
    els.dutyPopover.classList.add('hidden');
    activePopoverTarget = null;
  }

  function openRowStylePopover(tdEl, rowIdx) {
    const monthData = state.months[currentMonth];
    const row = monthData.rows[rowIdx];
    const monthNum = currentMonth + 1;
    activeRowStyleTarget = { tdEl, rowIdx };

    els.rowStylePopover.innerHTML = '';

    const header = document.createElement('div');
    header.className = 'popover-header';
    header.innerHTML = `<span>${monthNum}月${row.day}日（${row.weekday}）列樣式</span>`;
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'popover-close-btn';
    closeBtn.textContent = '完成';
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      closeRowStylePopover();
    });
    header.appendChild(closeBtn);
    els.rowStylePopover.appendChild(header);

    const yellowBtn = document.createElement('button');
    yellowBtn.type = 'button';
    yellowBtn.className = 'popover-item' + (row.isYellow ? ' active' : '');
    yellowBtn.innerHTML = `<span>🟨 整列黃底標示（假日／活動）</span><span>${row.isYellow ? '✓' : ''}</span>`;
    yellowBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      row.isYellow = !row.isYellow;
      saveState();
      renderScheduleTable();
      closeRowStylePopover();
    });

    const redBtn = document.createElement('button');
    redBtn.type = 'button';
    redBtn.className = 'popover-item' + (row.isRedTopic ? ' active' : '');
    redBtn.innerHTML = `<span>🔴 主題紅字強調</span><span>${row.isRedTopic ? '✓' : ''}</span>`;
    redBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      row.isRedTopic = !row.isRedTopic;
      saveState();
      renderScheduleTable();
      closeRowStylePopover();
    });

    els.rowStylePopover.appendChild(yellowBtn);
    els.rowStylePopover.appendChild(redBtn);

    els.rowStylePopover.classList.remove('hidden');
    positionFloatingPopover(els.rowStylePopover, tdEl);
  }

  function closeRowStylePopover() {
    if (els.rowStylePopover) {
      els.rowStylePopover.classList.add('hidden');
    }
    activeRowStyleTarget = null;
  }

  // =========================================================
  // 靜態海報 DOM 建構器（PDF 匯出與向量列印共用）
  // =========================================================
  function buildStaticPosterTable(monthIdx) {
    const monthData = state.months[monthIdx];
    const monthNum = monthIdx + 1;
    const totalDays = monthData.rows.length;

    const table = document.createElement('table');
    table.className = `pdf-poster-table rows-${totalDays}`;

    table.innerHTML = `
      <colgroup>
        <col class="col-date">
        <col class="col-weekday">
        <col class="col-topic">
        <col class="col-speaker">
        <col class="col-host">
        <col class="col-av">
      </colgroup>
      <thead>
        <tr class="pdf-title-row">
          <th colspan="6">鑫成通訊處 ${currentRocYear}年${pad2(monthNum)}月 週會/晨會課表</th>
        </tr>
        <tr class="pdf-duty-row">
          <th colspan="6">${formatDutyHeaderHtml(monthData, true)}</th>
        </tr>
        <tr class="pdf-flow-row">
          <th colspan="6">晨會流程：${escapeHtml(monthData.meetingFlow || '')}</th>
        </tr>
        <tr class="pdf-cols-row">
          <th>日期</th>
          <th>星期</th>
          <th>主題</th>
          <th>講師</th>
          <th>主持</th>
          <th>視訊/音效</th>
        </tr>
      </thead>
      <tbody></tbody>
    `;

    const tbody = table.querySelector('tbody');
    monthData.rows.forEach(row => {
      const tr = document.createElement('tr');
      if (row.isYellow) tr.classList.add('is-yellow');

      tr.innerHTML = `
        <td>${monthNum}月${row.day}日</td>
        <td>${escapeHtml(row.weekday)}</td>
        <td class="${row.isRedTopic ? 'is-red' : ''}">${escapeHtml(row.topic || '')}</td>
        <td>${escapeHtml(row.speaker || '')}</td>
        <td>${escapeHtml(row.host || '')}</td>
        <td>${escapeHtml(row.av || '')}</td>
      `;
      tbody.appendChild(tr);
    });

    return table;
  }

  // =========================================================
  // PDF 匯出功能（單月 / 全年 12 個月，支援 A4 / B4 / A3 海報與 iPad App 模式）
  // =========================================================
  async function renderMonthToCanvas(monthIdx, isMultiPage = false) {
    els.pdfRenderSandbox.innerHTML = '';
    const pageDiv = document.createElement('div');
    pageDiv.className = 'pdf-poster-page';
    pageDiv.appendChild(buildStaticPosterTable(monthIdx));
    els.pdfRenderSandbox.appendChild(pageDiv);

    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));

    // 精準偵測 iPad（含 iPadOS 桌機模式 UA）與手機，避免 12 頁連續繪製觸發 WebKit 記憶體上限
    const isConstrainedDevice = isAppleTouchDevice() || window.innerWidth <= 900;
    const scale = isConstrainedDevice ? (isMultiPage ? 1.65 : 2.1) : 3;

    const canvas = await window.html2canvas(pageDiv, {
      scale,
      backgroundColor: '#ffffff',
      useCORS: true,
      logging: false
    });

    els.pdfRenderSandbox.innerHTML = '';
    return canvas;
  }

  function showExportOverlay(title, sub) {
    els.exportStatusText.textContent = title;
    els.exportSubText.textContent = sub;
    els.exportOverlay.classList.remove('hidden');
  }

  function hideExportOverlay() {
    els.exportOverlay.classList.add('hidden');
  }

  function clearPendingExportPayload() {
    if (pendingExportPayload && pendingExportPayload.url) {
      const oldUrl = pendingExportPayload.url;
      setTimeout(() => URL.revokeObjectURL(oldUrl), 3000);
    }
    pendingExportPayload = null;
  }

  function closeExportReadyModal() {
    if (els.exportReadyOverlay) {
      els.exportReadyOverlay.classList.add('hidden');
    }
    clearPendingExportPayload();
  }

  function canShareFile(blob, filename, mimeType) {
    if (typeof navigator.share !== 'function' || typeof navigator.canShare !== 'function' || typeof File !== 'function') {
      return false;
    }
    try {
      const file = new File([blob], filename, { type: mimeType });
      return navigator.canShare({ files: [file] });
    } catch {
      return false;
    }
  }

  function triggerSafeBlobDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
    // 延遲釋放 Blob URL，避免 iPadOS / iOS 尚未開始下載即失效
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  function openExportReadyModal(blob, filename, mimeType, customHint) {
    clearPendingExportPayload();
    const url = URL.createObjectURL(blob);
    pendingExportPayload = { blob, url, filename, mimeType };

    if (els.exportReadyTitle) {
      els.exportReadyTitle.textContent = mimeType === 'application/pdf' ? 'PDF 海報已產製完成' : '備份檔案已準備完成';
    }
    if (els.exportReadyFilename) {
      els.exportReadyFilename.textContent = filename;
    }
    if (els.exportReadyHint) {
      els.exportReadyHint.textContent =
        customHint ||
        '在 iPad／手機 App 模式下，點擊下方「分享／儲存」即可透過系統選單儲存到「檔案」、AirPrint 列印或傳送至 LINE。';
    }

    const shareSupported = canShareFile(blob, filename, mimeType);
    if (els.btnExportReadyShare) {
      els.btnExportReadyShare.classList.toggle('hidden', !shareSupported);
    }
    if (els.exportReadyOverlay) {
      els.exportReadyOverlay.classList.remove('hidden');
    }
  }

  async function deliverExportedFile(blob, filename, mimeType, { forPrint = false } = {}) {
    const appleTouch = isAppleTouchDevice();
    const standalone = isStandaloneAppMode();

    // 在 iPad / iPhone（特別是主畫面 App 模式）優先走系統原生分享選單，避免 <a download> 失效或覆蓋頁面卡住
    if (appleTouch && (standalone || forPrint)) {
      if (canShareFile(blob, filename, mimeType)) {
        try {
          const file = new File([blob], filename, { type: mimeType });
          await navigator.share({ files: [file], title: filename });
          showToast(`已開啟系統分享選單：${filename}`);
          return;
        } catch (err) {
          if (err && err.name === 'AbortError') {
            return; // 使用者主動取消分享
          }
          // 若產製耗時超過 iOS 手勢有效時間（NotAllowedError），改跳出單鍵確認視窗重新取得手勢
        }
      }
      openExportReadyModal(
        blob,
        filename,
        mimeType,
        forPrint
          ? 'iPad 主畫面 App 模式請點下方「分享／AirPrint 列印」，於系統選單中選擇「列印」即可透過 AirPrint 印出海報。'
          : undefined
      );
      return;
    }

    triggerSafeBlobDownload(blob, filename);
    showToast(`已成功輸出檔案：${filename}`);
  }

  async function exportPdf(monthIndices, filename, { forPrint = false } = {}) {
    if (!window.html2canvas || !window.jspdf || !window.jspdf.jsPDF) {
      alert('PDF 產製模組尚未載入完成，請確認 libs 資料夾完整。');
      return;
    }

    closeDutyPopover();
    closeRowStylePopover();
    const sizeKey = els.paperSizeSelect.value || 'a4';
    const paper = PAPER_SIZES[sizeKey] || PAPER_SIZES.a4;
    const { jsPDF } = window.jspdf;
    const isMultiPage = monthIndices.length > 1;

    try {
      showExportOverlay(
        `正在產製 ${paper.label} 課表 PDF...`,
        !isMultiPage
          ? `正在繪製 ${currentRocYear}年${pad2(monthIndices[0] + 1)}月 課表海報`
          : `準備繪製 1 / ${monthIndices.length} 頁`
      );

      const doc = new jsPDF({
        orientation: 'portrait',
        unit: 'mm',
        format: [paper.widthMm, paper.heightMm],
        compress: true
      });

      for (let i = 0; i < monthIndices.length; i++) {
        const mIdx = monthIndices[i];
        if (isMultiPage) {
          els.exportSubText.textContent = `正在繪製 ${currentRocYear}年${pad2(mIdx + 1)}月（第 ${i + 1} / ${monthIndices.length} 頁）...`;
        }
        const canvas = await renderMonthToCanvas(mIdx, isMultiPage);
        const imgData = canvas.toDataURL('image/jpeg', isMultiPage ? 0.92 : 0.95);

        // 立刻釋放 Canvas 記憶體，避免 iPad 連續繪製 12 頁時記憶體不足閃退
        canvas.width = 0;
        canvas.height = 0;

        if (i > 0) {
          doc.addPage([paper.widthMm, paper.heightMm], 'portrait');
        }
        doc.addImage(imgData, 'JPEG', 0, 0, paper.widthMm, paper.heightMm, undefined, 'FAST');

        if (isMultiPage) {
          await new Promise(resolve => setTimeout(resolve, 16));
        }
      }

      const pdfBlob = doc.output('blob');
      hideExportOverlay();
      await deliverExportedFile(pdfBlob, filename, 'application/pdf', { forPrint });
    } catch (err) {
      console.error('匯出 PDF 失敗：', err);
      hideExportOverlay();
      alert('產製 PDF 時發生錯誤：' + (err.message || err));
    } finally {
      hideExportOverlay();
    }
  }

  // =========================================================
  // 向量海報列印（桌機/Safari 使用 window.print；iPad 主畫面 App 模式自動轉 PDF AirPrint 分享）
  // =========================================================
  let dynamicPrintStyleEl = null;

  function triggerPosterPrint() {
    closeDutyPopover();
    closeRowStylePopover();
    const sizeKey = els.paperSizeSelect.value || 'a4';
    const paper = PAPER_SIZES[sizeKey] || PAPER_SIZES.a4;

    if (isAppleTouchDevice() && isStandaloneAppMode()) {
      const filename = `鑫成通訊處_${currentRocYear}年${pad2(currentMonth + 1)}月_週會晨會課表_${paper.label}.pdf`;
      exportPdf([currentMonth], filename, { forPrint: true });
      return;
    }

    if (!dynamicPrintStyleEl) {
      dynamicPrintStyleEl = document.createElement('style');
      dynamicPrintStyleEl.id = 'dynamic-print-page-style';
      document.head.appendChild(dynamicPrintStyleEl);
    }
    dynamicPrintStyleEl.textContent = `@media print { @page { size: ${paper.cssPage}; margin: 0; } }`;

    document.body.classList.remove('print-size-a4', 'print-size-b4', 'print-size-a3');
    document.body.classList.add(`print-size-${sizeKey}`);

    els.printStage.innerHTML = '';
    const wrapper = document.createElement('div');
    wrapper.className = 'print-poster-wrapper';
    wrapper.appendChild(buildStaticPosterTable(currentMonth));
    els.printStage.appendChild(wrapper);

    const origTitle = document.title;
    document.title = `鑫成通訊處_${currentRocYear}年${pad2(currentMonth + 1)}月_週會晨會課表_${paper.label}`;

    const cleanup = () => {
      document.title = origTitle;
      window.removeEventListener('afterprint', cleanup);
    };
    window.addEventListener('afterprint', cleanup);

    setTimeout(() => {
      window.print();
    }, 60);
  }

  // =========================================================
  // 工具功能：批次填入值星、套用固定課程、備份還原、重設
  // =========================================================
  function handleApplyBatch() {
    const startDay = parseInt(els.batchStartDay.value, 10);
    const endDay = parseInt(els.batchEndDay.value, 10);
    const hostVal = els.batchHost.value.trim();
    const avVal = els.batchAv.value.trim();
    const skipHolidays = els.batchSkipHolidays.checked;
    const wedKeepHost = els.batchWedKeepHost.checked;

    if (!hostVal && !avVal) {
      showToast('請至少填寫「主持」或「視訊／音效」其中一項');
      return;
    }

    const from = Math.min(startDay, endDay);
    const to = Math.max(startDay, endDay);
    const monthData = state.months[currentMonth];
    let updatedCount = 0;

    monthData.rows.forEach(row => {
      if (row.day < from || row.day > to) return;
      if (skipHolidays && row.isYellow) return;

      let touched = false;
      if (hostVal) {
        const isWedWithExisting = row.dow === 3 && wedKeepHost && row.host.trim() !== '';
        if (!isWedWithExisting) {
          row.host = hostVal;
          touched = true;
        }
      }
      if (avVal) {
        row.av = avVal;
        touched = true;
      }
      if (touched) updatedCount++;
    });

    saveState();
    renderScheduleTable();
    updateCurrentMonthDot();
    showToast(`已批次更新 ${updatedCount} 天的排班資料`);
  }

  function handleApplyFixedCourses() {
    const monthData = state.months[currentMonth];
    let count = 0;
    monthData.rows.forEach(row => {
      if (row.isYellow) return;
      if (row.dow === 3) {
        if (!row.topic.trim()) { row.topic = '新高峰運作'; row.isAutoHoliday = false; }
        if (!row.speaker.trim()) row.speaker = '新高峰團隊';
        if (!row.host.trim()) row.host = '新高峰團隊';
        count++;
      } else if (row.dow === 5) {
        if (!row.topic.trim()) { row.topic = '各區PEP'; row.isAutoHoliday = false; }
        if (!row.speaker.trim()) row.speaker = '各區PEP';
        count++;
      }
    });
    saveState();
    renderScheduleTable();
    updateCurrentMonthDot();
    showToast(`已套用本月固定課程（共處理 ${count} 個週三／週五空白工作日）`);
  }

  function handleExportJson() {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json;charset=utf-8' });
    const filename = `鑫成通訊處_${currentRocYear}年課表備份.json`;
    deliverExportedFile(blob, filename, 'application/json');
  }

  function handleImportJson(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        if (!parsed || !Array.isArray(parsed.months) || parsed.months.length !== 12) {
          throw new Error('檔案格式不符，請選擇由本系統匯出的課表 JSON 備份檔。');
        }
        const importedYear = parseInt(parsed.rocYear, 10) || currentRocYear;
        currentRocYear = importedYear;
        localStorage.setItem(getStorageKey(currentRocYear), JSON.stringify(parsed));
        state = loadYearState(currentRocYear);
        renderCurrentMonth();
        showToast(`已成功還原 ${currentRocYear} 年全年課表資料！`);
      } catch (err) {
        alert('匯入失敗：' + (err.message || err));
      }
    };
    reader.readAsText(file, 'utf-8');
  }

  function handleResetMonth() {
    const monthStr = `${currentRocYear}年${pad2(currentMonth + 1)}月`;
    if (!confirm(`確定要重設「${monthStr}」的課表嗎？\n（將清空本月已輸入的課程、講師與值星資料，並恢復 ${currentRocYear} 年預設國定假日）`)) {
      return;
    }
    const adYear = getAdYear(currentRocYear);
    const bundle = getInitialHolidayBundle(adYear);
    state.months[currentMonth] = createDefaultMonthData(adYear, currentMonth, bundle.map);
    saveState();
    renderCurrentMonth();
    showToast(`已重設 ${monthStr} 課表`);
  }

  // =========================================================
  // 事件綁定與初始化
  // =========================================================
  function bindEvents() {
    if (els.yearSelect) {
      els.yearSelect.addEventListener('change', () => {
        switchYear(els.yearSelect.value);
      });
    }

    if (els.btnSyncHolidays) {
      els.btnSyncHolidays.addEventListener('click', () => {
        syncHolidaysForCurrentYear({ manual: true });
      });
    }

    els.inputDutyManagers.addEventListener('input', () => {
      state.months[currentMonth].dutyManagers = els.inputDutyManagers.value;
      renderDutyChipsAndHeader();
      saveState();
      updateCurrentMonthDot();
    });

    els.inputDutyOfficers.addEventListener('input', () => {
      state.months[currentMonth].dutyOfficers = els.inputDutyOfficers.value;
      renderDutyChipsAndHeader();
      saveState();
      updateCurrentMonthDot();
    });

    els.inputMeetingFlow.addEventListener('input', () => {
      state.months[currentMonth].meetingFlow = els.inputMeetingFlow.value;
      els.posterFlowCell.textContent = `晨會流程：${els.inputMeetingFlow.value}`;
      saveState();
    });

    // PDF 下載與列印
    els.btnExportMonthPdf.addEventListener('click', () => {
      const sizeKey = els.paperSizeSelect.value || 'a4';
      const paper = PAPER_SIZES[sizeKey] || PAPER_SIZES.a4;
      const filename = `鑫成通訊處_${currentRocYear}年${pad2(currentMonth + 1)}月_週會晨會課表_${paper.label}.pdf`;
      exportPdf([currentMonth], filename);
    });

    els.btnExportYearPdf.addEventListener('click', () => {
      const sizeKey = els.paperSizeSelect.value || 'a4';
      const paper = PAPER_SIZES[sizeKey] || PAPER_SIZES.a4;
      const filename = `鑫成通訊處_${currentRocYear}年全年_週會晨會課表_${paper.label}.pdf`;
      exportPdf([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], filename);
    });

    els.btnPrintPoster.addEventListener('click', triggerPosterPrint);

    // 批次填入值星
    els.btnToggleBatch.addEventListener('click', () => {
      const isHidden = els.batchPanel.classList.toggle('hidden');
      els.btnToggleBatch.classList.toggle('active', !isHidden);
    });
    els.btnCloseBatch.addEventListener('click', () => {
      els.batchPanel.classList.add('hidden');
      els.btnToggleBatch.classList.remove('active');
    });
    els.btnApplyBatch.addEventListener('click', handleApplyBatch);

    // 套用固定課程
    els.btnApplyFixed.addEventListener('click', handleApplyFixedCourses);

    // 純淨海報預覽切換
    els.btnTogglePreview.addEventListener('click', () => {
      const active = document.body.classList.toggle('preview-mode');
      els.btnTogglePreview.classList.toggle('active', active);
      els.btnTogglePreview.textContent = active ? '✏️ 返回編輯模式' : '👁️ 純淨海報預覽';
      if (active) {
        closeDutyPopover();
        closeRowStylePopover();
        if (document.activeElement && typeof document.activeElement.blur === 'function') {
          document.activeElement.blur();
        }
      }
    });

    // JSON 備份與還原
    els.btnExportJson.addEventListener('click', handleExportJson);
    els.btnImportJson.addEventListener('click', () => els.fileImportJson.click());
    els.fileImportJson.addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      handleImportJson(file);
      e.target.value = '';
    });

    // iPad / 手機匯出完成視窗按鈕事件
    if (els.btnExportReadyShare) {
      els.btnExportReadyShare.addEventListener('click', async () => {
        if (!pendingExportPayload) return;
        const { blob, filename, mimeType } = pendingExportPayload;
        try {
          const file = new File([blob], filename, { type: mimeType });
          await navigator.share({ files: [file], title: filename });
          closeExportReadyModal();
          showToast(`已分享／儲存：${filename}`);
        } catch (err) {
          if (err && err.name === 'AbortError') return;
          showToast('系統分享未支援此檔案，請改點「直接下載／另開預覽」');
        }
      });
    }

    if (els.btnExportReadyDownload) {
      els.btnExportReadyDownload.addEventListener('click', () => {
        if (!pendingExportPayload) return;
        const { blob, url, filename, mimeType } = pendingExportPayload;
        if (isAppleTouchDevice() && isStandaloneAppMode() && mimeType === 'application/pdf') {
          window.open(url, '_blank', 'noopener');
        } else {
          triggerSafeBlobDownload(blob, filename);
        }
        showToast(`已觸發下載／預覽：${filename}`);
      });
    }

    if (els.btnExportReadyClose) {
      els.btnExportReadyClose.addEventListener('click', closeExportReadyModal);
    }

    // 重設本月
    els.btnResetMonth.addEventListener('click', handleResetMonth);

    // 點擊頁面其他地方關閉浮動選單
    document.addEventListener('click', (e) => {
      if (!els.dutyPopover.classList.contains('hidden')) {
        const inPopover = els.dutyPopover.contains(e.target);
        const onInput = activePopoverTarget && activePopoverTarget.inputEl === e.target;
        if (!inPopover && !onInput) {
          closeDutyPopover();
        }
      }
      if (!els.rowStylePopover.classList.contains('hidden')) {
        const inRowPop = els.rowStylePopover.contains(e.target);
        const onDate = activeRowStyleTarget && activeRowStyleTarget.tdEl.contains(e.target);
        if (!inRowPop && !onDate) {
          closeRowStylePopover();
        }
      }
    });

    const repositionPopovers = () => {
      if (activePopoverTarget && !els.dutyPopover.classList.contains('hidden')) {
        positionFloatingPopover(els.dutyPopover, activePopoverTarget.inputEl);
      }
      if (activeRowStyleTarget && !els.rowStylePopover.classList.contains('hidden')) {
        positionFloatingPopover(els.rowStylePopover, activeRowStyleTarget.tdEl);
      }
    };

    window.addEventListener('scroll', repositionPopovers, true);
    window.addEventListener('resize', repositionPopovers);
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', repositionPopovers);
      window.visualViewport.addEventListener('scroll', repositionPopovers);
    }
  }

  function init() {
    state = loadYearState(currentRocYear);
    bindEvents();
    renderCurrentMonth();
    // 啟動時背景檢查當年度正式公告假日（116 年已有內建正式資料，若切至 117+ 年會自動連線檢查）
    syncHolidaysForCurrentYear({ manual: false });

    // 註冊離線 Service Worker，讓 iPad / 手機主畫面 App 無網路時也能正常開啟
    if (
      'serviceWorker' in navigator &&
      (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')
    ) {
      window.addEventListener('load', () => {
        navigator.serviceWorker.register('../sw.js', { scope: '../' }).catch(() => {});
      });
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
