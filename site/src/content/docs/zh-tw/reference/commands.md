---
title: 指令
description: pi-straw-boss 給智慧體的每個工具，以及每個 /boss 指令。
---

智慧體呼叫**工具**；你在 Herdr 裡任何 pi session 輸入 **`/boss` 指令**。
`/boss` 指令只屬於老闆親自輸入：塔台 run、隊友 run 或已配對裝置的輸入框都不能輸入，除非某一列另有說明。
`/boss` 與 `boss_promote` 在子工作區裡無法使用。

「誰有」欄指 session 的種類，定義見[概念](/pi-straw-boss/docs/zh-tw/guide/concepts/)：

- **已加入的 session**：每個加入分頁的網的 pi（聊天者與主智慧體）。
- **塔台**：塔台的 run；列上有寫時，也包括主塔台的。
- **本機塔台 run**：塔台在這台電腦上的 [run](/pi-straw-boss/docs/zh-tw/guide/concepts/#塔台怎麼運作)，不含隊友的「隊友 run」。

## 工具

| 工具 | 誰有 | 做什麼 |
| --- | --- | --- |
| `boss_promote` | 已加入的 session | 成為這個分頁的主智慧體；分頁已有存活的主智慧體時會被拒絕。聊天者第一次呼叫 `subagent` 或第一次建立待辦（`todo` 或 `flow`）時，也會這樣升任。`topic {name, scope, repos}` 提議它的主題，由塔台記下（[主智慧體的主題](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/#主智慧體的主題)）。 |
| `call_peer` | 聊天者、任何種類的主智慧體、列車（從它的回合開始啟用） | 在標頭之下發訊息給 sb net 裡的同伴；sb 在呼叫當下找出對方，已交接的對象會送到接班者。`to`：`sender`（最後寫給你的人）、`caller`（開啟你的人：開啟者、接班者的舊 main、整合員的塔台、列車的整合員）、`main`（你分頁的主智慧體；帶 `of` 時，以精確名稱、待辦項目鍵或分頁 id／標籤找另一個活著的主智慧體）、`integrator`（你 checkout 所屬專案唯一的整合員）。找不到或多個相符時拒絕，並說出找到了什麼（至多五個候選）。`ask: true` 會標上 `reply=expected`，回覆以 intercom 訊息送來。主智慧體不帶 `of` 呼叫 `main` 會被拒絕（那就是自己）；塔台用 `tower_send`／`tower_reply`。 |
| `boss_watch` | 分頁的主智慧體與火車（塔台執行開啟時） | 請 sb server 盯著網裡的一個單位（`key`、`quiet`、`idle`、`until`、`stop`；不給鍵就列出你的盯守），每有變化就用一行字叫醒你：每個盯守每分鐘最多一則、只送最新狀態、每小時 12 則，你在工作時等這一輪結束再送。見[用 boss_watch 盯著一件事](/pi-straw-boss/docs/zh-tw/guide/concepts/#用-boss_watch-盯著一件事)。 |
| `boss_pair` | 分頁的主智慧體與火車 | 派工前把一個 worker 和一個 reviewer 配到審查串 `T<n>` 上（`worker`、`reviewer`：你交給 `subagent` 的名稱；`rounds` 1 到 3，預設 3；`item` 可選：這一對處理的 todo uid 或 `<session8>#<id>`，記在串上與 sb 的事件帳本裡）；兩者的任務都放一行 `Thread: T<n>`，你只在串關閉時被它們的兩份結果叫醒。帶 `item` 時，開串之前會跑和 `subagent` 相同的 todo 檢查。見[用 boss_pair 開審查串](/pi-straw-boss/docs/zh-tw/guide/concepts/#用-boss_pair-開審查串)。 |
| `thread_post`、`thread_wait` | 主智慧體配成對的子智慧體（從第一次執行起啟用） | 在審查串上貼文（`to`、`tag`：`review`、`fix`、`done`、`blocked` 或 `note`；`text`；`refs`），以及等待點名你的貼文或串的關閉。 |
| `boss_duty` | 分頁的主智慧體 | 附理由設定它的種類：`coordinator`、`integrator` 或 `standing`。這個種類的 prompt 以訊息送給主智慧體，它的 system prompt 保持不變；種類也會顯示在頁面上。 |
| `boss_rename` | 已加入的 session | 用一句短語為 session 命名它目前的工作；主智慧體的分頁以它為標籤。角色標籤（塔台的圖示、`train <MMDDx>`）會被拒絕。 |
| `boss_topic` | 分頁的主智慧體 | 顯示你的主題（sb 把你限制在其中的 repos）、改寫它，或縮小它；在塔台記下的主題之外，sb 會拒絕工作者、worktree 或分支，以及待辦，並附上把工作交給塔台的 `call_tower` `why: route` 參數；在暫定的主題之外則放行，並且每個 repo 告訴你一次，請塔台確認。只有塔台能把主題改大；派工、待辦或指令要在主題之外放行，得在 `topicOverride`、`metadata.topicOverride` 或 `# sb-topic-override:` 裡帶上老闆自己的原話（[主智慧體的主題](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/#主智慧體的主題)）。 |
| `boss_fork` | 持有主題的分頁主智慧體 | 工作開始分成兩包時，把點名的待辦交給一個新的主智慧體（`ids`；`topic {name, scope, repos?}` 是你的提議；`why`；`replies`：跟著工作一起移過去的欠回覆）。sb 預留新主智慧體的 session id，用 pi-todo-ledger 的 `todo move` 移動待辦、寫好交接檔，再請塔台處理；塔台記下主題，用帶 `fork` 的 `boss_open_main` 開出主智慧體，由它匯入這些待辦，id 換新、uid 不變。只要有待辦的子智慧體還在跑就拒絕，並點名那個待辦和子智慧體。用同樣的 ids 再呼叫一次，就能接著做中途停下的分出（[把主智慧體的工作分出去](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/#把主智慧體的工作分出去)）。 |
| `call_tower` | 已加入的 session 與塔台 | 在標頭之下發訊息給這個工作區的塔台，或另一個工作區的塔台。`why` 是 `milestone`、`shared`、`blocked` 或 `route`：`route` 搭配 `route`（repo 或 app 的路徑），把主智慧體主題之外的工作以池子項目交給塔台：sb 把它提供給 app 層級主題涵蓋它的唯一主智慧體，否則由塔台提供給範圍符合的主智慧體，或開一個；接下工作的主智慧體會拿到一個 todo（[主智慧體的主題](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/#主智慧體的主題)）；通知用 `reply: false`。sb 把 `milestone` 記進塔台的帳本，只在它回應塔台的請求時喚醒塔台；`shared` 報備也記下，只在它和另一則仍有效的報備或某個主智慧體的看板重疊時喚醒塔台，否則回答「recorded, no clash seen」（[帳本](/pi-straw-boss/docs/zh-tw/reference/how-it-works/the-sb-server/#帳本)）。`blocked` 附 `waitsOn {device, owner?, what}` 表示在等隊友的裝置（`milestone` 附 `cancel: true` 和 `wait: "L3"` 或傳輸用的 id，只撤回該筆；不填 `wait` 則撤回自己送往該裝置的所有未結等待）；`linkWait {id, state}` 認領、回覆或婉拒隊友對本機的等待，在它的討論串裡送一則註記給那邊在等的主智慧體（`note`，等待不關閉），以老闆代理人的身分核准隊友要給它老闆的卡片（`done`），或交回那位老闆（`escalated`，搭配 `blocked`）；`standing {device, what?}` 把訊息改送那台裝置的值守主智慧體，不經塔台：`blocked` 是提問（回覆會回來），`milestone` 是通知。跨裝置派工請用 `pool post` 和 `device`。`blocked` 附 `boss {question, options?}` 是只有你能做的決定：自動模式關著時，sb 在那個主智慧體自己的面板裡和 GUI 上問你（在哪裡都能選一個選項或自己打答案），你的回答回給主智慧體，不送塔台；自動模式開著時它送給塔台，擱置到你回來。見[主智慧體呼叫塔台時](/pi-straw-boss/docs/zh-tw/reference/how-it-works/the-sb-server/#主智慧體呼叫塔台時)與[裝置之間的等待](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/#裝置之間的等待)。 |
| `boss_broadcast` | 已加入的 session 與塔台 | 發訊息給一個分頁、一個工作區、所有塔台或所有 session，標頭會列出每位收件者。 |
| `boss_snooze` | 分頁的主智慧體 | 延後它的停滯提醒：`why`，加上 `for` 一段時間（`30m`），或 `watch` 它某個 `boss_watch` 鍵直到下一次變化；`todo` 只延後一項 todo，否則延後整個主智慧體。它在 0.134.0 取代了 `board_set`：主智慧體的看板行就是它的 todo 清單與名稱，沒有人手寫。 |
| `ledger_sweep` | 只限收到排程通知的主塔台 | 執行伺服器清理和設定好的 ledger janitor，回傳主塔台該轉交的項目。不接受參數。 |
| `workspace_open` | 主塔台 | 沒有工作區塔台接得下的工作池項目（`pool_unplaceable`）的最後手段：在專案資料夾開一個帶自己塔台的新工作區，不沿用已開的工作區。`item` 讓新塔台收到安排那個項目的通知。伺服器會記下，你的看板上多一行。 |
| `pool_unplaceable` | 工作區塔台的 run | 塔台 run 唯一的工作池呼叫（它沒有 `pool` 工具）：用 `item` 和 `why` 標記工作區專案裡沒有主智慧體能接的工作池項目，效果同 pi 塔台的 `pool {action: "unplaceable"}`。sb 伺服器會通知 head tower 一次，這一輪裡專案的塔台不再收到這個項目的 `pool_waits`。 |
| `boss_server` | 已加入的 session | sb server 的 `status`（server 沒在跑時也可用）、它的 `logs`（最多 200 行），或附理由 `restart`。老闆停掉 server 或有火車在跑時不能重啟，每分鐘最多重啟一次。主 session 也可用 `retry-tower` 喚醒自己工作區因連續當機而暫停的塔台，不必重啟 server。遠端 turn 不能使用這些操作。 |
| `sb_doctor` | 已加入的 session 和塔台 | 這個 session 自己的工具和載入：預期的工具（`subagent*`、`intercom`、`todo`、`MonitorCreate`）有沒有註冊和啟用、是哪個子代理宿主註冊的（sb 自己的、為 pi-herdr-agents 退讓及原因，或關閉）與它的 Maestro 版本、是不是最新版，以及該做什麼：H1（什麼都沒載入：交接）、H2（未啟用：`/boss doctor fix`）、過期（reload 或交接）。斷定工具不見之前先呼叫它；見[診斷（doctor）](/pi-straw-boss/docs/zh-tw/reference/how-it-works/the-doctor/)。 |
| `subagent` | 每個 pi session，加入網與否、有沒有 todo 都可以 | 在 Herdr 分割窗格派出一個 worker：`name`、`task`，以及可選的 `agent`（角色）、`model`（精確 id、備援清單或 `task:<category>`）、`thinking`、`cwd`、`item`（從這項 todo 列出它和派工者各自負責的檢查；臨時的 scout 不需要）、`solutionSpace`、`systemPrompt`、`skills`、`tools`、`fork`、`interactive`。它只跑一件任務，做完就結束，結果以訊息送回；不要輪詢。帶 `persistent`、`notify`、`worktree`、`accept` 的呼叫會被拒絕，並說明改用什麼做法。帶 `item` 時，sb 會先檢查那個 todo：`blockedBy` 有循環就拒絕派工；沒有 anchor 或 anchor 太含糊、blocker 已刪除或不存在，則在結果上加一行警告。見[子代理宿主](/pi-straw-boss/docs/zh-tw/reference/how-it-works/the-subagent-host/)。 |
| `subagent_steer` | 派出或恢復該子代理的本機父 session（聊天者與塔台除外） | 用完整的 `name` 或 `id` 指定執行中的子代理，傳送 `message`。Pi 子代理收到才算送達；`unconfirmed` 不代表可以直接重送。對 agy 子代理，`delivered` 只表示訊息已輸入它的 Herdr 窗格。若 agy 正等人回答自己的提示，或無法判斷窗格狀態，工具不會輸入文字。用 `intercom` 對 agy 子代理執行 send 或 ask 時，呼叫會被攔下，並提示改用 `subagent_steer`。 Codex 不收訊息；先取消，再帶著新指示恢復執行。 |
| `subagent_cancel` | 派出該 worker 的 session | 結束一個執行中的 worker（`id` 或 `name`）；之後會送回一則 `cancelled` 結果，也不會改用備援模型。只給 `name` 而沒有同名子智慧體在跑時，改為撤回本 session 的排隊票，已放行但尚未啟動的票也能撤回。 |
| `subagent_resume` | 每個 pi session | 在新窗格接續一個已存的 worker session（`sessionPath`、`name`、`message`、`autoExit`，可加 `item` 帶入目前的檢查分工）：回覆它的 `caller_ping`、追加工作，或接手一個沒有結果就結束的 worker。沒人看著時停下的 run（[掉隊的子代理](/pi-straw-boss/docs/zh-tw/reference/how-it-works/the-subagent-host/#掉隊的子代理)）會附上確切的呼叫提供一次，照原樣交給這個工具；通知提供收養的窗格會先被關掉，救援後 10 分鐘內停了兩次的 session 檔一小時內會被拒絕。 |
| `subagents_list` | 每個 pi session | 可以派出的角色，以及各自的來源。 |
| `sb_ward` | 分頁的主智慧體（塔台執行開啟時） | 看守跑在一般 pane 裡的 worker（`pane`、`item`、`until`、`stop`），取代 Herdr 監看：它做完（向你報告，或它那一輪結束、一分鐘內沒有任何東西在跑）、被擋住（對話框，或 Herdr 顯示被擋住）或死掉（pane 不見、pi 離開）時，sb server 叫醒你一次；它在自己的監看或迴圈還在跑時閒著，不會叫醒你。唯讀。見[看守一般 pane](/pi-straw-boss/docs/zh-tw/reference/how-it-works/process-hygiene-and-slots/#看守一般-pane)。 |
| `link_request` | 設好 Straw Link、有人看管的電腦上的每個 session，以及本機塔台 run | 附理由請求一個 Straw Link 動作（create、invite、join、trust、leave、remove、role、rotate、hold）。它絕不會未經詢問就執行：老闆要在對話框裡核准。解除自己對某台盒子的接管（`release`）不經對話框（[接管隊友的機器](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/#接管隊友的機器)）。 |
| `boss_open_main` | 塔台 | 為沒有 session 負責的請求，開一個帶新主智慧體的分頁。`role: "train"` 開一列火車；`role: "integrator"` 把車廂單送給專案唯一的整合員，沒有在跑的就開一個。`duty: "standing"` 開一個值守種類的主智慧體（預設為協調者）。`topic {name, scope, repos}` 是新主智慧體的主題，塔台在交接之前記下（預設：標籤與它開啟所在的資料夾）。`fork` 為 `boss_fork` 的請求開出主智慧體：用它預留的 session id、在分出工作的主智慧體的資料夾裡開，sender 就是那個主智慧體；`topic` 預設是提議的那個，而且必須涵蓋移過去的待辦；分出不會被任何已開啟主智慧體的限制拒絕，它的主智慧體也不佔來源的位置。寄件者一次只有一個已開啟的主智慧體；工作區沒有數量限制。`adopt`（`sender` 設成同一個 id，`request` 放 `main_closed` 通知）開一個領養主智慧體，接手帶著未完成子代理被關閉的主智慧體的工作：用預留的 session id、在那個主智慧體的資料夾、帶著它的主題開；它先匯入那個主智慧體的待辦，再收到它停下的 run 的救援提供。`pool`（來自 `pool_waits` 或 `dispatch_returned` 通知）為那個工作池項目開一個主智慧體：用已替它認領好的 session id、開在項目的專案裡，主智慧體先匯入認領檔。`forward`（塔台執行：工作事件的 id）把事件文字貼成池子項目，並開一個認領它的主智慧體；此時不需要 `request`。以派工項目開啟的主智慧體（`forward`、派工的 `pool` 項目，或把請求貼成項目的一般開啟）不計入寄件者一次一個已開主智慧體的限制；另一個工作區擁有項目的 repository、這個工作區沒有時，什麼都不開，項目交給那個工作區的塔台（[來自塔台的工作](/pi-straw-boss/docs/zh-tw/guide/work-pool/#來自塔台的工作)）。見[合併火車](/pi-straw-boss/docs/zh-tw/guide/merge-train/)。 |
| `boss_close_main` | 塔台 | 等它裡面沒有東西在跑，關掉這座塔台開的主智慧體、交接過且接班者已活著的主智慧體，或已送出收工里程碑的主智慧體；沒有交接的值守主智慧體與老闆開的主智慧體不會被關，只有老闆能關。帶 `pane` 時關掉死掉的智慧體窗格（pi 不在、停在空的 shell）；不帶參數時列出這些窗格。 |
| `boss_close_wrapped` | 值守主智慧體 | 等它裡面沒有東西在跑，關掉這台裝置上任一工作區、已送出收工里程碑（`boss_wrap`）卻還開著的主智慧體。沒送過里程碑的會被拒絕。 |
| `boss_revive_main` | 塔台（pi 塔台與本機塔台執行） | `list` 列出工作區裡死掉與已退出的主智慧體；`revive` 附理由把其中一個救回成它自己（同一個 session、新分頁，帶著它的角色、種類、名稱、看板、待辦與等待）。聊天者、塔台、隊友裝置開的主智慧體與活著的 session 會被拒絕。帶著未完成子代理被關閉的主智慧體列為 closed-out，24 小時內可從收尾紀錄重開，除非已有主智慧體領養了它的工作（[帶著未完成子代理被關閉的主智慧體](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/#帶著未完成子代理被關閉的主智慧體)）。 |
| `boss_handover` | 分頁的主智慧體 | 寫交接檔前只帶 `reason` 呼叫，先看哪些工單要留交接紀錄。帶 `handoff` 和 `reason` 時，為 session 輪替開出自己的接班者：新分頁沿用舊主智慧體的名稱與種類，一次只開一個。第一則提示會列出 `handoff` 交接檔；若匯出了待辦，也會請接班者匯入同目錄下的 `.todos.json`。清單保留已完成的任務與驗證紀錄，略過已刪除的任務。工作區的塔台會收到通知。接班者告訴舊主智慧體它已接手、而舊主智慧體沒有任何東西在跑時，sb 就關掉舊主智慧體和它的窗格，auto 模式下也一樣；這段期間送到舊主智慧體的子智慧體結果，會轉給接班者。還沒匯入的分出（`boss_fork`）也交給接班者。替隊友裝置開的主智慧體會被拒絕。 |
| `boss_rotate` | 分頁的主智慧體 | 在自己的窗格輪替 session：開一個新的 pi session，就像 `/new`，名稱、種類、主題與分頁都不變。寫交接檔前只帶 `reason` 呼叫，先看哪些工單要留交接紀錄；帶交接檔的呼叫若有還沒列過的工單，會帶著那份清單被拒絕。帶 `handoff` 和 `reason` 時，在輪次結束後執行：新 session 的第一則訊息會列出 `handoff` 交接檔與要匯入的 `.todos.json`，還沒匯入的分支工作、欠下的回覆、持有的裝置與未結的等待卡都會跟過去。這個 session 的子智慧體、monitor、迴圈、watch、對話框、排隊訊息或火車步驟還在跑時會被拒絕，替隊友裝置開的主智慧體也會被拒絕。輪替若在 pi 結束舊 session 之前停下，歸屬都不會變，舊 session 會收到原因。 |
| `pool` | 本機代理；子代理只能張貼與設定等待 | `post`、`wait` 可用 `until` 指定 ISO 時間或 `2h` 這樣的時長。`claim {item,device}` 向隊友要求工作；未指定人的項目符合條件就會自動移轉，已指定人的項目須原張貼者用 `post {item,device}` 同意。未達 dispatch 信任層級只看得到件數。專案的[工作池](/pi-straw-boss/docs/zh-tw/guide/work-pool/)。`post` 交出工作：新的工作（`what`，另可帶 `check`、`points`、`ticket`），或用 `todo {action: "move", ids, to: "pool"}` 移出的 todo（`move`：移動檔的路徑）；`every`（`5m` 到 `7d`）讓它成為常駐型，`for` 指名給一個主智慧體，`after` 列出它要等的項目。若要在項目結束時通知等待它的 todo，把該 todo 的 `waitsOn` 設為 `item:<id>`。文字裡獨立的已知列車代碼或車頭 SHA 前綴（至少七碼）也算連結，單寫票號不算。`claim` 拿走一個項目（你可以認領的最舊一件，或 `item`），並寫出要用 `todo {action: "import", path, append: true}` 匯入的認領檔。`done` 將自己張貼或持有、但未匯入 todo 的項目結案；主智慧體也可用它回報 `release:` 連結。`return` 婉拒尚未認領的工作（`why`），sb 會把項目提供給下一個主智慧體；塔台的派工提供則回到塔台。`return` 帶著進度交還已認領的項目（`why`）；`drop` 結束一個項目（放工作的人或該專案的塔台；沒有人持有時，請求者可以撤回自己的派工請求）；`unplaceable`（該專案的塔台，`why`）告訴 head tower 這裡沒有主智慧體能接；`list` 列出本機各專案尚未認領的工作，加 `all` 才列已認領的項目和已在來源端被接走的 ticket 紀錄。ticket 紀錄（`ttt sync` 建立的）不會被提供，也不會被不指名的 `claim` 挑中；用 `item` 指名認領會被拒絕，並指向 `team_work start <id>`。主智慧體只放到自己專案的池子，塔台可以用 `project` 放到自己工作區窗格所在的專案。有人值守電腦上分頁的主智慧體可以用 `device`（隊友的標籤、短 id 或 id）放到隊友的裝置，對方要在 policy 信任這台電腦到 `dispatch`、且沒被其他控制端接管時才收；`auto` 先把項目留在本機，5 分鐘內本機沒人認領，就推給有空位的 box；`worker {branch, base?, model?}` 讓 box 替它開一個 worker 主智慧體。隊友的回合不能操作工作池。 |
| `capacity_adjust` | 設好 Straw Link 的有人值守電腦上的常駐主智慧體 | 把連結中無人值守盒子的工作者上限，從盒子自己的 `capacity.budget` 調整 `delta` 點（-2 到 2），附 `why`；`0` 調回原值。上下超過 2 點仍歸老闆。盒子只接受它信任到 `dispatch` 的裝置，把上限留在它的範圍內（不低於 1，不超過它的 `capacity.max`），並回答現在的上限或拒絕的理由；超過 30 秒才到的回答以通知送達。見[裝置產能](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/#裝置產能)。 |
| `link_job` | 設好 Straw Link 的電腦上的 session 與子代理（隊友的回合、盟友執行、塔台執行中都沒有） | [連結工作與證據查詢](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/#連結工作與證據查詢)，不經模型。`run {device, job, ref, why, ticket?}`：連結中無人值守盒子在 `config.json` 的 `jobs` 宣告的閘門，跑在一個分支或 40 位十六進位 sha 上；盒子依 `capacity.budget` 排隊，在新的 worktree 裡執行，送回一行結果與日誌尾段（`link_job J7 «v3-unit» on box-2 @a1b2c3d4e5f6: fail (exit 1) in 6m12s · … · log ~/…/out.log`）。`evidence {target, query \| queryFile, why, ticket?, device?}`：在提供該目標的裝置上跑最多 64 KiB 的查詢；那邊的常駐主智慧體（或你，在你的清單上）核准後，結果檔會送回來。`list {device}`、`status {id?}`（`J7`、`E4`）、`cancel {id}`；`approve` 與 `decline {id, why}` 給提供端的常駐主智慧體用。`why` 會顯示給核准者看，但不授予任何權限；對拒絕有異議時用 `call_tower why=blocked`。 |
| `boss_wrap` | 分頁的主智慧體（常駐主智慧體、火車、塔台、替隊友裝置開的主智慧體與隊友的回合除外） | 工作做完時收工（`summary`，一段話）：自動模式或沒人坐著的無人值守裝置直接核准，不然就在主智慧體自己的面板裡問你。核准後，它把摘要當作里程碑送給工作區的塔台（若是塔台替某個 session 開的主智慧體，也送給那個 session），清掉它的工作看板，再像 `/boss close` 一樣結束這個 session 並只關掉它自己的面板、絕不關分頁：旁邊的面板和分頁都留著，分頁沒有面板時由 Herdr 關掉。還有未完成的待辦，或還有監看、迴圈、`boss_watch`、子智慧體在跑，或有訊息還在排隊，都會拒絕。協調者或整合者主智慧體閒置 30 分鐘後，sb 會叫醒它一次，問它工作是否做完；自動模式開著時也一樣。 |
| `tower_list` | 塔台 | 每個工作區的塔台、發給它的訊息會送到誰、它的狀態，以及它的分頁在做什麼（每個分頁的主智慧體及其種類）。 |
| `tower_send` | 塔台 | 發訊息給另一座塔台（用工作區 id 或標籤）或全部；附 `device` 則發給隊友電腦上的塔台：不給 `reply` 時綁定這次 run 裡唯一等回覆的主智慧體，`reply: false` 是通知，`waitsOn: {event}` 轉送主智慧體對那台裝置的等待，`standing: "question"` 或 `"notice"`（在 run 裡）改送那台裝置的值守主智慧體；隊友 run 只能送通知。 |
| `board_read` | 塔台、主智慧體；聊天者只拿到 `towers` | 預設 `level:"list"` 列出主智慧體、開放的工作池項目，以及自己的等待。塔台可讀 `only:"logbook"`，工作執行查 `link_job status`，裝置持有狀態查 `only:"capacity"`。`level:"query"` 可依 `name`、`topic`、`ticket` 或 `repo` 篩選，仍可指定 `scope` 與 `device`。`level:"detail"` 加 `name` 讀取一列明細，可填完整名稱、本機 session id 或隊友條目 id。用 `only` 讀指定區段，用 `thread` 讀一個審查串的貼文。`only: "waits"` 只回傳等待，`wait: "L<n>"` 只回傳一個等待（link_wait 喚醒會寫明這個呼叫），兩種讀法都可用 `device` 限定裝置。`lineChangedSecondsAgo` 是看板文字距上次變更的秒數；遠端主智慧體有回報活動時間時，`activeMinutesAgo` 是距上次動作的分鐘數。每位主智慧體的列與 `capacity` 區段帶著[裝置產能](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/#裝置產能)：使用中點數、預算、負載、可接的工作與停機中的主智慧體。 單給 `ticket` 而非 `level:"query"` 時，只回 `owners` 區段：這台電腦上現在誰持有那張票，包括主智慧體、車、列車、工作池項目、job 與收尾紀錄（[誰持有這張票](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/#誰持有這張票)）；遠端回合不給。 |
| `tower_memory` | 本機塔台 run | 保存 run 結束後還要留著的內容：引用自老闆自己訊息的長期指示或決定，以及塔台的等待事項，包括對老闆的等待（以卡片呈現）。裝置指定了老闆的代理人時（config.json 的 `link.delegate`，無人看守裝置則是政策檔的 `delegate`），卡片會先交給代理人，除非標了 `bossOnly`、是秘密卡，或由列車或整合員發起。 |
| `tower_topic` | 塔台與本機塔台 run | 為工作區裡的某個主智慧體記下主題（`main`、`name`、`scope`、`repos`、`removeRepos`、`why`）：確認暫定的主題、改寫它，或在指派工作時擴大主題。主智慧體若要求擴大自己的主題，塔台要替它擴大，或直接回覆拒絕的理由，不轉交其他主智慧體。`repos` 要填完整清單，新項目填儲存庫名稱或絕對路徑。保留舊項目，或在 `removeRepos` 裡指名要刪的項目時，可照抄原值，也可用畫面上不重名的名稱。附註寫進 `scope`。`repos` 裡的名稱可用本機資料夾名，也可用 origin 網址最後一段去掉 `.git` 的名稱，比對時不分大小寫。絕對路徑仍指定特定的本機儲存庫及其連結工作樹（[主智慧體的主題](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/#主智慧體的主題)）。 |
| `boss_wait_ask` | 主智慧體、本機塔台 run、主塔台 | 讓 sb 在終端機裡把開著的等待卡片一張接一張拿給你看：`ids`（1 到 4 個 `W<n>`），或不指名，代表它範圍內每一張開著的卡片（主智慧體是它提出的，塔台 run 是它那座塔台的，主塔台是任何一張）。sb 照 `/boss wait` 的畫法畫每一張卡片；智慧體不寫字也不選，只有你的按鍵能按。自動模式開著、無人值守的裝置、沒有畫面時都被拒絕；在塔台 run 裡，只有你在這個 run 裡最後說的話來自它的 pane 才會畫。 |
| `tower_reply` | 塔台 run，不含主塔台的 | 用 intercom 名稱或 session id 回答一個本機 session（主智慧體或聊天者），掛在塔台的標頭之下。`forward`（事件 id）把車廂單照原樣轉給整合員並標上寄件者；其他工作事件（route 呼叫、老闆的訊息、head 的轉達、塔台送來的訊息、`pool_waits` 通知、`dispatch_handed` 通知、交回後的 `dispatch_returned`）會變成提供給 `to` 的池子項目，由它連同寄件者、原話與檢查認領成 todo，或婉拒後回到你這裡；`slip` 指名一張不轉交的車廂單的事件 id，由這則回覆告訴寄件者原因，只結清那一張，讓它不再擋住 `tower_done`；`event` 在這則回覆回答的不是這一輪開始時的那則訊息時，指名它的事件 id，只結清那一則，從不結清同一寄件者的其他事件。 |
| `tower_done` | 塔台 run | 附一份交接筆記（一項一行，最多 1,200 字元）結束這次 run，留給下一次 run；`wakeAfter`（5 到 240 分鐘，僅限本機 run）要求稍後再跑一次。事件仍在等這次 run，或主智慧體對裝置的等待既未轉送也未回覆時，會被拒絕。 |
| `ally_escalate` | 盟友 run | 把寄件者訊息裡的一項（在等這裡的某人、點名的本機主智慧體、沒有本機主智慧體負責的工作、一起事故）交給等待路由器，由它通知主智慧體或放上老闆的清單。任何層級都可用；每次 run 最多 5 項。 |
| `boss_auto` | 主塔台 | 依老闆自己的話（server 自己讀），在它回答的那個 turn 裡直接開始或結束[自動模式](/pi-straw-boss/docs/zh-tw/guide/auto-mode/)，不需確認。 |
| `train_car` | 整合員與火車（火車一定有；其他 session 要在專案的 apps.json 有帶 `integration` 的 app 時才有） | 設定車廂的狀態（`received`、`returned`、`dropped`、`landed`）；sb server 會通知該車廂的協調者。它的 `car` 是車廂的第一張票；車廂單的 `car:`（或 `app:`）指名 app；同一張票在兩節車廂上時，用 `app` 或 `head`（40 個十六進位字元）指定其中一節。火車設定自己車廂的 `returned`、`dropped`、`landed`；整合員在收件時設定 `received` 或 `returned`（`received` 的 `train` 若已開出、還沒跑第一輪 assemble，車廂就加入它，sb 也會通知火車；跑過之後會被拒絕），而它收下的車廂，等那列火車已不在了，也可以由它設定 `returned`、`dropped` 或 `landed`。車廂若改搭別班火車，設定 `landed` 或 `dropped` 時可在 `carrier` 填實際班次代碼；sb 必須有該班次的開車紀錄，而且清單上要有車廂的完整 head，或車廂曾加入那班火車。 |

完整的表格與每個參數，見[工具](/pi-straw-boss/docs/zh-tw/reference/how-it-works/tools/)。

使用 pi-todo-ledger 時，可在 `todo` 建立或更新待辦時設定 `metadata.priority`，例如 `{"action":"update","id":2,"metadata":{"priority":"high"}}`。
要把待辦升為 `urgent`，或替仍是急件的待辦更換工單，請在老闆發起的這一輪操作；子工作者啟動時的任務說明不算。否則，這個 session 分支上成功的 `team_work` start、pickup 或 `ttt` show 必須明列同一張工單的優先級為 Urgent。目前沒有工單工具會回傳優先級。Shell 輸出和標籤都不算。
從 sb 指定的交接來源匯入急件，可保留優先級。用 `pool` 新發急件時，sb 查發件者的證明；移入既有待辦時，則核對原清單。領件者可沿用發件時核實的優先級。
有人值守的電腦滿載（`red`）時，不是急件的 `worker` 啟動不會出發，而是在[啟動佇列](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/#裝置產能)拿一張號碼牌，拒絕訊息會先寫出撐住紅燈的讀數（各附紅燈門檻與解除門檻）、紅燈怎麼解除，以及它排第幾。紅燈撐滿 30 分鐘時，sb 會通知主塔台一次，列出吃最多記憶體的程序。`writer` 只有在記憶體狀況還不容許解除紅燈時才排隊；單是 CPU 滿載不必等。先做別的事：可以出發時 sb 會送來 `kind=capacity_grant` 訊息，再在 10 分鐘內用同一個名稱呼叫 `subagent`。佇列依優先級排序；reader、scout、planner、reviewer、續跑、列車自己的步驟和子智慧體自己的啟動都不必等；紅燈遲遲不退時，等滿 60 分鐘的啟動照樣出發，每 15 分鐘一個。

## 角色與狀態

| 指令 | 做什麼 |
| --- | --- |
| `/boss` | 接手成為這個分頁的主智慧體，即使它已經有一位。 |
| `/subagent <agent> <task>` | 指定角色和任務來啟動子智慧體。用 `/subagent list` 查看角色。 |
| `/boss status` | 每個分頁的主智慧體與各座塔台。 |
| `/boss asks` | 這台電腦上在等你回答的問題：`call_tower` 的 boss 問題、開著的等待卡、隊友送到你這裡的等待，以及在等 `ask_user_question` 的單位，每題顯示為 `Q3 · 7m · 發問者 · 位置 · 主旨`，並寫出它卡住的 todo；這個 session 和它的子代理排前面。todo 面板透過 `straw-boss:ask-rows:v1` 畫的是同樣的列；見[等你回答的問題](/pi-straw-boss/docs/zh-tw/reference/how-it-works/browser-view/#等你回答的問題)。 |
| `/boss board` | 以文字顯示工作看板：每個主智慧體的那一行、完成數與更新時間、過時與已結束的條目（只限這台電腦）。 |
| `/boss pool [list] [--project DIR]` | 這個專案的[工作池](/pi-straw-boss/docs/zh-tw/guide/work-pool/)：每個項目的狀態、認領者與點數。 |
| `/boss pool post <subject> [--points N] [--every 1d] [--project DIR]`、`/boss pool drop <item>` | 以老闆身分把工作放進某個專案的池子，或撤下一個項目。 |
| `/boss board log` | 帳本：sb 最近一天為這台電腦每個塔台記下的里程碑與報備，各附寄件者、報備的結束時間，以及它有沒有喚醒塔台。 |
| `/boss cars` | 這個 session 的車廂在哪裡：每節掛在它的 todo 底下（或「其他車廂」；調度員的火車在「火車」），顯示為 `📮 已送出`、帶發車規則的等發車、在火車的哪一關（`🚂 1127l ▰▰▰▱▱▱▱ merge 12m · 等 1127j`，關卡用火車自己的名字），或 30 分鐘內結束。和 todo 面板透過 `straw-boss:car-rows:v1` 畫的是同樣的列；見[車廂列](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/#車廂列)。 |
| `/boss owner <id>` | 這台電腦上現在誰持有一張票：每個持有者一行（`ABC-42  doing     main "box2 api" (api/main, working) todo #14 since 07:12, child abc42-build running`），先列進行中，再列等待中，最後是已結束；兩個活著的主智慧體都把它標成進行中時，多一行衝突說明。沒有 sb server 時自行讀檔，並說車的狀況不明。 |
| `/boss tower` | 這個工作區沒有塔台在跑就開一座，並聚焦它的分頁。 |
| `/boss tower <prompt>` | 寫給這個工作區的塔台。 |
| `/boss tower -w <workspace\|head> <子指令>` | 對另一個工作區的塔台操作，如同塔台的卡片與輸入框所做的。寫給另一座塔台會先詢問。 |
| `/boss tower … status`、`parked`、`leave`、`new` | 塔台的狀態、被擱置的事件、讓對話帶著交接筆記結束、開新對話。 |
| `/boss tower … retry`、`deliver <id>`、`drop <id>` | 重試、送出或丟棄一個被擱置的事件。 |
| `/boss tower … [--answers W3] <message>` | 寫一則訊息；`--answers W3` 標記某個對你的等待在塔台收下訊息後即算已回答。 |
| 在塔台的 viewer 裡（`towerRuns.headless`） | 一行訊息送給塔台。單獨打一行時：`/stop` 讓 run 停下這一輪；`@<workspace> <text>` 把你的話直接送到那個塔台；`/yes N`、`/no N`、`/pick N <選項>` 回答 run 的對話框。貼上的文字不算以上任何一種。見[無介面的 run](/pi-straw-boss/docs/zh-tw/reference/how-it-works/the-sb-server/#無介面的-run)。 |
| `/boss head [status\|leave\|new\|close\|<message>]` | 與[主塔台](/pi-straw-boss/docs/zh-tw/guide/head-tower/)對話。單獨的 `/boss head` 會建立它的工作區並聚焦它的分頁。 |
| `/boss head retry`、`parked`、`deliver <id>`、`drop <id>` | 主塔台的通知與被擱置的事件。 |
| `/boss head --answers W3 <message>` | 回答某個等待的訊息。 |

## 與 session 對話

| 指令 | 做什麼 |
| --- | --- |
| `/boss send <name\|key\|#todo> [--after] <text>` | 以老闆的身分寫給網上任何 session，如同頁面的輸入框所做的。`#63` 或 todo uid 寫給這個 session 清單中那項 todo 的負責者；子智慧體照 Herdr 顯示的名稱指名。`--after` 讓它排到該 session 閒下來時。名稱有空格要加引號：`/boss send "fix login" hi`。 |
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
| `/boss wait [-w workspace \| label \| head]` | 列出等你處理的等待卡片，並按下其中一張：完成、選一個選項、略過、回覆塔台，或開始輸入機密。有裝 rpiv 的 `ask_user_question` 時，可用 Tab 換張，選「自行輸入」回覆塔台；沒裝則沿用原本的對話框。按下、略過或回覆之後直接開下一張還在等的卡片（卡片的動作裡有**下一張**與**全部卡片**）。塔台的常駐 pane 會自己把卡片一張接一張畫出來：↑↓ 或數字標記一列，Enter 按下，←→ 換張，Esc 把按鍵還給訊息列，`/wait` 把卡片叫回來；你回答的期間不會啟動塔台 run（到最後一個卡片按鍵之後約一分鐘為止，總共最多 5 分鐘）。不回報按鍵的地方（管線、`TERM=dumb`、Windows），`/wait` 是數字選擇器。 |
| `/boss auto` | 顯示自動模式的狀態與上一份回來清單。 |
| `/boss auto on`、`/boss auto confirm`、`/boss auto off` | 請求自動模式並在終端機確認；確認一個等你確認的請求；結束它，把每張被擱置的卡片整理成一份清單再拿給你看（仍開著，等你回答），並印出回來清單。 |

GUI 的記憶面板做的和 `/boss memory` 一樣。見[塔台記憶](/pi-straw-boss/docs/zh-tw/reference/how-it-works/the-sb-server/#塔台記憶)。

## 開啟與關閉

| 指令 | 做什麼 |
| --- | --- |
| `/boss open base <dir> [label]` | 頁面的＋新基地：在 `<dir>` 開一個有一位聊天者的基地。 |
| `/boss open chatter [dir]` | 在這個 session 旁，或在 `<dir>` 裡自己的分頁，開一位聊天者（`open member` 仍可用）。 |
| `/boss open main <dir> [prompt]` | 在這個基地的新分頁開一位主智慧體，以 prompt 作為它的第一則訊息。 |
| `/boss close` | 退出這個 session 並關閉它的 pane。 |
| `/boss close <name\|key>` | 確認後退出另一個單位、一個小隊或一個基地。在名稱前加 `unit:`、`squad:` 或 `base:`，可以限縮符合不只一個的名稱。 |
| `/boss close all [<workspace>]` | 退出一個基地的塔台、主智慧體與聊天者並關閉它。任何會因此遺失的執行中內容都會讓它什麼都不關，並列出每個原因。 |
| `/boss dismiss [all\|<name>]` | 從網上隱藏已完成的子智慧體。 |
| `/boss park [all]`、`/boss unpark [all]` | 機器負載過大時，停放這個主智慧體正在跑的子智慧體：先記錄再取消，worktree 與 commit 都留著。恢復時讓它們接續，並告訴每一個它的 monitor 與 loop 已不在。`all` 在這台電腦上每個活著的主智慧體裡做。見[停放與恢復](/pi-straw-boss/docs/zh-tw/reference/how-it-works/the-subagent-host/#停放與恢復)。 |

`<dir>` 相對於這個 session 的資料夾（`~` 是家目錄；有空格的路徑要加引號）；server 只接受家目錄底下的資料夾。

## sb server

| 指令 | 做什麼 |
| --- | --- |
| `/boss server` | 顯示 sb server，沒在跑就啟動它。 |
| `/boss server stop` | 確認後刻意停掉它。除了老闆的指令，沒有東西會再把它啟動。 |
| `/boss server restart [reason]` | 確認後在同一個 port 重新啟動它，確認會指名正在跑的火車。開著的頁面會自己重新連線。 |
| `/boss server logs [n]` | 它的 log 最後 `n` 行（預設與上限都是 200）。 |
| `/boss reload [--stale] [--include-armed] [<name\|id>…]` | 把這台電腦上閒著的主智慧體、聊天者與列車重載到磁碟上的 sb，這個 session 最後：它們的 sb 做得到就在行程內重載，否則在編輯區是空的閒置 pane 打入 `/reload`。pane 正忙、有子智慧體在跑、有 monitor 或 loop 在動（除非給了 `--include-armed`）或列車步驟正在跑，都讓 session 等到期限為止。`/boss reload status` 顯示這一輪；`/boss reload cancel <pass>` 結束它。見[重載一輪](/pi-straw-boss/docs/zh-tw/reference/how-it-works/the-sb-server/#重載一輪)。 |
| `/boss locale` | 顯示 sb 的語言（英文或繁體中文）與它的來源：`config.json` 的 `locale`，否則取自環境變數。 |
| `/boss locale zh-TW` · `en` · `auto` | 寫進 `config.json`，或改回取自環境變數（`auto`）。server 與 `/boss` 指令立即生效，塔台提示在下次啟動時生效；已寫好的卡片保留原本的語言。見[語言](/pi-straw-boss/docs/zh-tw/reference/how-it-works/the-sb-server/#語言)。 |

## 角色

| 指令 | 做什麼 |
| --- | --- |
| `/boss roles-check [資料夾]` | 把每個角色 `tools:` 列的名稱，和這個 session 的工具、以及只有子智慧體才有的名稱（`caller_ping`、`subagent_done`、`thread_post`、`thread_wait`）比對。這個 session 沒有的名稱，或只有上層才有的名稱（sb 自己的工具、pi-herdr-agents 的 worktree 工具），都算失敗。不給資料夾時讀 sb 自己的 `roles/`；發版前請指名 checkout 裡的 `roles/`。它不啟動任何東西；以 `--tools` 或 `--exclude-tools` 啟動的 session 會拒絕執行。 |
| `/boss doctor`、`/boss doctor fix` | 這個 session 的 doctor 報告；`fix` 讓已註冊但未啟用的預期工具重新啟用。每次 session 開始也會檢查一次，缺少預期工具時發出警告。 |

見[角色包](/pi-straw-boss/docs/zh-tw/reference/how-it-works/the-role-pack/)。

## 瀏覽器檢視

| 指令 | 做什麼 |
| --- | --- |
| `/boss gui` | 從任何 session 在瀏覽器裡開啟網；沒有 sb server 在跑就啟動它，並印出 URL。 |
| `/boss gui stop` | 停掉 GUI，直到下一次 `/boss gui`。 |
| `/boss gui rotate` | 確認後給 GUI 一個新 token：每支手機都解除配對，舊位址回應 403。 |
| `/boss gui view`、`/boss gui view auto\|standard\|geek\|raven\|storybook` | 顯示或設定設成自動的裝置的預設檢視。只有這個指令能設定。禪是模式，用頁面頁首的禪按鈕進入，所以 `zen` 會被拒絕。 |
| `/boss gui remote`、`/boss gui remote off` | 透過你的 tailnet 用手機連到 GUI。見[手機與遠端存取](/pi-straw-boss/docs/zh-tw/guide/phone/)。 |
| `/boss gui lan`、`/boss gui lan off`、`/boss gui lan reset` | 讓同一個 Wi-Fi 上的手機不用 Tailscale 就能連到 GUI。 |
| `/boss gui devices`、`/boss gui unpair <id\|all>` | 列出已配對的手機；解除其中一支或全部的配對。 |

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
| `/boss link units [box]`、`link stop <box> <main \| handle start> [--interrupt] [reason]` | 無人值守的盒子回報的單位，以及請盒子停掉一位主智慧體。 |
| `/boss link hold <box> [--main <name\|key>] [--hours n]`、`link release <box>`、`link holds` | 為這裡的主智慧體接管隊友的無人值守盒子（先確認；除非 `--main` 指名另一個，否則是這個 session）、解除接管，以及列出這台電腦的接管與每台盒子是否認可。 |
| `/boss link held`、`link held end` | 在被接管的盒子上：哪位隊友接管它，以及在這裡結束接管（先確認；會通知那部裝置）。 |
| `/boss link operate`、`/boss link operate off` | 這台電腦為操作無人值守的盒子而開的 session；結束它們全部並保持操作關閉。 |
| `/boss hooks`、`hooks grant <repo\|.> <hours> <reason>`、`hooks revoke <id>` | 在無人值守的盒子上，於它的 pi 終端機輸入（直接或透過 operate）：允許智慧體略過某儲存庫 git hook（`--no-verify`、`commit -n`、`-c core.hooksPath=…`、指名 core.hooksPath 的 `GIT_CONFIG_*`、`HUSKY=0`，或設定 `core.hooksPath` 的 `git config`）的核准，否則 sb 在那裡會拒絕；一項核准最多 168 小時，涵蓋該儲存庫的每個 worktree，但涵蓋不了 `git config --global` 或 `--system`。那裡的智慧體不得寫入、編輯或提到 `hookgrants.json`。 |

## 從 shell

在套件資料夾裡執行 `node dist/server/cli.mjs`，會執行 sb server 自己的指令：

| 指令 | 做什麼 |
| --- | --- |
| `cli.mjs attention` | 直接讀取 `attention.json`，不連擁有者的控制 socket。輸出的 JSON 以 `active`、`clear` 或 `unknown` 表示狀態；快照過期或不存在時為 `unknown`。 |
| `cli.mjs status`、`cli.mjs logs` | server 的狀態與它的 log。 |
| `cli.mjs worktrees prune [--json] [--apply]` | 列出可清理的閒置 Git 工作樹及其他工作樹保留的原因。加上 `--apply` 才會重新檢查並刪除；Git 拒絕時回報原因，不強制移除工作樹或分支。 |
| `cli.mjs prune --dry-run` | 預先計算會清除多少過期角色紀錄、已結束火車檔和消失工作區的塔台資料夾。不寫入資料目錄。 |
| `cli.mjs up`、`cli.mjs stop`、`cli.mjs restart` | 在 server 與 GUI 沒在跑時啟動它們；停止或重新啟動 server。有火車在跑時，`restart` 以及 `up` 的升級或桌面開關重啟都會被拒絕；帶 `--reason` 的 `--force` 照樣重啟。 |
| `cli.mjs serve` | 在前景執行 server，作為[無人值守裝置](/pi-straw-boss/docs/zh-tw/guide/unattended-device/)的連線持有者。 |
| `cli.mjs up --dir <folder> --label <name>` | 桌面模式，給自己顯示頁面的 shell 用：需要 `STRAW_BOSS_DESK=1`。見[桌面模式](/pi-straw-boss/docs/zh-tw/reference/how-it-works/the-sb-server/#桌面模式up---dir)。 |
| `cli.mjs watch <key> [--idle 20m] [--quiet 30m] [--deadline <ms>]` | 單位、主智慧體或隊友裝置 `link:` 鍵每有變化就印一行 JSON，給 `MonitorCreate` 用；遇到 `gone` 或 `expired` 結束。 |
| `cli.mjs procs`、`cli.mjs procs reap --checkout <path>` | server 知道的工作者；停掉持有某個 checkout 的程序。 |
| `cli.mjs owner <id> [--json]` | 從 server 的 `owner` 操作查這台電腦上現在誰持有一張票：每個持有者一行（本地時間），或 JSON。沒有 server 在跑時會拒絕，並說明如何啟動。 |
| `cli.mjs pane close <pane> [--checkout <root>] [--force]` | 關掉這個工作區裡一個死掉的智慧體 pane（由 `boss_close_main` 用的那張表決定；其他 pane 只有老闆能用 `--force` 關），並確認它真的不見了（Herdr 還列著同一個 terminal 就再關，最多關三次），再停掉它留下的東西：它的 shell 底下的行程樹，一次一個確認過的行程，加上 `--checkout`（linked worktree 的根目錄）時在那裡工作的程序，絕不包括這個指令本身。印出一行 JSON，列出還留著的 `left`；pane 還在或有東西留下時結束碼為 1。見[確認過的 pane 關閉](/pi-straw-boss/docs/zh-tw/reference/how-it-works/process-hygiene-and-slots/#確認過的-pane-關閉)。 |
| `cli.mjs ward <pane>` | 已退役：拒絕並指向 `sb_ward`（結束碼 1）。看守只能由主智慧體自己的 pi 行程設定、列出和停止，它帶著登記密鑰；shell 沒有。見[看守一般 pane](/pi-straw-boss/docs/zh-tw/reference/how-it-works/process-hygiene-and-slots/#看守一般-pane)。 |
| `cli.mjs doctor --session <id\|prefix\|pane> [--json]` | 從外部替另一個 session 診斷：用 pi 的 loader 重新載入一次、它的 session 檔被拒絕的工具、它的 pi 啟動時間對照安裝時間。有故障時結束碼為 1。 |
| `cli.mjs train status\|check\|gate\|clear\|end\|notices` | [合併火車](/pi-straw-boss/docs/zh-tw/guide/merge-train/)的火車、車廂單、關卡與車廂通知。`status --state live,stale,ended,unreadable` 只留下這些狀態的列。`status --watch [--every <seconds>]` 每 60 秒（或指定的秒數，10 到 2147483）再看一次，每看一次印一行 JSONL 的 `progress`，不論有沒有變化，所以開在它上面的 `MonitorCreate` 不會在沒有變化時逾時；stdout 關閉時以結束碼 1 結束。`check` 可以在專案或其中任何資料夾執行，沒有 `--app-accept` 時要求 app 的 `integration.accept`，並檢查車廂單的 `head:` 是認得的 commit、且是它的分支在 origin 上的頂端。`end --project P --train CODE --outcome landed --commit SHA`（或 `--outcome none`）`--reason TEXT --evidence TEXT` 結束一列過時的火車（仍持有部署目標的，先清掉那個目標）。`landed` 的結束不會讓任何車廂落地：它列出整合員為這列火車收下的車廂（`cars`，附各自的協調者），由整合員逐一用 `train_car landed` 設定；sb 依火車開啟時讀到的 base 與 remote 檢查，並且要等到沒有窗格帶著這列火車的代號才允許。 |
| `cli.mjs pool post\|run\|claim\|done\|return\|renew\|list` | 從腳本使用[工作池](/pi-straw-boss/docs/zh-tw/guide/work-pool/)。`post --project DIR --subject TEXT [--points N] [--every 1d]`（或 `--json FILE`）放進一個項目；`run --project DIR --subject TEXT --points N --pid PID [--label L] [--lease 2h]` 替 `script:<label>` 放進並認領一個項目，裝置會一直把這份工作算進去，直到 `done --item ID --claim N`、`return`、pid 結束或租約到期（`renew` 續約）；`done`、`return` 和 `renew` 要指名 `run` 或 `claim` 印出的認領編號，期間已退回的認領會被拒絕；在沒有空位的無人值守裝置上，它以准入的理由結束，代碼 1。 |
| `cli.mjs capacity load\|waits [--since 24h] [--json]` | [負載監測](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/#裝置產能)取樣的報表，直接讀檔，不必問 server。`load` 印出每小時的負載（Windows 為忙碌比例）、可用記憶體、swap、green／amber／red 各幾分鐘、電腦睡著幾分鐘（不算進任何等級），以及 sb server 自己的 CPU、記憶體與最長停頓（剛醒來的取樣，其停頓就是那段睡眠，不算）；`waits` 印出各等級的時數與各優先層級以清醒時間計的准入等待（p50、p95、最大值），取自啟動佇列的 `admit-granted` 紀錄（`awakeMs`；舊版 server 的紀錄則用牆上時間）。等級也計入 swap 增量、大小，以及 Linux 的記憶體 PSI。`--since` 接受 `30m`、`24h` 或 `7d`。 |
| `cli.mjs heavy run --class <c> --tier <t> --session <id> [--name <n>] [--label <l>] [--matched <m>] [--bypass boss\|tower] -- <program> [args]` | sb 套在重型 `MonitorCreate` 指令外的包裝（[重型工作名額](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/#裝置產能)）：等待名額（每分鐘印一行 JSON 進度），在自己的行程群組裡帶著 `SB_HEAVY_HELD` 執行程式，群組結束前都持有名額，結束碼即程式的結束碼（被停止時為 143）。不必手動輸入。 |
| `cli.mjs heavy list [--json]` | 生效中的重型工作名額、持有者（標籤、名稱、優先層級、pid、已持有幾分鐘、指令；主要 server 在跑時，再加上各自的用量：清醒分鐘數、核心數、記憶體、行程數與它們的峰值、CPU 秒數）與依服務順序排列的等待者，直接讀 `<state>/locks/heavy/` 與 `<state>/capacity/_heavy-usage.json`，不必問 server。 |
| `cli.mjs reload [--session <id\|name>[,…]] [--stale] [--include-armed] [--deadline 30m] [--why <text>] [--watch] [--json]`、`cli.mjs reload status [<pass>]`、`cli.mjs reload cancel <pass>` | 在正在跑的 sb server 啟動一輪重載（不會啟動 server）、查看它或取消它。從主智慧體的 shell 執行時，只有這台電腦的常駐主智慧體可以啟動，它排最後；其他主智慧體、聊天者或子智慧體會被拒絕，改請老闆（`/boss reload`）或主塔台處理。`--watch` 每看一次印一行 JSONL 的 `progress`，供 `MonitorCreate` 使用，最後一行是 `monitorOutcome`；有 session 被略過或失敗時結束碼為 1。見[重載一輪](/pi-straw-boss/docs/zh-tw/reference/how-it-works/the-sb-server/#重載一輪)。 |

見 [sb server](/pi-straw-boss/docs/zh-tw/reference/how-it-works/the-sb-server/)，以及從一般 shell 讀網的 [從 shell](/pi-straw-boss/docs/zh-tw/reference/how-it-works/from-a-shell/)。

`train clash --app NAME (--head SHA | --slip FILE) [--json]`：只用本機已有的提交比對排隊車廂，不從遠端抓取。提供車廂單時，也會比對工單和分支。即便發現衝突或無法判定，結束碼仍是 0；參數用錯才是 2。

`train check --accept <file|none> --slip <file>`：在 `review:` 後另起一行寫 `risk:`：`light|medium|heavy @ <sha40> | scope: <變更與受影響的使用者> | signals: <依據一>; <依據二>`。範圍最多 160 字；列一至六項依據，每項最多 80 字。工作者在最終提交申報；專案若有評級指令，先執行再申報。協調者將原文抄入交接與車廂單。審查後只要有新提交，就要在新的提交補申報。車廂單的 `needs: <app>@<semver>`（每個 app 一行）會對照被需要的 app 的 auto 目標回報的版本（它在 `integration.targets` 裡那一項的 `version`）：結束碼 0 表示通過，2 表示拒絕（被需要的 app 沒有任何版本來源），3 表示暫緩（`held`：版本較低，或此刻讀不到）；車廂維持已收下，等之後的檢查通過才出發。
