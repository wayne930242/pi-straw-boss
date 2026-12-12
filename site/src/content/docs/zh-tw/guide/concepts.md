---
title: 概念
description: 聊天者、主智慧體、塔台、主塔台、每一種智慧體與 run，以及它們怎麼溝通。
---

pi-straw-boss 為你跨 Herdr 分頁執行的智慧體，建立一套輕量的指揮鏈。
加入是自動的；指揮鏈要靠掙得。

![裝了 pi-straw-boss 的 Herdr：側邊欄的網檢視列出每個工作區、塔台、主智慧體與子智慧體，旁邊是一個正在工作的主智慧體](/pi-straw-boss/docs/img/herdr-window.png)

## 誰是誰

```mermaid
flowchart TD
  you(["你"]) -->|"/boss head"| head["主塔台<br/>每台電腦一座"]
  head -->|tower_send| tower["塔台<br/>每個工作區一座"]
  tower -->|boss_open_main| main["主智慧體<br/>每個分頁一位"]
  tower -->|boss_open_main| train["火車"]
  chatter["聊天者"] -.->|boss_promote| main
  main -->|call_tower| tower
  main -->|subagent| sub["子智慧體<br/>種類見下表"]
```

| 角色 | 是誰 | 做什麼 |
| --- | --- | --- |
| **聊天者** | Herdr 分頁裡的每個 pi，從啟動起就是 | 自己工作。分頁裡有主智慧體時，派出子智慧體之前要先告訴主智慧體。 |
| **主智慧體** | 每個分頁一個：最先升任的聊天者，或用 `/boss` 接手的你 | 規劃、派出工作者、檢查他們的結果，並在合併或部署之前問你。 |
| **塔台** | 每個工作區一座，在自己的分頁裡並釘在最前面 | 協調自己工作區的各個主智慧體與其他塔台，並為沒有 session 負責的工作開一個帶新主智慧體的分頁。它從不問你。 |
| **主塔台** | 每台電腦一座，不屬於任何專案 | 接收你的指示，並把每項指示交給負責的工作區的塔台。見[主塔台](/pi-straw-boss/docs/zh-tw/guide/head-tower/)。 |
| **火車** | 每列合併火車一個，名為 `train <MMDDx>`，由塔台開出 | 合併一批審查過的分支，然後結束。見[合併火車](/pi-straw-boss/docs/zh-tw/guide/merge-train/)。 |
| **子智慧體** | 用 Straw Boss 的 `subagent` 啟動的，或 Herdr worktree 工作區裡的 session | 不會加入網。由啟動它的 session 代為發言，各檢視也把它列在該 session 底下。如果工作者還沒回報就消失，啟動它的 session 會收到一次失敗結果，再決定是否用 `subagent_resume` 接續。[自動救回只適用於已停用的舊宿主](/pi-straw-boss/docs/zh-tw/reference/how-it-works/orphaned-subagents/#死掉的子智慧體會被救回)。 |

在這些角色之間切換的 `/boss` 指令與工具，見[指令](/pi-straw-boss/docs/zh-tw/reference/commands/)。

### 升任

- 工作變多的智慧體（好幾個步驟、派出工作者、涉及不只一個 app）會呼叫 `boss_promote`。
- 派出子智慧體的聊天者會先被自動升任；建立第一個待辦的聊天者也一樣（用 `todo` 或 `flow` 展開）。
- 聊天者收不到給主智慧體的提醒（閒置提醒、欠回覆、停滯與產能通知）。
- 一個分頁只有一位主智慧體，除了你用 `/boss` 之外，沒有人能接手它。
- 主智慧體永不降級；它的 session 結束後，該分頁就沒有主智慧體，直到有聊天者升任。

### 輪替主智慧體的 session

想要一個乾淨上下文的主智慧體，用 `boss_rotate` 在自己的窗格輪替 session：窗格、分頁、名稱、種類與主題都不變，新 session 從舊 session 寫好的交接檔與待辦清單開始。
適合在一個主題做完時用，或上下文亂了但待辦還清楚時用。`boss_handover` 則是在另一個分頁開出接班者。
這個 session 不能還有東西在跑：它的子智慧體、monitor、迴圈或 watch 還在跑時，輪替會被拒絕。

### 交接工單

保留待辦 `metadata.ticket` 裡的工單編號。改標題不會解除工單連結。
主智慧體寫交接檔前，先只帶 `reason` 呼叫 `boss_handover` 或 `boss_rotate`。若只移交一部分工作，`boss_fork` 就只檢查移走的待辦。
若已註冊 `team_work` 工具，三者都會提醒交出工作的主智慧體用 `team_work handoff` 為未完成的工單留紀錄；在筆記裡提到別張工單，不會把它算進來。
只有你在 `team_work` 確認後，紀錄才會貼到工單上。

### 塔台何時開

智慧體開始互相衝突時，塔台會在自己的分頁裡開啟：

- 有聊天者派出子智慧體，或有智慧體自己升任；
- 某個工作區有兩個已加入的 session，而另一個工作區已有塔台；
- 你輸入 `/boss tower`。

主智慧體與塔台同進退：塔台開啟時，會升任每個分頁最早的聊天者；塔台結束時，會把每位主智慧體退回聊天者（它們的子智慧體留著）。

## 種類

主智慧體與子智慧體各有一個**種類**，在[瀏覽器檢視](/pi-straw-boss/docs/zh-tw/guide/browser-view/)與 Herdr 側邊欄裡，顯示為名稱旁的字詞與單位的圖示。
[圖示](/pi-straw-boss/docs/zh-tw/guide/icons/)畫出每個圖示，並列出側邊欄的字形。

### 主智慧體的種類

主智慧體用 `boss_duty` 設定自己的種類。

| 種類 | 用途 | 圖示 |
| --- | --- | --- |
| `coordinator`（預設，GUI 稱協調者） | 規劃並派工 | 舵輪 |
| `integrator`（整合員） | 一個專案的[合併火車](/pi-straw-boss/docs/zh-tw/guide/merge-train/) | 兩支箭頭匯合 |
| `standing`（值守） | 負責某個系統或機器，沒有終點 | 燈塔 |
| *火車*（是角色，不是 `boss_duty` 的種類） | 一列合併火車 | 火車頭 |

GUI 把 `standing` 顯示為「值守」（英文是 on watch）；本頁其餘處沿用程式碼裡的字。

### 子智慧體的種類

Straw Boss 從子智慧體啟動時使用的角色名稱辨認它的種類。
Straw Boss 隨附下列角色；各角色負責什麼，以它自己的定義為準。

| 種類 | 角色名稱 | 典型工作 | 圖示 |
| --- | --- | --- | --- |
| `worker`（工作者） | `worker` | 實作一項任務 | 扳手 |
| `worker`（工作者） | `isolated` | 隔離者：不載入技能或使用者全域 AGENTS.md，保留專案指示 | 扳手 |
| `worker`（工作者） | `designer` | 繪製設計稿，經本人確認後才交付實作 | 扳手 |
| `worker`（工作者） | `writer` | 撰寫或修改文章，不跑建置或測試 | 扳手 |
| `scout`（偵察） | `scout` | 調查並回報 | 望遠鏡 |
| `planner`（規劃） | `planner` | 規劃與設計 | 鉛筆加尺 |
| `reviewer`（審查） | `reader` | 以初讀者的身分指出讀不懂的段落，不改稿 | 放大鏡 |
| `reviewer`（審查） | `reviewer`、`media-tester`、`visual-tester`、`adversarial-reviewer` | 審查變更，或檢查畫面 | 放大鏡 |

其他角色名稱仍是一般的子智慧體。

主智慧體不必先寫計畫就能派出任何一種；它的提示要它在每個工作者出發前先開一個 todo。
工作者沒有數量上限。有人值守的電腦滿載時，工作者可能要排隊；作者只有在記憶體狀況還不容許解除紅燈時才排隊。無人值守的電腦則檢查 `capacity.budget`；作者算 0.25 點。偵察、規劃與審查一律不擋。

### 用 boss_watch 盯著一件事

主智慧體或火車用 `boss_watch` 請 sb server 盯著網裡的一個單位：帶著 monitor 和 todo 的主智慧體、一列火車、另一個子智慧體，或隊友裝置的 `link:` 鍵。
監看盒子的 `link:<short>` 時，`activeMinutesAgo` 顯示主智慧體上次有動作是幾分鐘前。即使看板文字好幾個小時沒改，主智慧體仍可能正在工作。盒子沒有回報活動時間時，不會顯示這一欄。
單位改變狀態、停滯、閒置或結束時，server 用一行字叫醒主智慧體；不再派子智慧體盯，主智慧體也不在自己的輪次裡查看。

- `key`：單位的 session id 或它在網裡的鍵；
- `quiet` 與 `idle`（`30m`、`2h`；至少 `1m`）：在意停滯或閒置時才需要；
- `until`：盯多久（值守主智慧體預設 `48h`，其餘預設 `6h`；上限均為 `48h`）；`stop: true` 結束盯守，不給鍵就列出你的盯守。

每個盯守每分鐘最多送一則，只送最新的狀態，每個 session 每小時最多 12 則；主智慧體在工作時，訊息等這一輪結束再送。
盯守存在 sb server 裡，所以 `/reload` 和 server 重啟之後都還在。
`boss_watch` 需要開啟塔台執行（`towerRuns.enabled`），因為送出那一行的是工作區的塔台身分。

0.83.0 讓 `watchdog` 子智慧體與 `cli.mjs watch` 退休。
規則見[盯守](/pi-straw-boss/docs/zh-tw/reference/how-it-works/the-role-pack/#盯守)。

### 用 boss_pair 開審查串

要審查的變更不再每個發現都經過主智慧體一次。主智慧體在派工前用 `boss_pair` 把一個 worker 和一個 reviewer 配成一對，兩份任務說明都由它寫，並在兩個任務裡各放一行 `Thread: T<n>`。
兩個子智慧體透過 sb server 在這個串上互相貼文（`thread_post`、`thread_wait`），主智慧體只在串關閉時被它們的兩份結果叫醒。

- `worker` 與 `reviewer`：主智慧體接著交給 `subagent` 的名稱；
- `rounds`：這個串允許幾輪修正，1 到 3（預設 3）。

只有 reviewer 貼 `fix`（每則一輪修正）與 `done`（它的核准，會關閉這個串）；任一成員都可以貼 `blocked`，同樣會關閉它。
超過輪數上限的 `fix`、2 小時沒有貼文，或某個成員在沒有關閉的情況下結束，server 都會把串關成 `blocked`。
只有主智慧體配成對的兩個子智慧體從第一次執行起拿到串的工具；其他子智慧體，以及別的主智慧體的子智慧體，都沒有。
`board_read {only:"threads"}` 列出主智慧體的串，帶 `thread` 的 `board_read` 顯示一個串的貼文。
規則見[審查串](/pi-straw-boss/docs/zh-tw/reference/how-it-works/the-role-pack/#審查串)。

## 塔台怎麼運作

塔台是 [sb server](#sb-server) 的一項服務，不是一個長期活著的 pi。
server 每有事件，就在塔台的 pane 裡喚醒它跑一次 **run**：一個 pi session 做完事，再留下一份給下一次 run 的**交接筆記**。
只有 sb server 啟動並帶有 `--sb-run` 的 pi 能認領塔台或總塔台執行。在常駐窗格手動開啟的 pi，以及繼承該窗格的網頁聊天 session，都保留原有工具，不會收到塔台簡報或閒置提醒。要聯絡塔台，請用 GUI 訊息框、`/boss tower` 或 `/boss head`。
塔台閒下來、又沒有卡片在等你時，它的 pane 就會關掉；下一個事件、你的訊息或新的卡片會再把它打開（[pane 何時關閉](/pi-straw-boss/docs/zh-tw/reference/how-it-works/the-sb-server/#pane-何時關閉)）。

```mermaid
flowchart TD
  ev(["事件"]) --> q["塔台佇列"]
  q --> who{"誰送來的？"}
  who -->|"你"| boss["老闆對話<br/>接續你上次的 session"]
  who -->|"這台的 session"| event["事件 run<br/>全新的 session"]
  who -->|"隊友的裝置"| ally["隊友 run<br/>全新的 session"]
  boss --> done(["tower_done<br/>交接筆記，然後待命"])
  event --> done
  ally --> done
```

| run | 為誰喚醒 | 說明 |
| --- | --- | --- |
| **事件 run** | 需要處理的事件，例如 `blocked` 呼叫、車廂單、相互衝突的預告、塔台開出的主智慧體回報，或一則通知 | 從新的 session 開始；交接筆記帶過重要的事。 |
| **老闆對話** | 你的訊息：`/boss tower <prompt>` 或 GUI 的輸入框 | 接續你上次與該塔台的 session。 |
| **隊友 run** | 隊友的 [Straw Link](/pi-straw-boss/docs/zh-tw/guide/straw-link/) 訊息 | 以發送者的信任等級工作；GUI 顯示為「隊友 run」。 |

必須比一次 run 活得久的東西，放在塔台的記憶裡：你的長期指示、你的決定，以及它記下對你的等待事項。
塔台只能提議長期指示或決定，要等你確認才生效。
見[塔台記憶](/pi-straw-boss/docs/zh-tw/reference/how-it-works/the-sb-server/#塔台記憶)。

打開 `towerRuns.headless`（0.85.0 預設關閉）後，run 是以 RPC 模式執行、由 server 直接帶起的 pi 子行程，不佔窗格。塔台的分頁這時是 viewer：顯示 run 的即時文字、收你的話，但啟動之後不會再有人往裡面打字。沒有 viewer 時，通訊會顯示 run 的文字，這台電腦的網頁可以回答它的對話框。
沒人工作的工作區不開分頁，主塔台轉送過去的通知會安靜地等下一個 run。
你照樣在 main 自己的窗格裡和它對話；主塔台的 viewer 是給 zen 或偷懶模式用的，在那裡打 `@<workspace> <text>` 可以直接找到某個塔台。

## 溝通

主智慧體只用 `call_tower` 向它的塔台發訊息，而且只在三種時機：

| `why` | 時機 | 例子 |
| --- | --- | --- |
| `milestone` | 有東西落地 | 一個分支合併了 |
| `shared` | 在它更動分頁之外的東西之前 | port、資料庫、共用分支、部署目標 |
| `blocked` | 它在等分頁之外的某人 | 一項決定、一個部署時段 |

例行進度和預告會記入日誌，不會叫醒塔台。用 `/boss board log` 查看。

- **`tower_list` 與 `tower_send`**：塔台列出每個工作區的塔台，並寫給其中一座或全部。沒有塔台的工作區，改由它的主智慧體接收，再不然由它的聊天者。
- **`boss_broadcast`**：發給一個分頁、一個工作區、所有塔台或所有 session 的訊息。
- 每則這類訊息，開頭都有一段由程式寫的標頭：誰發的、什麼角色、發給誰，以及是否期待回覆。見[塔台之間的對話](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/#塔台之間的對話)。

## 塔台知道什麼

- **工作看板。** 主智慧體的那一行就是它的 todo 清單與名稱，存在它的產能檔裡；沒有人手寫它（`board_set` 在 0.134.0 拿掉了，它的延後提醒改為 `boss_snooze`）。塔台用 `board_read` 看進度，每位主智慧體一行；用 `level:"query"` 依名稱、主題、工單或程式庫縮小範圍，或用 `level:"detail"` 加 `name` 讀一列的明細。隊友只看得到自動項目的名稱與進度。老闆的主塔台頁面把自動項目中未完成的 todo 畫成計畫：依依賴分成步驟，每項 todo 的狀態寫成文字，標出負責者（連到那個智慧體的 session，附「切過去」），以及它在等誰、等到何時。隊友永遠拿不到計畫。見[工作看板](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/#工作看板)。
- **摘要。** 自上一次 run 以來，它的工作區裡的加入、子智慧體啟動與改名；讀進來一次後就清掉。
- **它的記憶。** 見上文。
- **儀表板。** 塔台分頁裡的即時畫面，顯示誰加入了，以及他們與他們的子智慧體正在做什麼。

塔台為某個請求開出的主智慧體，完成時會回報給發送者與塔台，等它裡面沒有東西在跑，塔台就用 `boss_close_main` 把它關掉。

## sb server

每台電腦一個背景程序，也就是 sb server，負責執行塔台、提供瀏覽器檢視，並持有 Straw Link 連線，所以它們都不依賴哪個 pi session 剛好在跑。
任何 pi session 在它沒在跑時都會把它啟動。
`/boss server` 會顯示它，`boss_server` 讓智慧體讀它的 log，或附上理由把它重新啟動。
見 [sb server](/pi-straw-boss/docs/zh-tw/reference/how-it-works/the-sb-server/)。

## 整理工作

Straw Boss 也會整理分頁，預設在符合條件的子智慧體閒置 10 分鐘後提醒收尾；工作者消失時會通知啟動它的 session，並會清理殘留程序（[程序衛生](/pi-straw-boss/docs/zh-tw/guide/process-hygiene/)）。

完整規則見[角色與塔台](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/)。
