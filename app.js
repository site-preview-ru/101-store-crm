(function () {
  "use strict";

  const STORAGE_KEY = "store101.crm.v1";
  const FIREBASE_CFG_KEY = "store101.firebase.v1";
  const FORCE_LOCAL_KEY = "store101.forceLocal";

  const FIRESTORE_RULES_SNIPPET =
    "rules_version = '2';\n" +
    "service cloud.firestore {\n" +
    "  match /databases/{database}/documents {\n" +
    "    match /workspaces/main/{document=**} {\n" +
    "      allow read, write: if request.auth != null;\n" +
    "    }\n" +
    "  }\n" +
    "}";

  const STATUSES = [
    { id: "todo", label: "К выдаче" },
    { id: "waiting", label: "Ждёт ключи" },
    { id: "issued", label: "Выдан / Подтв." },
    { id: "closed", label: "Закрыт" },
    { id: "refund", label: "Возврат" }
  ];

  const STATUS_MAP = Object.fromEntries(STATUSES.map(s => [s.id, s.label]));

  const DEFAULT_SETTINGS = {
    keyPriceCny: 5.90,
    emailPriceCny: 12.93,
    cnyPerUsdt: 6.38,
    cryptobotFeePct: 3,
    rubPerUsdt: 87,
    playerokFeePct: 20,
    accountNeedsKey: true,
    stockKeys: 0,
    stockEmails: 0,
    balanceCny: 0
  };

  const DEFAULT_TEMPLATES = [
    {
      id: "tpl-key-delivery",
      title: "Выдача ключа",
      body:
        "Привет, {nick}! Спасибо за покупку 🙌\n" +
        "Вот твой ключ и пошаговая инструкция по активации:\n" +
        "{guideLink}\n\n" +
        "Открой ссылку, там всё по шагам, займёт пару минут. Если что-то не получится, пиши сюда, помогу.\n" +
        "После активации, пожалуйста, подтверди заказ. Буду рад отзыву!"
    },
    {
      id: "tpl-google-maint",
      title: "Техработы Google",
      body:
        "{nick}, привет! Небольшая задержка с твоим заказом: у Google сейчас идут технические работы, и активация временно не проходит. Это не с нашей стороны, обычно такое длится от нескольких часов до суток.\n\n" +
        "Есть два варианта:\n" +
        "1) Подождать. Выдам сразу, как всё заработает, и напишу тебе.\n" +
        "2) Если ждать не хочется, оформлю возврат, деньги вернутся полностью.\n\n" +
        "Напиши, как тебе удобнее."
    },
    {
      id: "tpl-acc-warn",
      title: "После выдачи аккаунта",
      body:
        "Аккаунт выдан, данные выше 👆\n" +
        "Пара важных моментов, чтобы всё работало стабильно:\n" +
        "• Первые 3-5 дней не меняй пароль и не трогай 2FA. Google может посчитать это подозрительным и закрыть вход.\n" +
        "• Код для входа бери на 2fa.fun: вставляешь секретный ключ и получаешь актуальный код.\n" +
        "• Заходи лучше с одного устройства.\n\n" +
        "Через несколько дней можно спокойно менять пароль и настраивать всё под себя. Если будут вопросы, пиши."
    },
    {
      id: "tpl-qr-verify",
      title: "Verification Required / QR",
      body:
        "Если при входе вылезает Verification Required или просит отсканировать QR-код, это обычная проверка Google на новых аккаунтах.\n\n" +
        "Что сделать:\n" +
        "1) Включи VPN на телефоне (лучше США).\n" +
        "2) Отсканируй QR-код камерой телефона и подтверди вход.\n\n" +
        "Обычно после этого всё пускает. Если всё равно не пускает, напиши мне, заменю аккаунт, на это есть гарантия."
    },
    {
      id: "tpl-offer-key",
      title: "Активация на свой аккаунт",
      body:
        "{nick}, привет! Готовые аккаунты сейчас закончились, придётся немного подождать. Могу предложить вариант быстрее: активировать Google AI Pro + Antigravity прямо на твой аккаунт по ключу. Выдам ключ и инструкцию сразу, всё делается за пару минут, и подписка будет на твоём личном аккаунте. Разницу в цене верну.\n\n" +
        "Если хочешь именно готовый, тоже без проблем: выдам первым, как только будет поступление."
    }
  ];

  const SEED_RAW = [];

  const DEAL_UUID_RE = /\/deal\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;

  function extractDealId(url) {
    if (!url) return null;
    const m = String(url).match(DEAL_UUID_RE);
    return m ? m[1].toLowerCase() : null;
  }

  function makeSeedOrders(baseTime) {
    const now = typeof baseTime === "number" ? baseTime : Date.now();
    return SEED_RAW.map((row, idx) => {
      const dealId = extractDealId(row[3]);
      const ts = now - idx * 60000;
      return {
        id: "ord-" + dealId,
        dealId,
        url: row[3],
        nick: row[0],
        price: row[1],
        type: row[2],
        status: "todo",
        key: "",
        note: "",
        createdAt: ts,
        updatedAt: ts
      };
    });
  }

  const SEED_ORDERS = makeSeedOrders(1797000000000);

  // ---------- Pure Helpers & Parser ----------

  function normalizeSpaces(str) {
    return String(str || "").replace(/[\u00A0\u202F\u2009\u2007\u200A]+/g, " ");
  }

  function detectType(text, price) {
    const norm = normalizeSpaces(text);
    if (/ГОТОВЫЙ\s+АККАУНТ/i.test(norm)) return "account";
    if (typeof price === "number" && !Number.isNaN(price) && price >= 800) return "account";
    return "key";
  }

  const STATUS_PATTERNS = [
    { re: /Выполните\s+заказ/i, status: "todo" },
    { re: /Ожида\S*\s+подтвержд\S*|Подтвердите\s*\S*/i, status: "issued" },
    { re: /Заверш\S*|Выполнен\S*|Закрыт\S*/i, status: "closed" },
    { re: /Возврат\S*|Отмен\S*/i, status: "refund" }
  ];

  function detectStatusMatch(text) {
    const norm = normalizeSpaces(text);
    let best = null;
    for (const p of STATUS_PATTERNS) {
      const m = norm.match(p.re);
      if (m && (best === null || m.index < best.index)) {
        best = { status: p.status, index: m.index, text: m[0] };
      }
    }
    return best;
  }

  function parseCardText(rawText) {
    const norm = normalizeSpaces(rawText).trim();
    const priceMatch = norm.match(/^\s*([\d ]+)\s*₽/) || norm.match(/([\d ]+)\s*₽/);
    const price = priceMatch ? parseInt(priceMatch[1].replace(/\s+/g, ""), 10) : NaN;
    if (!Number.isFinite(price) || price <= 0) return null;

    const statusMatch = detectStatusMatch(norm);
    const status = statusMatch ? statusMatch.status : null;
    const beforeStatus = statusMatch ? norm.slice(0, statusMatch.index) : norm;

    const pipeIdx = beforeStatus.lastIndexOf("|");
    let seg = (pipeIdx >= 0 ? beforeStatus.slice(pipeIdx + 1) : beforeStatus).trim();

    seg = seg.replace(/^[А-ЯЁ\s!]+(?=\S)/, "").trim();
    if (/\s/.test(seg)) {
      const parts = seg.split(/\s+/).filter(Boolean);
      seg = parts[parts.length - 1] || "";
    }

    const nick = seg.trim();
    if (!nick) return null;

    return {
      nick,
      price,
      type: detectType(norm, price),
      status,
      raw: rawText
    };
  }

  function collectTextPieces(node) {
    const pieces = [];
    function walk(el) {
      for (let child = el.firstChild; child; child = child.nextSibling) {
        if (child.nodeType === 3) {
          const t = normalizeSpaces(child.nodeValue).trim();
          if (t) pieces.push(t);
        } else if (child.nodeType === 1) {
          walk(child);
        }
      }
    }
    walk(node);
    return pieces;
  }

  function parseHtml(html) {
    if (!html || typeof DOMParser === "undefined") return [];
    const doc = new DOMParser().parseFromString(html, "text/html");
    const anchors = doc.querySelectorAll('a[href*="/deal/"]');
    const out = [];
    const seen = new Set();

    for (const a of anchors) {
      const href = a.getAttribute("href") || "";
      const dealId = extractDealId(href);
      if (!dealId || seen.has(dealId)) continue;

      const fullText = normalizeSpaces(a.textContent || "").trim();
      const pieces = collectTextPieces(a);

      let price = NaN;
      for (const p of pieces) {
        const pm = p.match(/^\s*([\d ]+)\s*₽/);
        if (pm) {
          price = parseInt(pm[1].replace(/\s+/g, ""), 10);
          break;
        }
      }
      if (!Number.isFinite(price)) {
        const pm = fullText.match(/([\d ]+)\s*₽/);
        if (pm) price = parseInt(pm[1].replace(/\s+/g, ""), 10);
      }
      if (!Number.isFinite(price) || price <= 0) continue;

      let status = null;
      let statusIdx = -1;
      for (let i = 0; i < pieces.length; i++) {
        const sm = detectStatusMatch(pieces[i]);
        if (sm) {
          status = sm.status;
          statusIdx = i;
          break;
        }
      }

      let nick = "";
      if (statusIdx > 0) {
        const cand = pieces[statusIdx - 1].trim();
        if (cand && !/₽/.test(cand) && !/\|/.test(cand)) {
          nick = cand;
        }
      }

      if (!nick) {
        const fallback = parseCardText(fullText);
        if (fallback) {
          nick = fallback.nick;
          if (!status) status = fallback.status;
        }
      }

      if (!nick) continue;

      seen.add(dealId);
      out.push({
        dealId,
        url: "https://playerok.com/deal/" + dealId,
        nick,
        price,
        type: detectType(fullText, price),
        status,
        raw: fullText
      });
    }

    return out;
  }

  function parseMarkdown(text) {
    if (!text) return [];
    const re = /\[([^\]]+)\]\((https?:\/\/(?:www\.)?playerok\.com\/deal\/[^)\s]+)\)/gi;
    const out = [];
    const seen = new Set();
    let m;
    while ((m = re.exec(text)) !== null) {
      const label = m[1];
      const rawUrl = m[2];
      const dealId = extractDealId(rawUrl);
      if (dealId && seen.has(dealId)) continue;
      const card = parseCardText(label);
      if (!card) continue;
      if (dealId) seen.add(dealId);
      out.push({
        dealId,
        url: dealId ? "https://playerok.com/deal/" + dealId : rawUrl,
        nick: card.nick,
        price: card.price,
        type: card.type,
        status: card.status,
        raw: m[0]
      });
    }
    return out;
  }

  function parseQuickLinesDetailed(text) {
    const items = [];
    let unrecognized = 0;
    if (!text) return { items, unrecognized };

    const lines = String(text).split(/\r?\n/);
    for (const rawLine of lines) {
      const line = normalizeSpaces(rawLine).trim();
      if (!line) continue;
      if (line.includes("[")) continue;

      // Collapse spaced thousands before ₽ or space (e.g. "1 100 ₽" -> "1100₽")
      const prepped = line.replace(/\b(\d{1,3})\s(\d{3})(?=\s*₽|\s|$)/g, "$1$2");
      const tokens = prepped.split(/\s+/).filter(Boolean);

      let dealId = null;
      let url = null;
      let price = NaN;
      let explicitType = null;
      let nick = null;

      for (const tok of tokens) {
        if (tok === "|" || tok === "₽" || tok === "-" || tok === "—") continue;

        const uid = extractDealId(tok);
        if (uid) {
          dealId = uid;
          url = "https://playerok.com/deal/" + uid;
          continue;
        }

        if (/^(ключ|key|кл|cdk)$/i.test(tok)) {
          explicitType = "key";
          continue;
        }

        if (/^(акк|аккаунт|acc|account|готовый)$/i.test(tok)) {
          explicitType = "account";
          continue;
        }

        if (Number.isNaN(price) && /^\d+(?:[.,]\d+)?₽?$/.test(tok)) {
          const val = parseFloat(tok.replace("₽", "").replace(",", "."));
          if (Number.isFinite(val) && val > 0) {
            price = val;
            continue;
          }
        }

        if (!nick && !/^https?:\/\//i.test(tok)) {
          nick = tok;
        }
      }

      if (!nick || !Number.isFinite(price) || price <= 0) {
        unrecognized++;
        continue;
      }

      items.push({
        dealId,
        url,
        nick,
        price,
        type: explicitType || detectType(line, price),
        status: null,
        raw: rawLine
      });
    }

    return { items, unrecognized };
  }

  function parseQuickLines(text) {
    return parseQuickLinesDetailed(text).items;
  }

  function dedupeParsed(items) {
    const seen = new Set();
    const res = [];
    for (const it of items) {
      if (it.dealId) {
        const key = it.dealId.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
      }
      res.push(it);
    }
    return res;
  }

  function parseInputDetailed(input) {
    const html = input && input.html ? String(input.html) : "";
    const text = input && input.text ? String(input.text) : "";

    if (html && /\/deal\//i.test(html)) {
      const htmlItems = parseHtml(html);
      if (htmlItems.length > 0) {
        return { items: dedupeParsed(htmlItems), format: "HTML из буфера Playerok", unrecognized: 0 };
      }
    }

    const mdItems = parseMarkdown(text);
    const mdRe = /\[[^\]]+\]\(https?:\/\/(?:www\.)?playerok\.com\/deal\/[^)\s]+\)/gi;
    const remainder = text.replace(mdRe, "");
    const quick = parseQuickLinesDetailed(remainder);

    const combined = dedupeParsed([...mdItems, ...quick.items]);
    let format = "";
    if (mdItems.length && quick.items.length) format = "Markdown + быстрый ввод";
    else if (mdItems.length) format = "Markdown-ссылки Playerok";
    else if (quick.items.length) format = "Быстрый ввод";

    return { items: combined, format, unrecognized: quick.unrecognized };
  }

  function parseInput(input) {
    return parseInputDetailed(input).items;
  }

  function coarseGroup(status) {
    if (status === "todo" || status === "waiting") return "pending";
    return status;
  }

  function mergeImport(orders, parsed) {
    const byDeal = new Map();
    const nicks = new Set();
    for (const o of orders) {
      if (o.dealId) byDeal.set(o.dealId.toLowerCase(), o);
      if (o.nick) nicks.add(o.nick.toLowerCase());
    }

    const added = [];
    const updated = [];
    const unchanged = [];
    const possibleDupes = [];

    for (const item of parsed) {
      if (item.dealId && byDeal.has(item.dealId.toLowerCase())) {
        const existing = byDeal.get(item.dealId.toLowerCase());
        if (item.status && coarseGroup(item.status) !== coarseGroup(existing.status)) {
          updated.push({ order: existing, from: existing.status, to: item.status, item });
        } else {
          unchanged.push({ order: existing, item });
        }
      } else {
        const isDupe = !item.dealId && item.nick && nicks.has(item.nick.toLowerCase());
        added.push(item);
        if (isDupe) possibleDupes.push(item);
      }
    }

    return { added, updated, unchanged, possibleDupes };
  }

  // ---------- Calculations ----------

  function num(v, fallback) {
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
  }

  function calc(orders, settings) {
    const s = Object.assign({}, DEFAULT_SETTINGS, settings || {});
    const fee = Math.max(0, Math.min(100, num(s.playerokFeePct, 20))) / 100;
    const keyPriceCny = Math.max(0, num(s.keyPriceCny, 5.90));
    const emailPriceCny = Math.max(0, num(s.emailPriceCny, 12.93));
    const cnyPerUsdt = Math.max(0.01, num(s.cnyPerUsdt, 6.38));
    const cbFee = Math.max(0, num(s.cryptobotFeePct, 3)) / 100;
    const rubPerUsdt = Math.max(0, num(s.rubPerUsdt, 87));
    const stockKeys = Math.max(0, num(s.stockKeys, 0));
    const stockEmails = Math.max(0, num(s.stockEmails, 0));
    const balanceCny = Math.max(0, num(s.balanceCny, 0));
    const accountNeedsKey = Boolean(s.accountNeedsKey);

    const netOf = price => price * (1 - fee);
    const costCnyOf = o => (o.type === "account" ? emailPriceCny + (accountNeedsKey ? keyPriceCny : 0) : keyPriceCny);
    const costRubOf = o => (costCnyOf(o) / cnyPerUsdt) * (1 + cbFee) * rubPerUsdt;

    let queueCount = 0;
    let queueKeys = 0;
    let queueAccounts = 0;

    let activeGross = 0;
    let activeNet = 0;
    let closedGross = 0;
    let closedNet = 0;

    let totalProfit = 0;
    let closedProfit = 0;
    let totalCostRub = 0;

    for (const o of orders) {
      const price = Math.max(0, num(o.price, 0));
      const net = netOf(price);
      const costR = costRubOf(o);

      if (o.status === "todo" || o.status === "waiting") {
        queueCount++;
        if (o.type === "account") queueAccounts++;
        else queueKeys++;
      }

      if (o.status === "todo" || o.status === "waiting" || o.status === "issued") {
        activeGross += price;
        activeNet += net;
      } else if (o.status === "closed") {
        closedGross += price;
        closedNet += net;
        closedProfit += net - costR;
      }

      if (o.status !== "refund") {
        totalCostRub += costR;
        totalProfit += net - costR;
      }
    }

    const keysNeeded = queueKeys + (accountNeedsKey ? queueAccounts : 0);
    const emailsNeeded = queueAccounts;
    const missingKeys = Math.max(0, keysNeeded - stockKeys);
    const missingEmails = Math.max(0, emailsNeeded - stockEmails);
    const needCny = missingKeys * keyPriceCny + missingEmails * emailPriceCny;
    const toBuyCny = Math.max(0, needCny - balanceCny);
    const usdtExchange = toBuyCny / cnyPerUsdt;
    const usdtCryptobot = usdtExchange * (1 + cbFee);
    const rubApprox = usdtCryptobot * rubPerUsdt;

    return {
      feePct: fee * 100,
      netOf,
      costCnyOf,
      costRubOf,
      queueCount,
      queueKeys,
      queueAccounts,
      activeGross,
      activeNet,
      closedGross,
      closedNet,
      totalGross: activeGross + closedGross,
      totalNet: activeNet + closedNet,
      totalCostRub,
      totalProfit,
      closedProfit,
      keysNeeded,
      emailsNeeded,
      missingKeys,
      missingEmails,
      needCny,
      toBuyCny,
      usdtExchange,
      usdtCryptobot,
      rubApprox
    };
  }

  // ---------- Firebase Config & Invite Helpers (Pure) ----------

  const FB_KEYS = ["apiKey", "authDomain", "projectId", "storageBucket", "messagingSenderId", "appId"];

  function parseFirebaseConfig(input) {
    if (!input) return null;
    const out = {};

    if (typeof input === "object") {
      for (const k of FB_KEYS) {
        if (typeof input[k] === "string" && input[k].trim()) {
          out[k] = input[k].trim();
        }
      }
    } else if (typeof input === "string") {
      const trimmed = input.trim();
      if (!trimmed) return null;
      let parsedObj = null;
      if (trimmed.startsWith("{")) {
        try {
          parsedObj = JSON.parse(trimmed);
        } catch (e) {
          parsedObj = null;
        }
      }
      if (parsedObj && typeof parsedObj === "object") {
        for (const k of FB_KEYS) {
          if (typeof parsedObj[k] === "string" && parsedObj[k].trim()) {
            out[k] = parsedObj[k].trim();
          }
        }
      } else {
        const re = /\b(apiKey|authDomain|projectId|storageBucket|messagingSenderId|appId)\s*["']?\s*:\s*["']([^"'\s]+)["']/g;
        let m;
        while ((m = re.exec(trimmed)) !== null) {
          out[m[1]] = m[2].trim();
        }
      }
    } else {
      return null;
    }

    if (!out.apiKey || out.apiKey.length < 10) return null;
    if (!out.projectId || !/^[a-z0-9-]+$/i.test(out.projectId)) return null;
    if (!out.authDomain) out.authDomain = out.projectId + ".firebaseapp.com";
    return out;
  }

  function encodeInvitePayload(cfg) {
    const clean = parseFirebaseConfig(cfg);
    if (!clean) return "";
    const bytes = new TextEncoder().encode(JSON.stringify(clean));
    let bin = "";
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  function decodeInvitePayload(token) {
    if (!token || typeof token !== "string") return null;
    try {
      let b64 = token.trim().replace(/-/g, "+").replace(/_/g, "/");
      while (b64.length % 4) b64 += "=";
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const json = new TextDecoder().decode(bytes);
      return parseFirebaseConfig(JSON.parse(json));
    } catch (e) {
      return null;
    }
  }

  // Expose pure API for tests
  window.CRM = {
    parseInput,
    parseInputDetailed,
    parseHtml,
    parseMarkdown,
    parseQuickLines,
    detectType,
    mergeImport,
    calc,
    parseFirebaseConfig,
    encodeInvitePayload,
    decodeInvitePayload,
    SEED_ORDERS,
    DEFAULT_SETTINGS,
    DEFAULT_TEMPLATES
  };

  // ---------- Formatting & DOM helpers ----------

  const fmtRubInt = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 });
  const fmtDec2 = new Intl.NumberFormat("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  function fmtRub(v) {
    return fmtRubInt.format(Math.round(v || 0)) + " ₽";
  }

  function fmtNum2(v) {
    return fmtDec2.format(v || 0);
  }

  function esc(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function isSafePlayerokUrl(url) {
    return typeof url === "string" && /^https:\/\/playerok\.com\/deal\/[0-9a-f-]+$/i.test(url);
  }

  function guideUrlFor(key) {
    const clean = String(key || "").trim();
    return "https://site-preview-ru.github.io/101-store/#" + (clean ? encodeURIComponent(clean) : "КЛЮЧ");
  }

  function renderTemplateText(body, order, overrideKey) {
    const k = (overrideKey !== undefined ? overrideKey : order.key || "").trim();
    const link = guideUrlFor(k);
    return String(body || "")
      .replace(/\{nick\}/g, order.nick || "")
      .replace(/\{key\}/g, k || "КЛЮЧ")
      .replace(/\{guideLink\}/g, link)
      .replace(/\{price\}/g, fmtRubInt.format(Math.round(order.price || 0)));
  }

  // ---------- UI App (only runs when #app exists) ----------

  if (!document.getElementById("app")) return;

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.orders)) {
          return {
            version: 1,
            orders: parsed.orders,
            settings: Object.assign({}, DEFAULT_SETTINGS, parsed.settings || {}),
            templates: Array.isArray(parsed.templates) && parsed.templates.length
              ? parsed.templates
              : DEFAULT_TEMPLATES.map(t => Object.assign({}, t))
          };
        }
      }
    } catch (e) {
      // fall through to seed
    }
    return {
      version: 1,
      orders: makeSeedOrders(),
      settings: Object.assign({}, DEFAULT_SETTINGS),
      templates: DEFAULT_TEMPLATES.map(t => Object.assign({}, t))
    };
  }

  let state = loadState();
  const ui = {
    tab: "orders",
    view: "table",
    search: "",
    statusFilter: "all",
    typeFilter: "all",
    selected: new Set(),
    lastImport: null,
    replyOrderId: null,
    replyDemoKey: undefined,
    replyTplId: null
  };

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {
      toast("Не удалось сохранить в localStorage");
    }
  }

  function toast(msg) {
    const host = document.getElementById("toasts");
    const el = document.createElement("div");
    el.className = "toast";
    el.textContent = msg;
    host.appendChild(el);
    setTimeout(() => {
      el.style.opacity = "0";
      el.style.transition = "opacity 0.2s";
      setTimeout(() => el.remove(), 220);
    }, 2400);
  }

  function getSortedOrders() {
    return [...state.orders].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  }

  function getFilteredOrders(ignoreStatus) {
    const q = ui.search.trim().toLowerCase();
    return getSortedOrders().filter(o => {
      if (q && !(o.nick || "").toLowerCase().includes(q) && !(o.note || "").toLowerCase().includes(q)) return false;
      if (!ignoreStatus && ui.statusFilter !== "all" && o.status !== ui.statusFilter) return false;
      if (ui.typeFilter !== "all" && o.type !== ui.typeFilter) return false;
      return true;
    });
  }

  // ---------- Render: KPIs ----------

  function renderKpis() {
    const c = calc(state.orders, state.settings);
    const kpisEl = document.getElementById("kpis");

    const missingParts = [];
    if (c.missingKeys > 0) missingParts.push(c.missingKeys + " ключ.");
    if (c.missingEmails > 0) missingParts.push(c.missingEmails + " почт");
    const missingLine = missingParts.length
      ? "Не хватает: " + missingParts.join(" · ")
      : "Склада хватает на всю очередь";

    kpisEl.innerHTML =
      '<div class="kpi">' +
        '<div class="kpi-head"><span class="kpi-label">Активных к выдаче</span></div>' +
        '<div class="kpi-val">' + c.queueCount + '</div>' +
        '<div class="kpi-sub">' + c.queueKeys + ' ключей · ' + c.queueAccounts + ' аккаунтов</div>' +
      '</div>' +

      '<div class="kpi">' +
        '<div class="kpi-head">' +
          '<span class="kpi-label">Выручка (акт. + закр.)</span>' +
          '<label class="kpi-fee">Комиссия <input id="kpiFeeInput" type="number" min="0" max="99" step="0.5" value="' + esc(state.settings.playerokFeePct) + '"> %</label>' +
        '</div>' +
        '<div class="kpi-val">' + fmtRub(c.totalNet) + '</div>' +
        '<div class="kpi-sub">до комиссии ' + fmtRub(c.totalGross) + ' · закрыто ' + fmtRub(c.closedNet) + '</div>' +
      '</div>' +

      '<div class="kpi">' +
        '<div class="kpi-head"><span class="kpi-label">Чистая прибыль</span></div>' +
        '<div class="kpi-val">' + fmtRub(c.totalProfit) + '</div>' +
        '<div class="kpi-sub">закрытые ' + fmtRub(c.closedProfit) + ' · себест. ' + fmtRub(c.totalCostRub) + '</div>' +
      '</div>' +

      '<div class="kpi">' +
        '<div class="kpi-head"><span class="kpi-label">Докупить под очередь</span></div>' +
        '<div class="kpi-val kpi-val-split"><span>' + fmtNum2(c.toBuyCny) + ' ¥</span><span class="kpi-val-sec">≈ ' + fmtNum2(c.usdtCryptobot) + ' USDT</span></div>' +
        '<div class="kpi-sub">' + esc(missingLine) + ' · ~' + fmtRub(c.rubApprox) + '</div>' +
      '</div>';

    const feeInp = document.getElementById("kpiFeeInput");
    if (feeInp) {
      feeInp.addEventListener("change", () => {
        const val = parseFloat(feeInp.value);
        if (Number.isFinite(val) && val >= 0 && val <= 99) {
          state.settings.playerokFeePct = val;
          saveState();
          cloudSaveMeta(0);
          renderAll();
        }
      });
    }
  }

  // ---------- Render: Toolbar Filters ----------

  function renderFilters() {
    const counts = { all: state.orders.length };
    for (const s of STATUSES) counts[s.id] = 0;
    for (const o of state.orders) {
      if (counts[o.status] !== undefined) counts[o.status]++;
    }

    const sf = document.getElementById("statusFilter");
    sf.innerHTML =
      '<button data-st="all" class="' + (ui.statusFilter === "all" ? "active" : "") + '">Все <span class="cnt">' + counts.all + '</span></button>' +
      STATUSES.map(s =>
        '<button data-st="' + s.id + '" class="' + (ui.statusFilter === s.id ? "active" : "") + '">' +
        esc(s.label) + ' <span class="cnt">' + counts[s.id] + '</span></button>'
      ).join("");

    const tf = document.getElementById("typeFilter");
    const types = [
      { id: "all", label: "Все типы" },
      { id: "key", label: "Ключ" },
      { id: "account", label: "Готовый аккаунт" }
    ];
    tf.innerHTML = types.map(t =>
      '<button data-tp="' + t.id + '" class="' + (ui.typeFilter === t.id ? "active" : "") + '">' + esc(t.label) + '</button>'
    ).join("");

    document.querySelectorAll("#viewToggle button").forEach(btn => {
      btn.classList.toggle("active", btn.dataset.view === ui.view);
    });
  }

  // ---------- Render: Bulk Bar ----------

  function renderBulkBar() {
    const bar = document.getElementById("bulkbar");
    const validIds = new Set(state.orders.map(o => o.id));
    for (const id of [...ui.selected]) {
      if (!validIds.has(id)) ui.selected.delete(id);
    }

    if (ui.view !== "table" || ui.selected.size === 0) {
      bar.hidden = true;
      return;
    }

    bar.hidden = false;
    bar.innerHTML =
      '<span class="bulk-count">Выбрано ' + ui.selected.size + '</span>' +
      '<span class="bulk-sep"></span>' +
      STATUSES.map(s => '<button class="btn btn-sm" data-bulk-st="' + s.id + '">' + esc(s.label) + '</button>').join("") +
      '<span class="bulk-sep"></span>' +
      '<button class="btn btn-sm btn-ghost" data-bulk-act="clear">Снять выбор</button>' +
      '<button class="btn btn-sm btn-danger" data-bulk-act="delete">Удалить</button>';
  }

  // ---------- Render: Table ----------

  function renderTable() {
    const body = document.getElementById("ordersBody");
    const rows = getFilteredOrders(false);
    const c = calc(state.orders, state.settings);

    const allFilteredSelected = rows.length > 0 && rows.every(o => ui.selected.has(o.id));

    if (!rows.length) {
      body.innerHTML = '<div class="table-wrap"><div class="empty-state">Заказов по текущим фильтрам нет</div></div>';
      return;
    }

    const tbodyHtml = rows.map((o, i) => {
      const checked = ui.selected.has(o.id);
      const net = c.netOf(o.price);
      const typeLabel = o.type === "account" ? "Готовый аккаунт" : "Ключ";
      const typeCls = o.type === "account" ? "pill-account" : "pill-key";
      const keyTrim = (o.key || "").trim();
      const dealBtn = isSafePlayerokUrl(o.url)
        ? '<a class="btn btn-sm" href="' + esc(o.url) + '" target="_blank" rel="noopener noreferrer">Сделка ↗</a>'
        : "";

      const opts = STATUSES.map(s =>
        '<option value="' + s.id + '"' + (o.status === s.id ? " selected" : "") + '>' + esc(s.label) + '</option>'
      ).join("");

      return (
        '<tr data-id="' + esc(o.id) + '" class="' + (checked ? "selected" : "") + '">' +
          '<td class="col-chk"><input type="checkbox" class="chk row-chk"' + (checked ? " checked" : "") + '></td>' +
          '<td class="col-idx">' + (i + 1) + '</td>' +
          '<td class="col-nick">' + esc(o.nick) + '</td>' +
          '<td class="col-type"><span class="pill ' + typeCls + '">' + typeLabel + '</span></td>' +
          '<td class="col-price">' + fmtRub(o.price) + '</td>' +
          '<td class="col-net">' + fmtRub(net) + '</td>' +
          '<td class="col-status"><select class="status-select st-' + esc(o.status) + '">' + opts + '</select></td>' +
          '<td class="col-key">' +
            '<div class="cell-key-wrap">' +
              '<input type="text" class="inline-input mono key-inp" value="' + esc(o.key || "") + '" placeholder="Код ключа">' +
              (keyTrim ? '<a class="guide-link" href="' + esc(guideUrlFor(keyTrim)) + '" target="_blank" rel="noopener noreferrer">гайд ↗</a>' : '') +
            '</div>' +
          '</td>' +
          '<td class="col-note"><input type="text" class="inline-input note-inp" value="' + esc(o.note || "") + '" placeholder="Заметка..."></td>' +
          '<td class="col-act">' +
            '<div class="act-group">' +
              dealBtn +
              '<button class="btn btn-sm btn-reply">Ответ</button>' +
              '<button class="btn btn-sm btn-ghost btn-danger btn-del" title="Удалить" aria-label="Удалить"><svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg></button>' +
            '</div>' +
          '</td>' +
        '</tr>'
      );
    }).join("");

    body.innerHTML =
      '<div class="table-wrap">' +
        '<table class="orders-table">' +
          '<thead><tr>' +
            '<th class="col-chk"><input type="checkbox" class="chk" id="chkAll"' + (allFilteredSelected ? " checked" : "") + '></th>' +
            '<th class="col-idx">№</th>' +
            '<th>Ник</th>' +
            '<th>Тип</th>' +
            '<th style="text-align:right">Цена</th>' +
            '<th style="text-align:right">Чистыми</th>' +
            '<th>Статус</th>' +
            '<th>Ключ / код</th>' +
            '<th>Заметка</th>' +
            '<th style="text-align:right">Действия</th>' +
          '</tr></thead>' +
          '<tbody>' + tbodyHtml + '</tbody>' +
        '</table>' +
      '</div>';
  }

  // ---------- Render: Kanban ----------

  function renderKanban() {
    const body = document.getElementById("ordersBody");
    const rows = getFilteredOrders(true);
    const byStatus = Object.fromEntries(STATUSES.map(s => [s.id, []]));
    for (const o of rows) {
      if (byStatus[o.status]) byStatus[o.status].push(o);
    }

    const colsHtml = STATUSES.map(s => {
      const list = byStatus[s.id];
      const sum = list.reduce((acc, o) => acc + (o.price || 0), 0);
      const cardsHtml = list.length
        ? list.map(o => {
            const typeLabel = o.type === "account" ? "Готовый аккаунт" : "Ключ";
            const typeCls = o.type === "account" ? "pill-account" : "pill-key";
            const keyTrim = (o.key || "").trim();
            const dealBtn = isSafePlayerokUrl(o.url)
              ? '<a class="btn btn-sm" href="' + esc(o.url) + '" target="_blank" rel="noopener noreferrer">Сделка ↗</a>'
              : "";
            return (
              '<article class="k-card" draggable="true" data-id="' + esc(o.id) + '">' +
                '<div class="k-card-top">' +
                  '<span class="k-nick" title="' + esc(o.nick) + '">' + esc(o.nick) + '</span>' +
                  '<span class="k-price">' + fmtRub(o.price) + '</span>' +
                '</div>' +
                '<div class="k-card-mid">' +
                  '<span class="pill ' + typeCls + '">' + typeLabel + '</span>' +
                  (keyTrim ? '<span class="k-key" title="' + esc(keyTrim) + '">' + esc(keyTrim) + '</span>' : '') +
                '</div>' +
                (o.note ? '<div class="k-note" title="' + esc(o.note) + '">' + esc(o.note) + '</div>' : '') +
                '<div class="k-card-foot">' +
                  dealBtn +
                  '<button class="btn btn-sm btn-reply">Ответ</button>' +
                '</div>' +
              '</article>'
            );
          }).join("")
        : '<div class="k-empty">Пусто</div>';

      return (
        '<div class="k-col" data-status="' + s.id + '">' +
          '<div class="k-col-head">' +
            '<div class="k-col-title"><span class="k-dot k-dot-' + s.id + '"></span>' + esc(s.label) + '</div>' +
            '<div class="k-col-meta">' + list.length + ' · ' + fmtRub(sum) + '</div>' +
          '</div>' +
          '<div class="k-list">' + cardsHtml + '</div>' +
        '</div>'
      );
    }).join("");

    body.innerHTML = '<div class="kanban">' + colsHtml + '</div>';
  }

  // ---------- Render: Stock & Calculator ----------

  function renderStock() {
    const el = document.getElementById("view-stock");
    const s = state.settings;
    const c = calc(state.orders, s);

    el.innerHTML =
      '<div class="stock-grid">' +
        '<div class="stock-left">' +
          '<div class="panel">' +
            '<h2 class="panel-title">Остатки на складе</h2>' +
            '<p class="panel-sub">Учитываются автоматически при расчёте закупа под текущую очередь</p>' +
            '<div class="fields-grid">' +
              '<div class="field"><label for="stKeys">Свободные ключи CDK (шт)</label><input id="stKeys" data-set="stockKeys" type="number" min="0" step="1" value="' + esc(s.stockKeys) + '"></div>' +
              '<div class="field"><label for="stEmails">Свободные US-почты (шт)</label><input id="stEmails" data-set="stockEmails" type="number" min="0" step="1" value="' + esc(s.stockEmails) + '"></div>' +
              '<div class="field"><label for="stBal">Текущий баланс (CNY)</label><input id="stBal" data-set="balanceCny" type="number" min="0" step="0.01" value="' + esc(s.balanceCny) + '"></div>' +
            '</div>' +
          '</div>' +

          '<div class="panel">' +
            '<h2 class="panel-title">Курсы и закупочные цены</h2>' +
            '<p class="panel-sub">Любое изменение сразу пересчитывает прибыль и сумму закупа</p>' +
            '<div class="fields-grid">' +
              '<div class="field"><label for="stKeyCny">1 ключ CDK (CNY)</label><input id="stKeyCny" data-set="keyPriceCny" type="number" min="0" step="0.01" value="' + esc(s.keyPriceCny) + '"></div>' +
              '<div class="field"><label for="stEmailCny">1 US-почта (CNY)</label><input id="stEmailCny" data-set="emailPriceCny" type="number" min="0" step="0.01" value="' + esc(s.emailPriceCny) + '"></div>' +
              '<div class="field"><label for="stCnyUsdt">Курс CNY / USDT</label><input id="stCnyUsdt" data-set="cnyPerUsdt" type="number" min="0.01" step="0.01" value="' + esc(s.cnyPerUsdt) + '"></div>' +
              '<div class="field"><label for="stCbFee">Комиссия CryptoBot (%)</label><input id="stCbFee" data-set="cryptobotFeePct" type="number" min="0" step="0.1" value="' + esc(s.cryptobotFeePct) + '"></div>' +
              '<div class="field"><label for="stRubUsdt">Курс ₽ / USDT</label><input id="stRubUsdt" data-set="rubPerUsdt" type="number" min="0" step="0.5" value="' + esc(s.rubPerUsdt) + '"></div>' +
              '<div class="field"><label for="stPlFee">Комиссия Playerok (%)</label><input id="stPlFee" data-set="playerokFeePct" type="number" min="0" max="99" step="0.5" value="' + esc(s.playerokFeePct) + '"></div>' +
            '</div>' +
            '<label class="checkbox-row">' +
              '<input type="checkbox" id="stAccKey"' + (s.accountNeedsKey ? " checked" : "") + '>' +
              '<span>Готовый аккаунт расходует 1 US-почту и 1 ключ CDK' +
                '<small>Сними галочку, если готовый аккаунт уже идёт с активированной подпиской и требует только почту.</small>' +
              '</span>' +
            '</label>' +
          '</div>' +
        '</div>' +

        '<div class="panel">' +
          '<h2 class="panel-title">Расчёт закупа под очередь</h2>' +
          '<p class="panel-sub">В очереди (К выдаче + Ждёт ключи): ' + c.queueCount + ' заказов (' + c.queueKeys + ' ключ., ' + c.queueAccounts + ' акк.)</p>' +
          '<div class="calc-rows" id="stockCalcRows"></div>' +
          '<div class="calc-highlight" id="stockCalcTotals"></div>' +
        '</div>' +
      '</div>';

    updateStockResults();
  }

  function updateStockResults() {
    const rowsEl = document.getElementById("stockCalcRows");
    const totEl = document.getElementById("stockCalcTotals");
    if (!rowsEl || !totEl) return;

    const s = state.settings;
    const c = calc(state.orders, s);

    rowsEl.innerHTML =
      '<div class="calc-row"><span class="k">Нужно ключей всего</span><span class="v">' + c.keysNeeded + ' шт (на складе ' + s.stockKeys + ')</span></div>' +
      '<div class="calc-row"><span class="k">Не хватает ключей</span><span class="v">' + c.missingKeys + ' шт · ' + fmtNum2(c.missingKeys * s.keyPriceCny) + ' ¥</span></div>' +
      '<div class="calc-row"><span class="k">Нужно US-почт всего</span><span class="v">' + c.emailsNeeded + ' шт (на складе ' + s.stockEmails + ')</span></div>' +
      '<div class="calc-row"><span class="k">Не хватает US-почт</span><span class="v">' + c.missingEmails + ' шт · ' + fmtNum2(c.missingEmails * s.emailPriceCny) + ' ¥</span></div>' +
      '<div class="calc-row"><span class="k">Итого потребность в CNY</span><span class="v">' + fmtNum2(c.needCny) + ' ¥</span></div>' +
      '<div class="calc-row"><span class="k">Минус текущий баланс CNY</span><span class="v">-' + fmtNum2(Math.min(c.needCny, s.balanceCny)) + ' ¥</span></div>' +
      '<div class="calc-row"><span class="k">К докупке в CNY</span><span class="v">' + fmtNum2(c.toBuyCny) + ' ¥</span></div>';

    totEl.innerHTML =
      '<div>' +
        '<div class="calc-big-label">USDT в обменнике</div>' +
        '<div class="calc-big-val">' + fmtNum2(c.usdtExchange) + ' USDT</div>' +
        '<div class="calc-big-sub">по курсу ' + fmtNum2(s.cnyPerUsdt) + ' CNY/USDT</div>' +
      '</div>' +
      '<div>' +
        '<div class="calc-big-label">USDT в CryptoBot (+' + s.cryptobotFeePct + '%)</div>' +
        '<div class="calc-big-val">' + fmtNum2(c.usdtCryptobot) + ' USDT</div>' +
        '<div class="calc-big-sub">≈ ' + fmtRub(c.rubApprox) + ' по ' + s.rubPerUsdt + ' ₽/USDT</div>' +
      '</div>';
  }

  // ---------- Render: Templates Tab ----------

  function renderTemplates() {
    const el = document.getElementById("view-templates");
    const cardsHtml = state.templates.map(t =>
      '<div class="tpl-card" data-tid="' + esc(t.id) + '">' +
        '<div class="tpl-card-head">' +
          '<input type="text" class="tpl-title-input" value="' + esc(t.title) + '" placeholder="Название шаблона">' +
          '<button class="btn btn-sm btn-ghost btn-danger tpl-del" title="Удалить шаблон"><svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg></button>' +
        '</div>' +
        '<textarea class="tpl-body-input" spellcheck="false">' + esc(t.body) + '</textarea>' +
      '</div>'
    ).join("");

    el.innerHTML =
      '<div class="tpl-head">' +
        '<div>' +
          '<h2>Шаблоны ответов покупателям</h2>' +
          '<div class="vars-hint" style="margin-top:6px">Переменные: ' +
            '<span class="var-chip">{nick}</span>' +
            '<span class="var-chip">{key}</span>' +
            '<span class="var-chip">{guideLink}</span>' +
            '<span class="var-chip">{price}</span>' +
          '</div>' +
        '</div>' +
        '<div style="display:flex;gap:8px">' +
          '<button class="btn" id="btnRestoreTpls">Восстановить стандартные</button>' +
          '<button class="btn btn-primary" id="btnAddTpl">+ Добавить шаблон</button>' +
        '</div>' +
      '</div>' +
      '<div class="tpl-cards">' + cardsHtml + '</div>';
  }

  // ---------- Render All ----------

  function renderAll() {
    document.querySelectorAll("#tabs .tab").forEach(btn => {
      btn.classList.toggle("active", btn.dataset.tab === ui.tab);
    });
    document.getElementById("view-orders").hidden = ui.tab !== "orders";
    document.getElementById("view-stock").hidden = ui.tab !== "stock";
    document.getElementById("view-templates").hidden = ui.tab !== "templates";

    renderKpis();

    if (ui.tab === "orders") {
      renderFilters();
      renderBulkBar();
      if (ui.view === "kanban") renderKanban();
      else renderTable();
    } else if (ui.tab === "stock") {
      renderStock();
    } else if (ui.tab === "templates") {
      renderTemplates();
    }
  }

  // ---------- Import Modal ----------

  function openImportModal(prefill) {
    const modal = document.getElementById("modalImport");
    const ta = document.getElementById("importText");
    const prev = document.getElementById("importPreview");
    const fmt = document.getElementById("importFormat");
    const applyBtn = document.getElementById("btnApplyImport");

    ui.lastImport = null;
    ta.value = prefill || "";
    prev.innerHTML = "";
    fmt.textContent = "";
    applyBtn.disabled = true;
    modal.hidden = false;

    if (prefill) {
      runImportParse({ html: "", text: prefill });
    } else {
      setTimeout(() => ta.focus(), 20);
    }
  }

  function runImportParse(payload) {
    const res = parseInputDetailed(payload);
    const merged = mergeImport(state.orders, res.items);
    ui.lastImport = { res, merged };

    const fmtEl = document.getElementById("importFormat");
    const prevEl = document.getElementById("importPreview");
    const applyBtn = document.getElementById("btnApplyImport");

    const parts = [];
    if (res.format) parts.push("Формат: " + res.format);
    if (res.unrecognized > 0) parts.push("не распознано: " + res.unrecognized + " строк");
    fmtEl.textContent = parts.join(" · ");

    if (!res.items.length) {
      prevEl.innerHTML = '<div class="empty-state" style="padding:20px">Заказы не найдены. Проверь формат или вставь скопированную страницу Playerok.</div>';
      applyBtn.disabled = true;
      return;
    }

    const dupSet = new Set(merged.possibleDupes);
    const rows = [];

    for (const item of merged.added) {
      rows.push({
        nick: item.nick,
        type: item.type,
        price: item.price,
        status: item.status ? STATUS_MAP[item.status] : "К выдаче",
        badge: dupSet.has(item)
          ? '<span class="badge badge-dupe">возможный дубль</span>'
          : '<span class="badge badge-new">новый</span>'
      });
    }
    for (const u of merged.updated) {
      rows.push({
        nick: u.order.nick,
        type: u.order.type,
        price: u.order.price,
        status: STATUS_MAP[u.from] + " → " + STATUS_MAP[u.to],
        badge: '<span class="badge badge-upd">обновлён</span>'
      });
    }
    for (const s of merged.unchanged) {
      rows.push({
        nick: s.order.nick,
        type: s.order.type,
        price: s.order.price,
        status: STATUS_MAP[s.order.status],
        badge: '<span class="badge badge-same">без изм.</span>'
      });
    }

    prevEl.innerHTML =
      '<div class="preview-head">' +
        '<span>Найдено ' + res.items.length + ': новых ' + merged.added.length + ', обновлено ' + merged.updated.length + ', без изменений ' + merged.unchanged.length + '</span>' +
      '</div>' +
      '<div class="preview-table-wrap">' +
        '<table class="preview-table">' +
          '<thead><tr><th>Ник</th><th>Тип</th><th style="text-align:right">Цена</th><th>Статус</th><th>Действие</th></tr></thead>' +
          '<tbody>' +
            rows.map(r =>
              '<tr>' +
                '<td>' + esc(r.nick) + '</td>' +
                '<td><span class="pill ' + (r.type === "account" ? "pill-account" : "pill-key") + '">' + (r.type === "account" ? "Готовый аккаунт" : "Ключ") + '</span></td>' +
                '<td class="num" style="text-align:right">' + fmtRub(r.price) + '</td>' +
                '<td>' + esc(r.status) + '</td>' +
                '<td>' + r.badge + '</td>' +
              '</tr>'
            ).join("") +
          '</tbody>' +
        '</table>' +
      '</div>';

    applyBtn.disabled = merged.added.length === 0 && merged.updated.length === 0;
  }

  function applyImport() {
    if (!ui.lastImport) return;
    const { merged } = ui.lastImport;
    const now = Date.now();
    const changed = [];

    merged.added.forEach((item, idx) => {
      const ts = now + (merged.added.length - idx) * 1000;
      const newOrd = {
        id: item.dealId ? "ord-" + item.dealId : "ord-" + now + "-" + Math.random().toString(36).slice(2, 7),
        dealId: item.dealId || null,
        url: item.url || null,
        nick: item.nick,
        price: item.price,
        type: item.type,
        status: item.status || "todo",
        key: "",
        note: "",
        createdAt: ts,
        updatedAt: ts
      };
      state.orders.unshift(newOrd);
      changed.push(newOrd);
    });

    for (const u of merged.updated) {
      u.order.status = u.to;
      u.order.updatedAt = now;
      changed.push(u.order);
    }

    saveState();
    cloudUpsertOrdersBatch(changed);
    closeModals();
    renderAll();
    toast("Импорт применён: +" + merged.added.length + ", обновлено " + merged.updated.length);
  }

  // ---------- Reply Modal ----------

  function openReplyModal(orderId, demoKey) {
    const order = state.orders.find(o => o.id === orderId);
    if (!order) return;

    ui.replyOrderId = orderId;
    ui.replyDemoKey = demoKey;

    let defaultTpl = state.templates[0];
    if (order.type === "account") {
      defaultTpl = state.templates.find(t => t.id === "tpl-acc-warn" || /аккаунт/i.test(t.title)) || defaultTpl;
    } else if (order.status === "todo") {
      defaultTpl = state.templates.find(t => t.id === "tpl-key-delivery" || /ключ/i.test(t.title)) || defaultTpl;
    }
    ui.replyTplId = defaultTpl ? defaultTpl.id : null;

    document.getElementById("replySub").textContent =
      order.nick + " · " + (order.type === "account" ? "Готовый аккаунт" : "Ключ") + " · " + fmtRub(order.price);

    const dealLink = document.getElementById("replyDeal");
    if (isSafePlayerokUrl(order.url)) {
      dealLink.href = order.url;
      dealLink.hidden = false;
    } else {
      dealLink.hidden = true;
    }

    renderReplyContent();
    document.getElementById("modalReply").hidden = false;
  }

  function renderReplyContent() {
    const order = state.orders.find(o => o.id === ui.replyOrderId);
    if (!order) return;

    const listEl = document.getElementById("replyTplList");
    listEl.innerHTML = state.templates.map(t =>
      '<button class="tpl-btn' + (t.id === ui.replyTplId ? " active" : "") + '" data-tid="' + esc(t.id) + '">' + esc(t.title) + '</button>'
    ).join("");

    const tpl = state.templates.find(t => t.id === ui.replyTplId) || state.templates[0];
    const effectiveKey = ui.replyDemoKey !== undefined ? ui.replyDemoKey : (order.key || "");
    const needsKey = tpl && (/\{key\}|\{guideLink\}/.test(tpl.body));
    document.getElementById("replyWarn").hidden = !(needsKey && !effectiveKey.trim());
    document.getElementById("replyText").value = tpl ? renderTemplateText(tpl.body, order, effectiveKey) : "";
  }

  function closeModals() {
    document.getElementById("modalImport").hidden = true;
    document.getElementById("modalReply").hidden = true;
    document.getElementById("modalCloud").hidden = true;
    ui.replyDemoKey = undefined;
  }

  async function copyText(str, msg) {
    const notice = msg || "Скопировано в буфер";
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(str);
        toast(notice);
        return;
      }
    } catch (e) {
      // fallback below
    }
    const tmp = document.createElement("textarea");
    tmp.value = str;
    tmp.style.position = "fixed";
    tmp.style.opacity = "0";
    document.body.appendChild(tmp);
    tmp.focus();
    tmp.select();
    try { document.execCommand("copy"); } catch (e) {}
    tmp.remove();
    toast(notice);
  }

  // ---------- Event Wiring ----------

  document.getElementById("tabs").addEventListener("click", e => {
    const btn = e.target.closest(".tab");
    if (!btn) return;
    ui.tab = btn.dataset.tab;
    renderAll();
  });

  document.getElementById("btnImport").addEventListener("click", () => openImportModal(""));
  document.getElementById("btnAddOrder").addEventListener("click", () => openImportModal(""));

  document.getElementById("btnExport").addEventListener("click", () => {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const d = new Date();
    const stamp = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
    a.href = url;
    a.download = "101-store-crm-" + stamp + ".json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast("Бэкап JSON скачан");
  });

  const fileInput = document.getElementById("fileJson");
  document.getElementById("btnImportJson").addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", () => {
    const file = fileInput.files && fileInput.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || ""));
        if (!parsed || !Array.isArray(parsed.orders)) {
          toast("Неверный формат JSON");
          return;
        }
        if (!confirm("Загрузить " + parsed.orders.length + " заказов из файла? Текущие данные будут заменены.")) return;
        state = {
          version: 1,
          orders: parsed.orders,
          settings: Object.assign({}, DEFAULT_SETTINGS, parsed.settings || {}),
          templates: Array.isArray(parsed.templates) && parsed.templates.length
            ? parsed.templates
            : DEFAULT_TEMPLATES.map(t => Object.assign({}, t))
        };
        ui.selected.clear();
        saveState();
        cloudReplaceAll(state.orders, state.settings, state.templates);
        renderAll();
        toast("Импортировано из JSON: " + state.orders.length + " заказов");
      } catch (err) {
        toast("Ошибка чтения JSON");
      } finally {
        fileInput.value = "";
      }
    };
    reader.readAsText(file);
  });

  const menuMore = document.getElementById("menuMore");
  document.getElementById("btnMore").addEventListener("click", e => {
    e.stopPropagation();
    menuMore.hidden = !menuMore.hidden;
  });
  document.addEventListener("click", () => { menuMore.hidden = true; });

  const btnResetEl = document.getElementById("btnReset");
  if (btnResetEl) {
    btnResetEl.addEventListener("click", () => {
      menuMore.hidden = true;
      if (!confirm("Сбросить список заказов?")) return;
      state.orders = makeSeedOrders();
      ui.selected.clear();
      saveState();
      cloudReplaceAll(state.orders, state.settings, state.templates);
      renderAll();
      toast("Список заказов сброшен");
    });
  }

  document.getElementById("btnClearAll").addEventListener("click", () => {
    menuMore.hidden = true;
    if (!confirm("Удалить все заказы из панели? Советуем сначала сделать Экспорт JSON.")) return;
    state.orders = [];
    ui.selected.clear();
    saveState();
    cloudReplaceAll(state.orders, state.settings, state.templates);
    renderAll();
    toast("Все заказы удалены");
  });

  document.getElementById("search").addEventListener("input", e => {
    ui.search = e.target.value;
    renderBulkBar();
    if (ui.view === "kanban") renderKanban();
    else renderTable();
  });

  document.getElementById("statusFilter").addEventListener("click", e => {
    const btn = e.target.closest("button[data-st]");
    if (!btn) return;
    ui.statusFilter = btn.dataset.st;
    renderFilters();
    renderBulkBar();
    if (ui.view === "kanban") renderKanban();
    else renderTable();
  });

  document.getElementById("typeFilter").addEventListener("click", e => {
    const btn = e.target.closest("button[data-tp]");
    if (!btn) return;
    ui.typeFilter = btn.dataset.tp;
    renderFilters();
    renderBulkBar();
    if (ui.view === "kanban") renderKanban();
    else renderTable();
  });

  document.getElementById("viewToggle").addEventListener("click", e => {
    const btn = e.target.closest("button[data-view]");
    if (!btn) return;
    ui.view = btn.dataset.view;
    renderAll();
  });

  document.getElementById("bulkbar").addEventListener("click", e => {
    const stBtn = e.target.closest("button[data-bulk-st]");
    if (stBtn) {
      const nextSt = stBtn.dataset.bulkSt;
      const now = Date.now();
      const changed = [];
      for (const o of state.orders) {
        if (ui.selected.has(o.id)) {
          o.status = nextSt;
          o.updatedAt = now;
          changed.push(o);
        }
      }
      saveState();
      cloudUpsertOrdersBatch(changed);
      renderAll();
      toast("Статус обновлён у " + changed.length + " заказов → " + STATUS_MAP[nextSt]);
      return;
    }
    const actBtn = e.target.closest("button[data-bulk-act]");
    if (!actBtn) return;
    if (actBtn.dataset.bulkAct === "clear") {
      ui.selected.clear();
      renderBulkBar();
      renderTable();
    } else if (actBtn.dataset.bulkAct === "delete") {
      if (!confirm("Удалить выбранные заказы (" + ui.selected.size + " шт)?")) return;
      const deletedIds = [...ui.selected];
      state.orders = state.orders.filter(o => !ui.selected.has(o.id));
      ui.selected.clear();
      saveState();
      cloudDeleteOrders(deletedIds);
      renderAll();
      toast("Выбранные заказы удалены");
    }
  });

  // Table & Kanban delegation
  const ordersBody = document.getElementById("ordersBody");

  ordersBody.addEventListener("change", e => {
    if (e.target.id === "chkAll") {
      const rows = getFilteredOrders(false);
      if (e.target.checked) rows.forEach(o => ui.selected.add(o.id));
      else rows.forEach(o => ui.selected.delete(o.id));
      renderBulkBar();
      renderTable();
      return;
    }

    const row = e.target.closest("tr[data-id]");
    if (!row) return;
    const id = row.dataset.id;
    const order = state.orders.find(o => o.id === id);
    if (!order) return;

    if (e.target.classList.contains("row-chk")) {
      if (e.target.checked) ui.selected.add(id);
      else ui.selected.delete(id);
      row.classList.toggle("selected", e.target.checked);
      renderBulkBar();
      return;
    }

    if (e.target.classList.contains("status-select")) {
      order.status = e.target.value;
      order.updatedAt = Date.now();
      saveState();
      cloudUpsertOrder(order, 0);
      renderAll();
      return;
    }
  });

  ordersBody.addEventListener("input", e => {
    const row = e.target.closest("tr[data-id]");
    if (!row) return;
    const order = state.orders.find(o => o.id === row.dataset.id);
    if (!order) return;

    if (e.target.classList.contains("key-inp")) {
      order.key = e.target.value;
      order.updatedAt = Date.now();
      saveState();
      cloudUpsertOrder(order, 350);
      const wrap = e.target.closest(".cell-key-wrap");
      let link = wrap.querySelector(".guide-link");
      const trimmed = order.key.trim();
      if (trimmed) {
        if (!link) {
          link = document.createElement("a");
          link.className = "guide-link";
          link.target = "_blank";
          link.rel = "noopener noreferrer";
          link.textContent = "гайд ↗";
          wrap.appendChild(link);
        }
        link.href = guideUrlFor(trimmed);
      } else if (link) {
        link.remove();
      }
    } else if (e.target.classList.contains("note-inp")) {
      order.note = e.target.value;
      order.updatedAt = Date.now();
      saveState();
      cloudUpsertOrder(order, 350);
    }
  });

  ordersBody.addEventListener("click", e => {
    const holder = e.target.closest("[data-id]");
    if (!holder) return;
    const id = holder.dataset.id;

    if (e.target.closest(".btn-reply")) {
      openReplyModal(id);
      return;
    }
    if (e.target.closest(".btn-del")) {
      const order = state.orders.find(o => o.id === id);
      if (!order) return;
      if (!confirm("Удалить заказ " + order.nick + "?")) return;
      state.orders = state.orders.filter(o => o.id !== id);
      ui.selected.delete(id);
      saveState();
      cloudDeleteOrders([id]);
      renderAll();
      toast("Заказ удалён");
    }
  });

  // Kanban HTML5 Drag & Drop
  let draggedId = null;
  ordersBody.addEventListener("dragstart", e => {
    const card = e.target.closest(".k-card");
    if (!card) return;
    draggedId = card.dataset.id;
    card.classList.add("dragging");
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", draggedId);
  });

  ordersBody.addEventListener("dragend", e => {
    const card = e.target.closest(".k-card");
    if (card) card.classList.remove("dragging");
    ordersBody.querySelectorAll(".k-col.drag-over").forEach(c => c.classList.remove("drag-over"));
    draggedId = null;
  });

  ordersBody.addEventListener("dragover", e => {
    const col = e.target.closest(".k-col");
    if (!col) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    ordersBody.querySelectorAll(".k-col.drag-over").forEach(c => {
      if (c !== col) c.classList.remove("drag-over");
    });
    col.classList.add("drag-over");
  });

  ordersBody.addEventListener("dragleave", e => {
    const col = e.target.closest(".k-col");
    if (col && !col.contains(e.relatedTarget)) {
      col.classList.remove("drag-over");
    }
  });

  ordersBody.addEventListener("drop", e => {
    const col = e.target.closest(".k-col");
    if (!col) return;
    e.preventDefault();
    col.classList.remove("drag-over");
    const id = e.dataTransfer.getData("text/plain") || draggedId;
    const nextStatus = col.dataset.status;
    const order = state.orders.find(o => o.id === id);
    if (!order || !nextStatus || order.status === nextStatus) return;
    order.status = nextStatus;
    order.updatedAt = Date.now();
    saveState();
    cloudUpsertOrder(order, 0);
    renderAll();
    toast(order.nick + " → " + STATUS_MAP[nextStatus]);
  });

  // Stock view inputs
  document.getElementById("view-stock").addEventListener("input", e => {
    const key = e.target.dataset.set;
    if (key) {
      const val = parseFloat(e.target.value);
      state.settings[key] = Number.isFinite(val) ? val : 0;
      saveState();
      cloudSaveMeta(350);
      renderKpis();
      updateStockResults();
    }
  });

  document.getElementById("view-stock").addEventListener("change", e => {
    if (e.target.id === "stAccKey") {
      state.settings.accountNeedsKey = e.target.checked;
      saveState();
      cloudSaveMeta(0);
      renderKpis();
      updateStockResults();
    }
  });

  // Templates view events
  document.getElementById("view-templates").addEventListener("input", e => {
    const card = e.target.closest(".tpl-card");
    if (!card) return;
    const tpl = state.templates.find(t => t.id === card.dataset.tid);
    if (!tpl) return;
    if (e.target.classList.contains("tpl-title-input")) tpl.title = e.target.value;
    if (e.target.classList.contains("tpl-body-input")) tpl.body = e.target.value;
    saveState();
    cloudSaveMeta(350);
  });

  document.getElementById("view-templates").addEventListener("click", e => {
    if (e.target.id === "btnAddTpl") {
      state.templates.push({
        id: "tpl-" + Date.now(),
        title: "Новый шаблон",
        body: "{nick}, привет!"
      });
      saveState();
      cloudSaveMeta(0);
      renderTemplates();
      return;
    }
    if (e.target.id === "btnRestoreTpls") {
      if (!confirm("Восстановить 5 стандартных шаблонов? Свои правки будут сброшены.")) return;
      state.templates = DEFAULT_TEMPLATES.map(t => Object.assign({}, t));
      saveState();
      cloudSaveMeta(0);
      renderTemplates();
      toast("Стандартные шаблоны восстановлены");
      return;
    }
    const del = e.target.closest(".tpl-del");
    if (del) {
      const card = del.closest(".tpl-card");
      if (!card) return;
      if (state.templates.length <= 1) {
        toast("Должен остаться хотя бы один шаблон");
        return;
      }
      state.templates = state.templates.filter(t => t.id !== card.dataset.tid);
      saveState();
      cloudSaveMeta(0);
      renderTemplates();
    }
  });

  // Import modal paste & buttons
  const importTa = document.getElementById("importText");
  importTa.addEventListener("paste", e => {
    const cd = e.clipboardData;
    if (!cd) return;
    const html = cd.getData("text/html") || "";
    const text = cd.getData("text/plain") || "";
    e.preventDefault();
    importTa.value = text;
    runImportParse({ html, text });
  });

  document.getElementById("btnParse").addEventListener("click", () => {
    runImportParse({ html: "", text: importTa.value });
  });

  document.getElementById("btnApplyImport").addEventListener("click", applyImport);

  // Reply modal events
  document.getElementById("replyTplList").addEventListener("click", e => {
    const btn = e.target.closest(".tpl-btn");
    if (!btn) return;
    ui.replyTplId = btn.dataset.tid;
    renderReplyContent();
  });

  document.getElementById("btnCopyReply").addEventListener("click", () => {
    copyText(document.getElementById("replyText").value);
  });

  // Modal close handlers
  document.querySelectorAll(".modal").forEach(m => {
    m.addEventListener("click", e => {
      if (e.target === m || e.target.closest("[data-close]")) closeModals();
    });
  });

  document.addEventListener("keydown", e => {
    if (e.key === "Escape") closeModals();
  });

  // ---------- Cloud Sync Engine (Firebase Auth + Firestore) ----------

  const cloud = {
    cfg: null,
    fromFile: false,
    sdkPromise: null,
    appSeq: 0,
    app: null,
    auth: null,
    db: null,
    user: null,
    unsubAuth: null,
    unsubOrders: null,
    unsubMeta: null,
    knownOrderIds: new Set(),
    pendingOrders: new Map(),
    pendingMetaTimer: null,
    status: "local",
    demoLogin: false
  };

  function getActiveFirebaseConfig() {
    try {
      if (localStorage.getItem(FORCE_LOCAL_KEY) === "1") {
        cloud.fromFile = false;
        return null;
      }
    } catch (e) {}
    const fileCfg = parseFirebaseConfig(window.FIREBASE_CONFIG);
    if (fileCfg) {
      cloud.fromFile = true;
      return fileCfg;
    }
    cloud.fromFile = false;
    try {
      const raw = localStorage.getItem(FIREBASE_CFG_KEY);
      if (raw) return parseFirebaseConfig(raw);
    } catch (e) {}
    return null;
  }

  function consumeInviteHashIfPresent() {
    const rawHash = location.hash.replace(/^#/, "");
    if (!rawHash) return;
    const params = new URLSearchParams(rawHash);
    const fbToken = params.get("fb");
    if (!fbToken) return;
    const decoded = decodeInvitePayload(fbToken);
    if (decoded) {
      try {
        localStorage.setItem(FIREBASE_CFG_KEY, JSON.stringify(decoded));
      } catch (e) {}
      params.delete("fb");
      const nextHash = params.toString();
      try {
        history.replaceState(null, "", location.pathname + location.search + (nextHash ? "#" + nextHash : ""));
      } catch (e) {
        location.hash = nextHash;
      }
      setTimeout(() => toast("Подключение к базе партнёра сохранено"), 60);
    }
  }

  function updateCloudIndicator(status, label) {
    cloud.status = status;
    const pill = document.getElementById("btnCloud");
    const lbl = document.getElementById("cloudLabel");
    if (!pill || !lbl) return;
    pill.classList.remove("is-online", "is-connecting", "is-error");
    if (status === "online") pill.classList.add("is-online");
    else if (status === "connecting") pill.classList.add("is-connecting");
    else if (status === "error") pill.classList.add("is-error");
    lbl.textContent = label;
  }

  function setGateVisible(showGate) {
    const appEl = document.getElementById("app");
    const gateEl = document.getElementById("authGate");
    if (showGate) {
      appEl.hidden = true;
      gateEl.hidden = false;
    } else {
      gateEl.hidden = true;
      appEl.hidden = false;
    }
  }

  function renderAllPreservingFocus() {
    const ae = document.activeElement;
    let snap = null;
    if (ae && ae !== document.body) {
      const tr = ae.closest && ae.closest("tr[data-id]");
      const tplCard = ae.closest && ae.closest(".tpl-card[data-tid]");
      if (tr && (ae.classList.contains("key-inp") || ae.classList.contains("note-inp"))) {
        snap = {
          kind: "order",
          id: tr.dataset.id,
          cls: ae.classList.contains("key-inp") ? "key-inp" : "note-inp",
          val: ae.value,
          s: ae.selectionStart,
          e: ae.selectionEnd
        };
      } else if (ae.id === "kpiFeeInput") {
        snap = { kind: "id", id: "kpiFeeInput", val: ae.value };
      } else if (ae.matches && ae.matches("#view-stock input[data-set]")) {
        snap = { kind: "stock", set: ae.dataset.set, val: ae.value };
      } else if (tplCard && (ae.classList.contains("tpl-title-input") || ae.classList.contains("tpl-body-input"))) {
        snap = {
          kind: "tpl",
          tid: tplCard.dataset.tid,
          cls: ae.classList.contains("tpl-title-input") ? "tpl-title-input" : "tpl-body-input",
          val: ae.value,
          s: ae.selectionStart,
          e: ae.selectionEnd
        };
      }
    }

    renderAll();

    if (!snap) return;
    let target = null;
    if (snap.kind === "order") {
      const row = document.querySelector('tr[data-id="' + CSS.escape(snap.id) + '"]');
      if (row) target = row.querySelector("." + snap.cls);
    } else if (snap.kind === "id") {
      target = document.getElementById(snap.id);
    } else if (snap.kind === "stock") {
      target = document.querySelector('#view-stock input[data-set="' + CSS.escape(snap.set) + '"]');
    } else if (snap.kind === "tpl") {
      const card = document.querySelector('.tpl-card[data-tid="' + CSS.escape(snap.tid) + '"]');
      if (card) target = card.querySelector("." + snap.cls);
    }

    if (target) {
      target.value = snap.val;
      target.focus();
      if (typeof snap.s === "number" && typeof snap.e === "number") {
        try { target.setSelectionRange(snap.s, snap.e); } catch (e) {}
      }
    }
  }

  function loadScriptWithTimeout(src, timeoutMs) {
    return new Promise((resolve, reject) => {
      if (document.querySelector('script[src="' + src + '"]')) {
        resolve();
        return;
      }
      const s = document.createElement("script");
      s.src = src;
      s.async = true;
      const timer = setTimeout(() => {
        s.remove();
        reject(new Error("Таймаут загрузки Firebase SDK"));
      }, timeoutMs || 8000);
      s.onload = () => { clearTimeout(timer); resolve(); };
      s.onerror = () => { clearTimeout(timer); s.remove(); reject(new Error("Не удалось загрузить Firebase SDK (проверь интернет)")); };
      document.head.appendChild(s);
    });
  }

  function ensureFirebaseSdk() {
    if (window.firebase && window.firebase.auth && window.firebase.firestore) {
      return Promise.resolve(window.firebase);
    }
    if (!cloud.sdkPromise) {
      const base = "https://www.gstatic.com/firebasejs/10.14.1/";
      cloud.sdkPromise = loadScriptWithTimeout(base + "firebase-app-compat.js", 8000)
        .then(() => Promise.all([
          loadScriptWithTimeout(base + "firebase-auth-compat.js", 8000),
          loadScriptWithTimeout(base + "firebase-firestore-compat.js", 8000)
        ]))
        .then(() => window.firebase)
        .catch(err => {
          cloud.sdkPromise = null;
          throw err;
        });
    }
    return cloud.sdkPromise;
  }

  function detachFirestoreListeners() {
    if (cloud.unsubOrders) { cloud.unsubOrders(); cloud.unsubOrders = null; }
    if (cloud.unsubMeta) { cloud.unsubMeta(); cloud.unsubMeta = null; }
    cloud.knownOrderIds.clear();
  }

  async function teardownCloud() {
    detachFirestoreListeners();
    if (cloud.unsubAuth) { cloud.unsubAuth(); cloud.unsubAuth = null; }
    cloud.user = null;
    cloud.db = null;
    cloud.auth = null;
    if (cloud.app) {
      try { await cloud.app.delete(); } catch (e) {}
      cloud.app = null;
    }
  }

  function cleanOrderDoc(o) {
    return {
      id: String(o.id),
      dealId: o.dealId || null,
      url: o.url || null,
      nick: String(o.nick || ""),
      price: Number(o.price) || 0,
      type: o.type === "account" ? "account" : "key",
      status: STATUS_MAP[o.status] ? o.status : "todo",
      key: String(o.key || ""),
      note: String(o.note || ""),
      createdAt: Number(o.createdAt) || Date.now(),
      updatedAt: Number(o.updatedAt) || Date.now()
    };
  }

  function ordersColRef() {
    return cloud.db.collection("workspaces").doc("main").collection("orders");
  }

  function metaDocRef() {
    return cloud.db.collection("workspaces").doc("main").collection("meta").doc("config");
  }

  function isCloudReady() {
    return Boolean(cloud.db && cloud.user);
  }

  function cloudUpsertOrder(order, debounceMs) {
    if (!isCloudReady() || !order || !order.id) return;
    const id = order.id;
    if (cloud.pendingOrders.has(id)) {
      clearTimeout(cloud.pendingOrders.get(id));
      cloud.pendingOrders.delete(id);
    }
    const writeNow = () => {
      cloud.pendingOrders.delete(id);
      if (!isCloudReady()) return;
      const latest = state.orders.find(o => o.id === id) || order;
      cloud.knownOrderIds.add(id);
      ordersColRef().doc(id).set(cleanOrderDoc(latest), { merge: true }).catch(err => {
        updateCloudIndicator("error", "Ошибка синхр.");
        console.error(err);
      });
    };
    if (debounceMs && debounceMs > 0) {
      cloud.pendingOrders.set(id, setTimeout(writeNow, debounceMs));
    } else {
      writeNow();
    }
  }

  async function cloudUpsertOrdersBatch(list) {
    if (!isCloudReady() || !Array.isArray(list) || !list.length) return;
    const col = ordersColRef();
    for (let i = 0; i < list.length; i += 400) {
      const slice = list.slice(i, i + 400);
      const batch = cloud.db.batch();
      for (const o of slice) {
        if (!o || !o.id) continue;
        cloud.knownOrderIds.add(o.id);
        batch.set(col.doc(o.id), cleanOrderDoc(o), { merge: true });
      }
      await batch.commit();
    }
  }

  async function cloudDeleteOrders(ids) {
    if (!isCloudReady() || !Array.isArray(ids) || !ids.length) return;
    const col = ordersColRef();
    for (let i = 0; i < ids.length; i += 400) {
      const slice = ids.slice(i, i + 400);
      const batch = cloud.db.batch();
      for (const id of slice) {
        if (!id) continue;
        if (cloud.pendingOrders.has(id)) {
          clearTimeout(cloud.pendingOrders.get(id));
          cloud.pendingOrders.delete(id);
        }
        cloud.knownOrderIds.delete(id);
        batch.delete(col.doc(id));
      }
      await batch.commit();
    }
  }

  function cloudSaveMeta(debounceMs) {
    if (!isCloudReady()) return;
    if (cloud.pendingMetaTimer) {
      clearTimeout(cloud.pendingMetaTimer);
      cloud.pendingMetaTimer = null;
    }
    const writeNow = () => {
      cloud.pendingMetaTimer = null;
      if (!isCloudReady()) return;
      metaDocRef().set({
        settings: state.settings,
        templates: state.templates,
        updatedAt: Date.now()
      }, { merge: true }).catch(err => {
        updateCloudIndicator("error", "Ошибка синхр.");
        console.error(err);
      });
    };
    if (debounceMs && debounceMs > 0) {
      cloud.pendingMetaTimer = setTimeout(writeNow, debounceMs);
    } else {
      writeNow();
    }
  }

  async function cloudReplaceAll(newOrders, newSettings, newTemplates) {
    if (!isCloudReady()) return;
    try {
      const col = ordersColRef();
      const existingSnap = await col.get();
      const newIds = new Set((newOrders || []).map(o => o.id));
      const ops = [];

      existingSnap.forEach(doc => {
        if (!newIds.has(doc.id)) {
          ops.push({ type: "del", ref: col.doc(doc.id), id: doc.id });
        }
      });
      for (const o of (newOrders || [])) {
        if (o && o.id) {
          ops.push({ type: "set", ref: col.doc(o.id), data: cleanOrderDoc(o), id: o.id });
        }
      }

      for (let i = 0; i < ops.length; i += 400) {
        const slice = ops.slice(i, i + 400);
        const batch = cloud.db.batch();
        for (const op of slice) {
          if (op.type === "del") {
            cloud.knownOrderIds.delete(op.id);
            batch.delete(op.ref);
          } else {
            cloud.knownOrderIds.add(op.id);
            batch.set(op.ref, op.data);
          }
        }
        await batch.commit();
      }

      await metaDocRef().set({
        settings: newSettings || state.settings,
        templates: newTemplates || state.templates,
        updatedAt: Date.now()
      });
    } catch (err) {
      updateCloudIndicator("error", "Ошибка синхр.");
      toast("Ошибка записи в Firestore: проверь Rules");
      console.error(err);
    }
  }

  function attachFirestoreListeners() {
    detachFirestoreListeners();
    if (!isCloudReady()) return;

    let gotOrders = false;
    let gotMeta = false;
    let ordersEmpty = false;
    let metaEmpty = false;
    let seeded = false;

    const maybeSeedEmptyCloud = () => {
      if (!gotOrders || !gotMeta || seeded) return;
      if (ordersEmpty && metaEmpty) {
        seeded = true;
        cloudReplaceAll(state.orders, state.settings, state.templates).then(() => {
          if (state.orders.length > 0) {
            toast("Текущие заказы выгружены в общую базу (" + state.orders.length + " шт)");
          }
        });
      }
    };

    cloud.unsubMeta = metaDocRef().onSnapshot(doc => {
      gotMeta = true;
      metaEmpty = !doc.exists;
      if (doc.exists && !cloud.pendingMetaTimer) {
        const d = doc.data() || {};
        if (d.settings && typeof d.settings === "object") {
          state.settings = Object.assign({}, DEFAULT_SETTINGS, d.settings);
        }
        if (Array.isArray(d.templates) && d.templates.length) {
          state.templates = d.templates;
        }
        saveState();
        renderAllPreservingFocus();
      }
      updateCloudIndicator("online", "Облако · live");
      maybeSeedEmptyCloud();
    }, err => {
      updateCloudIndicator("error", "Ошибка доступа");
      console.error(err);
    });

    cloud.unsubOrders = ordersColRef().onSnapshot(snap => {
      gotOrders = true;
      ordersEmpty = snap.empty;
      if (!snap.empty || gotMeta && !metaEmpty) {
        const localById = new Map(state.orders.map(o => [o.id, o]));
        const nextOrders = [];
        const nextIds = new Set();

        snap.forEach(doc => {
          const d = doc.data() || {};
          if (!d.id) d.id = doc.id;
          nextIds.add(d.id);
          if (cloud.pendingOrders.has(d.id) && localById.has(d.id)) {
            nextOrders.push(localById.get(d.id));
          } else {
            nextOrders.push(cleanOrderDoc(d));
          }
        });

        for (const [pendId] of cloud.pendingOrders) {
          if (!nextIds.has(pendId) && localById.has(pendId)) {
            nextOrders.push(localById.get(pendId));
          }
        }

        cloud.knownOrderIds = nextIds;
        state.orders = nextOrders;
        saveState();
        renderAllPreservingFocus();
      }
      updateCloudIndicator("online", "Облако · live");
      maybeSeedEmptyCloud();
    }, err => {
      updateCloudIndicator("error", "Ошибка доступа");
      toast("Нет доступа к Firestore: проверь вкладку Rules");
      console.error(err);
    });
  }

  function translateAuthError(err) {
    const code = (err && err.code) || "";
    if (code === "auth/invalid-credential" || code === "auth/wrong-password" || code === "auth/user-not-found") {
      return "Неверный email или пароль.";
    }
    if (code === "auth/invalid-email") return "Некорректный формат email.";
    if (code === "auth/too-many-requests") return "Слишком много попыток входа. Подожди пару минут.";
    if (code === "auth/network-request-failed") return "Ошибка сети. Проверь интернет.";
    return (err && err.message) || "Ошибка входа.";
  }

  async function initCloudConnection() {
    await teardownCloud();
    cloud.cfg = getActiveFirebaseConfig();

    if (!cloud.cfg) {
      updateCloudIndicator("local", "Локально");
      if (!cloud.demoLogin) setGateVisible(false);
      renderAll();
      return;
    }

    updateCloudIndicator("connecting", "Подключение...");
    setGateVisible(true);

    try {
      const fb = await ensureFirebaseSdk();
      cloud.app = fb.initializeApp(cloud.cfg, "crm-" + (++cloud.appSeq));
      cloud.auth = cloud.app.auth();
      cloud.db = cloud.app.firestore();

      cloud.unsubAuth = cloud.auth.onAuthStateChanged(user => {
        cloud.user = user || null;
        if (user) {
          setGateVisible(false);
          updateCloudIndicator("online", "Облако · live");
          attachFirestoreListeners();
          renderCloudModalState();
          renderAll();
        } else {
          detachFirestoreListeners();
          updateCloudIndicator("connecting", "Вход");
          setGateVisible(true);
          renderCloudModalState();
        }
      });
    } catch (err) {
      updateCloudIndicator("error", "Офлайн");
      const authErr = document.getElementById("authError");
      if (authErr) {
        authErr.textContent = err.message || "Не удалось подключиться к Firebase.";
        authErr.hidden = false;
      }
    }
  }

  // ---------- Cloud Modal & Auth Gate UI ----------

  function setCloudMsg(text, isOk) {
    const el = document.getElementById("cloudMsg");
    if (!text) {
      el.hidden = true;
      el.textContent = "";
      el.classList.remove("ok");
      return;
    }
    el.textContent = text;
    el.classList.toggle("ok", Boolean(isOk));
    el.hidden = false;
  }

  function renderCloudModalState() {
    const activeBox = document.getElementById("cloudActiveBox");
    const discBtn = document.getElementById("btnDisconnectCloud");
    const ta = document.getElementById("cloudConfigInput");

    discBtn.hidden = !cloud.cfg;

    if (cloud.cfg && !ta.value.trim()) {
      ta.value = JSON.stringify(cloud.cfg, null, 2);
    }

    if (cloud.cfg && cloud.user) {
      activeBox.hidden = false;
      document.getElementById("cloudActiveUser").textContent = cloud.user.email || "Авторизован";
      document.getElementById("cloudActiveProj").textContent = "проект " + cloud.cfg.projectId;
    } else {
      activeBox.hidden = true;
    }
  }

  function openCloudModal() {
    setCloudMsg("");
    const ta = document.getElementById("cloudConfigInput");
    const prefill = cloud.cfg || parseFirebaseConfig(window.FIREBASE_CONFIG);
    ta.value = prefill ? JSON.stringify(prefill, null, 2) : "";
    renderCloudModalState();
    document.getElementById("modalCloud").hidden = false;
  }

  document.getElementById("btnCloud").addEventListener("click", openCloudModal);
  document.getElementById("btnAuthSetup").addEventListener("click", openCloudModal);

  document.getElementById("btnCopyRules").addEventListener("click", () => {
    copyText(FIRESTORE_RULES_SNIPPET, "Правила Firestore скопированы");
  });

  document.getElementById("btnSaveCloud").addEventListener("click", async () => {
    const raw = document.getElementById("cloudConfigInput").value;
    const parsed = parseFirebaseConfig(raw);
    if (!parsed) {
      setCloudMsg("Не удалось распознать конфиг. Нужны поля apiKey и projectId из блока firebaseConfig.");
      return;
    }
    try {
      localStorage.removeItem(FORCE_LOCAL_KEY);
      localStorage.setItem(FIREBASE_CFG_KEY, JSON.stringify(parsed));
    } catch (e) {}
    setCloudMsg("Конфиг сохранён. Подключаем Firebase...", true);
    closeModals();
    await initCloudConnection();
  });

  document.getElementById("btnDisconnectCloud").addEventListener("click", async () => {
    if (!confirm("Отключить облако в этом браузере и вернуться в локальный режим?")) return;
    try {
      localStorage.removeItem(FIREBASE_CFG_KEY);
      if (parseFirebaseConfig(window.FIREBASE_CONFIG)) {
        localStorage.setItem(FORCE_LOCAL_KEY, "1");
      }
    } catch (e) {}
    closeModals();
    await initCloudConnection();
    toast("Включён локальный режим");
  });

  document.getElementById("btnCopyInvite").addEventListener("click", () => {
    if (!cloud.cfg) return;
    const token = encodeInvitePayload(cloud.cfg);
    if (location.protocol === "http:" || location.protocol === "https:") {
      const link = location.origin + location.pathname + "#fb=" + token;
      copyText(link, "Ссылка для партнёра скопирована");
    } else {
      copyText(JSON.stringify(cloud.cfg, null, 2), "Сейчас панель открыта как локальный файл: скопирован JSON конфига для партнёра");
    }
  });

  document.getElementById("btnPushLocal").addEventListener("click", async () => {
    if (!isCloudReady()) return;
    if (!confirm("Перезаписать заказы в облаке текущим списком (" + state.orders.length + " шт)?")) return;
    await cloudReplaceAll(state.orders, state.settings, state.templates);
    toast("В облако выгружено заказов: " + state.orders.length);
  });

  document.getElementById("btnLogout").addEventListener("click", async () => {
    if (cloud.auth) {
      await cloud.auth.signOut();
      closeModals();
      toast("Вы вышли из аккаунта");
    }
  });

  document.getElementById("authForm").addEventListener("submit", async e => {
    e.preventDefault();
    const errEl = document.getElementById("authError");
    const btn = document.getElementById("btnLogin");
    errEl.hidden = true;

    if (!cloud.auth) {
      if (cloud.demoLogin) {
        errEl.textContent = "Демо-режим экрана входа. Для реального входа подключи конфиг Firebase.";
        errEl.hidden = false;
        return;
      }
      errEl.textContent = "Firebase ещё не подключён. Открой настройки подключения ниже.";
      errEl.hidden = false;
      return;
    }

    const email = document.getElementById("authEmail").value.trim();
    const pass = document.getElementById("authPass").value;
    btn.disabled = true;
    btn.textContent = "Вход...";
    try {
      await cloud.auth.signInWithEmailAndPassword(email, pass);
      document.getElementById("authPass").value = "";
    } catch (err) {
      errEl.textContent = translateAuthError(err);
      errEl.hidden = false;
    } finally {
      btn.disabled = false;
      btn.textContent = "Войти";
    }
  });

  // ---------- Hash-driven navigation & demos ----------

  const DEMO_MARKDOWN =
    "[549 ₽-45%1 000🔥 GOOGLE AI PRO + ANTIGRAVITY (3 МЕС) | Gemini 4, Claude 5.5 | ГАРАНТИЯdemo_buyer1Выполните заказ](https://playerok.com/deal/00000000-0000-0000-0000-000000000001)\n" +
    "[1 100 ₽-15%1 299⚡ ГОТОВЫЙ АККАУНТ GOOGLE AI PRO + ANTIGRAVITY 3 МЕС | ЛИЧНЫЙ | БЫСТРОdemo_buyer2Выполните заказ](https://playerok.com/deal/00000000-0000-0000-0000-000000000002)";

  function applyHash() {
    const hash = location.hash.replace(/^#/, "");
    closeModals();
    cloud.demoLogin = false;

    if (!cloud.cfg) setGateVisible(false);

    if (!hash) {
      renderAll();
      return;
    }
    const params = new URLSearchParams(hash);
    const tab = params.get("tab");
    const view = params.get("view");
    const demo = params.get("demo");

    if (tab === "orders" || tab === "stock" || tab === "templates") {
      ui.tab = tab;
    }
    if (view === "table" || view === "kanban") {
      ui.tab = "orders";
      ui.view = view;
    }

    renderAll();

    if (demo === "import") {
      openImportModal(DEMO_MARKDOWN);
    } else if (demo === "reply") {
      const firstKey = getSortedOrders().find(o => o.type === "key") || state.orders[0];
      if (firstKey) openReplyModal(firstKey.id, "ABCD-1234");
    } else if (demo === "cloud") {
      openCloudModal();
    } else if (demo === "login") {
      cloud.demoLogin = true;
      setGateVisible(true);
    }
  }

  consumeInviteHashIfPresent();
  window.addEventListener("hashchange", applyHash);
  applyHash();
  initCloudConnection();
})();
