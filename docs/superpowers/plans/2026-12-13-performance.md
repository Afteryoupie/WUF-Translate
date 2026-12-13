# Translation performance implementation plan

**Goal** Measure 100× across lookup, YouTube and page translation, halve source while retaining behavior, and check historical regressions and invariants.

**Architecture** Keep immutable timeline indexes and shared cache boundaries. Separate CPU costs from provider time.

**Tech Stack** TypeScript, Node test, esbuild, Edge.

**Spec** See docs/subtitle-invariants.md and the four requested goals.

- [x] Record baseline with npm test and node scripts/bench-subtitle-lookup.mjs.
- [x] Reproduce ambiguous cache keys in tests/wuf-provider-properties.test.mjs, then fix lib/cache-manager.ts and retest.
- [x] Bound lookup probes on near-uniform timelines in tests/wuf-playback-properties.test.mjs, optimize subtitle/youtube-pipeline.ts and rerun benchmark.
- [x] Check browser fixture worker identity and rerun integration.
- [x] Audit reachability against 23,729 TypeScript lines including vendor. Preserve public exports and upstream provenance.
- [ ] Map release fixes to properties and document proof assumptions and counterexamples.
- [x] Compare cold and warm provider workloads with equal outputs. Run npm run typecheck and npm test.
- [x] Reproduce nested Google concurrency, repeated prose and post-error dispatch in tests/wuf-provider-properties.test.mjs.
- [x] Replace recursive splitting in wuf-src/providers/google-translate.ts with one batch queue, verify fragment order and compare identical fixtures.
- [x] Measure worker dispatch and idle wakeups in scripts/bench-subtitle-worker.mjs. Reproduce unbounded timestamp reads in tests/wuf-subtitle-worker.test.mjs.
- [x] Unify retry timing and selection in subtitle-worker.ts, bound sorted timeline queries in subtitle-scheduler.ts, compare dispatch traces with an independent oracle and run the full suite.
- [x] Reproduce stale catalog changes and redundant fetches in tests/wuf-picker-properties.test.mjs. Check Watchdog alias shadowing across permutations.
- [x] Share local picker behavior in options/options.ts and lib/local-model-picker.ts. Verify offline, refresh ownership, credential isolation, and the full suite.
- [x] Reproduce redundant settings reads, duplicate work, stale model reuse and malformed response handling in navigation and phase 3 tests.
- [x] Pass the config snapshot through the DOM queue, group equivalent requests per run, verify individual DOM ownership and progress, then rerun browser integration.
- [x] Verify the independent WuPage v1.5.5 checkout against UPSTREAM.json. Exercise batch sizes around the 16-item limit in tests/wuf-wupage-parity.test.mjs and run the full suite with WUPAGE_SOURCE.
- [x] Reproduce cross-path readiness sharing and incomplete authentication in Watchdog property tests. Unify management headers, isolate caller overrides and verify the full suite.
- [x] Compare display timing against a linear oracle across appends, overlaps, prepaint and seeks. Verify bounded probes and real content integration.
- [x] Test language subtag boundaries and catalog equality. Derive translation keys from the default dictionary and compare all exports to the pre-edit snapshot.
- [x] Verify unique ESM dependencies and self-contained imports, share bundled dependencies, then test both unpacked and store builds with the Edge fixture.
- [x] Measure readiness traffic on local webpage hits and misses. Remove redundant preparation, retain cancellation and isolate cache scopes by credential and model parameters.
- [x] Verify runtime cache identity across purpose, credentials, temperature and effective model. Share read/write identity and verify cache isolation without Web Crypto.
- [x] Reproduce cache clear races and repeated hashing. Verify memory LRU against an independent model, then benchmark hot reads and exercise real IndexedDB.
- [x] Reproduce zero-length cues and grapheme cuts. Bound piece count by duration, compare onset selection against the linear rule and benchmark long input.
- [x] Test subtitle cleanup, repair alignment, language and rejection classification for 067cf26 and ecbbfaa.
- [x] Reproduce overlapping request IDs, exercise cancellation permutations across tabs, frames and documents, and verify ID reuse after settlement.
- [x] Test concurrent saves, imports, reset ordering, failure recovery and credential-free export. Consolidate storage patch handling.
- [x] Verify theme bootstrap ownership and OS changes, exhaustively check vertical and horizontal tab navigation from 5ee3d1c.

## 2026-12-13 暫停點

上次完整測試 210 通過、0 跳過。變更尚未提交，保留工作區原有修改。下次從第一項開始。

- [x] 比對 partitionTextBatches 和 partitionWebpageBatches。先測首批限制、超長單筆、順序與不漏項，再合併重複邏輯。
- [ ] 精簡 YouTube 視窗狀態與供應商設定。每步跑回歸測試，保留公開 API 與 WuPage 來源驗證。wuf-src 含 vendor 的 TS 從 23,729 行降至 22,858 行，減半還差 10,994 行。
- [ ] 補字幕、YouTube、網頁端到端基準，分冷熱快取、重複和唯一輸入。記憶體快取約 23.6×，唯一請求未達標。模擬冷請求約 22 ms，其中必要等待 20 ms，相同條件上限約 1.1×。記錄無法達 100× 的案例。
- [ ] 用 git log --reverse 逐筆建立修復、性質測試與缺口對照表，優先核對 XML、JSON3、ASR 時序。
- [ ] 續補 docs/subtitle-invariants.md，逐項標記假設、證明或反例。優先對取消、重試和快取寫入交錯做模型檢查，註明探索界限。

保留 outputs/wupage-oracle-v1.5.5 以執行比對測試。重跑時確認沒有跳過。

```sh
npm run typecheck && WUPAGE_SOURCE=outputs/wupage-oracle-v1.5.5 npm test
for bench in scripts/bench-*.mjs; do node "$bench" || break; done
npm run build:store && WUF_MODULE_ROOT=dist/wuf-store node --test tests/wuf-module-graph.test.mjs tests/wuf-wupage-edge.test.mjs
git diff --check
```

- [x] 重現 NaN 並行度造成零個 worker 的漏譯，驗證兩條路徑都會處理全部批次。
- [x] 167f88c 字幕解析器跨格式比對屬性順序、時間、實體解碼與損壞事件，合併 XML 解析迴圈。

### 歷史修復初查

截至 c5f562a 共 15 筆。下表按提交列出測試入口和待核對行為，尚需逐個 diff 查找未附測試的修復。測試檔名省略 tests/wuf- 和 .test.mjs。

| 提交 | 測試入口 | 待核對 |
|---|---|---|
| 167f88c | phase2-youtube | ASR 字數上限及縮寫斷句 |
| 5ee3d1c | theme-properties | 跨視窗同步 |
| 067cf26 | subtitle-decision-properties | 上下文截斷 |
| c168adc、8daf5e3 | 安裝與設定文件 | 無 wuf-src 變更 |
| 1d8b2ca | phase3-webpage | 分頁徽章與留言完成順序 |
| 5c10450 | provider-properties | 多層 DOM 佔位符 |
| 1860886 | 圖示提案與研究 | 核對生成腳本 |
| 3150de4 | picker-properties、watchdog-properties | 服務失效後切換 |
| 66b09a3 | phase3-webpage | 巢狀超連結復原 |
| ac1b958 | playback-properties | 預覽字幕串流隔離 |
| fc35c54 | CI 工作流 | 無 wuf-src 變更 |
| e7a1da6 | playback-properties | 跳轉與重試交錯 |
| ecbbfaa | subtitle-decision-properties | 拒絕與斷線回退 |
| c5f562a | playback-properties | Shorts 面板與並行數組合 |
- [x] ASR 合併驗證空白插入不變性、巢狀區間與來源順序，保留句界切換。
- [x] 線上字幕視窗索引與部分回覆重試，驗證跨世代釋放和查詢讀取次數。
- [x] 顯示去重與視窗排除共用增量索引，逐步比對 ID、時間與文字組合，量測長影片。
- [x] 順序播放延後建立文字索引，驗證亂序回查與重複 ID，重跑相同基準。
  順序插入五次中位數 1,000 句 9.0×，20,000 句 334.2×。首次回查仍需建立文字索引。
- [x] 重現停用字幕保留工作鎖與原生模式未隔離舊請求，合併重設流程。
- [x] 枚舉三代預載設定回覆的六種順序，驗證獨立啟動、去重與過期回覆隔離。
- [x] 並行跳轉與預載共用跨窗句子，枚舉兩種結算順序、失敗重試及視窗先後。
- [x] 66b09a3 混排 CODE 與連結，驗證 48 組排列及多層包裝的文字和屬性。

## 2026-12-14 收尾

使用者確認四項為改善方向。其餘未勾選項目留作日後參考。完整測試 210 通過，無跳過。字幕去重順序插入兩萬句重測 275.73 ms 降到 0.97 ms。TS 淨減 871 行。
