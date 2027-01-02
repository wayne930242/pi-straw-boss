---
title: 指令
description: pi-straw-boss 給 agent 的每個工具，以及每個 /boss 指令。
---

<!-- source: site/src/content/docs/reference/commands.md @ a1a9ac1d -->

agent 呼叫**工具**；你在 Herdr 裡的 pi session 輸入 **`/boss` 指令**。
[在 Orca 本機派工](/pi-straw-boss/docs/zh-tw/guide/install/#在-orca-本機派工)時，用 `subagent` 派出 Pi 子 agent，用 `subagent_cancel` 取消。
結果會送回派工的終端或聊天。
從聊天派工時，SB Net 不會把子 agent 列在聊天底下。
下列 Herdr 通訊網與塔台指令不適用於 Orca。
`/boss` 指令只屬於老闆親自輸入：塔台 run、隊友 run 或已配對裝置的輸入框都不能輸入，除非某一列另有說明。
`/boss` 與 `boss_promote` 在子工作區裡無法使用。

`/ttsr` 列出目前角色適用的[串流規則](/pi-straw-boss/docs/zh-tw/guide/stream-rules/)和規則檔的問題，在 Herdr 之外也能用。

用 `tool_search {query:"boss_fork"}` 按名稱載入工具，下一回合就能呼叫。
`boss_fork`、`boss_rotate`、`boss_duty`、`sb_ward`、`sb_doctor`、`ship`、`link_request` 和 `link_job` 要用時才載入，能用哪些仍由角色決定。
sb 的通知若請 agent 呼叫其中一項工具，就會一併載入，不必再查。
值守主 agent 和已連線的無人機器一開始就能用 `link_job`。
沒有工具搜尋功能的 session 仍照原來的方式載入工具。

用 `call_tower {why:"help"}` 或 `pool {action:"help"}` 查用法，不會送出訊息，也不會喚醒任何人。
只想查工作池的某個動作，就把名稱填在 `topic`，例如 `pool {action:"help", topic:"done"}`。
在命令列執行 `cli.mjs -h` 或 `cli.mjs --help`，會印出用法並以結束碼 0 離開，旗標放在子指令後面也可以。

「誰有」欄指 session 的種類，定義見[概念](/pi-straw-boss/docs/zh-tw/guide/concepts/)：

- **已加入的 session**：每個加入分頁的網的 pi（聊天者與主 agent）。
- **塔台**：塔台的 run；列上有寫時，也包括主塔台的。
- **本機塔台 run**：塔台在這台電腦上的 [run](/pi-straw-boss/docs/zh-tw/guide/concepts/#塔台怎麼運作)，不含隊友的「隊友 run」。

## 工具

| 工具 | 誰有 | 做什麼 |
| --- | --- | --- |
| `find_past` | 本機主 agent 與塔台 | 用 `query` [查過去的工作](/pi-straw-boss/docs/zh-tw/guide/past/)，可加 `kinds`、`project`、`days` 和 `limit`。 |
| `boss_promote` | 所在分頁沒有主 agent 也沒有列車的聊天者 | 成為這個分頁的主 agent；分頁已有存活的主 agent 時會被拒絕。聊天者第一次呼叫 `subagent` 或第一次建立待辦（`todo` 或 `flow`）時，也會這樣升任。`topic {name, scope, repos}` 提議它的主題，由塔台記下（[主 agent 的主題](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/#主-agent-的主題)）。 |
| `call_peer` | 聊天者、任何種類的主 agent、列車（從它的回合開始啟用） | 指揮中心可以用 `quote` 把你這回合的原話傳給指定的主 agent。收件人會看到原話和時間，另列轉交者的留言。`of` 指到已掛起的主 agent 時，會帶著訊息把它重新打開。任何主 agent 都可以在 `quote` 附上你這一輪的原話，立刻重開你指定的分頁，你親自掛起的也一樣。即使電腦滿載，也只有記憶體嚴重不足才會擋下。沒附原話就要等電腦有空，你親自掛起的則不會打開。打開了或打不開，sb 都會通知傳訊的主 agent 一次。一般訊息也有標頭；sb 在呼叫當下找出對方：對象若已交接，就送到接班者；按專案角色找人時，送到當下擔任該角色的主 agent。`to`：`command`（這台電腦的指揮中心，只轉交原分頁沒辦法親自問你的問題）、`sender`（最後寫給你的人；同一回合有兩個以上的人寫來時，sb 不傳送，並列出是哪幾位）、`caller`（開啟你的人：開啟者、接班者的舊 main、整合員的塔台、列車的整合員）、`main`（你分頁的主 agent；要找本機其他仍在線上的主 agent，`of` 可填完整名稱、待辦項目鍵、分頁 ID 或標籤，也可填 `board_read` 的 `local` 清單裡的 `session`。可填完整的工作階段 ID，或取前 8 碼以上，直到能辨認唯一的收件人）、`integrator`（目前工作目錄所屬專案唯一的整合員）、`releaser`（目前擔任該專案發布者的主 agent）、`lead`（目前擔任該專案統籌的值守主 agent；沒有統籌時，sb 不傳送訊息，並提示改用 `call_tower`）。發布者要詢問整合員時，必須仍擔任該專案的發布者，且 sb 須確認整合員同屬該專案。若找不到收件人或無法確定是哪一位，sb 不傳送訊息，最多列出五位在線的主 agent。短 ID 若與其他工作階段的前幾碼、名稱或分頁標籤相同，請改用完整的工作階段 ID。`ask: true` 會標上 `reply=expected`，回覆以 intercom 訊息送來。主 agent 不帶 `of` 呼叫 `main` 會被拒絕（那就是自己）；塔台用 `tower_send`／`tower_reply`。 |
| `boss_watch` | 分頁的主 agent 與火車（塔台執行開啟時） | 請 sb server 盯著網裡的一個單位（`key`、`quiet`、`idle`、`until`、`stop`；不給鍵就列出你的盯守），需要處理時才叫醒你。一般進度列在清單裡，下次通知一併附上；設 `everyChange: true` 則進度更新也通知：每個盯守每分鐘最多一則、只送最新狀態、每小時 12 則，你在工作時等這一輪結束再送。見[用 boss_watch 盯著一件事](/pi-straw-boss/docs/zh-tw/guide/concepts/#用-boss_watch-盯著一件事)。 |
| `boss_pair` | 分頁的主 agent 與火車 | 派工前把一個 worker 和一個 reviewer 配到審查串 `T<n>` 上（`worker`、`reviewer`：你交給 `subagent` 的名稱；`rounds` 1 到 3，預設 3；`item` 可選：這一對處理的 todo uid 或 `<session8>#<id>`，記在串上與 sb 的事件帳本裡）；兩份任務說明都放一行 `Thread: T<n>`。先派 worker，等它貼了 `review`，主 agent 才會收到通知派出 reviewer。帶 `item` 時，開串之前會跑和 `subagent` 相同的 todo 檢查。見[用 boss_pair 開審查串](/pi-straw-boss/docs/zh-tw/guide/concepts/#用-boss_pair-開審查串)。 |
| `thread_post`、`thread_wait` | 主 agent 配成對的子 agent（從第一次執行起啟用） | 在審查串上貼文（`to`、`tag`：`review`、`fix`、`done`、`blocked` 或 `note`；`text`；`refs`），以及等待點名你的貼文或串的關閉。收到 `guide` 表示輪到你行動。貼 `note` 不換回合。自己的監控結束時，`thread_wait` 會回傳狀態；若五分鐘沒動靜，每個監控只提醒一次。先查原來的工作，再繼續等。 |
| `boss_duty` | 分頁的主 agent | 指定 `duty:"standing"`、`boxes:true` 並附上理由，待你確認後接手[無人機器值守](/pi-straw-boss/docs/zh-tw/guide/box-duty/)。用 `boxes:false` 卸任。 本機的協調者或值守主 agent 可用 `command: true` 接手指揮中心，或用 `command: false` 卸任。兩者都要附上理由並由你確認，不改變原本的種類。附一行理由設定種類：`coordinator`、`integrator`、`releaser` 或 `standing`。只有開啟整合功能時，才可選 `integrator` 和 `releaser`。只有本機主 agent 可擔任發布者，同一台電腦上每個專案限一位。選 `standing` 並加上 `lead: true`，這個主 agent 就擔任專案統籌，負責協調該專案的主 agent；`lead: false` 則卸任。卸任時，在 `to` 填入同專案一位協調者的工作階段 ID，在 `reason` 簡述交接事項。沒指定接手者時，sb 請塔台把剩下的工作交給一位協調者。每個專案最多一位統籌，不需要開啟整合功能。sb 會請你確認一次，最多等 10 分鐘；自動模式絕不代答，重新載入、還原或交接後也不會再問。新種類的提示詞以訊息送給主 agent，系統提示詞維持不變；種類也會顯示在頁面上。 |
| `boss_rename` | 已加入的 session | 用一句短語為 session 命名它目前的工作；主 agent 的分頁以它為標籤。角色標籤（塔台的圖示、`train <MMDDx>`）會被拒絕。 |
| `boss_topic` | 分頁的主 agent | 顯示、改寫或縮小主題。跨主題派工、建立工作樹、分支或待辦都能繼續，不需要 `topicOverride`。每個目標只提醒一次，列出已知負責人，並附上 `call_tower` 的 `why: route` 參數，供你轉交工作。只有塔台能確認或擴大主題（[主 agent 的主題](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/#主-agent-的主題)）。 |
| `boss_fork` | 持有主題的分頁主 agent | 工作開始分成兩包時，把點名的待辦交給一個新的主 agent（`ids`；`topic {name, scope, repos?}` 是你的提議；`why`；`replies`：跟著工作一起移過去的欠回覆）。可用 `model` 指定新主 agent 要用的已認證模型（完整的 `provider/model-id`），搭配 `thinking` 固定思考強度。結果的 `model:` 一行會標出 `(given)`（指定）或 `(recorded)`（沿用紀錄）；還要等塔台選擇時，顯示 `pending tower pick`。sb 預留新主 agent 的 session id，用 pi-todo-ledger 的 `todo move` 移動待辦、寫好交接檔，再請塔台處理；塔台記下主題，用帶 `fork` 的 `boss_open_main` 開出主 agent，由它匯入這些待辦，id 換新、uid 不變。只要有待辦的子 agent 還在跑就拒絕，並點名那個待辦和子 agent。來源主 agent 或紀錄上的接班者用 `boss_fork {"fork":"<id>"}` 查詢進度（填預留的完整 session id，不會重送）。復原後照查詢結果重試，例如第一次請求沒收到回覆時，用 `boss_fork {"fork":"<id>","retry":1}`（[把主 agent 的工作分出去](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/#把主-agent-的工作分出去)）。 |
| `call_tower` | 已加入的 session 與塔台 | 值守席或專案主管可用 `standing.main` 指定無人機器上的主 agent。 在標頭之下發訊息給這個工作區的塔台，或另一個工作區的塔台。[火車](/pi-straw-boss/docs/zh-tw/guide/merge-train/)在第一步之前受阻時，由火車送出 `abort-before-assembly`（`blocked`、`reply: false`），再由原整合員在原清單前加一行 `retry-before-assembly: <舊 session 的完整 id>` 重送（`shared`）。`why` 是 `milestone`、`shared`、`blocked` 或 `route`：`route` 搭配 `route`（repo 或 app 的路徑），把主 agent 主題之外的工作以池子項目交給塔台：sb 把它提供給 app 層級主題涵蓋它的唯一主 agent，否則由塔台提供給範圍符合的主 agent，或開一個；接下工作的主 agent 會拿到一個 todo（[主 agent 的主題](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/#主-agent-的主題)）；通知用 `reply: false`。sb 把 `milestone` 記進塔台的帳本，只在它回應塔台的請求時喚醒塔台；`shared` 報備也記下，只在它和另一則仍有效的報備或某個主 agent 的看板重疊時喚醒塔台，否則回答「recorded, no clash seen」（[帳本](/pi-straw-boss/docs/zh-tw/reference/how-it-works/the-sb-server/#帳本)）。`blocked` 附 `waitsOn {device, owner?, what}` 表示在等隊友的裝置（`milestone` 附 `cancel: true` 和 `wait: "L3"` 或傳輸用的 id，只撤回該筆；不填 `wait` 則撤回自己送往該裝置的所有未結等待）；`linkWait {id, state}` 認領、回覆或婉拒隊友對本機的等待，在原討論串裡補註（`note` 不會關閉等待，原發起人或經確認的接班人也能補註給接手的人。狀態為 `held` 或 `carded` 時，請等人接手；對方的 sb 太舊時，請另開一筆等待），以老闆代理人的身分核准隊友要給它老闆的卡片（`done`），或交回那位老闆（`escalated`，搭配 `blocked`）；`standing {device, what?}` 把訊息改送那台裝置的值守主 agent，不經塔台：`blocked` 是提問（回覆會回來），`milestone` 是通知。跨裝置派工請用 `pool post` 和 `device`。`blocked` 附 `boss {question, options?}` 是只有你能做的決定：自動模式關著時，sb 在那個主 agent 自己的面板裡和 GUI 上問你（在哪裡都能選一個選項或自己打答案），你的回答回給主 agent，不送塔台；自動模式開著時它送給塔台，擱置到你回來。見[主 agent 呼叫塔台時](/pi-straw-boss/docs/zh-tw/reference/how-it-works/the-sb-server/#主-agent-呼叫塔台時)與[裝置之間的等待](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/#裝置之間的等待)。 |
| `boss_broadcast` | 已加入的 session 與塔台 | 發訊息給一個分頁、一個工作區、所有塔台或所有 session，標頭會列出每位收件者。 |
| `boss_snooze` | 分頁的主 agent | 延後它的停滯提醒：`why`，加上 `for` 一段時間（`30m`），或 `watch` 它某個 `boss_watch` 鍵直到下一次變化；`todo` 只延後一項 todo，否則延後整個主 agent 的提醒，包含換新 pi 程序的交接提醒。填了 `waitsOn` 的 todo 不必延後。它在 0.134.0 取代了 `board_set`：主 agent 的看板行就是它的 todo 清單與名稱，沒有人手寫。 |
| `ledger_sweep` | 只限收到排程通知的主塔台 | 執行伺服器清理和設定好的 ledger janitor，回傳主塔台該轉交的項目。不接受參數。 |
| `workspace_open` | 主塔台 | 沒有工作區塔台接得下的工作池項目（`pool_unplaceable`）的最後手段：在專案資料夾開一個帶自己塔台的新工作區，不沿用已開的工作區。`item` 讓新塔台收到安排那個項目的通知。伺服器會記下，你的看板上多一行。 |
| `pool_drop` | 工作區塔台的 run | 撤下這個工作區專案的工作池項目 `item`，用 `why` 記下原因。主 agent 若已有待辦接手這項工作，可在未完成的待辦上用 `metadata.replacesPool` 指定項目，再用 `pool {action: "drop", item}` 撤下尚未有人認領的一次性項目。 |
| `pool_unplaceable` | 工作區塔台的 run | 用 `item` 和 `why` 標記工作區專案裡沒有主 agent 能接的工作池項目，效果同 pi 塔台的 `pool {action: "unplaceable"}`。sb 伺服器會通知 head tower 一次，這一輪裡專案的塔台不再收到這個項目的 `pool_waits`。 |
| `boss_server` | 已加入的 session | sb server 的 `status`（server 沒在跑時也可用）、它的 `logs`（最多 200 行；可用 `session` 填 session id 開頭、`since` 填 `15m` 這類時間來縮小範圍），或附理由 `restart`。老闆停掉 server 或有火車在跑時不能重啟，每分鐘最多重啟一次。主 session 也可用 `retry-tower` 喚醒自己工作區因連續當機而暫停的塔台，不必重啟 server。遠端 turn 不能使用這些操作。 |
| `sb_doctor` | 已加入的 session 和塔台 | 這個 session 自己的工具和載入：預期的工具（`subagent*`、`intercom`、`todo`、`MonitorCreate`）有沒有註冊和啟用、是哪個子代理宿主註冊的（sb 自己的、為 pi-herdr-agents 退讓及原因，或關閉）與它的 Maestro 版本、是不是最新版，以及該做什麼：H1（什麼都沒載入：交接）、H2（未啟用：`/boss doctor fix`）、過期（reload 或交接）。斷定工具不見之前先呼叫它；見[診斷（doctor）](/pi-straw-boss/docs/zh-tw/reference/how-it-works/the-doctor/)。 |
| `subagent` | Herdr 裡的 pi session，加入網與否、有沒有 todo 都可以；Orca 本機終端或本機 worktree 根目錄的 Pi 聊天 | Herdr 在分割窗格執行子 agent。在 Orca 從終端派工會開窗格或分頁，從 Pi 聊天派工則為每個子 agent 各開一個終端分頁。請提供 `name`、`task`，以及可選的 `agent`（角色）、`model`（精確 id、備援清單或 `task:<category>`）、`thinking`、`cwd`、`item`（從這項 todo 列出它和派工者各自負責的檢查；臨時的 scout 不需要）、`solutionSpace`、`systemPrompt`、`skills`、`tools`、`fork`、`interactive`。派出配對的 reviewer 時，要帶上 `board_read` 指定 `thread` 後讀到的最新 `review` 值；太早派工會延後啟動。它只跑一件任務，做完就結束，結果以訊息送回；不要輪詢。帶 `persistent`、`notify`、`worktree`、`accept` 的呼叫會被拒絕，並說明改用什麼做法。帶 `item` 時，sb 會先檢查那個 todo：`blockedBy` 有循環就拒絕派工；沒有 anchor 或 anchor 太含糊、blocker 已刪除或不存在，則在結果上加一行警告。見[子代理宿主](/pi-straw-boss/docs/zh-tw/reference/how-it-works/the-subagent-host/)。 |
| `subagent_steer` | 派出或恢復該子代理的本機父 session（聊天者與塔台除外） | 用完整的 `name` 或 `id` 指定執行中的子代理，傳送 `message`。Pi 子代理收到才算送達；`unconfirmed` 不代表可以直接重送。對 agy 子代理，`delivered` 只表示訊息已輸入它的 Herdr 窗格。若 agy 正等人回答自己的提示，或無法判斷窗格狀態，工具不會輸入文字。用 `intercom` 對 agy 子代理執行 send 或 ask 時，呼叫會被攔下，並提示改用 `subagent_steer`。 Codex 不收訊息；先取消，再帶著新指示恢復執行。 |
| `subagent_cancel` | 派出該 worker 的 session | 結束一個執行中的 worker（`id` 或 `name`）；之後會送回一則 `cancelled` 結果，也不會改用備援模型。只給 `name` 而沒有同名子 agent 在跑時，改為撤回本 session 的排隊票，已放行但尚未啟動的票也能撤回。 |
| `subagent_resume` | Herdr 裡的 pi session（未在 Orca 驗證） | 在新窗格接續一個已存的 worker session（`sessionPath`、`name`、`message`、`autoExit`，可加 `item` 帶入目前的檢查分工）：回覆它的 `caller_ping`、追加工作，或接手一個沒有結果就結束的 worker。沒人看著時停下的 run（[掉隊的子代理](/pi-straw-boss/docs/zh-tw/reference/how-it-works/the-subagent-host/#掉隊的子代理)）會附上確切的呼叫提供一次，照原樣交給這個工具；通知提供收養的窗格會先被關掉，救援後 10 分鐘內停了兩次的 session 檔一小時內會被拒絕。 |
| `subagents_list` | 已啟用子代理宿主的 pi session | 可以派出的角色，以及各自的來源。 |
| `sb_ward` | 分頁的主 agent（塔台執行開啟時） | 看守跑在一般 pane 裡的 worker（`pane`、`item`、`until`、`stop`），取代 Herdr 監看：它做完（向你報告，或它那一輪結束、一分鐘內沒有任何東西在跑）、被擋住（對話框，或 Herdr 顯示被擋住）或死掉（pane 不見、pi 離開）時，sb server 叫醒你一次；它在自己的監看或迴圈還在跑時閒著，不會叫醒你。唯讀。見[看守一般 pane](/pi-straw-boss/docs/zh-tw/reference/how-it-works/process-hygiene-and-slots/#看守一般-pane)。 |
| `link_request` | 設好 Straw Link、有人看管的電腦上的每個 session，以及本機塔台 run | 附理由請求一個 Straw Link 動作（create、invite、join、trust、leave、remove、role、rotate、hold）。它絕不會未經詢問就執行：老闆要在對話框裡核准。解除自己對某台盒子的接管（`release`）不經對話框（[接管隊友的機器](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/#接管隊友的機器)）。 |
| `boss_open_main` | 塔台與專案值守 | 值守只能在自己的專案開協調型主 agent。新工作用 `request`，已認領的派工項目用 `pool`（算一輪），`topic.repos` 用目錄的絕對路徑。裝置亮紅燈時先排隊，收到可啟動的通知再重送同一個呼叫。塔台可從日誌看到紀錄。塔台可為沒有 session 負責的請求，開一個帶新主 agent 的分頁。本機塔台派工時，可用 `project` 指定 Git 工作目錄的絕對根路徑（可用 `~/`），須與轉交路徑或既有項目一致。結果的 `cwd` 是實際啟動的目錄。沒帶 `role` 時，可用 `model` 指定已認證模型的完整 `provider/model-id`，帶 `pool` 或 `forward` 時也可以。只有指定 `model` 時才能帶 `thinking`。分工請求若指定模型或思考強度，塔台須照傳。結果的 `model:` 一行會列出 Jev 的分類與信心分數、改用備用選擇的原因，或標出 `(given)`（指定）、`(recorded)`（沿用紀錄）。`jev-picks.json` 的設定見[如何選擇主 agent 的模型](/pi-straw-boss/docs/zh-tw/guide/main-model/)。`role: "train"` 開一列火車；`role: "integrator"` 把車廂單送給專案唯一的整合員，沒有在跑的就開一個。`duty: "standing"` 開一個值守種類的主 agent（預設為協調者）。`topic {name, scope, repos}` 是新主 agent 的主題，塔台在交接之前記下（預設：標籤與它開啟所在的資料夾）。`fork` 為 `boss_fork` 的請求開出主 agent：用它預留的 session id、在分出工作的主 agent 的資料夾裡開，sender 就是那個主 agent；`topic` 預設是提議的那個，而且必須涵蓋移過去的待辦；分出不會被任何已開啟主 agent 的限制拒絕，它的主 agent 也不佔來源的位置。寄件者一次只有一個已開啟的主 agent；工作區沒有數量限制。`adopt`（`sender` 設成同一個 id，`request` 放 `main_closed` 通知）開一個領養主 agent，接手帶著未完成子代理被關閉的主 agent 的工作：用預留的 session id、在那個主 agent 的資料夾、帶著它的主題開；它先匯入那個主 agent 的待辦，再收到它停下的 run 的救援提供。`pool`（來自 `pool_waits` 或 `dispatch_returned` 通知）為那個工作池項目開一個主 agent：用已替它認領好的 session id、開在項目的專案裡，主 agent 先匯入認領檔。`forward`（塔台執行：工作事件的 id）把事件文字貼成池子項目，並開一個認領它的主 agent；此時不需要 `request`。以派工項目開啟的主 agent（`forward`、派工的 `pool` 項目，或把請求貼成項目的一般開啟）不計入寄件者一次一個已開主 agent 的限制；另一個工作區擁有項目的 repository、這個工作區沒有時，什麼都不開，項目交給那個工作區的塔台（[來自塔台的工作](/pi-straw-boss/docs/zh-tw/guide/work-pool/#來自塔台的工作)）。見[合併火車](/pi-straw-boss/docs/zh-tw/guide/merge-train/)。 |
| `boss_close_main` | 塔台 | 等它裡面沒有東西在跑，關掉這座塔台開的主 agent、交接過且接班者已活著的主 agent，或已送出收工里程碑的主 agent；沒有交接的值守主 agent 與老闆開的主 agent 不會被關，只有老闆能關。帶 `pane` 時關掉死掉的 agent 窗格（pi 不在、停在空的 shell）；不帶參數時列出這些窗格。 |
| `boss_close_wrapped` | 值守主 agent | 等它裡面沒有東西在跑，關掉這台裝置上任一工作區、已送出收工里程碑（`boss_wrap`）卻還開著的主 agent。沒送過里程碑的會被拒絕。若加上 `request: true`，則改由專案統籌請本機同專案的協調者自行呼叫 `boss_wrap`，不會直接關閉。協調者在 30 分鐘內核對完畢、確認沒有未了事項，期間也沒接到新工作，才可省去這次收工確認。 |
| `boss_revive_main` | 塔台（pi 塔台與本機塔台執行）；總塔台只能喚醒已掛起的主 agent | `revive` 也能喚醒[已掛起的主 agent](/pi-straw-boss/docs/zh-tw/guide/work-pool/#不必等到時間到了才收工) 或重新打開自己收工的分頁：塔台限自己的工作區，總塔台不限。老闆掛起的會被拒絕；`quote` 附上他這回合寫給該塔台的原話，就會立刻打開。 `list` 列出工作區裡死掉與已退出的主 agent；`revive` 附理由把其中一個救回成它自己（同一個 session、新分頁，帶著它的角色、種類、名稱、看板、待辦與等待）。聊天者、塔台、隊友裝置開的主 agent 與活著的 session 會被拒絕。帶著未完成子代理被關閉的主 agent 列為 closed-out，24 小時內可從收尾紀錄重開，除非已有主 agent 領養了它的工作（[帶著未完成子代理被關閉的主 agent](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/#帶著未完成子代理被關閉的主-agent)）。 |
| `boss_handover` | 分頁的主 agent | 寫交接檔前只帶 `reason` 呼叫，先看哪些工單要留交接紀錄。帶 `handoff` 和 `reason` 時，為 session 輪替開出自己的接班者：接班者在新分頁用新的 pi 程序，沿用舊主 agent 的名稱與種類，一次只開一個。第一則提示會列出 `handoff` 交接檔；若匯出了待辦，也會請接班者匯入同目錄下的 `.todos.json`。清單保留已完成的任務與驗證紀錄，略過已刪除的任務。工作區的塔台會收到通知。接班者告訴舊主 agent 它已接手、而舊主 agent 沒有任何東西在跑時，sb 就關掉舊主 agent 和它的窗格，auto 模式下也一樣；這段期間送到舊主 agent 的子 agent 結果，會轉給接班者。還沒匯入的分出（`boss_fork`）也交給接班者。替隊友裝置開的主 agent 會被拒絕。 |
| `boss_rotate` | 本機分頁的主 agent，不在隊友的回合中，也不是替隊友裝置開的 | 安排在回合結束後於同一個 pi 程序與窗格開新 session。先只帶 `reason` 取得工單提醒，再加 `brief {plan, next}` 或已存在的 `handoff` 檔案，兩者擇一。`plan` 寫已定的計畫與限制（最多 2,000 字）；`next` 寫一個下一步及待辦編號（最多 500 字）。細節留在待辦。已驗證的子 agent、監控與迴圈可以跟過去；監看項目或無法驗證的工作會擋下輪替。見[輪替主 agent 的 session](/pi-straw-boss/docs/zh-tw/guide/concepts/#輪替主-agent-的-session)。 |
| `boss_rule` | 分頁的主 agent、塔台 | 記下有期限或解除條件的暫時規定或個人偏好（`add`，須指定種類與範圍），解除（`lift`，偏好只需引用你後來說的話），刪除本次工作階段誤記的偏好（`withdraw`），請 sb 用自己的卡片問你（`ask`），對一個動作申報你講過的例外（`except`），或列出清單（`list`）。server 會拿引文核對你打過或回答過的話。 |
| `ship` | 分頁的主 agent、塔台（`list` 和 `go`）、reviewer 子 agent（`verdict`） | 不帶參數交出做完的分支：sb 把它和其他準備好的分支一起放到最新的主線上測試、合併，並推進主線（[Ship 交件](/pi-straw-boss/docs/zh-tw/guide/ship/)）。`branch` 指名另一個分支；`repo` 用專案名稱或資料夾完整路徑指定另一個儲存庫，同名時要給完整路徑。`undo`、`alone`、`needs`、`note`、`urgent` 寫只有 agent 知道的事。`list` 列出等合併、正在合併和退回的，`withdraw` 在合併前撤回，`go`（專案負責人或塔台）讓停住的合併繼續，加上 `on` 則讓暫停的目標繼續。reviewer 用 `verdict` 回報它對一個版本的審查。 |
| `pool` | 本機代理；子代理只能張貼與設定等待；工作區塔台的 run 只能用通知裡的 `item` 和 `project` 執行 `promote` | 認領派工項目後，誰都能用 `offer` 把 `item` 交給另一位主 agent（`for` 填 session ID）。原項目進入下一輪，不能轉回給先前持有的人。轉交後請刪除自己那份待辦。`post`、`wait` 可用 `waitsOn` 列出連結（`wait:`、`car:`、`train:`、`ticket:`、`release:`、`todo:` 或 `item:` 的陣列），用 `until` 指定 ISO 時間或 `2h` 這樣的時長。尚未認領時，張貼者、專案目前的主管或在線的專案協調者可以用 `wait` 設定等待條件。只填 `until` 表示只等時間到。若還有文字寫明的等待條件，或還在等 `wait:` 的答覆，到期只會各提醒張貼者和主管一次，不會開放認領。`wait` 替換 `item` 的連結（`[]` 一併清除連結和文字等待）；若項目已匯入，或指定 `#todo`，會回覆該怎麼呼叫 `todo update`。`claim {item,device}` 向隊友要求工作；未指定對象的項目符合條件就會自動移轉，指定給某個工作階段的項目須原張貼者用 `post {item,device}` 同意。未達 dispatch 信任層級只看得到件數。常駐工作、塔台派工、工單紀錄、個人指派、從其他裝置收到或指定給裝置的工作（含 `auto`），以及指定給工作階段卻沒有張貼者工作階段的項目，都不列入隊友的清單，也不計入件數。暫時等待的項目仍會列出；等其他工作或連結條件達成一律標為 `item`，不透露等待對象。專案的[工作池](/pi-straw-boss/docs/zh-tw/guide/work-pool/)。`post` 交出工作：新的工作（`what`，另可帶 `check`、`points`、`ticket`），或用 `todo {action: "move", ids, to: "pool"}` 移出的 todo（`move`：移動檔的路徑）；`every`（`5m` 到 `7d`）讓它成為常駐型，`for` 指名給一個主 agent。專案已綁定追蹤系統且還要等至少 24 小時，張貼工作的主 agent 或塔台就會在 `post` 或 `wait` 時逐筆替符合條件的項目開票。項目保留原編號、期限和連結。開票失敗時，不要再張貼一次。若要在項目結束時通知等待它的 todo，把該 todo 的 `waitsOn` 設為 `item:<id>`。文字裡獨立的已知列車代碼或車頭 SHA 前綴（至少七碼）也算連結，單寫票號不算。本機的 `claim` 把可領的工作池項目與同步的票單一起排序：先比優先級，再比等候時間，最後才優先選指名給這個主 agent 的工作。因 `until` 暫停排隊的工作，到期才開始計算等候時間。未綁票的工作到期、連結也都達成後，原張貼者或接手的主 agent 也可能收到邀請。認領成功時，回覆會列出新的待辦編號。用 `item` 指定項目編號或票號，就只認領那一件，仍須等到 `until` 且 `waitsOn` 全部達成。收到通知或老闆要求時，持有人用 `promote {item}` 透過 pi-team-work 開票；若不在線上，依序由張貼者、專案塔台接手。原項目、認領與等待關係不變。若沒有帳本回應，照回覆裡的 `todo {action: "import", path, append: true}` 手動匯入。匯入出錯時，只在原本的 session 分支用相同路徑重試匯入，不要重新認領。`answer {keep: [{id, after, until?}], back: [id], why?}` 回答 sb 詢問哪些沒動靜的待辦還要做：`keep` 表示要做，到指定時間為止，最多 3 天，沒寫就是 1 天；`back` 馬上把待辦放進工作池。`done` 將自己張貼或持有的項目結案；項目若已匯入 todo，要用 `why` 寫明提交或版本，以及 todo 自己的檢查為什麼過不了，todo 會一併關閉；主 agent 也可用它回報 `release:` 連結。`return` 婉拒尚未認領的工作（`why`），sb 會把項目提供給下一個主 agent；塔台的派工提供則回到塔台。`return` 帶著進度交還已認領的項目（`why`）；`drop` 結束一個項目（放工作的人或該專案的塔台；沒有人持有時，請求者可以撤回自己的派工請求）；`unplaceable`（該專案的塔台，`why`）告訴 head tower 這裡沒有主 agent 能接；`list` 列出本機各專案尚未認領的工作，加 `all` 才列已認領的項目和已在來源端被接走的 ticket 紀錄。伺服器不主動派票。認領票單時由 pi-team-work 向來源端認領；缺少相容的回應程式時，請用 `team_work start <id>`。主 agent 只放到自己專案的池子，塔台可以用 `project` 放到自己工作區窗格所在的專案。有人值守電腦上分頁的主 agent 可以用 `device`（隊友的標籤、短 id 或 id）放到隊友的裝置，對方要在 policy 信任這台電腦到 `dispatch`、且沒被其他控制端接管時才收；`auto` 會把已綁定票單的項目留在本機，其他符合條件的項目若 5 分鐘沒人認領，就推給有空位的 box，設有期限則從到期時起算；`worker {branch, base?, model?}` 讓 box 替它開一個 worker 主 agent。隊友的回合不能操作工作池。 |
| `capacity_adjust` | 設好 Straw Link 的有人值守電腦上的常駐主 agent | 把連結中無人值守盒子的工作者上限，從盒子自己的 `capacity.budget` 調整 `delta` 點（-2 到 2），附 `why`；`0` 調回原值。上下超過 2 點仍歸老闆。盒子只接受它信任到 `dispatch` 的裝置，把上限留在它的範圍內（不低於 1，不超過它的 `capacity.max`），並回答現在的上限或拒絕的理由；超過 30 秒才到的回答以通知送達。見[裝置產能](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/#裝置產能)。 |
| `link_job` | 設好 Straw Link 的電腦上的 session 與子代理（隊友的回合、盟友執行、塔台執行中都沒有） | [連結工作與證據查詢](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/#連結工作與證據查詢)，不經模型。`run {device, job, ref, why, ticket?}`：連結中無人值守盒子在 `config.json` 的 `jobs` 宣告的閘門，跑在一個分支或 40 位十六進位 sha 上；盒子依 `capacity.budget` 排隊，在新的 worktree 裡執行，送回一行結果與日誌尾段（`link_job J7 «v3-unit» on box-2 @a1b2c3d4e5f6: fail (exit 1) in 6m12s · … · log ~/…/out.log`）。`evidence {target, query \| queryFile, why, ticket?, device?}`：在提供該目標的裝置上跑最多 64 KiB 的查詢；那邊的常駐主 agent（或你，在你的清單上）核准後，結果檔會送回來。`list {device}`、`status {id?}`（`J7`、`E4`）、`cancel {id}`；`approve` 與 `decline {id, why}` 給提供端的常駐主 agent 用。`why` 會顯示給核准者看，但不授予任何權限；對拒絕有異議時用 `call_tower why=blocked`。 |
| `boss_wrap` | 分頁的主 agent（常駐主 agent、火車、塔台、替隊友裝置開的主 agent 與隊友的回合除外） | 待辦全都在等的本機協調者只要傳 `summary`，就會[掛起原來的對話](/pi-straw-boss/docs/zh-tw/guide/work-pool/#不必等到時間到了才收工)，什麼時候回來由待辦決定。想換個時間才用 `park: {until?, why?, watch?, boss?}`。有主 agent 擔任指揮中心時，可用 `boss: {for, need, card?, todo?, askAt?}` 指出收件分頁和要你交的東西。其他待辦都要有指向未結工作的連結或檢查指令。只等時間到、不等人回覆時，可改填 `waitsOn: "timer"` 和 `until`。在 pi 開始退出前可用 `park: false` 取消。一般收工時，回報摘要（`summary`，一段 1 到 800 字元的話）並關閉工作階段。只有在你要求時，主 agent 才能指定 `mode: "save"`，把所有未完成的個人待辦移到專案的本機 `ttt` 看板，或指定 `mode: "leave"`，把待辦留在原對話。`mode` 和 `backlog` 不能併用。兩種方式都照原本的規則核准：自動模式或無人值守的裝置通常直接核准。主 agent 放進工作池的項目若還沒人認領，`until` 還沒到的只在摘要列出編號和到期時間，已到期或沒設時間的仍要你同意。手動模式下，sb 在主 agent 的面板裡問你。塔台為本機工作開的主 agent 不必確認，除非你在裡面寫過訊息，或在輸入框留了還沒送出的草稿。核准後才打的草稿只會讓分頁晚點關。核准後，它把摘要當作里程碑送給工作區的塔台，清掉它的工作看板，再像 `/boss close` 一樣結束這個 session 並只關掉它自己的面板、絕不關分頁：旁邊的面板和分頁都留著，分頁沒有面板時由 Herdr 關掉。一般收工時，還有未完成的待辦就會拒絕。若要把等待中的待辦暫擱到本機 `ttt` 看板的 Backlog，先傳 `backlog: "preview"`，再用同一段 `summary`，把 `backlog` 換成預覽回傳的確認碼。若還有監看、迴圈、`boss_watch`、子 agent 在跑，或有訊息還在排隊，仍會拒絕收工。協調者或整合者主 agent 閒置 30 分鐘後，sb 會叫醒它一次，問它工作是否做完；自動模式開著時也一樣。 |
| `tower_list` | 塔台 | 每個工作區的塔台、發給它的訊息會送到誰、它的狀態，以及它的分頁在做什麼（每個分頁的主 agent 及其種類）。 |
| `tower_send` | 塔台 | 發訊息給另一座塔台（用工作區 id 或標籤）或全部；附 `device` 則發給隊友電腦上的塔台：不給 `reply` 時綁定這次 run 裡唯一等回覆的主 agent，`reply: false` 是通知，`waitsOn: {event}` 轉送主 agent 對那台裝置的等待，`standing: "question"` 或 `"notice"`（在 run 裡）改送那台裝置的值守主 agent；隊友 run 只能送通知。 |
| `board_read` | 塔台、主 agent；聊天者只拿到 `towers` | 值守席用 `only:"boxes"` 跨工作區查看待答事項，加上 `wait:"L12@w3"` 看單筆內容。 預設 `level:"list"` 列出主 agent、開放的工作池項目，以及自己的等待；已掛起的主 agent 只給數量，`only:"waits"` 加上 `name` 或 `repo` 才會逐一列出。本機主 agent 的主題若記有模型選擇，清單、查詢和明細都會有 `model` 欄位，例如 `openai-codex/gpt-6.3-astra·medium (billing)`。塔台可讀 `only:"logbook"`，工作執行查 `link_job status`，裝置持有狀態查 `only:"capacity"`，共用資源的隊伍查 `only:"lines"`。`level:"query"` 可依 `name`、`topic`、`ticket` 或 `repo` 篩選，仍可指定 `scope` 與 `device`。沒有主題符合 `topic` 時，會改用主 agent 的名稱比對。`level:"detail"` 加 `name` 讀取一列明細，可填完整名稱、本機 session id 或隊友條目 id。用 `only` 讀指定區段，用 `thread` 讀一個審查串的貼文。`only: "waits"` 只回傳等待，包括主 agent 自己還開著的等待卡片，`wait: "L<n>"` 只回傳一個等待（link_wait 喚醒會寫明這個呼叫），兩種讀法都可用 `device` 限定裝置。`lineChangedSecondsAgo` 是看板文字距上次變更的秒數；遠端主 agent 有回報活動時間時，`activeMinutesAgo` 是距上次動作的分鐘數。每位主 agent 的列與 `capacity` 區段帶著[裝置產能](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/#裝置產能)：使用中點數、預算、負載、可接的工作與停機中的主 agent。 單給 `ticket` 而非 `level:"query"` 時，只回 `owners` 區段：本機持有者，以及同專案團隊中互信達 `dispatch` 且雙方都分享 `status` 的裝置對這張票的回覆（[誰持有這張票](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/#誰持有這張票)）；遠端回合不給。`only:"priority"` 只供當前的本機主 agent 查看自己的待辦與啟動佇列，不能從這裡修改。省略 `scope` 和 `device`，可用 `name:"#7"` 或待辦 UID 篩選待辦與號碼牌。操作方式見下文。 |
| `tower_memory` | 本機塔台 run | 保存 run 結束後還要留著的內容：引用自老闆自己訊息的長期指示或決定，以及塔台的等待事項，包括等你回答的卡片。`item: {session, uid}` 指定提問者的哪一項待辦在等這張卡。你回答後，sb 會把答覆、時間和出處寫回那項待辦，只解除這張卡的等待。待辦還沒更新，卡片上會註明。裝置指定了老闆的代理人時（config.json 的 `link.delegate`，無人看守裝置則是政策檔的 `delegate`），卡片會先交給代理人，除非標了 `bossOnly`、是秘密卡，或由列車、整合員或發布者發起。 |
| `tower_line` | 塔台與本機塔台 run | 調整共用機器或資料庫接下來由誰使用（[資源排隊](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/#資源排隊)）：把一個項目排到另一個前面（`order`）、暫停或恢復隊伍（`pause`、`resume`）、設定同時使用的數量（`width`）或某個項目的時間上限（`cap`）、請使用中的一方讓出（`yield`）、建議幾個項目合併執行（`suggest`），移除一個項目（`drop`），或移除沒有人在用的隊伍（`remove`）。隊伍平常會自動往下交接，塔台只在有例外時才需要調整。用 `board_read {only:"lines"}` 查看各隊伍與項目 id。 |
| `tower_topic` | 塔台與本機塔台 run | 為工作區裡的某個主 agent 記下主題（`main`、`name`、`scope`、`repos`、`removeRepos`、`why`）：確認暫定的主題、改寫它，或在指派工作時擴大主題。主 agent 若要求擴大自己的主題，塔台要替它擴大，或直接回覆拒絕的理由，不轉交其他主 agent。`repos` 要填完整清單，新項目填儲存庫名稱或絕對路徑。保留舊項目，或在 `removeRepos` 裡指名要刪的項目時，可照抄原值，也可用畫面上不重名的名稱。附註寫進 `scope`。`repos` 裡的名稱可用本機資料夾名，也可用 origin 網址最後一段去掉 `.git` 的名稱，比對時不分大小寫。絕對路徑仍指定特定的本機儲存庫及其連結工作樹（[主 agent 的主題](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/#主-agent-的主題)）。 |
| `boss_wait_ask` | 主 agent、本機塔台 run、主塔台 | 收集今晚問題的主 agent 不指定 `ids` 時，會打開決策清單。第一個按鍵就有效，按 Esc 關閉。送出時按 Tab 移到 **Submit**，用 ↓ 移到送出那一列，再按 Enter。其他情況則逐張顯示等待卡：`ids`（1 到 4 個 `W<n>`），或不指名，代表它範圍內每一張開著的卡片（主 agent 是它提出的，塔台 run 是它那座塔台的，主塔台和指揮中心可問任何一張）。在主 agent 裡，`ids` 也收決策卡（`Q<n>`）；不指名時，它提出的決策卡接在等待卡之後。決策卡用決策清單顯示，回答和 `/boss auto ask` 一樣送給提問的主 agent。指揮中心也可以用你這回合在該分頁輸入的原話，替別的主 agent 結掉卡片。其他分頁同一張卡的對話框會關閉，並傳回你的回答。sb 照 `/boss wait` 的畫法畫每一張卡片；agent 不寫字也不選，只有你的按鍵能按：等待卡只能在這台電腦上按，決策清單也接受你已配對手機的終端機畫面。自動模式開著、無人值守的裝置、沒有畫面時都被拒絕；在塔台 run 裡，只有你在這個 run 裡最後說的話來自它的 pane 才會畫。帶上 `quote`（你的原話）和 `where`（表單、哪個 pane、哪個主 agent 轉來的訊息），主 agent 就能結掉自己提出、而你已在別處回答的等待卡和決策卡：不畫對話框、不按任何按鈕。密鑰卡片一律拒絕；自動模式開著時，你離開後才提出的卡片也拒絕。等待卡會在塔台記憶裡留一天，你可以在那裡收回這個答覆；決策卡會保留你的原話，自動模式結束時的清單會列出它。 |
| `tower_reply` | 塔台 run，不含主塔台的 | 用 intercom 名稱或 session id 回答一個本機 session（主 agent 或聊天者），掛在塔台的標頭之下。`forward`（事件 id）把車廂單照原樣轉給整合員並標上寄件者；其他工作事件（route 呼叫、老闆的訊息、head 的轉達、塔台送來的訊息、`pool_waits` 通知、`dispatch_handed` 通知、交回後的 `dispatch_returned`）會變成提供給 `to` 的池子項目，由它連同寄件者、原話與檢查認領成 todo，或婉拒後回到你這裡；`slip` 指名一張不轉交的車廂單的事件 id，由這則回覆告訴寄件者原因，只結清那一張，讓它不再擋住 `tower_done`；`event` 在這則回覆回答的不是這一輪開始時的那則訊息時，指名它的事件 id，只結清那一則，從不結清同一寄件者的其他事件。 |
| `tower_done` | 塔台 run | 附一份交接筆記（一項一行，最多 1,200 字元）結束這次 run，留給下一次 run；`wakeAfter`（5 到 240 分鐘，僅限本機 run）要求稍後再跑一次。事件仍在等這次 run，或主 agent 對裝置的等待既未轉送也未回覆時，會被拒絕。 |
| `ally_escalate` | 盟友 run | 把寄件者訊息裡的一項（在等這裡的某人、點名的本機主 agent、沒有本機主 agent 負責的工作、一起事故）交給等待路由器，由它通知主 agent 或放上老闆的清單。任何層級都可用；每次 run 最多 5 項。 |
| `boss_auto` | 主塔台 | 依老闆自己的話（server 自己讀），在它回答的那個 turn 裡直接開始或結束[自動模式](/pi-straw-boss/docs/zh-tw/guide/auto-mode/)，不需確認。 |
| `train_car` | 整合員與火車（火車一定有；其他 session 要在專案的 apps.json 有帶 `integration` 的 app 時才有；不是整合員的主 agent 要用 `tool_search` 載入） | 設定車廂的狀態（`received`、`returned`、`dropped`、`landed`）；sb server 會通知該車廂的協調者。它的 `car` 是車廂的第一張票；車廂單的 `car:`（或 `app:`）指名 app；同一張票在兩節車廂上時，用 `app` 或 `head`（40 個十六進位字元）指定其中一節。火車設定自己車廂的 `returned`、`dropped`、`landed`；整合員在收件時設定 `received` 或 `returned`（`received` 的 `train` 若已開出、還沒跑第一輪 assemble，車廂就加入它，sb 也會通知火車；跑過之後會被拒絕），而它收下的車廂，等那列火車已不在了，也可以由它設定 `returned`、`dropped` 或 `landed`。車廂若改搭別班火車，設定 `landed` 或 `dropped` 時可在 `carrier` 填實際班次代碼；sb 必須有該班次的開車紀錄，而且清單上要有車廂的完整 head，或車廂曾加入那班火車。設定 `landed` 時，填入遠端基底分支上已包含收件時 head 的完整 `commit`，以及發布的 `version`。每個必須部署的目標都要在這一輪通過 `deploy-verify`，讀回同一個版本。若曾回滾，先重新部署再驗證。回滾目標若對不上任何部署或驗證步驟，所有指定目標都要重做。沒有發布新版本時，逐一確認指定部署目標的原有版本後，用 `reason` 取代 `version`。改搭別班火車後，sb 仍會檢查先前班次的部署紀錄。若把唯讀查詢誤列為部署或回滾，只有收件的整合員能在火車結束後加填 `notDeployed: {steps, evidence}`，列出所有擋下落地的步驟及現有的佐證檔案路徑。步驟可寫成 `train#id`，只有一班火車因該編號受阻時才可只寫編號。 |

完整的表格與每個參數，見[工具](/pi-straw-boss/docs/zh-tw/reference/how-it-works/tools/)。

使用 pi-todo-ledger 時，建立或更新待辦可設定 `metadata.priority`：`low`、`normal`（預設）、`high` 或 `urgent`。例如 `todo {action:"update",id:7,metadata:{priority:"high"}}`。
要建立 `urgent` 待辦、把待辦升為 `urgent`，或在待辦仍是急件時更換 `metadata.ticket`，請在老闆親自開始的回合操作。優先級檢視裡的 `bossTurn: true` 表示這一輪是使用者在工作階段閒置時親自送出輸入而開始的。最後一則可見文字、一般性的許可、自動回合途中送入的訊息，以及子工作者啟動時的任務說明，都不算證明。否則，目前工作階段分支上對該張工單最近一次成功的查詢（`team_work` start 或 pickup，或 `ttt` show）必須明列優先級為 Urgent。查詢結果沒有優先級就不算。轉達的請求、shell 輸出和標籤都不算。請確認修改是否被接受。
從 sb 指定的交接來源匯入急件，可保留優先級。用 `pool` 新發急件時，sb 查發件者的證明；移入既有待辦時，則核對原清單。領件者可沿用發件時核實的優先級。

派工前先記下真正的依賴關係。如果 `#7` 要等 `#2` 做完才能繼續，用 `todo {action:"update",id:7,addBlockedBy:[2]}`。有效優先級從 `#7` 傳給 `#2`，再傳給 `#2` 的前置工作，不會反過來傳。把 `#7` 升為急件後，用 `#2` 或它的 UID 篩選，確認前置工作是否跟著升級；`#7` 仍要等 `#2`。互不依賴的待辦要各自設定優先級。每次呼叫 `subagent`，都用 `item`（UID 或 `<session8>#<id>`）綁定它自己的未完成待辦。

用 `board_read {only:"priority"}` 查啟動優先級的來源：`own` 是儲存的優先級（沒設定就用預設值）；`effective` 納入繼承來的優先級；`launch` 還會在老闆親自開始的回合把下限設為 `high`；`queued` 包含號碼牌原本的下限和已發布的待辦資料帶來的提升。下次讀取佇列時，相符的最新待辦資料可以提升號碼牌的優先級，不會改變 `queuedAt`，也不會啟動工作。`verified: true` 表示號碼牌所記的待辦編號與 UID 都對得上未完成的待辦，且號碼牌的優先級不低於目前的有效優先級。沒有 UID 的舊號碼牌無法從帳本更新。

先查 `blockers` 與號碼牌狀態。`ledger: "unavailable"` 不足以證明待辦已就緒。即使號碼牌已經不在，也要比對 `running` 是否有同名的工作者，不分大小寫。`running: null` 表示狀態不明，派工前先查主機。如果號碼牌尚未核實，先核對待辦綁定與帳本。別用 `subagent` 試探、取消後重排來更新優先級，或重複啟動 `starting` 或 `running` 的工作。待辦就緒且沒有同名工作者在跑，才進入下一步。號碼牌是 `granted` 且仍在放行有效期內，或是 `waiting`、已核實且待辦的有效優先級為 `urgent` 時，用同一個名稱和 `item` 呼叫一次 `subagent`。各優先級中，只有有效優先級為 `urgent` 才能跳過有人值守裝置的紅燈閘門。`high` 仍要等放行；無人值守裝置也仍受預算限制。

有人值守的電腦滿載（`red`）時，不是急件的 `worker` 啟動不會出發，而是在[啟動佇列](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/#裝置產能)拿一張號碼牌，拒絕訊息會先寫出撐住紅燈的讀數（各附紅燈門檻與解除門檻）、紅燈怎麼解除，以及它排第幾。紅燈撐滿 30 分鐘時，sb 會通知主塔台一次，列出吃最多記憶體的程序。`writer` 只有在記憶體狀況還不容許解除紅燈時才排隊；單是 CPU 滿載不必等。先做別的事：可以出發時 sb 會送來 `kind=capacity_grant` 訊息，從許可發出起按實際經過時間算，有效 10 分鐘。使用前確認待辦已就緒，且沒有同名工作者在跑。佇列依優先級排序；reader、scout、planner、reviewer、續跑、列車自己的步驟和子 agent 自己的啟動都不必等；紅燈遲遲不退時，等滿 60 分鐘清醒時間且符合條件的號碼牌可以獲得放行許可，不會自動啟動。每台裝置每過 15 分鐘清醒時間最多發一張這類許可。

## 角色與狀態

| 指令 | 做什麼 |
| --- | --- |
| `/boss` | 接手成為這個分頁的主 agent，即使它已經有一位。 |
| `/boss releaser` | 讓目前的工作階段成為專案的[發布者](/pi-straw-boss/docs/zh-tw/guide/releaser/)。請開啟整合功能後，在專案工作目錄執行。分頁沒有主 agent 時會先升任，但不會取代既有的主 agent 或發布者。這條指令不會授權部署。 |
| `/subagent <agent> <task>` | 指定角色和任務來啟動子 agent。用 `/subagent list` 查看角色。 |
| `/boss status` | 每個分頁的主 agent 與各座塔台。 |
| `/boss asks` | 這台電腦上在等你回答的問題：`call_tower` 的 boss 問題、開著的等待卡、隊友送到你這裡的等待，以及在等 `ask_user_question` 的單位，每題顯示為 `Q3 · 7m · 發問者 · 位置 · 主旨`，並寫出它卡住的 todo；這個 session 和它的子代理排前面。todo 面板透過 `straw-boss:ask-rows:v1` 畫的是同樣的列；見[等你回答的問題](/pi-straw-boss/docs/zh-tw/reference/how-it-works/browser-view/#等你回答的問題)。 |
| `/boss board` | 以文字顯示本機工作看板，包含各主 agent 的進度、完成數、更新時間，以及過時或已結束的對話。掛起的對話收成最後一行，需要有人處理的才留在清單裡。 |
| `/boss board away [專案 \| closed]` | 列出掛起的工作，在等你的排前面，接著是有條件的；或列出自己收工的分頁。 |
| `/boss board show <名稱或 id>` | 不打開就查看對話：最後的回答、待辦、在等什麼、session id 和檔案位置。 |
| `/boss pause <名稱或 id> [until <ISO 時間>] [-- 原因]` | [掛起](/pi-straw-boss/docs/zh-tw/guide/work-pool/#自己掛起分頁)已經收起來的對話：只有你，或你設的時間，能讓它回來。再下一次可以改時間。分頁還開著的對話目前不能掛起。 |
| `/boss resume <名稱或 id> [-- 要做什麼]` | 立刻繼續，不論是誰掛起的；也能重新打開自己收工的分頁。原本在等的事照舊。`/boss board wake` 效果相同。 |
| `/boss pool [list] [--project DIR]` | 這個專案的[工作池](/pi-straw-boss/docs/zh-tw/guide/work-pool/)：各項目的狀態（尚待認領但前置條件未滿足或時間未到時顯示 `blocked`）、認領者、點數、尚未滿足的前置條件數、最早開工時間 `until` 與綁定的工單編號。若專案沒綁定追蹤系統，你用 `/boss pool post` 張貼的工作排隊滿 24 小時後，下次查看清單時會提醒你一次，請你決定要完成、撤下或保留。 |
| `/boss pool post <subject> [--points N] [--every 1d] [--project DIR]`、`/boss pool drop <item>` | 以老闆身分把工作放進某個專案的池子，或撤下一個項目。 |
| `/boss pool promote <item>` | 要求工作池提早發出開票通知，不必等滿 24 小時。 |
| `/boss board log` | 帳本：sb 最近一天為這台電腦每個塔台記下的里程碑與報備，各附寄件者、報備的結束時間，以及它有沒有喚醒塔台。 |
| `/boss cars` | 這個 session 的車廂在哪裡：每節掛在它的 todo 底下（或「其他車廂」；調度員的火車在「火車」），顯示為 `📮 已送出`、帶發車規則的等發車、在火車的哪一關（`🚂 1127l ▰▰▰▱▱▱▱ merge 12m · 等 1127j`，關卡用火車自己的名字），或 30 分鐘內結束。和 todo 面板透過 `straw-boss:car-rows:v1` 畫的是同樣的列；見[車廂列](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/#車廂列)。 |
| `/boss owner <id>` | 查一張票的持有者。先顯示本機結果，不等其他裝置。只問同專案的團隊。若無法從本機工作池紀錄確認唯一的專案，其他裝置會顯示 `not asked`（未查詢）。若有待回覆的裝置，5 秒後再查。每個本機持有者一行（`ABC-42  doing     main "box2 api" (api/main, working) todo #14 since 07:12, child abc42-build running`），先列進行中，再列等待中，最後是已結束；兩個活著的主 agent 都把它標成進行中時，多一行衝突說明。即使還沒匯入 todo，也能從 `claimed` 這一列查到用 `team_work start` 領票的 session。沒有 sb server 時自行讀檔，並說車的狀況不明。 |
| `/boss tower` | 這個工作區沒有塔台在跑就開一座，並聚焦它的分頁。 |
| `/boss tower <prompt>` | 寫給這個工作區的塔台。 |
| `/boss tower -w <workspace\|head> <子指令>` | 對另一個工作區的塔台操作，如同塔台的卡片與輸入框所做的。寫給另一座塔台會先詢問。 |
| `/boss tower … status`、`parked`、`leave`、`new` | 塔台的狀態、被擱置的事件、讓對話帶著交接筆記結束、開新對話。 |
| `/boss tower … retry`、`deliver <id>`、`drop <id>` | 重試、送出或丟棄一個被擱置的事件。 |
| `/boss tower … [--answers W3] <message>` | 寫一則訊息；`--answers W3` 標記某個對你的等待在塔台收下訊息後即算已回答。 |
| 在塔台的 viewer 裡（`towerRuns.headless`） | 一行訊息送給塔台。單獨打一行時：`/stop` 讓 run 停下這一輪；`@<workspace> <text>` 把你的話直接送到那個塔台；`/yes N`、`/no N`、`/pick N <選項>` 回答 run 的對話框。貼上的文字不算以上任何一種。見[無介面的 run](/pi-straw-boss/docs/zh-tw/reference/how-it-works/the-sb-server/#無介面的-run)。 |
| `/boss head [status\|leave\|new\|close\|<message>]` | 傳訊息給指揮中心。沒人接手時，訊息才交給[主塔台](/pi-straw-boss/docs/zh-tw/guide/head-tower/)。主塔台頁面和手機也一樣，頁面會列出收件人和送達狀態。只輸入 `/boss head` 會開啟主塔台的工作區，切到它的分頁。 |
| `/boss head retry`、`parked`、`deliver <id>`、`drop <id>` | 主塔台的通知與被擱置的事件。 |
| `/boss head --answers W3 <message>` | 回答某個等待的訊息。 |

## 與 session 對話

| 指令 | 做什麼 |
| --- | --- |
| `/boss send <name\|key\|#todo> [--after] <text>` | 以老闆的身分寫給網上任何 session，如同頁面的輸入框所做的。`#63` 或 todo uid 寫給這個 session 清單中那項 todo 的負責者；子 agent 照 Herdr 顯示的名稱指名。`--after` 讓它排到該 session 閒下來時。名稱有空格要加引號：`/boss send "fix login" hi`。 |
| `/boss stop <name\|key>` | 在 session 裡按 Esc，如同頁面的停止（會先在 pi 裡詢問）。 |
| `/boss answer` | 列出其他 session 正在等的對話框（select、confirm 或問卷，附編號的選項）。 |
| `/boss answer <name\|key> [<choice number \| text> \| --cancel]` | 回答其中一個，如同頁面所做的，經過同樣的 server 檢查。沒有輸入選項時，pi 會問。祕密絕不從這裡回答：請在那個 session 的終端機輸入。 |

## 記憶與自動模式

| 指令 | 做什麼 |
| --- | --- |
| `/boss memory [-w workspace]` | 讀塔台的記憶：長期指示、決定、等待事項，以及等你處理的提案。 |
| `/boss memory confirm P1`、`reject P1` | 確認或拒絕塔台的提案。 |
| `/boss memory add standing\|decision <text>`、`edit S1 <text>`、`delete D1`、`resolve W1` | 自己修改記憶。 |
| `/boss memory done\|choose\|decline W<n>` | 處理一個等待事項；自動模式結束後，它擱置的卡片也在這裡。 |
| `/boss memory reopen W<n>` | 收回提出者替你記下的答覆：卡片會再問你一次，提出者也會收到通知，知道這張卡片還沒有答案。 |
| `/boss rule` | 列出生效中的規定與偏好。 |
| `/boss rule lift R1` | 讓一條規定在所有 session 失效。 |
| `/boss rule undo R1` | 收回最後一次放行，也就是單獨放行的部分或整條解除。從來沒放行過的規定，會整條取消。 |
| `/boss ship` | 列出這個專案的[上線清單](/pi-straw-boss/docs/zh-tw/guide/ship/#清單)：等合併、正在合併、退回的，以及最近的版本。 |
| `/boss ship on`、`/boss ship off` | 讓 sb 合併這個專案的 agent 用 `ship` 交的分支，或停用。`on` 會列出部署指令，並算是你對它們的同意（[用 ship 部署](/pi-straw-boss/docs/zh-tw/guide/ship-deploy/)）。走合併火車的專案還不能換過來。 |
| `/boss ship hold lane [until 14:00\|2h]`、`/boss ship go lane` | 暫停合併，以及讓它繼續。正在合併的會先做完。把 `lane` 換成目標的名稱，就只管那裡的部署。 |
| `/boss wait [-w workspace \| label \| head]` | 掛起的分頁若在等你，可選「繼續」，也可列出等你處理的等待卡片，並按下其中一張：完成、選一個選項、略過、回覆塔台，或開始輸入機密。有裝 rpiv 的 `ask_user_question` 時，可用 Tab 換張，選「自行輸入」回覆塔台；沒裝則沿用原本的對話框。按下、略過或回覆之後直接開下一張還在等的卡片（卡片的動作裡有**下一張**與**全部卡片**）。塔台的常駐 pane 會自己把卡片一張接一張畫出來：↑↓ 或數字標記一列，Enter 按下，←→ 換張，Esc 把按鍵還給訊息列，`/wait` 把卡片叫回來；你回答的期間不會啟動塔台 run（到最後一個卡片按鍵之後約一分鐘為止，總共最多 5 分鐘）。不回報按鍵的地方（管線、`TERM=dumb`、Windows），`/wait` 是數字選擇器。 |
| `/boss auto` | 顯示自動模式的狀態與上一份回來清單的摘要，並列出夜間規則代為決定的問題和仍在等你的問題。 |
| `/boss auto alert [文字]` | 在這裡收集各分頁的計畫與問題，不會開啟自動模式。再輸入一次可更新交代的內容。 |
| `/boss auto ask` | 在終端機打開[決策清單](/pi-straw-boss/docs/zh-tw/guide/auto-mode/)，第一個按鍵就有效。重新整理時游標留在同一題；在別處回答或撤回的題目會停在原處，直到按 Tab、← 或 →。按 Tab 移到 **Submit** 核對，再按 Enter 送出（第一秒內按 Enter 不會送出任何東西），或按 Esc 保留勾選，稍後在同一個工作階段繼續。 |
| `/boss auto on [文字]`、`/boss auto confirm`、`/boss auto off` | 請求自動模式並在終端機確認；確認一個等你確認的請求；結束它，把每張仍在等你的卡片整理成一份清單拿給你看（仍開著，等你回答），並印出回來清單。自動模式已經關閉時，`off` 會和 `/boss auto` 一樣印出上一份清單。 |

GUI 的記憶面板做的和 `/boss memory` 一樣。見[塔台記憶](/pi-straw-boss/docs/zh-tw/reference/how-it-works/the-sb-server/#塔台記憶)。

## 開啟與關閉

| 指令 | 做什麼 |
| --- | --- |
| `/boss open base <dir> [label]` | 頁面的＋新基地：在 `<dir>` 開一個有一位聊天者的基地。 |
| `/boss open chatter [dir]` | 在這個 session 旁，或在 `<dir>` 裡自己的分頁，開一位聊天者（`open member` 仍可用）。 |
| `/boss open main <dir> [prompt]` | 在這個基地的新分頁開一位主 agent，以 prompt 作為它的第一則訊息。 |
| `/boss core` · `/boss core status` | 查看[核心試用](/pi-straw-boss/docs/zh-tw/guide/core/)（預設關閉）的適用範圍、版本、執行中的 agent 數和連線指令。 |
| `/boss core on` · `/boss core off` | 讓這個專案（含工作樹）的新主 agent 在核心或 Herdr 開啟。現有 agent 留在原處。 |
| `/boss core on all` · `/boss core off all` | 一次設定所有專案，清除個別專案的例外設定。 |
| `/boss core move [編號]` | 在 Herdr 和核心之間移動閒置的主 agent，在新窗格繼續原對話。省略編號就移動目前的主 agent，也可以指定對話、窗格或核心編號。 |
| `/boss core show [編號]` | 開啟或切換到 Herdr 的檢視分頁。關掉分頁後，主 agent 會繼續執行。 |
| `/boss core attach [編號]` | 列出從終端機查看主 agent 的完整指令。 |
| `/boss core install` | 確認後在這台 Mac 執行 `sbcore install`。 |
| `/boss wrap` | 協調者、整合員或發布者閒置時，可選擇未完成的個人待辦要留在哪裡。選好去處還不算核准收工。 |
| `/boss wrap save [摘要]` | 把所有未完成的個人待辦移到專案的本機 `ttt` 看板，再回報收工。現在就能做的也一起移。 |
| `/boss wrap leave [摘要]` | 回報收工，原待辦不動。重開同一個工作階段、回到原分支就能繼續。見[未完成的待辦要留在哪裡](/pi-straw-boss/docs/zh-tw/guide/work-pool/#未完成的待辦要留在哪裡)。 |
| `/boss close` | 退出這個 session 並關閉它的 pane。 |
| `/sb-rotate retry` | sb 提示時，在原本的 pi 執行環境確認同一次未完成的輪替是否撤回或接收。接收端若在串流中重試，會等回合結束。指令不會發起第二次輪替；重新載入或失去程序後，也不能拿它復原即時移交。 |
| `/boss close <name\|key>` | 確認後退出另一個單位、一個小隊或一個基地。在名稱前加 `unit:`、`squad:` 或 `base:`，可以限縮符合不只一個的名稱。 |
| `/boss close all [<workspace>]` | 退出一個基地的塔台、主 agent 與聊天者並關閉它。任何會因此遺失的執行中內容都會讓它什麼都不關，並列出每個原因。 |
| `/boss dismiss [all\|<name>]` | 從網上隱藏已完成的子 agent。 |
| `/boss park [all]`、`/boss unpark [all]` | 機器負載過大時，停放這個主 agent 正在跑的子 agent：先記錄再取消，worktree 與 commit 都留著。恢復時讓它們接續，並告訴每一個它的 monitor 與 loop 已不在。`all` 在這台電腦上每個活著的主 agent 裡做。見[停放與恢復](/pi-straw-boss/docs/zh-tw/reference/how-it-works/the-subagent-host/#停放與恢復)。 |

`<dir>` 相對於這個 session 的資料夾（`~` 是家目錄；有空格的路徑要加引號）；server 只接受家目錄底下的資料夾。

## sb server

| 指令 | 做什麼 |
| --- | --- |
| `/boss server` | 顯示 sb server，沒在跑就啟動它。 |
| `/boss server stop` | 確認後刻意停掉它。除了老闆的指令，沒有東西會再把它啟動。 |
| `/boss server restart [reason]` | 確認後在同一個 port 重新啟動它，確認會指名正在跑的火車。開著的頁面會自己重新連線。 |
| `/boss server logs [n]` | 它的 log 最後 `n` 行（預設與上限都是 200）。 |
| `/boss reload [--except ID,…] [--stale] [--include-armed] [<name\|id>…]` | 重載這台電腦上閒置的 session，自己排最後。列車、整合者和正在驗收的主 agent 要指名才會加入，`--except` 指定排除的優先。分頁正忙、有子 agent 或列車步驟在跑時，仍要等。使用 pi-todo-monitor 0.3.0 以上版本時，監控工作和迴圈都不必等。舊版要等，除非加上 `--include-armed`。期限後才觸發的排程通常不必等，但若已進入延遲觸發期，或一分鐘內就到排程時間，仍要等。`/boss reload status` 顯示這一輪；`/boss reload cancel <pass>` 結束它。見[重載一輪](/pi-straw-boss/docs/zh-tw/reference/how-it-works/the-sb-server/#重載一輪)。 |
| `/boss locale` | 顯示 sb 的語言（英文或繁體中文）與它的來源：`config.json` 的 `locale`，否則取自環境變數。 |
| `/boss locale zh-TW` · `en` · `auto` | 寫進 `config.json`，或改回取自環境變數（`auto`）。server 與 `/boss` 指令立即生效，塔台提示在下次啟動時生效；已寫好的卡片保留原本的語言。見[語言](/pi-straw-boss/docs/zh-tw/reference/how-it-works/the-sb-server/#語言)。 |

## 角色

| 指令 | 做什麼 |
| --- | --- |
| `/boss roles-check [資料夾]` | 把每個角色 `tools:` 列的名稱，和這個 session 的工具、以及只有子 agent 才有的名稱（`caller_ping`、`subagent_done`、`thread_post`、`thread_wait`）比對。這個 session 沒有的名稱，或只有上層才有的名稱（sb 自己的工具、pi-herdr-agents 的 worktree 工具），都算失敗。不給資料夾時讀 sb 自己的 `roles/`；發版前請指名 checkout 裡的 `roles/`。它不啟動任何東西；以 `--tools` 或 `--exclude-tools` 啟動的 session 會拒絕執行。 |
| `/boss doctor`、`/boss doctor fix` | 這個 session 的 doctor 報告；`fix` 讓已註冊但未啟用的預期工具重新啟用。每次 session 開始也會檢查一次，缺少預期工具時發出警告。 |

見[角色包](/pi-straw-boss/docs/zh-tw/reference/how-it-works/the-role-pack/)。

## 瀏覽器檢視

| 指令 | 做什麼 |
| --- | --- |
| `/boss gui` | 從任何 session 在瀏覽器裡開啟網；沒有 sb server 在跑就啟動它，並印出 URL。 |
| `/boss gui stop` | 停掉 GUI，直到下一次 `/boss gui`。 |
| `/boss gui rotate` | 確認後給 GUI 一個新 token：每支手機都解除配對，舊位址回應 403。 |
| `/boss gui view`、`/boss gui view auto\|standard\|geek\|raven\|storybook\|quiet` | 顯示或設定設成自動的裝置的預設檢視。只有這個指令能設定。禪是模式，用頁面頁首的切換鈕選擇，所以 `zen` 會被拒絕。 |
| `/boss gui remote`、`/boss gui remote off` | 透過你的 tailnet 用手機連到 GUI。見[手機與遠端存取](/pi-straw-boss/docs/zh-tw/guide/phone/)。 |
| `/boss gui lan`、`/boss gui lan off`、`/boss gui lan reset` | 讓同一個 Wi-Fi 上的手機不用 Tailscale 就能連到 GUI。 |
| `/boss gui devices`、`/boss gui unpair <id\|all>` | 列出已配對的手機；解除其中一支或全部的配對。 |

pi 自己的指令，例如 `/compact` 和 `/model`，在 session 的輸入框下面有按鈕。見[瀏覽器檢視](/pi-straw-boss/docs/zh-tw/guide/browser-view/)。

## Straw Link

| 指令 | 做什麼 |
| --- | --- |
| `/boss link on` | 在這台電腦設定 Straw Link，如同頁面的設定按鈕所做的。 |
| `/boss link [status]` | 這台電腦的團隊與成員，以及等待中的加入請求。 |
| `/boss link decide <id> approve\|refuse` | 核准或拒絕加入請求。核准有人看管的裝置時，會請你選出新電腦顯示的安全字。 |
| `/boss link create <relay> <dir> [--share status\|presence] [--label x]` | 為專案資料夾建立團隊。relay 的 token 會在遮蔽的畫面上詢問。 |
| `/boss link join <invite \| @file> [--project <dir>] [--share …] [--label x]` | 加入團隊；印出給邀請者的四個安全字。 |
| `/boss link invite <team> [unattended <device id>]` | 確認後建立邀請，就像頁面的「邀請」與「邀請無人值守裝置」。邀請文字畫在自己的畫面上，絕不進入聊天。 |
| `/boss link invite show\|cancel <hash>`、`link join cancel` | 在自己的畫面上顯示一個開著的邀請、取消它，或取消進行中的加入。 |
| `/boss link leave <team> [--force]` | 確認後離開團隊。 |
| `/boss link trust <device> reply\|forward\|dispatch` | 確認後設定隊友裝置送來的訊息能做什麼；確認會說明各等級讓它能做什麼。 |
| `/boss link role <team> <device> admin\|member` | 確認後讓團隊的某部裝置成為管理員或成員（管理員的操作）。 |
| `/boss link remove <team> <device>` | 把裝置移出團隊（管理員的操作）。確認會說明該裝置不能再讀或送，團隊金鑰也會為留下來的裝置更換。 |
| `/boss link rotate <team>` | 確認後為每部裝置更換團隊的金鑰（管理員的操作）。 |
| `/boss link confirms`、`link confirm <id> allow\|deny` | 隊友的塔台正在等的 confirm，以及對它們的回答。 |
| `/boss link asks`、`link answer <id> <number \| text>` | 無人值守裝置轉送來的問題，以及對它們的回答。 |
| `/boss link units [box]`、`link stop <box> <main \| handle start> [--interrupt] [reason]` | 無人值守的盒子回報的單位，以及請盒子停掉一位主 agent。 |
| `/boss link hold <box> [--main <name\|key>] [--hours n]`、`link release <box>`、`link holds` | 為這裡的主 agent 接管隊友的無人值守盒子（先確認；除非 `--main` 指名另一個，否則是這個 session）、解除接管，以及列出這台電腦的接管與每台盒子是否認可。 |
| `/boss link held`、`link held end` | 在被接管的盒子上：哪位隊友接管它，以及在這裡結束接管（先確認；會通知那部裝置）。 |
| `/boss link operate`、`/boss link operate off` | 這台電腦為操作無人值守的盒子而開的 session；結束它們全部並保持操作關閉。 |
| `/boss hooks`、`hooks grant <repo\|.> <hours> <reason>`、`hooks revoke <id>` | 在無人值守的盒子上，於它的 pi 終端機輸入（直接或透過 operate）：允許 agent 略過某儲存庫 git hook（`--no-verify`、`commit -n`、`-c core.hooksPath=…`、指名 core.hooksPath 的 `GIT_CONFIG_*`、`HUSKY=0`，或設定 `core.hooksPath` 的 `git config`）的核准，否則 sb 在那裡會拒絕；一項核准最多 168 小時，涵蓋該儲存庫的每個 worktree，但涵蓋不了 `git config --global` 或 `--system`。那裡的 agent 不得寫入、編輯或提到 `hookgrants.json`。 |

## 遠端機器

| 指令 | 作用 |
| --- | --- |
| `/boss remote [machine]` | 無人值守的機器上在跑什麼、每件工作是誰送的，以及你送了什麼過去，內容和[遠端機器](/pi-straw-boss/docs/zh-tw/guide/remote-machines/)頁面相同。指定機器名稱時，另外列出幫手、在跑的指令、機器上有的東西、結束了哪些和發生過什麼。只能查看。 |

## 從 shell

在套件資料夾裡執行 `node dist/server/cli.mjs`，會執行 sb server 自己的指令：

| 指令 | 做什麼 |
| --- | --- |
| `cli.mjs past QUERY`、`cli.mjs past fill [--dry-run]` | 查過去的工作，或從主 agent 的工作階段補登紀錄。加 `--dry-run` 只統計筆數。 |
| `cli.mjs attention` | 直接讀取 `attention.json`，不連擁有者的控制 socket。輸出的 JSON 以 `active`、`clear` 或 `unknown` 表示狀態；快照過期或不存在時為 `unknown`。 |
| `cli.mjs status [--url]`、`cli.mjs logs` | server 的狀態與它的 log。`status` 不印出瀏覽器頁面的存取 token；`--url` 會加上含 token 的網址，所以不要把它放進 agent 的輸出。 |
| `cli.mjs tower-inventory` | 列出 pi 預設工作階段目錄裡，這台 server 保留的塔台紀錄仍指向的檔案。輸出的 JSON 按檔案分組，可看出哪些執行共用一份檔案。不讀取對話內容，也不改動檔案。 |
| `cli.mjs worktrees prune [--json] [--apply]` | 列出可清理的閒置 Git 工作樹及其他工作樹保留的原因。加上 `--apply` 才會重新檢查並刪除；Git 拒絕時回報原因，不強制移除工作樹或分支。 |
| `cli.mjs tidy [--look] PATH…` | 刪除呼叫它的工作階段自己的建置資料夾，例如 `target`、`node_modules`，不必先問。每個資料夾都先檢查，沒通過的會留下並說明原因。檢查要一分鐘以上，所以呼叫時不要設太短的時限。加 `--look` 只說明會怎麼做，不刪除。 |
| `cli.mjs queue --workspace ID (--dry-run \| --quarantine SNAPSHOT \| --restore SNAPSHOT)` | [檢查塔台佇列](/pi-straw-boss/docs/zh-tw/guide/tower-queue/)。先預覽。若指定 `--ids ID,ID`，預覽和隔離時要給同一組 ID。只有本機擁有者能在 server 停止後隔離或還原；還原後整批擱置，等人檢查。 |
| `cli.mjs prune --dry-run` | 預先計算會清除多少過期角色紀錄、已結束火車檔和消失工作區的塔台資料夾。不寫入資料目錄。 |
| `cli.mjs up`、`cli.mjs stop`、`cli.mjs restart` | 在 server 與 GUI 沒在跑時啟動它們；停止或重新啟動 server。有火車在跑時，`restart` 以及 `up` 的升級或桌面開關重啟都會被拒絕；帶 `--reason` 的 `--force` 照樣重啟。 |
| `cli.mjs serve` | 在前景執行 server，作為[無人值守裝置](/pi-straw-boss/docs/zh-tw/guide/unattended-device/)的連線持有者。 |
| `cli.mjs up --dir <folder> --label <name>` | 桌面模式，給自己顯示頁面的 shell 用：需要 `STRAW_BOSS_DESK=1`。見[桌面模式](/pi-straw-boss/docs/zh-tw/reference/how-it-works/the-sb-server/#桌面模式up---dir)。 |
| `cli.mjs watch <key> [--idle 20m] [--quiet 30m] [--deadline <ms>]` | 單位、主 agent 或隊友裝置 `link:` 鍵每有變化就印一行 JSON，給 `MonitorCreate` 用；遇到 `gone` 或 `expired` 結束。 |
| `cli.mjs procs`、`cli.mjs procs reap --checkout <path>` | server 知道的工作者；停掉持有某個 checkout 的程序。 |
| `cli.mjs owner <id> [--here] [--json]` | 與 `/boss owner` 一樣查單張票，列出本機持有者（本地時間）與其他裝置的回覆，或輸出 JSON（`owners`、`peers`、`unknown`）。加上 `--here` 只查這台電腦，不詢問其他裝置。同一個 app 和 SHA 在 `returned` 之後又有 `forwarded` 紀錄，表示已重送，正在等接件。若 `resend` 顯示 `unknown`，請到列車或整合員所在的主機核對 app 和 SHA。沒有 server 在跑時會拒絕，並說明如何啟動。 |
| `cli.mjs pane close <pane> [--checkout <root>] [--force]` | 關掉這個工作區裡一個死掉的 agent pane（由 `boss_close_main` 用的那張表決定；其他 pane 只有老闆能用 `--force` 關），並確認它真的不見了（Herdr 還列著同一個 terminal 就再關，最多關三次），再停掉它留下的東西：它的 shell 底下的行程樹，一次一個確認過的行程，加上 `--checkout`（linked worktree 的根目錄）時在那裡工作的程序，絕不包括這個指令本身。印出一行 JSON，列出還留著的 `left`；pane 還在或有東西留下時結束碼為 1。見[確認過的 pane 關閉](/pi-straw-boss/docs/zh-tw/reference/how-it-works/process-hygiene-and-slots/#確認過的-pane-關閉)。 |
| `cli.mjs ward <pane>` | 已退役：拒絕並指向 `sb_ward`（結束碼 1）。看守只能由主 agent 自己的 pi 行程設定、列出和停止，它帶著登記密鑰；shell 沒有。見[看守一般 pane](/pi-straw-boss/docs/zh-tw/reference/how-it-works/process-hygiene-and-slots/#看守一般-pane)。 |
| `cli.mjs doctor --session <id\|prefix\|pane> [--json]` | 從外部替另一個 session 診斷：用 pi 的 loader 重新載入一次、它的 session 檔被拒絕的工具、它的 pi 啟動時間對照安裝時間。有故障時結束碼為 1。 |
| `cli.mjs train status\|check\|gate\|clear\|end\|notices\|archive\|waits` | [合併火車](/pi-straw-boss/docs/zh-tw/guide/merge-train/)的火車、車廂單、關卡與車廂通知。`status --state live,stale,ended,unreadable` 只留下這些狀態的列。結束的火車會離開清單、移到歷史區；`status --train CODE`、`status --state ended` 和 `notices --train CODE` 仍看得到它。`archive` 印出歷史區有幾列火車；要退回還沒有歷史區的版本時，先執行 `archive --off`，把每一列都放回原處。`waits` 列出正在等車廂或火車的待辦，以及 sb 會怎麼處理每一項；它不寫入任何東西。`status --watch [--every <seconds>]` 每 60 秒（或指定的秒數，10 到 2147483）再看一次，每看一次印一行 JSONL 的 `progress`，不論有沒有變化，所以開在它上面的 `MonitorCreate` 不會在沒有變化時逾時；stdout 關閉時以結束碼 1 結束。`check` 可以在專案或其中任何資料夾執行，沒有 `--app-accept` 時要求 app 的 `integration.accept`，並檢查車廂單的 `head:` 是認得的 commit、且是它的分支在 origin 上的頂端。`end --project P --train CODE --outcome landed --commit SHA`（或 `--outcome none`）`--reason TEXT --evidence TEXT` 結束一列過時的火車（仍持有部署目標的，先清掉那個目標）。`landed` 的結束不會讓任何車廂落地：它列出整合員為這列火車收下的車廂（`cars`，附各自的協調者），由整合員逐一用 `train_car landed` 設定；sb 依火車開啟時讀到的 base 與 remote 檢查，並且要等到沒有窗格帶著這列火車的代號才允許。 |
| `cli.mjs pool post\|run\|claim\|done\|return\|renew\|list` | 從腳本使用[工作池](/pi-straw-boss/docs/zh-tw/guide/work-pool/)。`post --project DIR --subject TEXT [--points N] [--every 1d]`（或 `--json FILE`）放進一個項目；`run --project DIR --subject TEXT --points N --pid PID [--label L] [--lease 2h]` 替 `script:<label>` 放進並認領一個項目，裝置會一直把這份工作算進去，直到 `done --item ID --claim N`、`return`、pid 結束或租約到期（`renew` 續約）；`done`、`return` 和 `renew` 要指名 `run` 或 `claim` 印出的認領編號，期間已退回的認領會被拒絕；在沒有空位的無人值守裝置上，它以准入的理由結束，代碼 1。 |
| `cli.mjs capacity load\|waits [--since 24h] [--json]` | [負載監測](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/#裝置產能)取樣的報表，直接讀檔，不必問 server。`load` 印出每小時的負載（Windows 為忙碌比例）、可用記憶體、swap、green／amber／red 各幾分鐘、電腦睡著幾分鐘（不算進任何等級），以及 sb server 自己的 CPU、記憶體與最長停頓（剛醒來的取樣，其停頓就是那段睡眠，不算）；`waits` 印出各等級的時數與各優先層級以清醒時間計的准入等待（p50、p95、最大值），取自啟動佇列的 `admit-granted` 紀錄（`awakeMs`；舊版 server 的紀錄則用牆上時間）。等級也計入 swap 增量、大小，以及 Linux 的記憶體 PSI。`--since` 接受 `30m`、`24h` 或 `7d`。 |
| `cli.mjs heavy run --class <c> --tier <t> --session <id> [--name <n>] [--label <l>] [--matched <m>] [--bypass boss\|tower] -- <program> [args]` | sb 套在重型 `MonitorCreate` 指令外的包裝（[重型工作名額](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/#裝置產能)）：等待名額（每分鐘印一行 JSON 進度），在自己的行程群組裡帶著 `SB_HEAVY_HELD` 執行程式，群組結束前都持有名額，結束碼即程式的結束碼（被停止時為 143）。不必手動輸入。 |
| `cli.mjs heavy list [--json]` | 生效中的重型工作名額、持有者（標籤、名稱、優先層級、pid、已持有幾分鐘、指令；主要 server 在跑時，再加上各自的用量：清醒分鐘數、核心數、記憶體、行程數與它們的峰值、CPU 秒數；連續 10 分鐘沒用 CPU 的，還會列出已閒置多久、名額有沒有借出）與依服務順序排列的等待者，直接讀 `<state>/locks/heavy/` 與 `<state>/capacity/_heavy-usage.json`，不必問 server。 |
| `cli.mjs hold start --scope test\|build\|browser\|all --why <text> --until 12:30\|2h [--disk 40G] [--pressure 1\|2]`、`hold except [<hold>] --session <id> [--with <text>]`、`hold extend [<hold>] --until <time\|duration>`、`hold end [<hold>]`、`hold list [--json]` | 讓這台電腦的測試、建置或瀏覽器工作暫停一陣子（[暫停重型工作](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/#裝置產能)）。`bash` 呼叫會被拒絕，並寫明是誰暫停的、原因、何時結束和怎麼取得放行；重型監看、`turn run` 和列車閘門會等待並保留位置；已經在執行的照常跑完。輕量指令、部署、還原版本和你自己的回合絕不會被擋；程式、腳本或 `make` 目標的名稱就是 `deploy` 或 `rollback`，或是由 `vercel`、`wrangler` 這類發布工具執行，才算部署或還原。主 agent、塔台和你都能開始暫停，一定要寫結束時間，最遠 6 小時後；`--disk` 和 `--pressure` 可讓它提早結束。開始的人、塔台和你可以放行某個 session 或結束暫停，加上 `--with`（至少 4 個字元）就只放行含有這段文字的指令；只有開始的人能延長。子 agent 要請它的主 agent 處理。 |
| `cli.mjs turn run --line <name> --what <text> --est 10-20m [--cap 30m] [--key <key>] [--at 08:00 \| --after 08:00\|<entry>] [--urgent <why>] -- <program> [args]` | 在共用機器或資料庫的隊伍裡等待輪到自己（[資源排隊](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/#資源排隊)），執行程式，到上限就停止它和它啟動的所有行程，然後交給下一個。工作準備好就加入隊伍；要等另一項工作時用 `--after <entry>`；只有外部限制（老闆或客戶指定、部署時段）才寫時間。預估最長不超過 3 分鐘的項目會排在較長的前面，但不會越過已等滿 30 分鐘、排在最前面，或由人手動排定位置的項目；同一個 `--key` 最近幾次實際超過 3 分鐘時，仍算較長的項目。`--at` 預約一天內的開始時間：在那之前，上限會撞到預約的工作不會開始；時間一到，它就排在最前面。時段重疊的第二個預約會被拒絕；session 已持有這條隊伍的使用權時，在裡面預約也會被拒絕。超過預約時間 5 分鐘才重新執行同一個指令，會當成一般項目排隊，不會預約到隔天。4 小時內剛過、又找不到先前預約的時刻會被拒絕：要現在開始就拿掉 `--at`，要隔天就寫出日期。到上限前 5 分鐘（上限較短時為上限的五分之一）會先通知這個 session。程式自行結束時，留下的行程最多讓下一個多等 60 秒，不會被停止。停止只會結束本機的 `ssh`，遠端執行的工作不受影響：請用 `ssh -tt`，或在遠端用與上限相同的 `timeout`。結束碼即程式的結束碼；到上限為 124；併入另一個項目、程式沒有執行為 125；被停止為 143。放在 `MonitorCreate` 裡使用。 |
| `cli.mjs turn join --line <name> --what <text> --est 10-20m [--cap 30m] [--key <key>] [--at 08:00 \| --after 08:00\|<entry>] [--urgent <why>]`、`turn start\|end [<entry>]`、`turn extend [<entry>] --by 10m` | 讓驗收、開發伺服器這類無法用一行指令完成的工作也能排隊。`join` 加入隊伍，輪到時 sb 會喚醒這個 session。請在 5 分鐘內用 `start` 接手，否則先讓下一個使用；第二次錯過就離開隊伍。`end` 交給下一個（失敗加 `--failed`，想讓出並重新排隊加 `--yield`）；`extend` 可延長一次，最多為上限的一半。到了上限，sb 先問這個 session，沒有回應再問塔台；只要 session 還在，sb 就不會收回已經開始的使用權。 |
| `cli.mjs turn attach [<entry>] --to <entry>`、`turn order <entry> --before <entry>` | `attach` 請另一個項目執行時一併完成你的工作。對方同意時，用同一個 `--key` 重新加入或重新執行，並加上 `--carries <entry>,<entry>`；之後它順利完成，兩個項目都算完成，否則你回到原來的位置。`order` 供專案統籌調整自己專案的 session 所排的項目，不論指令在哪個資料夾執行，把較後執行的項目往後移；其他調整請用 `call_tower` 找塔台，`why` 填 `shared`，第一行寫 `line: <name>`。 |
| `cli.mjs turn lend --what <text> --est 80m --words "<他的整則訊息>"`、`turn lend --by 30m \| --until 16:00`、`turn back` | [借用你的電腦（英文）](/pi-straw-boss/docs/reference/how-it-works/how-it-works/#your-mac-is-lent)：你用自己的話答應借電腦時，由 agent 記下；也用來更改預計結束的時間，或歸還電腦。sb 會核對你的話，只收你最近一小時內給那個 agent 的整則訊息或回答。要問你借電腦時，agent 在 `call_tower` 的 `boss` 或選擇卡上填 `mac`。 |
| `cli.mjs turn list [--line <name>] [--json]` | 每條隊伍：目前輪到誰、已用時間與預估範圍和上限的對照、依順序排列的等待者、預測時間，以及提前或算作較長的原因；保留中的位置列在等待者下方，最後是最近幾次執行；直接讀 `<state>/locks/lines/`，不必問 server。 |
| `cli.mjs reload [--session <id\|name>[,…]] [--except ID,…] [--stale] [--include-armed] [--deadline 30m] [--why <text>] [--watch] [--json]`、`cli.mjs reload status [<pass>]`、`cli.mjs reload cancel <pass>` | 在執行中的 sb server 啟動、查看或取消一輪重載。和 `/boss reload` 一樣，結果會列出排除的對象和原因。要重載列車、整合者或正在驗收的主 agent，請用 `--session` 指名。選項相同才能加入執行中的重載；要改選項，請等這輪結束或先取消。從主 agent 的 shell 執行時，只有這台電腦的常駐主 agent 可以啟動，它排最後；其他主 agent、聊天者或子 agent 會被拒絕，改請老闆（`/boss reload`）或主塔台處理。`--watch` 每看一次印一行 JSONL 的 `progress`，供 `MonitorCreate` 使用，最後一行是 `monitorOutcome`；有 session 被略過或失敗時結束碼為 1。見[重載一輪](/pi-straw-boss/docs/zh-tw/reference/how-it-works/the-sb-server/#重載一輪)。 |

見 [sb server](/pi-straw-boss/docs/zh-tw/reference/how-it-works/the-sb-server/)，以及從一般 shell 讀網的 [從 shell](/pi-straw-boss/docs/zh-tw/reference/how-it-works/from-a-shell/)。

`train clash --app NAME (--head SHA | --slip FILE) [--json]`：只用本機已有的提交比對排隊車廂，不從遠端抓取。提供車廂單時，也會比對工單和分支。即便發現衝突或無法判定，結束碼仍是 0；參數用錯才是 2。

`train check --accept <file|none> --slip <file>`：在 `review:` 後另起一行寫 `risk:`：`light|medium|heavy @ <sha40> | scope: <變更與受影響的使用者> | signals: <依據一>; <依據二>`。範圍最多 160 字；列一至六項依據，每項最多 80 字。工作者在最終提交申報；專案若有評級指令，先執行再申報。協調者將原文抄入交接與車廂單。審查後只要有新提交，就要在新的提交補申報。車廂單的 `needs: <app>@<semver>`（每個 app 一行）會對照被需要的 app 的 auto 目標回報的版本（它在 `integration.targets` 裡那一項的 `version`）：結束碼 0 表示通過，2 表示拒絕（被需要的 app 沒有任何版本來源），3 表示暫緩（`held`：版本較低，或此刻讀不到）；車廂維持已收下，等之後的檢查通過才出發。
