---
title: 設定
description: 設定檔、專案的 apps.json，以及 pi-straw-boss 讀取的環境變數。
---

pi-straw-boss 不需要任何設定就能運作。
以下所有項目都是選用的。

## `config.json`

設定檔是 `<agentDir>/straw-boss/config.json`，其中 `<agentDir>` 是 `PI_CODING_AGENT_DIR`，否則是 `~/.pi/agent`。

```json
{
  "towerModel": "provider/model-id",
  "headModel": "provider/model-id",
  "towerRuns": { "enabled": true, "max": 4, "modelBreaker": 3 },
  "towerFallback": { "model": "provider/model-id", "perHour": 4, "perDay": 24 },
  "integration": "on",
  "locale": "zh-TW",
  "stallWatch": { "cpuMinutes": 5, "silentMinutes": 30 },
  "capacity": { "budget": 20 },
  "subagentNudge": { "idleMinutes": 10, "max": 2 },
  "link": {
    "relay": "https://relay.example",
    "trust": { "<device id>": "forward" }
  }
}
```

| 鍵 | 預設 | 做什麼 |
| --- | --- | --- |
| `towerModel` | pi 的預設模型 | 塔台 run 的模型。塔台只負責轉送與協調，所以可以用比較輕量的模型。每次塔台啟動時讀取。 |
| `headModel` | `towerModel` | [主塔台](/pi-straw-boss/docs/zh-tw/guide/head-tower/)執行的模型。 |
| `towerRuns.enabled` | `true` | 塔台服務：塔台是一次因事件而醒來、結束時留下交接筆記的執行。`false` 則保留常駐的塔台。讀不到或無法解析的檔案也視為開啟，server 會在它的 log 裡說明。 |
| `towerRuns.max` | 4 | 同時跑的 pi 執行上限。 |
| `towerRuns.headless` | `false` | 每個塔台 run 都是 sb server 的 `pi --mode rpc` 子行程，不佔窗格；塔台的分頁是只打一次字的 viewer。關閉時就是 0.84.0 的行為。見[無介面的 run](/pi-straw-boss/docs/zh-tw/reference/how-it-works/the-sb-server/#無介面的-run)。 |
| `towerRuns.pi` | 無 | 無介面 run 用的 pi CLI 檔案，用在 server `PATH` 上的 `pi` 不是要用的那個時。 |
| `towerRuns.modelBreaker` | 關閉 | [模型斷路器](/pi-straw-boss/docs/zh-tw/guide/model-breaker/)：塔台或主塔台的執行若第一次模型呼叫就失敗，立即結束；同一個供應商連續這麼多次這類失敗（`true` 是 3；1 到 5），就暫停在它上面啟動新的塔台與主塔台執行，直到試探的執行成功。事件留在佇列裡。供應商未被暫停時，塔台可重試五次而不計當機；之後的失敗則計為當機。明確設為 `false` 或 `0` 時關閉；未設定此鍵時，有備援就預設為 3，沒有備援就關閉。每次執行開始時讀取。 |
| `towerFallback.model` | 無 | 斷路器暫停塔台自己模型的供應商時，塔台執行改用的模型。要寫成 `provider/model-id`，且供應商與被暫停的不同：Pi 只在該供應商上找它。寫法不對，或工作區裡還沒有執行回報過被暫停模型的供應商時，不會用備援，塔台卡片會說明原因。未設定時沒有備援，執行會等待。 |
| `towerFallback.headModel` | `towerFallback.model` | 主塔台的備援模型。 |
| `towerFallback.perHour` | 4 | 最近一小時內最多啟動幾個備援執行（0 到 1000）；達到上限時塔台等待。server 在啟動 Pi 前先把名額記在 `tower-fallback.json`，重啟後仍保留。配額紀錄不可信或寫入失敗時，不用備援。 |
| `towerFallback.perDay` | 24 | 最近 24 小時內最多啟動幾個備援執行。 |
| `towerFallback.usageCeiling` | 無 | 百分比（1 到 100）：Claude 的 7 天用量達到或超過它時，不啟動備援執行。它需要狀態資料夾裡的 `claude-usage.json`，sb 只讀不寫，要由你自己的工具寫入 `7d`（已用比例，0 到 1）、`at`（讀取時間），以及可省略的 `7d_reset`（重置時間），後兩者以 epoch 秒表示。讀數缺漏、時間在未來、超過 6 小時或已過重置時間時，也會擋下備援。見[指南](/pi-straw-boss/docs/zh-tw/guide/model-breaker/#設定-claude-用量上限)。 |
| `integration` | `on`（在 `STRAW_BOSS_DESK=1` 下為 `off`） | `off` 會在這台電腦上關掉[合併火車](/pi-straw-boss/docs/zh-tw/guide/merge-train/)。開啟是 `on`、`true`、`1` 或 `yes`；關閉是 `off`、`false`、`0` 或 `no`。任何其他值，以及讀不到的檔案，都會把它關掉並發出通知。 |
| `locale` | 取自環境變數 | sb 的語言，`zh-TW` 或 `en`：替身、主塔台的名稱、塔台提示、執行寫的卡片，以及 `/boss` 指令。沒有設定時由 `LC_ALL`、`LC_MESSAGES` 或 `LANG` 決定，否則用系統語言。用 `/boss locale` 設定。見[語言](/pi-straw-boss/docs/zh-tw/reference/how-it-works/the-sb-server/#語言)。 |
| `stallWatch.enabled` | `true` | [停滯監看](/pi-straw-boss/docs/zh-tw/guide/process-hygiene/#停滯監看)：pi session 看起來卡死時，sb server 會告訴該工作區的塔台，但絕不停掉那個 session。`false` 關閉。`stallWatch` 的每個鍵每分鐘讀一次，改了不必重啟。 |
| `stallWatch.cpuPercent` | 75 | 占用單一核心多少算是滿載，10 到 100，以 `cpuMinutes` 內的平均計算。某一分鐘低於它的一半就算平靜，計數重新開始。歷史很長的正常 session 工作時，某一分鐘也可能超過這個值（實測兩個分別是 73 和 83）；它和卡死的差別在於還在寫 session 檔，所以調低這個值幫助不大，還可能誤報。 |
| `stallWatch.cpuMinutes` | 5 | pi 連續幾分鐘都不平靜、平均達到 `cpuPercent` 以上，session 檔又沒有寫入，才通報。其中某一分鐘略低於門檻不會讓計數重新開始。`0` 關閉這個訊號。 |
| `stallWatch.silentMinutes` | 30 | pane 顯示工作中，但 session 檔沒有寫入、也沒有進行中的工具呼叫，最多容許連續幾分鐘。session 有了回應並開始工具呼叫，就算恢復。`0` 關閉這個訊號。 |
| `stallWatch.missingMinutes` | 3 | 還活著的 pi 最多可以連續幾分鐘不在 pi-intercom 的清單裡；server 重啟後的寬限也是這個數字。`0` 關閉這個訊號。 |
| `stallWatch.remindMinutes` | 60 | 事件通報後多久發第一次提醒；之後每次等待加倍，最長 8 小時。訊號消失期間不發提醒。`0` 不提醒。 |
| `capacity.budget` | 無 | 這項預算不影響 swap 或記憶體 PSI 門檻。這台裝置的產能點數（大於 0，至多 1000），供工作看板上的[裝置產能](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/#裝置產能)使用：sb server 拿主智慧體執行中工作所用的點數（todo 的 `metadata.points`）和最小的可接 todo 跟它比，空位持續 10 分鐘就通知塔台。沒設時照樣顯示數字，只是不標產能閒置。每分鐘讀一次。在無人值守的裝置上，它也依點數放行 `worker` 子智慧體，每次派出時重讀，所以改了立即生效；沒設就不擋。有人值守的裝置從不擋工作者。在無人值守的盒子上，控制端的常駐主智慧體可以把它上下調整至多 2 點（`capacity_adjust`）；改動這個數字會讓該調整作廢。 |
| `capacity.max` | 無 | 在無人值守的盒子上，常駐主智慧體的 `capacity_adjust` 最多能把工作者上限調高到多少（大於 0 的點數，至多 1000）；它從不調低你自己的 `capacity.budget`。沒設時上限最多到 `capacity.budget` + 2。每次放行時重讀。 |
| `capacity.staleMinutes` | 120 | 在有人值守的裝置上，手上有未完成 todo 的主智慧體什麼都沒動多久，sb server 就送它[停滯提醒](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/#裝置產能)；一直沒動，每過這麼久就再提醒一次，主智慧體可以把提醒延後。整數分鐘，1 到 1440，其他值一律用預設。每分鐘讀一次。 |
| `capacity.staleUnattendedMinutes` | 30 | 無人值守裝置上的同一段時間。 |
| `capacity.jobThreads` | 自動 | 每項子代理工作可用的執行緒數：核心數除以重型工作名額，無條件捨去，最少 1 條。填正整數可指定條數，填 0 則不匯出執行緒變數。工具已有的設定優先。 |
| `capacity.heavySlots` | 自動 | 這台機器的[重型工作名額](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/#裝置產能)：測試、建置、型別檢查與瀏覽器執行在執行期間各佔一個，其餘的等候。預設每 4 核心且有 12 GiB 記憶體算一個名額，最少 1 個、最多 8 個；amber 時少一個生效，red 時只剩一個。填 64 以內的整數可指定名額；填 0 關閉名額（已在等的指令這時不佔名額直接執行），執行緒數這時按預設名額計算。每次查看時讀取。 |
| `capacity.heavy` | 無 | `{ "add": ["<regex>"], "skip": ["<regex>"] }`：在內建表格之外也算重型工作（當作建置）的指令片段，例如專案自己的測試腳本；或表格雖列出、卻不該算的片段。每個片段（指令在 `&&`、`\|\|`、`;`、`\|` 與換行處切開）把字詞以一個空格接起來比對。編譯不過的正規表示式會被略過。 |
| `capacity.workerNice` | 10 | `worker` 子代理在 macOS 與 Linux 上啟動時的 CPU nice 值，讓它的建置和測試在負載高時讓給 sb server、塔台和你自己的 session（[子代理宿主](/pi-straw-boss/docs/zh-tw/reference/how-it-works/the-subagent-host/)）。整數，0 到 19；0 表示關閉；其他值都當作 10。每次啟動時讀取。Windows 和其他代理不會被調降。 |
| `link.relay` | 無 | 新的 [Straw Link](/pi-straw-boss/docs/zh-tw/guide/straw-link/) 團隊預設使用的 relay。 |
| `link.trust` | 每個裝置都是 `reply` | 這台電腦對每位隊友裝置的信任程度：`reply`、`forward` 或 `dispatch`。 |
| `jobs` | 無 | 在無人值守的盒子上，它為以 `dispatch` 信任的控制者執行的[連結工作](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/#連結工作與證據查詢)：`{ "<name>": { "repo", "argv", "class"?, "points"?, "timeoutMin"?, "summary"?, "keep"? } }`。`repo` 是隊伍的專案資料夾，或其中同名的資料夾；`argv` 不經 shell，透過 `class`（`test`、`build`、`browser`；預設 `test`）的重型槽位執行；`points`（預設 1，至多 10）計入 `capacity.budget`；`timeoutMin`（預設 60，至多 1440），從拿到重型槽位時起算；`summary` 是結果行的正規表示式；`keep: true` 保留 worktree。控制者唯一能給的輸入是 `ref`。每次使用時重讀。 |
| `evidence` | 無 | 在握有資料庫存取權的裝置上，它為隊友執行的[證據查詢](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/#連結工作與證據查詢)：`{ "requesters": "team" \| ["<device id>"], "targets": { "<name>": { "argv", "stdin"?, "approve"?, "timeoutSec"?, "maxBytes"? } } }`。`stdin` 是 `query`（預設）或 `file`（查詢寫進 `query.sql`，路徑取代 `argv` 裡的 `{file}`）；`approve` 是 `standing`（預設：你的常駐主智慧體閱讀每個查詢，30 分鐘後轉到你的清單）、`boss` 或 `auto`（只搭配唯讀登入）；`timeoutSec` 預設 300，`maxBytes` 預設 1 MiB。sb 不過濾 SQL：`argv` 裡的登入才是防線；絕不要宣告正式環境目標，也不要在這裡放憑證。有目標時裝置會列出 `serves:evidence`；無人值守的裝置一個都不提供（盒子不給資料庫存取權）。 |
| `subagentNudge.idleMinutes` | 10 | [sb 子代理宿主](/pi-straw-boss/docs/zh-tw/reference/how-it-works/the-subagent-host/)的子智慧體回合結束、還沒交回結果，閒置多久後 sb 會請它收尾；提醒經由子智慧體自己的 pi 送出，絕不打進輸入框裡未送出的文字。互動式子智慧體與常駐專家一律不提醒；自動結束的子智慧體也不提醒，因為新的一回合會讓它當成完成關閉，改為告訴父 session。可用小數；`0` 關掉提醒。最多每 15 秒讀一次。 |
| `subagentNudge.max` | 2 | 同一個 run 最多提醒幾次，1 到 10，每段閒置一次。最後一次之後又閒置那麼久，就告訴父 session 一次，不再提醒。 |
| `worktrees.prune` | `report` | 主伺服器每 15 分鐘檢查一次；本機時間 06:30 起，若當天清單還不存在，就把閒置 Git 工作樹清單寫入 `<state>/worktrees/YYYY-MM-DD.json`，保留 14 天。設為 `apply` 才會一併嘗試刪除，`off` 則關閉排程。 |
| `ledger.janitor` | 無 | 主塔台每日清掃時要執行的 ledger janitor，填執行檔的絕對路徑。未設定就不執行外部 janitor。 |
| `link.delegate` | 無 | `{ device, owner? }`：在有人值守的裝置上，符合條件的核准卡片會先交給這位隊友的裝置，也可指定該裝置上的主智慧體。無人值守時改讀政策檔的 `delegate`。 |

頁面與 `/boss link` 指令會自己寫入 `link` 區段的 `teams`；只有要修復時才手動編輯。
在無人值守裝置上，改由 root 擁有的 `/etc/straw-link/policy.json` 提供團隊與信任，`link` 區段會被忽略。

優先級設在待辦上，不設在 `config.json`：`metadata.priority` 可填 `low`、`normal`（預設）、`high` 或 `urgent`。
本機產能檔案會一併保留優先級、`metadata.ticket`（工單編號）和 `metadata.labels`（工單標籤）；這些欄位都不會改變點數預算。有人值守的電腦滿載時，優先級決定 `worker` 啟動佇列的順序；這個閘門沒有設定項。

## 專案的 `apps.json`

專案在主 checkout 根目錄的 `.straw-boss/apps.json`（第一個不存在時用 `.claude/straw-boss/apps.json`）描述它的 app。repository 的每個 worktree 都讀這份檔案，不讀自己那份（submodule 的 linked worktree 讀它所屬專案的那份），改了立刻生效：某個 app 的 `integration` 打開後，session 在下一次執行就有 `train_car`，不必重新載入；已經出發的火車則保留它出發時的設定。
主智慧體依 app 拆分工作時會讀它，合併火車則讀它的 `integration` 欄位。
沒有這個檔案時，只含一個程式碼庫的儲存庫自己就是唯一的 app。
設了 `integration.budget`，每節車廂都要有 `risk:`。輕、中、重各計 1、2、4 點。前 `minCars` 節（預設 4）不受點數限制；超過才檢查總點數與重車上限 `maxHeavy`（預設 1）。`maxCars` 是節數上限：有預算時預設 32，沒有則預設 4。在 app 設定 `budget: null` 可停用繼承的預算。各 app 可覆寫專案設定；`maxWaitMin: 0` 表示車道一空就發車。


```json
{
  "integration": { "skill": "integrate", "maxCars": 4, "maxWaitMin": 60 },
  "apps": [
    {
      "name": "api",
      "dir": "apps/api",
      "match": ["backend", "rest api"],
      "integration": { "base": "develop", "stages": ["merge", "deploy"], "accept": ["e2e"], "targets": { "test-env": "auto" } }
    }
  ]
}
```

[`prompts/apps-config.md`](https://github.com/wayne930242/pi-straw-boss/blob/main/prompts/apps-config.md) 說明每個欄位。

## 環境變數

在 `herdr server` 與它啟動的 session 的環境裡設定這些。

| 變數 | 做什麼 |
| --- | --- |
| `PI_STRAW_BOSS_HOST` | `sb` 或 `off`；優先於 `host.json` 的宿主設定。 |
| `PI_CODING_AGENT_DIR` | pi 的 agent 資料夾，狀態資料夾 `straw-boss/` 就在裡面。預設 `~/.pi/agent`。 |
| `STRAW_BOSS_INTEGRATION` | `off` 或 `on`：合併火車的開關。非空值優先於 `config.json` 裡的 `integration`。 |
| `STRAW_BOSS_DESK` | `1` 表示自己顯示頁面的桌面 shell：GUI 不開瀏覽器，合併火車除非你設為開啟，否則是關的。見[桌面模式](/pi-straw-boss/docs/zh-tw/reference/how-it-works/the-sb-server/#桌面模式up---dir)。 |
| `STRAW_BOSS_ASCII` | `1` 讓塔台的常駐 pane 只用 ASCII 繪製。`NO_COLOR` 與 `TERM=dumb` 會去掉它的顏色。 |

## 其他檔案

- **子代理宿主：** `<agent dir>/straw-boss/host.json` 可設 `{ "host": "sb" }` 或 `{ "host": "off" }`，沒有時讀 `~/.pi/agent/straw-boss/host.json`。環境變數與設定檔都未指定時，宿主預設開啟。
- **禪的音樂：** 音訊檔放在 `~/.pi/agent/straw-boss-music/`。見[瀏覽器檢視](/pi-straw-boss/docs/zh-tw/guide/browser-view/#禪)。
- **擴充套件寫入什麼：** 見[它寫入什麼](/pi-straw-boss/docs/zh-tw/reference/how-it-works/what-it-writes/)。
