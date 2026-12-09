# 指揮中心：主塔台和它的直屬 main（2026-12-09）

完整設計在 [2026-12-09-command-center.md](2026-12-09-command-center.md)。目前在 sb 0.155.1（origin/main c9179a51），全部尚未實作。最後七個問題要你決定；寫明要等某題答案的切片，答案出來前不開工。

## 你的話（照這個做）

> 「我似乎真會需要一個總 main agent ，負責管理整體的負載和 agent system，也就是 head tower 可能要改成實體的（就是現在 sb 扮演的角色，由他來處理），不要叫 head tower（一般 tower 只負責轉達），應該叫指揮中心」

> 「紅燈超過30分鐘就通知 head tower，列出吃記憶體的程式」（另外在 `feat/red-notice` 實作）

> 「或是也不一定。我改一下好了 head tower 有自己直屬的 main agent ，就像你一樣。整個 head tower 加上他的手下構成一個指揮中心」（修正第一段）

> 「也讓指揮中心拿到 herdr cli reload or monitor reload 的能力」（見第五節）

> 「文件也記得改。我們這個架構和舊的不一樣。需要指揮中心的時機通常會是在需要做 evals 和調整架構、整體負荷問題的時猴。一般來說指揮中心只會有一個 main。然後雖然找 main 要透過塔台。但是允許 main 快速找到目標 tower or agnet 甚至 subagent 來快速溝通。以及讓有 subagent or agent 卡死或遇到摩擦的時候快速找到它。」（見第四節、四之一、C5、C7）

所以：主塔台還是主塔台，負責跟你對話、轉達。它多了一個直接向它回報的 main（下稱**直屬 main**），是一個長期開著的 pi，做的就是現在這個協調 main 手動在做的事。**指揮中心**是「主塔台＋直屬 main＋直屬 main 派出去的 worker」這一整組的名字，不是把主塔台改名。

沿用的規則：server 的熱路徑不啟動程序、不阻塞；正在跑的工作不會自己被停掉；誰能看、能改哪些資料由你決定；合併到共用分支和部署要有你的話；GUI 永遠不是必要的，每個操作都要先能從 pi 裡做。

## 為什麼

現在整台電腦的系統工作在 sb 裡沒有負責人。是一個協調 main 照你的交代手動在做：盯負載和排隊、在列車空檔安裝和 reload、叫醒或關掉停滯的 main、清 worktree 和磁碟、掛常駐的監看、升級 sb 和 pi。主塔台做不了這些：它每次被叫醒才跑一輪，沒有 shell、不能改檔、跑完就沒有監看，也沒有可以交辦的 main。各工作區的塔台只負責轉達。12/05 那次重開機（load 93、swap 49 GB）和 12/09 磁碟滿（一個列車 log 自己餵自己長到 156 GB），都是有人去看了才發現。

## 一、誰做什麼

主塔台判斷、轉達；直屬 main 動手；各工作區塔台照舊只在自己的工作區裡轉達。

| 工作 | 主塔台 | 直屬 main | 工作區塔台 |
|---|---|---|---|
| 跟你對話（GUI 主塔台頁、Zen 下方輸入框、皇冠分頁、`/boss head`） | 照舊 | 不會自己跟你說話 | 否 |
| 你交代的專案工作 | 轉給負責的工作區塔台 | 否 | 照舊交給 main |
| 你交代的系統工作（「裝 0.156.0」「清點磁碟」） | 轉給直屬 main | 動手做 | 否 |
| 程式偵測到的狀況（紅燈超過 30 分鐘、磁碟快滿、裝置失聯、main 停滯、排隊不動） | 收通知，給你一行（自動模式下改記成卡片），把工作交給直屬 main | 查原因、在權限內處理、回報 | 跟自己 main 有關的通知照舊轉達 |
| 定時雜務（清 worktree、帳本整理、等空檔安裝） | 每天早上看摘要（Q3） | 直接做 | 否 |
| 要你決定的事 | 記卡片、問你 | 透過主塔台問（`call_tower` `why: blocked`） | 照舊 |
| 自動模式開關、回來時的待答清單、開新工作區、工作池沒人接的項目 | 留在主塔台 | 否 | 否 |

移過去的：主塔台做不到、現在由協調 main 手動做的動手工作，以及 `ledger_sweep`（它本身不用 shell，但屬於雜務，見 Q3）。不動的：跟你的對話、分派、自動模式、主塔台的限制。主塔台照樣沒有 shell，也不會在專案工作區開 main；唯一例外是它自己的直屬 main。

## 二、直屬 main 的生命週期

**一台電腦一個。** 每個 sb 主 server（預設的 Herdr）一個。建議只有一個（Q1）：要平行做事就自己派 worker，跟現在的協調 main 一樣；開好幾個會把同一台機器的狀況拆散。

**在哪裡。** 主塔台工作區的第二個分頁，排在皇冠分頁後面，標籤 `值勤`。資料夾是 `<pi agent dir>/straw-boss-head/`，不屬於任何專案。pane 上有 `sb_role=main`、`sb_duty=command`（新的 main 種類）、`sb_head_main=1`，只有 server 會寫。它派出的 worker 照現在的分組規則，放到 cwd 所在專案工作區的 Agents 分頁。

現在的規則是「主塔台工作區裡的 session 一律不加入網路」，這裡加一個例外：server 開的那個直屬 main。server 認它是靠自己的紀錄和 pane 標記，不看標籤。有人手動在主塔台工作區開的 pi，照樣不加入。

**怎麼開。** 由 server 開，不是主塔台自己開：
- 主塔台第一次把工作轉給它的時候（`tower_send {to: "main"}`，見第三節）；
- 你下 `/boss head main open`；
- 你指定一個現有的 main 接這份工作（Q5）：那個 main 用 `boss_handover` 交接，接班的 session 開在值勤分頁。

紀錄在 `<state dir>/head/main.json`：session id、pane、開啟時間、接班鏈。已經有一個在跑時再要求開，只會拿到原本那個。

**種類 `command`。** 跟協調者、整合者、值守並列的新種類。提示詞 `prompts/command.md` 以值守 main 的基本規則為底（沒有結束、不用 `ask_user_question`、用 `boss_watch` 不自己輪詢、自己的指令放在 `MonitorCreate` 裡），再加上它的職責（第四節）和權限（第六節）。它只向主塔台回報。模型用 `config.json` 的 `headMainModel`，沒設就用預設的 main 模型。`boss_duty command` 一律拒絕，只有 server 能做出這種 main。

**輪替、當掉、關閉。**
- 輪替：照 session 輪替規則用 `boss_handover`，接班的開在同一個分頁，`main.json` 跟著更新；交接內容帶著它掛的監看。
- 當掉：server 從最後的 session 檔把它救回來，附上「重新掛上監看」的提醒。30 分鐘內當兩次就不再救，通知主塔台轉告你。
- 關閉：只有你能關（`/boss head main close`）。關主塔台不會關到它，反過來也一樣。

**它不在的時候。**
- 主塔台轉給它的工作在 `head/main-queue/` 等最多 24 小時，下次開啟時送達。主塔台會告訴你它關著，問要不要開。
- 程式偵測到的狀況照樣送到主塔台，主塔台照現在的方式告訴你。
- 裝置容量的通知照現在的路徑送到該裝置的值守 main，所以在直屬 main 做好之前不會漏掉。
- `towerRuns` 關掉時沒有主塔台，也就沒有指揮中心，各處照現在的方式說明。

## 三、叫醒與交辦

**主塔台怎麼交辦給直屬 main。** 主塔台在自己的一輪裡用 `tower_send {to: "main", message}`。直屬 main 沒在跑就由 server 開起來；跟轉給工作區塔台一樣開一個詢問 `H<n>`。如果那一輪是你的話觸發的，就蓋上 `relay=boss`，直屬 main 就把它當成你的指示；沒有 `relay` 的是主塔台自己的請求。

直屬 main 用 `call_tower {inReplyTo: "H<n>", message}` 回覆。主塔台的閘門只在寄件者是 `main.json` 記的那個 session、而且那個詢問還開著時才放行。直屬 main 主動回報的進度（處理完一個狀況、裝好一個版本）用 `call_tower` `why: milestone`，同樣放行，主塔台就能轉告你。

**什麼會叫醒直屬 main：**主塔台的交辦；它在的時候 server 直接送來的定時雜務（帳本整理、worktree 報告、等空檔的安裝，Q3）；它自己掛的監看、monitor、loop；它自己派的 worker 回報。其他都進不來：專案 main、閒聊者、工作區塔台、隊友裝置傳來的訊息，只會收到一則「請寫給你的塔台」的回條（Q2）。這在直屬 main 自己的 session 裡過濾，作法跟 ally run 過濾 intercom 訊息一樣，另外拒絕指向它的 `call_peer`。

**主塔台新增的通知：**

| 通知 | 來源 | 主塔台要做的 |
|---|---|---|
| `capacity red-30m`，附上最吃記憶體的程式 | `feat/red-notice` | 給你一行（自動模式下記成卡片），轉給直屬 main：查原因、提出紓解方案 |
| `capacity disk-low`（新：剩不到 10%；不到 3% 為 `disk-critical`） | server 每分鐘在容量檢查時用 `fs.statfs` 讀，不啟動程序 | 同上 |
| `device-silent`、`quota`、`saturated` | 照舊 | 照舊；這台電腦上有事要做時，另外轉給直屬 main |
| 直屬 main 的進度或回覆 | 直屬 main | 改到你看得到的東西時給你一行 |

紅燈通知裡的程式清單，取自程序登記表最近一次的表（server 本來就每 10 秒非同步跑一次 `ps`），所以不新增啟動。`ps` 的欄位加上 `rss=`，通知列出佔用記憶體最多的前 10 個，依所屬分組（某個 main、worker、列車，或都不是）。每次紅燈連續 30 分鐘才發一次。

**列車空檔安裝。** 直屬 main 只在沒有列車需要機器的空檔安裝你核准的版本。空檔由程式判斷，不靠到處問：
1. `cli.mjs hold maintenance --for 20m --why "<原因>"` 寫入維護保留；保留期間列車閘門讓新的步驟等待，已經在跑的步驟照常跑完；超過時間的保留自動失效。
2. 直屬 main 等到沒有任何列車步驟在跑（`train status --json`），再透過各自的塔台通知每個整合者一次「維護中」。
3. 安裝、重啟 sb server（`cli.mjs restart`），然後對程式版本已過時的 session 跑一輪 reload（第五節），期限是保留結束時間。
4. reload 跑完後用 `cli.mjs hold maintenance --end` 解除保留，把 reload 的摘要當進度回報給主塔台。

## 四、直屬 main 的職責

需要指揮中心的時候有三種：**evals**（量 agent、skill、套件表現如何，以及某次設定改動的效果）、**調整 agent 系統的架構**、**整體負載問題**。平常各專案的工作不經過它。一般只有一個 main，要平行就自己派 worker。

**交給程式偵測，不靠模型輪詢的：**紅燈超過 30 分鐘、磁碟快滿、排隊超過 4 小時的啟動、停滯或閒著的 main（現在的容量監看）、每天的 worktree 報告。

**直屬 main 自己做的：**
- **負載：**讀紅燈通知，看排隊和重工作名額（`cli.mjs heavy list`、`capacity waits`），列出該停什麼，透過主塔台問你。它自己什麼都不停（Q4）。
- **agent 系統：**找出停滯或掛掉的 main，請它們的塔台叫醒或救回（救回 main 仍是塔台的工具）；找出殘留的 pane 和孤兒程序（`cli.mjs procs`），只清登記表規則允許清的。
- **磁碟與 worktree：**照現有規則跑 `cli.mjs worktrees prune --apply`（乾淨、已合併、48 小時、裡面沒有 pane）；結束的列車 worktree 用一般的 `git worktree remove` 移除；更大的東西回報主塔台。
- **安裝與升級：**照第三節的空檔流程，之後跑一輪 reload（第五節）；收到 `reload-stale` 通知也會跑一輪。只裝你核准的 sb 和你自己套件的版本；發新版、升級 pi 本身要你的話（Q4）。
- **常駐監看：**你交代它盯的東西，用 `boss_watch` 或 `MonitorCreate` 掛著，重啟後重新掛上。

## 四之一、快速找到人、直接講話

工作只能透過塔台交給直屬 main（Q2）。反方向是開放的：直屬 main 可以在這台電腦上找到任何塔台、main、列車或子 agent，直接跟它講話，不必經塔台轉達。

- **找人：**`cli.mjs find <名稱|session|pane|待辦|票號>`，以及直屬 main 的 `board_read {find}`，列出每個符合的對象：種類（塔台、main、列車、子 agent）、session、pane、工作區、上層 main、狀態（在做、閒置、停滯、掛掉）、最後動作時間。只讀 server 本來就有的登記表、停滯監看和擁有者檔案，不啟動程序。
- **直接講話：**直屬 main 用 id 直接傳訊給塔台、main、列車或子 agent（`intercom`；子 agent 用 `subagent_steer`，sb 也允許直屬 main 用）。這種訊息都標明「來自指揮中心」，對方的塔台看板上也會有一份副本，不會瞞著塔台。
- **卡住與摩擦：**`cli.mjs stuck` 列出超過安靜門檻的停滯 session（停滯通知、工具卡住、沒進度）、上層 main 已經不在的子 agent、超過期限的等待、最近的摩擦紀錄和失敗的檢查，每筆附 pane，直屬 main 可以馬上去看。卡住的子 agent 只能由它的 main 去 steer 或取消；它的 main 不在時，直屬 main 也可以。

## 五、幫 main reload

裝好新版之後，正在跑的 pi 要各自 reload 才會用到新程式。現在是協調 main 手動跑腳本：對每個 pane 打 `/reload`，跳過在忙的和有子 agent 在跑的，一直重試到期限。這節把它做成 sb server 的一個操作，叫 **reload 批次**。

**誰能啟動：**
- 直屬 main：在維護保留裡裝完之後，或主塔台交辦時。
- server 的 `reload-stale` 通知：session 每次例行查看時，會比對自己載入的 sb 版本和磁碟上的版本（不啟動程序）。發現過時的 session、而且 10 分鐘內都沒有批次在跑，就通知直屬 main 一次，列出這些 session（屬於雜務，Q3）。
- 你：在任何 pi 裡 `/boss reload [<session 或名字>…]`，或 `cli.mjs reload`。

專案 main、塔台、隊友裝置都不能啟動（Q7）。升級 pi 本體不能靠 reload（reload 只重新載入擴充套件，不換 pi 本身），這種 session 在批次裡標成「需要重啟」，不動它。

**做成 server 操作，不是腳本。**`cli.mjs reload [--session <id>…] [--stale] [--deadline 30m] [--why <原因>] [--watch] [--json]` 請 server 開一個批次；`/boss reload` 和直屬 main 呼叫的是同一個操作。批次存在 server 裡（`<state dir>/reload/<批次 id>.json`），跟著 server 本來就有的例行查看前進，所以 CLI 結束了批次照樣繼續。加 `--watch` 每次查看印一行 JSONL 進度（跟 `train status --watch` 一樣），放在 `MonitorCreate` 下不會因為沒有輸出被當成卡住而停掉。另有 `cli.mjs reload status [<批次>]`、`cli.mjs reload cancel <批次>`。同時只跑一個批次；再有人要求，就把他的 session 加進正在跑的那一批。

**對象與順序：**
- 會 reload：這台電腦上所有種類的 main、閒聊者、列車 session。
- 不會：子 agent（做完就結束）、塔台和主塔台每一輪（每輪都是新開的 pi，本來就會載入新程式）、隊友裝置。
- 順序：版本最舊的先；同時最多 3 個，紅燈時 1 個。啟動批次的那個 session 排最後：先收到批次結果，再 reload 自己，所以它自己的 pane 是最後一個。

**怎麼 reload 一個 session：**
1. **在 session 內部做（正常路徑）。** server 在下一次查看的回覆裡標記這個 session。它自己的 sb 擴充當下在內部再檢查一次下面的防護條件；等 pi 停下來（`agent_settled`），用 `sendUserMessage` 排入 sb 自己的指令 `/boss-reload <批次>`，由指令呼叫 `ctx.reload()`。完全不往 pane 打字，輸入框裡的草稿不會被碰到。reload 後新載入的程式回報 server「已 reload，從哪版到哪版」，並在 session 裡留一行：`sb: reloaded by the command center (pass r3, sb 0.155.1 → 0.156.0)`；原本有掛監看的，再附上重新掛上的提醒。
2. **用 Herdr CLI 打字（備援）。** 只用在載入的 sb 太舊、還沒有第 1 條路的 session，或擴充看到標記兩次都沒動作的 session：`herdr pane send-text --pane <id> "/reload"`，再 `herdr pane send-keys --pane <id> Enter`。server 從外面看不到那個 pane 的輸入框，所以條件更嚴（Q7）。要等到那個 session 重新啟動、回報是 reload，才算成功；否則記成失敗（沒看到 reload）。

**防護條件。**每條都是同一個純函式閘門 `src/server/reloadgate.ts` 裡的一條規則，配一張表格測試，作法跟站台 pane 的 `typegate.ts` 一樣；呼叫端只收集事實。

| 條件 | 依據 | 結果 |
|---|---|---|
| 在忙 | Herdr 顯示 `working`，或 session 內部看到它不是閒置（正在跑一輪、有排隊訊息、有對話框、正在壓縮） | 等 |
| 有子 agent 在跑 | sb 記錄的執行中子 agent | 等 |
| 有 monitor 或 loop 在跑 | session 內部查（跟 `boss_wrap` 用的同一套） | 等；沒加 `--include-armed` 的話，到期限記成「略過：monitor」，因為 reload 會停掉 monitor |
| 你的輸入框 | session 內部：輸入框不是空的 | 等；絕不打字 |
| 打字備援 | 這個 pane 是目前焦點分頁裡的焦點 pane，或 Herdr 顯示閒置不到 2 分鐘 | 等；從外面讀不到 monitor 和子 agent 的 session 記成「略過：無法確認」 |
| 列車 | 不在維護保留期間，而這個 session 是有步驟在跑或握著鎖的列車，或是自己專案有列車在跑的整合者 | 等 |
| 負載 | 紅燈時同時只 reload 1 個 | 等 |
| 期限 | 批次期限已過 | 記成「略過：<最後在等的原因>」 |

批次絕不打斷一輪、絕不關 pane、絕不按 Esc 或 Ctrl+C。

**結果怎麼回報：**
- 每個對象的狀態記在 `reload/<批次 id>.json`：等待中（原因）、已要求、已 reload（舊版 → 新版）、已打字、略過（原因）、失敗（原因）、需要重啟。
- 批次進行中，看板的裝置那一行顯示：`reload r3 · 6/11 done · 3 waiting (api: subagents, web: busy, integ: train) · deadline 14:40`。
- `server.log` 記 `reload-start`、`reload-request`、`reload-done`、`reload-typed`、`reload-skip`、`reload-end`。
- 結束時通知啟動者一則（直屬 main，或你的 pane）：`reload r3 ended · 9 reloaded · 1 typed (old sb 0.150.2) · 2 skipped (api: subagents live at deadline; web: monitor running) · 0 failed`。直屬 main 把它當進度轉給主塔台；只有在有略過或失敗時，主塔台才會告訴你。

## 六、權限

| 可以自己做 | 要你的話 |
|---|---|
| 讀這台電腦上的任何東西；跑診斷（`ps`、`df`、`cli.mjs status`、`train status`） | 合併到共用分支、部署、npm 發版 |
| 派自己的 worker（跟其他 main 一樣受負載閘門管） | 停掉任何 pi（main、worker、塔台）或任何正在跑的工作（Q4） |
| 照現有規則清閒置 worktree 和 sb 自己的狀態檔 | 刪其他東西：log、快取、專案檔案 |
| 在維護保留裡安裝核准過的版本、重啟 sb server、跑 reload 批次（第五節） | 升級 pi 或 Herdr；改別台裝置的設定或 Link 信任 |
| 透過主塔台請塔台叫醒或救回 main | 關掉還有未完成工作的 main |
| 寫自己的看板、todo、記憶 | 誰能看、能改哪些資料（Link 綁定、防護、信任）：只有你能決定 |

自動模式只改變問你的方式（卡片收進你回來時的清單，不當場跳出來），不會多給它權限。

**熱路徑。**主塔台和直屬 main 都不在任何熱路徑上。啟動排隊、放行、重工作名額、列車閘門都由程式讀檔決定；給主塔台或直屬 main 的通知是決定之後才送，程式從不等它們回覆。兩個都不在時，所有閘門照樣運作。

## 七、名稱

- **指揮中心**是這一組的名字：主塔台工作區在 Herdr 的標籤（現在是 `主塔台`）、GUI 地圖上這個基地的標題、文件裡的章節標題。升級後 server 會把現有的主塔台工作區改名一次；認工作區靠 `sb_head` 標記，不看標籤。英文是 Command center。
- **主塔台**名稱、皇冠、分頁、頁面、指令都不變，`/boss head` 照舊。
- **直屬 main**：分頁 `值勤`，頁面上的種類字樣 `指揮中心值勤`，在地圖上是指揮中心基地裡、皇冠旁邊的一個單位。鴉閣、繪本等主題各自要給這一組和這個 main 取名，在 UI 切片處理（Q6）。
- **新指令**：`/boss head main [status | open | close]`、`/boss reload`、`cli.mjs reload`、`cli.mjs hold maintenance`。通訊上的標記不變（`sb_head`、`sb_role=head`、`head=yes`、`sb-head`、狀態資料夾的 `head/`），跟閒聊者保留 `member` 的作法一樣。
- **文件**：`docs/how-it-works.md` 在「The head tower」前面加一節「The command center」，保留 `#the-head-tower` 錨點；中文對照檔、兩種語言的 `reference/commands.md`、README 的截圖（從 demo build 截）一起改。

## 八、切片

每片都是先寫會失敗的測試，跑 `npm run check` 和 `npm test`，改到的文件兩種語言都改，再做一次全新視角的審查。順序：C1 → C2 → C3。C4 只需要 C1，可以在自己的 worktree 平行做。C6 不依賴其他切片，可以最先做，這樣在直屬 main 出現之前，現在的協調 main 就能先用。C5 最後。

| 切片 | 內容 | 驗收 | 前置 |
|---|---|---|---|
| C1 直屬 main 本身 | 開啟、紀錄、救回、關閉；主塔台工作區的加入例外；種類 `command` 和提示詞；`/boss head main` | `tests/headmain.test.ts`：開兩次只有一個；手動開的 pi 照樣不加入；`boss_duty command` 被拒；當掉會救回，30 分鐘內第二次就停並通知主塔台；關主塔台不影響它；輪替後紀錄跟著走 | Q1、Q5 |
| C2 主塔台與直屬 main 對話 | `tower_send {to: "main"}`、閘門放行直屬 main、詢問 `H<n>`、直屬 main 的來訊過濾 | `tests/headmain-channel.test.ts`、`tests/headgate.test.ts`：只有你的話觸發的那一輪才蓋 `relay=boss`；別的 session 冒用同樣的標頭被擋；專案 main 寄來的只拿到回條、不啟動一輪；關著時等最多 24 小時 | C1、Q2 |
| C3 狀況與雜務送進指揮中心 | 裝置狀況送主塔台；`disk-low`／`disk-critical`；`ps` 加 `rss=`；接上紅燈通知；雜務直接送直屬 main | `tests/command-route.test.ts`、`tests/capwatch.test.ts`：每種通知在各種有人／沒人的情況下送對地方；紅燈每次只發一則，列前 10 名，且沒有啟動任何程序 | C2、`feat/red-notice`、Q3 |
| C4 維護保留 | `cli.mjs hold maintenance`，列車閘門遵守 | `tests/maintenance-hold.test.ts`、`tests/train-gate.test.ts`：新步驟等、跑著的不動、過期自動失效 | C1、Q4 |
| C5 名稱、UI、文件 | 工作區標籤、GUI 地圖、主題用詞、截圖；文件（你說「文件也記得改。我們這個架構和舊的不一樣」）：`how-it-works` 兩種語言新增「指揮中心」一章取代舊的主塔台說明（用途：evals、架構、整體負載；一個 main；工作經塔台進來、對外可直接找人；reload；找卡住的），README 架構圖，網站概念頁與指令頁兩種語言 | `tests/headmain-ui.test.ts`、`cd site && npm ci && npm run build` | C2、Q6 |
| C7 找人、直接講話、找卡住的 | `find.ts`、`cli.mjs find`／`stuck`、`board_read {find}`、直屬 main 直接傳訊的標記與塔台副本、上層不在時直屬 main 可 steer／取消子 agent | `tests/find.test.ts`、`tests/stuck.test.ts`、`tests/command-direct.test.ts`：各種對象都找得到（名稱、session 前綴、pane、待辦、票號，含掛掉與交接後的）；停滯、孤兒子 agent、過期等待、摩擦紀錄各列一次附 pane；直接傳訊帶標記並抄送塔台；不是直屬 main 就不能 steer 別人的子 agent | C1 |
| C6 reload 批次 | `reloadgate.ts`、`reloadpass.ts`、`cli.mjs reload`、session 內部 reload、Herdr 打字備援、`/boss reload`、`reload-stale` | `tests/reloadgate.test.ts`、`tests/reloadpass.test.ts`：在忙、有子 agent、有 monitor 的不 reload；輸入框有字就不動；啟動者最後；同時最多 3 個、紅燈 1 個；期限到了記下原因；列車跑著且不在保留期間就跳過；任何閒置的 pane 都可以打（Q7），但不打進有焦點且輸入框有字的 pane；打了沒看到 reload 記失敗；塔台每一輪和子 agent 永遠不是對象 | Q7 |

## 風險

- **會聽訊息的 shell。**直屬 main 能跑指令，擋住專案 main 或隊友操控它的，是它的來訊過濾（C2）和主塔台的閘門。過濾發生在 pi-intercom 已經開始一輪之後，被擋的訊息還是會花掉很短的一輪；C2 會查 pi-intercom 能不能在送達時就擋。
- **容量通知兩條路。**值守 main 還會收容量通知，C3 用表格測試確保每種通知只送一個對象。
- **主塔台跑的次數變多。**狀況會叫醒它；每個狀況每次只發一則，雜務不經過它（Q3）。
- **維護保留會擋列車。**保留有結束時間，直屬 main 忘了解除也會自己失效。
- **打字備援看不到輸入框。**你剛好在一個非焦點、閒置 2 分鐘的 pane 打字時，`/reload` 可能混進你的草稿。備援只為比 C6 舊的 session 存在；全部 session 都有 C6 之後就用不到，可以關掉（`reload.type: false`）。
- **reload 會停掉 monitor。**批次預設跳過有 monitor 或 loop 在跑的 session；`--include-armed` 是給交接內容能重新掛上監看的值守 main 用的。

## 要你決定的問題

- **Q1. 主塔台底下一個 main 還是好幾個？**建議一台電腦一個，要平行就自己派 worker。整台機器的狀況集中在一處看，跟現在的協調 main 一樣；分成好幾個（一個管負載、一個管升級）會把同樣的資訊拆散。
- **Q2. 誰可以交辦工作給直屬 main？**建議只有主塔台、sb server 的通知、以及你本人（在它的 pane 或 GUI）。專案 main 或塔台需要系統工作時，問自己的塔台，由那個塔台去問主塔台。現在任何 session 都能直接找協調 main。這屬於「誰能操控什麼」的防護，所以由你決定。
- **Q3. 定時雜務直接交給直屬 main 嗎？**建議是。帳本整理、worktree 報告、等空檔的安裝直接給直屬 main，主塔台每天早上在看板上看摘要；狀況（例如你說的紅燈）照樣先到主塔台。雜務也經過主塔台的話，每次多跑一輪模型，卻沒有多做什麼。
- **Q4. 哪些事它可以不問就做？**建議：在維護保留裡安裝你已核准的版本、重啟 sb server、reload 閒置的 main，不必每次問（比照你 12/09 說的「可以，空檔就裝」）。發新版、升級 pi 或 Herdr、停掉任何正在跑的程序，仍然要你的話；紅燈時它只列出來並提出建議。如果你想給它磁碟快滿時的緊急權限（剩不到 3% 時，可以停掉 10 分鐘內輸出長超過 5 GB 的非 pi 程序），請說；預設不給。
- **Q5. 誰可以讓一個 main 成為直屬 main？**建議只有你：用 `/boss head main open`，或指定一個 main 讓它交接進值勤分頁（現在這個協調 main 就會這樣轉過去）。agent 不能自己任命自己。
- **Q6. 名稱。**建議這一組叫「指揮中心」（英文 Command center，也當主塔台工作區的標籤），主塔台維持「主塔台」，直屬 main 的分頁叫「值勤」。鴉閣、繪本主題的名稱在 UI 切片先出示意圖再定。
- **Q7. reload 批次誰能啟動？sb 可以打字嗎？**建議你、直屬 main、以及安裝後 server 自己的批次可以啟動；專案 main 和塔台透過主塔台提出。在 session 內部做的 reload 不必再問。用 Herdr CLI 打 `/reload` 只限比這個功能舊的 session，而且只打在非焦點、閒置 2 分鐘以上的 pane；所有 session 都有內部 reload 之後就停用。如果你希望完全不打字，sb 就把這些 session 列給你，由你手動 reload。

## 決定（2026-12-09）

- Q4（老闆）：照建議，再加磁碟緊急權限（「照建議，再加磁碟緊急權限」）。直屬 main 不必問就能：在維護保留裡安裝你已核准的版本、重啟 sb server、reload 閒置的 main；磁碟剩不到 3% 時，可以停掉 10 分鐘內輸出長超過 5 GB 的非 pi 程序。發新版、升級 pi 或 Herdr、停掉其他正在跑的程序仍要你的話；紅燈時只列出吃記憶體的程式並提出建議。
- Q1、Q3、Q6（協調者依先後與你的用詞決定）：一台電腦一個直屬 main；定時雜務直接給它，狀況先到主塔台；這一組叫「指揮中心」，主塔台不改名，直屬 main 的分頁叫「值勤」。
- Q2（老闆，「只有主塔台、server 通知和我」）：只有主塔台、sb server 的通知和你本人能交辦工作給直屬 main；其他 session 問自己的塔台，直接寄來的只收到一則回條。
- Q5（老闆，「主塔台也能開新的」）：直屬 main 由你任命（`/boss head main open` 或交接進「值勤」分頁）；直屬 main 不在、server 也救不回來時，主塔台可以自己開一個新的，再告訴你。agent 不能任命自己。
- Q7（老闆，「打字也可以，不限舊版」）：reload 批次可以用 Herdr CLI 往任何閒置的 pane 打 `/reload`，不限比這個功能舊的 session；其他防護不變（不碰在忙的、有子 agent 或 monitor 在跑的（除非加 `--include-armed`）、列車在跑且不在維護保留期間）。你、直屬 main、安裝後 server 自己的批次可以啟動。
- 開啟與排序（老闆 12/09，「我也要有指令 /boss 什麼的某個方法可以開指揮中心的第一個 main agent 來接我的指令。並且指揮中心在 herdr sb net 要排第一順位，gui 也要反應這個變化」）：`/boss command`（等同 `/boss head main open`）在「值勤」分頁開出第一個直屬 main；已經有就切過去。你直接在它的 pane 下指令（Q2 已允許你本人交辦）。sb 排列的地方，指揮中心工作區一律排第一：Herdr 的工作區順序（老闆：「herdr workspace 能排序的話也拉到第一個」；Herdr 0.9.5 沒有移動指令，工作區依建立先後編號，主塔台工作區目前就是第 1 個；C5 在 Herdr 允許的範圍內保持第一：主塔台工作區若必須重開，sb 會回報它不再是第一個，等 Herdr 提供移動功能就改用移動）、sb net／`board_read` 的塔台清單、`/boss` 的清單，以及 GUI 的地圖與清單。`/boss command` 放在 C1；排序與 GUI 放在 C5。
