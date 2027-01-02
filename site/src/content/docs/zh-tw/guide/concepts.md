---
title: 概念
description: 聊天者、主 agent、塔台、主塔台、每一種 agent 與 run，以及它們怎麼溝通。
---

pi-straw-boss 為你跨 Herdr 分頁執行的 agent，建立一套輕量的指揮鏈。
加入是自動的；指揮鏈要靠掙得。

![裝了 pi-straw-boss 的 Herdr：側邊欄的網檢視列出每個工作區、塔台、主 agent 與子 agent，旁邊是一個正在工作的主 agent](/pi-straw-boss/docs/img/herdr-window.png)

## 誰是誰

```mermaid
flowchart TD
  you(["你"]) -->|"/boss head"| head["主塔台<br/>每台電腦一座"]
  head -->|tower_send| tower["塔台<br/>每個工作區一座"]
  tower -->|boss_open_main| main["主 agent<br/>每個分頁一位"]
  tower -->|boss_open_main| train["火車"]
  chatter["聊天者"] -.->|boss_promote| main
  main -->|call_tower| tower
  main -->|subagent| sub["子 agent<br/>種類見下表"]
```

| 角色 | 是誰 | 做什麼 |
| --- | --- | --- |
| **聊天者** | Herdr 分頁裡的每個 pi，從啟動起就是 | 自己工作。分頁裡有主 agent 時，派出子 agent 之前要先告訴主 agent。 |
| **主 agent** | 每個分頁一個：最先升任的聊天者，或用 `/boss` 接手的你 | 規劃、派出工作者、檢查他們的結果，並在合併或部署之前問你。 |
| **塔台** | 每個工作區一座，在自己的分頁裡並釘在最前面 | 協調自己工作區的各個主 agent 與其他塔台，並為沒有 session 負責的工作開一個帶新主 agent 的分頁。它從不問你。 |
| **主塔台** | 每台電腦一座，不屬於任何專案 | 接收你的指示，並把每項指示交給負責的工作區的塔台。見[主塔台](/pi-straw-boss/docs/zh-tw/guide/head-tower/)。 |
| **火車** | 每列合併火車一個，名為 `train <MMDDx>`，由塔台開出 | 合併一批審查過的分支，然後結束。見[合併火車](/pi-straw-boss/docs/zh-tw/guide/merge-train/)。 |
| **子 agent** | 用 Straw Boss 的 `subagent` 啟動的，或 Herdr worktree 工作區裡的 session | 不會加入網。由啟動它的 session 代為發言，各檢視也把它列在該 session 底下。如果工作者還沒回報就消失，啟動它的 session 會收到一次失敗結果，再決定是否用 `subagent_resume` 接續。[自動救回只適用於已停用的舊宿主](/pi-straw-boss/docs/zh-tw/reference/how-it-works/orphaned-subagents/#死掉的子-agent-會被救回)。 |

在這些角色之間切換的 `/boss` 指令與工具，見[指令](/pi-straw-boss/docs/zh-tw/reference/commands/)。

### 升任

- 工作變多的 agent（好幾個步驟、派出工作者、涉及不只一個 app）會呼叫 `boss_promote`。
- 派出子 agent 的聊天者會先被自動升任；建立第一個待辦的聊天者也一樣（用 `todo` 或 `flow` 展開）。
- 聊天者收不到給主 agent 的提醒（閒置提醒、欠回覆、停滯與產能通知）。
- 一個分頁只有一位主 agent，除了你用 `/boss` 之外，沒有人能接手它。
- 主 agent 永不降級；它的 session 結束後，該分頁就沒有主 agent，直到有聊天者升任。

### 指定新主 agent 的模型

想讓另一位主 agent 用指定的模型審查工作時，在 `boss_fork` 帶上完整的模型 ID，例如 `model: "openai-codex/gpt-6.3-astra"`。
塔台呼叫 `boss_open_main` 時會帶上同一個 ID，重試也不變。
兩個工具都會檢查各自可用且已認證的模型，找不到指定的 ID 時會列出相近的選項。
只有沒指定模型時，才會用 pi 的預設模型。

### 待辦已經移走，卻沒看到新分頁

在原分頁或接班者的分頁，把原本回傳的完整 session id 填入 `boss_fork {"fork":"<id>"}` 查詢。
查詢不會通知塔台。
如果請求停滯，等塔台復原後，照查詢結果列出的指令重試一次。
如果顯示 `ambiguous`，先跟塔台核對原本的 session 和窗格。
看到 `opened` 時，還要等新主 agent 匯入待辦；看到 `imported`，就能查到待辦的新編號。
請勿在原分頁接著做已移走的待辦。

### 輪替主 agent 的 session

`boss_rotate` 讓主 agent 開一個全新的 session，留在原本的 pi 程序、窗格與分頁。
名稱、種類與主題都不變；若要在另一個分頁開接手者，改用 `boss_handover`。
一般的 `/new`、`/resume` 或 `/fork` 不會把正在跑的工作交給切換後的 session。

1. 先只帶 `reason` 呼叫，確認有沒有未完成的工單要留交接紀錄。
2. 再帶 `reason` 和 `brief` 呼叫：在 `plan` 寫已定的計畫與限制，在 `next` 寫一個下一步及待辦編號。細節、檢查方式與驗證紀錄留在待辦。已有交接檔時，可用 `handoff` 取代 `brief`。
3. 結束回合。接手者要先核對身分、移交確認、待辦與仍在執行的工作，再下指示。若即時移交已還原待辦，就不要重複匯入。

已驗證、結果尚未送達的子 agent，以及監控和迴圈，可在各自的管理元件確認後跟過去。
`boss_watch` 監看項目、開著的對話框、排隊中的訊息、暫存的工作或未完成的火車步驟，仍可能擋下輪替。
完整的適用條件見[主 agent 自己輪替](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/#主-agent-自己輪替)。

尚未完成接手時，不要重跑工作或另外啟動子 agent。
sb 會先保留已驗證移交中的子 agent 結果；喚醒後，先處理暫存的使用者輸入，再處理排隊的工作。
只有 sb 提示時，才在同一個 pi 執行環境用 `/sb-rotate retry` 重試同一次移交；串流中提出的重試會等回合結束。
不要靠結束 pi 來處理未完成的移交：重新載入或失去執行環境後，只剩復原紀錄，不能直接重試。
保留兩份 session 檔，查核 `MonitorList`、`LoopList` 和仍在執行的子 agent；請塔台協助安排人工復原，再下指示或重新送出未送達的輸入。

### 換新的 pi 程序接著做

主 agent 若要釋出記憶體，`boss_rotate` 和 `/reload` 都會沿用原本的程序。請先更新待辦，只帶 `reason` 呼叫 `boss_handover`，寫好交接檔，再帶 `handoff` 和 `reason` 呼叫 `boss_handover`。接手者會在新分頁用新的 pi 程序接著做。

預設同一個 pi 程序跑滿 8 小時且占用至少 700 MB，或不論多久已占用至少 1,024 MB，sb 就會趁工作告一段落時提醒主 agent 交接。若連續兩小時都沒空檔，提醒會附在下一個本機回合。是否交接由主 agent 決定。用 `boss_snooze` 延後整個主 agent 的提醒時，這則提醒也會延後。要調整門檻，可在 `~/.pi/agent/straw-boss/config.json` 設定 `"longRun": { "hours": 8, "mb": 700, "anyAgeMB": 1024 }`；要關閉提醒，設為 `"longRun": { "enabled": false }`。

### 交接工單

保留待辦 `metadata.ticket` 裡的工單編號。改標題不會解除工單連結。
主 agent 寫交接檔前，先只帶 `reason` 呼叫 `boss_handover` 或 `boss_rotate`。若只移交一部分工作，`boss_fork` 就只檢查移走的待辦。
若已註冊 `team_work` 工具，三者都會提醒交出工作的主 agent 用 `team_work handoff` 為未完成的工單留紀錄；在筆記裡提到別張工單，不會把它算進來。
只有在 `team_work` 確認後，紀錄才會貼到工單上。
sb 的提醒不會代貼，pi 的交接檔也不能代替工單上的留言。

接手者可用唯讀的 `team_work {"action":"pickup","ticket":"APP-42"}`，讀取上一次交接並核對分支的最新提交與受審提交是否仍和遠端相符。
`pickup` 不會認領工單；要認領一張尚未認領的工單才用 `start`，不要拿來找回原有的認領。
工單留言或轉述的測試結果都不能代替 ledger 親自記錄的指令執行。

### 塔台何時開

agent 開始互相衝突時，塔台會在自己的分頁裡開啟：

- 有聊天者派出子 agent，或有 agent 自己升任；
- 某個工作區有兩個已加入的 session，而另一個工作區已有塔台；
- 你輸入 `/boss tower`。

主 agent 與塔台同進退：塔台開啟時，會升任每個分頁最早的聊天者；塔台結束時，會把每位主 agent 退回聊天者（它們的子 agent 留著）。

## 種類

主 agent 與子 agent 各有一個**種類**，在[瀏覽器檢視](/pi-straw-boss/docs/zh-tw/guide/browser-view/)與 Herdr 側邊欄裡，顯示為名稱旁的字詞與單位的圖示。
[圖示](/pi-straw-boss/docs/zh-tw/guide/icons/)畫出每個圖示，並列出側邊欄的字形。

### 主 agent 的種類

主 agent 用 `boss_duty` 設定自己的種類。

| 種類 | 用途 | 圖示 |
| --- | --- | --- |
| `coordinator`（預設，GUI 稱協調者） | 規劃並派工 | 舵輪 |
| `integrator`（整合員） | 一個專案的[合併火車](/pi-straw-boss/docs/zh-tw/guide/merge-train/) | 兩支箭頭匯合 |
| `releaser`（發布者） | 整合後負責專案的[客戶部署](/pi-straw-boss/docs/zh-tw/guide/releaser/) | 火箭 |
| `standing`（值守） | 負責某個系統或機器，沒有終點；每個專案可有一位兼任統籌，協調該專案的主 agent | 燈塔 |
| *火車*（是角色，不是 `boss_duty` 的種類） | 一列合併火車 | 火車頭 |

GUI 把 `standing` 顯示為「值守」（英文是 on watch）；本頁其餘處沿用程式碼裡的字。

[專案統籌](/pi-straw-boss/docs/zh-tw/guide/project-lead/)是兼任協調工作的值守主 agent，也會確認哪些主 agent 可以收工。
不論專案有沒有統籌，每位主 agent 仍自行接下並驗收自己的工作。

### 子 agent 的種類

Straw Boss 從子 agent 啟動時使用的角色名稱辨認它的種類。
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

其他角色名稱仍是一般的子 agent。

宿主允許不帶待辦就派工，例如派出臨時偵察者。
若派的是主 agent 清單上的工作，請把待辦填入 `item`；見[交辦時怎麼分配檢查](/pi-straw-boss/docs/zh-tw/guide/quick-start/#交辦時怎麼分配檢查)。
工作者沒有數量上限。有人值守的電腦滿載時，工作者可能要排隊；作者只有在記憶體狀況還不容許解除紅燈時才排隊。無人值守的電腦則檢查 `capacity.budget`；作者算 0.25 點。偵察、規劃與審查一律不擋。

### 用 boss_watch 盯著一件事

主 agent 或火車用 `boss_watch` 請 sb server 盯著網裡的一個單位：帶著 monitor 和 todo 的主 agent、一列火車、另一個子 agent，或隊友裝置的 `link:` 鍵。
監看盒子的 `link:<short>` 時，`activeMinutesAgo` 顯示主 agent 上次有動作是幾分鐘前。即使看板文字好幾個小時沒改，主 agent 仍可能正在工作。盒子沒有回報活動時間時，不會顯示這一欄。
遇到阻礙、有人提問、工作停滯、閒置、離線、離開、完成或失敗時，伺服器會叫醒主 agent。
監控失敗、跨裝置等待結束、火車停下或失敗、監看到期，也會通知。
待辦完成、火車步驟通過，以及單位仍在工作時順利結束的監控等進度，會列在監看清單裡，下次通知時一併附上。
單位再度閒置時，若待辦和火車都沒有變化、底下也沒有東西結束，就不會再叫醒任何人。看不到待辦也看不到火車的單位，每次閒置都會通知。
若每次進度更新都要收到通知，請設 `everyChange: true`。

- `key`：單位的 session id 或它在網裡的鍵；
- `quiet` 與 `idle`（`30m`、`2h`；至少 `1m`）：在意停滯或閒置時才需要；
- `until`：盯多久（值守主 agent 預設 `48h`，其餘預設 `6h`；上限均為 `48h`）；`stop: true` 結束盯守，不給鍵就列出你的盯守。

每個盯守每分鐘最多送一則，只送最新的狀態，每個 session 每小時最多 12 則；主 agent 在工作時，訊息等這一輪結束再送。
盯守存在 sb server 裡，所以 `/reload` 和 server 重啟之後都還在。
`boss_watch` 需要開啟塔台執行（`towerRuns.enabled`），因為送出那一行的是工作區的塔台身分。

0.83.0 讓 `watchdog` 子 agent 與 `cli.mjs watch` 退休。
規則見[盯守](/pi-straw-boss/docs/zh-tw/reference/how-it-works/the-role-pack/#盯守)。

### 用 boss_pair 開審查串

啟用 sb 宿主後，用 `boss_pair` 保留兩個名稱。
主 agent 在兩份任務說明裡各寫一行 `Thread: T<n>`，先派出 worker。
測試還在排隊時，worker 要等測試本身的完成通知。貼 `note` 只回報進度，不會要求審查。
驗證通過後，worker 用 `thread_post` 貼 `review` 給 reviewer。
送審程式碼時，附上分支、提交編號和工作樹路徑。
送審文章時，`writer` 只要附上完稿路徑，不必先提交。
sb server 會叫醒開串的主 agent。以 T1 為例，主 agent 先讀 `board_read {thread:"T1"}`。
接著用 `subagent` 派工，填入保留的名稱、任務說明和串上最新的 `review` 值。
程式碼交給 `agent: "reviewer"`，文章則在作者的工作樹交給 `agent: "reader"`。程式碼審查先看改動的行和直接受影響的地方；有具體問題才往外讀，並記下問題和答案。
reviewer 第一次呼叫 `thread_wait` 就能讀到啟動前的請求。後續修正由同一個 reviewer 直接和 worker 討論。

- `worker` 與 `reviewer`：主 agent 接著交給 `subagent` 的名稱；
- `rounds`：這個串允許幾輪修正，1 到 3（預設 3）。

只有 reviewer 貼 `fix`（每則一輪修正）與 `done`（它的核准，會關閉這個串）；任一成員都可以貼 `blocked`，同樣會關閉它。
超過輪數上限的 `fix`、2 小時沒有貼文，或某個成員在沒有關閉的情況下結束，server 都會把串關成 `blocked`。
只有主 agent 配成對的兩個子 agent 從第一次執行起拿到串的工具；其他子 agent，以及別的主 agent 的子 agent，都沒有。
帶 `thread` 的 `board_read` 會顯示貼文、reviewer 的狀態、誰在等貼文、等了多久，以及接下來輪到誰。
雙方互等時，`thread_wait` 會立刻提醒該行動的一方。worker 還沒要求審查就等待，也會收到提醒。
同一回合第二次這樣呼叫，主 agent 會收到一次通知，審查串仍開著。貼 `review` 或 `fix` 才換回合。

成員在等貼文時，若自己的監控結束，`thread_wait` 會把監控狀態交給該成員。
若監控五分鐘沒有動靜，工具只提醒一次，請成員查原來的工作，因為工作可能還在跑。
同一個監控稍後仍可回報結束狀態。
若無法確認結果，或不確定工作是否已造成變更，請回報主 agent，不要重跑。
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
| **事件 run** | 需要處理的事件，例如 `blocked` 呼叫、車廂單、相互衝突的預告、塔台要求的結果，或一則通知 | 從新的 session 開始；交接筆記帶過重要的事。 |
| **老闆對話** | 你的訊息：`/boss tower <prompt>` 或 GUI 的輸入框 | 接續你上次與該塔台的 session。 |
| **隊友 run** | 隊友的 [Straw Link](/pi-straw-boss/docs/zh-tw/guide/straw-link/) 訊息 | 以發送者的信任等級工作；GUI 顯示為「隊友 run」。 |

必須比一次 run 活得久的東西，放在塔台的記憶裡：你的長期指示、你的決定，以及它記下對你的等待事項。
塔台只能提議長期指示或決定，要等你確認才生效。
見[塔台記憶](/pi-straw-boss/docs/zh-tw/reference/how-it-works/the-sb-server/#塔台記憶)。

打開 `towerRuns.headless`（0.85.0 預設關閉）後，run 是以 RPC 模式執行、由 server 直接帶起的 pi 子行程，不佔窗格。塔台的分頁這時是 viewer：顯示 run 的即時文字、收你的話，但啟動之後不會再有人往裡面打字。沒有 viewer 時，通訊會顯示 run 的文字，這台電腦的網頁可以回答它的對話框。
沒人工作的工作區不開分頁，主塔台轉送過去的通知會安靜地等下一個 run。
你照樣在 main 自己的窗格裡和它對話；主塔台的 viewer 是給 zen 或偷懶模式用的，在那裡打 `@<workspace> <text>` 可以直接找到某個塔台。

### 到哪裡看事件紀錄？

在看板的工作區塔台卡片上點選該次執行，就能讀到對話內容。
新的自動執行紀錄不再佔用 pi 的預設工作階段清單：sb server 啟動 pi 時，會用 `--session-dir` 指定自己資料目錄下的 `tower-sessions/<工作區編號>/<執行編號>`。
你和塔台的對話、總塔台及隊友的執行紀錄仍存放在原處。
如果你中途加入，對話檔會留在該次執行的目錄裡。

每個工作區保留最近 50 筆執行紀錄，較早但尚未結束的也保留。
淘汰紀錄時，sb server 只有在確認該次執行順利結束、沒有人參與，而且對話檔只屬於這次執行、結束後沒改過也沒人在用時，才會一併刪除對話檔。
pi 預設目錄裡的舊檔不搬也不刪。
想查哪些舊檔還有執行紀錄可供核對，可在套件目錄執行 `node dist/server/cli.mjs tower-inventory`。

## 溝通

主 agent 要傳訊息給本機另一位主 agent，可以從 `board_read` 的 `local` 清單找到對方，把那一列的 `session` 填入 `of`。
例如，前 8 碼就能辨認收件人時，可用 `call_peer {to:"main", of:"8f11dc1d", message:"有人在用 5173 埠嗎？"}`。
若對方已交接，訊息會送給仍在線上的接班者。
若短 ID 無法辨認唯一的收件人，sb 不會傳送訊息。
列車和看板上仍列出的已結束工作階段，也可能有相同的前幾碼。
請多填幾碼，或改用完整的工作階段 ID。

主 agent 只用 `call_tower` 向它的塔台發訊息，而且只在三種時機：

| `why` | 時機 | 例子 |
| --- | --- | --- |
| `milestone` | 塔台要求回覆結果 | 它要的數字算好了 |
| `shared` | 在它更動分頁之外的東西之前 | port、資料庫、共用分支、部署目標 |
| `blocked` | 它在等分頁之外的某人 | 一項決定、一個部署時段 |

例行進度和預告會記入日誌，不會叫醒塔台。用 `/boss board log` 查看。

- **`tower_list` 與 `tower_send`**：塔台列出每個工作區的塔台，並寫給其中一座或全部。沒有塔台的工作區，改由它的主 agent 接收，再不然由它的聊天者。
- **`boss_broadcast`**：發給一個分頁、一個工作區、所有塔台或所有 session 的訊息。
- 每則這類訊息，開頭都有一段由程式寫的標頭：誰發的、什麼角色、發給誰，以及是否期待回覆。見[塔台之間的對話](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/#塔台之間的對話)。

## 兩個主 agent 做同一件事

主 agent 要開始做別人已經開始的工作時，Straw Boss 會提醒它。只是提醒：不會拒絕任何事，也不需要任何人回覆。

- **待辦開始時**，如果這台電腦上另一個在線的主 agent 正在同一個分支上做待辦，開始的一方會收到一行訊息，寫明是哪個主 agent、怎麼問它。同一張工單的待辦也算，前提是它已經有分支或有工作者在跑。
- **主 agent 從工作池認領已經有分支的工作時**，會得知分支、最後一個 commit、在哪個資料夾、誰在那裡工作，可以接著做，不必重來。

完整規則見[兩個主 agent 做同一件事](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/#兩個主-agent-做同一件事)。

## 塔台知道什麼

- **工作看板。** 主 agent 的那一行就是它的 todo 清單與名稱，存在它的產能檔裡；沒有人手寫它（`board_set` 在 0.134.0 拿掉了，它的延後提醒改為 `boss_snooze`）。塔台用 `board_read` 看進度，每位主 agent 一行；用 `level:"query"` 依名稱、主題、工單或程式庫縮小範圍，或用 `level:"detail"` 加 `name` 讀一列的明細。隊友只看得到自動項目的名稱與進度。老闆的主塔台頁面把自動項目中未完成的 todo 畫成計畫：依依賴分成步驟，每項 todo 的狀態寫成文字，標出負責者（連到那個 agent 的 session，附「切過去」），以及它在等誰、等到何時。隊友永遠拿不到計畫。見[工作看板](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/#工作看板)。
- **摘要。** 自上一次 run 以來，它的工作區裡的加入、子 agent 啟動與改名；讀進來一次後就清掉。
- **它的記憶。** 見上文。
- **儀表板。** 塔台分頁裡的即時畫面，顯示誰加入了，以及他們與他們的子 agent 正在做什麼。

塔台為某個請求開出的主 agent，從此自己負責那件工作，不回報進度，也不回報完成，做完就用 `boss_wrap` 關掉自己。只有三種情況會寫回去：退回工作、問只有發送者能回答的問題，或請求裡寫了 `result: wanted`、要它送回結果。

## sb server

每台電腦一個背景程序，也就是 sb server，負責執行塔台、提供瀏覽器檢視，並持有 Straw Link 連線，所以它們都不依賴哪個 pi session 剛好在跑。
任何 pi session 在它沒在跑時都會把它啟動。
`/boss server` 會顯示它，`boss_server` 讓 agent 讀它的 log，或附上理由把它重新啟動。
見 [sb server](/pi-straw-boss/docs/zh-tw/reference/how-it-works/the-sb-server/)。

## 整理工作

Straw Boss 也會整理分頁，預設在符合條件的子 agent 閒置 10 分鐘後提醒收尾；工作者消失時會通知啟動它的 session，並會清理殘留程序（[程序衛生](/pi-straw-boss/docs/zh-tw/guide/process-hygiene/)）。

完整規則見[角色與塔台](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/)。
