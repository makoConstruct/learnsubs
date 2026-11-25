# Chinese varieties, stage 3: the traditional Chinese site. Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A viewer who reads Chinese in traditional characters gets the whole site in traditional Chinese with Taiwan's
wording: a stored catalogue `zh-Hant.json`, chosen by the same preference that already chooses the script of Chinese
lines in the player, with the page's language tag, fonts, `Intl` names, the sign-in email and the language list on
`/you` following it.

**Architecture:** The registry gives `zh` a second catalogue for readers of `Hant`. `i18n.locale` stays the language
code (`zh`, `yue`); two derived fields say the rest: `i18n.catalogue`, the catalogue file's code (`zh-Hant`), and
`i18n.tag`, what the browser is told (`zh-Hans`, `zh-Hant`, `yue-Hant`, `sr-Latn`). `Intl` is given a list of
locales, the tag first, so Cantonese can fall back to `zh-Hant-HK`. The catalogue is written from `zh.json`: converted
with the pipeline's `to_hant`, its wording localised by a fixed term list, then every message read against its
English, twice, by Claude. The catalogue checker learns which language and script a catalogue file is in, and tells
simplified from traditional.

**Tech Stack:** SvelteKit with Svelte 5, TypeScript, vitest 4, Playwright; Python only for the one-off conversion
(`learnsubs.langs.han.to_hant`, OpenCC 1.4.2).

**Spec:** `docs/superpowers/specs/2026-11-23-chinese-varieties-design.md`: "The traditional Chinese site", "The
reader's script" (its "Choosing it" list on `/you`, moved here from stage 2a), "Registry" (the `catalogues` line).
The repository's `CLAUDE.md`, section "Translating the site", binds Tasks 3 and 4.

## Global Constraints

- No English message is added or reworded. `messages/en/*.json`, `zh.json`, `yue.json` and every other existing
  catalogue and `sources` file stay byte for byte as they are. If the reading finds a mistake in `zh.json`, it is
  listed in the task's report for the owner, not fixed.
- The catalogue is written and read by Claude (the task's own agent), message by message. No translation service and
  no other model. The only tool is the conversion `learnsubs.langs.han.to_hant` as a first draft.
- `zh-Hant.json` has exactly `zh.json`'s keys, in its order, and `sources/zh-Hant.json` is byte for byte
  `sources/zh.json` (the English each message was written from): what `zh` is behind on, `zh-Hant` is behind on.
- Codes stay `zh` and `yue` inside: `nativeLanguage.code`, `i18n.locale`, everything sent to Convex queries as
  `display`. `zh-Hant` is a catalogue's code (a file name, the email's language); `zh-Hans`, `zh-Hant`, `yue-Hant` are
  tags for the browser.
- `yue` always reads `yue.json`, whatever script its reader chose; its tag is `yue-Hant`.
- A language with one catalogue and one script behaves exactly as before, Serbian's second script included.
- No new translatable text. The names on `/you` come from `Intl.DisplayNames` for `zh-Hans` and `zh-Hant`.
- Tests, from `web/`: `env "$(grep '^PUBLIC_CONVEX_URL=' /Users/jmz/git/learnsubs/web/.env.local | head -1)" npx vitest run <file>`.
  The catalogue check: `node --import tsx scripts/check-catalogue.ts <code>` (0 problems). `npm run check` in a
  worktree stops at three false `Cannot find module './$types'` errors: when only those appear, run
  `npx tsc --noEmit -p tsconfig.service-worker.json` and `npx tsc --noEmit -p tsconfig.scripts.json` by hand. e2e:
  one test at a time against a dev server and the local Convex backend (`web/e2e/han-script.spec.ts` shows how).
- Never push and never deploy. Commit on the working branch. Scratch files go in `work/chinese-varieties-3/` inside
  this worktree (git-ignored).

## Review Focus

1. **Every language but Chinese.** German, Arabic (right to left), Serbian in Latin and in Cyrillic: same catalogue,
   same `lang`, same names and plurals as before. Task 1 pins it with the existing `i18n.spec.ts` cases unchanged in
   what they assert.
2. **A traditional reader before the catalogue exists, or when its file fails to load:** the simplified catalogue,
   not English. Task 1 pins it.
3. **Switching script while a page is open** (the player's switch, the list on `/you`): the catalogue, `<html lang>`,
   fonts, dates and language names all change without a reload. Task 1 (reactivity by `i18n.tag`) and Task 5 pin it.
4. **A simplified character in `zh-Hant.json` or `yue.json`, a traditional one in `zh.json`:** a problem the checker
   names, with the six characters the tables get wrong for Cantonese allowed. Task 2 pins it.
5. **A message whose meaning shifted in conversion:** 影片 is "film" in `zh.json` and "video" in Taiwan; 文件 is
   "file" there and "document" in Taiwan. A mechanical pass gets these wrong in both directions. Tasks 3 and 4 read
   every message against its English for this.
6. **The sign-in email of a traditional reader:** traditional, not simplified and not English. Task 3 pins it.

---

### Task 1: The site reads a catalogue by language and script, and tells the browser a tag

**Files:**
- Modify: `learnsubs/langs/languages.json` (`zh` gains `"catalogues": {"Hant": "zh-Hant"}`; a sentence in `_comment`)
- Modify: `web/src/lib/languages.ts` (`LanguageInfo.catalogues`, `catalogueOf`, `displayLocales`, every `Intl` use)
- Modify: `web/src/lib/i18n/index.svelte.ts` (`loadLocale`, `i18n.catalogue`, `i18n.tag`, `t`, `messagesIn`),
  `web/src/lib/i18n/format.ts` (the locale argument's type)
- Modify: `web/src/routes/+layout.ts`, `web/src/routes/+layout.svelte` (pass and track the reader's script)
- Modify every reader of `i18n.locale` outside the i18n module: `web/src/lib/SpokenLanguages.svelte`,
  `web/src/lib/SignIn.svelte`, `web/src/lib/HanScript.svelte`, `web/src/lib/cowatch/Telemetry.svelte`,
  `web/src/lib/cowatch/SwarmMap.svelte`, `web/src/lib/cowatch/Chat.svelte`, `web/src/lib/learnsub/version-label.ts`,
  `web/src/lib/report/context.svelte.ts`, `web/src/lib/format.ts`, `web/src/routes/+page.svelte`,
  `web/src/routes/entry/[no]/+page.svelte`, `web/src/routes/you/+page.svelte`, `web/src/routes/get/+page.svelte`,
  `web/src/routes/watch/+page.svelte`, `web/src/routes/ai/+page.svelte`
- Modify: `web/e2e/english-ui.ts` (its route pattern takes `zh-Hant.json`)
- Test: `web/src/lib/i18n/i18n.spec.ts`, `web/src/lib/languages.spec.ts`, `web/src/lib/i18n/format.spec.ts`

**Interfaces:**
- Produces: `catalogueOf(code: string, script?: string): string` — the registry's `catalogues[script]` for the
  language, else `code`.
- Produces: `loadLocale(code: string, read: { second?: boolean; script?: string } = {}, catalogues = CATALOGUES)`.
  It loads `catalogueOf(code, read.script)`; where that file doesn't exist or fails to load, the language's own
  (`code`); where that doesn't either, English.
- Produces, on `i18n`: `locale` (the language code, as now), `second` (as now), `catalogue: string` (the code of the
  catalogue loaded: `'zh-Hant'`, `'zh'`, `'en'`), `tag: string` (what the browser is told: for a language the registry
  gives `scripts`, `langTag(locale, the loaded catalogue's script)`, so `zh-Hans`, `zh-Hant`, `yue-Hant`; for a
  second script read, `sr-Latn`; else the locale). `document.documentElement.lang` and `setDisplayLocale` get `tag`.
- Produces: `displayLocales(): string[]` in `languages.ts` — the tag, then `'zh-Hant-HK'` when the tag's language is
  `yue`. Every `Intl` constructor, `toLocaleString`, `toLocaleDateString`, `toLocaleUpperCase` and `localeCompare`
  that follows the site's language takes this list (`languageName`, `languageList`, `scriptLabel`, `fmtN`, the four
  dates, the six `Intl.NumberFormat(i18n.locale)` sites). `displayLocaleNow()` stays, returning the tag.
- Produces: `format(message, params, locale: string | readonly string[] = 'en')`; `t()` formats the site's messages
  with `displayLocales()`.
- `messagesIn` returns the site's own language with `lang: i18n.tag`.
- Every `(i18n.locale, …)` written only to make Svelte re-run reads `i18n.tag` instead, so a change of script alone
  re-runs it (this also closes the Serbian gap `DESIGN.md` lists under "Left for later").
- `SignIn.svelte` sends `i18n.catalogue` as the email's language; the problem report's `env.locale` is `i18n.tag`.
- The layout calls `loadLocale(nativeLanguage.code, { second: latinScript(), script: readerScript() })`, and its
  effect tracks `readerScript()`.

- [ ] **Step 1: Write the failing tests** in `i18n.spec.ts`, with that file's fake loaders (a `zh.json`, a
  `zh-Hant.json` and a `yue.json` of two messages each):

```ts
it('reads the catalogue of the reader\'s script, and tells the browser its tag', async () => {
	await loadLocale('zh', { script: 'Hant' }, fake);
	expect([i18n.locale, i18n.catalogue, i18n.tag, displayLocaleNow()]).toEqual(['zh', 'zh-Hant', 'zh-Hant', 'zh-Hant']);
	expect(t('nav.player')).toBe('播放器（繁）');
	await loadLocale('zh', { script: 'Hans' }, fake);
	expect([i18n.catalogue, i18n.tag]).toEqual(['zh', 'zh-Hans']);
	await loadLocale('zh', {}, fake);
	expect([i18n.catalogue, i18n.tag]).toEqual(['zh', 'zh-Hans']);
});
it('reads the language\'s own catalogue where the script has none', async () => {
	await loadLocale('zh', { script: 'Hant' }, { './messages/zh.json': fake['./messages/zh.json'] });
	expect([i18n.locale, i18n.catalogue, i18n.tag]).toEqual(['zh', 'zh', 'zh-Hans']);
});
it('Cantonese reads its one catalogue in either script, tagged traditional, with Hong Kong Chinese behind it for Intl', async () => {
	for (const script of ['Hant', 'Hans', undefined]) {
		await loadLocale('yue', { script }, fake);
		expect([i18n.locale, i18n.catalogue, i18n.tag]).toEqual(['yue', 'yue', 'yue-Hant']);
	}
	expect(displayLocales()).toEqual(['yue-Hant', 'zh-Hant-HK']);
});
```

  and: a catalogue whose loader rejects falls back as a missing one does; after `loadLocale('sr', { second: true })`
  the tag is `sr-Latn` and `i18n.catalogue` is `sr`; after `loadLocale('de')` tag, catalogue and
  `displayLocales()` are `'de'`, `'de'`, `['de']`; `messagesIn(['zh'], key)` for a traditional reader gives
  `lang: 'zh-Hant'`. `languages.spec.ts`: `catalogueOf('zh', 'Hant')` is `'zh-Hant'`; `('zh', 'Hans')`, `('zh')`,
  `('yue', 'Hant')`, `('de', 'Hant')` give the code. `format.spec.ts`: a plural message formatted with
  `['yue-Hant', 'zh-Hant-HK']` and with `'ru'` gives what it gave with a single locale.

- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement.** Update the existing calls and tests of `loadLocale(code, second, catalogues)` to the new
  shape without changing what they assert.
- [ ] **Step 4: Run** `npx vitest run src/lib` then the whole suite, and `npm run check`.
- [ ] **Step 5: Commit.**

---

### Task 2: The catalogue checker knows a catalogue's language and script

**Files:**
- Modify: `web/scripts/catalogue.ts` (`wrongScript`, `review`), `web/scripts/check-catalogue.ts` only if its listing
  needs it
- Test: `web/scripts/catalogue.spec.ts`

**Interfaces:**
- Consumes: the registry's `catalogues` (Task 1) and `learnsubs/langs/han_scripts.json` (`only.Hans`, `only.Hant`:
  the characters only one script writes; the six exceptions 晒 吓 响 糍 恒 咤 are already left out of it).
- Produces: `catalogueLanguage(code: string): { language: string; script: string } | undefined` — for a registry
  language, itself and its `script`; for a code the registry lists under some language's `catalogues`, that language
  and that script (`'zh-Hant'` → `{ language: 'zh', script: 'Hant' }`); else `undefined`.
- `wrongScript(code, text)` judges by `catalogueLanguage(code)`, and for a script that has an entry in
  `han_scripts.json` also returns the first run of characters only the other script writes
  (`wrongScript('zh-Hant', '这是简体')` names them; so do `('yue', …)` with simplified and `('zh', …)` with
  traditional). A catalogue code the registry doesn't know is a problem said once by `review`, not a pass.

- [ ] **Step 1: Write the failing tests:** the three directions above each return the offending characters; each
  catalogue's own script passes (`('zh-Hant', '這是繁體 {n, number}')`, `('zh', '这是简体')`, `('yue', '呢個係粵語')`);
  the six exceptions pass in `yue` (`'食晒'`, `'嚇吓'`…: one test over all six); characters both scripts write pass
  everywhere (`'字幕'`); a Latin-only message that isn't a name is still flagged for `zh-Hant` as it is for `zh`;
  `catalogueLanguage` for `'zh-Hant'`, `'zh'`, `'sr'`, `'xx'`; `review('xx', …)` reports the unknown code. The
  existing "the catalogues as they stand" tests keep passing for all 77 files (`zh.json` and `yue.json` must come out
  with no problems: if either holds a character of the other script, stop and report it, do not edit the catalogue).
- [ ] **Step 2: Run and see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx vitest run scripts` and `node --import tsx scripts/check-catalogue.ts zh yue` (0 problems each).
- [ ] **Step 5: Commit.**

---

### Task 3: The traditional catalogue is written

**Files:**
- Create: `web/src/lib/i18n/messages/zh-Hant.json`, `web/src/lib/i18n/messages/sources/zh-Hant.json`
- Modify: `web/convex/emailMessages.json` (regenerated by `web/scripts/email-messages.ts`)
- Test: `web/convex/signins.spec.ts` (a traditional reader's email), `web/scripts/catalogue.spec.ts` (already covers
  every catalogue file)

**How it is written** (725 messages, about 12,000 characters):

1. Draft: every value of `zh.json` through `learnsubs.langs.han.to_hant` (a script in scratch; keys and order kept).
2. Wording: Taiwan's terms, by meaning, from the list below. The list is binding where the sense matches; where a
   message uses a word in another sense, the sense decides, and the report says so.
3. Reading: every message beside its English (`sources/zh.json`'s value for that key, which is what it was written
   from) and its `zh.json` original. Check: the meaning; `{arguments}` and plural forms untouched; one term per
   concept across the catalogue; how `{language}` names sit in the sentence (Intl gives 英文, 日文 style names in
   `zh-Hant`: a sentence that reads right with 英语 must still read right with 英文); punctuation (「」 for quotation
   where `zh.json` has “”, full-width marks kept); the ambiguous characters conversion can get wrong (後/后, 裡/里,
   只/隻, 發/髮, 乾/幹/干, 複/復, 製/制, 準/准, 鬆/松, 餘/余, 並/併, 佈/布, 佔/占, 採/采, 雲/云, 週/周, 註/注, 錶/表,
   衝/沖, 範/范, 迴/回, 幾/几, 捲/卷, 瞭/了, 簽/籤, 願/愿, 著/着, 鐘/鍾, 種, 係/系/繫, 曆/歷, 噹/當, 彙/匯, 穫/獲,
   儘/盡, 劃/划, 嚮/向, 誌/志, 麵/面, 鬥/斗, 鬚/須, 臺/台: Taiwan's everyday form 台 is right for 平台, 台灣).
4. Brand and code words stay as `zh.json` has them (Learnsubs, The Learnsubs Archive, Wikidata, Service Worker, TURN,
   NAT, kb/s, file extensions).

**Terms** (mainland in `zh.json` → Taiwan; senses in English):

| Sense | `zh.json` | `zh-Hant` |
|---|---|---|
| video (the file, the picture) | 视频 | 影片 |
| film, movie | 影片, 电影 | 電影 |
| TV series | 剧集 | 影集 |
| file | 文件 | 檔案 |
| folder | 文件夹 | 資料夾 |
| audio | 音频 | 音訊 |
| audio track | 音轨 | 音軌 |
| subtitles; learnsub | 字幕; 学习字幕 | 字幕; 學習字幕 |
| the archive | 档案库 | 檔案庫 (as `yue.json` has it; 資料庫 is "database") |
| browser | 浏览器 | 瀏覽器 |
| add | 添加 | 新增 (a thing to a list); 加入 (join, add to) |
| open (a file, a link) | 打开 | 開啟 |
| save | 保存 | 儲存 |
| load | 加载 | 載入 |
| search | 搜索 | 搜尋 |
| link | 链接 | 連結 |
| sign in; sign out; sign up | 登录; 退出; 注册 | 登入; 登出; 註冊 |
| account | 账户, 账号 | 帳戶, 帳號 |
| email (address; a message) | 邮箱; 邮件 | 電子郵件（地址）; 郵件 |
| support (a format, a feature) | 支持 | 支援 |
| information; a message | 信息 | 資訊; 訊息 |
| connect, connection (network) | 连接 | 連線 |
| network; the internet | 网络; 互联网 | 網路; 網際網路 |
| data | 数据 | 資料 |
| upload; download | 上传; 下载 | 上傳; 下載 |
| click | 点击 | 點選 |
| full screen; screen | 全屏; 屏幕 | 全螢幕; 螢幕 |
| text | 文本 | 文字 |
| user | 用户 | 使用者 |
| server | 服务器 | 伺服器 |
| top up (credit) | 充值 | 儲值 |
| settings; default | 设置; 默认 | 設定; 預設 |
| cache | 缓存 | 快取 |
| clipboard; copy; paste | 剪贴板; 复制; 粘贴 | 剪貼簿; 複製; 貼上 |
| compatible | 兼容 | 相容 |
| tab (of a browser) | 标签页 | 分頁 |
| computer | 电脑, 计算机 | 電腦 |
| import; export | 导入; 导出 | 匯入; 匯出 |
| pay, payment | 支付 | 付款 |
| quality | 质量 | 品質 |
| software; program | 软件; 程序 | 軟體; 程式 |
| create | 创建 | 建立 |
| extract | 提取 | 擷取 |
| recognise, identify | 识别 | 辨識 |
| community | 社区 | 社群 |
| preferred | 首选 | 偏好的 |
| relay | 中继 | 中繼 |
| run (a program) | 运行 | 執行 |
| send | 发送 | 傳送 |
| refresh, reload | 刷新 | 重新整理 |
| menu; window; icon; interface | 菜单; 窗口; 图标; 界面 | 選單; 視窗; 圖示; 介面 |
| real time; online; offline | 实时; 在线; 离线 | 即時; 線上; 離線 |
| mobile phone | 手机 | 手機 |
| font | 字体 | 字型 |
| report (a problem) | 报告 | 回報 |
| feedback | 反馈 | 意見回饋 |
| bit rate; resolution | 码率, 比特率; 分辨率 | 位元率; 解析度 |
| debug | 调试 | 除錯 |
| generate | 生成 | 產生 |
| item, entry | 项目, 条目 | 項目 |
| project | 项目 | 專案 |

Words alike in both (播放, 暫停, 取消, 確認, 刪除, 版本, 更新, 格式, 模型, 時間軸, 免費, 費用, 餘額, 轉錄, 對齊, 頁面,
檢查, 查看, 移除, 解碼, 傳輸, 標題, 季, 集) are converted and kept.

- [ ] **Step 1:** Write the draft with the script; keep it and the script in scratch.
- [ ] **Step 2:** Apply the terms and read every message, an area at a time (`site` 273, `make` 134, `watch` 110,
  `cowatch` 94, `error` 56, then the rest). Keep a table in the report of every message whose wording changed beyond
  conversion and the listed terms, with its English and why.
- [ ] **Step 3:** `sources/zh-Hant.json`: a byte copy of `sources/zh.json`.
- [ ] **Step 4:** `node --import tsx scripts/check-catalogue.ts zh-Hant`: 0 problems, and the same `behind` and
  missing keys as `zh`. `npx vitest run scripts src/lib/render/study-view.spec.ts`.
- [ ] **Step 5:** Regenerate the email messages (`node --import tsx scripts/email-messages.ts`, as its spec says);
  write the failing test first in `signins.spec.ts`: `linkEmail(url, 'zh-Hant')` has the catalogue's
  `email.signIn.subject` and none of `zh`'s simplified text.
- [ ] **Step 6:** In the report, say plainly where your command of Taiwan usage is unsure, message by message.
- [ ] **Step 7: Commit.**

---

### Task 4: A second reading of the whole catalogue

A different agent from Task 3's, with no draft of its own: it reads all 725 messages of `zh-Hant.json` against their
English and `zh.json`, as a careful Taiwan reader of the site would.

**Files:**
- Modify: `web/src/lib/i18n/messages/zh-Hant.json` (corrections only), `web/convex/emailMessages.json` if an `email.`
  message changed
- Record: `work/chinese-varieties-3/second-reading.md`

- [ ] **Step 1:** Read every message, an area at a time. For each fault found, record: the key, the English, the
  message as it was, the correction, and the kind (meaning; a mainland word left in; a term used two ways; a wrong
  ambiguous character; a `{language}` name that sits badly; punctuation; register). Also record every place where
  Task 3 departed from the term list and whether the departure is right.
- [ ] **Step 2:** Search the whole catalogue for each mainland form in Task 3's term table (in traditional
  characters: 視頻, 文件, 音頻, 添加, 打開, 保存, 加載, 搜索, 鏈接, 登錄, 退出, 賬戶, 郵箱, 支持, 信息, 連接, 網絡, 數據,
  點擊, 全屏, 屏幕, 文本, 用戶, 服務器, 充值, 設置, 默認, 緩存, 兼容, 標籤頁, 導入, 導出, 支付, 質量, 軟件, 程序, 創建,
  提取, 識別, 社區, 首選, 運行, 發送, 刷新, 菜單, 窗口, 圖標, 界面, 實時, 在線, 字體, 報告, 反饋, 調試, 生成, 影片) and
  judge every hit by its sense: a hit that is right (支持 "to back", 影片 "video") is listed as checked.
- [ ] **Step 3:** Apply the corrections; `check-catalogue.ts zh-Hant` 0 problems; regenerate the email messages if
  needed; `npx vitest run scripts convex/signins.spec.ts`.
- [ ] **Step 4:** In the record, give counts (messages read, faults by kind) and say where your judgement of Taiwan
  usage is unsure.
- [ ] **Step 5: Commit.**

---

### Task 5: Choosing simplified or traditional on `/you`

**Files:**
- Modify: `web/src/routes/you/+page.svelte` (the native-language list and its reset),
  `web/src/lib/native-language.svelte.ts` (`languageNames`, `resetNativeLanguage`), `web/src/lib/picked.svelte.ts`
  (clearing the chosen script)
- Create: `web/e2e/traditional-site.spec.ts`
- Modify: `DESIGN.md` (the site in the viewer's language: the second Chinese catalogue, the tag, the checker; take
  the two items this closes out of "Left for later"), `web/README.md` (its i18n lines),
  `docs/language-support.md` (one paragraph: how the catalogue was written and read)
- Test: `web/src/lib/native-language.spec.ts`, `web/src/lib/picked.spec.ts`

**Interfaces:**
- Consumes: `i18n.tag`, `displayLocales()`, `catalogueOf` (Task 1); `readerScript()`, `setChineseScript` (stage 2a).
- The native-language list has, for a language the registry gives `catalogues`, one option for each of its `scripts`
  (values `zh-Hans`, `zh-Hant`), named as its other options are (`languageNames`) but for the tag: "Simplified
  Chinese · 简体中文", "Traditional Chinese · 繁體中文". Cantonese and every other language appear once. The option
  chosen for a `zh` viewer is the one of `readerScript()`. Picking one sets the language and, for a tagged option,
  the script. The learning-language list is unchanged (Chinese once).
- `languageNames(codeOrTag)`: takes a tag; its own name is Intl's for the tag in the tag's own locale, accepted when
  the locale Intl resolved is in the same language, or is the fallback `displayLocales` would give it (so Cantonese's
  own name comes in traditional Chinese in a browser with no Cantonese data, not in English).
- `setChineseScript(script | null)`: `null` clears the stored choice. `resetNativeLanguage()` ("follow the browser")
  clears it too.

- [ ] **Step 1: Write the failing unit tests:** `languageNames('zh-Hant')` and `('zh-Hans')` have different English
  and own names, both differing from `languageNames('zh')`; `languageNames('de')` as before; `setChineseScript(null)`
  removes the key and `chosenChineseScript()` is undefined; `resetNativeLanguage()` clears the chosen script.
- [ ] **Step 2: Run and see them fail.** **Step 3: Implement.** **Step 4:** `npx vitest run src/lib`, `npm run check`.
- [ ] **Step 5: `web/e2e/traditional-site.spec.ts`** (real catalogues, no English stub):
  1. a `zh-TW` browser: `<html lang="zh-Hant">`, the navigation in traditional (the catalogue's `nav.player`), the
     body's computed font family starting with the traditional stack;
  2. a `zh-CN` browser: `zh-Hans`, simplified;
  3. on `/you`, a `zh-CN` viewer picks Traditional Chinese: the page turns traditional without a reload, the choice
     survives a reload, and "follow the browser" returns it to simplified;
  4. the player's Traditional switch (on the fixture of `han-script.spec.ts`) changes `<html lang>` and the
     navigation with it;
  5. a `yue-HK` browser: `<html lang="yue-Hant">`, the Cantonese catalogue, and a language name on `/you` in
     traditional Chinese, not English;
  6. the sign-in form of a traditional reader posts `locale: 'zh-Hant'` to `/api/email-link` (route stubbed).
- [ ] **Step 6: Screenshots** to `work/chinese-varieties-3/shots/` (desktop and 390 px): the home page and `/you` for
  a `zh-TW` browser, `/you`'s language list open, the home page for `zh-CN` beside it. Look at each: no simplified
  glyph shapes in traditional text, nothing clipped.
- [ ] **Step 7: Docs. Step 8: Commit.**
