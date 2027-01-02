# pi-straw-boss 的運作方式 <!-- source: docs/how-it-works.md @ daa094f911aec1b277a22d3e32895e1baf8994a2 -->

[README](../README.zh-TW.md) 背後的完整行為。使用說明在各篇指南；這份參考則逐節寫出程式實際怎麼做，所以請在下面找到需要的那一節，其餘可以略過。

Straw Boss 是 pi 的擴充功能。它把在 Herdr 裡執行的 pi session 接成一張網，給它們一條指揮鏈，讓每個工作區有一座塔台來協調，並把整張網顯示在同一頁上。

```mermaid
flowchart TD
    boss["你"] --> head["主塔台<br/>每台電腦一座"]
    head -->|"tower_send"| tower["塔台<br/>每個工作區一座"]
    tower -->|"boss_open_main"| main["主 agent<br/>每個分頁一個"]
    chatter["聊天者<br/>分頁裡其他的 pi"] -.->|"boss_promote"| main
    main -->|"subagent"| sub["子 agent<br/>工作者、偵察、規劃、<br/>審查"]
    main -->|"call_tower"| tower
    tower -->|"boss_open_main"| train["火車<br/>一批合併車廂"]
    server["sb server<br/>每台電腦一個"] -.->|"運行"| tower
    server -.->|"運行"| head
```

實線箭頭都是[工具](#工具)裡的工具。虛線不是工具：聊天者靠升任成為主 agent，塔台則由 sb server 運行。

**位置**

| 位置 | 它是什麼 | 怎麼來的 |
|---|---|---|
| 聊天者 | 已加入、但不是主 agent 的 pi | session 啟動時自己加入 |
| 主 agent | 每個分頁一個；規劃、派工，並詢問老闆 | 升任（`boss_promote`、第一次呼叫 `subagent`）、`/boss`，或由塔台開啟 |
| 子 agent | Straw Boss 用 `subagent` 啟動的子 agent；它不加入，由啟動它的 session 代表 | 由主 agent 或聊天者啟動 |
| 塔台 | 每個工作區一座；分派工作、修補協調上的摩擦，絕不詢問老闆 | agent 開始互相碰撞時開啟 |
| 主塔台 | 老闆唯一的入口，每台電腦一座；把每項指示交給某個工作區的塔台 | 老闆第一次說話時由 sb server 建立 |
| 火車 | 把一批合併車廂送進基底分支的工作者 | 塔台為專案的整合員開啟 |

<details>
<summary>主 agent、子 agent 與塔台 run 的種類</summary>

**主 agent 的種類**（頁面顯示種類的詞；GUI 把 `standing` 稱為「值守」）

| 種類 | 用途 | 怎麼設定 |
|---|---|---|
| `coordinator`（協調者） | 預設：拆分工作、規劃、派出子 agent | 預設，或 `boss_duty` |
| `integrator`（整合員） | 專案的合併火車：接收車廂、組成火車 | `boss_duty`，或名稱 `integ <project>` |
| `releaser`（發布者） | 確認可發布的版本，執行獲准的客戶部署 | `/boss releaser` 或 `boss_duty` |
| `standing`（值守） | 看顧一個系統或一台機器，沒有終點；每個專案可有一位兼任專案統籌，協調該專案的主 agent | `boss_duty`（加上 `lead: true` 即擔任統籌） |

**子 agent 的種類**（讀自交給 Straw Boss `subagent` 的角色名稱，子 agent 在第一個 turn 把它記進自己的 session 檔；其他角色維持一般子 agent）

| 種類 | 角色名稱 | 用途 | 協調者派出它時 |
|---|---|---|---|
| `worker`（工作者） | `worker` | 做一件任務：修改、執行、建置 | 沒有數量上限；在無人值守的裝置上，受它產能預算的點數限制 |
| `worker`（工作者） | `isolated` | 隔離者：不載入技能或使用者全域 AGENTS.md，保留專案指示 | 沒有數量上限；在無人值守的裝置上，受它產能預算的點數限制 |
| `worker`（工作者） | `designer` | 交設計稿，由本人確認後才實作 | 與 `worker` 相同 |
| `worker`（工作者） | `writer` | 撰寫或修改文章，不跑測試、建置、安裝或伺服器 | 紅燈且記憶體吃緊時才排隊；在無人值守裝置上算 0.25 點 |
| `scout`（偵察） | `scout` | 調查並回報 | 一律不擋 |
| `planner`（規劃） | `planner` | 寫計畫或設計 | 一律不擋 |
| `reviewer`（審查） | `reader` | 用自己的話說明每節的意思、指出從哪裡開始讀不懂，不改稿 | 一律不擋 |
| `reviewer`（審查） | `reviewer`、`media-tester`、`visual-tester`、`adversarial-reviewer` | 審查變更、檢查 UI，或觀看錄影、聆聽錄音（`media-tester`） | 一律不擋 |

**塔台 run的種類**（喚醒塔台的東西；規則在[本機 run](#本機-run)、[老闆對話](#老闆對話)與[隊友 run](#隊友-run)）

| 執行 | 由什麼喚醒 | 它是什麼 |
|---|---|---|
| 事件 run | session 送來的事件，例如主 agent `blocked` 的 `call_tower`、有衝突的報備，或塔台開啟的主 agent 的完成報告 | 常駐 pane 裡的一個全新 pi；以 `tower_done` 和交接筆記結束 |
| 老闆對話 | 老闆的話（頁面的輸入框、常駐 pane、`/boss tower`） | 接續老闆上一個 session 的 run |
| 隊友 run | 隊友的裝置送來的 Straw Link 訊息 | 常駐 pane 旁邊的 pane 裡的一個全新 pi，以寄件者的信任等級執行 |

</details>

**要看哪一節**

| 想知道 | 看 |
|---|---|
| 誰會加入、誰會升任、塔台何時開啟 | [運作方式](#運作方式) |
| 塔台知道什麼、塔台怎麼彼此對話、主塔台做什麼 | [塔台的摘要](#塔台的摘要)、[塔台之間的對話](#塔台之間的對話)、[主塔台](#主塔台) |
| 隊友的電腦與無人值守的盒子 | [Straw Link](#straw-link跨電腦的塔台連線持有者)、[Straw Link operate](#straw-link-operate有人看管的電腦操作無人值守的盒子) |
| 工作看板與自動模式 | [工作看板](#工作看板)、[自動模式](#自動模式) |
| 開啟與關閉主 agent、設定檢查 | [開啟主 agent](#開啟主-agent)、[設定檢查](#pi-在資料夾裡啟動之前設定檢查)、[關閉開啟的主 agent](#關閉開啟的主-agent) |
| 安全地合併很多分支 | [合併火車](#合併火車) |
| 儀表板，以及失去啟動者的子 agent | [塔台儀表板](#塔台儀表板)、[孤立的子 agent](#孤立的子-agent) |
| 瀏覽器頁面：地圖、通訊畫面、警示、手機、禪；製作主題 | [瀏覽器檢視](#瀏覽器檢視)、[主題](#主題) |
| Herdr 側邊欄、worktree 清理、行程清理 | [側邊欄網檢視](#側邊欄網檢視)、[Worktree reaper](#worktree-reaper)、[程序衛生與 slot](#程序衛生與-slot) |
| 背景 server、塔台 run、常駐 pane、記憶、隊友 run | [sb server](#sb-server) |
| 指令、它寫入的檔案、Windows、開發 | [工具](#工具)、[它寫入什麼](#它寫入什麼)、[從 shell 使用](#從-shell-使用)、[Windows](#windows)、[開發](#開發) |

## 運作方式

加入是自動的；指揮鏈要靠掙得。

簡單說：

- Herdr 裡每個 pi 都會自己以**聊天者**身分加入所在分頁的網。
- 聊天者靠升任成為分頁唯一的**主 agent**；agent 絕不接管現有的主 agent。
- agent 開始互相碰撞時，工作區會開啟**塔台**，主 agent 與塔台是一起出現的。
- **子 agent** 與子工作區裡的 session 絕不加入：由啟動它們的 session 或它們的上層工作區代表。

```mermaid
stateDiagram-v2
    [*] --> 聊天者: pi 在 Herdr 裡啟動
    聊天者 --> 主 agent: boss_promote、第一次呼叫 subagent，或 /boss
    主 agent --> [*]: session 結束
```

下面的編號規則就是完整的行為。

<details>
<summary>細節</summary>

1. Herdr 裡每個可加入的 pi 在 session 啟動時，會以**聊天者**的身分加入所在分頁的網：不提醒、不詢問。以下情況不會加入：不在 Herdr 裡、是子 agent（`PI_SUBAGENT_ID`，由它的上層代表它）、在子工作區（見下）、或本身就是塔台。它的 pane token、訊息標頭與 GUI 的傳輸格式仍以 `member` 稱呼這個角色（`sb_role`、`role=member`），與先前版本寫入和讀取的一致。
2. 聊天者透過升任成為所在分頁的**主 agent**。工作變大時（步驟變多、要派工作者、涉及不只一個 app），agent 會呼叫 `boss_promote`；聊天者的 prompt 會這樣告訴它。聊天者如果沒有升任就呼叫 Straw Boss 的 `subagent` 或 `subagent_resume` 工具，會在子 agent 啟動或恢復之前自動升任。聊天者的 `todo` 呼叫建立它的第一個待辦時（`create`，一個或一批、`import`，包括移入的檔案，或不是試跑的 `flow` 展開）也一樣：呼叫結束後，它會像 `boss_promote` 那樣升任，那次呼叫的結果會告訴它一次：它現在是分頁的主 agent，以及它的種類。分頁已有主 agent 時，待辦照樣建立、不升任，結果會告訴聊天者一次主 agent 是誰。子 agent、塔台、列車、塔台 run 與隊友的回合都不會這樣升任。聊天者收不到 sb 給主 agent 的任何提醒：沒有閒置提醒、沒有欠回覆提醒，也沒有產能監看的停滯或產能通知，因為產能監看只讀主 agent 與列車。啟動時若加入失敗，重試時會加入窗格當下所在的分頁。
   每一輪開始時，只有當聊天者目前所在的分頁既沒有主 agent、也沒有火車時，sb 才向它提供 `boss_promote`。
   聊天者加入後若移動窗格，sb 會在升任前再次查明窗格目前所在的分頁，建立第一個待辦或執行 `/boss` 時也一樣。
   移入的分頁已有主 agent 時，聊天者無法自動升任，也不能用 `boss_promote` 升任；若有列車，連 `/boss` 也不能接手。
   查詢失敗時，sb 不會向原分頁提出升任請求。
   若在啟動時查詢失敗，sb 會按加入時的重試間隔重新查詢，無須重新加入，也不會再索取開啟者的一次性憑據。
3. 一個分頁只有一個主 agent。agent 絕不會接手既有的主 agent：分頁的主 agent 還活著時，`boss_promote` 會被拒絕並附上訊息，自動升任也會跳過。聊天者仍然可以派自己的子 agent，但它的 prompt 要它先用 `call_peer`（`to: main`）通知主 agent：它要做什麼、會用到哪些資源。sb 在呼叫當下從 broker 的紀錄找出分頁的主 agent，所以交接之後的訊息會送到接手的那一位。同一個工具也能送到 sb 在呼叫當下指得出的其他同伴：`sender`（呼叫者分支上最新一則 intercom 訊息的寄件 session）、`caller`（接班者在接手前是舊 main，否則是開啟者標記指名的 session；塔台開的整合員是那座塔台；隊友裝置與沒人開啟的 session 會被拒絕）、帶 `of` 的 `main`（以精確名稱、`board_read` 列出的工作階段 ID 或能唯一識別對象的前綴（至少 8 碼）、待辦項目鍵 `t_…` 或 `<session8>#<id>`、分頁 id 或標籤找另一個活著的主 agent；零個或多個相符會被拒絕，並列出至多五個候選）、`integrator`（工作目錄所屬專案唯一運作中的整合員，找法與開門時相同；零個或多個都會被拒絕）、`releaser`（目前擔任該專案發布者的主 agent），以及 `lead`（目前擔任該專案統籌的值守主 agent；沒有統籌時會拒絕，並提示改用 `call_tower`）。對象的角色紀錄若顯示已交接，訊息會送到接班者，這三種專案角色也一樣。聊天者、任何種類的主 agent 與列車的啟用工具裡都有它；塔台用 `tower_send` 與 `tower_reply` 回覆，子 agent 沒有 sb 工具。sb net 以外的 session 與診斷仍用原始 intercom。
4. 主 agent 不會降級。它的 session 結束後，分頁就沒有主 agent，直到有聊天者升任為止（這時聊天者的 prompt 會提議升任）。`/boss` 是使用者手動接手：即使已經有別的主 agent，它也會讓這個 session 成為分頁的主 agent。
5. 主 agent 有一種**類型**：`coordinator`（預設：規劃並派工）、`integrator`（專案的合併火車）、`releaser`（客戶部署）、`standing`（負責一個系統或一台機器，沒有結束的時候）。類型就是這個主 agent 執行的 prompt：`main.md`，integrator 再加上 `integrator.md`；發布者只執行 `releaser.md`，值守主 agent 只執行 `standing.md`，裡面是每一輪值守都需要的規則，沒有 `main.md` 的派工與收工規則（2026-11-26，[值守規格](specs/2026-11-26-standing-prompt.md)）；擔任專案統籌期間，後面會再加上 `lead.md`。coordinator 與 integrator 從 `planning.md` 讀取派工設定：按負責的 app 拆分工作、每個工作者出發前先開 todo、相依的任務用 `blockedBy`、平行寫入的工作者各用一個 worktree、工作者平行出發（在無人值守的裝置上受它的產能預算限制）。計畫在待辦的 `graph` 欄位裡的協調圖（pi-todo-ledger 0.4.0；舊的 `metadata.graph` 仍算數）（`single-loop`、`fan-out/fan-in`、`orchestrator-worker`；由 `planGraph` 讀取，取最新的未完成者）是頁面上的標示，沒有 prompt 會隨它改變（0.83.0，[lite-main 規格](specs/2026-11-23-lite-main.md)）。coordinator 或值守主 agent 用 `todo` 建立待辦後，若未完成的待辦都沒有協調圖，那次結果會附上濃縮的 planning.md 第 2 節（0.101.0，[協調圖規格](specs/2026-11-26-plan-graph-jit.md)）。

   派工不需要計畫，也沒有數量上限。紅燈時 `worker` 可能要排隊；`writer` 只在記憶體吃緊時排隊。在設了 `capacity.budget` 的無人值守裝置上，由裝置的點數決定兩者能否出發（[裝置產能](#裝置產能)的「放行」）；scout、planner、reviewer、其他角色和 `subagent_resume` 一律不擋。主 agent 用 `boss_duty` 改變類型（附一行理由；新類型的 prompt 以 steer 送達，段落保持不變；它會寫下一筆 `straw-boss` 條目 `{ duty, dutyFrom, dutyWhy, dutyAt }`，記進塔台的摘要，並顯示在頁面上）。
   值守主 agent 用 `boss_duty` 的 `lead: true` 擔任所屬專案的**統籌**，用 `lead: false` 或改成其他類型卸任（`src/lead.ts`、`src/seat.ts`，[統籌規格](specs/2026-12-23-lead.md)）。一個專案最多一位統籌；沒有統籌的專案，運作方式和以前完全相同。sb 會請老闆確認一次，自動模式絕不代答；老闆拒絕，或 10 分鐘內沒有回答，就什麼都不變。擔任統籌不需要合併火車：沒有 `apps.json` 時，專案名稱就是儲存庫的資料夾名稱；子模組的資料夾則屬於它外層的專案。這個席位是 `<state dir>/leads/<project>` 下的一把鎖，主 agent 結束、當掉、改變類型或失去分頁時就會釋出。重新載入、Herdr 還原、重新喚起或 `boss_rotate` 之後，它會直接坐回席位，不再詢問，除非這段期間已有別的主 agent 接任；`boss_handover` 會把席位交給接班者。統籌可以為這個專案開啟協調者。合併、部署、驗收和資料存取，仍然要有老闆的明確同意。`board_read` 會在統籌那一列標上 `lead: true`，頁面則標在種類的詞後面。
   **有統籌時的收工。** server 每分鐘掃描一次，將閒置滿 30 分鐘的本機協調者分為 **已完成**（沒有未完成的待辦）與 **等待中**（每筆未完成的待辦都在等人、連結或時間）。
   **仍開著**列出交接或收工後窗格還在的主 agent。
   有主 agent 新進入任一組時，統籌就會收到一份清單，每半小時最多一份；下次通知前離開該組的項目不再列入。清單的新消息若只有主 agent 在等待，就只是一則備註，統籌下一輪才讀，而同一個主 agent 一天只算一次新消息。手上有[擱著不動的已認領工作](#擱著不動的已認領工作)的主 agent，在清單裡自成一組。
   有事可做的協調者照常收到提醒。對於已完成或在等待的主 agent，sb 再等兩小時，若統籌仍未聯絡，就提醒一次；若統籌先離開，則提早提醒。
   統籌可以再派工作、讓主 agent 繼續開著，或請它收工。統籌把未了事項整理成一份清單給老闆。
   收工請求有效 30 分鐘，有新工作時提前失效。它不能推翻老闆的「現在不要」：該主 agent 在再次工作前不會列入清單。
   只收到統籌的訊息不算工作。一般聊天不參與這個流程，直到它開始使用 sb 的工作流程。
   主 agent 在自己的工作階段分支上核對：沒有未完成的待辦、執行中的工作、排隊中的訊息或啟動項目、待老闆回答的問題、欠回的訊息或工作池義務，並且取得最新的 `todo:branches` 答覆，確認所有綁定分支都已合併或刪除。
   沒有答覆或分支讀不到，就不能省略確認。原有的拒絕條件和核准規則仍然適用。

   **統籌卸任時**，在 `boss_duty` 的 `to` 填一位本機協調者的工作階段 ID，並在 `reason` 填交接說明。
   統籌指定最適合接下剩餘工作的主 agent。沒有適合的人選時，可以先開一位。
   sb 列出人選和統籌手上的事項，儲存復原紀錄，用 `todo:move` 和 `todo:import` 移轉未完成的待辦，交接已認領的項目、待接受的派工與欠回的訊息，並為接手者列出還要由老闆決定的事項。
   統籌尚未分派的本機一次性貼文也會交給同一位協調者，仍保留 15 分鐘。已交給其他主 agent 的工作留在原處。
   接手者仍是協調者，其他主 agent 繼續做自己的工作。整合員與發布者會收到通知；專案沒有統籌期間，`call_peer` 指定 `lead` 會告知接手者是誰。
   若沒有指定接手者、老闆直接關閉統籌，或交接未送達，sb 會請塔台把剩餘工作交給一位協調者。待辦一旦移出，只有指定的接手者能匯入；塔台會收到 `<state dir>/factory-exits/` 下的復原路徑，如果已有移轉路徑也會一併收到。
   如果把已完成的待辦留在原處會中斷相依關係，那些待辦也會一併移轉。統籌若在交接途中重啟，會為原本的接手者續辦同一筆移轉。回條可避免重複交付。
   強制關閉不會等超過原有的關閉時限。單純重啟不會卸下統籌；`boss_handover` 會把席位交給接班者。

   在本機輪次裡，呼叫 `boss_duty` 宣告 `standing`，或由值守主 agent 呼叫 `boss_rename` 時，如果同一個工作區已有同名且仍在運作的值守主 agent（比對方式與等待事項路由相同：不計大小寫，連續空白視為一個），工具會警告：指名這個 session 為負責人的 Straw Link 等待事項會同時符合兩位，因此不會只送給其中一位，而會送給每一位值守主 agent。

   尚未宣告類型、且名稱是 `integ <project>`（在啟動時，或任何一次改名時：`boss_rename`、`/name`、其他擴充），或持有 `train` todo 的主 agent，會遷移為 `integrator` 一次，條目為 `migrated: name` 或 `migrated: train todos`。已宣告的類型絕不遷移。每次 `/reload`、`/new`、`/resume`、`/fork` 都會重讀整合開關；整合關閉時，原本記為整合員或發布者的主 agent 會以協調者身分執行並發布 `coordinator`。頁面在每種主題下都以同一個詞顯示類型（協調者、整合員、發布者、值守 / coordinator, integrator, releaser, on watch），後面接計畫的圖（單一迴圈、分支匯流、多工編排 / single loop, fan-out, orchestrated），切換則是時間軸上的一個事件。
5. agent 開始互相碰撞時，工作區塔台就會開啟：聊天者派出子 agent（它先自己升任，升任會開啟塔台）、工作區有兩個已加入的 session 而另一個工作區已經有運作中的塔台，或是 `/boss tower` 要求開啟。主 agent 和塔台是一起的。每個分頁頻道的擁有者（它最早加入的 session）會在這些時機檢查：Herdr 回報可能改變答案的事件時（任何工作區的 `workspace.metadata_updated`、自己工作區的 `pane.closed` 和 `pane.agent_detected`，每個 session 一條 `events.subscribe` 連線）、分頁頻道的擁有者換人或有 session 離開時，以及每 4 分鐘一次，用來涵蓋沒有事件會回報的情況（崩潰的塔台）；加入的聊天者會檢查一次兩個 session 的規則。

   必須等一段寬限期的檢查，會為它設一個計時器，而不是輪詢：有運作中的塔台時，沒有存活主 agent 的分頁會升任它；沒有塔台時，每個主 agent 都會變回聊天者，塔台是離開的就立刻變回（工作區上記 `sb_tower_quit=<members it left>`；兩個 session 的規則要等工作區已加入的 session 數超過這個數才再生效，所以刻意關掉的塔台會維持關閉，而子 agent 或 `/boss tower` 隨時可以再開啟它），否則等 15 秒（`/reload` 會在這段時間內回來），只有年紀不到 60 秒的主 agent 例外，因為它的塔台可能還在開啟。被降級的主 agent 保留它的子 agent；子 agent 絕不升任。

   塔台不派子 agent：它的 `subagent` 和 `subagent_resume` 呼叫會被擋下，並指向 `boss_open_main`，這樣就不會有東西在它離開之後、沒人接手結果地繼續活著。結束的塔台會關閉自己的 pane（變空的分頁也一併關閉）；reload、`/new`、resume 或 fork 則保留它。主 agent 離開時，塔台維持開啟。
6. 升任後的 session 保留它啟動的子 agent：儀表板和瀏覽器檢視透過啟動者的 session 檔案、而不是透過子 agent 的角色來連結它們，所以它們在它升任為主 agent 之後歸在它底下，不必重新登記。
7. **子工作區**也當作子 agent 處理。`herdr worktree create` 會把一個連結的 git worktree 開成自己的工作區（`worktree.is_linked_worktree: true`）；它的上層是 `repo_key` 相同、但不是連結的那個工作區。那裡的 session 絕不加入，`/boss` 會被拒絕，它們只會收到範圍為 `all` 的廣播。子工作區永遠沒有塔台：從它發出、或指向它的 `call_tower`，會送到上層工作區的塔台（需要時在那裡開啟），沒有開著的上層工作區時則以清楚的錯誤失敗。
8. **無法判定自己位置或無法加入的啟動，並不是終局**。啟動時，session 會先在背景向 Herdr 詢問自己在哪裡執行（`pane current`、工作區清單），然後才加入，等待期間視為被擋。只有明確的答案（主工作區、子工作區）才會永久擋住。呼叫失敗（Herdr 在負載下要花好幾秒）則讓 session 維持未定位：一則警告通知老闆，檢查會在 1 秒、2 秒、5 秒後再問，之後每 15 秒一次（`joinRetryMs`；計時器都是 unref 的，而且只有進行中的那次啟動擁有計時器：關閉或較新的 session 啟動會結束它，已結束的啟動還在進行中的事什麼都不說明、不啟動、也不加入）。

   `/boss` 以及 `subagent` 或 `subagent_resume` 呼叫不等計時器：它們在被拒絕之前會立刻再問一次，或共用進行中的那一次詢問。啟動時加入失敗、原因是等待可以化解的（intercom 在 15 秒內沒連上、沒有選出擁有者，或任何頻道存在之前 pane 的查看就失敗），會由同一組計時器重試，另外也由頻道的 `connection` 和 `owner` 事件觸發；等待化解不了的（pi-intercom 沒載入、分頁 id 長到放不進命名空間、broker 沒有 `extension-bus-v1`）只通知一次、不重試，老闆要求時 `/boss` 會再試一次。

   檢查的警告、加入的錯誤，以及關於 pane 沒有 `terminal_id` 的警告，每次啟動各只通知一次。讓 session 脫困的那個答案會正常啟動一次（加入、還原監看、opener 與還原處理，絕不會加入兩次）；角色紀錄所記的內容（Herdr 還原所恢復的主 agent、它的 opener、在已結束主 agent 的 shell 裡啟動的 pi 的紀錄）只在第一次嘗試時讀取一次，所以重試時不會把 session 在等待期間自己寫下的紀錄，當成還原留下的紀錄。一行資訊會告訴老闆它在重試之後加入了。

| 角色 | 對象 | 得到什麼 |
|---|---|---|
| 主 agent | 在分頁裡最先升任的聊天者，或 `/boss` 的接手者 | 一段簡短的 prompt：按 app 拆分工作、每個工作者出發前先開 todo、工作者平行出發、交代工作者、檢查結果、合併或部署前先問老闆 |
| 聊天者 | 其他每個已加入的 session | 一段簡短的 prompt：分頁裡有主 agent 時，派子 agent 前先告訴它；沒有時，工作變大就升任 |
| 塔台 | 每個工作區一座，在自己的分頁裡，分頁標籤是 Nerd Font 的無線電塔字符（U+F043B） | 一段 prompt：協調 agent、修復協調上的摩擦，以及在沒有 session 擁有某個請求時開啟主 agent；它從不詢問使用者 |

**角色段落不會被改寫**。每次 session 啟動（`startup`、`/new`、`/resume`、`/fork` 或 `/reload`）後，Straw Boss 會在角色確定、且提示詞需要的分頁和工作區標籤都到齊後，於第一輪產生 `straw-boss` 的 system prompt 段落。
還沒有角色時，該輪不帶這個段落；已有角色但仍在等標籤時，Straw Boss 會用 steer 傳達角色，帶上當時取得的標籤。
從第一輪開始等標籤算起，若 10 秒後仍有標籤未到，下一輪只要有角色就會固定段落，缺的標籤標為 `none yet`。
改動這段文字，可能讓模型供應商無法沿用快取，得把整段對話重讀一遍。
這個段落保留當時的分頁和工作區標籤；要查目前的標籤、塔台或各分頁的主 agent，用 `board_read`（`towers` 區段）。
同一個 session 裡，沒有任何事會改寫這個段落，連透過 `boss_duty` 切換類型也不會（0.82.x 以前會）。

協調圖不在任何 prompt 裡；設定、更換或清除協調圖都不會送出任何東西；只有沒有協調圖的計畫會在它的 `todo` 結果上收到 planning.md 的規則（`src/planhint.ts`），送一次，等未完成的待辦有了協調圖、之後又都沒有時再送一次。
角色改變、類型改變（`boss_duty`）或類型自動遷移時，Straw Boss 會用 steer 送出完整的新角色 prompt。
排進佇列的 steer 要等 pi 送達才算說過；若 pi 把它丟掉，下一次執行會再送。
pi 閒置時會直接存入 steer，這種情況在送出時就算說過。
如果佇列裡的更新沒有按順序送達，Straw Boss 會送出目前完整的指示。

第一次產生段落時，Straw Boss 會查看分支裡最後一則角色 steer，不把塔台摘要算在內。
若上次送的是完整指示、所需標籤都已到齊，而且用簽章核對過，文字與新區段相同，即使那則訊息已被摘要掉也不用重送；若內容不符或無法核對，才送出完整指示來更正。
壓縮會保留系統區段。若區段裡已經有目前的角色指示，也沒有待送達的更新，Straw Boss 就不重送；用 `/tree` 切換分支時仍會更正指示。角色訊息在終端機只佔一行，按展開工具輸出的快捷鍵，就能看到模型收到的全文。
pi 重試當前輪次時用 steer；若當前輪次隨壓縮結束，就存成訊息，不另開一輪；若沒有執行中的輪次，則在下次執行開始時送出。
這些情況都不會改寫 system prompt 的段落。

不論是否啟用整合，協調者和值守主代理手上還有工單或待辦時，先做這些工作，不反覆查詢 Linear 找新工作。
提示詞要求例行查詢工單清單最多每四小時一次，系統不會排程查詢，也不會強制限流。
若 Linear 限流，就略過這次查詢，不立即重試。
等候特定工單的結果時，可以單獨查一次；必要的認領、狀態變更、交接，以及老闆指定的查核仍要照做。

協調與值守主 agent 用 `coordinating` 規劃，從 `prompts/planning.md` 查 sb 的待辦欄位與派工工具。只在 prompt 裡要求，主 agent 往往沒讀技能，所以 sb 在用得到的當下送上（`src/planhint.ts`）：第一個啟動或交出工作的結果（`subagent`、`subagent_resume`、`boss_pair`，或新增、匯入待辦、把待辦改為進行中的 `todo` 呼叫）附上 pi 載入的整份 `SKILL.md`；若分支上最後一次壓縮之後，已有對該檔的 `read` 或 `bash` 呼叫、`/skill:coordinating`，或先前送過，就不附。因此壓縮之後、新的工作階段，以及 `boss_handover` 或 `boss_rotate` 開啟的工作階段（分支上已經有的除外）會再送一次；單純 `/reload` 不會。啟動失敗、腳本代為呼叫、技能檔讀不到時都不附，而且只有協調與值守主 agent 會收到。同一個結果若還要附 planning.md 的協調圖規則，技能旁邊只留那條規則的待辦欄位。計畫進行到一半才加進來的工作怎麼接，只由技能說明：sb 分不出一項待辦是別人加的，還是主 agent 自己建的，所以這時什麼也不說。找不到技能時，sb 只提醒一次，仍可派工。規劃者也用這個技能，但列出計畫與檢查點就停；偵察者用 `investigating`，審查者用 `inspecting`，工作者則按派工說明選用技能。主 agent 會替頁面指名一種協調圖：single-loop（一項任務，自己做或交給一個子 agent）只需一項待辦。fan-out/fan-in 和 orchestrator-worker 則把計畫寫成 pi 的 `todo` 項目：每項任務一個，`owner` 是子 agent（或 `self`），它依賴的任務放進 `blockedBy`（其餘的就保持平行；在無人值守的裝置上受它的產能預算限制），用 `check` 列出驗證指令與判定項目。主 agent 依 anchorloop 的 Delegation 規則設檢查點：兩位以上工作者的成果匯合時，每次合併、部署、發布或交接前，以及每次符合 Review 審查條件時。啟用整合時，規劃提示會指出送出車廂單也算交接。每個檢查點各有一項待辦，等各工作者交付後，在匯合後的程式碼上執行自己的檢查。工作者以 SHA 記錄通過的檢查；只有能對應到這份程式碼的結果才可沿用。光憑子 agent 的回報不能完成檢查點。

錨點有測試、擬人、真人和對抗式審查，每一種都是在變更之前就可能失敗的最輕量檢查。主 agent 派工時不請老闆確認計畫；它只在計畫解決不了的決定、且在被它們擋住的任務之前問老闆：不清楚或與架構矛盾的需求，以及像是合併到共用分支或部署這類的授權。瀏覽器檢視會把這些 todo 顯示成計畫的進度。

塔台由主 agent、任何 session 的 `/boss tower`，或上述規則開啟（聊天者的 `call_tower` 不會開啟任何東西），開啟時不搶焦點，並透過 intercom 回答。它的分頁在建立（或接管）之後，會立刻透過 Herdr 的 socket API（`tab.move`，不改變焦點）移到工作區的第一個位置；移動失敗會回報成警告後忽略。塔台分頁靠只有 Straw Boss 會寫的 `sb_role=tower` pane token 辨認，絕不靠標籤，因為 pi-herdr-agents 的子 agent 可以取名為 `tower`。

因塔台結束而失去 token 的分頁，若標籤恰好是無線電塔字符（U+F043B）、只有一個 pane，而且那個 pane 裡沒有 agent 在跑（是 shell prompt），仍會被接管：下一次開啟時，會在那裡啟動 pi，而不是建立第二個塔台分頁，並重新標記 pane、把分頁移到最前面。有好幾個這樣的遺留分頁時，會重用其中一個，其他只有 shell 的分頁則關掉它唯一的 pane，絕不用關分頁的方式（分頁空了由 Herdr 關掉）。標籤只是 `tower` 的分頁，或 pane 裡跑著 agent 的分頁，絕不接管，也絕不往裡面打字。

塔台結束時（pi 的 `session_shutdown`，原因為 `quit`；reload、`/new`、resume 或 fork 會保留分頁），它會清掉自己的 token，並在 pi 退出後關閉自己的 pane；Herdr 在分頁的最後一個 pane 關閉時一併關掉分頁，分頁裡的其他 pane 則保留。如果兩座塔台在同一個工作區競爭，持有有效 token 的勝出，否則 tab id 較小的勝出，另一座關閉自己的 pane，絕不關分頁。

不同工作區的塔台用 `tower_list` 和 `tower_send` 互相聯繫（[塔台之間的對話](#塔台之間的對話)），或從任何 session 用 `call_tower`；**主塔台**則是另一座獨立的塔台，在它自己的工作區裡，老闆跟它對話，由它把老闆的工作轉給這些塔台（[主塔台](#主塔台)）。

</details>

### 塔台的摘要

塔台不用問就知道它的工作區有什麼變動。工作區的網裡每個 session 會寫一行：加入時（`a1 joined tab billing`）、它的 `subagent` 或 `subagent_resume` 呼叫無誤地回傳時（`PROJ-123 export started subagent lint-sweep (worker)`），以及它呼叫 `boss_rename` 時（`a1 renamed itself "PROJ-123 export" (tab billing)`）。每一行都以本地時間（`HH:MM`）開頭。每次執行開始時，塔台會從最舊到最新讀取這些行，收到一則以 `Since your last run:` 開頭的訊息，然後清掉這些行，所以每行只讀一次。聊天者或主 agent 的執行從不讀它們。

<details>
<summary>細節</summary>

這些行以工作區 token（`sbd_<time>`，一行一個）的形式存在 Herdr 的記憶體裡，用它們自己的來源 `straw-boss-digest` 寫入，沒有 Straw Boss 角色 token 的 TTL，所以塔台閒置多久它們就等多久。Herdr 在一個工作區上最多保留 32 個 token，每次回報最多更動 16 個，並把值截到 80 個字元、去掉換行：摘要保留最新的 20 行，遇到已有 20 行時，一次寫入會在同一次回報裡丟掉最舊的，每行則截到 80 個字元。新的 Herdr 伺服器啟動時不帶這些，就像不帶其他任何 token 一樣；角色 token 會重新寫入，摘要則不會。

寫不進去的行會直接丟掉，不會讓加入、啟動或改名失敗。sb server 在主塔台啟動或結束時，會在每個塔台工作區的摘要裡寫下 `head tower opened` 和 `head tower closed`（[主塔台](#主塔台)）。

</details>

### 塔台之間的對話

塔台之間直接互相協調，靠兩個只有塔台才有的工具，而且網為某個 session 傳遞的每則訊息，都會告訴讀者是誰送的。

<details>
<summary>細節</summary>

**標頭**。程式會在每則 `call_tower`、`boss_broadcast`、`tower_send` 和交接訊息的文字前寫一行（絕不是模型寫的，所以名稱或訊息都改不了它）：

```text
[straw net from=<name> id=<session id> role=<tower|main|member|session> [head=yes] workspace=<label> kind=<call_tower|broadcast|tower_send|handoff> scope=<scope> to=<recipients> reply=<expected|none> [why=<milestone|shared|blocked|unspecified>] [waits-on=<device short> waits-owner=<name> waits-what=<what>] [ask=H<n>] [relay=boss:<event id>] [in-reply-to=H<n>]] <message>
```

`role` 是寄件者的角色，由它的 pane 的 `sb_role` token 發布（沒有加入網的 pi 是 `session`，只有範圍為 `all` 的廣播才找得到它）；`head=yes` 只標記主塔台，不標記其他任何人（`role` 仍是 `tower`，所以只認得四種角色的讀者照常運作）。`ask=` 和 `relay=` 只出現在主塔台的轉發上，`in-reply-to=` 則只出現在工作區塔台對轉發的回答上（[轉發與回答](#主塔台)）。`scope` 對廣播和送給所有塔台的 `tower_send` 是 `tab`、`workspace`、`towers` 或 `all`，對送給單一塔台的訊息是 `tower`，對交接則是 `main`。

`to` 以 `<name> (<role> of <workspace>)` 列出每位收件者，主塔台寫 `head tower`，以 `;` 分隔，最多 20 個，之後寫 `+N more`：所有收件者讀到的是同一行，所以收到訊息的塔台知道還有誰收到，不會再轉給他們。`reply=expected` 表示寄件者在等回答；`none` 表示這是一則通知。`why=` 只出現在 `call_tower` 的標頭上：主 agent 呼叫的理由，由程式從一組封閉的值裡寫入（見[主 agent 何時呼叫塔台](#主-agent-呼叫塔台時)），所以塔台是從這一行、而不是從訊息內文讀到它。`waits-on=` 出現在等候隊友裝置的 `blocked` 呼叫上（`call_tower` `waitsOn`，[裝置之間的等待](#裝置之間的等待)）；撤回它的 `milestone` 上則以 `waits-cancel=yes` 取代 owner 與 what。

名稱裡的控制字元和連續空白會折成一個空格，名稱含有空格、引號、`]`、`=` 或 `;` 時，會用雙引號包起來，裡面的引號換成 `'`。

**`tower_list`**（只有塔台能用）讀一次網，並針對每個不是子工作區的工作區回答：它的 id 和標籤、`head`、`self`、`reach`（`tower`、`main`、`member` 或 `none`：送給它的訊息會到誰那裡，見下）、它觸及的 session 及其狀態（和儀表板同一種標記：`idle`、`working`、`waiting`），以及它的分頁，附上標籤、主 agent 的名稱和它的種類（`kind`，取自主 agent 的 `sb_duty`；沒有主 agent 的分頁為 null），以及聊天者的名稱；`board_read` 的 `towers` 區段也以同樣方式在每個分頁的主 agent 旁給出 `kind`。主 agent 會用 `boss_rename` 以目前的工作替自己取名，分頁就採用這個名稱，所以分頁顯示的就是工作區正在做什麼。回答是 JSON，和 `board_read` 一樣。

**`tower_send`**（只有塔台能用）接受一則訊息、可選的 `workspace`（id 或完全一致的標籤；子工作區會送到它的上層工作區），以及 `reply`（預設 false）。沒有指定工作區時，會送給其他每一座塔台。它從不開啟塔台。在主塔台的執行裡，它只接受 `workspace`，而伺服器會在該工作區沒有塔台時開啟它（[轉發與回答](#主塔台)）；工作區塔台以 `head: true` 和 `inReplyTo`（一個 ask id）回答主塔台。`workspace` 指向主塔台（它工作區的 id 或標籤，或它的 session id `sb-head`）時會被拒絕，並說明要用 "use head: true"，因為主塔台不是任何工作區的塔台。

</details>

#### 沒有塔台的工作區

沒有運作中塔台的工作區（沒有 `tower` token，或 session 不在網上），會透過它的主 agent 找到，否則透過它的聊天者：該工作區中已加入網的 session，不含塔台自己的 session。`tower_send` 和範圍為 `towers` 的 `boss_broadcast` 都這樣做，結果會標明每位這類收件者，像是 `kb-main: sent [no tower in 知識庫: main]`。沒有塔台、也沒有已加入 session 的工作區會被跳過（單獨對它 `tower_send` 是一個錯誤，並這樣說明）。

<details>
<summary>細節</summary>

寄件者自己的工作區絕不代替塔台回答：session 絕不會送給自己，沒有塔台的工作區裡的主 agent，也不會用範圍 `towers` 觸及它的同層主 agent；它自己工作區的塔台，有的話，則是收件者。子工作區維持它們的規則（沒有塔台，它們的 session 只收範圍為 `all` 的訊息）。

**`boss_broadcast`** 的範圍 `towers` 留給不是塔台的 session 使用，標頭相同。`call_tower` 也有可選的 `reply`，預設 true（塔台會回答）；通知則設為 false。它也接受 `why`，這是 pi 的工具所要求的（[主 agent 何時呼叫塔台](#主-agent-呼叫塔台時)）。

</details>

### 主塔台

**主塔台**是不屬於任何專案的塔台。老闆在一段很長的對話裡跟它說話，由它決定每項指示屬於哪個工作區，並交給該工作區的塔台。它自己不做任何工作。設計在 `docs/specs/2026-11-04-head-tower.md`。

一項指示怎麼走：

```mermaid
sequenceDiagram
    actor B as 你
    participant H as 主塔台
    participant T as 工作區塔台
    participant M as 主 agent
    B->>H: 指示
    H->>T: tower_send（沒有塔台時由 server 開啟）
    T->>M: 交給它，或開啟一個主 agent
    M-->>T: 里程碑（call_tower）
    T-->>H: 答覆（head: true）
    H-->>B: 一行回報
```

#### 它的工作區

sb server 在第一次需要主塔台時（老闆從任何頻道送出的第一則訊息，或 `/boss head`）建立它，位置在資料夾 `<pi agent dir>/straw-boss-head/`。全新安裝在老闆寫訊息給它之前，Herdr 裡不會多出任何東西。[sb 的語言](#語言)是繁體中文時，工作區標籤是 `主塔台`，否則是 `Head tower`，它的分頁帶有皇冠字符（U+F01A5），它的 pane 放的是塔台的常駐 pane，標記為 `sb_role=head`，排序在最前面（`000`）。它是靠自己的紀錄和 `sb_head` token 辨認的，絕不靠標籤，所以老闆有個同標籤的工作區，不會被誤認成它。

<details>
<summary>細節</summary>

在 Herdr 裡關閉它的分頁或工作區，或 `/boss head close`，會結束這項服務（一般塔台在分頁關閉後仍會運作，主塔台則不會）；對話、它的記憶和它的 ask 都會保留，下一則訊息會再建立工作區並接續。`towerRuns` 關閉時就沒有主塔台，每個頻道都會這樣說。它的狀態在 `<state dir>/head/`：服務紀錄、佇列、`boss-session.json`、`chapters.json`、`asks.json` 和 `memory.json`。

</details>

#### 它的執行與對話

它是一種自成一格的塔台服務，用的是塔台的機制（常駐 pane、喚醒、認領、崩潰規則）。不論是老闆的訊息還是塔台的回答喚醒了它，每次執行都接續同一個 pi session，並受老闆對話的限制（他沉默後 10 分鐘收尾、4 小時上限）。沒有年齡上限：超過 8 MB 的 session，以及**開新對話**或 `/new`，都會開始新的**章節**，它的簡報帶著最後一份交接筆記，以及老闆和主塔台之間最後幾行對話。GUI 會跨章節分頁顯示歷史，一章結束的地方有分隔線。模型是 `headModel`，否則是 `towerModel`。它的簡報列出目前的工作區（每座塔台的狀態、每個主 agent 和它在做什麼）、未結的 ask、它的記憶，以及它的限制，並以一則訊息送到執行手上：執行的 system 段落只放主塔台是誰和它的工具，每次執行都是同樣的位元組，所以執行接續的那段對話可以從快取讀取。

<details>
<summary>細節</summary>

**簡報是一則訊息**。執行在認領時說 `liveBrief`，server 就把簡報分成兩段文字回答（`buildHeadSplit`，`src/server/headbrief.ts`）。`brief` 放進執行的 `straw-boss` 段落，接在 `prompts/head-run.md` 後面：主塔台是誰、簡報怎麼送到它手上，以及它的工具。`live` 是其餘的部分（章節和誰喚醒了這次執行、目前的工作區、未結的 ask、記憶、上一份交接筆記、限制），執行把它當成一則 `straw-tower` 訊息交給模型，第一行是 `[brief from the sb server]`，時機是還沒拿過這段文字的第一個輪次開始時；這則訊息留在 session 裡，但不顯示在 pane 裡，也不顯示在主塔台頁面上。存活的執行在它的記憶、自動模式或上一則備註變動時會拿到較新的一份（輪詢回答裡 `brief` 旁邊的 `live`），它自己開的 ask 或 ask 的回答則不會讓它再拿一份，因為回答本來就會以事件送到。主 agent 的狀態改變不會動到任何簡報：`tower_list` 和 `board_read` 有當下的狀態。壓縮或 `/tree` 切換分支後，執行會再把簡報交給 session 一次。舊版的 pi 在認領時不帶 `liveBrief`，所以整份簡報都在 `brief` 裡。如果舊版 server 只回答一段文字，目前的執行會把它送成訊息，不放進角色段落。

**它的工具，以及誰能找到它**。`read`、`grep`、`find`、`ls`、`tower_list`、`board_read`、`tower_send`、`tower_memory`、`tower_done` 和 `boss_server`：沒有 shell、不能編輯、沒有 `boss_open_main`、沒有 `call_tower`，也沒有 Straw Link（帶 `device` 的 `tower_send` 會被拒絕）。任何東西排進佇列之前，伺服器的關卡只放行老闆自己的話（GUI、`/boss head`、常駐 pane 的 prompt）和對它未結 ask 的回答；廣播、主 agent 的訊息，或沒有未結 ask 的回答，只會得到回條，不喚醒任何東西。

</details>

#### 轉發與回答

`tower_send` 送到一個工作區的塔台（id 或完全一致的標籤；子工作區送到它的上層）。沒有塔台的工作區會先得到一座（它的分頁和常駐 pane），然後才收到訊息。每次轉發都會開一個 ask `H<n>`，在最後一次轉發或回答之後保持開著 24 小時，同時最多開 40 個。

<details>
<summary>細節</summary>

ask 也帶有 `group`，即它那次廣播的第一個 ask 的 id，GUI 頁面把它折成一列：`relay` 相同的 ask 是同一次廣播（主塔台替每座塔台各自措辭，所以第一行不同）；沒有 `relay` 的 ask，會併入最新的、同樣沒有 `relay`、第一行相同、且在它之前不到 60 秒的那一個。早於 `group` 的檔案在讀取時以同樣的方式分組。

標頭帶有 `ask=H<n>`，而只有在這一輪是由伺服器送到這次執行的、老闆自己的訊息所啟動時，才帶有 `relay=boss:<event id>`；塔台把 `head=yes relay=boss` 讀成老闆經由主塔台轉達的指示，把沒有 `relay` 的 `head=yes` 訊息讀成主塔台自己的備註。塔台用 `tower_send({ head: true, inReplyTo: "H12", message })` 回答，伺服器寫下 `in-reply-to=H12`，把這則回答和其他回答一起最多壓 30 秒，然後喚醒主塔台，由它用一行話告訴老闆。需要老闆決定時，它用平白的話詢問，並在它的記憶裡記下一個替他等待的事項。

</details>

#### 主塔台頁面

GUI 頁面就是對話和它的輸入區：結束、新對話和關閉在輸入區上方，ask 是每次廣播一張卡片（先列它的各個部分，再列 `2h ago · 1/4 handled`；每座塔台的狀態和最新的回答可以展開，被後來的一筆更正的指示折在它底下；安靜一天的群組折進「更早」；[規格](specs/2026-11-07-head-log-cards.md)），等老闆回答的事項最多顯示 24 小時，`due` 較早就以它為準（到期後，主塔台和工作區塔台都不再列出這一行，也不計入頁尾。伺服器在記憶裡最多保留 7 天，並請塔台結案，不要再問），記憶頁尾只在有長期指示、決定或待處理的提案時才顯示，主塔台的工具呼叫和 sb server 的通知不畫在這個頁面上（禪裡的主塔台歷史仍會畫出它們）。設計：[docs/specs/2026-11-06-head-page-minimal.md](specs/2026-11-06-head-page-minimal.md)。

<details>
<summary>細節</summary>

**老闆在哪裡遇到它**。GUI 頁面和禪的長條（[瀏覽器檢視](#瀏覽器檢視)）、任何 pi session 裡的 `/boss head [status | leave | new | close | <message>]`（單獨一個會建立工作區並聚焦它的分頁）、`/boss memory -w head`、主塔台的常駐 pane（按 Enter 就和同一段對話說話）、Herdr 的網檢視（主塔台工作區排在最前面），以及 `status` 的 `head`。主塔台工作區不是基地：它不是 `tower_send` 或 `boss_broadcast` 的目標，手動在裡面打開的 pi 也不加入任何網。

</details>

### Straw Link：跨電腦的塔台（連線持有者）

```mermaid
flowchart TD
    t["帶 device 的 tower_send"] --> h["sb server 裡的<br/>link holder"]
    h --> r["relay"]
    r --> o["對方裝置的 holder"]
    o --> i["inbox，最長 7 天"]
    i --> a["ally run，或塔台<br/>閒下來時取走"]
```

設計：[docs/specs/2026-10-25-straw-link.md](specs/2026-10-25-straw-link.md)。以下是目前為止程式實際做的事（持有者、遞送、工具、遠端的輪次，以及 GUI 的團隊設定）；經由 tailnet 加入是之後的一步。無人值守裝置（政策、`join.txt`、對話框、它們開啟的塔台、`unit-status` 和通知）見下面的**無人值守裝置**一段，以及[它們的設定](unattended-device.zh-TW.md)。沒有設定團隊的電腦（`config.json` 的 `link.teams` 底下沒東西，也沒有團隊檔案）完全不會執行這些：沒有頻道、沒有選舉、沒有檔案。持有者在 [sb server](#sb-server) 裡執行（`src/link/service.ts`）；pi session 只是詢問它。

#### 檔案

`<pi agent dir>/straw-boss/link/`（認得 `PI_CODING_AGENT_DIR`，權限 700，作業系統支援權限的地方檔案為 600；路徑當作 Unicode 路徑使用，絕不會變成 shell 指令）：`device.json`（金鑰、標籤和下一個序號）、`device.id`、`teams/<team>.json`（名冊副本、依 epoch 排列的團隊金鑰、relay URL、最後一個事件 id，以及從每位寄件者取得的最後一個序號）、`inbox/<envelope id>.json`、`holder.json` 搭配 `holder.lock`，以及 `link.log`（每個被丟棄的信封、通知或傳送各一行 JSON）。每次寫入都經過鎖；在鎖之外寫入會拋出錯誤。行程已不存在、或超過 10 秒的鎖會被接管。鎖檔要嘛完整、要嘛不存在（內容先寫進它自己的檔案，再以硬連結掛上鎖的名字；0.116.3 起）：以前行程在拿鎖途中被砍掉，會留下空的 `holder.lock`，被當成正在寫入的鎖，要等滿 10 秒才會被接管。

<details>
<summary>細節</summary>

遺失或損毀的團隊檔案會讓該團隊停擺：不取用任何東西，也不確認任何東西，唯一的回頭路是重新加入，因為全新的檔案會忘記哪些序號已經取用過。

</details>

#### 連線持有者

它在主要的 sb server 裡執行（預設 Herdr 的那個伺服器；次要的伺服器不持有連線，另一個 Herdr 上的 session 會被告知這點），而伺服器是它唯一的候選者：不再有 pi session 或塔台參加選舉。選舉仍然是它自己的，不是 GUI 的：`holder.json`（session id、版本、PID、啟動時間）指名那個伺服器，它的 id 是 `sb-server-<8 hex>`，`holder.lock` 照舊保護它。

<details>
<summary>細節</summary>

伺服器以自己版本的塔台身分排名，所以上一版的 session（在那裡仍是候選者）既不能靠版本、也不能靠角色勝過它：它只爭奪空著的、或行程已不存在的紀錄，而伺服器在下一次查看（每 2 秒）時把紀錄拿回來。伺服器在連上 broker 之後、回報就緒之前啟動持有者，第一次查看最多等 3 秒；停止或重新啟動會先移除紀錄，所以下一個伺服器在第一次查看就取得它。發現紀錄指名另一個行程的持有者會停止。

`status` 顯示連線的狀態（`inUse`、`holding`、`active`，以及最後的通知）；session 過去會在畫面上看到的通知，改去 `server.log`（`link-notice`）和 `status`。

</details>

#### 來自 session 的請求

session 透過伺服器的控制 socket 詢問持有者，每個連線一個請求：`{cmd: "link", from: <the session's intercom id>, body: {op, …}}`，由 `{ok: true, answer: <the holder's answer>}` 回答。op 是頻道原本傳遞的那些（`send`、`list`、`board-read`、`confirm-request`、`confirms`、`answer-confirm`、`forget-confirm`、`gui`、`request-open`、`request-run`、`request-drop`），加上 `taken`（塔台說有一則收件匣訊息已在它的 session 裡）。沒有 16 KiB 的限制，也不分塊。`from` 是自我申報的，pi-intercom 的 id 也是；GUI 的請求仍只接受 `gui.json` 指名的 session（伺服器自己代管 GUI 之後，也接受來自伺服器本身的）。

<details>
<summary>細節</summary>

session 透過 `server.json` 和 `hello` 密鑰找到伺服器；沒有伺服器在執行、或還沒有伺服器持有連線時，請求會以「No link holder is running」失敗，正在重新啟動的伺服器也會這樣說。頻道 `straw-boss/link` 是為上一版保留的：伺服器以分塊的 `res` 回答該版 session 分塊的 `req`、接受它的 `taken`，並把收件匣訊息提供給在那個頻道上常駐的塔台。伺服器載入的任何東西都不 import pi-tui、`tools.ts`、`pairing.ts` 或信任的詢問（有一項測試會走訪它的 import）。

**接收**。串流從團隊檔案的最後一個事件 id 接續（relay 在新串流上本來就會送出這個裝置尚未確認的每個信封）。每個 `tower` 信封都在鎖底下檢查並解密，寫進收件匣，寄件者的高水位標記在同一次鎖定寫入裡移動；然後串流才向 relay 確認它。在寫入收件匣之前崩潰，會再收到信封並遞送一次；在寫入之後、確認之前崩潰，會再收到它，序號防護會丟掉副本。被取代的持有者（紀錄指名另一個 session）會把信封留給下一個串流。

</details>

#### 遞送

訊息只會送到 pane 的 cwd 在團隊的 `project` 之內的塔台：最接近專案根目錄的那一座，再來是 Herdr 工作區順序中的第一座（指名的 `workspace` 把範圍限制在該工作區的塔台）。主 agent 和聊天者永遠不會收到。持有者透過 intercom 頻道 `straw-boss/link` 把收件匣項目提供給那座塔台（沒有擁有者資格；現在只有塔台註冊它）；塔台只接受 `holder.json` 指名的 session，也就是伺服器，所提供的項目。

<details>
<summary>細節</summary>

塔台留著它，直到閒置為止（`isIdle()` 且沒有待處理的訊息，在同一個 tick 檢查），然後在下面的標頭之下，把它當作類型為 `straw-link` 的自訂訊息、帶 `triggerTurn` 送出，每個 tick 一則，並告訴持有者（`taken`，在控制 socket 上），持有者把它從收件匣移除。session 條目 `straw-link-seen` 記住 session 取走了什麼，所以重新啟動不會取兩次。

沒有這樣的塔台時，訊息在收件匣裡等 7 天（有人看管的電腦會先為隊友的訊息喚醒它已有的工作區的塔台，0.61.1，只有那樣行不通時才會出現下面的通知），並有一則 pi 通知，而 Link 按鈕的通知（每個團隊、塔台和狀態一則）會說是誰送來幾則訊息、最舊的已等了多久、它們在等哪個工作區的塔台或哪個專案、還沒有遞送，以及最舊的那則會在哪一天被丟棄；塔台要收到它時，會再檢查一次寄件者的聊天者身分。

當塔台是 sb server 的（預設）時，這一段的提供與取走都不會發生：伺服器改為替寄件者啟動一次隊友 run（[隊友 run](#隊友-run)）；`straw-boss/link` 上的提供，保留給仍然常駐的塔台，以及回覆給主 agent。

```text
[straw net from=<sender label> id=link:<sender device id> role=tower workspace=<label> remote=<device label> device=<short id> team=<project folder name> verified=yes kind=tower_send scope=tower to=… reply=<expected|none>] <message>
```

`from`、`workspace` 和 `remote` 在加上引號之前，會被截成標籤字元集（ASCII 字母、數字、空格、`.`、`_`、`-`；其他一律變成 `_`）和 40 個字元，而 `id=` 永遠是 `link:` 加上寄件者的裝置 id，絕不是這台電腦的 session id。`team=` 是這台電腦自己為團隊取的名稱，所以保留它的字元（清理過、加引號、最多 80 個）。

</details>

#### 傳送

帶 `device` 的 `tower_send`（短 id、id 或標籤；此時 `workspace` 指的是該裝置上的工作區標籤）透過控制 socket 把訊息交給 sb server 裡的持有者。持有者會檢查呼叫者是個 cwd 在某個團隊專案之內的塔台，解析裝置（同時符合兩個裝置、或是這個裝置的名稱是一個錯誤，並列出候選者），保留下一個序號，建立並簽署信封，在第一次 post 之前於同一把鎖底下寫進 `link/outbox/`，然後依序重試 post，並在 relay 收下之後、或 10 秒後以「queued」回答。

<details>
<summary>細節</summary>

信封被 relay 收下、或被它永久拒絕之後，檔案就消失（回答之後才出現的拒絕會告訴老闆），而這台電腦的下一個持有者會依序先 post 剩下的。relay 回 401 時，該團隊的 post 會停 60 秒（時鐘不準），這段時間的傳送會連同原因被拒絕。分岔、遺失團隊檔案，或被串流拒絕（裝置被移除）的團隊會維持停擺，磁碟上也是，直到團隊檔案透過重新加入而被取代。一則訊息可以有 192 KB；收件匣每位寄件者最多保留 100 則、總共 500 則，其餘由 relay 保留。

`tower_list` 會加上 `remote`：隊友的裝置，依他們最後一次的 presence，帶著他們選擇分享的工作區和分頁狀態。presence 每 30 秒送出一次（`share: "status"` 會加上綁定的工作區和它們的分頁；`"presence"` 只表示裝置在線上），90 秒沒有 presence 的裝置就是離線。

**遠端輪次**（`src/link/{turn,allow,gate,policy,hooks}.ts`；`hooks.ts` 註冊 pi 的 hook，`runtime.ts` 把它接到伺服器裡的持有者）。從 `straw-link` 自訂訊息的第一個 `message_start` 或 `message_end` 開始，到 `agent_settled` 為止的一次執行，就是遠端輪次，不論訊息是怎麼進去的（遞送，或 steer 進一次本機開始的執行）；`agent_end`、重試、compaction 或接續都不會結束它，加入的本機訊息則讓它維持原樣。它的層級是它的遠端寄件者之中最低的。

寄件者的層級是 `reply`，除非這台電腦指名它：`config.json` 的 `link.trust`（裝置 id 對應 `reply`、`forward` 或 `dispatch`），或者，在 `/etc/straw-link/policy.json` 寫著 `unattended` 且通過擁有者檢查的裝置上（檔案和它的資料夾由另一位使用者擁有、不是符號連結、這位使用者不能寫入），則以該檔案的 `trust` 為準（`true` 表示 `dispatch`），`config.json` 的 `link` 區段會被忽略。檔案在但沒通過檢查時，會拒絕無人值守模式：每位寄件者都維持在 `reply`，並告訴老闆一次。沒有指名任何由這份程式碼放進去的寄件者的訊息，是 `reply` 層級的遠端訊息。

</details>

遠端輪次裡的工具呼叫會遇到什麼：

```mermaid
flowchart TD
    call["遠端輪次裡的工具呼叫"] --> req{"link_request？"}
    req -->|"是"| blocked["任何等級都擋下"]
    req -->|"否"| path{"指名憑證路徑？<br/>如 ~/.ssh 或 .env"}
    path -->|"是"| refused["直接拒絕"]
    path -->|"否"| level{"寄件者的等級"}
    level -->|"dispatch"| run["執行"]
    level -->|"reply 或 forward"| allow{"在唯讀清單上，<br/>且在專案內？"}
    allow -->|"是"| run
    allow -->|"否"| gate["老闆確認；<br/>forward 時寄件者的裝置也能確認"]
```

<details>
<summary>細節</summary>

- `link_request` 在每個層級都被擋下，包括 `dispatch`，而且沒有對話框（這個工具只屬於老闆，在本機輪次裡）。
- 在 `dispatch`，沒有其他東西被攔住。在 `reply` 和 `forward`，`tool_call` hook 以完全一致的工具名稱放行：`read` 一個 `git ls-files` 列在綁定專案裡的檔案（經過 `realpath` 之後，所以指向專案外面的符號連結不算）；`grep`、`find` 和 `ls`，每個路徑都在專案之內，它們的輸出由 `tool_result` hook 截成屬於受追蹤路徑的行和條目（無法歸屬的行，例如通知，會被丟掉；結構化的副本隨被取代的內容一起處理）；`tower_list`、`board_read`、`todo`（前兩者對遠端輪次只回答它的寄件者本來就會收到的東西：[工作看板](#工作看板)）；以及 `device` 是這次執行的寄件者（id、短 id 或標籤）的 `tower_send`。

  路徑的讀法和 pi 自己的工具一樣（開頭的 `@`、`~`、奇怪的空格）。任何指名 `~/.pi`、`~/.ssh`、`~/.aws`、`~/.config`、`~/.gnupg`、agent 資料夾、`link/` 資料夾底下路徑，或名為 `.env*`、`*.pem`、`*.key`、`id_*`、`*.p12` 的檔案（照寫的或解析後）的工具，會直接被拒絕，不會要求確認。其他一切都會開啟關卡。
- **關卡**透過對話框契約顯示自己的對話框（擁有者 `straw-link-gate`、前綴 `straw-link:gate`，以 `toolCallId` 為鍵的關卡，所以即使在平行批次裡也可以從頁面回答）：寄件者的標籤和短 id、工具，以及它完整的參數（參數超過 12 000 個字元的呼叫會被拒絕）。終端機顯示同一個確認；第一個答案，不論來自終端機、頁面（這台電腦的或已配對的裝置的），或在 `forward` 時來自寄件者的裝置，都會結束另外兩個。拒絕、10 分鐘內沒有回答，以及呼叫被中止，全都以「the boss declined a remote request」擋下它；老闆放行的呼叫，它的輸出不會被過濾。
- **`forward`**：這次執行中層級最低的寄件者的裝置，也會收到一個 `confirm-request`（對話框 id、摘要、工具、完整參數）。它的持有者最多保留 20 個、10 分鐘（`confirmRequests()`、`answerConfirm(dialogId, allow, digest?)`；GUI 路由 `link/confirm-answer` 需要它所顯示的請求的摘要，持有者會以「That request changed; look at it again」拒絕不同的摘要，並讓請求維持開著），然後送出 `confirm-answer`。發問的持有者只接受來自它所問的裝置、帶著對話框的 id 和摘要的答案，而且只接受一次；任何其他的都會被丟掉，也不會用掉這個對話框。
- **輪次之後**，提問的 session 在後續本機輪次看得到隊友經核對的回覆全文，訊息會標明這是對它提問的回答。先前收到的其他 `straw-link` 訊息只顯示裝置名稱，並註明這是隊友的請求，不是老闆的指示；而塔台在遠端輪次中送給本機 session 的訊息，標頭帶有 `origin=remote:<sender device id>`。給寄件者的回覆本來就不期待回答，除非塔台要求。

  兩項限制只有記載、沒有防護：compaction 的摘要是模型依整段對話寫的，而 pi 的 `session_before_compact` hook 只能取代整個 compaction（不能對摘要者隱藏訊息），所以同儕的文字可能不帶標記地留存在摘要裡；而在關卡核准之後透過 pi-intercom 自己的工具送出的訊息，不帶 `origin=` 標頭，因為只有塔台的 `tower_send` 會加上它。

**無人值守裝置**（`src/link/{policy,joinfile,dialogs-out,unitstatus}.ts`、`src/server/opentower.ts`；設定見 [unattended-device.md](unattended-device.zh-TW.md)）。`/etc/straw-link/policy.json` 寫著 `unattended: true` 的裝置，團隊和信任都取自那個檔案（`readEffectiveConfig`；`config.json` 的 `link` 區段會被忽略），而 sb server 就是它的持有者，沒有開機時的 pi session。沒通過擁有者或寫入檢查、或 `teams` 格式有誤的政策是 `refused`：不執行持有者，並記錄一次原因（`policy-refused`）。

第一次查看就會建立 `device.json` 和 `device.id`，即使沒有團隊也一樣，所以管理員可以把邀請綁定在這個 id 上，而基礎設施把邀請放進 `link/join.txt`（裝置自己的使用者所擁有、權限 600 的一般檔案；任何檢查失敗都會刪掉它）：持有者在啟動時和每個 tick 讀它，只接受綁定在這個裝置 id 的邀請（暫時性的 relay 失敗會保留檔案，稍後再試），用邀請裡的 relay（存在團隊檔案裡）、政策裡的 project 和 share 加入，並記錄一次結果。`dispatch` 控制端對沒有塔台的專案送來的訊息，會讓伺服器開啟一座（見下一段）。

裝置上任何 session 裡等待中的問題（`select`、`confirm`、`ask_user_question`，絕不含 `secret_drop`）會以 `dialog-open` 送給在 `dispatch` 層級的控制端（`DialogForwarder`）：第一個有效的 `dialog-answer`（摘要相同、答案 id 沒見過、寄件者有人看管且現在在 `dispatch`）會被帶回 session，而 `dialog-close` 讓每個控制端上的卡片結束。在多位開發者共用的盒子上，問題只送給派出提問單位的那位控制端（隊友 run 自己的 pane 所屬的裝置，或隊友 run 所開啟的主 agent 所屬的裝置，由該問題所在分頁的 pane 上的 `sb_opened_by=link:<device>` token 找到），以及團隊名冊裡的管理員；沒人派出的單位只歸管理員，來自其他控制端的答案會被拒絕（`dialog-answer-not-recipient`）。通知遵循同一個範圍（隊友 run 的結束或拒絕：它的裝置和管理員；塔台自己的執行：管理員；沒能開啟的塔台：要求開啟它的那則訊息的控制端）。

管理員是它自己團隊的管理員：另一個團隊的管理員不會被告知指名某個團隊的問題。沒有人可以通知的問題（沒有在 `dispatch` 層級且有人看管的管理員）會維持開著，並在 `server.log` 留下一行 `dialog-unrouted`。

隊友 run 所開啟的主 agent，在它的裝置離開團隊或失去 `dispatch` 時結束（`revoke.ts`）：找不到的主 agent 要經過兩次掃描、而且它的 pane 已從 Herdr 消失，才會被遺忘，否則會告訴管理員它仍在執行。見[共用盒子規格](specs/2026-11-05-link-shared-box.md)。轉發器每 15 秒、以及每次 hub 變動時都會跑一輪，所以問題開著期間才取得 `dispatch` 的控制端也會收到它；開著的問題每十分鐘重送一次，失去 `dispatch` 的控制端會被告知問題已撤回，只有裝置自己的頁面才能選的選項不會帶給控制端（`dialog-answer-here-only`），而 session 退回的答案會讓問題維持開著，卡片再次可以回答。

**略過 git hook。** 在無人值守的裝置上，agent 的 `git commit`、`git push` 或 `git merge` 不得略過儲存庫的 hook（`src/hookskip.ts`、`src/hookgrants.ts`；老闆 2026-12-06 的決定）：在 pi 的 `tool_call`，`bash` 或 `MonitorCreate` 的指令裡，這類呼叫若帶 `--no-verify`（或 git 接受的開頭縮寫，例如 `--no-veri`）、`commit -n`（包括 `-nm` 這類短選項串）、`-c core.hooksPath=…`（或 `--config-env`）、指名 core.hooksPath 的 `GIT_CONFIG_PARAMETERS` 或 `GIT_CONFIG_KEY_<n>`，或 `HUSKY=0`（直接賦值、透過 `env`，或指令較前面的 `export`），除非老闆核准了該儲存庫，否則一律拒絕；設定 `core.hooksPath` 的 `git config`（持續略過；`--unset` 與讀取照常通過）也一樣，帶 `--global` 或 `--system` 時則一律拒絕，因為單一儲存庫的核准涵蓋不了盒子上的所有儲存庫。`cherry-pick`、`rebase` 與 `am` 不檢查，`eval` 與會執行其他指令的 `git -c alias.*` 是已知的限制。hook 防護用自己的規則切分指令，把 heredoc 的內容當成文字拿掉，去掉外層包裝（`env`、`sudo`、`xargs` 之類），跟著 `cd`、`env -C` 與 `git -C` 走，`sh -c` 的腳本再讀一次，`commit -m` 這類選項後面的字當成它的值（`git commit -m --no-verify` 照常通過）；儲存庫以它的 git common dir 認定，從資料夾往上讀 `.git` 檔（worktree 的 `.git` 檔及其 `commondir`）找出，不啟動任何程序，所以一次核准涵蓋它的每個 worktree。老闆在盒子的 pi 終端機核准，直接或透過 Straw Link operate：`/boss hooks grant <repo|.> <hours> <reason>`（大於 0、最多 168 小時）、`/boss hooks revoke <id>`，以及列出核准的 `/boss hooks`；核准存在 `<state dir>/hookgrants.json`（`{id, repo, reason, until, at}`），agent 在那裡不得 `write` 或 `edit` 它，也不得在指令裡提到它。拒絕訊息會說明原因，並附上含儲存庫的核准指令。Herdr 裡的每個 pi 都帶著這道防護，子 agent 與塔台 run 也是，而且排在重量級名額之前，被拒的呼叫不會等名額；老闆自己的 `!` 指令不是工具呼叫，照常通過。只有讀到無人值守的 policy 才會開啟它：有人值守的電腦，以及 policy 檔被拒的電腦，都不受影響。

控制端的頁面用共用的問題面板把每個問題畫成一張卡片（`gui/linkdialogs.ts`）；關閉的卡片會留兩分鐘，並說明它怎麼結束的（關閉只帶 `by` 時是「已由團隊的另一個控制端回答。」），已配對的手機也可以回答。控制端被告知的是提問的單位，而不是開啟對話框的套件：`dialog-open` 的 `owner` 是 `main - <session name>`、`subagent - <name>`、`chatter - …` 或 `ally run - …`（塔台或外部的 pi：只有它的名稱；以角色詞開頭的名稱照原樣告知，所以 `main · trial11` 不會變成 `main - main · trial11`），像工作看板標籤一樣經過清理（路徑或 token 會被去掉；名稱截到 40 個字元，所以整個標籤最多 51 個字元）（`src/server/dispatcher.ts` 的 `unitLabel`）。

只有分隔符號被選成 ASCII：名稱保有它的 Unicode、撇號和 `…`。卡片和 Link 列完整顯示標籤；控制端的通知則把它交給 `restrictOwner`（`src/link/text.ts`：`restrictLabel` 的標籤字元集，字母、數字、空格、`.`、`_`、`-`，再加上分頁 session 名稱用的中點 `·`，截到 40），所以 `main · trial11` 在通知、卡片和 Link 列裡讀起來一樣，而 `Mei's Mac` 在那裡讀成 `Mei_s Mac`，CJK 的名稱則讀成底線（0.60.2：中點過去在通知裡讀成 `_`；標頭的 `restrictLabel` 不變）；沒有剩下名稱的單位，以及早於 0.59.1 的盒子，會送出套件（`rpiv`）。

同樣的文字出現在通知（`Straw Link: <box> asks a question (<unit>)`）、Link 按鈕的列、禪的卡片，以及 30 分鐘和過大的通知裡。在禪裡，快照一帶有這張卡片，它就是整個頁面（標題 `<box label> asks you`，接著是那句話、問題、送出、取消和晚點再說），不必點一下（老闆剛回答完一張卡片之後的 3 秒停頓，是給在場呼吸的老闆用的：在沒有顯示的頁面上，等待中的問題會立刻結束停頓，畫出卡片並由頁面提醒；在顯示中的頁面上，停頓會保留）。問題到來時已經開著的頁面，會從伺服器推送的快照畫出卡片，不必重新載入。

等待中、但不是螢幕上那張卡片的轉發問題，會在頁面的 console 說一次原因（`[sb] a question from <box> waits and is not on the Zen page: <reason>`）。

在標準和極客檢視裡，它是標頭 Link 按鈕裡的一列，以及地圖上盒子的基地（`<box> · <short id>`，隊友卡片）寫著 `1 question waits for you: answer it here`：那個按鈕，以及點等待中的卡片的一列，會就地開啟同一個問題面板（`gui/allyasks.ts`，`gui/linkdialogs.ts` 的共用面板，答案路徑和 Link 列、禪（`gui/asks.ts`）相同），一次回答就讓這張卡片在每個地方都關閉。

面板開著時，角落的地圖總覽會讓開（面板的送出答案和取消那一列位在視窗底部，也就是總覽所在的位置；`style.css`、`body:has(.ally-asks …) .minimap`），面板關閉後再回來。屬於盒子兩個團隊的控制端只會被告知一次：盒子對每個裝置只送一個 `dialog-open`（被告知的那個團隊，只要該團隊還列著這個裝置就保留，否則選一個裝置在線的團隊），控制端對每個裝置和對話框 id 只保留一張卡片。

轉發成功過去不會在任何地方留下一行；現在盒子的 `server.log` 在啟動時有 `dialog-forwarder`（`started` 或 `skipped`）、`dialog-controllers`（數量和已知者，在第一次查看以及兩者任一改變時）、每個問題各有 `dialog-seen`、`dialog-sent`（每位控制端一筆，已排進 outbox，尚未遞送）和 `dialog-ended`，以及一輪超過一分鐘沒完成時的 `dialog-pass-stuck`（它卡在 `read`、`dispatcher`、`notice` 或 `post`；會放開它，下一次查看開一輪新的；它沒來得及 post 的關閉會保留，由下一輪 post，最多試五次，卡片在控制端過期之後就完全不 post；最多只有一輪被放開的仍未完成，所以一個永不返回的呼叫只多出一輪待處理的，第二個卡住的一輪會留著繼續跑，並留下一行 `dialog-pass-hung`），而控制端的 `link.log` 在有一則到達時有 `dialog-in`；沒有任何一行含問題的隻字片語（[這些行](unattended-device.zh-TW.md#6-被拒絕時看起來像什麼)）。

</details>

#### 裝置之間的等待

**已通知，還沒人認領。** `told` 只表示通知了主 agent，`taken` 才表示有人認領。
停在 `told` 滿 24 小時，發起者和收到通知的主 agent 各會收到一次提醒，重啟後也不重複提醒。
提醒不會把工作再派一次，也不會另開卡片。

**輪替後。** `b:` 代號指的是特定工作階段，不能拿顯示名稱來配對。
路由器依照交接紀錄，在原工作區找出唯一仍在線的接手主 agent，重新核對原團隊的成員資格；如果是控制端開的主 agent，還會核對控制端的權限。
收件時查不到代號，或無法確認交接紀錄時，路由器會保留原案，下次巡查再核對，不會轉交同名的主 agent 或值守。
如果先前已通知的主 agent 離開時沒有交接，連續兩次巡查都找不到它，路由器就會轉交值守；沒有值守才列入老闆的清單。

**送出後逾時。** 連線持有者過了 60 秒還沒回覆，請求仍可能已經送達。
請勿重送，先用 `board_read {only:"waits"}` 查詢，再跟隊友確認。
`link/uncertain/` 裡的標記會阻止同一個工作階段重複送出相同的回覆、附註、撤回請求或給值守的訊息，重啟後也有效。
標記只記操作和時間，不存訊息內容；錯誤訊息會列出檔名開頭，方便人工核對。
如果伺服器在傳送排隊中的回覆或附註時重啟，它會通知發送者無法確認是否送達，不會重送那一段。

**無人看守裝置的值守。** 老闆確認後，一個本機主 agent 用 `boss_duty {duty:"standing", boxes:true, reason}` 接手無人看守的裝置。
職務會隨交接和輪替移轉，重新載入也不會解除。用 `boxes:false` 卸任。
這個職務與指揮中心、專案統籌各自獨立。

**派一張票。** 值守主 agent 在票所屬的專案呼叫 `pool {action:"post", device, to, ticket, check}`。
sb 先核對目的地，再問其他無人看守的裝置誰持有這張票，確認後才透過 pi-team-work 領票。
只要有裝置回報持有人，就不領票。
`what` 和 `brief` 預設取自票的內容，值守主 agent 也可以自行填寫。簡報會告訴接手者不用再領票。
如果 sb 回報「已領票，未送出」，再呼叫一次就會送出同一份工作，不會再向追蹤系統領票。
如果裝置拒收，再呼叫一次會送出退回項目的文字，並撤下舊項目。若丟棄項目，來源系統的票仍是 In Progress。
如果領票請求沒有回應，再呼叫一次。sb 會重讀票，只有專案紀錄確認已領票才會送出，不會請追蹤系統領第二次。
如果值守主 agent 離線時還有已領未送的票，下一位值守主 agent 可以重試。24 小時後仍無人接任，就把票號通知塔台。

**替主 agent 換模型。** 用 `pool {action:"post", device, to:"new", replaces:"<main>", model, what, brief, check}`，模型從該裝置的 `workers.models` 選。
負責裝置的主 agent 不能替值守中的主 agent 換模型。
指定的主 agent 會做完當前回合，再用原名交接。
若接班者啟動失敗或沒有確認收到交接，sb 每隔五分鐘再試一次，最多再試兩次。不會因為沒收到回執就另開第二個接班者。
三次都失敗時，值守主 agent 會收到一次拒絕通知。如果接班者還沒做任何事，sb 就關掉它，讓原主 agent 繼續。如果接班者已經開始工作，就由它繼續，原主 agent 退下。
交接會移轉支援移轉的監控和迴圈。有不能移轉的項目時，裝置會等值守主 agent 收到通知才切換。交接會說明哪些看守要重設、哪些迴圈和監控不要重開。
交接後的主 agent 不再接新工作，即使是自己呼叫 `boss_handover` 也一樣。只要它的看守還在，就會把收到的訊息逐行轉給接班者。
接班者先接手待辦清單、等待、派工、領票和車廂，再接下這次派工。
`board_read {only:"boxes"}` 會顯示正在用的模型，以及什麼還擋著切換，例如正輪到它使用某個名額、有對話框開著，或子 agent 還在跑。

**讓一台裝置停接新工作。** 維護之前，由委派裝置上的值守主 agent 呼叫 `pool {action:"drain", device, until:"2h"}`。
可以給一段時間或 ISO 截止時間，最遠不超過四小時。
裝置收到請求後就不再接工作，已經開始的工作照常做完。
用 `board_read {only:"boxes"}` 確認裝置已收到請求，並查看期限和工作數量。
工作數量包括連結工作、證據查詢，以及用 `pool run` 登記的指令稿，例如遠端驗證和分片執行的 CI。
主 agent 仍可以排隊取得名額，把已接的派工、已領的票或進行中的待辦做完。新工作要等，控制端隊伍上的派工也一樣。單純佔著排隊位置不妨礙裝置回報 `empty`。
塔台路由和新的證據查詢會收到拒絕，並附上期限。
回覆、等待結束或隊友的訊息仍能喚醒主 agent。
請等一份新的 `empty` 回報。執行中的塔台任務算工作；閒置主 agent 未完成的待辦不算。表頭會另外列出有未完成待辦的閒置主 agent 數量。
如果裝置重新開機，sb 會等停接期結束才救回還有工作的主 agent。停接期間不計入它們的派工、本機工作池項目或領票期限。
如果回報說「未完成的工作需要手動救回」，值守主 agent 可以用 `boss_close_wrapped {device, main:"<handle>"}` 清掉這項警告。關掉已離線主 agent 的回報，不等於完成它的工作。
即使控制端睡眠，或任一端伺服器重啟，停接期也會照常到期。
再呼叫一次可以改期限，用 `until:"now"` 可以提早結束。

**值守主 agent 不在時。** 如果控制端五分鐘沒聯絡、值守職務空缺五分鐘，或已確認送達的回報三十分鐘沒收到回覆，裝置可以每分鐘請一個有空的主 agent 接下一張 Todo 的票。主 agent 在等回覆時也能接票。裝置會先檢查 `tower-mode`；暫停或凍結時仍不領票。
值守主 agent 可以用 `pool {action:"rule", device, text}` 縮小選票範圍（最多 1,024 位元組）。`board_read {only:"boxes"}` 會顯示裝置有沒有確認收到規則。喚醒訊息會把規則的日期和文字交給主 agent。如果找不到票，裝置改為每三十分鐘問一個主 agent，能換人就換人。睡眠中的控制端短暫出聲不會重設等待時間；它必須持續保持聯絡五分鐘。
裝置會把確認領到的票回報給控制端和其他無人看守的裝置。每台裝置都必須以 `dispatch` 信任其他裝置。缺少信任設定或 `tower-mode` 檢查失敗時，就不再自動領票，並向值守主 agent 說明原因。請保留 `ttt claim` 的輸出：沒有綁定工作儲存區時，丟掉輸出可能會看不出領票已成功。兩台裝置領到同一張票時，較早領票的那台保有它；時間相同時以裝置 id 判定。另一個主 agent 停下，不到追蹤系統釋出票。

**無人看守裝置送來的問題。**
名冊上標為無人看守的成員送來問題、通知、等待或核准請求，且未指定由誰負責時，用下列規則取代平常的工作區路由和期限。
值守主 agent 用 `board_read {only:"boxes"}` 查看，來自工作區 `w3` 的訊息會加上 `wait:"L12@w3"`。
用 `call_tower` 的 `linkWait` 回覆時，填清單上原樣顯示的 id；回覆會從收到問題的工作區送出。
只有老闆能做的決定，就在這邊問老闆，再引用他的原話回覆。
拒絕核准時用 `declined`。舊版裝置看到 `done` 就視為核准，不看訊息怎麼寫。
通知一天後失效，不算進提醒或卡片。
沒有人擔任這個職務時，由收件工作區的值守主 agent 接到問題。如果沒人能接，就保留給下一位接任者。
累計兩小時的清醒時間後，值守主 agent 會收到提醒；若職務也空缺了這麼久，老闆會收到一張職務空缺卡。
累計四小時的清醒時間仍沒人回答，老闆會收到一則關於值守的提醒，不會附上裝置送來的任何訊息。
確認收到那則提醒不算回答任何問題。

在無人看守的電腦上，只要本機政策指定的控制端裝置有 `dispatch` 權限，主 agent 就向它回報。
火車、子 agent 和為其他裝置開的主 agent 仍走原本的路由。
卡住的主 agent 呼叫 `call_tower {why:"blocked", message:"what I need, from whom, by when"}`。指定該控制端的 `standing` 問題或 `waitsOn` 也走同一條路。
兩端都支援 `report.v1` 時，伺服器直接送出問題，不必啟動塔台。需要做決定時加上 `boss`。受委派者的回答不能授予只有老闆才能給的權限。
把回傳的連結（例如 `wait:123456abcdef`）填到待辦的 `waitsOn`，然後繼續其他工作。收到送達回執，問題仍然開著。收到答案時，即使主 agent 已掛起，也會喚醒它。
下個回合，sb 會請 pi-todo-ledger 只清掉那條連結。如果待辦帳本認不出它，就自行清掉，其他連結和期限照留。
新的等待若點名某人或填了未知的連結，`until` 必須在接下來 24 小時內。只填 `until` 也是如此。匯入時保留原有的等待。
舊版控制端收到的是值守提問，不會回傳 `wait:` 連結；請替待辦設定期限。

在等隊友裝置的主 agent（合併、審查、憑證、只有那邊的人能做的登入）以 `call_tower` `why: blocked` 加上 `waitsOn {device, owner?, what}` 說出來。從 0.135.0 起，sb server 用程式送出它（[規格](specs/2026-12-02-tower-direct.md)，`src/server/towerdirect.ts`）：主 agent 的原話照原樣送到裝置，附上等待、發起者的請求，並以訊息 id 的摘要記下這個等待，發起者會聽到它送到哪裡；`waits-cancel=yes` 的呼叫以 milestone 記進日誌，不喚醒任何東西。只有在裝置解析不到、沒有連結持有者在跑，或送出失敗時，run 才會收到這個呼叫，事件上附著 sb 的說明。送出失敗的等待也會留在 `tower/<ws>/waitunsent.json`，一天之內每分鐘再試一次；發起者會聽到它還沒送出，之後也會聽到它送出了或放棄了。不論由誰送，都只送一次：對方裝置收下之後就不再送，即使帳本記不下來也一樣（發起者會聽到這件事）。主 agent 離線時，sb 暫停重試，期限不延長。交接後，等待跟著接手者走。如果主 agent 提出等待時還有未完成的待辦，sb 連續兩次查到同一個主 agent 的待辦都已完成，就不再送。接手者還沒匯入待辦時，空白清單不算。主 agent 可以撤回等待。塔台用 `tower_reply` 回覆主 agent 時，只有用 `event` 指明這筆等待才會停止重試，所以單純回報連線中斷不會取消等待。server 以該工作區自己的塔台身分送出，不論塔台的窗格開著、已收起，或正有 run 在跑（0.188.3；在這之前，塔台休息中的盒子什麼都送不出去）。那個 run 用 `tower_send` `waitsOn: {event}` 轉送這個事件，`event` 填第一行 `[event id: …]` 裡的值：程式從事件取出裝置、owner、what 與發起者，綁定發起者的請求，並把等待記在工作區的帳本（`tower/<ws>/linkwaits.json`），所以沒有模型要重打一次，也沒有 `tower_done` 能關掉它（這樣的事件既未轉送也未回答時，run 的 `tower_done` 會被拒絕，除非 sb 還留著它準備重試、發起者已經離線或在同一個 run 裡撤回了它，或帳本已經記著它）。在裝置那端，等待交給等待路由器，絕不交給隊友 run；那邊沒有 server 跑的塔台時，它就是一則找不到塔台的塔台訊息（喚醒、開啟，或告知老闆），或交給常駐塔台。路由器通知寄件者點名的主 agent，否則通知工作區的值守主 agent（種類 `standing`，對接隊友無人塔台的那一方），絕不通知每位主 agent，也不通知塔台；只有在沒有可通知的主 agent，或被通知的主 agent 已離開兩輪掃描時（這時先找值守主 agent），才在老闆的清單上放一張卡片。被通知的主 agent 持有這個等待，不論多久都不會變成卡片；決定不在它手上時，它自己用 `call_tower why=blocked` 問老闆。卡片寫出裝置在等什麼、引用一段它的訊息並標明是隊友原話、被通知的是誰，以及按完成和婉拒各會回傳什麼。每一步都回報給寄件者，其發起者會收到一行程式寫的訊息（`kind=link_wait_state`），裡面沒有那台裝置的任何文字；那邊由誰負責，在 `board_read` 裡看。只有 `taken` 與等待的結束（對其 ask 的回覆，或沒有回覆時的結案狀態）會喚醒發起者；送到哪裡、`told` 與 `carded` 都是它下一輪才讀的備註（pi-intercom 的 `noWake`），因為送往別台裝置的一筆等待，過去要花發起者三、四個回合（老闆 2026-12-06）。

<details>
<summary>細節</summary>

**線路。** 等待放在加密的 `tower` 明文的第六欄（id、state、owner、what、發起者的 handle），只寫給 `caps` 列出 `tower.wait` 的裝置。對較舊的 build，它以一般 `tower` 送出，第一行是 `[waits on you: <what>]`，那台裝置的隊友 run 可以用 `ally_escalate` 接住，寄件者的帳本則標成 `sent-plain`。relay 看不出差別。通知可以帶第七部分（0.93.0）：它所註記的那個等待的 id，也就是收件端當初送出的等待，只寫給 `caps` 列出 `tower.note` 的裝置；對其他裝置則不帶，當成給值守主 agent 的通知。反過來，發起人或經確認的接班人可以用 `note` 補註給接手的人，也可以撤回等待。只有對方列出 `tower.note-holder`，發起人的補註才會送出，並帶上第八部分 `holder`。對方的版本較舊時，請用 `waitsOn` 另開一筆等待。若狀態是 `held` 或 `carded`，請等人接手，或另開一筆等待。補註送達時若接手的人已離開，改由工作區塔台接收。找不到對應的未結等待時，接收端會捨棄補註並記下原因。

**喚醒。** 被告知等待的主 agent 會從它塔台的身分收到一行 `kind=link_wait wait=L<n> remote=<label> device=<short>`，裡面沒有隊友的文字：它在 `board_read` 的 `waits` 區塊讀這個等待（兩個方向，範圍跟看板一樣；從 0.132.0 起喚醒訊息寫明那一個呼叫 `board_read {only:"waits", wait:"L<n>"}`，只回傳那一個等待及其全文，清單則只顯示前 2,048 字元；指定 `device` 時只列出與該裝置之間的雙向等待，不列本機分頁、塔台及審查討論串），並以這台電腦的主 agent 身分用 `call_tower` `linkWait {id, state}` 回答：sb server 的 session 列表裡沒有的 session、窗格的 `sb_role` token 不是 `main` 的，或窗格沒有工作區的，都會被拒絕，拒絕會寫明是哪一條並附上事實（server 以 `link-wait-act-refused` 記下是哪一條；0.132.0）。`taken` 認領它；`note` 把主 agent 的 `message` 當作這個等待討論串裡的一則註記送給裝置，等待維持原狀（等待或提問的喚醒會這樣說）；`done` 或 `declined` 把主 agent 的 `message` 當作對請求的回答送給裝置，並關閉等待。在那邊等待的主 agent，做完進行中的回合後才會收到：隊友的話從不插進已經開始的回合。回答的主 agent 自己的塔台把這次呼叫記進記事簿，不為它啟動執行（`why` 只在 `escalated` 時算數，那是要問老闆）。通知或回覆類的等待不會送回任何內容，所以附上訊息會被拒絕，等待也維持未結：請用 `standing {device}` 送出訊息，再以空訊息關閉等待，空訊息同樣不會送給塔台。一台裝置最多有 3 張未結的 link 卡片；第四張併入第三張。在 link 卡片上按下按鈕，會用程式寫的話告訴裝置（「declined by the boss on <label>」）。被按下或路由器以外的東西關掉的 link 卡片，會在下一輪掃描再次提出：等待仍未結；自動模式結束時不關任何卡片。發起者連續兩輪掃描都不在時，它的等待取消；超過 7 天的等待在兩端都過期。回覆本機提問不占名額，即使提問者已經離開也一樣。不論哪一方發起，每筆未結等待最多有三則未結註記不占名額。超出的註記、已結等待的註記、新的請求和無關的通知都計入兩項上限。每台發送裝置在每個工作區有 25 個名額。額滿時，下一筆等待留在收件匣；支援 `tower.held` 的發起端會收到一次 `held · full (25 open from you)`，不會被喚醒。`taken` 或 `told` 的等待連續 24 小時沒變更狀態就讓出名額，但仍列在看板上；還沒有人接手的 `open` 等待繼續占用名額。同一台裝置在這個工作區最多有 100 筆未結等待，已讓出名額的也算。達到這個上限時，回執會顯示 `held · full (100 open from you)`；下一筆留在收件匣，直到有一筆結束。發起者若只要撤回 L1384，可用 `call_tower` 搭配 `why: milestone` 和 `waitsOn {device, cancel: true, wait: "L1384"}`（也可填傳輸用的 id）；省略 `wait` 才會撤回自己送往該裝置的所有未結等待。工作區塔台送不出狀態回執時，伺服器會記下 `link-wait-ack-queued`，每分鐘從磁碟讀回，以原塔台和團隊重送。塔台離線時，主 agent 的回覆或註記會先存到磁碟，等原塔台能送出時再經原團隊重送。每個工作區另存最多 128 筆待送回覆，同一隊友的回覆依序送出，不和狀態回執混在一起。回覆確定送不到，或過了七天仍未送出時，伺服器會通知回答的主 agent 或它的接任者，並寫明隊友名稱及等待編號。兩者都聯絡不到時，這筆紀錄會列在老闆的清單上。後續給同一隊友的回覆仍可送出。結案回報按等待編號交給當初的發起者或已接手的主 agent，不按遠端填的負責人轉交；本機主 agent 可按等待編號讀取回報。找不到相符的等待或聯絡不到發起者時，回報交給值守主 agent，沒有人值守時就以通知交給工作區塔台。每筆等待只保留最新狀態回執，每個工作區最多存 128 筆。超額時先移除最早的進度回執，即使那是剛收到的一筆。只有全部都是結案回執時，才移除最早的一筆結案回執。因額滿或過期移除時都會留下紀錄。帳本每次收件時保留每台裝置最近 25 筆已結紀錄，每則訊息最多保存 2,048 字元。

**沒有主 agent 被通知時。** 落到老闆清單上的等待不會通知任何主 agent，而無人值守的盒子上沒有人看那份清單（2026-12-05 實況：四個等待在那裡放了兩小時，發起者看到的卻是「told」）。四條規則處理這件事（`src/server/waitreach.ts`）。發起時，對無人值守裝置、沒寫 owner 的 `waitsOn` 一律照常送出、從不拒絕，因為盒子的 `unit-status` 只列出它的隊友 run 為這台電腦開的主 agent，活著的值守主 agent 可能不在其中。最近的這份清單列出了帶種類的主 agent、卻沒有一個是 `standing` 時，呼叫結果附上一則警告，列出那些主 agent（名稱、種類、狀態），並要求填 `owner`；狀態不存在、過期、是空的或不帶種類時，警告則說 sb 無法判斷。有人值守的裝置和較舊的 session 不檢查。盒子以線路狀態 `carded` 加上卡片 id（`W<n>`）回報卡片，對象是 `caps` 列出 `tower.carded` 的 build；對其他 build 仍回 `told`，字句相同。發起者把 `carded`，或較舊盒子以卡片字句寫成的 `told`，讀成「在 <裝置> 的老闆清單上（卡片 W<n>），沒有主 agent 被通知」。送出的等待在最後一次狀態變更後 15 分鐘仍是 open、told 或 carded 而沒人接手時，發起者會收到一行程式寫的訊息：狀態、多久、哪台裝置，以及從那台裝置最近的狀態讀到的被通知主 agent 的狀態與種類（否則是它各主 agent 的狀態），絕不寫出對方寫的名字；帳本留著這個標記（`nudged`），server 重啟後不會再說一次。在無人值守的盒子那端（有人值守的電腦把卡片留給它的老闆），owner 點名的主 agent 或活著的值守主 agent 出現時，掃描把未結的卡片等待交給它並關掉卡片；喚醒失敗就留在卡片上。

**隊友 run 的上報。** 寄件者的訊息在等這裡的某人、點名本機的主 agent、說沒有本機主 agent 負責這項工作，或回報一件牽涉這裡工作的事故時，隊友 run 呼叫 `ally_escalate {what, owner?, kind?}`。它在任何等級都免費，跟 `tower_done` 一樣，從訊息開出同一種等待（訊息帶著唯一的請求時一併帶上），照上面的方式經過路由器；每次 run 最多 5 項，每項一次。訊息不期待回答（沒有請求、不期待回覆），開頭也不是 `[waits on you: …]` 時，不論 run 給的是哪一種（事故也一樣）都是一則通知：伺服器把它當資訊告訴被點名的或值守的主 agent，不放卡片、不回傳任何東西，一天後丟掉。run 的 brief 列出這裡的主 agent（名稱、種類、看板 id），讓它能對上名字。

**值守主 agent 的提問與通知。** 隊友裝置的塔台或主 agent 也能直接聯絡這台電腦的值守主 agent，不經隊友 run：塔台 run 送出 `tower_send {device, message, standing: "question" | "notice"}`（提問會像 `for` 一樣綁定發問的主 agent；隊友 run 只能送通知），主 agent 送出 `call_tower {why, message, standing: {device}}`，`why: blocked` 是提問、`milestone` 是通知，由 sb server 自己以工作區塔台的身分送出，絕不經過塔台。它搭在等待欄位上並帶著 `kind`，只送給 `caps` 列有 `tower.standing` 的裝置；較舊的裝置收到的是一般的 `tower`，由它的隊友 run 讀。在那一端，路由器用一行程式寫的訊息通知值守主 agent（沒有值守時，提問會放上老闆的清單，通知只留在 `board_read`），文字留在 `board_read` 裡。提問像等待一樣用 `linkWait` 回答，回答會送到發問的主 agent；通知不回傳任何東西，也絕不變成卡片。送件的一方在送出時就會被告知（`call_tower` 與 `tower_send` 的 `standing` 說明，2026-11-26，[值守規格](specs/2026-11-26-standing-prompt.md)）：關於它手上某個等待的通知，要放進那個等待的討論串（主 agent 用 `linkWait` 的 `note`，隊友 run 用 `inReplyTo`）；主 agent 對握有其等待的裝置送出 `standing` 通知時，結果也會列出那些等待。註記會送到這裡那個等待的發起者，只要它還是活著的主 agent，不論那個等待指名了誰；只有沒指名任何等待、或發起者已經不在的通知才送到值守主 agent，由它轉給負責那件工作的主 agent（依討論串，或看板上的負責人）、關掉它，並告訴送件者下次改用 `linkWait` 的 `note`（現場 2026-11-26：一台 box 把這台 Mac 的 `urgent 1124` 所提九個問題的每一步，都當成新的值守通知送來，結果每一則都送到值守主 agent）。註記所屬等待的工作區裡，發起者和值守主 agent 都不在時，註記改送訊息抵達的那個工作區的值守主 agent，如同沒指名等待的註記；那裡也沒有，就以通知送給等待所屬工作區的塔台，引用時標明是隊友的話，之後關閉（T5R-F002；伺服器沒有代管那個塔台時，改送訊息抵達的那個工作區的塔台；兩個都沒有就留著等下一輪掃描）。

**老闆的代理人。** 一台裝置可以指定一部隊友裝置，由那邊的主 agent 替老闆決定這台裝置本來要放上老闆清單的卡片（老闆，2026-11-21：「代理人什麼都能核准，除非他覺得應該問我」）。有人看守的裝置寫在 config.json 的 `link.delegate {device, owner?}`，無人看守的裝置寫在政策檔的 `delegate`，那裡不採用 config.json 的設定；`/boss link status` 會顯示它。設定之後，塔台 run 要給老闆的卡片，以及路由器替隊友等待開的卡片，會先以 `approval` 類的等待送到那部裝置，帶著整張卡片，交給 `owner` 指名的主 agent，沒有指名就交給它的值守主 agent；這段期間兩邊老闆的清單都不會出現卡片。那位主 agent 在 `board_read` 讀這張卡片。它什麼都能核准，用 `linkWait {id, state: "done"}` 加上自己的話回覆；它認為該由老闆決定的，用 `why: blocked` 加 `state: "escalated"`（或 `declined`）交回老闆。核准會以 server 通知送到塔台、以一行訊息送到發起者，兩者都把代理人的話標成代理人的話，絕不當成老闆的按鍵或訊息。發起者收到全文；塔台的通知帶前 2,000 個字元，並寫明用哪個 `board_read` 讀其餘內容，一天內有效。`caps` 沒有列出 `approval.whole` 的裝置會把核准截到 300 個字元，所以對這種裝置，`linkWait` 會拒絕更長的核准、說明原因，並讓等待維持未結。交回、婉拒、那邊沒有主 agent、10 分鐘內沒有主 agent 接手，或 7 天沒有回覆，卡片都會照原樣放上老闆的清單，並在 `happened` 寫明原因。代理人裝置不是這個工作區團隊的隊友、在這裡低於 `dispatch`（它回覆時會再檢查一次）、沒有列出 `tower.approval`（版本較舊，或兩小時沒有消息），或正是發出這個等待的裝置時，卡片會直接交給老闆。秘密卡、標了 `bossOnly` 的卡、列車、整合員或發布者發起的卡，以及重述的卡，一律不交給代理人。設計記錄：[`docs/specs/2026-11-21-box-mac-waits.md`](specs/2026-11-21-box-mac-waits.md) §15。

**在隊友卡片上。** 在這台電腦有未結等待的盒子主 agent，會在它那一列、派工者旁邊顯示「等候本機 · L3」，`/boss link units` 也一樣。

</details>

#### 盒子回報什麼

裝置每分鐘以及有變動時，會對每位 `dispatch` 控制端送出一則 `unit-status`（ephemeral）：每個塔台單位的狀態、hub 看到在該單位工作區裡執行的 monitor，以及它的最後一份報告（最後一則 `tower_done` 備註和最後一則送給該控制端的 `tower_send` 文字，兩者中較晚的，4 KB）；控制端在記憶體裡為每個裝置保留最新的一份，把它顯示成裝置的隊友基地卡片（見下），重新啟動就消失。

<details>
<summary>細節</summary>

**卡片**（標準和極客檢視，`gui/allyunits.ts`）列出盒子回報的單位，而不列它自己的任何主 agent 或工作者（無人值守的盒子沒回報任何單位時，也就是較舊的盒子、只分享 presence 的團隊，以及這個伺服器重新啟動後的那一分鐘，會有一行說有幾個單位在線、不列出任何名稱；隊友自己的電腦，名冊標為有人看管、從不回報單位，則照舊列出它的主 agent 和工作者及其狀態）：每個單位有一個狀態詞（待命、本次執行中、當掉、待信任、當掉後暫停；頁面不認得的就照原樣顯示；塔台單位在服務的 `running` 或 `waking` 狀態時，也就是它的一次短執行持續期間，這個詞寫「本次執行中」，詞的提示文字說塔台會為每則訊息喚醒一次執行、執行之間待命，一般單位的 `working` 仍然讀作「執行中」），卡片的副標題寫出盒子名稱以及它在不在，而不是它的塔台狀態加上「updated 40s ago」（頁面的時鐘會讓它保持最新），monitor 放在同一行（數量，接著是指令），最後一份報告折成它的第一行，點一下以 Markdown 開啟（它不解析 HTML；Markdown 在這個摺疊第一次打開時才建立）。

單位在有它的 `run-crashed` 通知、且通知不到 30 分鐘、單位沒在執行、而且頁面在通知之後沒看過它在執行時，讀作*當掉*（頁面記著每個單位最後一次被看到在執行的時間，所以老闆重新執行過、又回到待命的單位，不會再被說成當掉；剛載入的頁面則只有那 30 分鐘），通知的文字放在它自己的摺疊裡（*發生什麼事*），並附上它的年齡；更舊的當掉就留給 Link 通知。

`trust-unanswered` 通知遵循同樣的規則，但用琥珀色讀作*待信任*，摺疊是*為什麼停了*，內容是通知的文字，外加一行說要把專案加進盒子的 `trust.json`：盒子需要的是一項設定，不是修復。盒子回報為 `held`（反覆當掉後暫停）的單位，用當掉的顏色讀作*當掉後暫停*，最近有通知時帶有當掉的摺疊；`closing` 就用文字說出來。靜默三分鐘的裝置保留它最後的單位，在標準檢視裡調暗，帶有「最近沒有狀態」的標籤和它最後一次發話的年齡；三十分鐘後它們就消失，摘要行回來。

在手機上每個摺疊是 44 px 的一列。**每個裝置一張卡片**：屬於好幾個團隊的裝置（`acme-app` 和 `agent-tower-team` 裡的盒子 `box-01`）只有一張卡片，不論有幾個團隊列著它，標題底下有一行安靜的字寫出它們（`Teams: acme-app, agent-tower-team`，「團隊：…」；皇冠這時只寫*隊友*，只屬於一個團隊的裝置保留 `<team> · teammate`，沒有那一行）。

卡片屬於裝置，所以它的狀態只有一個：有任何一個團隊聽得到它就是在線；卡片上在線基地之中最緊急的塔台狀態（有等待中的問題，其次是工作）；卡片自己的團隊和沒有工作區的團隊都不在線、但仍聽得到裝置時，卡片寫 `unknown` 而且沒有分頁，所以聽不到裝置的團隊永遠不會把它過時的狀態、或別的工作區的分頁放到卡片上；不會移動的標籤（依 id 取第一個團隊的）；以及卡片所屬每個團隊的單位：盒子對每個團隊只回報那個團隊專案的單位，所以卡片列的是聯集，每個單位名稱取它最新的一列（該列的時間和過時旗標），依卡片的團隊順序排列（顯示不出該裝置任何工作區、也不符合該裝置任何工作區的團隊，它的單位放到該裝置的第一張卡片）；在卡片的各團隊裡告知的當掉通知，最新的只算一次；頁面對單位最後一次執行時間的記憶屬於裝置，不屬於團隊（`gui/linkmodel.ts` 的 `mergeAllies`、`unitsFor`，由 `fillAlly` 繪製）。

卡片的團隊是 presence 列出它的工作區的那些團隊，加上每個顯示不出該裝置任何工作區的團隊（presence 是依團隊專案的，所以另一個團隊的工作區不屬於這張卡片，而當掉通知只會送到它所來自的團隊的卡片）；裝置的各個工作區各有一張卡片。

屬於團隊範圍的東西，在它自己的話裡保留它的團隊：卡片上轉發問題的那一列寫出它所來自的團隊（`… in team <name> asks a question`），並照舊在那裡回答，而且在有該團隊的卡片時，會放在那張卡片上；在 Link 面板裡，角色、移除、輪替和邀請這些動作仍然在團隊自己的卡片裡按團隊進行，裝置的信任則照舊按裝置設定。線路上和持有者裡都沒有改變，也沒有權限檢查：合併只是頁面對 `summary().allies` 的呈現，而忽略隊友回報的禪沒有動。

展示頁的 `?ally=` 場景接受逗號清單（`ask`、`report` 和各場景皆然：`?ally=ask,teams`），並新增 `teams`（`?ally=crashed,teams`、`?ally=units,teams`、`?ally=mate,teams`）：展示團隊的每個裝置同時也在 `agent-tower-team` 裡，它回報的是另一組單位。團隊自己的 unit-status 只列在該團隊專案之內的工作區的單位，團隊只分享 presence 時則一個也不列。**遠端停止，控制端這一側**（todo #100 task 4，[規格](specs/2026-11-07-link-remote-stop.md)第 6 節）。

盒子送來 `mains` 時（它新鮮的 `caps` 帶有 `unit-stop` 的盒子），卡片上每個單位的摺疊會多出**主 agent（n）**：每個主 agent 一列，有它的名稱、盒子有指名時的種類詞（*協調者*、*整合員*、*值守*或*火車*，用字與本機頁面相同，每個主題都一樣）、狀態詞、由另一位控制端派出的主 agent 則有派出者的標籤，以及一個**停止**按鈕（在手機上各方向 44 px）。

按鈕會開啟頁面自己的面板（`gui/quit.ts` 的 `choose`），有取消、**停止**（`quit`：主 agent 閒置時離開）和**中斷並停止**（`interrupt`：先中止進行中的輪次）；取消排第一並且有焦點，所以按 Enter 不會做出任何選擇，而中斷並停止畫得比較重（實心填色和 2 px 的邊框，不只靠顏色），因為它會中止進行中的工作。點擊會 post `link/unit-stop {team, device, handle, mode, reason}`，也就是 `/boss link stop` 所 post 的同一條路由（已配對的手機可以用它：`link/unit-stop` 在 `REMOTE_LINK` 裡）；該列接著讀作*停止中…*而沒有按鈕，依據是盒子自己的 `stopping`，或是在盒子這麼說之前，這個頁面的請求，維持 120 秒。

盒子的 caps 沒有 `unit-stop`、狀態過時，或主 agent 已在停止中的，都不顯示按鈕；由盒子決定，並以通知告知結果。隊友寫在一列上的一切（主 agent、單位、狀態、派出者的標籤）都以文字繪製。種類以 `unit-status` 裡主 agent 項目的選用第七欄 `kind` 傳過去（最多 16 位元組；窗格沒有指名種類的主 agent 就不送），盒子只寫給新鮮的 `caps` 在 `unit-status.mains` 之外還帶有 `unit-status.kind` 的控制端（[規格](specs/2026-11-09-agent-kinds.md#12-link-and-remote-devices)）；舊版的控制端照常拿到它讀得懂的六欄項目、不畫種類詞。選用的第八欄 `active` 是最後活動時間（Unix 紀元毫秒，無條件捨去到整分鐘），只傳給宣告支援 `unit-status.active` 的控制端；沒有種類時，第七欄留空。舊版盒子不提供活動時間。

清單仍然是控制端可以停止的主 agent，沒有變寬。盒子屬於兩個團隊時，由最新的一列決定，卡片和 pi 都一樣。`notice`（1 KB，以安靜訊息的形式保留，直到老闆在那個頁面上清掉，最多一天，最後 20 則）每個觸發只送一次：執行當掉、逾時或被結束（十分鐘沒人回答的信任問題，算是以這個原因當掉）、被設定檢查拒絕的執行、30 分鐘沒回答的問題、大到無法轉發的問題，以及沒能開啟的塔台。

盒子的 `link.log` 對收件匣裡保留的每則訊息有一行 `tower-in`（寄件者裝置、團隊、ask id、訊息 id），隊友 run 取走它時有一行 `tower-run`（執行 id），絕不含文字（[規格](specs/2026-11-05-link-shared-box.md)）。有人看管的電腦不送出其中任何一項：它沒有控制端。

**GUI 裡的團隊設定**（`gui/link.ts`、`gui/linkbar.ts`、`gui/linkmodel.ts`；持有者這一側是 `src/link/admin.ts`，經由 `runtime.ts` 的 `gui` 埠和 `control.ts` 的 `link/<name>` 路由到達）。設定頁的團隊區（路由 `settings/teams`，標頭的 Link 通知也會開啟它）涵蓋這些。尚未設定 Straw Link 的電腦只顯示一個按鈕，它會啟動選舉；之後建立第一個團隊或加入，就照上面的方式執行。頁面絕不持有金鑰、團隊密鑰或邀請密鑰：它詢問持有者，持有者回傳一個檢視（名冊，附上每個裝置的標籤、短 id、角色、有沒有人看管、最後的 presence 和信任層級；未結的邀請；進行中的加入；通知）。

在配對瀏覽器上，「團隊」會顯示名冊、信任等級和加入申請，不提供管理按鈕。
請在主機上審查加入申請。
轉送來的確認和對話框仍可在配對瀏覽器上回答。

- **建立**時要填入 relay 的 origin（預設 `link.relay`）、營運者的一次性團隊 token、標籤、專案資料夾，並選擇分享內容。
  「建立」和「加入」都從家目錄開始瀏覽，除非請求已指定資料夾。
  「位置」列出家目錄、可用的桌面和文件資料夾，還會從目前開啟的基地和窗格中列出最多十個工作資料夾。
  開啟家目錄下未隱藏的子資料夾，按「選取目前資料夾」或在清單中按 Enter，預填的資料夾也要這樣確認。
  家目錄本身不能當專案，改到別處瀏覽會清除原先的選擇。
  如果專案路徑有效，但選擇器無法瀏覽，請在 pi 裡輸入絕對路徑。
- **邀請**把邀請顯示成 QR（由持有者產生的文字畫出）和它的文字，附有 10 分鐘的倒數和取消。**邀請無人值守裝置**接受裝置 26 個字元的 id，並做出綁定在它身上的邀請。
- **加入**一開始是貼上欄位；只有瀏覽器有 `BarcodeDetector` 的地方才會出現相機按鈕（Windows 上的 Electron 沒有，而且相機權限由主機決定）。加入者可以先送出加入申請，念出畫面上的四個安全詞，再選取專案並按「使用這個資料夾」。邀請者在三組誘餌裡點選符合的那一組；點錯、取消或倒數結束，都會結束邀請。無人值守裝置改以按鈕核准，因為邀請裡的 id 取代了那些詞。
- **名冊**。兩個裝置共用的標籤，旁邊會顯示短 id。管理員可以移除裝置、變更角色和輪替金鑰（各問兩次）；任何人都可以離開（持有者拒絕唯一有人看管的管理員離開，除非頁面說 `force`，而它的按鈕只在第二次按下後才這樣做：沒有有人看管的管理員的團隊，不能移除裝置或輪替金鑰）。有兩個有人看管的裝置、而創辦者是唯一有人看管的管理員時，頁面會提議把另一個變成管理員。每個裝置的信任（`reply`、`forward`、`dispatch`）寫進 `config.json` 的 `link.trust`。
- **隊友的基地**（`net.link.allies`）依最新的 presence，畫在本機基地旁邊：裝置的標籤和短 id、團隊、塔台的狀態，以及每個分頁的狀態。它們不能開啟，也沒有任何東西連到它們。
- **通知**（標頭的 Link 按鈕，只在有通知時顯示）：等待中的加入請求、名冊不一致或分岔、relay 超過 2 分鐘無法連上、等待塔台的訊息、保留超過 10 分鐘的訊息，以及轉發來的確認。轉發來的確認在清單裡用允許或拒絕回答，工具的參數完整顯示，經由持有者的 `confirmRequests()` 和 `answerConfirm()`，帶著請求的摘要；在 pi 裡，同樣兩個按鈕是 `/boss link confirms`（清單，參數完整）和 `/boss link confirm <id> allow|deny`（見下面的**在 pi 裡**）。
- **在 pi 裡**（`src/bosslink.ts`；只接受老闆自己輸入的內容，所以塔台 run或隊友 run 都不能用，沒有任何工具能到達它們，而 `control.ts` 的 `BOSS_LINK_LOCAL` 不讓已配對裝置的輸入區輸入它們，如同對 `link decide`）。每一個都 post 頁面所 post 的路由，所以持有者保留它的檢查，並在它改變誰可以指揮這台電腦的地方詢問 `hereOnly`（`hereOnlyOpts()`）。

  這類畫面在等待時（確認、選擇、token 畫面、邀請畫面），pane 會持有伺服器的覆蓋標記（`src/heremark.ts`：畫面開啟前先開 `gui-lan-face`，`gui-lan-pending` 每秒更新它以對抗 5 秒的租約，畫面返回、拋出錯誤或被切斷時就放掉），所以已配對裝置的按鍵板、輸入區和收回動作只會把 Escape 送進 pane，和 `/boss gui lan` 覆蓋畫面一樣（只有[決策清單](#收集輪次)會接收老闆已配對手機的按鍵）；沒有它的話，`hereOnly` 只對頁面的轉送有效，對終端機無效，而按鍵板的 Enter 就會回答那個確認。

  伺服器無法標記的 pane（次要的 slot 以錯誤回答 `gui-lan-face`）會拒絕這個畫面，並且什麼也不問；沒有在執行的 GUI（`stopped`、`no server`）不接受任何已配對裝置的按鍵，所以不標記任何東西，畫面照舊開啟。同樣的標記也涵蓋 `link decide`、`gui rotate`、`gui unpair all` 和 `server stop|restart`。標記會帶著這是哪種畫面（`kind`：`lan`、`wait`、`sheet` 或 `ask`），拒絕訊息（409 `lan_overlay_open`，附 `screen`）會指名它，並說要到哪裡回答；較舊 session 的標記沒有種類，拿到一句對所有畫面都成立的話。`link confirms` 列出等待中的確認（短 id、誰、團隊、工具、年齡、完整的參數；超過八個字元的 id，在八個字元就會指到兩個請求時使用）；`link confirm <id> allow|deny` 帶著讀取並顯示時那份請求的摘要，post `link/confirm-answer {dialogId, digest, allow}`（允許會先帶著整個呼叫詢問 `hereOnly`；拒絕什麼都不問）。

  `link asks` 列出未結的轉發問題（選擇題的選項有編號，問卷則列出它的問題）；`link answer <id> <number | text>` 像頁面的 `remoteAnswer` 那樣組出答案（`{choice}`、`{answers}`，對 `--cancel` 是 `{cancel: true}`，只在問題接受時），並在一個顯示問題和答案的 `hereOnly` 確認之後，post `link/dialog-answer {device, dialogId, digest, answer}`；沒有文字時，它會在 pi 裡詢問，一次一個問題。

  `link invite cancel|show <hash>`（在 `hereOnly` 確認之後是 `invite-cancel`，`invite-text` 則在自己的畫面上）、`link join cancel`（`join-cancel`）和 `link leave <team> [--force]`（`leave {team, force}`，在 `hereOnly` 確認之後）補上頁面的其餘缺口；老闆輸入的 id、hash 或團隊，是完全一致的鍵，或 id 的開頭（四個字元以上），當它指到不只一個時（隊友可能選一個和另一個人 id 開頭相同的 id），什麼都不做，並完整列出候選者；`link status` 也列出未結的邀請、進行中的加入和它的四個詞，以及有多少確認和問題在等。

  `link invite <team> [unattended <device id>]`（`link/invite {team, forDevice}`，頁面的「邀請」與「邀請無人值守裝置」）、`link trust <device> reply|forward|dispatch`（`link/trust {device, level}`）、`link role <team> <device> admin|member`（`link/role {team, device, role}`）、`link remove <team> <device>`（`link/remove {team, device}`）與 `link rotate <team>`（`link/rotate {team}`）是頁面上的團隊操作，改成在 pi 裡輸入。每一個都先問一個 `hereOnly` 確認，寫明團隊、裝置（標籤加短 id）與效果，再 post 頁面 post 的那個內容，所以 holder 的每項檢查都照舊（`role`、`remove`、`rotate` 要是管理員，`invite` 要是有人值守的成員，最後一個有人值守的管理員，無人值守的裝置不會成為管理員），它的拒絕也照它說的顯示。

  裝置可以用標籤、短 id、id，或 id 的前四個字元以上來指：`role` 與 `remove` 在指定的團隊裡找，`trust` 在每個團隊的名冊裡找（同一部裝置在兩個團隊只算一部；有兩部符合時什麼都不做並列出它們；這台電腦會被拒絕，因為頁面只改其他裝置）。

  `remove` 會說明該裝置不能再在團隊裡讀或送、它的 id 被列入黑名單，以及團隊金鑰會為留下來的其他裝置更換（附數量）；`rotate` 說明金鑰會為其他每部裝置更換，且沒有人被移除；`trust` 寫出裝置目前的等級與要改成的等級，以及各等級讓訊息能做什麼，已經是那個等級就不 post；`role` 說明管理員能做什麼、成員不能做什麼。

  `invite` 像 `invite show` 一樣先要私密畫面（沒有 `ctx.ui.custom` 的畫面不建立邀請，因為文字沒辦法顯示；`custom` 存在卻什麼都不畫的畫面（如 pi 的 RPC 模式），剛建立的邀請會用 `link/invite-cancel` 取消，並告知 `noPrivate`），在問之前先檢查 `unattended` 後面的裝置 id 是 26 個字元，並把文字畫在和 `invite show` 同一個畫面上，絕不當成通知。名為 `show` 或 `cancel` 的團隊要用它的 id 來指，因為這兩個字是舊的用法。

  `link create <relay> <dir> [--share] [--label]` 和 `link join <invite | @file> [--project <dir>] [--share] [--label]` 在 pi 裡完成 `link_request create|join` 只預先填好的部分：`hereOnly` 確認寫出 relay、資料夾，以及（加入時）邀請所指名的團隊；接著 `join` post `link/join-start` 和 `link/join-project`（資料夾預設是 session 自己的，確認也這樣說），並印出讓邀請者挑選的四個安全詞。這裡有兩樣東西是密鑰。

  relay 的 token 在遮罩畫面上輸入（`src/secretscreen.ts`：圓點、用 pi-tui 自己的 `Input` 編輯、值只透過 promise 回傳），因為 pi 的 `ctx.ui.input` 會把輸入的內容明文畫出；它進入 `link/create` 的本文，不去別處（沒有通知、沒有對話框、沒有 session 條目、沒有 `link_request` 參數），而伺服器若在拒絕時回顯它，會被清除。邀請文字（`invite show`）畫在自己的畫面上，直到 Enter 或 Esc，絕不作為通知或工具結果；沒有 `ctx.ui.custom` 的畫面（print 和 RPC 模式）兩者都拒絕，而不退回成會回顯的東西。

  比起把邀請貼進命令列（pi 會把它留在記憶體內的輸入歷史，以及終端機的捲動緩衝區），建議用 `join @file`。那個 pane 的鏡像終端機圖磚會把這個畫面當成任何 pi 畫面顯示（`/boss gui remote` 的 QR 也一樣）。隊友的裝置所寫的內容（參數、問題、標籤、id），其中的控制字元、雙向字元和不可見字元會以 `\x1b` 和 `\u202e` 的跳脫形式顯示，而屬於畫面中一行的欄位（標籤、工具、團隊、id），換行也以 `\n` 顯示，所以它不能重繪或改動老闆所核准的版面；參數和問題保留它們的行，縮排排在上面的文字之下。

  `link units [box]` 和 `link stop <box> <main | handle start> [--interrupt] [reason]`（`src/bossopen.ts`，與 `link status` 一起）是遠端停止在輸入端的一側：`units` 列出每個盒子的單位，以及每個單位底下這台電腦可以停止的主 agent（名稱、狀態、不是它派出的主 agent 的派出者、handle 的前六個字元），而 `stop` 依盒子最後的 `mains` 解析主 agent（有歧義或未知的名稱是一個錯誤，並列出候選者；屬於兩個團隊的盒子，像頁面一樣讀取它最新的一列），檢查盒子的 caps、它的狀態沒有過時、以及主 agent 還沒在停止中，詢問一個寫出盒子（標籤和短 id）、主 agent、它的單位、它的派出者和模式的 `hereOnly` 確認，然後 post `link/unit-stop`。

  `--interrupt` 在主 agent 之後的任何位置都算一個完整的詞；這行其餘的部分是理由，必須放得進線路的 200 位元組（較長的在確認之前就被拒絕）。隊友寫的每個字串（盒子或派出者的標籤、單位、主 agent、它的狀態和 handle），在清單、候選者、確認和送出的備註裡，都透過 `line`（`src/safetext.ts`，與 `bosslink.ts` 共用）讀取，所以沒有任何一個會重繪畫面，或以控制序列的形式到達終端機。
- **`/boss link on`** post `link/enable`，也就是頁面的設定按鈕所 post 的路由，所以沒有開啟 Straw Link 的電腦，可以從 pi 設定（「not on in this server」的回答會指名它）。頁面事先不問任何事，所以這個也不問；和其他幾行一樣，它只接受老闆自己輸入的內容，而 `BOSS_LINK_LOCAL` 不讓已配對的裝置輸入它（路由本身也是 `local_only`）。
- **已配對的裝置**可以讀取狀態、回答轉發來的確認或對話框，以及請盒子停止一個主 agent（`unit-stop`：由盒子決定的優雅停止），其他一律不行：其他每個動作都會改變誰可以指揮這台電腦，所以只有這台電腦自己的頁面（loopback 監聽器上的請求）才能做。邀請文字只會回傳給那個頁面，而已配對裝置的狀態，不含 agent 放進加入或建立畫面的內容。

</details>

#### 機器上在跑什麼、是誰送的

無人值守的機器（政策寫著 `unattended` 的裝置）會記下每一件工作和送出它的人，並把清單回報給它自己的政策授予 `operate: "box"` 的裝置。有人值守的電腦把這些清單和自己送出過什麼的紀錄合起來，做成頁面「遠端機器」（[設計](specs/2026-12-31-remote-machines.md)）。它只供查看；這裡不會切換、停下或收回任何東西。

| 在哪裡 | 檔案 | 內容 |
| --- | --- | --- |
| 機器 | `work/<id>.json` | 一件工作：它的標題、每個部分是誰送的、持有它的 session、資料夾，以及何時、如何結束 |
| 機器 | `work/on`、`work/gates/`、`work/keys/`、`work/failed.log` | 有沒有在記錄、哪些 session 自己開工作、終端機畫面最後是誰打的字（記裝置，絕不記內容），以及寫失敗的紀錄 |
| 有人值守的電腦 | `remote/<device>/sent/<id>.json` | 送到那台機器的一件東西：id、送出的分頁、標題、團隊、時間和經過的狀態；除了標題外不留送出的內容（訊息的標題是它的開頭，最多 300 位元組） |
| 有人值守的電腦 | `remote/<device>/list-<team>.json`、`events.jsonl` | 機器給各團隊的最後一份清單，以及那邊最近發生的事 |

這些檔案都在狀態資料夾裡。

<details>
<summary>細節</summary>

**一件工作**（`src/work/piece.ts`、`store.ts`）是一個 session 手上還開著的工作、一次 ally run，或一個 link job。它的每個部分都指名送出者：

| 記成 | 何時 |
| --- | --- |
| `item`、`give`、`job`、`message` | 某個裝置送來的：pool item、交給主 agent 的 item、link job、給塔台的訊息，或喚醒主 agent 的等待或證據請求。裝置、團隊和 id 一起記下 |
| `ticket` | 機器自己接了一張票 |
| `self` | 回合是自己開始的：計時器、監看、值班工作 |
| `operate` | 在終端機畫面裡打的字：最近 20 秒內按鍵送到那個 pane 的裝置，只算一次 |
| `hand` | 直接在那台機器上打的 |
| `unknown` | 沒有紀錄說得出來，或紀錄彼此矛盾 |

這裡的一個 session 交給另一個的工作（開出的主 agent、貼出的 item、intercom 訊息），算是前者還沒了結的那些工作的送出者送的：有好幾個送出者時是 `unknown`，一件都不剩時算最新那個部分的。所有這些工作的 id 和團隊都會跟著走，所以交出去的工作還在進行時，沒有東西會算做完。ally run 傳給某個 session 的訊息（`tower_reply`、開主 agent 時發現它已經在那裡，或 `ally_escalate`，它的等待會留著 id，直到有主 agent 接手）併入那個 session 開著的工作。回答主 agent 自己問的問題，不會替它的工作加任何東西。pool item 和主 agent 提出的等待，會記下送出當下貼出者在替誰做事（`src/work/settled.ts`），只存在那台機器上 item 的附屬檔和等待的帳本裡；貼出者之後接了什麼或做完什麼，都不會改動它；沒有這份紀錄的（來自較舊的 sb 或其他程式）就是 `unknown`。再來的 item、票或交辦，作為一個部分併入開著的工作。手上沒有工作的 session，在回合的第一次工具呼叫或下 `!` 指令時開一件（`src/workgate.ts`），所以只說話的回合不算。更新之前就在跑的 session，由伺服器查看時記成 `unknown`；若路由和 pane 對得上，則記成開它的裝置。

記錄絕不讓被記錄的事停下或變慢：寫入最多等鎖 250 毫秒，失敗記到 `work/failed.log`，工作照常進行，在之後的工具呼叫時以它那一回合的送出者列出；若兩次查看都發現 session 在做事卻沒有工作紀錄，就記成 `unknown`。只有無人值守的機器會記錄（`work/on`，由它的伺服器寫入）；有人值守的電腦完全不寫 `work/`。

**工作何時結束**（`src/server/worklook.ts`，每分鐘一次）。只要 session 在做事、有未完成的 todo 或 item、在提問、有子代理、監看或指令在跑、在佇列裡等，或被收起來，它就保持開著。安靜 10 分鐘後、最後一個 item 做完時，或 session 被刻意關閉或離開（`/quit`、`/new`、`/resume`、`/fork`）時，它以做完結束，但要等那個 session 的最後一個子代理結束。session 不見了但可能回來，是*離線*。只有相隔一分鐘的兩次查看都發現 sb 不會再喚起這個 session（24 小時沒動靜、檔案不能用、路由失效），工作才以中斷結束；Herdr 正在把 pane 帶回來時絕不如此。ally run 的工作要它接下的每則訊息都了結了才算做完；就算另一則沒處理、或 run 之後當掉，已經了結的那些仍算做完。經由 link 等待或 pool item 來的部分，跟著那個等待或 item 了結，主 agent 的工作則繼續；常設 item 順利結束的那一輪算做完；還握著等待的主 agent 把某個部分交給另一個主 agent 時，那部分隨後者的工作結束。子代理安靜下來卻沒有最終回報，以中斷結束。結束的工作保留 7 天。

**誰看得到。** 清單只送給名冊上、有人值守、在機器的 `trust` 裡是 `dispatch`、並在那裡獲授 `operate: "box"` 的裝置，而且那個裝置的 `caps` 要列出 `machine.v1`；它是 [`unit-status`](#盒子回報什麼) 的第四個欄位，最多 48,000 位元組。接著每件工作都以它自己的擁有者通過 operate 檢查（[誰可以](#誰可以盒子這一側)）：團隊的工作只給那個團隊的管理員看，含多個團隊部分的工作只給每個團隊都是管理員的人看；由清單以外團隊進來的部分，在它那一列只是個數字，替多個團隊轉交的工作則用它主 agent 的名稱代替標題。沒通過、或還不知道擁有者的工作，只算一個數字，別的什麼都沒有。`team` 授權拿不到清單。在有人值守的電腦上，頁面的讀取（`GET api/machines`、`GET api/machines/<device>/sent/<id>`）只回應它自己的頁面和已配對手機，絕不回應 operate session，也沒有任何 agent 工具提供。

**每一列寫什麼**：標題和送出者、專案、從什麼時候開始、狀態、在跑的子代理和指令名稱，以及資料夾裡留下什麼：資料夾、分支、commit、有幾個 commit 不在 origin，以及幾個檔案有未提交的變更。放不下的只計數。

**讀的人自己送出的每件東西後來怎樣**，放在各列旁邊（`things`）：它的 id、`open`、`done` 或 `lost`，以及從什麼時候起。機器一次從它所有的工作算出來，讀的人看不到的也算在內：只要有任何工作在處理它，或它還在開著的等待或沒人認領的 pool item 裡（`src/server/waitingwork.ts`），就是 `open`；否則依最後一件的結束方式，保留 24 小時。已了結的部分算結束了，即使它的主 agent 還有別的工作。上呈的等待自己說明結果：以做完回答就是做完；被拒絕、撤回、過期或超過 7 天就是中斷。被丟掉的 item 不論有沒有認領過都算中斷。讀不了的帳本沿用上次讀到的內容，不據以了結任何東西。同一輪的所有清單共用一次對工作、等待和 pool 的讀取，只重讀改過的檔案。只有讀的人看得到那一列時才會指名是哪件工作，清單裡不會有別的裝置送出的 id。最多帶 200 件，未結的在前，其餘只計數。每個團隊的清單說法相同，所以某個團隊沒消息不會卡住任何事。

**機器送來的東西不受信任**（`src/link/workwire.ts`）。有人值守的電腦只收符合結構的部分，把每段文字切成一行、去掉控制字元，略掉的照數目計，不開啟清單裡的任何路徑，並用自己的時鐘標日期：連續兩份清單遲到同樣的時間，代表對方時鐘不準；只有一份遲到就只是舊。每個團隊的清單每 2 秒收一份；一台機器的清單一次可改 100 筆紀錄，之後每秒 2 筆。3 分鐘沒送清單的機器算連不上，最後一份清單連同時間留著。用較舊 sb 的機器只顯示它回報的主 agent，沒有開始時間；只送狀態不送清單的機器，是還沒授予這台電腦 `operate: "box"`。

**送出過什麼**（`src/server/sentrecord.ts`）。給無人值守機器的 pool item、link job 或塔台訊息，在離開之前就先記下；紀錄寫不進去時就什麼都不送，並告訴送出者。機器把同一個 id 記為它那件工作的來源，所以那一列能指出是哪個分頁。紀錄跟著清單更新：等待中、已收到、進行中、做完或中斷，以及 `ended`，表示它的工作在這台電腦好幾天沒消息期間結束了，沒有人說得出結果。訊息的進行中、做完和中斷，只照機器在最新清單裡的說法；這台電腦不從各列推斷任何事。收到的回覆算做完，直到之後的清單另有說法；機器通知某個 run 或子代理沒回答就結束了，不算回覆。清單沒提到的東西維持原狀，只有原本是進行中、而那份清單沒有任何遺漏時，才變成 `ended`。紀錄保留 20 個狀態，這台電腦自己做的步驟最後才被擠掉；已中斷的工作不會再往下走。回覆、通知或等待本身不要求任何工作，所以只有某件工作指名它時才列出。紀錄保留 90 天，工作可能還在跑的永遠保留。`events.jsonl` 保留 30 天或 1 MB：送出、開始、結束、中斷、連不上和恢復，以及透過終端機畫面的一次造訪，不記按鍵。機器對自己工作的說法，在這份紀錄和頁面的 30 行裡各有自己的份額，不會擠掉這台電腦記下的事。

</details>

#### 連結工作與證據查詢

一台裝置可以請隊友執行隊友自己宣告的命令，兩端都沒有模型參與（`docs/specs/2026-12-06-straw-link-later.md`）：在無人值守盒子上跑一個具名的閘門（工作，A4），或在握有資料庫存取權的裝置上跑一個具名的查詢（證據，A3）。工作訊息搭在排隊的 `tower` 種類的第九個欄位裡，那是一個帶標籤的延伸欄位 `[tag, body]`，標籤為 `job`（`src/link/jobwire.ts`），所以中繼站不需要新種類，下一個附加功能也會拿自己的標籤，而不是第十個欄位；它只送往最新 `caps` 列出 `job.v1` 的裝置，提供證據查詢的裝置還會列出 `serves:evidence`（它 config.json 的 `evidence.targets` 有項目；變更隨下一次每小時的 `caps` 送出）。訊息有 `run`、`queued`、`refused`、`result`、`cancel`、`list` 與 `listed`，各帶一個 32 位十六進位的 `id`；重送的 `run` 會從執行端的帳本拿到上一次的答覆，絕不會跑兩次，送出超過 24 小時才抵達的則以過期拒絕。結果的檔案以 gzip 後的原始位元組傳送，最多 128 KiB，連同信封仍在 straw-relay 的 256 KiB `MaxEnvelope` 以下。請求者的 `why` 會顯示給核准或閱讀請求的人看，但不授予任何權限：對拒絕有異議時走 `call_tower why=blocked`（工作區塔台，跨裝置時是總塔台），絕不是把老闆的話放進去再送一次請求。

**工具。** `link_job` 在設好 Straw Link 的地方註冊，子代理也有（它透過控制 socket 問 sb 伺服器），在每個遠端回合都被拒絕，盟友執行與塔台執行中沒有它（`src/link/jobtool.ts`）。`run {device, job, ref, why, ticket?}` 送出工作（只能從有人值守的電腦）；`evidence {target, query | queryFile, why, ticket?, device?}` 送出最多 64 KiB 的查詢（指名檔案時在 session 裡讀取），送往唯一一台 caps 提供證據的裝置，或唯一一台 `listed` 列出該目標的裝置（詢問後保留一小時；有兩台時必須給 `device`）；`list {device}` 詢問一台裝置提供什麼；`status {id?}` 讀取這台電腦的請求（`J7`、`E4` 或 id）；`cancel {id}` 請執行端停止這個 session 送出的請求；`approve` 與 `decline {id, why}` 屬於提供端的常駐主 agent。在送出任何東西之前，sb 會拒絕 caps 沒列出 `job.v1` 的裝置；對工作，還會拒絕有人值守的裝置，或被另一個控制者持有的裝置。

**盒子上的工作。** 盒子的 config.json 在 `workers` 旁宣告它的工作：`"jobs": {"v3-unit": {"repo": "rest-api-v3", "argv": ["scripts/agent/gate.sh", "unit"], "class": "test", "points": 2, "timeoutMin": 45, "summary": "^(Passed|Failed)!.*"}}`（`src/jobs/config.ts`）；`argv` 不經 shell 執行，`ref`（分支名稱或 40 位十六進位 sha）是唯一的輸入，`keep: true` 會保留 worktree。盒子依這個順序接受 `run`（`src/link/holdjob.ts`）：這台裝置無人值守、送件者是它此刻以 `dispatch` 信任的有人值守成員、請求夠新、盒子沒被另一個控制者持有、工作有宣告、ref 格式正確、排隊中的工作少於 16 個，而且沒有其他裝置的請求用了同一個 id；拒絕會附上理由。工作與證據查詢的每一項檢查，都是對裝置政策、請求與帳本做的同一個純函式判斷（`src/link/jobadmit.ts`）。執行端（`src/server/jobrun.ts`）依層級再依時間排序，用工作者上限的准入檢查讓最前面那個對 `capacity.budget` 入場（排隊超過 120 分鐘的以准入的說法拒絕），把 ref 抓進 `~/.herdr/worktrees/<repo>/job-<id8>`（抓取失敗：`ref <ref> not found on origin of <repo>`），在自己的程序群組裡分離啟動 `cli.mjs job exec --id <id>`，不帶 pi session、intercom 與 Herdr 的變數（帶 `SB_TIER`），並以它的 pid 登記成工作池腳本認領 `script:job-<id8>`，所以裝置列、托盤、`under` 與持有都會計入它的點數；准入的保留量掛在該認領自己的鍵（`pool:<uid>`）下，所以點數只算一次。工作池的巡視絕不退回工作的認領：`job exec` 寫完 `exit.json` 後立刻結束它，執行端結束工作時只在那一步沒發生時才結束它；執行端的查看也會結束執行記錄已不在或已結束的工作認領。啟動時間一知道，`job exec` 就登記為伺服器程序登記表（`src/server/procs.ts`）裡的擁有者，所以它結束時，它啟動的東西（heavy run、程式自己的群組、它 worktree 裡的孤兒程序）都會被收割。對工作記錄的每一次寫入，都是從寫入者預期的狀態做的轉換（`src/jobs/ledger.ts` 的 `transition`）：抓取期間被取消的工作什麼都不會啟動。`job exec` 透過 `cli.mjs heavy run` 執行程式，所以它像任何測試一樣等重型槽位，並寫出 `out.log`（最多 64 MiB，之後是一個標記）與 `exit.json`（`src/jobs/exec.ts`）。兩個執行端都透過 `src/jobs/proc.ts` 啟動、找回與停止自己的程序，它以 pid 加啟動時間認定程序：啟動前記錄先標成 `starting`，啟動後立刻寫入 pid，`ps` 回報後再寫入啟動時間（不阻塞地讀取），程序也帶著擁有者標記 `job-<id8>`，所以來不及寫 pid 就停下的伺服器，下一個仍找得回它。每次查看時，工作在出現 `exit.json` 時結束；程序不見又沒有它時也結束（pid 不在，或被啟動時間不同的程序佔用；`error: the runner ended without an exit code`，重啟或重開機也算在內）；到了 `timeoutMin`（從 heavy run 拿到重型槽位時起算，它寫進 `SB_HEAVY_SLOT_FILE` 指定的 `slot.json`，不多印任何東西；在那之前可以等得和佇列一樣久）時收割它的群組（`src/procs/kill.ts`：SIGTERM，10 秒後 SIGKILL，每次送訊號前都核對身分；結果為 `timeout`）；取消、離開名冊或信任降到 `dispatch` 以下的送件者，或另一個控制者的持有，都以同樣方式停止它（`error: cancelled`、`error: revoked`），而現在被別的程序佔用的 pid 絕不會收到訊號。結果帶有結果種類、結束碼、耗時、實際跑的 sha、摘要行（`summary` 最後一次比對到的那行，否則最後一行），以及 `out.log` 最後 64 KiB；worktree 會移除，認領會完成。請求者讀到 `link_job J7 «v3-unit» on box-2 @a1b2c3d4e5f6: fail (exit 1) in 6m12s · Failed! 3 failed, 812 passed · log ~/.pi/agent/straw-boss/jobs/in/<id>/out.log`。在盒子上，`board_read` 有 `jobs` 區段，`/boss board` 每個執行中的工作一行，盒子的 `unit-status` 則在隊伍政策分享狀態時，和每個單位列一樣，為隊伍的控制者列出一個 `job <name>` 單位列。

**證據查詢。** 提供查詢的裝置宣告它的目標：`"evidence": {"requesters": "team", "targets": {"ws01-staging": {"argv": ["mpi", "sql", "--tenant", "waydosoft01", "--env", "staging", "--readonly"], "stdin": "query", "approve": "standing", "timeoutSec": 300, "maxBytes": 1048576}}}`；`stdin: "file"` 把查詢寫到 `query.sql`，並把它的路徑放在 `argv` 寫 `{file}` 的地方；`requesters` 是 `team` 或一串裝置 id；設定裡不放任何憑證。等到第一次真的要查詢時才宣告目標，並給它一個專用的唯讀帳號。只有有人值守的裝置提供證據查詢：盒子不給資料庫存取權（老闆 2026-12-06 的決定），所以無人值守的裝置不提供設定裡宣告的任何目標，絕不列出 `serves:evidence`，並記一次 `evidence-withheld`。它接受 `requesters` 允許的成員送來的 `run`：對有宣告的目標（拒絕時列出所有目標）、在大小限制內的查詢，而且送件裝置未結的請求最多 20 個、最近一小時最多 60 個。`approve: auto` 直接排入；`standing` 會送給這台電腦的常駐主 agent 一行由程式寫的訊息（`kind=evidence_request`，會喚醒它們），內含 id、裝置與 session、目標、票號、標明是請求者說法的 `why`，以及放在圍欄裡的完整查詢（`src/server/evidenceapprove.ts`）；只有窗格標示 `sb_role=main` 與 `sb_duty=standing` 的主 agent 可以回答 `link_job approve` 或 `decline`。沒有常駐主 agent 在線，或 30 分鐘內沒人回答時，請求會變成老闆清單上的一張選擇卡（核准、拒絕，以及它的 `query.sql` 路徑），和每張卡一樣在自動模式開著時暫存；`boss` 直接變成卡片；等待中被取消的請求會關掉它的卡片；12 小時內沒核准的會被拒絕。核准後的查詢在 `jobs/run/<id>/` 裡不經 shell、沒有 TTY 地執行，一次兩個，不佔重型槽位（`src/server/evidencerun.ts`）：stdout 寫進 `result.txt`，到 `maxBytes` 為止，之後以標記截斷；stderr 保留前 4 KiB；時間限制到了或被取消時會結束它的群組（SIGTERM，10 秒後 SIGKILL）；停下的伺服器留下還在跑的查詢，下一個伺服器會以 pid 加啟動時間（或擁有者標記 `evidence-<id8>`）找到並收割它，再把這次執行記為錯誤結束。sb 不過濾 SQL：目標的唯讀登入才是防線，所以會寫入的查詢只會被那個登入擋下，也不應宣告任何正式環境目標。結果檔以一段標頭開始（目標、查詢的 sha256、提供端、核准者、執行時間、結束碼、位元組數）；送回的是它的 gzip，或塞得進 128 KiB 的開頭部分並設 `truncated`，完整檔案在提供端保留 7 天。失敗時回傳結束碼與 stderr 的第一行，URL 中的使用者資訊會遮掉。`jobs/evidence.log` 每個請求記一行 JSON，不含查詢文字也不含資料列。請求者讀到 `evidence E4 «ws01-staging» from mac: ok · 84 lines, 12.3 KB · approved by standing main watch · file ~/.pi/agent/straw-boss/jobs/in/<id>/ws01-staging.txt`。

**帳本與送達。** 兩端在 `<state dir>/jobs/` 下各為每個工作保存一個 JSON 檔（`src/jobs/ledger.ts`）：執行端是 `run/<id>.json` 與資料夾 `run/<id>/`（out.log、exit.json、query.sql、result.txt），請求者是 `ask/<id>.json`，收到的檔案在 `in/<id>/`（權限 600，附 `meta.json`）。記錄與檔案 7 天後刪除，已結束的記錄（連同查詢文字）14 天後刪除。它們在 `link/` 之外，所以本機 session 可以讀取；又在代理資料夾之下，所以遠端回合讀不到。`result` 或 `refused` 以 sb 伺服器寫的一行訊息（`kind=link_job`）送到提出請求的 session，喚醒它一次；`queued` 是它下一回合才讀的通知（`src/server/jobdeliver.ts`）。請求者已不在時，這行交給角色記錄中的繼任者，否則交給它工作區的常駐主 agent；兩者都不在線時，這行記進日誌，仍可透過 `link_job status` 讀取。沒有回應的請求在 15 分鐘後收到一則通知（`no answer from box-2 since 14:02`），24 小時後在本機被拒絕。

#### `link_request`

agent 以參數和理由要求 `create`、`invite`、`invite-unattended`、`join`、`trust`、`leave`、`remove`、`role` 或 `rotate`。它從不在沒被要求時執行：持有者檢查並措辭這項請求（對話框顯示這些行，絕不是 agent 自己的描述），透過對話框契約的對話框（擁有者 `straw-link-request`、前綴 `straw-link:request`，以 `toolCallId` 為鍵）顯示動作、每個參數、理由和提出請求的 session。

<details>
<summary>細節</summary>

只有明確的核准才會執行；對於 `trust`、`remove`、`role`、`rotate` 和 `leave`（高風險的動作），核准只能從這台電腦自己的頁面或終端機給出：已配對的裝置看到的是核准停用的對話框，仍然可以拒絕，而它的核准會被拒絕（403 `local_only`，由監聽器決定），其他動作則已配對裝置也可以核准；拒絕、逾時（10 分鐘）、工具呼叫結束，以及無法顯示全部內容的對話框，都會拒絕。每項請求都是它自己的對話框；沒有任何設定可以跳過它。持有者執行這個動作，而核准的 `invite` 會把邀請文字回傳給提出請求的一方。

核准的 `join` 或 `create` 只會開啟預先填好的畫面：那些詞仍然要比對。設定為無人值守的電腦直接拒絕這個工具，而遠端輪次在每個層級都拒絕它。請求開著期間（它的呼叫在 session 檔案裡，或它的對話框由擁有者轉送），已配對的裝置只送 Escape（否）而不送 prompt；這台電腦保留每一個按鍵，終端機的確認會在對話框發布後 1.5 秒才出現，所以已在路上的按鍵不會被當成「是」。

殘餘的假設：按鍵通過最後一次檢查之後，Herdr 或 GUI 停頓超過 1.5 秒，仍然可能晚到地送出那個按鍵。

</details>

### Straw Link operate：有人看管的電腦操作無人值守的盒子

```mermaid
sequenceDiagram
    participant C as 控制端
    participant R as relay
    participant B as 無人值守機器
    C->>R: open（簽章，臨時金鑰）
    R->>B: live envelope，只在記憶體
    B-->>C: accept 並附範圍，或 refuse
    B-->>C: snap、ev、rep（加密）
    C->>B: watch、req
    B-->>C: close，附原因
```

設計：[docs/specs/2026-11-07-link-operate.md](specs/2026-11-07-link-operate.md)。有人看管的電腦（控制端）把[無人值守盒子](unattended-device.zh-TW.md)的工作顯示成自己 GUI 的基地，並操作它：盒子的塔台、主 agent 和工作者的即時終端機與對話、輸入、Escape 和 steer，以及已結束執行的逐字紀錄。這是遠端基地橋接，不是第二個檢視器：盒子的 sb server 為一個操作者 session 執行它自己的 GUI 核心，控制端的 sb server 把結果合併進自己的網，而頁面就是平常的頁面（地圖、通訊畫面、按鍵板、禪，以及經由 Mac 的已配對手機）。

它**不是** shell：這裡沒有任何東西會在盒子上執行指令，除非透過你正在輸入的那個 pi session。沒有團隊的電腦、無人值守的電腦（它沒有控制端這一端），以及政策沒有授予任何人 `operate` 的盒子，都不執行其中任何東西：沒有橋接、沒有政策監看、沒有計時器、沒有 log 行。

#### 誰可以（盒子這一側）

`operate` 是 `/etc/straw-link/policy.json` 裡 root 擁有的欄位（`src/link/policy.ts`；[設定](unattended-device.zh-TW.md#2-政策檔)）：裝置 id 對應 `team` 或 `box` 的對照表。盒子對每個請求都檢查它（`src/server/operatescope.ts`、`operateguard.ts`）：這個裝置是無人值守的，而且它的政策讀得通；寄件者是信封所來自團隊的現任、有人看管的成員；寄件者現在在 `trust` 裡是 `dispatch`，而且 `operate` 指名了它；而請求所指名的單位在 session 的範圍之內。失敗時以一個詞回答（`not-granted`、`not-admin`、`out-of-scope`、`local-only`、`policy`）並記錄。

<details>
<summary>細節</summary>

session 的範圍是它的 `open` 所來自的那一個團隊（當這個裝置是該團隊的名冊管理員時；兩個團隊的管理員持有兩個 session），加上提出要求的 `box` 授權所給的盒子自己的單位。單位只透過盒子自己對「誰啟動了它」的紀錄屬於某個團隊，絕不靠它的資料夾（真實盒子的兩個團隊都在 `/srv/work` 工作）：隊友 run 靠它的執行紀錄，隊友 run 所開啟的主 agent 靠它的 `opened` 列和 pane 的 `sb_opened_by` token（兩者必須一致，否則它不屬於任何人），聊天者或子 agent 靠它的主 agent 所在的分頁。

盒子的塔台服務、它的本機 run、自己一個分頁裡的工作者，以及任何無法歸屬的東西，都是盒子的，只有 `box` 授權才到得了。hq 簽署的授權永遠不能帶 `operate`。

</details>

#### 載體

operate 搭乘唯一的 `operate` Link 種類，relay 把它視為排隊和 ephemeral 之外的第三類：`live`。relay 只在記憶體裡持有 live 信封，以沒有 `id:` 行的 SSE `live` 事件把它寫進唯一收件者的開啟中串流，絕不儲存、重播或確認它（沒有串流的收件者什麼都收不到：post 回答 `delivered: 0`）。

<details>
<summary>細節</summary>

持有者在自己這一側採取失敗即關閉：它丟掉超過 60 秒的 live 信封（`stale-live`）、指名的不是單一收件者的信封，以及以儲存事件的形式到達的信封；回答裡沒有 `delivered` 的 post（relay 把它儲存了）會讓 live post 停止一小時（`operate-relay-not-live`）；live post 有 5 秒的期限，不重試。有人看管的寄件者只能送 `open` 和 `frame`/`close`，無人值守的只能送 `accept`、`refuse` 和 `frame`/`close`；裝置只有在有接收端時，才在它的 `caps` 裡列出 `operate/1`，盒子則只在它的政策授予某人 `operate` 期間才列出（在一個 tick 之內改變）。

**session**（`src/link/operate.ts`）。控制端送出帶有臨時 X25519 金鑰的已簽署 `open`；盒子回答已簽署的 `accept`（帶著範圍和它的限制）或一個 `refuse` 詞。雙方用 HKDF 對團隊、session id、兩個裝置 id 和兩把公鑰導出相同的兩把方向性金鑰；每個 `frame` 都是 ChaCha20-Poly1305，搭配只會增加的計數器，所以 relay 或另一位團隊成員只看得到一個 session id 和兩把公鑰，而錄下的 session，不論之後團隊金鑰或裝置金鑰外洩，都打不開。

內層訊息是壓縮過的 JSON：`snap`（盒子切出的網）、`watch`、`ev`（歷史、卡片、終端機畫面）、`req`/`rep`（一次頁面請求和它的答案）、`part`（超過 160 KB 的訊息，分成每份最多 120 KB；每則訊息上限 4 MB，每個 session 上限 8 MB），以及 `ping`。沉默 15 秒後送出 ping，45 秒沒有 frame 就由任一方結束 session，而一個 session 最多持續 12 小時（控制端會立刻重新開啟，基地不會變灰）。盒子對每個團隊的每個操作者裝置最多持有 2 個 session，總共 6 個，並拒絕它見過的 session id。

**控制端看得到什麼、能做什麼**（`src/server/operatehost.ts`、`operatesanitize.ts`、`gui/box*.ts`）。只要這台電腦的 GUI 有任何一個頁面連著（它自己的，以及每支已配對的手機），sb server 就為每個新鮮的 `caps` 列有 `operate/1` 的無人值守盒子，各保留每個（盒子、團隊）一個 session，並在最後一個頁面離開 60 秒後關閉它們。盒子送來的東西會在本機基地之後合併進網，每個基地都帶有 `box` 欄位（裝置、標籤、團隊、範圍、`can`，以及狀態 `live`、`unreachable` 或 `ended`）。每個鍵和基地 id 都被改寫成 `x` 加上雜湊的 16 個十六進位字元，所以沒有盒子的鍵會到達 URL，而控制端保有回溯的路。

在 live 基地上，頁面做的和它對本機基地做的一樣：地圖、分頁、單位、標記、排隊中的訊息、todo 和 Monitor；有完整逐字紀錄和輸入區的通訊畫面（送出、後續訊息、編輯排隊中的訊息、斜線補全、最大 2 MB 的上傳）；有按鍵板的終端機圖磚（一次一個按鍵、輸入的文字、貼上、取自只限編輯器清單的組合鍵、Escape 中斷）和它的卡片；對盒子的等待事項和問題的回答，它們同時也是禪的項目；單位或小隊上的移除（Dismiss）和關掉（Quit）；以及，有 `box` 範圍時，塔台的記憶和它的離開、新對話、重試、遞送和丟棄。

「先前的執行（n）」摺疊列出盒子已結束的 agent session，旁邊另有一個預設收合的「塔的執行（n）」摺疊，列出塔台自己已結束的執行（帳本裡 `ally`、`run`、`tower` 這幾個角色：隊友的訊息驅動的隊友 run、事件 run），所以塔台那些短短的執行絕不會混在 agent 之間成為一列；兩邊任一列都會開啟該執行唯讀的通訊畫面，兩個摺疊下方的「顯示更多」會翻同一份帳本。⋯ 選單的項目跟著 `box.can`。遠端基地在任何地方都沒有＋主 agent、＋聊天者或關掉基地。

盒子替控制端的兩個團隊服務時，每個團隊有一個 session，而兩者都顯示的基地算是同一個基地：單位的動作和小隊的關掉，送到顯示它的那個 session（live 的那個，有 box 範圍的優先）；先前的執行列出每個 live session 的執行，兩者都列的執行只算一次；工作區的卡片來自每個顯示該基地的 session；而自己的 session 無法連上、或觸及範圍比基地窄的單位，會自己被停用或受限（`box.units`），基地其餘的部分照常運作。盒子的等待事項在經過控制端之後，仍保留它們的卡片、它們的按下和它們已解決的狀態，以文字呈現。

盒子單位的對話框，會停用只有這台電腦才能給的選項，以及會開啟 pane 的選項，不論頁面是從哪個位址開啟的。

**盒子拒絕什麼，不論控制端怎麼要求**（`src/operateroutes.ts`、`src/keys.ts`，接縫在 `src/operateseam.ts`）。每個請求都帶著已配對裝置會碰到的防護執行，而且更多：沒有 `!` shell 行（不論是輸入的，還是在以它開頭的草稿上按 Enter），沒有 `/boss` 行，沒有把輸入區文字送進非空的編輯器，沒有在任何 `/` 草稿上按 Enter，沒有 `hereOnly` 選項，也沒有密鑰 `value`；沒有 `open/*`、`dirs`、`close/base`，沒有改變焦點，沒有裸 pane（`panes/*`）、信任、`link/*`、`server/*`、`head/*` 或文件（`doc/*`）。

按鍵只有在盒子自己的 pi 確認這個按鍵是它即時 keybindings 裡的編輯器動作、pi 握有終端機（它的 stdin 是 raw，而且它是唯一的前景 `pi`）時，才會送進 pane，而一秒內的第二個 Escape 或 Ctrl+C 會被拒絕。文件絕不提供：卡片保留它的名稱和原因，沒有任何能力。拒絕是帶著原因詞的 `operate_refused`，並記錄一行 `operate-refused`。每項檢查都先向 session 的橋接發出探查：1 秒內沒收到回覆，就以相同 id 再問一次，最多再等 3 秒（session 正在處理一輪，或盒子負載過高時，事件迴圈可能耽擱超過 1 秒）。重問仍無回覆，或伺服器連不上橋接時，會回傳 `noanswer`（頁面提示 session 未及時回覆，請再試一次），而不是 `unread`。只有橋接有回覆、卻讀不到編輯器時，才回傳 `unread`；橋接也可回覆 `binding-unread`、`terminal`、`shell`、`boss-command`、`command` 或 `draft`（見[規格](specs/2026-11-21-operate-probe.md)）。

盒子送來的一切，在控制端都被當成敵意來源處理：它依 schema 重建（未知欄位丟掉，帶有 `..` 或控制字元的鍵連同它的子樹一起拒絕，標籤當作純文字，位元組吻合的四種類型、小於 1 MB 的圖片，回覆有上限），被拒絕的則在 `link.log` 以 `operate-bad-frame` 計數。主塔台不屬於任何人的範圍，盒子的部分也一樣：沒有讀取、監看、按鍵、關閉或回答能到達它，不論在盒子上（它的鍵的擁有者是無人，而每條指名單位的路由都拒絕它），還是在控制端上（盒子帶有它那種形狀的鍵，絕不放進表格）。

在撤銷之前剛被接受的請求，會在最後一次查看終端機之後再檢查一次，session 已經結束的話就不寫入。

</details>

#### 節奏

盒子送出的是整個可見的畫面，絕不是逐列的差異：畫面在變動時最多每 500 毫秒一次，平靜時每 2 秒一個空的「current」frame（所以控制端的 3 秒新鮮度在慢速連線上也成立）；網的快照最多每 2 秒一次，而且只在有變動時。900 個信封每分鐘的單一額度涵蓋盒子所有的 session；額度快滿時，終端機放慢到 1 秒然後 2 秒，再來是快照放慢到 4 秒，超過之後就不送任何大量資料。`accept`、`refuse`、`close` 和 `rep` 絕不會被扣住。

<details>
<summary>細節</summary>

relay 給 live 流量自己的限制（每位寄件者和團隊每分鐘 1,200 個信封和 8 MB，每個團隊每分鐘 3,000 個），和排隊種類的每分鐘 600 個分開計算。盒子 20 秒內沒有回答的頁面請求是 504（「the box did not answer; check before sending again」）。

</details>

#### 結束

授權或範圍一消失，盒子就以 `close` 和一個原因詞結束 session：在任何名冊變動時（操作者被移除、或不再是團隊的管理員，盒子被移除）、在政策變動時（對檔案和它的資料夾做 `fs.watch`，加上每 2 秒輪詢它的 stat，所以被調低或撤回的 `operate`、讀不通的政策，或不再是 `unattended` 的政策都會被抓到），以及在重新檢查失敗的請求上。一次讀取失敗就結束 operate：讀不了的名冊或政策就不算授權。

<details>
<summary>細節</summary>

範圍縮小（管理員被降級、`box` 調成 `team`）會讓 session 縮小，而監看和終端機在它們的單位離開範圍時結束。停止某個團隊的持有者（被移除、分岔、離開）會立刻關閉控制端關於它的 session。

**歷史**。盒子的伺服器保留 `link/operate-ledger.jsonl`（權限 600，只追加，沒有內容）：每個看過的單位，記它的擁有者、派出者、角色、清理過的名稱、工作區標籤和 session 檔案路徑（路徑絕不離開盒子），保留 30 天，最多 2,000 列。政策授予 operate 期間，盒子每 30 秒讀它自己的網，所以在無人觀察時開始又結束的執行，仍然有一列。`GET api/transcripts` 列出權限範圍內已結束、檔案仍可讀取的執行。`api/history`、`api/entry` 和 `api/image` 用 `t<id>` 鍵向帳本查詢，不接受請求提供的路徑。一般 session 只讀 pi 的 session 資料夾內的 `.jsonl` 一般檔案。工作區塔台自動執行時，檔案存放在 `tower-sessions/`，帳本另記工作區、執行與 session 編號。盒子每次讀取都會核對現有的執行紀錄。核對不過，就停止讀取，不會改讀 pi 資料夾裡的檔案。

</details>

#### 稽核

盒子寫入 `link.log`，絕不含文字、金鑰、選項或檔案內容：`operate-open`（團隊、寄件者、session、結論）、`operate-open-throttled`、`operate-close`（由誰、原因、秒數）、`operate-watch`、`operate-mirror`、`operate-input`（動作、類別、單位、pane、狀態）、`operate-read`、`operate-refused`。盒子拒絕的 `open`，會為那位寄件者在那個團隊開一個 10 秒的視窗，其間進一步的 open 不記錄地丟掉，所以沒有授權的成員不能耗掉額度，或把真正的操作者擠出 log。在無人值守的盒子上，log 在 8 MiB 時輪替，保留四份舊的（`link.log.1` 到 `.4`），所以一小時的輸入不會把一週的稽核擠出去（有人看管的電腦：1 MiB，一份）。控制端寫入 `operate-open`、`operate-close`，以及計數的 `operate-send-failed` 和 `operate-bad-frame`。

#### 失敗與退避

45 秒沒有 frame 就讓基地變灰（`unreachable`、「last seen …」，不能輸入或按鍵），控制端在 5 秒後重新開啟，加倍到 5 分鐘；等待時間只有在 session 存活 60 秒之後才重設。因 `policy` 或 `roster` 而關閉的盒子顯示 `ended` 基地，一行字（「操作權限已撤銷」、拒絕時只顯示一次的「這台機器不讓這部裝置操作」，或「Operating this machine has ended」），並在一分鐘後再試。授權本身被拒絕，會記住 10 分鐘並只顯示一次那一行；因「現在不行」（`unavailable`、名額已滿、見過的 session id）而被拒絕，則以退避重試而不說任何話。

<details>
<summary>細節</summary>

停止、過載或換掉 GUI 的盒子會讓基地變灰，並以退避重新開啟。不再被提供盒子的控制端（被移除、有人看管、沒有 `operate/1`）會把它從地圖上拿掉。

</details>

#### `/boss link operate`

只在這台電腦自己的頁面和 pi 裡可用（老闆輸入的斜線指令，不是工具；已配對裝置的請求會被拒絕）。`/boss link operate` 列出已開啟的 session（盒子、團隊、範圍、狀態、起始時間、頁面）。`/boss link operate off` 結束每個 session，並讓 operate 維持關閉，直到 `/boss link operate on`：它寫入 `link/operate-off.json`（`{"since": <ms>}`，權限 600，在伺服器的狀態資料夾裡），只要檔案在，主機就不開啟任何東西並停下它的時鐘，即使 GUI 和伺服器重新啟動也一樣，而在但讀不成那樣的檔案，仍然表示關閉。

<details>
<summary>細節</summary>

`off` 會說出檔案寫不進去的情況（那樣它只會關閉到伺服器停止為止）；`on` 會說出檔案移除不掉的情況（它維持關閉）。關閉期間，清單寫的是「off since <time>」。

</details>

### 工作看板

主 agent 在一個地方說明它在做什麼，而塔台在分配工作之前讀它（`src/board.ts`、`boardauto.ts`、`boardline.ts`、`capfill.ts`、`boardread.ts`；設計是 `docs/specs/2026-10-25-straw-link.md` 的 Work board）。從 0.134.0 起，這一行由主 agent 的 todo 清單和名稱導出，存在它的產能檔裡；沒有人手寫它。沒有 Straw Link 時它也能在一台電腦上運作，設定團隊時則跨到隊友的塔台。

#### 條目

**一筆條目**是 `now`（1 到 120 個字元，一行）和 0 到 8 個檢查清單項目（`t` 是 1 到 80 個字元，`done`）。空白會折成一個空格；控制或格式字元（跳脫、雙向覆寫、零寬標記）在寫入時連同原因一起被拒絕，絕不默默截掉。每位讀者都檢查同樣的規則並再截一次，所以略過它們的檔案也受它們約束，而結構檢查失敗的檔案會被忽略。條目不帶名稱、工作區、分頁或狀態：讀者在讀取時從網裡把它們接上。

<details>
<summary>細節</summary>

這一行放在主 agent 的產能檔裡（`line`，附上它最後變動的時間 `at`），附上 todo 清單中已完成和全部任務的 `count` 與主 agent 的名稱（`who`）；隊友只拿到名稱和完成數。 這一行也帶著它的 `plan`（`src/boardplan.ts`）：未完成的 todo 依清單順序排列，最多 20 項，其餘只記數量（`cut`）；每項有 id、主旨（如同清單項目一樣清洗）、狀態、`owner`、負責它的 Herdr 子 agent（`agent`：pi-todo-ledger 的 `metadata.herdr.id`，也就是網上那個子 agent 的 key，只在 `metadata.herdr.name` 仍是負責者時保留，因為只改負責者的更新會留下舊的綁定；從不放窗格 id）、它要接在哪些未完成 todo 之後（`after`），以及它的延後條件（`wait`：`metadata.waitsOn` 和 `metadata.until`），還有計畫的 graph。讀取端會再檢查一次（`cleanPlan`）；較舊的主 agent 寫的檔案沒有它，照舊讀取，較舊的讀取端則略過它。計畫和 `src` 一樣只留在本機：盟友拿不到任何一部分。主塔台頁面的工作板在計畫比清單說得更多時（有依賴、負責者、延後條件或 graph 名稱），用依賴分層的圖取代該條目的清單；session 頁面的 todo 區也照 session 自己的清單這樣畫，被操作的 box 也一樣（它的 todo 保留 `owner`、改寫成 key 的 `agent`、`blockedBy`、`graph`、`waitsOn` 和 `until`），並把完整清單收合在圖下方，已完成的任務、點數、驗收條件和最近一次執行紀錄點一下就看得到；網上找得到的負責者（`src/planowner.ts`：用 run id；在 session 頁面也可用名稱，但只找該主 agent 底下名稱完全相同的那一個子 agent，從不找別的主 agent、被操作的 box（它的 todo 經過 operate 清理）、截到 64 字元的負責者或工作板上截短的標籤，同名兩個時也不猜）連到它的 session 並有「切過去」，已離開網路的標示為已離開。

</details>

#### 查已經完成的工作

本機的主 agent 或塔台從第一個回合就有 `find_past`，可依票號或字句搜尋，例如 `{"query":"MP-721 checkout","kinds":["todo","wrap"]}`。
在 shell 裡執行 `sb past MP-721 checkout` 也是同一個搜尋。
它會查已完成的待辦、通過的收工摘要、補登的回答、全域和專案的 `MEMORY.md`，以及以前的每日紀錄，不查對話內容。
一次搜尋預設列出五筆，整份最多 2 KB，日期依本機時區顯示。`MEMORY.md` 的條目沒有日期，所以指定 `days` 時不會列出。標著 `[weak]` 的結果只符合部分查詢字句。
隊友的回合不能執行這項搜尋。

主要的 server 會保存完成的工作，主 agent 在 server 關著時收工也不會漏掉。
要補登以前的工作和回答，先執行 `sb past fill --dry-run`，看看現有的主 agent 工作階段裡有幾筆，再執行 `sb past fill` 匯入。
匯入中斷時可以再執行一次，不會產生重複的條目（[儲存與搜尋](specs/2026-12-29-past.md)）。

#### `boss_snooze({ why, for?, watch?, todo? })`

`boss_snooze({ why, for?, watch?, todo? })` 延後停滯提醒（見下方[裝置產能](#裝置產能)）；在 0.134.0 之前它是 `board_set { snooze }`，那一版拿掉了 `board_set`：主 agent 不再手寫、覆寫或清除它的那一行，因為它的 todo 清單就說明它在做什麼，而那一行在 quit 時隨產能檔一起消失。

#### 自動填入

自動填入（`src/boardauto.ts`、`src/capfill.ts`）。看板在主 agent 自己的 session 裡自己填入；伺服器不參與。在一個輪次結束時、工具呼叫之後，以及 session 樹移動或 compaction 之後，主 agent 會讀它的 todo 清單（它分支上的 todo 快照，和卡片的 todo 摘要同一種讀法：從 pi-todo-ledger 最近一份有效的 `todo/v1` 快照開始，依序套用後續 `todo/delta-v1` 變更；沒有快照時讀 rpiv-todo 的紀錄；見[Todo](#todo)）和它的名稱（`boss_rename` 或 `/name`；pi 的預設名稱，也就是 session id，不算名稱），然後把這一行和它其他的產能資訊一起寫進產能檔。

<details>
<summary>細節</summary>

預設情況下，`now` 是 `<name>: <task in progress>`（它的 `activeForm`，否則是它的 subject），否則是 `<name>: next <first pending>`，否則是 `<name>: done (n/n)`；沒有 todo 清單就沒有條目，只有名稱不算工作（工作消失後它會留在看板上）；沒有名稱時，那一行沒有前綴。完成的清單（`done (n/n)`）寫一次，30 分鐘後消失：之後沒有讀者會顯示它。項目是任務，進行中的排最前，其次是依 id 順序的待處理，再來是已完成的（id 最高的在先），最多 8 個。`boss_rename` 會立刻重新填入那一行。

未完成的 todo 中，只要有一項的 `order` 是有限數值，清單和計畫就依 pi-todo-ledger 儲存的順序排列，同順位的按編號排，沒指定位置的按編號排在最後。
sb 會依同一順序把尚未完成的前置工作排到該項 todo 前面，往前逐層追溯，每項只列一次。
排好之後，session 清單才取前 200 項，計畫取前 20 項未完成的工作，看板取前 8 項。
不必照儲存順序排列時，超過 200 項的清單先保留進行中的，再保留待處理的，最後才補上最近完成的。
摘要仍優先顯示進行中的工作。
沒有工作進行時，`next` 會指出第一項前置工作都已完成、沒有設定 `waitsOn`、也沒有用 `until` 延到日後的待辦，即使它排在顯示範圍之外。
還有工作卻沒有一項能開始時，摘要顯示 `waiting`。
插隊不影響列車步驟或啟動佇列。

- **清理**。文字在截到看板上限之前，先被清理（NFKC、移除格式字元）並擦除（沒有東西會被拒絕，因為不是模型為看板寫的）：session 工作資料夾內的絕對路徑變成相對於它的路徑；其他任何路徑（POSIX、`~/`、`$HOME/`、`%USERPROFILE%\`、`C:\`、UNC，或離開資料夾的 `../`）變成 `…`；URL 變成它的主機（有 userinfo 或沒有主機時是 `…`）；電子郵件地址和密鑰形狀的 token（`sk-`、`ghp_`/`gho_`、`glpat-`、`xox?-`、`AKIA`、JWT、`npm_`、`sk_live_`/`rk_live_`/`pk_live_`、32 個以上的十六進位字元，不論有沒有 `0x`、兩種大小寫都有的 32 個以上字母和數字的連續字串、`Password=`/`Pwd=` 和它的值）變成 `…`。

  超過一半是 `…` 的任務會被丟掉，而 8 個位置的最後一個寫 `(n hidden)`（標成已完成，所以沒有讀者把它算進未完成的任務）。客戶名稱無法用模式找出：這是已記載的限制，而下面隊友的規則限制了它。含空格的路徑和沒有 scheme 的單純 `host/path` 都不會被辨認。
- **標籤的單一關卡**。隊友讀得到的每個工作區標籤、分頁標籤、session 名稱、opened-by 和帳本行（線路上的看板和 presence、`tower` 訊息的工作區、確認請求的塔台名稱，以及遠端輪次或隊友 run 裡限定在綁定專案之內的工作區的 `tower_list` 和 `board_read`，還有隊友簡報），都要經過 `allyLabel`：先擦除，最後截斷。你自己的檢視保留原始文字。
- **單一寫入者**。主 agent 只有在那一行和它上一次寫的不同時才寫，並在 `/reload` 之後保留它的年齡。沒有手寫的覆寫：`board_set` 和它的 `auto`、`clear` 在 0.134.0 拿掉了。聊天者、被降級的主 agent，以及已交棒的主 agent（由接班者的檔案帶著清單）都不寫。

</details>

#### 到期

主 agent 的 `session_shutdown` 在 `quit`、`new`、`resume` 和 `fork` 時刪除它自己的產能檔，連同那一行，在 `reload` 時保留；重新載入的 session 仍會在它自己 quit 時刪除它。session 已不在運作、或不再是所在分頁的主 agent 的檔案，顯示為 `state: "ended"`，直到它最後一次更新後 30 分鐘，之後就完全不顯示。`idle`、Herdr 窗格不是 working、而且條目最後更新已超過 2 小時的運作中主 agent，會以 `stale: true` 顯示它（`board_read` 和塔台的簡報這樣說）：文字很可能不是它現在在做的事。值守（standing）主 agent 的條目永遠不會 stale：它看守一個沒有終點的系統，它的那一行說的就是那個系統現在的狀態。

<details>
<summary>細節</summary>

產能監看會刪掉不在運作、已 24 小時沒更新的 session 的檔案；讀者不刪檔案。舊版的 `<state dir>/board/` 資料夾從 0.134.0 起不再讀寫，留在磁碟上不動，和 0.131.0 的 `stash/` 一樣。

</details>

#### 擱著不動的已認領工作

主 agent 認領了工單卻擱著不做時，sb 會把它標出來，每段沒有變動的期間問它一次，一天最多一則訊息（[規格](specs/2026-12-24-claims.md)，`src/claims.ts`、`src/claimlook.ts`）。
已認領的工作是指：進行中、寫明工單或來自工作池的待辦，以及尚未開始、但主 agent 在本機持有其工單認領的待辦。

待辦本身有變化才算變動：狀態或負責者改變、有了證據或記下檢查結果、子 agent 開始或結束、綁定的分支有新 commit，或替它的工單送出車廂。跑了一輪、迴圈觸發、收到訊息、改主旨或備註、新設等待，都不算。
一天沒有變動，這項待辦就算沒在做，除非背後有下列任一項：

- 執行中或排隊中的子 agent，或執行不到一週的重型指令
- [資源隊伍](specs/2026-12-23-baton.md)裡的位置，等待或使用中都算，同一階段最多算一週：項目寫明待辦時只算給那一項；主 agent 自己的項目沒寫待辦時，算給它所有待辦；其他主 agent 的這種項目不算給任何待辦
- 還在路上的車廂，或還沒回答的老闆問題
- `blockedBy` 裡有待辦正在做，或以這裡的任一方式在等，即使同時另有一個已結束或到期的等待；尚未開始的待辦，則看同一張工單有沒有另一項待辦符合
- `waitsOn` 裡還沒結束的連結；`todo:` 連結要看那項待辦自己的情況，跨主 agent 也一樣
- 7 天內的 `until`，單獨設定或搭配名字、連結都可以
- 它在等的監看（執行期間），或它在等的迴圈（第一次觸發之前）

電腦睡眠，或主 agent 在等額度、裝置持有、重型工作名額或開著的對話框時，這一天的計時暫停；沒有 pi 在替這個主 agent 執行時也一樣：離開過的主 agent 回來後，還有剩下的那段時間。
連結、車廂、監看、前置待辦、隊伍裡的使用權或重型指令結束，以及取消這類等待，都會讓待辦重新計一天。沒寫待辦的使用權和重型指令，只在待辦最後一次變動後的一週內有這個作用。
其中有 sb 讀不到的，這項待辦就是「不知道」，也不問任何人：子 agent、車廂、問題、迴圈或 git 讀不到時維持一天，之後就當作背後沒有這一項。沒人讀得到的連結，只要讀不到就一直是「不知道」，並和仍未結束的連結一樣，在設定等待 7 天後問一次。再過一天連結仍讀不到，專案統籌會在清單裡看到這項待辦，標著 `behind a link nobody can read`；它不會因此被收回。沒寫待辦的老闆問題，以及因電腦時鐘往回調而落在未來的時間，也是「不知道」。

主 agent 會收到一則訊息，列出它的所有項目：沒在做的待辦；超過一週仍未結束的連結、沒有前進的車廂和隊伍裡的位置；它持有、但這裡的待辦都已結束的工單；接下一天還沒回答或註記的 link 等待。訊息只在兩輪之間送達，session 交接期間不送。`/reload`、重新啟動、分叉或輪替都不會重複送，也不會漏掉。
每一部分都把下一步寫成完整的呼叫，填好主 agent 自己的 id，不需要任何人確認。
待辦部分是整份清單一次回答的一個呼叫：`pool {action: "answer", keep: [{id, after, until?}], back: [id], why?}`：

- `keep` 表示主 agent 會做，以及它排在什麼後面。效力到指定的時間為止，最多 3 天；沒寫時間是一天。之後會再問主 agent。主 agent 連續兩次留下同一項待辦、期間什麼都沒變時，專案統籌會得知一次；沒有統籌時由塔台得知。
- `back` 立刻把它放進工作池，並附上理由。依下面的規則必須留下的，會附上各自的理由拒絕。
- 開始做，或給它上面那幾種等待，也算回答。在對話裡說的話不算。

每個 id 各自判斷，回覆會列出做不到的那些和理由。
工作池關閉時，訊息改為要求開始或設定等待，或向專案統籌說一聲（`call_peer`）；沒有別的主 agent 擔任統籌時，向塔台說一聲（`call_tower`，`why: "blocked"`）。

拿到訊息的那一輪之後，一天內既沒回答也沒變動的待辦，會回到工作池（`src/claimback.ts`）。
內容、驗證紀錄和分支跟著一起回去，項目的歷史寫明什麼時候、為什麼收回。主 agent 會得知一次，可以再認領。
以 `blockedBy` 相連的待辦，以及同一張工單尚未結束的待辦，要嘛一起回去，要嘛都不回去：主 agent 仍在處理的工單，沒有人能只認領其中一部分。已結束的待辦本身不牽絆任何人，但只要另一項待辦還依賴某個待辦，帳本就不會把它所 `blockedBy` 的待辦單獨移走；訊息會指出該拿掉哪個 `blockedBy`。
只要它自己的子 agent 或重型指令在跑、車廂在等待或行駛、有給老闆的問題沒回答，或其中任何一項讀不到，待辦就留下。session 交接期間也一樣。
工作池項目的副本如果已經歸別的主 agent，就既不保留也不交還：訊息會說現在是誰持有。
持有者交還某張工單的工作、手上又沒有其他部分時，server 釋放這張工單的本機認領，讓別的主 agent 可以開始。

待辦自己的 `metadata.ticket` 在來源端（依本機工作庫）已完成或放棄，而且一天沒有任何變動時，會自動結束，視為由工單結清。它的檢查不會標為通過，用 `pool answer` 的 `keep` 可以重新打開。重新打開過的，或這裡的帳本無法結束的，和其他待辦一樣詢問。只在標題裡提到的工單，則改在問題裡說明。

之後再有變動，或設定、取消一個算數的等待，就開始新的一段，到時會重新問。停滯提醒只在問過主 agent 後的一天內略過那項待辦；問不到的主 agent 仍會收到停滯提醒。sb 從不問子 agent。

主 agent 在 `board_read`、`/boss board` 和頁面上的那一列會寫 `no sign of work, 6 d`；主 agent 回答過要做、或 sb 看到在等的，另寫 `queued, 2 d (after the release)`。sb 判斷不了的待辦另寫 `1 more claimed, not known`；舊版 sb 的 session 則寫 `claimed work: not known`。隊友的裝置收不到這些。
有待辦新列入時，專案統籌會在清單的第四組 `claimed, not worked` 看到這些主 agent。第二次以名字設的等待到期、期間又沒有變動的待辦，會在那裡標出來，不再詢問主 agent；沒有統籌時，由工作區的塔台得知一次。一時不知道、後來又知道的待辦，不算新消息。
sb 不在來源端更動任何工單。
使用支援這兩個操作的 pi-team-work 時，`team_work` 的 `claims` 會列出使用者在工單系統裡停滯的工單，包括舊版 sb 裝置持有的；該工單的工作在池裡放了一天後，可用 `team_work` 的 `release` 把它退回 Todo。
專案統籌每天查一次 `claims`。

#### `board_read({ scope?, device? })`

待辦綁定工單時，檢查清單項目的 `ticket` 欄位會帶入待辦的 `metadata.ticket`；看板不會查詢工單標題、說明或狀態。
讀取時先去掉控制字元、格式字元和頭尾空白，只接受英文字母、數字、`-`、`_`、`#`、`/` 和 `.`，最多保留 40 個字元。編號為空或含其他字元，就不加欄位。
工單編號只留在這台電腦：一行送給隊友時只有主 agent 的名稱和完成數，`presence` 也不傳看板條目（0.134.0 之前，分享的 `board_set` 清單可以帶編號）。

`board_read` 預設用 `level:"list"`，每位主 agent 一行 JSON，列出名稱、種類、狀態、目前的工作與已完成數／總數。`counts` 列出工作池與等待的筆數。審查串另用 `thread` 讀取。聊天者仍只拿到 `towers`。
`level:"query"` 只列符合條件的行：`name` 與 `topic` 比對部分文字（`topic` 會比對主題的名稱、範圍，以及主 agent 自己的名稱），`repo` 比對程式庫名稱，`ticket` 比對工單編號。多個條件須同時符合，比對不分大小寫。沒有主題符合時，會傳回名稱與它共有字詞最多的主 agent，並附上說明這件事的 `hint`；連這樣的也沒有時，`hint` 會列出可以改試什麼。單給 `ticket` 仍是查工單負責人。
`level:"detail"` 加 `name` 讀取一列明細，可填完整名稱、session id（或至少八個字元且能唯一辨識的前綴），或隊友條目 id。`thread` 讀一個審查串；`only:"waits"` 讀等待清單，先列主 agent 自己未結的等待卡（`card`）；`wait` 只讀一筆。下列其他區段也用 `only` 指定：`towers`、`threads`、`logbook`、`capacity`、`jobs`、`pool`、`held` 或 `holds`。
`note` 說明遠端條目是資料。完整的 `local` 列包含每個運作中主 agent 的工作區、分頁、名稱、`kind`、狀態、`now`、`items`、`lineChangedSecondsAgo`（看板文字距上次變更的秒數，不是主 agent 多久沒工作）；沒有條目的運作中主 agent 只顯示它的名稱和分頁；閒置主 agent 的舊條目帶 `stale: true`，值守主 agent 的不會；`kind` 是主 agent 的種類（包括 `releaser`），取自 `sb_duty`，和 `tower_list` 讀到的相同，火車、已結束的條目，以及沒有發布種類的主 agent 為 null；`lead: true` 標示擔任專案統籌的值守主 agent（遠端輪次裡不會出現）；隊友的列沒有種類。設有 Straw Link 時，`remote` 列出隊友裝置（每個隊友裝置一列：`origin: "remote"`、團隊在這台電腦上的名稱、裝置的 id、短 id 和**取自名冊的**標籤、`online`、`boardSecondsAgo`，以及它的條目）。`only:"towers"` 取得 `towers`（0.83.0 之前 `boss_status` 給的內容：這個 session、這個工作區與它的塔台、主塔台與自動模式、每個分頁的主 agent 與種類，以及其他工作區的塔台；在遠端輪次裡和 `tower_list` 一樣限定範圍並清理），`only:"logbook"` 則取得 `logbook`（遠端輪次裡沒有：`recent` 是這個工作區最近一天的里程碑與報備，新的在前，`elsewhere` 是其他工作區仍有效的報備；見[帳本](#帳本)）。`scope` 是 `local`、`remote` 或 `all`；`device` 讀一個隊友（和 `tower_send` 的解析方式相同，所以未知或有歧義的名稱是一個錯誤，並列出候選者），並略過本機的部分。盒子有回報主 agent 的活動時間時，控制端的遠端看板列與 `link:<short>` 監看都會顯示 `activeMinutesAgo`，用控制端的時鐘計算距離最後活動過了幾個整分鐘。經過的分鐘數改變不會重送看板，也不會喚醒監看。遠端文字保留它的字元，但會失去控制和格式字元，並再截斷一次。

#### 在遠端輪次裡

在遠端輪次裡（任何層級），`board_read` 和 `tower_list` 都在允許清單上，而且只回答這次執行的寄件者本來就會收到的內容：`local` 只含 pane 資料夾在寄件者的團隊所綁定的專案之內的主 agent（寄件者的團隊綁定不同專案時，一個也沒有；已結束的條目沒有資料夾可證明，所以不列入），每個自動填入的條目照隊友所得到的樣子（名稱和完成數；它的 `kind` 是 `tower_list` 給同一次執行的那個詞），`remote` 只含那些團隊的看板，而 `tower_list` 只含那個專案和寄件者的團隊之內的工作區。`board_read` 的結果會和任何工具結果一樣，留在塔台之後各次執行的 context 裡；每一行遠端文字最多 120 個字元，放在 `origin: "remote"` 底下、說明文字之下。

#### 分享

分享是 `board` 訊息種類（`src/link/kinds.ts`）：ephemeral，送給整個團隊，來自任何成員，自成一個種類，所以較舊的客戶端會把它當成 `unknown-kind` 丟掉並繼續讀 presence。每筆條目是 `(entry id, workspace label, tab label, name, now, updated, items)`；自動填入的條目以主 agent 的名稱和完成數送出（`<name> (3/5)`），沒有任務文字也沒有項目；id 是 `sha256(device id ‖ session id)` 前 8 個位元組的十六進位，所以沒有本機的 session id 離開這台電腦。最多 24 筆條目（最新的在先），標籤和名稱 40 個字元。

<details>
<summary>細節</summary>

持有者在它 5 秒的 tick 查看主 agent 的那幾行（它們的產能檔），每個團隊每 15 秒一次（變動約在 20 秒內送出）：它送出 pane 資料夾在該團隊專案之內的運作中主 agent，條件是 `share` 為 `status`（`presence` 不送），看板和它上次送出的不同（以雜湊比較，不含 `ts`），串流（重新）開始或 epoch 改變，以及沒變動時每小時一次；最後一筆綁定的條目消失時，會送一個空的看板，清掉隊友的副本。拒絕這個種類的 relay（`unknown-kind`）只記錄一次，並放著不管一小時；不通知任何人。`ts` 每個看板至少增加 1。

</details>

#### 保存隊友的看板

持有者只在記憶體裡保留每位隊友最後的看板（relay 在下一次串流時會還給它）。離開名冊的裝置會立刻失去它的看板；離線超過 2 小時、或看板超過 7 天的，不顯示。看板永遠不會啟動輪次、進入收件匣，或到達主 agent、聊天者或 GUI。

#### 在老闆自己的頁面和 pi 裡

在老闆自己的頁面和 pi 裡（`src/boardview.ts`、`server/boardpanel.ts`、`gui/board.ts`；設計是 `docs/specs/2026-11-09-board-view.md`）。先前的規則，看板永遠不會到達 GUI，說的是隊友的看板，而它仍然成立：隊友的看板絕不在那裡顯示。

<details>
<summary>細節</summary>

這台電腦自己的看板則會顯示，所以老闆可以看到工作結束時有沒有清理掉那些行。網的快照以 `board` 帶著它（和 `yards` 一樣，它絕不送到 Straw Link、遠端輪次或 operate session；operate 表格拒絕 `board/**`）：依分頁順序，每個運作中的主 agent 一列（它寫過一行的話就帶那一行；沒有的話只有它的名稱和分頁），然後是每個 session 不是運作中主 agent 的行各一列，**只要它的檔案還在**（當掉會留下它；quit 會帶走它）（塔台的 `board_read` 仍會在 30 分鐘後丟掉已結束的條目）。

各列用和 `board_read` 相同的 `lineEntries` 和 `joinLocal` 建立，是原始的（老闆自己的檢視保留文字，如同 `board_read` 在遠端輪次之外那樣），並截到看板的上限（產能資料夾只有在裡面的檔案變動時才重新解析：檢查的是它的名稱、大小、時間和 inode）；一列帶有該行寫入的時間（`updated`），而不是它的年齡，所以快照只在看板變動時才變動。

主塔台的頁面在紀錄下方有**戰況板**區段（Geek 檢視叫*工作板*，鴉閣叫*管家手記*），折成一行（`12 lines (2 idle, 1 ended)`）；展開時，各列依工作區按分頁順序分組，已結束的排在最後。運作中主 agent 的名稱會開啟它的 session 頁面；一列所說的一切都以文字繪製。**詢問戰況**（Geek 與鴉閣叫*問進度*；運作中的主 agent）把固定的英文 prompt 以 steering 訊息的形式 post 到主 agent 的輸入，並顯示「Asked」60 秒。

**清除**從 0.134.0 起拿掉了：一行就是它的主 agent 的 todo 清單，一列會在主 agent quit 時隨它的產能檔消失。`board/clear` 回答 404，operate 表格仍拒絕 `board/**`。頁面上的工作池摺疊有**撤下**（[工作池](#工作池)）。

`/boss board` 把同樣的列印成文字，`/boss board log` 則印出帳本（[帳本](#帳本)）。禪沒有變。

</details>

#### 裝置產能

每個主 agent 用了多少點數、手上有哪些可接的工作，以及裝置的負載和預算，都寫在看板上，讓塔台或值守主 agent 看得到閒置的產能、停滯的主 agent，以及撞到模型額度而停下的主 agent（`src/capacity.ts`、`src/capfill.ts`、`server/capwatch.ts`、`server/capops.ts`；設計是 `docs/specs/2026-11-24-capacity.md`）。sb 只加總點數，不判斷一件工作值多少點。

<details>
<summary>細節</summary>

**點數。** 點數寫在 todo 本身的 `points` 欄位；sb 也讀得懂舊的 `metadata.points`（0 到 10；盒子的規則是後端 2、前端 1、不編譯的工作 0.5）。主 agent 使用中的點數，是它進行中、`owner` 為它此刻執行中 subagent 的 todo 點數總和（沒寫點數的算 1），再加上沒有任何這種 todo 指名的每個執行中 subagent 各 1 點；主 agent 本身不計點，沒有 todo 指名的運作中火車算 1 點。它可接的工作是 `blockedBy` 全部完成、owner 也沒在執行的 pending todo；其中最小的那張，是一個空位至少要容得下的點數。

**優先順序。** 建立或更新待辦時，在 `metadata.priority` 填入 `low`、`normal`（預設）、`high` 或 `urgent`。
要建立 `urgent` 待辦、把待辦升為 `urgent`，或在待辦仍是急件時更換 `metadata.ticket`，請在老闆親自開始的回合操作。`bossTurn: true` 表示這一輪是使用者在工作階段閒置時親自送出輸入而開始的；不是看最後一則可見文字是不是使用者寫的，也不代表使用者曾給過一般性的許可。自動回合跑到一半才送入的訊息不算。子工作者只認老闆後來從該終端機送出的提示，啟動時的任務說明不算。另一種證明是目前工作階段分支上，對該張工單最近一次成功的查詢（`team_work` start 或 pickup，或 `ttt` show）明列優先級為 Urgent。查詢結果沒有優先級就不算。轉達的請求、標籤或 shell 輸出都不算。請確認修改是否被接受。
輪替、交接、分工或接手時，只要從 sb 交給接手者的來源匯入，而且同一個 uid 在來源裡就是急件，便保留優先級。在工作池新發急件，由發件者提出證明；從待辦清單移入工作池，則核對原清單裡的急件。領件者可沿用 sb 在發件時核實的優先級。
排序從入列時間往前推算：低優先推一個時距，一般推兩個，高優先推三個。算出的時間越早越優先；相同時先比入列時間，再比編號，急件一律在最前面。
只有一項待辦真的要等另一項才能繼續時，才在派工前記下依賴關係。如果 `#7` 要等 `#2`，使用 `todo {action:"update",id:7,addBlockedBy:[2]}`。前置工作沿整條 `blockedBy` 依賴鏈，繼承等它的工作中最早的排序時間和最高的有效優先級，不會反過來傳。如果 `#7` 升為急件，`#2` 會繼承急件優先級，但 `#7` 仍要等 `#2`。互不依賴的待辦要各自設定優先級。呼叫 `subagent` 時，在 `item` 填入該筆未完成待辦的 UID 或 `<session8>#<id>`，將啟動綁到待辦。

處理排隊中的啟動前，先讀 `board_read {only:"priority"}`。只有當前的本機主 agent 能用它查看自己的待辦與啟動佇列，不能從這裡修改。省略 `scope` 和 `device`；用 `name:"#7"` 或待辦 UID 篩選待辦與號碼牌。把 `#7` 升為急件後，查 `#2` 或它的 UID，確認前置工作是否跟著升級。`own` 是儲存的優先級（沒設定就用預設值），`effective` 納入繼承來的優先級，`launch` 還會在老闆親自開始的回合把下限設為 `high`。`queued` 是號碼牌的優先級，包含原本的下限和已發布的待辦資料帶來的提升。下次讀取佇列時，若有相符的最新待辦資料，提升就會生效，不會改變 `queuedAt`，也不會啟動工作。`verified: true` 表示號碼牌所記的待辦編號與 UID 都對得上未完成的待辦，且號碼牌的優先級不低於目前的有效優先級。沒有 UID 的舊號碼牌無法從帳本更新。

啟動前先查 `blockers` 與號碼牌狀態。`ledger: "unavailable"` 不足以證明待辦已就緒。即使號碼牌已經不在，也要比對 `running` 是否有同名的工作者，不分大小寫。`running: null` 表示狀態不明，先查主機。如果號碼牌尚未核實，先核對待辦綁定與帳本。別用 `subagent` 試探、取消後重排來更新優先級，或重複啟動 `starting` 或 `running` 的工作。待辦就緒且沒有同名工作者在跑，才進入下一步。號碼牌是 `granted` 且仍在放行有效期內，或是 `waiting`、已核實且待辦的有效優先級為 `urgent` 時，用同一個名稱和 `item` 呼叫一次 `subagent`。各優先級中，只有有效優先級為 `urgent` 才能跳過有人值守裝置的紅燈閘門；`high` 仍要等放行，無人值守裝置也仍受預算限制。

**檔案。** 主 agent 自己的 session 依它的 todo 清單（連同它的看板行）與停機狀態寫 `<state dir>/capacity/<session>.json`，兩者任一變動就重寫，結束時刪除（`/reload` 不刪）。主要的 sb server 每分鐘一次、不經模型，把這些檔案和它看到正在執行的 subagent 合併，寫出裝置列 `capacity/_device.json`：點數、`config.json` 的 `capacity.budget`（沒設：照樣顯示數字，只是不標產能閒置）、1 分鐘負載平均與核心數、可接數與最小的可接點數、未完成的 todo 數、裝置是否無人值守，以及每個主 agent 的數字、停機與停滯標記。超過 5 分鐘的列不算讀數。

**在哪裡看得到。** `board_read` 指定 `level:"detail"` 時，所選主 agent 的 `local` 列才會顯示 `points`、`ready` 與 `paused`（`quota · resumes 16:02`）；`queued` 列出它排隊等紅燈解除的啟動請求（遠端輪次一律不給）。查整台裝置的數字請用 `only:"capacity"`（遠端輪次只列它看得到的停機主 agent）；`/boss board` 在標題下印出裝置那一行（`capacity 6 / 20 pts · load 0.24 / 32 cores · ready 5 · under 42 min · 1 paused`；滿載時再加上等級持續的分鐘數、撐住紅燈的讀數與啟動佇列，`red 12 min (swap +6.3 % RAM/10 min) · 4 queued (1 high, 3 normal)`），並在每一列附上數字，以及該主 agent 排隊中的啟動（`queued web-test`）；主塔台頁面的看板摺疊行與各列也一樣。隊友隨看板一起拿到它（見下文）。

**補給站。** 主塔台頁面把裝置列畫成托盤（`gui/supply.ts`、`docs/specs/2026-11-24-capacity-supply/spec.md`）：預算每 1 點一格，每個已部署的單位是一個橫跨它點數的方塊（名稱與點數來自裝置列的 `units`，只留在這台電腦上，從不進 `board_read`、連線、遠端輪次或 operate 切片），空格只在裝置被標為產能閒置時柔和閃動（減少動態或靜止時不動），加上可用格數，以及放待命工作的兵營；沒設預算時只畫已部署的方塊。摺疊行帶迷你格；每個主 agent 顯示它種類的徽記、它的單位方塊與可接件數（手機上是一行 `6 pts · 5 ready`，中文介面寫「6 點 · 可接 5 件」），額度停機旁有月亮，停滯的狀態字前有沙漏；最後是隊友裝置，在線或失聯，產能不明。鴉閣把它畫成燭火墓位、閣門、合上的棺木與盤旋的群鴉；Geek 保留純文字；禪完全不顯示。

**放行。** sb 不以數量擋工作者。在有人值守的裝置上（有人在場：沒有無人值守的 policy 檔），沒有預算會擋下 `worker`（只有滿載會：見下方的紅燈閘門），那裡的 `capacity.budget` 只用於看板、補給盤與產能通知。在設了 `capacity.budget` 的無人值守裝置上，只有當裝置列的點數（5 分鐘內的）、裝置上的保留量與這個 `worker` 子 agent 自己的權重都放得進預算，它才會出發：權重是主 agent 自己的 todo 中，`owner` 等於子 agent `name`（不分大小寫、去掉前後空白；沒有這樣的 todo，或它已完成時算 1）那一項的點數。出發時先寫下自己的保留（`capacity/_reserved/<id>.json`，一筆一個檔，寫好再改名就位，記下所屬的主 agent 與工作者名稱），再讀裝置列與加總，所以同一台裝置上同時派工的兩個主 agent 看得到彼此，被拒的那一筆什麼都不留。保留在出發結果回來後仍然算數，直到主 agent 讀到的裝置列顯示這個工作者正在該主 agent 底下執行（裝置列記著每個主 agent 取樣到的工作者，只存在本機），而且是在出發之後取樣的；讀到較舊裝置列的主 agent 仍然算它。出發失敗，或該輪結束時還沒有結果，保留立刻釋放；沒有任何裝置列顯示過的保留，在出發 10 分鐘後失效。裝置列沒有列出的主 agent（另一個 Herdr slot，或還沒取樣到），以及沒有新的裝置列時的任何主 agent，照樣在整台裝置上寫保留，並加上 pi-herdr-agents 登記中自己正在跑的工作者，因為沒有裝置列算到它們。預算在每次放行時從 `config.json` 讀取，所以改了不必重新啟動就生效；沒設就什麼都不擋（sb 自己沒有預設數字）。輕量、受 API 限制的工作者，它的 todo 可以只算 0.25 點。拒絕訊息：`sb: the device runs 1 of its 2 capacity points, 0.5 more held by launches it does not count yet: this worker needs 2. …`。隊友的 box 為它的控制者開啟的工作者（[見下](#為裝置開啟的工作者)）也通過同樣以 `capacity.budget` 計的放行，有人值守的裝置也一樣，而它的保留量算 box 自己的。控制者送給盒子的連結工作（[見上](#連結工作與證據查詢)）也一樣，用它宣告的 `points`（預設 1）；執行期間由它的工作池腳本認領 `script:job-<id8>` 計入這些點數，沒有空間時就在佇列中等。

**常駐主 agent 調整盒子的上限。** 有人值守電腦上的常駐主 agent，可以把連結中無人值守盒子的工作者上限，在盒子自己的 `capacity.budget` 上下 2 點以內調整，不必問老闆（老闆 2026-12-06 的決定；超過的仍歸老闆）：`capacity_adjust {device, delta, why}`，只在設好 Straw Link 的有人值守電腦上、對常駐主 agent 啟用（`src/capadjusttool.ts`），其他主 agent 的工具不會變多。sb 伺服器只接受本機 pane 標著 `sb_role=main` 與 `sb_duty=standing` 的主 agent，從不接受 run，而且對象只能是新鮮 `caps` 列出 `cap.adjust` 的無人值守隊友（`src/server/capadjustops.ts`）；它以排隊的 `tower` 種類的第八欄送出（`src/link/capwire.ts`），relay 不需要新種類。盒子用遠端停止的檢查接收它（本裝置無人值守、送件者是它目前以 `dispatch` 信任的有人值守成員、請求不超過 15 分鐘；`src/link/holdadjust.ts`），並存在 `capacity/_adjust.json`，格式為 `{base, delta, by: {device, label, main}, why, at}`（`src/capadjust.ts`）：上限是 base + delta，落在 [max(1, base − 2), base + 2] 之內（不低於 1；base 本身不超過 1 時沒有往下的空間），老闆設了 `capacity.max` 時也不超過它，所以重複呼叫不會漂移；`delta` 0 會移除調整，老闆改動 `capacity.budget` 則讓它作廢並刪掉檔案，所以改回原來的數字也不會讓它復活（讀不到 config.json 時不作廢任何東西）。盒子的塔台會在摘要裡收到一行安靜的紀錄，下次 run 時讀到，不會喚醒任何塔台：`cap 5 (boss 4, +1) by mac · standing: <why>`。每個讀預算的地方都讀調整後的數字：放行、盒子的工作者入口、工作池認領，以及裝置列，裝置列的那一行會寫出調整（`capacity 3 / 5 pts (boss 4, +1 by mac · standing) · …`），`board_read` 的區段也帶著 `adjust {base, delta, by, why, secondsAgo}`。呼叫者在 30 秒內拿到盒子的回答（`box-2 (k3f9qa) now caps its workers at 5 points (its boss's 4, +1).`，或附理由的拒絕），否則會被告知已送出，之後由它工作區的塔台身分以通知轉達回答。盒子的 `server.log` 記 `cap-adjust`，`link.log` 記 `cap-adjust-in` 及判定。

**紅燈閘門。** 在有人值守的裝置上，只要裝置列（5 分鐘內的）讀到 `red`，`worker` 的啟動就不會出發，而是在啟動佇列裡等（`src/capqueue.ts`；設計見 `docs/specs/2026-12-05-load-gate.md` §2）；green、amber、沒有等級的裝置列，以及沒有新的裝置列，都讓每個啟動照常出發，所以讀取失敗等同 green。裝置亮紅燈時，只要記憶體狀況還不容許解除紅燈，`writer` 就要排隊：可用記憶體低於 13 %、十分鐘內 swap 增量達 RAM 的 2.5 %，或 Linux 記憶體 PSI full avg60 達 2。已知的記憶體讀數都回到解除門檻後，即使 CPU 仍然滿載，作者也能出發。永遠不擋：todo 為 `urgent` 的啟動（它自己的優先級，sb 在寫入 todo 時已查核；或等著它的 todo 的優先級）、列車自己的步驟、reader、scout、planner、reviewer 與 visual tester、續跑（resume）、老闆與主 agent 自己的輪次，以及從本身就是子 agent 的 session 發出的啟動（`PI_SUBAGENT_ID`：它的上層在等它；紅燈時每一次都記一行 `admit-delegated`）。被擋下的啟動拿到一張號碼牌 `capacity/_queue/<id>.json`（所屬主 agent、工作者名稱、todo 與它未完成的前置工作、優先級、點數、入列時間），每個主 agent 每個名稱一張；拒絕訊息先寫出撐住紅燈的讀數（達到或超過解除門檻者），附上它的紅燈門檻與解除門檻，再寫紅燈怎麼解除、已低於解除門檻的讀數、記憶體讀的是哪個數字，最後是它的位置（`src/redwhy.ts`）：`sb: this computer is under full load (red for 54 min). Holding it red: swap grew 6.3 % of RAM (3 GB) in 10 min (red ≥ 5, clears < 2.5). Red leaves to amber once every reading stays under its clear figure for 10 min. Under their clear figures: memory available 19.2 %; load 6.7 on 14 cores (0.48 per core). Memory available is Node's process.availableMemory() (MemAvailable on Linux) as a share of RAM; … The launch of «web-test» (normal) waits as 2nd of 4. Do other work; …`；號碼牌若已綁定待辦，拒絕訊息會指明待辦與未完成的前置工作，並請主 agent 查 `board_read {only:"priority"}`。沒有 UID 的號碼牌沿用舊訊息，有未完成的前置工作時會加上 `It starts only after todo #1 is done`。優先級是 todo 的有效優先級，在老闆輸入發起的輪次裡至少是 `high`；之後用同一個名稱再呼叫，入列時間不變，優先級只會升、不會降。每次產能查看時，主要的 sb server 依上面的優先順序（時距 60 分鐘）發放號碼牌：red 時不發，amber 時每分鐘一張，green 時每次查看最多三張，而且 todo 還在等未完成前置工作的一律跳過（同一主 agent 另一張號碼牌啟動的前置工作，會站到等它的那張的位置）。紅燈遲遲不退時，等滿 60 分鐘清醒時間的號碼牌照樣放行，全裝置每 15 分鐘清醒時間一張，依同樣的順序取第一張（`admit-granted level=red why=maxwait`）：電腦睡著的時間不算，以 server 在兩次查看之間看到的為準（某次查看比它的間隔晚了超過一分鐘，或單調時鐘停住；見負載監測裡的清醒時間），重新啟動時也算（`_sent.json` 記的上次查看，距離重啟後第一次查看超過兩分鐘），記在 `capacity/_slept.json`，保留 14 天，最多 500 段，超過時把最舊的兩段合併（`server/awake.ts`；`docs/specs/2026-12-09-load-allocation.md` 的老闆決定 Q6），所以睡了三小時或闔著螢幕過一個週末前排隊的號碼牌，不會一醒來就放行，也不會因為睡著時牆上時間走過了 15 分鐘，醒來就再放行第二張。放行是一則給主 agent 的 `kind=capacity_grant` 訊息（`sb: «web-test» may start now; call subagent with that name within 10 min.`），從發出起按實際經過時間算，有效 10 分鐘。用同一個名稱呼叫 `subagent` 前，依上方「優先順序」確認待辦已就緒，且沒有同名工作者在跑。sb 在呼叫時會再檢查放行：同名的第一次啟動還在出發中時，第二次呼叫會被拒絕（`sb: «web-test» is already starting on its grant; …`）；放行後 todo 又多了未完成的前置項，也不會照放行出發，而是改回排隊並附上那段拒絕訊息。那次啟動進行中（最多 5 分鐘），號碼牌標記為出發中，伺服器不會再放行它，也不把它的放行算成沒用；啟動出發後號碼牌移除，啟動失敗則保留。訊息沒送到任何人的放行，在有效期間會重送，也永遠不算沒用。放行 10 分鐘沒用就回到佇列、保留原入列時間，第二次沒用則撤掉號碼牌，todo 完成或刪除時也一樣，並告訴主 agent 原因；主 agent 從 broker 的清單消失 5 分鐘，號碼牌就默默撤掉。佇列不會停掉執行中的工作。主 agent 可以用 `subagent_cancel` 按名稱撤回自己的票；已獲放行、尚未啟動的票也能撤回。如果同名的子 agent 正在執行，工具會照常取消該子 agent。下次檢查產能時，sb server 會把讓出的有效名額交給下一張符合條件的票。`server.log` 會記 `admit-queued`、`admit-granted`（等待的牆上時間 `waitedMs` 與清醒時間 `awakeMs`）、`admit-started`、`admit-dropped` 與 `admit-delegated`，`cli.mjs capacity waits` 從放行紀錄讀出各優先級的清醒等待時間。無人值守的裝置則維持它的點數預算。

**停機接口。** 撞到模型額度而停下的主 agent 自己寫不了看板，所以由它 session 裡的擴充代為標記：pi-agent-basic 在 pi 的行程內事件匯流排發出 `straw-boss:pause`，`{ v: 1, state: "paused" | "resumed", reason: "quota", until?: <epoch ms>, detail?: <at most 120 characters> }`（`detail` 至多 120 字元）；sb 不 import basic 的任何東西，收到後把該主 agent 標成停機，直到收到 `resumed` 或該 session 開始新的一輪。`/reload` 保留這個標記，停機中的主 agent 永遠不算停滯。

排定日後才做的 todo 可以設定 `metadata.until`（ISO 日期或日期時間；只寫日期時，從 UTC 午夜起算）。如果是在等人回覆，沒有預定日期，就把對方的名字填在 `metadata.waitsOn`，收到回覆後清除。名字只留在本機。兩者都設時，等待到 `until` 就結束；如果 `waitsOn` 是[連結](#waiting-on-board-links)，而且連結先達成，等待就提前結束。等待期間，這項 todo 仍未完成，但不算可接工作，也不會讓主 agent 被標成停滯。主 agent 有執行中的 monitor、執行中的子 agent，或會在自己那段時間內觸發的 loop，也不會收到停滯通知；自己設的 `boss_watch` 則只擋到那個看守第一次有變化為止（這三種在無人值守的裝置上都有限制，見下）。所以寫明在等什麼的待辦不必再延後提醒。pi-todo-monitor 的保管紀錄（`~/.pi/loops/monitor-v1/custody.sqlite`）裡沒有該 session 的任何工作時，monitor 就不再算數。其他情況下，主 agent 可以把提醒延後（[規格](specs/2026-11-28-stale-snooze.md)）：`boss_snooze { why, for?, watch?, todo? }` 延後 `for` 這麼久（`30m`，1 分鐘到 24 小時），或延到 `watch`（主 agent 自己的某個 `boss_watch` 鍵）送出下一次變化為止（最晚 24 小時），對象是整個主 agent，或未完成的 todo `todo`。同一範圍的新延後取代舊的；延後的 todo 仍算可接工作（要兩者都不算，就把它排到日後）。延後結束時，主 agent 若之後都沒動過，下一次查看就提醒；延到某個看守、而那個看守已結束的，以看守結束的時間為準。只有 sb server 有回應、而且由它執行這個提醒，回應回來時這個 session 仍是分頁的主 agent，產能檔也寫得進去時，`boss_snooze` 才記下延後（server 版本太舊，或是主要 Herdr 之外的 slot 的 server——它不執行提醒——都會說明，什麼都不記）。產能檔列出主 agent 帳本裡每一項未完成的 todo，不經看板自己那 200 列，所以每一項都能延後；超過 5,000 項時，檔案保留總數，列不下的 todo 算作尚未回應的工作，除非它們全都延後到現在之後（檔案先列最早到期的，並記下沒列出的最早何時到期）；單獨延後的 todo 一定在列出的範圍內。延後只留在這台電腦：主 agent 的產能檔在 `/reload` 後仍保留它們，`board_read`（`snoozed`，隊友的回合裡從不出現）、`/boss board`（`snoozed until 14:30: CI runs`）與主塔台頁面的各列都會顯示。

**旗標。** `under`：設了預算、點數加上最小的可接 todo 放得進預算，而且負載低於每核 0.7，持續 10 分鐘。`stale`：在無人值守的裝置上，手上有未完成 todo、什麼都沒在跑（沒有執行中的子 agent 或列車、點數用量為 0：指揮著工作的主 agent 永遠不 stale），而且 session 檔與看板條目都 30 分鐘沒動的主 agent，但窗格正在工作或對話框開著（窗格為 `blocked` 或 session 為 `waiting`）時不算停滯；其他裝置沿用上面的 2 小時規則，也有相同例外；手上有未完成工作卻沒有看板條目的主 agent，改以它最後一次動作起算。主 agent 本身會更早被喚醒（見「事件」）。看板的自動那一行只有整本帳都完成時才寫 `done`，不只看前 200 列。session 檔以它最新一筆、不屬於主 agent 收下停滯通知的項目為準（見下）。監看只在檔案變了時才重讀 session 檔尾端與產能檔，所以 20 個沒變的主 agent，一分鐘只花約 2 ms。這些時間是 `config.json` 的 `capacity.staleUnattendedMinutes`（30）與 `capacity.staleMinutes`（120），每分鐘讀一次。Herdr 窗格正在工作（`agent_status`）的主 agent 永遠不算 stale（無人值守的裝置有限制，見下）：它在動（2026-11-26；老闆：「herdr state 還在 working 的 agent 不必被詢問」）。讀得到裝置列的地方，以它的停滯標記取代看板自己的。`quota`：停機中。`device-silent` 由接收端判斷：最後一張看板有未完成工作、而且已離線，或看板帶產能卻超過 30 分鐘沒更新的隊友裝置。只算這台裝置自己在看的時間（老闆 2026-12-06；現場：這台 Mac 睡著，醒來時四台裝置在 05:50 被判沉默、07:51 升級，全是誤報）：兩次查看之間牆上時鐘比單調時鐘多走超過 3 分鐘（電腦睡過；這只在 Linux 上成立，它的單調時鐘睡著時會停，macOS 上 Node 的單調時鐘睡著時照走），或兩次查看相隔 10 分鐘（睡過，或 server 停住），就算中斷；這台裝置對那個團隊的中繼串流斷線時也不判（3 分鐘內重新連上則接續觀察，經常斷串流的中繼因此藏不住沉默）。之後離線的裝置要看滿 5 分鐘才算，舊看板要 30 分鐘；10 分鐘內重啟則接續原本的觀察。每次查看只讀兩個時鐘，不啟動任何程序；中斷時記錄 `capacity-observer-away`。在無人值守的裝置上，server 為每個手上有未完成 todo 的主 agent 記下 `capacity-not-stale` 與原因（`pause`、`line` 表示在隊伍裡有位置、`background` 表示有監看程序或已排定的迴圈、`working`、`dialog`、`watch`、`snooze`，或每個未完成 todo 都在等時的 `deferred`），只記一次，原因變了才再記：它讓沉默的盒子主 agent 能從日誌得到解釋，不改變任何規則。

**排隊中的 session 不算閒置。** session 自己或它的子 agent，只要在[資源隊伍](specs/2026-12-23-baton.md)裡有位置（等待、輪到了還沒接，或使用中）、在重型工作名額裡有位置，或有一個被紅燈擋下的啟動，就算在排隊（老闆 2026-12-25；只由 `src/queued.ts` 判定）。這樣的主 agent 不算停滯、不算產能閒置、不會被當成閒置叫醒，也不會列入收工清單；`boss_watch` 與看板顯示它在工作，並寫出排第幾（`2nd in line mac`），`capacity-not-stale` 的原因寫 `line`。閒置時間從它離開隊伍起算，但下文的掛起提醒不受此限。掛起的協調者保留排隊位置或尚未放行的啟動請求。掛起期間，別人可以先用它接不了的輪次，它的名次不變。有空可以輪到它時、排到隊首且掛起後已有別人用過一輪時，或距預約只剩 10 分鐘時，分頁就會重開；預約會保留到預約時間過後 5 分鐘。下一個就輪到它，或預約已這麼近時，協調者不會掛起。輪到後可回覆的時間從重開起算，即使裝置亮紅燈而延遲重開也一樣。正在排隊或等重型工作名額的指令仍需要原行程。主 agent 如果有一項可接的 todo，而它的每個位置都不是為那一項排的，它會聽到一次：`it waits 2nd in line mac; #7 "Fix the filter" does not need it`。有任何一個位置沒寫明是它清單上的哪一項時，sb 無法判斷，就不說。

**無人值守的裝置上，什麼能擋下提醒。** 那裡沒有人會注意到主 agent 停著不動，所以能擋下提醒的事比較少（老闆 2026-12-25）。啟用中的迴圈擋不住。執行中的監看從開始算起擋 60 分鐘；還沒有第一次變化的 `boss_watch` 從設定時算起擋 60 分鐘；已觸發的喚醒擋到處理完為止。Herdr 說正在工作的窗格，擋到它的 session 檔 2 小時沒有新內容為止；之後通知塔台與值守主 agent，不問該主 agent 本身。由迴圈或監看開始的回合，要真的做了事才算有動作（`ACTS`）。Herdr 重新啟動後以普通 pi 重開的工作者，從它 session 檔最後一筆起算，只再占一天點數，之後不算（日誌記 `worker-not-counted`）；宿主、pi 或 run 還活著的照常計算。

**沒人追問的等待。** 無人值守裝置上的主 agent，如果每一項未完成的 todo 都在等，而且至少一項只用文字寫在等什麼、沒有日期，todo 清單一天沒變時 sb 就會問，之後每天問一次：`capacity waits · main "api" · every open todo waits, and its list has not changed for 24 h · #3 "deploy the api" waits for "the duty main", … · is it still so? Finish it, date it (until), link it (waitsOn todo:, ticket:, car:), or ask the one it names`。通知給該主 agent 與這台裝置的值守主 agent。有日期，或有 sb 能追蹤的連結的 todo 不會列出。

**盒子的主 agent 也歸控制端的值守主 agent 管。** 無人值守裝置的政策檔如果設了 `delegate`，它的主 agent 需要什麼，也會通知那台裝置的值守主 agent，每次查看合成一則；超過對方保留的 2,048 字元時分成幾則：一段停滯的第一次通知、`under-30m`、`waits`、跑在別的模型上的主 agent，以及已經做完、可以請它關閉的主 agent（停了 2 小時，沒有未完成 todo、子 agent、排隊位置或車廂）。如果開啟主 agent 的裝置既不是盒子本身，也不是 `delegate`，這個主 agent 和它的接手者就不列入通知，名稱和待辦都不寫，也不計入總數。sb 會為每個排除的主 agent 記一次日誌，不會把通知改送給開啟它的裝置。主 agent 自己、它的塔台和盒子的值守主 agent 照常收到提醒。權限不變。沒有設 `delegate`，或那台裝置離線時，通知連同發現的時間留在 `capacity/_box.json`，等它回應時再逐一檢查。例如，主 agent 有新動作後，停滯通知就不再送；但如果還有產能可用，仍會送出產能閒置的通知。7 天後仍送不出去，sb 就丟棄通知，並在日誌記下原因（`src/server/boxnotice.ts`）。

**負載監測。** 主要的 sb server 每分鐘用一個 unref 的計時器取樣這台機器一次，只用 Node 內建功能，每次取樣都不啟動行程（`server/loadsampler.ts`、`server/load.ts`；設計見 `docs/specs/2026-12-03-priority-load.md` 的 §3 與 §8）。macOS 與 Linux 讀每核負載；Windows 的負載讀起來是 0，所以改用 `os.cpus()` 自上次取樣以來的變化，算出所有核心的忙碌比例。可用記憶體讀 `process.availableMemory()`，Linux 則讀一次 `/proc/meminfo`，同時得到 swap；macOS 則加總 `/System/Volumes/VM` 下 `swapfile*` 的大小，算出已配置的 swap（每 10 分鐘另用一次 `sysctl` 記錄已用量，只供比對）；另外也讀 server 自己的 CPU 占比、記憶體與事件迴圈延遲。讀取時丟出例外、不是數字、或這個平台沒有的讀數，一律視為未知：算作 green，並在每次 server 執行期間記一次 `load-metric-unknown`，寫出指標、平台和原因。下一次取樣到了而上一次還沒做完，就略過這一次。每次取樣都給裝置一個壓力等級（`src/capacity.ts` 的 `pressureOf`）：連續 2 次取樣達到每核 1（Windows 為忙碌 85 %）或記憶體低於 25 % 進入 `amber`；每核 2（忙碌 97 %）或記憶體低於 10 % 持續 3 分鐘進入 `red`。amber 要低於每核 0.85（忙碌 75 %）且記憶體達 30 %，持續 5 分鐘才回到 green；red 只會降到 amber，要低於每核 1.75（忙碌 90 %）且記憶體達 13 %，持續 10 分鐘。一個等級一旦進入，即使讀數馬上恢復也至少維持這麼久；讀數落在某等級的離開與進入門檻之間時，什麼都不變。要在一台 Mac 上試行較短的紅燈時間，只在這台 Mac 的 `<state dir>/capacity/load/red-trial-start` 寫入起始時間（13 位數的 Unix 毫秒時間戳記）。
從這一刻起算 168 小時，休眠和重啟也算在內。試行期間，紅燈至少維持 5 分鐘，所有讀數也要連續 5 分鐘符合解除條件。進入紅燈仍需 3 分鐘，swap 增量仍看最近 10 分鐘。
本機每日取樣檔只有試行期間的樣本帶 `redTrialStart`。檔案不存在、無法讀取、格式錯誤、時間未到或已到期，以及其他平台，都維持原本的 10 分鐘。
取樣器把壓力等級、連續高負載的取樣次數和各段持續時間的起點存入 `<state dir>/capacity/load/pressure.json`。重啟時，若上次取樣距今不到 10 分鐘，就沿用這些紀錄。若上次是紅燈，第一筆新樣本還沒到，啟動佇列也不會放行。若檔案不存在、損毀或已過期，就重新判定；第一筆讀數不算紅燈解除。每次取樣寫成 `<state dir>/capacity/load/<YYYY-MM-DD>.jsonl` 裡的一行 JSON（本地日期，保留 14 天）；`server.log` 在等級每次改變時與每 10 分鐘記一行 `capacity-pressure`，事件迴圈停頓超過一秒時記 `server-health`。清醒時間（`server/awake.ts`）：光看時鐘分不出睡眠，因為 Linux 的單調時鐘在休眠時會停，但 macOS 上 Node 的單調時鐘（`performance.now()`，CLOCK_MONOTONIC_RAW）在 Mac 睡著時照走。所以每個查看者（每分鐘的取樣、每分鐘的容量查看、每 2.5 秒的等待者、持有者 30 秒一次的心跳、實測名額用量的 procs tick）都把比間隔晚超過 60 秒的一步算成睡著或停住，不算清醒時間，除非這一步裡單調時鐘比牆上時鐘少走 60 秒以上（Linux），那就以它自己的間隔為清醒的部分；準時的一步算兩個時鐘間隔中較小的那個。在 Mac 上，代價是睡前最後一個間隔的清醒時間，以及超過間隔加一分鐘的停頓，都算成睡著：在等待、持有和紅燈通知上，兩者都只會讓放行或通知變晚，不會變早。不過對燈號來說，停住並不是睡著：遇到晚了的一步，取樣會比對 `os.cpus()` 每核的 CPU tick 時間，它在電腦睡著時停住、在程序卡住時照走，只有 tick（或單調時鐘）比牆上時鐘少走 60 秒以上的一步才算睡過；tick 也存進 `pressure.json`，重啟時一樣判斷，重啟時讀不到 tick 就不算睡過。容量查看本身跑超過間隔時，記一行 `capacity-look-slow`（`ms`、`everyMs`），因為它的下一步會被算成睡著。取樣之間若有一分鐘以上是睡著的，或重啟後的第一次取樣距離 `pressure.json` 裡最後一次取樣超過兩分鐘（`restart: true`），而這段時間電腦確實睡過，就記一次 `device-slept`（`from`、`to`、`wallMs`、`awakeMs`），之後那次取樣帶 `asleepMs`；那次取樣與醒來後 5 分鐘清醒時間內的取樣帶 `waking: true`，既不進入也不離開任何等級，所以所有東西同時醒來的負載（12-09：14 核上 365）維持睡前的等級，它們的事件迴圈延遲就是那段睡眠，不記 `server-health`。只是停住或單純重啟時，沒有任何取樣是剛醒，燈號立刻照算。睡前已撐住的時間（紅燈的 3 分鐘、等級的解除時間）醒來後重新算（`docs/specs/2026-12-09-load-allocation.md` 的 §4）。容量監看在最新取樣不到 5 分鐘清醒時間時（它的牆上時間扣掉監看看到的睡眠）讀它，而不再自己讀負載，所以裝置列帶有 `pressure`，裝置那一行會顯示 `amber` 或 `red`；server 自己睡醒後的第一次查看也維持睡前的等級，而不是寫一列沒有等級的裝置列，那會讀成 green，並結束重型工作名額的喚醒期。swap 增量是目前大小減去最近 10 分鐘的最低值（最多 11 筆）。增量達 RAM 的 2 %、大小達 RAM 的 50 %，或 Linux 記憶體 PSI 的 `some avg60` 達 10，也會進入 amber；三者都要分別低於 1 %、40 %、5 才能離開。增量達 5 % 或 PSI 的 `full avg60` 達 5 會進入 red；兩者要分別低於 2.5 %、2 才能離開。持續時間同上，單憑 swap 大小不會進入 red。到了 `red`，有人值守裝置的 `worker` 啟動會在啟動佇列裡等（見上方的紅燈閘門），下方的重型工作名額也會隨等級縮減。`cli.mjs capacity load [--since 24h] [--json]` 從取樣印出每小時的負載、記憶體、swap、各等級的分鐘數、睡著的分鐘數（不算進任何等級）與 server 的健康狀況；`cli.mjs capacity waits` 印出各等級的時數，以及各優先層級以清醒時間計的准入等待。

**重型工作名額。** 測試、建置、型別檢查或瀏覽器自動化在執行期間佔用這台機器的一個重型工作名額，所以同時跑好幾套測試也不會讓機器超額負荷（`src/heavy.ts`、`src/heavyslots.ts`、`src/heavyguard.ts`；設計見 `docs/specs/2026-12-05-load-gate.md` 的 §4）。`heavyOf` 解析 `bash` 或 `MonitorCreate` 的 shell 語法，不啟動行程。它先去掉 `env`、`sudo`、`xargs`、`npx` 等外層指令，再比對每道指令的程式與參數。引號裡的訊息、註解、只寫入檔案的 heredoc，都不會執行裡面提到的指令。命令替換與函式呼叫則會執行；交給 shell 的腳本也算，例如 `bash -c`、`eval`、用管線送給 `sh` 的 heredoc，或是在同一次呼叫寫入又執行的腳本。指令或腳本裡定義成函式的名稱（`name()` 或 `function name`）不是同名的程式：算的是函式本體，所以腳本自己的 `make` 不算建置，而 `command make`、`\make`、`env make` 和 `/usr/bin/make` 仍然算。解析失敗時，仍從原文找出可能的重型工作。比對表涵蓋：測試執行器（`vitest`、`jest`、`pytest`、`playwright test`、`go test`、`dotnet test`、`npm test`、`npm run test*` 之類）、建置（`tsc`、`vue-tsc`、`dotnet build`、`cargo build`、`make`、`docker build`、`next build`、`vite build`、`npm run build*`、`check*`、`typecheck*`、`lint*`），以及瀏覽器執行（`playwright` 的其他子命令、無頭 Chrome）。讀 `--version` 或 `--help` 與 `agent-browser` 不算重型工作；任何一段在提供服務、監看或等人操作的指令也整條都不算，因為它會在執行期間一直佔著名額（`npm run build && npm run start`）：開發或預覽伺服器（`next dev`、`next start`、不帶子命令的 `vite`、`vite preview`、`npm run dev`、`npm start`、`serve` 或 `preview` 腳本）、不帶 `-d` 的 `docker compose up`、`dotnet run`、`dotnet watch`、`cargo run`、`go run`、監看模式（`--watch`、`vitest watch`；`--watch=false` 不算監看）、`playwright show-report`、`show-trace`、`codegen` 或 `open`，以及任何 `--ui`；`config.json` 的 `capacity.heavy: { add, skip }` 以正規表示式加入或剔除片段。機器有 `min(cores / 4, memory GiB / 12)` 個名額，介於 1 到 8（`capacity.heavySlots` 指定數目，最多 64；0 關閉名額，正在等的指令這時不佔名額直接執行）。green 時全部生效，amber 少一個，red 只剩一個，每次查看都從裝置列讀取等級。名額縮減時不收回任何名額：持有者照常跑完，持有數降到生效名額數以下之前不會有新的開始。表格是 `<state dir>/locks/heavy/`：每個被持有的名額一個 `<k>.lock`，用列車閘門具名鎖的硬連結步驟建立，內容寫明持有者；每個等待者一個 `wait/<id>.json`。等待者每 2 秒（再加最多 0.5 秒）看一次，只有在工作順序中排進前面、名次不超過空名額數時才取空名額，老化步長為 10 分鐘（`orderKey`：`high` 減三步、`normal` 兩步、`low` 一步）；`urgent` 排第一，但仍要等空名額。資源隊伍中已開始輪次的持有者算 `urgent`，它為待辦啟動的子 agent 和 `turn run` 執行的程式也一樣；同一隊伍裡的其他人都要等它們。worker 的優先層級是 `SB_TIER`，由啟動腳本依准入結果連同 `SB_TODO`（它的 todo 的 uid）一起匯出：取它的 todo 的有效層級（等它的 todo 會把它往上拉），在老闆親自開始的回合裡至少是 `high`，子 agent 自己發起的啟動至少是該子 agent 本身的層級；沒有這個變數的工作階段是 `normal`。老闆親自開始的回合裡的指令（在子 agent 裡只算在其終端機輸入的提示，絕不算啟動簡報）、塔台的指令，以及這台裝置自己的塔台執行的指令，即使名額全滿也立刻取得名額，並算作持有者；別台裝置要求的盟友執行（ally run）則照常排隊。存活判定不啟動任何行程：持有者每 30 秒刷新它的檔案，一旦 `process.kill(pid, 0)` 失敗或檔案超過 3 分鐘未更新，就視為已死；持有者卡住期間檔案被接手的話，它照常跑下去，並在某次心跳發現該名額空出時把名額拿回來。等待者的某次查看比它 2.5 秒的間隔晚了 60 秒以上、持有者的心跳晚了 90 秒以上（以牆上時鐘或單調時鐘計），或某次初次查看發現裝置列已超過 5 分鐘、未滿 6 小時沒更新（即使睡著期間沒有任何持有者或等待者），都代表這台機器睡著或停住了（闔上螢幕、事件迴圈卡住），心跳與伺服器的裝置列也一樣。發現的那次查看或心跳會更新 `locks/heavy/wake`（沒有裝置列、或已有比裝置列新的標記時，初次查看就不標記，所以伺服器不在時只會安靜一分鐘；時鐘被調回後，比時鐘早不到一分鐘的標記算作現在，早超過一分鐘的算作沒有，再偵測到睡醒時就覆寫它），接下來 60 秒，每個行程的查看都不清除任何持有者或等待者（只要 pid 還活著就算數，不論檔案多舊），把 6 小時內的裝置列照它記的等級讀，不當成 green，而且不取名額，讓持有者先刷新、伺服器先寫出新的裝置列（設計見 `docs/specs/2026-12-09-load-allocation.md` 的 §4）。過了這一分鐘，只要主要伺服器的紀錄所記的 pid 還活著、而且標記之後還沒寫出新的裝置列，這些規則就繼續適用，最長到標記後 5 分鐘。老闆親自開始的回合與塔台的指令照樣立刻放行；超過 6 小時的裝置列讀成 green，這段期間過後，超過 5 分鐘的也一樣。重型的 `bash` 呼叫在 sb 的 `tool_call` 裡等待（狀態列顯示 `waiting for a heavy slot · 2nd of 3 · matched: dotnet test`；按 Escape 結束等待），持有名額直到它的結果出來，結果的開頭則是 `sb: waited 3 min 12 s for a heavy slot (red: 1 of 3 slots; ahead: train web #4).`；同一批的重型呼叫共用一個名額，因為 pi 會先跑完每個呼叫的預檢，才執行其中任何一個。重型的 `MonitorCreate` 會改寫成 `cli.mjs heavy run --class <c> --tier <t> --session <id> --name <n> --label <l> -- sh -c '<command>'`，它會等待（每分鐘一行 JSON 進度）、在自己的行程群組裡執行指令，並在群組存活期間持有名額；它從指令本身重新找出命中的規則，所以包裝不帶 `--matched <m>`。sb 放行的指令帶有 `SB_HEAVY_HELD`，所以在其中再啟動的重型指令不會取第二個名額。兩種改寫都直接改呼叫本身的輸入，並維持 pi-todo-ledger 契約認作 sb 的兩種形式（「sb's wrapper forms」，由 `tests/heavyguard-contract.test.ts` 釘住），所以 `tool_call` 處理器必須排在 sb 之前的 ledger，見證到的是代理寫的指令；若聽到 ledger 在 sb 之後才載入，會警告一次，請在 `settings.json` 把它排在前面。列車閘門的 `run` 步驟若指令是重型工作，先取具名鎖，再以 `high` 請求取名額，帶著 `SB_HEAVY_HELD` 執行指令，指令一結束就放掉名額，所以它的 verify 與輪詢不佔名額；具名鎖則持有到結果行為止。`cli.mjs heavy list [--json]` 印出持有者與等待者；`/boss board` 在裝置列下方印出 `heavy 3/3: web vitest (web-test, 4 min) · train web #4 (2 min) · 2 waiting`；`server.log` 會記下 `heavy-taken`、`heavy-bypass`、`heavy-released`、`heavy-lost`、`heavy-retaken` 與 `heavy-wake`（附上間隔）；`heavy-taken` 與 `heavy-released` 在牆上時間（`waitedMs`、`heldMs`）旁附上等待與持有的清醒時間（`awakeMs`，每次查看與心跳的清醒時間加總，規則同負載監測的清醒時間）。即使系統時鐘往回調，持有時間（`heldMs`，用量紀錄裡叫 `wallMs`）也不會短於已量到的清醒時間。讀不到的表格不擋任何東西，Herdr 之外的 pi 也不佔名額。

兩個工具收到 `bash /tmp/x.sh`、`sh x.sh` 或 `./x.sh` 時，sb 也會解析現有的本機腳本一次，不執行它。相對路徑以工作階段的資料夾為準；若前面有寫明路徑的 `cd`，就以它指向的資料夾為準。若 `cd` 只能由 shell 解析，仍以工作階段的資料夾為準。
最多讀 64 KiB，較大、二進位或無法讀取的檔案會略過，也不會追查腳本呼叫的其他腳本。腳本若透過 `cli.mjs turn run` 再次啟動自己，外層不會取名額，因為第二次執行會自己取。同一個腳本若既跑重型工作，又另排一輪，排那一輪時仍占著名額，所以請拆成兩個腳本。符合這次呼叫的 `capacity.heavy` `skip` 規則適用於整個腳本。

`bash` 呼叫等滿兩分鐘仍未輪到，就不執行並回報排到哪裡。同一則訊息發出的呼叫共用這兩分鐘，只累計等待時間。互動輸入、RPC 輸入，或 pi 留在佇列裡準備下一輪處理的訊息，都會結束這些呼叫的等待。
請在十分鐘內於同一個工作階段用 `MonitorCreate` 啟動同一個指令：包裝程式會沿用原本的排隊時間，自行等待；切換期間不會擋住其他排隊者。再用 `bash` 執行同一個指令也會沿用排隊時間。
沒有 `MonitorCreate` 的工作階段（多數子 agent 都是）不受兩分鐘限制：呼叫會等到有空名額或使用者傳訊息。

**已經通過的測試不必等。** 指令本來要等重型名額，或以 `turn run` 執行而要等輪到它時，sb 會先問 [`still-green`](https://github.com/wayne930242/still-green)：同樣的內容是否已經通過（`src/heavy/passed.ts`）。
如果通過過，指令就以 0 結束，並印出 still-green 的 `not run: passed …`。它不占名額，也不排隊，而且照樣算是完成了那項檢查。
只有從指令文字就看得出最後執行的是 still-green 0.2.0 以上版本時，sb 才會問：`still-green`、`npx still-green`，或是內容只有一個 still-green 指令、而且沒有 `pre` 或 `post` 腳本的 npm 或 pnpm 腳本。
參數裡有 `$variable`、外面包了 `timeout` 之類的指令、still-green 版本較舊、輸出到終端機，或超過 3 秒才回答，都算沒有問或沒有答案，指令照常等待。等到之後，still-green 會再判斷一次。在 Windows 上，或 `.npmrc`、pnpm 設定檔指定了 workspace 或別的 script shell 時，sb 不會問。

- 用 `MonitorCreate` 和 `turn run` 時，它必須是唯一的指令，前面最多只能有 `cd <folder> &&`，不能有管線或重新導向。`turn run` 帶了 `--at`、`--after` 或 `--carries` 就不問，因為它等待的事可能會改變測試的內容。這個 session 已經用同一個 `--key` 排在隊伍裡時也不問，因為別人可能正在等那一筆。
- `bash` 呼叫可以包含更多內容。裡面的重型指令最多三個，sb 會去掉重新導向、後面的管線和 `nice -n N`，再逐一詢問，全部都通過過才算數。最後一個重型指令之前，只能有 `cd <folder>`、`set -e` 之類的設定、變數指定，以及不會更改檔案的程式，例如 `echo`、`grep`、`head`、只做列印、刪除或取代的 `sed`，或 `git status`。有迴圈、函式、subshell、背景指令，或把輸出寫進 checkout 裡的檔案時，就不問。

接著，`bash` 呼叫會照原本的寫法執行，所以輸出和結束碼仍是它自己的，still-green 也會在裡面再回答一次。如果這段時間有檔案改變，測試就會在沒有名額的情況下執行這一次。

**同一項檢查還在跑。** 重型檢查還在排隊或執行時，第二次呼叫 `bash` 或 `MonitorCreate` 可能還沒占用名額就收到 `sb: not run`。
如果通知指出哪一次檢查還在跑，等它結束後，待辦若仍缺這項檢查，就再跑一次。
如果 sb 重試四次後，上一次的預約紀錄仍在清理，通知會請你重跑檢查。
只有 pi-todo-ledger 見證的執行結果才能算入待辦。

兩次呼叫都要在 sb 包裝指令前收到 pi-todo-ledger 的 `todo:attempt`，而且待辦、乾淨的工作目錄、提交版本與檢查步驟都要相同。
第一次呼叫必須來自同一個工作階段，或是這個工作階段針對該待辦直接啟動的子工作階段。
同層的子工作階段各跑各的，列車關卡、塔台和老闆親自發起的回合也都獨立執行。
可能改變輸入來源的指令也會分開跑，例如 `make -f - test < a.mk` 和 `make -f - test < b.mk` 讀取的建置檔不同。
清理預約紀錄的行程透過 `node:sqlite` 鎖住檔案。行程一結束，作業系統就會解除檔案鎖。
沒有符合條件的通知，或執行環境不支援 `node:sqlite` 時，sb 只照原來的名額規則處理。

看板的活動列和主 agent 的監看通知都會標出排隊順位與符合規則的指令，例如 `queued for heavy slot 2 of 3 (matched: dotnet test)`。子 agent 在等重型工作名額時，sb 會顯示它排第幾，不再通報停滯，也不催它收尾。主 agent 閒著，而且距離它上次回覆滿 50 分鐘時，sb 才用一則訊息列出所有還在排隊的子 agent、各排第幾、等了多久。這則通知是為了讓主 agent 的一小時提示快取不失效，不必處理。上次回覆已超過一小時、快取過期的主 agent，不會為此被叫醒。如果老闆沒有說話，也沒有別的事開始新的一輪，連發三則就停，因為第四則的花費已經高過重讀一次整段對話。子 agent 停滯後自己恢復時，sb 只留紀錄，不會開始新的一輪。如果排隊的是主 agent 自己的指令，產能監看不通報停滯（占著名額的也不算閒置）。每 50 分鐘的通知只發給該主 agent；窗格還在工作時先不發，等窗格不再工作，而且指令仍在排隊才通知。即使有一次沒讀到排隊紀錄，同一張票的通知也不會重新計時。離開佇列後，閒置時間從頭起算，即使指令還沒有任何輸出也一樣。

**暫停重型工作。** 電腦需要重型工作先停一陣子時（例如磁碟快滿了），主 agent、塔台或老闆可以用 `cli.mjs hold start --scope test|build|browser|all --why TEXT --until 12:30|2h` 開始暫停（`src/heavyhold.ts`、`src/server/holdcli.ts`）。從那一刻起，由程式對這台電腦的每個 session 執行：

- 被暫停擋下的 `bash` 呼叫會立刻被拒絕。拒絕的文字寫明是誰暫停的、原因和結束時間，並說明這是那個 session 的暫停，不是老闆的（老闆開始的就寫明是老闆；之後由別人延長的，也寫明是誰延長的），再給出辦法：用 intercom 請開始暫停的人放行，或改用能等待的方式執行。
- 重型的 `MonitorCreate`、`turn run` 和列車閘門的重型步驟會等待，保留原來的位置，並說明一次原因。不受這次暫停影響的其他工作可以先過。輪到了、正在等重型名額時遇上暫停，就回到隊伍裡原來的位置。列車步驟被暫停擋下時會先交還它的具名鎖，讓不受影響的步驟使用，執行前再重新取得。被擋下的項目沒有預估時間，等它的項目也沒有。已經在執行的工作照常跑完。
- 絕不暫停的有：輕量指令、部署或還原版本的指令（其中包含建置或測試也一樣），以及帶著老闆本人放行的指令，在塔台的窗格裡也一樣。塔台的放行在這裡不算，因為塔台可以自己開例外。
- 指令裡有程式、腳本或 `make` 目標的名稱就是 `deploy` 或 `rollback`（`./scripts/deploy.sh`、`make -C ops rollback`、`npm run -w web deploy`），或由發布工具執行部署或還原，才算部署或還原版本：`vercel`、`wrangler`、`netlify`、`fly` 和 `firebase` 的 `deploy` 或 `rollback`、`vercel --prod` 和 `vercel redeploy`、`kubectl rollout undo` 和 `restart`，經由 `npx` 或 `pnpm dlx` 執行也算。其他名稱（`deploy-check`、`deploy:docs`）、出現在別的程式後面的字（`ssh deploy uptime`），以及帶 `--help` 的呼叫都不算。
- `--until` 一定要寫，最遠 6 小時後，所以即使開始暫停的 session 已經不在，暫停仍會結束。`--disk 40G` 表示 sb 狀態資料夾所在的磁碟空出這麼多時提早結束；`--pressure 1` 表示記憶體恢復寬裕時提早結束（`2`：最多只是偏緊），依據的是[負載監測](#裝置產能)調降等級的數字。哪個條件先到就先結束，不需要任何 session 在場。結束時間是時鐘上的時間，重新啟動或電腦睡眠不會讓它消失或延後；已經結束的暫停，也不會因為磁碟又滿了而恢復。
- `hold except --session ID` 放行一個 session；加上 `--with TEXT` 時，只放行它含有這段文字的指令（至少 4 個字元），比對的是原本輸入的樣子，也比對 sb 實際執行的樣子。id 可以只寫開頭 8 個字元以上；這台電腦上如果有兩個已知的 session 開頭相同，就要寫完整的 id。開始暫停的人、塔台和老闆都可以放行，也可以結束暫停（`hold end`）。只有開始的人能延長（`hold extend --until`），同樣最遠 6 小時後。子 agent 都不能做，要請它的主 agent 處理；隊友的回合和連結工作也不能做。交接後的接手者可以代表它接替的 session。
- 可以同時有好幾個暫停，都記在 `<state dir>/locks/heavy/holds.json`。檔案讀不懂時不會擋下任何人，只記一行紀錄（`hold-unreadable`）。結束的暫停會在檔案裡留一天。
- `hold list`、`heavy list`、`turn list` 和頁面上的排隊清冊都會列出每個暫停。暫停開始時正在排隊的 session 會收到一次通知，結束時再收到一次，不會通知其他人。重型名額關閉時（`capacity.heavySlots: 0`）沒有東西可以暫停，`hold start` 會直接說明。

**依負載等級的工作數上限。** 排隊等名額的重型指令，在取得名額時也會依當下的負載等級設定它的執行器工作數（`src/heavycaps.ts`；設計見 `docs/specs/2026-12-09-load-allocation.md` 的 §1）：green 時是 `T`（[子代理宿主](#子代理宿主)的每項工作執行緒數，14 核心、3 個名額的機器上是 4），amber 時減半，red 時是 1。`bash` 呼叫的前綴在 `SB_HEAVY_HELD` 之後匯出這些變數，`heavy run` 把它們設進程式的環境，列車閘門的重型 `run` 步驟也一樣；共用同一個名額的呼叫沿用取得名額時的等級，已經開始的執行則維持原本拿到的數值。每種執行器拿到它會讀的變數：Vitest 是 `VITEST_MAX_WORKERS`、`VITEST_MAX_THREADS` 與 `VITEST_MAX_FORKS`（調低的池上限會帶上值為 1 的 `VITEST_MIN_THREADS` 或 `VITEST_MIN_FORKS`，因為 Vitest 2 與 3 的下限預設是核心數減一，而且不接受高於上限的下限），pytest 是 `PYTEST_XDIST_AUTO_NUM_WORKERS`，`cargo test` 是 `CARGO_BUILD_JOBS`、`RUST_TEST_THREADS` 與 `NEXTEST_TEST_THREADS`，`go` 是 `GOMAXPROCS`（它的 `-p` 與 `-parallel` 跟著它），`dotnet` 是 `DOTNET_PROCESSOR_COUNT`，`make` 是 `MAKEFLAGS` 與 `CMAKE_BUILD_PARALLEL_LEVEL`，另外都加上 `SB_JOB_THREADS`；`tsc` 與 `vue-tsc` 不設，藏在套件腳本後面的執行器或 sb 不認得的程式則全部都設。數值只降不升：工作階段已有且不高於上限的值保留，指令本身寫的指定（`VITEST_MAX_WORKERS=8 vitest run`）也保留，並記下 `heavy-cap-kept`。`bash` 的結果、監看器的輸出與列車步驟的記錄檔開頭會寫明設了什麼：`sb: red, so this run gets 1 worker (VITEST_MAX_WORKERS=1, VITEST_MAX_THREADS=1, VITEST_MAX_FORKS=1 and 1 more).`。老闆親自開始的回合與塔台不設上限，`capacity.jobThreads: 0` 會連同啟動時的匯出一起關掉。Jest 與 Playwright 不讀任何變數：專案設定可以讀 `SB_JOB_THREADS`（`workers: Number(process.env.SB_JOB_THREADS) || 4`）。

**實測名額用量。** 主要 sb 伺服器量測每個重型工作名額持有者實際用掉多少資源，資料來自擁有者登記處本來就每 10 秒讀一次的行程表，只多讀一欄（`rss`）（`src/server/slotuse.ts`；設計見 `docs/specs/2026-12-09-load-allocation.md` 的 §2）。量測 `heavy run` 或列車閘門時，直接從表中找出持有者 pid 的子孫，不另啟行程。`bash` 呼叫的持有者是它的 pi，而 pi 的子孫還包括它的 MCP 伺服器與監看器，所以這個呼叫的前綴另外匯出 `SB_HEAVY_ID=<holder id>`，名額也標成這一類（`tree: "marked"`）；帶著這個 id 的行程經由登記處的標記快取找出，每個行程只讀一次（`ps -E`，而且只讀那個 pi 底下的行程）。它的行程樹是有這種行程的每個呼叫的 shell，加上該 shell 底下的全部行程，絕不包括該 pi 的其他子行程。macOS 不顯示 Apple 自家程式的環境變數，所以只執行這類程式的呼叫找不到：只會少算，不會多算。每個持有者每次 tick 記下：行程數、整棵樹加總的 RSS 與 CPU 秒數（已離開的行程保留最後一次看到的 CPU），它們的峰值，最近一分鐘清醒時間用的核心數，以及清醒持有時間：每次 tick 依負載監測的清醒時間規則加上它的清醒時間（距上次超過 90 秒的 tick 不加，除非單調時鐘停住），所以睡眠不會加任何時間。有東西被持有時，每分鐘寫一次 `<state dir>/capacity/_heavy-usage.json`；持有結束時，`server.log` 記一次 `heavy-measured id= label= class= session= tree= awakeMs= wallMs= cpuS= peakRssMb= peakProcs=`；名額檔有記錄工作執行緒上限時才附上 `cap=`。檔案過期但還在、而且 pid 仍活著的持有者（睡醒之後）不算結束。`/boss board` 與 `cli.mjs heavy list` 會顯示用量（`heavy 1/1: web vitest (web-test, 42 min awake, 6.3 cores, 7.1 GB, 31 procs)`）；超過 2 分鐘的用量檔不顯示。用量檔、這一行與記錄裡都不寫任何行程名稱：標籤取自名額表。

**睡著的持有者。** 卡住的測試，或在等網路、等另一台電腦的測試，佔著一個它沒在用的重型工作名額。持有者的整棵行程樹連續 10 分鐘用不到 0.05 個核心時（量測方式同上），名額就借出去（`src/server/slotuse.ts`、`src/heavyslots.ts`；設計見 `docs/specs/2026-12-09-load-allocation.md` 的 §2）：

- 讓下一個等待者先進來，每個睡著的持有者同時只換一個。睡著的醒來繼續工作時，兩個都跑下去：這時總數比上限多出借出的那個名額，回到上限以內之前不再放人進來。server 要到下一次查看行程時才會知道，大約晚 10 到 30 秒。session 還在用舊版 sb 的等待者不知道有借出的名額：它排在最前面時不會用，後面的也不會越過它。
- 有人在等的時候，持有者的 session 和它的主 agent 會收到通知，每次持有只通知一次：睡了多久、它的標籤、比對到重型工作表的哪一項（`Program: npm test`），以及它的行程，列出 pid、程式與 CPU 時間。命令列可能含有密碼，所以不寫。sb 聯絡不到的 session，1 分鐘後再試，接著隔 2、4 分鐘，依此加倍，最長每 30 分鐘一次。sb 不會結束任何東西。
- 電腦睡眠的時間不算。sb 看不到持有者的任何行程、上次查看之後才出現的程式正在跑，或連續兩次查看都有行程在等 CPU、磁碟或記憶體時，也不算睡著。量測結果不存在、超過 2 分鐘或讀不出來，就不借出名額；server 重新啟動後，10 分鐘重新算起。
- 有些程式把工作交給自己行程樹以外的行程，所以行程樹沒有動靜不代表什麼。樹裡有這種程式在跑時，持有者就永遠不算睡著，真的卡住也一樣：容器的用戶端（`docker`、`docker compose`、`buildx`、`podman`、`nerdctl` 和 Apple 的 `container`）、虛擬機裡的指令（`limactl`、`colima`、`orb`）、所有 `java`（Gradle 在常駐行程裡建置，而它的用戶端看起來和 Maven 的一樣）、`dotnet`、`xcodebuild`、`simctl`、`bazel`、`buck2` 和 `sccache`。清單在 `src/heavy/outside.ts`。測試如果透過 socket 請這台電腦上的容器或資料庫做事，樹裡看不到這種程式，就可能被當成睡著。
- 列車閘門的名額不借出，因為專案可能靠這些名額擋住自己的其他重型閘門。它的 session 和主 agent 照樣會收到通知。正在等待的閘門則可以是被放進來的那一個。
- 一個指令在等某條[隊伍](#資源排隊)時，輪到的程式如果用它的名額執行，就是那個名額的借用者，記在 `<state dir>/locks/heavy/lent/`；這個名額不再借給別人。

`/boss board` 和 `cli.mjs heavy list` 會在持有者的用量後面加上 `asleep 14 min, slot lent`（列車閘門是 `slot not lent`），頁面上的名冊也一樣。`server.log` 記一行 `heavy-asleep id= slot= label= session= asleepMs= lent= told= of=`，聯絡不到 session 時記 `heavy-asleep-untold`。

**事件。** 進入一個旗標時，發一則通知（`capacity <flag> · main "<name>" · <numbers>`）給負責該主 agent 工作區的塔台（找法同停滯監看；隊友裝置的則給主塔台；從 0.135.0 起，`quota` 暫停與它的恢復不需要塔台做什麼，只在沒有值守或持有的主 agent 收下時才給塔台，或 `towerRuns.direct` 是 `false` 時），並發一則 `kind=capacity_notice` 訊息給這台裝置的值守主 agent（若有），`under`、`stale` 與 `waits` 也發給該主 agent 本身，除非它的 Herdr 窗格正在工作或有對話框開著。只有負責該工作的主 agent 會收到[授權指示](specs/2026-11-26-just-in-time-prompts.md)：這一輪在本機執行、有操作介面、老闆在線且自動模式關閉時，用 `ask_user_question` 詢問一次。其他情況則用 `call_tower`（`why: blocked`、`boss`）登記一次新請求，值守主 agent 一律採用這種方式。由其他裝置接管時仍依接管指示處理。若同一次檢查已因取得執行名額或收到停滯通知而叫醒負責的主 agent，`under` 就只發給旁聽者。產能閒置會對每個最小可接 todo 放得進的主 agent 各發一則，停滯只對手上有未完成 todo 的主 agent 發。停滯通知會列出尚未回應的 todo（`capacity stale · main "api" · 2 open todos unanswered: #3 "deploy the api", #5 "review the docs" · no recorded session or board activity for 16 min · …`；延後結束後，前面先寫 `its snooze ended at 14:30 ("CI runs")`），主 agent 自己那份的最後說明怎麼延後（`· or snooze this reminder: boss_snooze {why, for: "30m"}; …`）。閒置的主 agent 若手上有現在就能做的未完成 todo（不等任何人、連結、日期或其他未完成的 todo），會在最後一次動作 15 分鐘後（它的那段時間更短時以那段時間為準）被喚醒。這次喚醒只送給它自己。只要它現在能做的 todo 沒變，不論這中間它做了什麼、查看看到什麼，每次間隔都是上一次的兩倍，最長到它的那段時間；第二次喚醒也會送給它的塔台和值守主 agent：10 小時內最多喚醒 7 次，無人值守的裝置最多 20 次。一次查看最多喚醒三個主 agent，閒置最久的優先，任何負載等級都一樣：紅燈不會擋住喚醒，因為電腦可能大半夜都亮紅燈（紅燈結束後 `capacity recovered` 也會再喚醒一次，同樣每次查看最多三個）。延後結束會立刻喚醒，每次延後只一次（以 server 第一次看到的結束時間為準，之後看守再有訊息或 server 重啟都不變）；那則通知送出後，這次延後的結束就不再影響通知對象。收到停滯或紅燈解除的提醒，不會重算這段時間：通知在主 agent session 檔裡的那一筆（server 的訊息，`kind=capacity_notice`），以及主 agent 在那一輪有實際行動或收到真正輸入（使用者訊息，或不是這則通知的 intercom 訊息；擴充套件的 context 不算）之前寫下的東西，都不算動作。實際行動（`ACTS`，`src/server/worked.ts`）是改 todo 清單、啟動工作者、編輯檔案、認領、送車廂，或傳訊息給別人；讀取資料和 `bash` 都不算。檔案尾端已讀不到的動作，沿用最後一次知道的那個。窗格正在工作的主 agent 永遠不算停滯，不論這些標記怎麼寫。同一個主 agent 或裝置的多數旗標，30 分鐘內最多通知一次（停滯：每段時間一次）。額度暫停若有恢復時間，`capacity/_sent.json` 會保留通知紀錄到恢復時間與送達後 30 分鐘兩者中較晚者，但最久只留到送達後七天；重啟也不重發。恢復時間若改變，就另發通知。若未指定恢復時間，觀察到暫停期間會保留 `quota-open` 標記；確認暫停解除，或整天沒再看到該主 agent，才清除標記。額度暫停解除時，恢復通知送達後會清除該 session 的額度通知紀錄，所以下一次暫停即使恢復時間相同也會通知。沒人接的通知下一分鐘再試。裝置在第一則 `device-silent` 通知之後仍沉默 2 小時，會升級一次，送法相同：`capacity device-silent-2h · device "<label>" (<short>) · still silent 2 h after the first notice at 14:02 · … · needs the boss`；主塔台把 `device-silent` 通知轉給有主 agent 與該裝置合作的那個工作區的塔台，找不到這樣的工作區就為老闆記一筆等待，升級則是給老闆的等待。這些標記重啟後仍在，沉默結束時清掉。一段沉默直到再聽到那台裝置為止都是同一段：其中只發一則 `device-silent` 通知，這台裝置睡醒或重啟也一樣；2 小時從那則通知與這台裝置最近一次觀察中斷兩者中較晚的時間起算。主 agent 在它自己那則 `under` 通知之後 30 分鐘仍然產能閒置，這一段閒置會升級一次，發給它的塔台與值守主 agent：`capacity under-30m · main "<name>" · still under 30 min after its notice at 10:11 · … · ask it to dispatch or say why`（窗格正在工作或對話框開著時，通知會請兩邊都別問）；其餘情況下，值守主 agent 在下一則通知時若看到同一個主 agent 仍然閒置，就直接問它，沒有派工跟上就呼叫它的塔台，塔台也會去問它。這 30 分鐘由 sb 計時，標記重啟後仍在（10 分鐘的持續期從新的裝置列讀回），主 agent 不再閒置時清掉。隊友裝置上停機的主 agent 也算（2026-11-26，[值守規格](specs/2026-11-26-standing-prompt.md)；現場：box 2 的主 agent 用完模型額度停了 3 小時，這裡沒有人知道）：它看板的產能列以條目 id 列出停機的主 agent，所以監看會為每一個發出 `quota`（`capacity quota · main "<name>" · device "<label>" (<short>) · quota · resumes 16:02`），給這台裝置的值守主 agent 與主塔台；停機解除而它的看板仍有這個主 agent 時，再發 `resumed`。這個旗標以裝置與條目為鍵，不含團隊，所以同屬兩個團隊的裝置只會通知一次。

**紅燈解除時。** 裝置壓力從紅燈降到黃燈或綠燈時，sb 會把 `capacity recovered` 直接送給閒置的主 agent，條件是它沒有執行中的子 agent，而且至少有一項 todo 現在能派工。塔台不收副本；隊友持有的裝置也不發這則提醒。還在等人、還沒到指定時間、前置工作還沒完成的 todo 都不算。用 `boss_snooze` 延後整個主 agent 的提醒，就不會喚醒它；只延後一項 todo，其他可派工的工作仍算。每次紅燈解除，每個主 agent 最多被喚醒一次；喚醒過一次後，要等它可做的工作有變動，或過了一天，才會再收到之後解除的通知。一次查看最多喚醒三個主 agent（停滯提醒也算在內），閒置最久的優先；其他的在之後幾次查看接著喚醒。如果它在同一次檢查已收到啟動許可或派工提醒，就不再通知。若未送達，sb 會等下次確認裝置不是紅燈時重試，但主 agent 必須仍符合條件，而且自紅燈解除後還沒有動作。

有人在等名額時，若指令沒有睡著、已占用名額滿 20 分鐘清醒時間，sb 也會通知該工作階段及其主 agent 一次。列車閘門和跳過排隊的指令除外。
通知列出持有者的 pid、持有分鐘數和等待人數。若是 `bash` 呼叫，pid 就是 pi 工作階段本身，通知會說明。server 分不出指令沒有輸出還是輸出被重新導向，因此只看時間，不停止指令，也不借出名額。

**紅燈拖太久。** 這台裝置的紅燈撐滿 30 分鐘清醒時間（容量監看看到的睡著時間不算，和紅燈閘門的最長等待一樣：通知讀的是監看記在記憶體裡的清單，所以 `capacity/_slept.json` 沒寫成功時（例如磁碟滿了），那段睡眠也不會算成清醒），sb 就通知主塔台一次（`server/rednotice.ts`；老闆 2026-12-09）：撐住紅燈的讀數（寫法同拒絕訊息），以及常駐記憶體最多的程序，最多八個，各附 pid、程式名（程序標題，或直譯器加上腳本檔名；絕不列參數）、大小，以及認得出來時的歸屬：從它的 cwd、它的命令列或上層程序的命令列找到的 worktree（`.herdr/worktrees/<repo>/<branch>`）或某個在線 session 的資料夾。容器 VM（OrbStack、Docker）只顯示成一個程序，通知會註明那是裡面所有容器的記憶體。通知跟產能查看並行，產能查看從不等它：每則通知只跑一次 `ps`，並讀一次前幾名程序的 cwd（macOS 用 `lsof`，Linux 讀 `/proc`），兩者都有時限；沒有主塔台時一次也不跑；Windows 不列程序。它的標記 `capacity/_red-notice.json` 留到讀到一個已知且不是紅燈的等級為止，所以重啟不會重發，下一次紅燈要再撐滿自己的 30 分鐘才通知；沒人收下的通知 10 分鐘後再試。`server.log` 會記 `capacity-red-told`、`capacity-red-untold`、`capacity-red-cleared`。sb 不停掉任何執行中的東西。

**在線路上。** 只有名冊上每個隊友最新的 `caps` 都列出 `board.capacity` 時，`board` 訊息才把裝置列當第二個欄位帶上（舊版會拒收兩個欄位的看板，所以它拿到的是只有一個欄位的看板）：以百分之一為單位的數字和時間，以及用看板本來就帶的條目 id 指出的停機主 agent，限於該團隊拿得到的條目。這種看板至少每 10 分鐘送一次，讓隊友分得出沉默的裝置和安靜的裝置；決定要不要送的雜湊不計讀數時間與負載。隊友那一列在 `board_read` 裡以 `capacity` 帶著它。

</details>

#### 資源排隊

共用的機器或資料庫有一條隊伍：前一個結束，下一個就開始，sb 不向任何人保證幾點輪到。工作準備好就加入隊伍；需要等其他工作時，用 `--after <entry>` 指明那個項目。有老闆、客戶或部署時段訂下的時間限制時，才用 `--at 08:00` 預約；sb 不會因為預約的理由而拒絕時段（`src/lines.ts`、`src/server/turncli.ts`；設計見 `docs/specs/2026-12-23-baton.md`）。加入的人要給一個預估範圍和一個上限。排隊是自願的：沒有排隊的指令，sb 不會拒絕。隊伍和待辦的順序或狀態無關：項目有對應的待辦時會寫明是哪一項，但從不更動待辦。

    cli.mjs turn run --line box2 --what "MP-1 gate" --est 10-20m --cap 30m --key gate -- PROGRAM ...

把它放進 `MonitorCreate`：這個行程會等到輪到自己、執行程式、交給下一個，然後結束，所以不必送 START 或 END，等待期間也不耗用 agent 的回合。

無法用一行指令完成的工作（UAT、開發伺服器、中間要做決定的步驟）自己加入隊伍：

    cli.mjs turn join --line box2 --what "MP-1 UAT" --est 20-40m
    cli.mjs turn start      # 輪到時，由 sb 喚醒 session 後執行
    cli.mjs turn end        # 交給下一個

隊伍歸塔台管，平常什麼都不必做。它用 `tower_line` 調整順序、暫停、同時使用的數量或上限，用 `board_read {only: "lines"}` 查看每條隊伍。

<details>
<summary>細節</summary>

**選項。** `--line` 是 1 到 32 個 `a-z`、`0-9` 和 `-`；第一次有人排隊就建立這條隊伍。`--est` 是範圍（`10-20m`、`90s-5m`）或單一數字。`--cap` 是程式執行多久會被停止，從程式開始算起，只計電腦醒著的時間；沒寫時，用預估上緣的 1.5 倍。`--key` 是重複工作的名稱，用來記錄實際時間和保留位置；沒寫就用 `--what`。`--after` 可以是另一個項目的 id、時刻（`08:00`：下一次到這個時刻，或 4 小時內剛過的那次），或日期加時間；條件達成之前，其他項目可以先走。`--at` 則是預約開始時間（見下文）。程式從 `PATH` 尋找；相對路徑從 `turn run` 啟動時的資料夾算起。

**項目的歸屬。** 主 agent 的項目，優先層級、標題和 uid 取自它自己進行中的待辦：清單裡第一個沒有其他負責者的，在 `bash` 或 `MonitorCreate` 呼叫開始時讀取。子 agent 的項目取自啟動它的那項待辦的優先層級和 uid，加上子 agent 的名稱。沒有待辦時，優先層級是 `normal`（`--urgent` 仍會排到最前面）；沒有名稱的項目以它的 session 列出。sb 把這些放進呼叫的環境變數（`SB_TURN_TODO`；子 agent 則是 `SB_TIER` 和 `SB_TODO`），程式看不到 `SB_TURN_TODO`。

**專案的歸屬。** 排隊項目屬於它的 session 所在的專案：主 agent 以自己執行的資料夾為準，子 agent 以啟動它的主 agent 為準，不管指令在哪裡執行。sb 用 `SB_SESSION_PROJECT` 傳遞這個值。只有一般 shell 等沒有運作中 session 的呼叫，才以指令所在資料夾的專案為準。linked worktree 屬於它的儲存庫；另外複製的儲存庫則是獨立專案，用自己的名稱。專案只決定一件事：哪位統籌可以調整這個項目的順序。

**印出什麼。** 自己的位置、目前誰在用和用了多久，以及預測範圍（前面所有項目的下緣與上緣各自加總）：開始時、位置改變時、每分鐘，以及輪到自己時各印一次，格式是監看讀得懂的進度行。這些都寫到 stderr，程式的 stdout 不受影響。

**停止之前。** 隊伍裡只有上限會自行停止執行中的使用權，而且只停指令。上限前 5 分鐘（上限較短時為上限的五分之一），`turn run` 印出程式即將停止和停止時間，server 也把同樣內容送給它的 session，session 可以向塔台要求提高上限，或在合適的地方自行結束程式。上限被移動時，在新的上限前會再說一次。程式在上限時收到 SIGTERM，4 秒後收到 SIGKILL。以 join 取得的使用權到上限只會詢問、絕不停止；暫停不會停止執行中的使用權；重啟 sb server 一個也不影響，因為使用權寫在檔案裡。`/reload` 和老闆的**停止**會立刻結束程式。

**結束碼。** 程式自己的結束碼；到上限是 124；項目併入另一次執行，或同一個 session 的另一個 `turn run` 在期間取代了它的位置，是 125；用法錯誤是 2；找不到程式是 127；被停止是 143；隊伍的檔案讀寫失敗，`--after` 會形成循環，或預約被拒絕，是 1。程式沒有執行時，絕不會回 0。

**何時交給下一個。** 程式和它啟動的一切都結束時；程式自行結束但留下行程時，最多再等一分鐘（見下文）。到上限、被停止、有人用訊號殺掉程式，或 `turn run` 自己死掉時，會先結束全部行程：先送 SIGTERM，4 秒後送 SIGKILL。下一個每 2 秒查看一次，所以 5 秒內就會開始。前面還有三個以上，或隊伍暫停時，改成每 15 秒查看一次，免得隊伍一長就拖慢電腦；因此在暫停或暫停令結束、自己的 `--at` 或 `--after` 條件成立，或前面幾個同時離開之後，最多約 18 秒才會開始。程式在自己的行程群組裡啟動的東西也算在內，例如 GNU `timeout`、`heavy run` 和火車閘門建立的群組（`src/procs/family.ts`）：`turn run` 在啟動後不久讀一次行程表，之後每 5 秒讀一次，把這些群組寫進使用紀錄。要結束時先全部暫停（SIGSTOP），免得在查看和送訊號之間又有行程啟動新的。訊號只送給最近一次成功讀取的行程表證明屬於這個程式的群組，或在 `turn run` 仍以子行程持有程式時，直接送給程式本身。`ps` 失敗時，上一次的結果可沿用一分鐘。

**程式留下的行程。** 程式自行結束時，不論結束碼為何，留下的行程都不會被停止。使用權最多等它 60 秒，上限先到就以上限為準，然後交給下一個。自成 session 的行程（例如 daemon）完全不等。重型工作名額在程式結束時歸還，記錄的是程式自己的結束碼和時間，結果為 `done` 或 `failed`。`turn run` 以 pid 和程式名列出留下的每個行程，等待期間每 10 秒重複一次；`turn list` 也會列出。之後還在跑的，會和下一個使用者同時執行，所以不該留著的，請讓指令自己結束。伺服器的輸出要寫到檔案（`server >server.log 2>&1 &`）：若它一直占住 `turn run` 的輸出，監看也跟著不會結束，幾分鐘後會回報錯誤，即使這次執行是綠燈。最常見的是建置伺服器：.NET 請設 `MSBUILDDISABLENODEREUSE=1`，並以 `-p:UseSharedCompilation=false` 建置；Gradle 請用 `--no-daemon`。

**`turn run` 被直接殺掉時**（例如按 Escape 中斷 `bash` 呼叫），一個小型的看守行程會結束程式啟動的一切，全部消失之前，使用權不會交出去。只有在還沒有任何一次查看顯示程式已結束時，看守行程才會用程式的行程編號送訊號。

**停不到的東西：**

- 透過 `ssh` 執行的工作。停止只會結束本機的 `ssh`；另一台機器上的指令會繼續跑，和下一個使用者重疊。請用 `ssh -tt`，連線結束時遠端指令會收到 hangup；或在另一台機器上加一個與上限相同的 `timeout`。
- 容器。`docker run` 和 `docker compose` 只是向 daemon 提出要求，所以用戶端被殺掉後容器還在。下次執行前請依名稱停止它，或在容器裡放一個 `timeout`。
- 在自己的群組裡、而啟動它的行程在 sb 下次查看前就已結束的行程，例如 daemon。
- SIGTERM 處理程式在結束前另開群組執行的清理工作：它會和下一個使用者同時執行。請讓處理程式在 4 秒內等清理做完。
- 其他帳號的行程（`sudo`）。它結束之前，使用權不會交出去。
- Windows 沒有行程群組，所以除了程式本身，其他都停不到。

**順序** 和重型工作名額相同，但等待提升的間隔是 30 分鐘（`LINE_STEP_MIN`；名額用 10 分鐘），因為每次使用約 10 到 45 分鐘：同時到的項目，`high` 比 `normal` 早 30 分鐘。`urgent` 排最前面。`--urgent "<why>"` 不需要緊急待辦也能要求排到最前面，`turn list` 會顯示理由。老闆親自開始的也排最前面，但和他的重型指令不同，絕不會與使用中的一方同時執行。排在最前面的項目之間依到達順序；插隊不會停下任何人，被超過的項目保留原本累積的等待時間。

**短的先跑。** 預估上緣不超過 3 分鐘的項目排到較長的等待項目前面（`shortFirst`、`src/lineforecast.ts`）。等滿 15 分鐘的項目不再被超過，所以短項目接連進來，也不會讓誰一直等下去。待辦設為 `metadata.priority: "high"` 的項目，任何短項目都不能超過。其他項目正在等的項目（`--after`、`--carries`）享有與等它的項目相同的排序保障：短項目不能越過緊急或 `high` 項目正在等的工作，也不能越過已等滿 15 分鐘的項目正在等的工作。短項目彼此之間照上面的順序排，長項目也是。

- 短項目不能排到隊首項目、時間已到的預約，或塔台、統籌或老闆已排定位置的項目前面。原先就在這種位置前面的短項目保留原位。
- 預估要照實填：同一個 `--key` 最近五次執行中，超過一半用時超過 3 分鐘，就算長項目，`turn list` 會寫 `counts as long: its last runs took 4–6 min`。排到前面的短項目會寫 `short, so before longer ones`。
- 預估也按這個順序算，包括長項目在等待期間滿 15 分鐘的情況。列在它前面的短項目這時會寫 `«…» is forecast to go first`。
- 舊版 sb 的 session 正在等的指令不算短，因為它的行程按等待時間決定的位置等候。只要還有 0.198.0 以前啟動的指令在等，整條隊伍就沿用舊規則：30 分鐘，`high` 待辦也沒有例外。

**預約開始。** `turn run --at 08:00` 和 `turn join --at 08:00` 預約這台電腦時鐘的下一個 08:00：今天的；超過 4 小時前就是明天的。剛過不久時呼叫會被拒絕，因為被 `/reload` 結束的發版會晚一天才跑：要現在開始就拿掉 `--at`，否則寫出日期。一天內的日期加時間也可以（`2026-12-24T08:00`，其他時區加上 `Z` 或 `+08:00`）。不清楚、已經過去、超過一天後，或因當晚調整時鐘而不存在或出現兩次的時間，會附理由拒絕。

- 在那之前，上限會撞到它的使用權不會開始。算的是上限，不是預估，因為程式可能跑到上限；沒寫 `--cap` 就是預估上緣的 1.5 倍，所以沒有項目沒有上限。較短的使用權仍照順序通過。程式或以 join 取得的使用權開始時會再檢查一次：等重型工作名額等了一陣、或使用權提供已久的項目，若現在開始會撞到預約，就回到隊伍裡。寬度大於一的隊伍，會留一個使用權給預約。
- 因此在等的人會被告知一次原因和大約到何時：`turn run` 印出來，以 join 加入的項目則由它的 session 收到訊息，或在 `turn join` 的回覆裡看到。`turn list` 寫 `could run into «release», booked for 08:00`。
- 時間一到，項目排在最前面，在緊急和老闆的項目之前。只有塔台、統籌或老闆在那之後放到它前面的項目能先走：更早給的排序到預約時間為止，回覆裡會說明。清冊的**排到第一**把項目排在尚未到時間的預約後面。當時仍在跑的使用權不會被停止：項目等它結束，預約者會立刻得知哪個使用權依它的上限屆時可能還占著隊伍。預約晚開始時，也不會為下一個預約而扣住它。
- 以 join 加入的項目在提供後 5 分鐘內沒有開始，就和其他錯過的使用權一樣放棄名額，預約也一併失效。session 或行程已消失的預約，位置照一般位置保留，但最多占著名額到它的時間後 5 分鐘。
- 一個預約的時間落在另一個的上限結束之前，就是重疊。第二個會附上第一個的時間和名稱拒絕，除非隊伍同時還有空的使用權。
- 用同一個 `--key` 重新加入會保留預約；`--at` 移動它，`--after` 放棄它，`turn attach` 和 `turn end --yield` 也是。08:02 的 `/reload` 之後重新啟動的 `turn run --at 08:00`，取回當天的預約。超過 08:05 就錯過了：同樣的指令這時是排在原位的一般項目，也不會預約到明天。第一個行程還在等或在跑時，同樣的指令會被拒絕。要明天同一時間，寫出日期。
- 使用權已提供後又用 `--at` 重新加入，會退回提供並預約那個時間。
- `turn run --at` 若會在自己 session 持有的使用權裡面開始（由 `turn start` 或外層的 `turn run`），會被拒絕；拒絕訊息指出是哪個使用權、如何結束。
- 項目等待超過第一次預測的兩倍時，即使是被預約擋住，塔台也會得知一次；預約到時間 5 分鐘後還沒開始，也一樣。

預約是項目檔案裡的一個欄位（`booked`），所以重啟 server 不會遺失。檔案同時寫 `after`，使用舊版 sb 的 session 只讀得到它：它不會在時間之前開始預約的項目，但它自己的 `turn run` 不會讓出預約前的空檔。`turn extend` 或提高上限可能伸進預約時段，預約就得等。

**停止或重新載入。** `/reload` 會結束監看。執行中的程式隨它的 `turn run` 一起結束，隊伍就空出來。程式還沒開始的項目保留位置 15 分鐘，不論它是在排隊，或已輪到、正在等重型工作名額。期間其他項目可以先走；同一個 session 下一次在這條隊伍用同一個 key 執行 `turn run`，就取回原位。`turn list` 和名冊會把保留的位置列在等待項目下方。session 確定結束時，它保留的位置立刻撤掉：主 agent 主動關閉且沒有接手者，或子 agent 已執行完畢、沒有向上層求助（`caller_ping`）。sb 還有話要告訴那個 session 時（本來要替它做的那次執行沒有做到），15 分鐘從送達那一刻算起。聯絡不上的 session，這件事保留一天；項目已離開隊伍的通知也一樣。過了 15 分鐘，這種項目不再擋住任何人：不再有人指望它執行，等它的項目（`--after`）可以開始。電腦睡著的時間都不計。

**重型程式。** `turn run` 本身絕不算重型指令，所以等待時不占用[重型工作名額](#裝置產能)。它的程式需要名額時，在輪到後才取得，上限從程式開始算起。名額全滿、而其中一個由正在等同一條隊伍的指令占用時，程式就用那個名額執行，否則兩者會互相等待。在同一條隊伍的使用期間內執行的 `turn run`，只要外層的使用權還在就立刻執行；在那裡以 join 取得使用權的 session 也一樣。子 agent 是獨立的 session，會需要排隊：你持有使用權時，請讓它直接執行指令，不要用 `turn run`。[暫停重型工作](#裝置產能)擋下這個程式時，不會輪到它：項目保留位置、不顯示預測時間，其他人先過。

**自己加入的項目。** 輪到時，sb server 送給 session 一則訊息（`kind=line_notice`），它每 5 秒查看一次隊伍（`src/server/linewatch.ts`）。用 `turn start` 接手。

- 5 分鐘內沒有開始：下一個能用的先用，這個項目緊接在它後面：等前一個開始後就輪到它，但短項目仍可先走。第二次錯過就離開隊伍，並通知它的 session。server 試過通知 session 才算錯過；沒有其他人能用時，會一直等它。
- `turn end` 交給下一個；`--failed` 表示這次失敗，`--yield` 則讓出並緊接在下一個後面：等前一個開始後就輪到它，只有短項目、後來的緊急項目或時間已到的預約能排在它前面。在 `turn start` 之前執行 `turn end`，就是離開隊伍。
- `turn extend --by 10m` 可延長一次，最多為上限的一半。到上限時 sb 會問 session。5 分鐘內沒有 `end` 或 `extend`，或這段時間都聯絡不上 session，就喚醒塔台一次，寫明誰在用、超過多久、誰在等。電腦睡著的時間都不計。
- 只要 session 還在，已經開始的使用權就不會自動交出去，因為兩個人同時用一個資料庫，比等待更糟。session 的 pi 行程還在、而且仍是那個 session，就算還在。
- 用同一個 `--key` 再次 `turn join`，會直接更新範圍和上限；開始使用後上限固定，只有 `extend` 或塔台能改。session 在同一條隊伍有多個項目時，請寫明是哪一個（`turn start 1a2b3c4d`）；在多條隊伍都有項目時才需要 `--line`。

**項目一直屬於誰。** 項目屬於它的 session id。`/reload` 之後 pi 行程不變，所以自己加入的項目不受影響。pi 結束、換到另一個 session（`/new`），或行程編號已屬於別的行程時，項目和已開始的使用權保留 15 分鐘；復活的 session 在 broker 以新行程列出它時就立即取回，交接後的接任者也一樣，之後的訊息改送給接任者。它們下一次執行 `turn join`、`start`、`end` 或 `extend` 時也會接手這些項目，不論有沒有 server。子 agent 可以加入，訊息會送給子 agent。

**一次執行做完幾個項目。** `turn attach <entry> --to <other>` 請另一個項目在執行時一併做這一個的工作。被併入的項目先退到一旁，代做的項目取得兩者中最好的位置，sb 會通知代做的 session。由那個 session 決定：如果它的執行也能涵蓋另一件工作，就用同一個 `--key` 再加入一次（或停掉監看、重新開始 `turn run`），給出涵蓋全部的範圍和上限，並加上 `--carries <entry>,<entry>`。`turn run` 只有在還在等待時才能這樣做：程式開始後 sb 就不再問，最好也別動它。回覆會列出每個沒有併入這個項目的 id，以及 `--carries` 漏掉的每個已併入項目；再次加入時不寫某個 id，就是收回同意。`turn list` 在每個被併入的項目旁寫 `agreed` 或 `asked`。以 `done` 結束的執行會完成它自己和這樣指名的項目。其他併入的項目都回到原位，等待自己執行；執行失敗、到上限、離開隊伍，或它的 `turn run` 被停止而沒有人在用時，所有併入的項目也都回到原位。每個 session 都會收到通知。正在等待的 `turn run` 也能被併入：它立刻以 125 結束，因為程式沒有執行，項目則保留；它已經沒有監看可停，要用 `turn end <entry>` 移除項目。正在等被併入項目（`--after`）的項目不能代做它。sb 會向塔台指出一次執行可能涵蓋的成對項目：同一個儲存庫和 `--key`，或兩者都寫到的分支、火車、資料庫、主機或 port。塔台可以建議合併，由各 session 決定。

**塔台能做的調整**（`tower_line {line, op}`，`src/linetool.ts`）：

| `op` | 作用 |
|---|---|
| `order` | 把 `entry` 排到項目 `before` 的正前方，不會停下任何人。隊伍裡有項目開始、被移除或離開時，留下來的項目仍維持排定的順序。新的排序會取代與它衝突的舊排序。沒有被指定位置的項目若轉為緊急或因其他理由往前排，只有它自己前移，退回時也一樣。舊版 sb 的指令還在隊伍裡等待時，相鄰項目已離開的位置暫不計入，讓兩個版本讀到相同順序；該指令離開後才重新計入。專案統籌用 `cli.mjs turn order <entry> --before <entry>` 調整自己專案的 session 所排的項目：較後執行的那個往後移，緊接在另一個後面，所以其他專案的項目不會比原來更晚。跨專案的順序只有塔台能決定。 |
| `pause`、`resume` | 不再開始下一個，理由寫在 `why`，到 `until`（`45m`、`08:00`）為止；正在用的繼續。沒寫 `until` 時，每 30 分鐘再問塔台一次。 |
| `width` | 同時能有幾個使用，沒設定就是 1。 |
| `cap` | 替 `entry` 改上限，從它開始時算起。執行中的 `turn run` 會照新的上限。 |
| `yield` | 請使用中的一方在安全的地方停下，理由寫在 `why`。由使用中的一方決定。 |
| `suggest` | 建議 `entries` 合成一次執行，由第一個代做，理由寫在 `why`。 |
| `drop` | 把 `entry` 移出隊伍，並告訴它的 session 原因；以 join 取得的使用權也可以，但絕不移除執行中的指令。 |
| `remove` | 移除沒有人的隊伍，連同它的時間紀錄。下一次有人使用時重新建立。 |

server 會在這些情況喚醒塔台：以 join 使用的一方超過上限又沒回答；暫停沒有設定結束時間；項目等待的時間達到第一次預測上緣的兩倍（暫停後重新計算）；以及有人提出要求，也就是 `call_tower` 帶 `why: shared`、第一行是 `line: box2`。隊伍的其他事都不會喚醒塔台，進度更不會。通知的是項目所屬工作區的塔台，或設定暫停的那個工作區的塔台；都沒有時通知主塔台。

**頁面上的排隊清冊。** 地圖上方那一列的 **排隊清冊**（手機上在 `⋯` 裡）開啟一個畫面，列出所有隊伍和這台電腦的重型工作：誰在用、用了多久，並對照預估範圍和上限；誰在等、順序和預測時間；為什麼有人插隊或被跳過；預約了哪個開始時間；哪些項目合併；暫停的理由和結束時間；以及最近三次執行。重型工作被暫停時，清單上方會寫出是誰暫停的、原因，以及最晚何時結束。server 本來就每 5 秒查看一次隊伍，把結果加進頁面的快照（`src/lineview.ts`），只送事實：時間由頁面自己推算（`src/lineforecast.ts`），所以不會因為時間經過而送出任何東西。指令內容、行程編號和資料夾從不離開 server。已配對的手機看得到隊伍；隊友和有人看守電腦的 operate session 看不到。

老闆可以直接在那裡調整隊伍，不必經過塔台（`line/move`、`pause`、`resume`、`stop`、`drop`；`src/server/linepanel.ts`）：

- 把項目移到最前面，或往前、往後一位。項目上會寫明是他移的。
- 暫停隊伍，可以設定多久或不設結束時間，也可以寫理由。他設的暫停不會去問塔台，`turn list` 顯示為 `paused by the boss`；塔台仍能用 `tower_line` 更改。
- 確認後停止使用中的項目。指令會連同它啟動的一切結束，和到上限時一樣，結束碼是 143，記為 `stopped`，不保留位置。以 join 取得的使用權立刻結束，並通知它的 session 停止使用該資源；sb 不會結束那個 session 在那裡執行的東西。
- 確認後移除等待中的項目，並通知它的 session。

請求會寫明他當時看到的項目。其中有項目已離開或已開始時，什麼都不改，頁面會說明。按鈕只在以 join 使用的項目超過上限、且 5 分鐘內沒人回答，或問不到它的 session 時顯示數字：隊伍的其他事都不需要他處理。

**session 的位置** 寫在地圖上它的卡片（`box2: no. 2`、`using box2`）和 Herdr 側邊欄的 [`sb_line`](#側邊欄網檢視)。在多條隊伍裡的 session，先顯示它正在使用的，否則顯示最前面的位置，另有一條就加上 `+1`。被其他項目超前的項目不顯示數字（`box2: in line`）。

**關於隊伍的報備。** `call_tower` 帶 `why: shared` 並提到隊伍時，照舊記錄，並回覆隊伍現況和加入的指令；寄件者已在隊伍裡時，則回覆它的位置或使用狀況。文字提到隊伍的方式，和提到主機、資料庫或 port 相同（`box2`、`db-main:1433`），或寫 `line: test`、`database test`；單獨一個 `test` 不指任何東西。隊伍的名稱不再算衝突，所以兩則提到 `box2` 的報備不會喚醒塔台。sb 不會拒絕任何報備。

**待辦已結束。** 待辦完成或刪除時，若寫明它的項目還在等，sb 會問 session 一次要不要移除項目。不會更動待辦。

**更準的預估。** 隊伍替每個 key 保留最近 20 次實際時間，最多保留最近執行的 50 個 key。最近五次有一半以上落在你給的範圍之外時，`turn run` 會說明（`you said 10–20 min; the last five took 22–31 min`），但不改變任何預估。

**`turn list [--line <name>] [--json]`** 顯示每條隊伍：誰在用、已用時間與範圍和上限的對照、依順序排列的等待者與預測時間、為什麼有人被跳過，以及最近三次執行。

**檔案。** `<state dir>/locks/lines/<line>/` 裡，使用中的是 `<k>.lock`，等待者是 `wait/<id>.json`，另有 `history.json` 和 `line.json`；`line.json` 由 `tower_line` 寫入，包含 `width`（同時使用的數量，沒有就是 1）和 `pause`（`{why, until?}`：下一個先等，正在用的不受影響）。檔案、心跳和睡醒後的規則與重型工作名額相同（`src/slotfiles.ts`），沒有 server 也能交接：等待中的 `turn run` 也會把使用權提供給自己加入的項目，只有給 session 的訊息要等 server。說過的話會寫進項目，所以 server 重啟後不會重複說。這個版本不認得的欄位會保留，讀不懂的鎖視為有人持有。

</details>

#### 把 Mac 借給 agent

agent 需要用老闆的電腦螢幕時，會先借用。不管 agent 後來怎樣，都由 sb 在頁面、手機和 Mac 上通知老闆何時可以拿回來用（`src/loan.ts`、`src/server/loans.ts`）。agent 不會自行傳訊息說 Mac 已經可以用了。

**借用**要先說明用途和大約要用多久，再得到老闆同意：

- `call_tower` 的 `why: blocked`，帶上 `boss: {question, mac: "80m screenshots of three pages"}`。
- 選擇卡片（`tower_memory`）也可帶同樣的 `mac`，由 `from` 指定借用的工作階段。這類卡片不會轉給老闆的代理人。
- 老闆自己寫的話：`cli.mjs turn lend --what "screenshots" --est 80m --words "his whole message"`。以一小時內給這個工作階段的原話為準，可以是對話裡打的字，也可以是上述兩種提問的答案或回覆。必須引用整則訊息或答案，而且只能借一次。回答沒問到 Mac 的卡片不算，打字回答別的問題也不算；若沒人提問，老闆自己寫的話要指明 Mac。原話中要有明確的同意（如可以、好、用吧、yes、ok、go ahead），任何地方都不能有拒絕、延後或附帶條件（如不、別、等、晚點、no、not、don't、wait、later）。拒絕時會引述 sb 讀到的原話。老闆提到的時間（如 after ten、十點以後）不會換算：明確同意就會現在借出，否則也可能因 after 之類的字眼被拒絕。

這兩種提問的第一個選項都由 sb 提供：「可以，現在就用」或 “Yes, take it now”。不論從哪裡回答，都只有選這一項才會借出 Mac。agent 提供的選項排在後面；沒提供時，sb 加上「現在不行」或 “Not now”。

用途限一行、最多 80 字元，不寫工單或客戶（看起來像工單編號時 sb 會拒絕），一次最多借 12 小時。同一時間只借給一個工作階段：這時另一個工作階段得到同意，要等上一筆借用結束。輪到時，sb 會傳一則訊息，說明現在可以用、用到何時、怎麼還。若獲准的工作階段已不在，sb 不會開啟任何工作階段。下一個借用者若被 sb 掛起，就用這則訊息喚醒；沒醒也會保留半小時。若它已宣布要交接，sb 會等接手的工作階段。

**借用結束**時，sb 會在查看排隊清冊時一併判斷，連續兩次結果相同才算。兩輪之間仍由原借用者使用。借用者在螢幕清冊上的最後一輪結束後，sb 再等 5 分鐘；若沒接下一輪，借用以最後一輪結束的時間為準。只有借用者自己現在就能接的項目會延長借用；在等預約、保留位置、其他工作，或清冊已暫停的都不算。輪到了卻沒接，最多算 10 分鐘。`turn back` 之後，借用者排隊中的項目都不再算。重啟 sb 不會重新計時。

借用者還了 Mac、離開或被掛起，或有別的 agent 接手螢幕時，不等 5 分鐘就結束這筆借用。下一個借用者立刻接手。但要等螢幕清冊上沒人使用滿 5 分鐘，Mac 才算空出來；之前仍顯示借用中，或由接手的 agent 使用中。

- `given-back`：工作階段執行了 `cli.mjs turn back`，而且自己沒有一輪還佔著螢幕。sb 掛起它、而它從未用過螢幕時也算。
- `turns-done`：最後一輪順利結束，或 agent 自己停止且沒留下程式在跑。`failed`：那一輪失敗。`stopped`：老闆停止、到了上限、行程意外結束，或停止後還有程式在跑。若有留下的程式，會點名列出。
- `session-gone`：pi 已結束或換了工作階段。交接時會把借用一起交過去；若已宣布有接手者，sb 最多等 5 分鐘讓它出現。

螢幕清冊上的每一輪開始和結束時，工作階段都會收到一行借用狀態。

子 agent 使用螢幕的輪次算在主 agent 名下。哪些清冊算螢幕清冊，由 `config.json` 的 `lines.screen` 指定，預設為 `["mac-browser"]`。別的 agent 正在用或接下來輪到它時，Mac 還不能拿回來；頁面會寫出是誰，開始後也會寫從何時開始。等滿 5 分鐘後，顯示的時間、結束方式和留下的程式，都以最後一輪為準。即使最後一輪沒出問題，只要借用期間有一輪或整筆借用不是正常結束，仍會提醒 Mac 可能沒收拾好（`untidy`）。借用結束後才開始的輪次也照這樣顯示，原借用者也一樣。排隊的掛起主 agent 要等 sb 為了這一輪喚醒它，才算下一個；老闆親手掛起的，或還在等保留位置、預約或其他工作的，都不算。

**延長時間。** `cli.mjs turn lend --by 30m` 或 `--until 16:00` 可以改預計歸還時間，原先的時間也會保留。過了預計時間卻沒說要延長，只有頁面會顯示逾時。

**通知。** 每筆借用只通知一次 Mac 已經可以用：Mac 本機會收到，每支已配對且已開啟通知的手機也會收到。之後又有人使用螢幕，只有頁面會顯示，不會再通知。若下一輪開始時還有通知沒送出，就等那一輪結束，再補給還沒收到的裝置。agent 需要更久時，只通知手機。別的 agent 接著使用時不發通知。鎖定畫面也看得到通知，所以只寫時間，不寫 agent、客戶或工單。通知和它所報告的狀態變更一併存下來，重啟也不會漏掉。推播送不出去時，1 分鐘後重試，之後每次間隔加倍、最多 15 分鐘，到這則通知滿一天為止。

**手機。** 頁面以 `GET api/push`、`POST api/push/on` 和 `POST api/push/off` 管理訂閱，這些端點只回應已配對的裝置。sb 只用 Web Push 發到 Android 上 Chrome 所用的 Google 服務，不發到別處。通知文字會加密給那支手機。`<state dir>/push.json`（權限 600）保存這台電腦的簽章金鑰和手機的訂閱；sb 不會把它們寫進 log 或顯示出來。手機解除配對，或服務已不認得這筆訂閱時，就會移除訂閱。

已配對的裝置若不能由頁面本身顯示通知（例如 Android 上的 Chrome），設定裡的 **手機通知** 會取代 **提醒**。只有瀏覽器以 server 目前的金鑰訂閱，而且 server 也有這支手機的紀錄時，才會顯示已開啟。開啟時，頁面會註冊唯一的 service worker：`sw.js`（`gui/sw.ts`）；關閉時會取消兩邊的訂閱，並移除 worker。worker 不回應任何請求，也不快取頁面。通知用頁面上次所用的語言，並共用一個標籤；若推播不比上一則新，就無聲地再顯示上一則。點通知會切回已開啟的頁面，沒有的話就開上次的頁面，再帶到 Mac 的借用列；在 Zen 裡，即使有卡片蓋著也會顯示那一列，直到老闆看過。若頁面沒開，worker 會先問 server，最多等 3 秒。沒有回應就不開頁面，而是再顯示同一則通知，請老闆檢查 Tailscale 或 Wi-Fi。

**其他人看得到什麼。** 頁面與已配對手機透過 `net.loan` 取得借用狀態；已連結的裝置、遠端回合和 operate 工作階段不會收到。老闆在其中一處看過（`POST api/loan/seen`），那一列就會在各處消失。`turn list` 和 `board_read {only: "lines"}` 會在螢幕清冊上寫明借給了誰。紀錄存在 `<state dir>/loan.json`（權限 600）；老闆若有留下原話，也一併記錄。

#### 兩個主 agent 做同一件事

sb 在兩個時機提醒（`src/samework.ts`）。兩者都是給開始做的人的附註：不拒絕任何事、不需要回覆，也不喚醒另一方。

**待辦開始時**，不論是改成 `in_progress` 或用 `item` 替它啟動工作者，只要這台電腦上另一個在線的主 agent 有進行中的待辦綁在同一個 repository 的同一分支（`metadata.boundBranch`），或有相同 `metadata.ticket`、且綁了分支或有工作者在替它跑，該呼叫的結果結尾就多一行：

```text
sb: billing-main (0193ab12) has MP-12 in progress too, by w-api, on branch feat/api (last commit 1a2b3c4, 3 h ago). Ask them first with call_peer {"to":"main","of":"<session>","message":"…"}, or go on.
```

每個主 agent 的每件工作只提醒一次，直到你在那件工作上的待辦都不再進行中；下一次開始時可能再提醒。
只在標題裡提到的工單不算；對方清單上尚未開始的、或進行中但既沒分支也沒有工作者在跑的也不算：這種待辦可能只是追蹤或決定這件工作。`#9` 這樣的純數字只在同一個專案內算。
隨車廂回來的待辦不提醒；待辦來自對方清單、或接手該清單的一方不提醒；主 agent 和它開的主 agent、或它的接班者之間也不提醒。
每個主 agent 的 capacity 檔案列出已綁分支的進行中待辦（`bound`）和有工作者在跑的（`worked`）。和它的工單索引一樣，只留在這台電腦。舊版 sb 的主 agent 兩者都不寫，所以沒有關於它的提醒。

**認領帶有分支的工作池工作時**（透過它的 `boundBranch`，或 `metadata.cwd` 裡的 linked worktree），認領的回覆會寫出分支、最後一個 commit、資料夾和在那裡工作的 session。
認領工單時，如果同一張工單有帶分支的開放項目，會對最近放回的那一項寫出同樣的內容；為該項目開的主 agent（`boss_open_main {pool}`），第一則訊息也會說：

```text
sb: This work was begun before, on branch feat/api (last commit 1a2b3c4, 3 d ago); its folder /work/trees/feat-api is gone and the branch is kept: git worktree add /work/trees/feat-api feat/api. Nobody works there now. Look there first instead of starting anew.
```

只從 `metadata.cwd` 得知的資料夾，只說那個資料夾在哪個分支。
git 會拒絕 `git worktree add` 時，附註改寫出擋住的原因：分支正被哪個資料夾 checkout，或 git 還列著哪個 worktree；搬走的用 `git worktree repair`，已不存在的先用 `git worktree remove` 再 add。

sb 只在有話要說時才讀 git 和 session 清單，每次 git 讀取給兩秒，session 清單最多五秒。有一個沒回應就不提醒。

#### 工作池

一個專案的工作池放著沒人認領的 todo，以及會按時再來的 todo，讓同一個專案裡閒著的 main 不必等塔台派工，自己就能接下工作（`src/pool/`、`server/poolwatch.ts`；設計見 `docs/specs/2026-12-02-todo-pool.md`）。專案指一個 repository 連同它所有的 worktree（submodule 和它的 worktree 都算在上層專案裡）。項目是它和 ttt 共用的工作庫裡的紀錄（`@weihung1017/work-store`，放在 ttt 的設定資料夾：`$TTT_CONFIG_HOME`，否則是 `~/.config/ttt`，底下的 `projects/<sha256>/work/`，以主 checkout 路徑的 sha256 為鍵；設計見 `docs/specs/2026-12-11-work-store.md`），每台裝置則在 `<state dir>/pool/<key>/` 保存自己對這些項目的事實（認領、推送、提供、優先度證明、常駐型的執行次數），和認領檔放在一起。sb 伺服器在第一次查看時，把舊式（`items/`）的池子搬進工作庫，並在原處留下一個名為 `items` 的檔案，所以還跑著舊版 sb 的 session 在下一次寫入工作池時會失敗，直到它 `/reload`。

**放工作。** main 用 `pool {action: "post", what, check?, points?, ticket?}` 把工作放進自己專案的池子，或先用 `todo {action: "move", ids, to: "pool"}` 移出手上的 todo，再用 `pool {action: "post", move}` 放進去：每個移出的 todo 成為一個項目，同一批裡的 `blockedBy` 逐一轉成 `item:` 連結。移出後沒人放進池子的，在 main 這一輪結束時自動放進去，sb 伺服器啟動時也會把 main 剩下的放進去。`every`（`5m` 到 `7d`）讓項目變成常駐型，每到期一次就能再被認領；`for` 讓項目在 15 分鐘內只給某一個 main。pi 塔台可以依路徑放到自己工作區窗格所在的專案；老闆用 `/boss pool post <subject>`，腳本用 `cli.mjs pool post`。新放的工作不能帶分支綁定的 `start`；本機代理都可以放工作、設定等待。子代理用 `what` 張貼新工作，不移出 todo；只有分頁的主 agent 能認領。隊友的回合不能操作本機工作池。`item:` 指名同一個池子的項目；編號不存在或項目互相等待時，sb 會拒絕。沒有目標的 task（沒有 `metadata.cwd`，anchor 裡也沒有路徑）照樣放進去，回覆會說明由塔台決定誰接。

**設定等待。** 主 agent 和子代理放工作時都可以加上 `waitsOn: ["car:817d7ebf1", "ticket:EX-4"]` 和 `until: "2h"`。
這台車落地、這張票結案，而且過了兩小時，工作池才會邀人接手、開放認領或把項目推到另一台裝置。
待辦還沒做完，一般的 `boss_wrap` 仍會拒絕收工。計時還超過 30 分鐘時，`todo` 的結果裡可能會附一則提醒。待辦在等待時，sb 不再催你把它移進工作池。同樣幾項待辦的提醒，24 小時內只出現一次；有新的待辦加入等待時才再提醒。紀錄寫在 session 檔裡，所以 `/reload` 之後不會重複。常駐的主 agent 本來就會留著等待事項，不會收到這種提醒（`src/pool/timehint.ts`）。
只剩長時間的等待時，本機協調者可以掛起自己的對話。待辦、主題和認領的工作都留在原來的工作階段，不張貼項目，也不開票。
若你仍是這個專案裡某項工作的認領者，收工回覆會告訴你怎麼交還，不必重新張貼。
專案已綁定追蹤系統，且距離 `until` 還有至少 24 小時，張貼工作的主 agent 或塔台就會在執行 `pool post` 或 `pool wait` 時請 pi-team-work 開票。
修改別人張貼項目的期限時，那次呼叫不會順便請求開票。
整批移入時，sb 會核對原待辦清單，逐筆判斷是否開票。
等候時間較短，或專案未綁定追蹤系統，工作就留在池裡。
sb 確認票單已綁定原項目後，才會在回覆裡列出票號。
開票失敗時，項目仍按原編號和時間等待，不要再張貼一次。
如果工作是在回合結束、收尾或伺服器啟動時才放進池裡，伺服器只發通知，不代為開票。
即使張貼時指定了裝置，還在等的工作也會留在本機。
舊版暫存的工作如果還沒有項目編號，原張貼者可以沿用 `move` 路徑重試，或讓 sb 在剩下不到 24 小時時放進池裡。
收尾摘要會列出暫存中的待辦和期限，不必為了這批待辦另外請老闆同意收尾。
移入工作池的 todo 會保留原有的連結和時間限制，放工作時另加的條件也要滿足，時間以較晚的為準。
張貼的人、專案在線的負責分頁或統籌分頁，都能用 `pool wait` 修改未認領項目的等待條件。
移入工作池的 todo 會保留寫成文字的 `waitsOn` 條件，例如「等候同意」。
工作交還工作池時，只有認領前就有的文字條件會留下；接手的主 agent 不必等前一位認領者的 CI 或監看。
只有 `timer` 或單獨一個日期，才表示時間一到就能開放。
到了 `until`，項目若還在等文字寫明的同意，或等 `wait:` 連結的答覆，sb 會各提醒張貼的人和負責分頁一次，項目繼續擋住。
沒有日期時，sb 第一次檢查就提醒；兩者都不在線上時，改通知專案的塔台；專案沒有塔台，就通知主塔台。
遇到文字寫明的等待，sb 會在共用資料裡記下 `approval`，讓 `ttt claim next` 也跳過這個項目。
得到答覆後，用 `waitsOn` 替換連結，或填 `[]` 清除所有連結和文字條件。
只想解除時間限制，填 `until: "0s"`。
認領檔會把等待條件帶進 todo；匯入後，`pool wait` 會告訴認領者該怎麼呼叫 `todo update`，交還項目時則把最新的連結和期限帶回工作池。
認領時已達成的連結不會觸發通知；匯入後才加上的連結達成時，sb 會通知認領者一次，清除後再加回的連結也一樣。

**認領。** `pool list` 列出本機各專案的開放項目；加 `all: true` 才會列出已認領的項目。`board_read` 預設列出最多十二件開放項目和讀者自己的等待；`only:"capacity"` 包含裝置持有狀態。工作執行查 `link_job status`，討論串查 `thread:"T1"`，塔台日誌查 `only:"logbook"`。`pool {action: "claim", item?}` 只認領指名的項目或票單。省略 `item` 時，sb 先比本專案可領工作的優先級，同級比排隊時間，等候一樣久才優先選指名給這個 main 的工作。
工作池項目從張貼時開始排隊，票單從建立時開始排隊。
因 `until` 暫停排隊的工作，在 `pool list` 上的等候時間是 `0m`。
到期就開始計算排隊時間，即使 main 還得等連結全部達成才能認領。
未經核實的 `urgent` 項目和優先級為 0 的票單都算一般。認領本機項目時，sb 會鎖住該筆紀錄。容量檢查通過後，sb 透過 `todo:import` 請帳本匯入 `todo/move-v1` 認領檔，等帳本回覆新的待辦編號。待辦保留原本的 uid、anchor、evidence、分支綁定與執行紀錄。若沒有帳本回應，main 會收到手動匯入的指令 `todo {action: "import", path, append: true}`。出錯時，帳本可能已經寫入待辦。只在原本的 session 分支用同一個檔案重試匯入，帳本確認收過就不會再新增。coordinator 可以認領主題涵蓋的任何項目；值守 main 只認領常駐型項目和指名給它的項目；integrator、train 和 worker main 都不認領。指名給已交棒 main 的項目歸它的接班者。隊友的回合完全不能操作工作池，`boss_open_main {pool}` 也一樣。透過 ttt 由某個人持有或指派給某個人的紀錄，這裡永遠不提供也不能認領；有人在那裡建立、沒有指派對象的紀錄，則和一般項目一樣會被提供。

**認領票單。** 只有 main 呼叫 `pool claim` 時，才會挑選 `ttt sync` 同步的票單。伺服器不會主動把票單派給 main 或通報塔台，隊友也不能拉走。能領的票單必須尚未開始，且未指派或已確認指派給你。其餘票單要在 `pool list` 加上 `all: true` 才看得到。本機已有認領紀錄，或任一 main 的票單索引裡還有這張票的未完成待辦時，都不能再領。
即使指定票號，也得等到 `until`，而且 `waitsOn` 的連結全都達成，才能認領。
若指名的票單只因時間未到或連結尚未達成而無法認領，sb 會回覆到期時間或說明仍在等連結，但不列出連結。

sb 先在本機保留這張票，再向同專案的團隊查詢這一個票號。雙方都要分享 `status`，且互信達 `dispatch`。只要有裝置回報有人接手，就略過這張票。等五秒沒收到回覆，結果記為 `unknown`，不能據此認定沒人接手。裝置容量足夠時，pi-team-work 會向來源端認領。來源端明確拒絕時，sb 會解除保留；若沒指名，就試下一件。缺少相容的回應程式時，請用 `team_work start <id>` 認領。成功後，sb 匯入票單待辦，不加 `metadata.pool`。若認領結果不明，先查追蹤器。sb 不會撤銷追蹤器上的寫入。

**替工作池項目開票。** 工作滿 24 小時，sb 會通知持有人一次。持有人不在線上，就通知張貼者；兩者都不在線上，才通知專案塔台。
定時工作從解除時間限制時起算。
匯入後退回、持有人的工作階段結束而退回、送出這個項目的車單、連同 worker 推送到其他裝置，或老闆下 `/boss pool promote <item>`，都會提早觸發通知。
若專案沒綁定追蹤系統，工作排隊滿 24 小時，sb 只提醒張貼者一次，請他決定要完成、撤下或保留。時間到了也不會自動撤下。
如果你用 `/boss pool post` 親自張貼，這則提醒會在你下次用 `/boss pool` 或 `/boss pool list --project DIR` 查看該專案的清單時出現。

收到開票通知或老闆要求時，收件者呼叫 `pool {action:"promote", item}`。工作區塔台的 run 只能依通知開票，呼叫時要帶上通知裡的 `project`。若持有人和張貼者都不在線上，sb 會等到有工作區塔台的窗格在這個專案裡才通知，不會請主塔台開票。
常駐型工作、只提供給指定工作階段的派工、已結束或已有票號的項目都不能開票。
工作階段先在紀錄上註明正在開票，解鎖後才請 pi-team-work 0.7 執行 `ttt create --item`（需要 ttt 4.2 以上）。
只有核實過的緊急工作才會設成優先級 1。若開票結果不明，先查追蹤系統，不要再開一張。
開票中或結果未明時，`auto` 會略過這個項目，隊友即使取得張貼者核准也不能拉走工作。
開票逾時或伺服器重啟都不會解除保留。
sb 確認沒開票後，才恢復原本的傳送規則。
已綁定票單的項目仍留在本機。
票號綁在原紀錄上，認領與等待關係不變。持有人照回覆執行 `todo update`，把票號填進 `metadata.ticket`。
等 `item:<id>` 和等 `ticket:<id>` 的人都要等到工作完成，開票時不會收到完成通知。

<details>
<summary>細節</summary>

**每分鐘檢查。** sb 伺服器在處理各專案之間，會讓等候中的請求先執行。
同一輪內，它重複使用沒有變動的紀錄與附屬檔案，並在提供工作之前再檢查一次檔案，讓通知期間完成的認領也算數。

**提供工作。** sb 伺服器每分鐘把每個可認領的項目提供給一個閒著的 main（窗格不在 working、沒有占用點數、沒有可接的 todo、沒有東西在跑、沒有暫停），條件是它的主題涵蓋項目自己的目標：task 的 `metadata.cwd`，以及 anchor 裡寫到的路徑。沒有主題的 main 以它的資料夾和這些目標比對；隊友推過來的項目，以它的專案為目標。閒置最久的那個拿到，每次查看每個 main 最多一則。有人值守的裝置在 `red` 時，伺服器只提供工作池在發件時核實過 `urgent` 優先級的項目，被擋下的項目這段期間也不發 `pool_waits`。同一項目在同一輪裡只提供給同一個 main 一次（認領一次就開始新的一輪）：項目等那個 main 30 分鐘，看它認領或用 `pool {action: "return", item, why}` 婉拒，之後才輪到下一個涵蓋它的 main；婉拒會讓它立刻往下走。指名期間只有指定的 main 會收到邀請。只有項目曾因 `until` 暫停排隊，原張貼者和接手的 main 才可能在到期後收到這項工作的邀請。
只有 `for` 的指名期限屆滿不算。
項目退回後，原張貼者仍可指定編號認領。

裝置有人值守且未啟用自動模式時，手動開啟的協調者若沒有未完成的待辦，sb 伺服器會等到它開始第一個回合，才邀它認領工作池裡的項目。
用 `pi -c` 啟動新程序，即使對話裡已有回覆，也要等新程序開始第一個回合。
同一程序內執行 `/reload` 或 `/resume` 時，目前分支上先前的助理回合也算數。
指名給這個 main 的項目、塔台派的工作，以及塔台開啟的 main 都不用等。

沒有自己目標的項目不提供給任何 main，會立刻發一則 `pool_waits` 通知給專案的塔台；每個閒著且涵蓋它的 main 都放過的項目，以及 15 分鐘內沒有涵蓋它的 main 閒下來的項目，也一樣；同一項目最多每 2 小時一次。由塔台決定誰接：請一個 main 認領，或者在工作區窗格位於該專案時，用 `boss_open_main {pool}` 為它開一個 main：新 main 開在項目的專案裡，使用已替它認領好的 session id，第一則訊息就寫出認領檔。新 pi 啟動期間認領保留 15 分鐘；指名給別的 main 的項目不會替它開，開啟失敗時項目退回池子。工作區裡沒有 main 能接時，塔台用 `pool {action: "unplaceable", item, why}` 標記它（塔台 run 用 `pool_unplaceable`）；sb 伺服器會發一則 `pool_unplaceable` 通知給 head tower，由它轉給另一個工作區的塔台；最後手段是用 `workspace_open {project, why, item}` 在專案資料夾開一個帶自己塔台的新工作區（不沿用已開的工作區；新塔台會收到安排這個項目的通知，伺服器記下這次開啟，老闆的看板上多一行），專案的塔台也不再收到這個項目的 `pool_waits`。如果沒有任何工作區的窗格位於該專案，收到通知的塔台就能標記。派工項目（塔台交出的項目）絕不由這個檢查提供，也不會引發 `pool_waits`：它的提供、逾時與退回都歸塔台，而且只列給塔台、被提供或持有它的主 agent、它的請求者，以及老闆的 GUI（[派工](#派工)）。

**柵欄。** 守衛 `sb-pool` 只讓認領者傳承鏈的最前端，也就是認領者本人，或它輪替、交棒、被領養過去的 session，匯入或更新已認領 todo 的副本，所以 main 輪替時不必改寫認領。已交棒的 main 不再持有任何認領，它關閉時，傳承鏈經過它的每個認領都會移給接班者。把池子標記設成 null 的更新，以它原本的標記判斷。認領已被退回的副本會被拒絕，訊息是 `this copy is stale; delete it`。如果它的主 agent 在項目重新開放後用這份副本送車，而項目仍開放，server 會把認領還給它，免得有人拿到還在車上的工作。主 agent 在車廂還在路上時自己交還的項目，則維持開放。完成 todo 就把項目標成完成（常駐型項目在 `every` 之後再次到期）；刪除 todo 會把項目連同最新的副本退回；fork 的移動會把認領交給新 main。已認領的副本不能移到池子（用 `pool return` 交還），清單裡有仍有效的已認領副本時 `todo clear` 會被拒絕。`pool {action: "return"}` 帶著進度把項目交還，`drop`（放工作的人、該專案的塔台或老闆）則結束它；伺服器下一次查看時會通知認領者一次。人也可以透過 ttt 撤下它，即使某個 main 正持有它，或它在隊友的裝置上：下一次查看時，認領者會收到一次 `pool_dropped`，或那台裝置收到收回的取消，並通知放工作的人。`ttt sync` 因 ticket 已關閉而把持有中的紀錄結束為 `done` 時，認領者會收到一次 `pool_closed`（它自己的副本已完成就不通知），認領也隨之釋放；推送到隊友裝置的項目不會收回，只通知放工作的人一次 `pool_closed`。

**租約。** 沒有心跳：伺服器每分鐘讀一次認領者的狀態。活著但還沒匯入的認領者，10 分鐘時提醒，30 分鐘時收回。死掉的保留 30 分鐘等塔台救回，每次死掉都重新計算；有收尾紀錄、被永久關閉的 main 保留 24 小時等重開或領養；腳本則在它的 pid 還活著、租約（2 小時，`cli.mjs pool renew` 續約）還沒到期時保留。認領退回時，會帶上認領者 session 檔裡最新的副本；檔案顯示 todo 已完成的，改為標成完成。`cli.mjs pool done`、`return` 和 `renew` 要用 `--claim N` 指名認領，就是 `run` 和 `claim` 印出的那個，所以認領已被退回的腳本不會結束任何東西。常駐型項目的每一次退回都算進暫停的次數。項目在工作庫裡它那筆紀錄的鎖底下寫入，只有在持有者行程已結束，或它的 pid 已換成別的行程時，鎖才會被接手；這台電腦對它的事實也在同一把鎖底下、比紀錄先寫入；伺服器查看時不等任何鎖，遇到忙碌的項目就跳過，等下一分鐘。這次查看也會修好當機留下的狀況：開放紀錄上記著的認領會被移除，被某個 session 持有卻沒有記著認領的紀錄，會當作租約到期退回。伺服器每小時清理一次工作庫：完成與撤下滿 7 天的紀錄會離開。

**產能。** 可認領的項目算進裝置列的可接工作，所以只要最小的一件放得下，裝置的產能閒置時間就開始計算，`under` 通知的提示也改成先從池子認領。已認領項目的點數算作占用，直到認領者的產能檔顯示有 worker 在做那個 todo。在設了預算的無人值守裝置上，認領會用保留占住點數，這個 todo 的派工會接手那筆保留；沒有空位的認領會立刻退回；已認領 todo 的派工會接手裝置列為該認領計算的點數，所以不會算兩次，接班者派出前任認領的工作也一樣；裝置列一列出認領，它的保留就不再計算。因裝置沒有空位而退回的認領，不算進常駐型項目的暫停次數。`cli.mjs pool run` 登記腳本在 sb 之外執行的工作：替 `script:<label>` 放進並認領項目，裝置沒有空位時以准入的理由拒絕，在 `cli.mjs pool done` 之前都算一個單位。`board_read` 在 `pool` 區段列出待認領與已認領的項目，`capacity` 區段列出數量，`/boss board` 會印出它們，總塔台頁面的工作板有工作池摺疊區，附 **撤下** 按鈕。`config.json` 的 `pool.enabled: false` 會關掉工作池：沒有工具、沒有提示詞那一行、不能移到 `pool`、不提供工作、不清掃、不能 `boss_open_main {pool}`，也不計入產能；已認領的仍可匯入。

**配對的瀏覽器。** 在總塔台頁面上，本機瀏覽器和透過 Wi-Fi 或 Tailscale 配對的瀏覽器會收到相同的工作池項目，包括最早開工時間 `until` 和前置項目數 `after`。
無論是首次載入或後續更新，只有本機瀏覽器會收到項目綁定的工單編號（`ticket`），以及各項前置條件和狀態（`waitsOn`）。

**跨裝置。** 分享狀態的團隊中，支援 `pool.list` 的隊友可見綁定專案的開放項目數。只分享在線狀態的團隊看不到工作池。只有達到 `dispatch` 信任層級的隊友看得到前 12 件工作的標題。常駐工作、塔台派工、工單紀錄和指定給個人的工作都不列標題，也不計入件數。個人指派即使沒綁工單也一樣。從其他裝置收到的工作、指定給裝置的工作（含 `auto`）也都排除。還在等時間或等相依條件達成的項目照常計數。等時間的標為 `time`，等其他工作完成或連結條件達成的都標為 `item`，不傳送相依項目的編號或連結內容。`pool claim` 帶 `item`、`device` 可要求移轉。未指定對象的項目若符合條件，原裝置會自動推送，收到回覆後通知張貼者。指定給某個工作階段的項目，只有在張貼者也是工作階段時才會列出。移轉須由張貼者（主 agent 或塔台）用 `pool post {item, device}` 同意；若已交接，則由接手者同意。舊版裝置顯示 `unknown`。張貼或設定等待可用 `until` 指定 ISO 時間或 `2h` 這樣的時長。期限前不能認領、推送，不會派工或催辦。到時會通知等待者一次 `time reached`；待辦若另有連結，要等全部到達。 有人值守電腦上的 main 可以用 `pool {action: "post", what, device, worker?}` 把工作放到隊友的裝置：`device` 用標籤、短 id 或 id 指名隊友，或寫 `auto`。sb 伺服器把項目推過去（`src/link/pool.ts`、`src/pool/away.ts`、`src/pool/place.ts`、`server/poolbox.ts`）：原裝置先標成 `sending`，目標存下後回 ack，原裝置寫成 `sent` 並確認，目標要等到確認後才能提供或開啟它。10 分鐘內沒收到 ack 的推送會回到原裝置的池子，遲到的 ack 會收到取消，`sent` 的項目不會自己回來。取消也會送到目標已確認的副本：目標會撤下它，並通知那邊持有它的 main。來了一分鐘仍未確認的副本會再 ack 一次，之後每 10 分鐘一次，所以遺失一個 `confirm` 不會讓項目卡住。這些訊息放在佇列型 `tower` 種類的第七個欄位傳送，所以 relay 不必改，而且只在每個隊友最新的 `caps` 都列出 `pool.v1` 時才送。信任規則沿用現行：目標只收有人值守、且它的 policy 信任到 `dispatch` 的寄件者推來的項目，被其他控制端接管時拒收，並把項目對應到它的團隊在那台電腦綁定的專案（那個資料夾本身就是該 repository 時用它，否則用裡面同名的資料夾，絕不用通往它外面的路徑）；被拒時，項目帶著寫進歷史的理由回到原裝置。原裝置在送出前就拒絕的情況有：自己是無人值守裝置（box 不把工作派給控制端，要問就用 `link_wait`）、項目是常駐型、task 過不了放進池子時的檢查、box 的看板回報它被其他控制端接管，或有隊友沒有 `pool.v1`。`auto` 會把已綁定票單的項目留在本機。其他項目從張貼、退回或 `until` 到期三者中最晚的時間起算，等 5 分鐘。若項目已開放認領，卻還沒人接手，每分鐘的巡視就把它推給第一台無人值守、沒被接管、產能列（30 分鐘內）放得下它的點數且每核心負載低於 0.7 的隊友，一小時內退回過它的裝置會跳過。box 在提供或認領收到的項目前（包括為開啟 worker 而認領），會再確認寄件者仍在該團隊名冊內、有人值守、信任等級仍是 `dispatch`，而且 box 沒被其他控制端接管。任一條件不符，box 就撤下本機的項目，把理由送回原裝置。若寄件者已離開團隊，連線無法送達拒收通知；box 會記錄一次無法送達的原因，不再重試。帶 `worker` 欄位的項目會先替預留的 session id 認領，再由程式透過專案裡某座塔台的 worker 門開出 worker main，不經 ally run；worker 單的檢查照樣適用（設定、接管、預算、分支、模型），被拒或開啟失敗就送回原裝置。沒有這些欄位的項目提供給 box 上閒置的 main，被接管的 box 只提供接管者的項目。項目在那裡完成時，box 只送一次帶 sha 與 evidence 的 `done`；原裝置把它標成完成，並只告訴張貼者一次（`pool_done: …`）。worker 項目帶著替張貼者開的 ask，所以 worker 的回報與收據會以 `link_reply` 回來。box 的看板列出它收到的項目（id、狀態、持有者名稱、sha；沒有工單編號，也沒有工作內容），原裝置的 `pool list` 顯示 `→ <device> · <state> · <holder>`。推送時，task 的執行紀錄、分支綁定和池子標記（原電腦的路徑）都不帶過去，工單編號則保留。

</details>

#### 接管隊友的機器

有人值守裝置上的主 agent 可以接管隊友的無人值守 box：接管生效期間，box 把空出的容量留給那個主 agent 送來的隊友工作者，自己不再接新工作，兩邊都看得到這件事（`src/hold.ts`、`src/link/holds.ts`、`src/link/holdops.ts`、`src/bosshold.ts`；設計是 `docs/specs/2026-11-26-device-hold.md`）。接管不授予任何權限：它只改變 box 發哪些通知，以及它的主 agent 收到哪些由程式寫的文字。

<details>
<summary>細節</summary>

**設定。** 主 agent 以 `link_request` `hold`（`device`，可選的 `hours`）提出，老闆在對話框核准；自動模式下，這個請求和其他 `link_request` 一樣等老闆回來，所以要在離開前設好。老闆也可以直接打 `/boss link hold <box> [--main <name|key>] [--hours n]`，會先問過；接管的主 agent 是下指令的這個 session，除非 `--main` 指名另一個。沒有 `--hours` 就沒有期限。以下情況在詢問任何人之前就拒絕：這台裝置是無人值守、box 是有人值守、要接管的是塔台，或團隊名冊上有隊友最新的 `caps` 沒有列出 `board.holds`（拒絕訊息會點名這些裝置：舊版會丟掉這些看板）。接管寫在 `<state dir>/link/holds.json`，每台 box 一筆：新的會取代這台裝置先前對它的接管。

**在線路上。** 只有每個隊友都列出 `board.holds` 時，控制者的 `board` 才把接管當第三個欄位帶上：`holds: [{device, by, since, until?, role}]`（至多 8 筆）。`role` `holds` 指出 box，`by` 是那個主 agent 的看板條目 id（session id 不離開這台電腦），`since` 是開始的時間。沒有產能列時，第二個欄位是空的。帶著接管的看板至少每 10 分鐘送一次，relay 不必改。box 在自己的看板以 `role` `held` 回應它認可的接管，控制者就是這樣知道接管已生效。

**誰可以接管。** box 依自己的 policy 判斷，絕不依訊息本身，檢查和遠端停止相同：box 是無人值守，送出者是名冊上有人值守的成員，而且 box 的 policy 以 `dispatch` 信任它。只要該送出者最新的看板指名這台 box、看板自己的 `ts` 不超過 30 分鐘、`until` 還沒到，而且 box 的老闆沒有在那裡結束它，接管就生效。生效中的接管維持不變；否則最早的 `since` 勝出，第二個接管者被拒，也不會收到任何通知。sb server 的產能監看每分鐘把判定寫進 `capacity/_hold.json`，session 把它當作 5 分鐘內有效。重啟後，link holder 要稍晚才從 relay 拿回看板，所以看板裡暫時找不到的接管者保有它的接管 5 分鐘，不會誤報結束；剛啟動的控制者在隊友的 `caps` 回來之前，90 秒內不送看板。

**在 box 上。** box 對它的主塔台、值守主 agent 與每個協調者主 agent 各說一次（`sb: this device is held by main "work-on" on "mac" (k3f9qa) since 01:52; … start no new work of your own, pause loops/watches that pick tickets; sb tells you when it ends.`），之後才在那裡開始的協調者也一樣；結束時也只說一次，附上原因（`released`、`lapsed`、`revoked`、`ended here`）和恢復接工作的提醒。標記存在 `capacity/_sent.json`，所以重啟後兩者都不重發。接管期間，box 不為自己的主 agent 發 `under`，因為它的空間屬於接管者。`stale` 主 agent 收到的那份會說：做完手上那件或回報卡住、不開新工作，把不會開始的 todo 刪掉或設 `metadata.waitsOn`；值守主 agent 那份則說不要再派新工作到這裡。閒置提醒、值守主 agent 的喚醒、復活與塔台的簡報都帶上接管的說明。box 的工作者入口只接受接管者送來的工作池項目（`held by <label>: its capacity is that device's`）。

**結束。** 主 agent 以 `link_request` `release`（`device`）解除自己的接管，不經對話框，因為這只會縮小它接管的範圍。控制者的老闆以 `/boss link release <box>` 解除。接管的主 agent 從 pi-intercom 的清單消失 2 分鐘，它的接管就結束。換手時接管移給接班者（`src/rotclose.ts`）。控制者沉默時，接管在 30 分鐘後失效。從名冊移除，或信任降到 `dispatch` 以下，在下一次檢查時撤銷。box 的老闆以 `/boss link held end`（會先問過）在那裡結束它：box 從此不理會那筆接管，恢復接自己的工作，並送一則 `hold-ended` 通知給控制者，那裡接管的主 agent 會收到一次。

**在哪裡看得到。** 在 box 上：`board_read` 的 `held` 區段（`device`、`label`、`short`、`main`、`sinceSecondsAgo`）、`/boss board` 標題下一行 `held by …`、主塔台頁面的看板摺疊行，以及 `/boss link held`。在控制者上：`board_read` 的 `holds` 區段（每台 box 與它的主 agent、`honoured`、`boxBoardSecondsAgo`）、一行 `holds "box 2" (k3f9qa) · work-on · honoured`、摺疊行裡相同的內容，以及 `/boss link holds`。遠端列帶著 `holds` 與 `heldBy`，所以第三台裝置看得到兩邊。當它接管、而且看板回應了接管的 box，有 1 點空間且負載低於每核 0.7 達 10 分鐘，接管的主 agent 會收到 `capacity held-room · device "box 2" (k3f9qa) · 6 / 16 pts · load 3.1 / 32 cores · you hold it: post pool work or release it`。它也會收到那台 box 的 `device-silent` 與 `quota` 通知；從 0.135.0 起，只有它和值守主 agent 都沒收下時，主塔台才會收到 `quota`。

</details>

#### 等待看板上的工作

把連結用空格隔開，填進 todo 的 `waitsOn`，例如 `car:817d7ebf1 car:a2e6a6c1e`。即使是別人送的車單，每台車落地時，sb server 都會通知等待的主 agent。第一則通知寫 `1 of 2`；直到 `2 of 2`，才會提醒它清除 `waitsOn`。車被撤下或退回也會通知，但不算落地。

只有用 `todo create`（含批次建立）或 `todo update` 設定 `waitsOn` 時，sb 才會檢查新填的值，直接填寫或透過 `metadata.waitsOn` 設定都一樣。
如果第一個詞以 `car:`、`train:`、`item:`、`todo:`、`ticket:` 或 `release:` 開頭，每個詞都必須是連結。
例如填入 `car:817d7ebf1 later`，pi-todo-ledger 會拒絕整次變更，指出第一個不合格式的詞是 `later`，並列出可用的格式。
第一個詞沒有上述前綴時，`waitsOn` 就算一般文字，例如 `Wei Hung` 或 `CI`。

**用文字寫出 sb 能追蹤的工作**不會喚醒任何人。因此，主 agent 呼叫工具設定或改寫這類文字時，sb 會拒絕，並指出該用哪個連結（`src/pool/waitnames.ts`；設計見 `docs/specs/2026-12-29-wait-links.md`）：
- 工作階段 ID、它的前八碼，或一個仍開著或已掛起的主 agent 的確切名稱：列出該主 agent 最多五項未完成的待辦，以 `todo:<uid>` 表示，最相符的排在前面。沒有合適的待辦時，用 `call_peer` 問該主 agent 哪個 `todo:<uid>` 涵蓋這項工作。已交接的主 agent 以接班者為準。
- `<session8> #<id>`：該項待辦。
- 本機有未結紀錄的票：`ticket:<id>`。本機沒有未結紀錄、但另一個主 agent 有未完成待辦綁著這張票時，改用該項待辦。
- 尚未結束的車、列車或工作池項目：對應的連結。
- 已有該應用程式在該環境的發布紀錄時，等待發布用 `release:<app>/<env>@<version>`。

只認識別碼、確切名稱和已知的應用程式，不猜。文字明說不等、只交代通知的名稱（`不以 …`、`不擋 …`、`tell …`），或出現在後續步驟的名稱（`; then …`），都不算。但後續步驟若以名稱開頭（`; then MP-7700 closes`），也會等那項工作。批次操作會一次指出所有這類文字。已結束的工作、sb 不認得的工作、路徑、主 agent 自己的工作階段，以及待辦綁定的票，都放行。若文字只是提到那項工作，真正結束等待的是別的事，就在末尾加上 `only named: <why>`；理由會留在等待欄位裡。同一工作階段裡，相同文字最多拒絕兩次，之後會放行並計入統計。
隊友的工作階段和塔台 run 不會收到這種回覆；匯入、移動或修改其他欄位也不會因此被拒絕。

`board_read {only: "capacity"}` 以 `wordWaits` 統計各主 agent 和整台裝置有多少筆未結等待用文字寫出了這類工作；裝置那一行會寫 `3 waits in words name work`。[待收尾的待辦](#wrapping-up-an-idle-main)通知會點出這類舊等待及其替代連結，每筆等待只提一次。

即使舊 todo 的連結清單格式有誤，仍可匯入、移動、修改別的欄位或標成完成。

`car:` 後接 7 到 40 個十六進位數字。`train:` 等到第一台車落地；列車若已結束卻沒有車落地，sb 會通知，但不算達成；`item:` 等到工作池項目完成。
`todo:<session8>#<id>` 或 `todo:<uid>` 等到容量檔記下該 todo 已完成。刪除的待辦會通知為 `deleted, not done`，不算達成，除非它先完成才刪除：工作做完後常會清空清單，工作階段檔案會記下它原先的狀態。主 agent 用的是舊版 sb、把刪除記得跟完成一樣時，也照這個規則判定。從工作池認領的副本退回後，就改等對應的工作池項目。
移交 todo 時，只有原 session 的 `todo:<session8>#<id>` 算達成。
如果移給別的 session，`todo:<uid>` 要等接手的 session 完成這筆 todo。
如果 sb 核對移交紀錄後，確認這筆 todo 已移到本機工作池，原 UID 就要等對應的項目變成 `done`。
即使匯入後換了 UID，完成匯入的 todo 也算達成；用 `pool done` 結案也算。
工作做完了，但 todo 本身的檢查永遠無法通過時，持有者可用 `pool done {item, why}` 結束已匯入的項目：`why` 指明 commit 或 `release:<app>/<env>@<version>`，並說明為什麼無法通過。commit 必須存在於這台電腦上該項目的專案，發布也必須有紀錄（帶 `release:` 連結呼叫 `pool done` 就會記下發布）。這項工作的車廂已送出、還在等或正在跑時，呼叫會被拒絕；車廂落地才結案。項目歷程會保留理由，todo 會移交給已完成的項目，所以沒有工作退回池子。`tower_memory` 會拒絕要求老闆丟掉工作池項目的卡片。
退回工作或刪除領取的副本都不算完成。
工作池項目被撤下，不算達成該項目的連結，也不算達成移入該項目的待辦連結。等 `ticket:` 時，相關的車落地只會收到進度通知，必須等綁定這張票的工作庫紀錄顯示已完成才算達成；歸檔後留下的結案紀錄也算。主 agent 用 `pool done` 回報 `release:<app>/<env>@<version>`；塔台日誌會記下回報者，同一環境等待該版本或更早版本的工作就會收到通知。一般文字裡，只有用空白隔開的已知車頭 SHA 前綴（至少七碼）或已知列車代碼算連結；光寫票號不算。

如果車的 SHA 前綴對應兩個提交、兩個專案用了同一列車代碼，或兩個 session 的 UUID 前八碼相同，sb 只會為該連結送一次 `ambiguous` 通知，不會把它算成已達成。車的 SHA 可多填幾碼，直到只對應一台車；列車代碼重複時，改填你要等的那台車的 `car:<sha>`；session 前綴重複時，改用該筆 todo 的 `todo:<uid>`。若連完整的車頭 SHA 都相同，改用能辨別的列車或 todo 連結。

sb server 每分鐘檢查一次，車籍狀態改變時也會檢查。
等待的主 agent 交接後，由接班者收通知；如果該 session 不在線，就改通知塔台。
每次檢查最多給每個主 agent 一則訊息，每筆等待各占一行。同一筆等待的多個連結若一起了結，合併成一行。
把 todo 移給接班者會保留 UID，不會重送通知。但前任收到等待已結束的通知滿一天後，如果那筆等待還在，也會通知接班者一次。
已完成又重開的待辦算未完成。它再次完成時，只通知第一次通知之後才設定的等待；原本一直沒清掉的等待不會收到第二次通知。
若有主 agent 收不到通知，或查不到它的統籌，server 會記下來，先通知其他人，下次檢查時再試。
沒有 UID 的舊 todo 則以本機 `#id` 辨識；如果移交後換了編號，就可能再收到一次通知。
sb server 不會代改 todo。

**連結旁的日期**是最晚查看的時間：哪個條件先到，就在那時通知主 agent。如果所有連結都在 `until` 前達成，通知會請主 agent 清除兩個欄位並接手待辦。sb 從一般文字裡辨識出的連結不會讓有日期的等待提前結束，因為文字可能還提到別的事。工作池項目和認領後建立的待辦仍要等兩個條件都達成，因為日期可能是為了等核准。

**要等的待辦可能不在任何開著的主 agent 的清單裡。** 如果目前沒有開著的主 agent 持有 `todo:` 指向的待辦，sb 就去讀所有有紀錄的主 agent 的待辦清單（`src/server/todoseek.ts`）。例如，待辦可能已由退出的主 agent 完成、由前任在交接前完成、留在已掛起的主 agent 那裡，或排在 64 筆以上較新的結案紀錄之後。查詢結果保留十分鐘。

**誰在等你的工作。** 有待辦被其他主 agent 等待時，待辦的負責人下次呼叫 `todo` 就會在結果裡看到，每個等待者只提示一次：`others wait for your todos: #12 "Weekly cut" ← 01a2b1d5 #698 (integ)`（`src/pool/waitedby.ts`）。

todo 或工作池項目等一個連結滿 15 分鐘還沒等到結果，sb 就會提醒該連結指向的工作負責人。第一次提醒會喚醒負責人；之後相隔一天的兩次是備註，它下一輪才讀：提醒不要求回覆，一直沒結束的等待，稍後會送到等待方和它的統籌那裡。
如果等的是待辦連結，而經過移轉與交接後，這項工作正好由等待的工作階段負責，sb 就不發提醒。
等 `car:` 時，sb 提醒協調者；等 `train:` 時，提醒收車紀錄或調車場記載的整合員。
等 `ticket:` 時，sb 先找本機票單持有人查詢結果中第一筆 `doing` 的負責人，找不到才查本機認領紀錄。
等 `item:` 時，sb 提醒認領者；等 `todo:` 時，提醒持有該筆未結 todo 的 session。
負責人交接後，提醒會送給接手的 session；若它不在線上，就改通知塔台。若負責人已掛起，則不提醒（見下文）。
提醒只列連結，不列等待中的工作內容，sb 也只查本機。
`until` 還沒到、等待 `release:`、查不到連結、連結指向不明或工作已結束時，都不提醒。

**第三次提醒之後**，sb 不再提醒負責人。24 小時後通知等待者一次，再過一分鐘通知等待者的專案統籌；沒有統籌就通知塔台。如果查過這台電腦的待辦清單、認領紀錄和工作池都找不到持有者，兩則通知都在原本該發第一次提醒的時間過了三天後送出，並列出查過的地方。持有者把工作延到指定日期，仍算有持有者，不發通知。同一個主 agent 有多筆等待指向同一連結時，合併成一行。

**沒有任何條件能結束的等待**，只通知等待者一次，說明原因以及還能怎麼處理。如果所有清單都找不到某項待辦，或待辦還開著，但所屬的主 agent 已關閉，sb 會在一小時後通知。如果這台電腦沒有某台車、列車、票、工作池項目或發布的紀錄，sb 會在一天後通知，即使中途交接也一樣。通知會說明本機目前還沒有能得知它何時結束的紀錄；之後如果有了紀錄，仍可結束等待。檔案讀不到，不足以做出這種判斷。等待仍然有效，系統不會自動開啟任何東西。[設計文件](specs/2026-12-29-wait-links.md#5-when-a-wait-can-no-longer-be-met)的表格列出所有情況。

**被 sb 掛起的主 agent**，會在自己的等待結束時被喚醒。喚醒訊息會一次列出所有已了結的連結和接下來該做的事，不會再送第二則。若等待已不可能結束，也會喚醒它；清單上的那一列會一直標示這個情況，直到分頁開啟。如果別人在等它的工作，則不提醒它：它的待辦也全都在等，等到了就會重新開啟。若無法重開，就改提醒塔台。三次提醒後的最後一則通知送給統籌或塔台，不會喚醒已掛起的等待者。各種情況列在[設計文件](specs/2026-12-29-wait-links.md#7-a-main-that-sb-put-away)的表格裡。

**互相卡成一圈的等待**不會結束。如果主 agent 透過 `waitsOn` 或 `blockedBy` 補上會形成循環的最後一環，sb 會拒絕呼叫並列出整圈：`your #3 → #7 of main 01a29cc3 → your #3`。檢查會沿著其他主 agent 的待辦（包括已掛起的）、工作池項目，以及被退回的車追下去。移除連結一律不拒絕。兩次呼叫同時發生，仍可能形成循環，所以每分鐘會檢查一次整張關係圖（`src/pool/waitcircle.ts`）。循環裡的每個主 agent 都會收到一次通知，大家收到的解法相同：從醒著的主 agent 中，選最後設定等待的那個來拆開循環。若全都已掛起，就通知塔台。循環裡的連結若附有日期，到期時會解除該處的等待；通知會寫明時間。

同一輪檢查中，若有多筆工作等同一個連結，sb 只提醒同一位負責人一次。
每筆等待最多提醒三次，從上次成功送達算起，至少相隔 24 小時。
交接或重啟都不重新計次，認領的項目和匯入的 todo 也只算一筆等待。
本機容量檔列出未結 todo 的識別碼、各連結開始等待的時間，以及最近 64 筆完成或刪除的 todo，三份索引都不經 Straw Link 傳送。
每分鐘檢查時，sb 會從 `pool/_sent.json` 清掉等待已結束且至少七天前的通知與提醒紀錄；只要原 session 或接班者還能復原，就保留該筆 todo 的紀錄。

#### 誰持有這張票

`cli.mjs owner <id> [--here] [--json]`、`board_read({ ticket })` 與 `/boss owner <id>` 都能查詢現在誰持有這張票，用的是 sb server 的同一個操作 `owner`（`src/owner.ts`、`src/ownersources.ts`、`src/server/ownerops.ts`、`src/boardowner.ts`；設計是 `docs/specs/2026-12-09-owner-lookup.md`）。它先列出本機所有符合的紀錄，不等其他裝置回覆。

**不要從工作池開票。** 工作池項目掛起至少一天，或放了一天沒動，sb 就會在追蹤系統開票，除非文字已經寫了票號（`APP-12`）。`config.json` 的 `pool.noTickets` 列出不讓 sb 自動開票的專案資料夾；`/boss pool promote` 仍然可以開票。

**誰領了這張票？** 開啟工作池、搭配 pi-team-work 0.7 與 ttt 4.2 時，`team_work start` 會先在本機保留這張票，再由 ttt 向來源系統領票。
即使還沒匯入 todo，也能查到領票的 pi session；交接後則顯示接手的 session。
同專案別的 session 再領同一張票，會收到持有者的 id，不能重複領票。

sb server 每分鐘查一次工作紀錄，看到票已釋出、結案或取消，就清除本機的領票紀錄；過了 10 分鐘仍未領到，也會清除。
票結案或取消時，sb 會通知持有者一次，除非這張票的 todo 都已完成。
持有者連續離線超過 30 分鐘，sb 會清除本機的領票紀錄，並通知專案塔台一次，說明如何用 `team_work pickup <id>` 接手。
票在來源系統仍是 In Progress。

**只是列在清單上嗎？** 別處的主 agent 若只把這張票列為尚未開始的待辦、沒有認領，不會擋住開工。
開工的人會看到票在誰的清單上、在哪台裝置。
舊版 sb 的裝置查到這種票時只會收到否定答覆；它自己回報有這種票時，仍算持有。

<details>
<summary>細節</summary>

**來源。** 每個主 agent 的容量檔：它的票號索引（每個帶票號的未完成 todo，接著是已完成的，最多 64 筆，各帶 `since`，即那張票第一次出現在那個 todo 上的時間，`/reload` 後保留），以及主旨提到這個 id 的未完成 todo。另有主 agent 欠的回覆、收尾紀錄（收尾時帶票號的未完成 todo，以及誰接手）、工作池的項目與本機領票紀錄、列車看板與調車場、這台裝置替隊友跑的 link job，以及 server 記憶體裡的車簿（轉交、正在列車上或等列車的車、它的結局，重啟後則以 `unconfirmed (restart)` 顯示的歷史）。索引不離開這台電腦：容量讀取端不讀它，所以看板、裝置列與送給盟友的線路都不帶它。

**比對。** 查詢與每個記錄的 id 都先過看板的票號檢查（`ticketField`），再不分大小寫：`abc-42` 就是 `ABC-42`，而 `#92` 不是 `acme#92`。檢查後變空的 id 會被拒絕，並說明允許的格式。命中分 `ticket`（記錄的 id）與 `subject`（id 以完整詞出現在 todo 主旨、計畫節點、工作池任務或欠的回覆開頭：`fix ABC-12:` 裡有 `ABC-12`，`ABC-123` 裡沒有）。

**答案。** JSON，含 `ticket`、`at`、`conflict` 與 `owners`；每一筆有 `kind`（`main`、`train`、`integrator`、`car`、`pool`、`job`、`closeout`）、`relation`（`doing`、`next`、`done`、`forwarded`、`waiting`、`riding`、`landed`、`returned`、`dropped`、`open`、`claimed`、`sent`、`owes`、`unknown`）、`match`、session 與它的名稱、工作區與分頁、狀態、`since`、綁定的子代理與它是否在跑，以及 `evidence`。順序是進行中、等待中、已結束。來源提到的 session（車的協調者、工作池認領者、已死的主 agent）會沿著它的傳承（交接、輪替、收養）對到最新的那一個，舊 id 放在 `via`。server 最近一次看網路時沒看到的主 agent 標為 `dead`，收尾紀錄標為 `closed`。兩個活著的主 agent 都以票號把它標成進行中時，`conflict: true`，並附一行說明。CLI 每個持有者印一行，用本地時間。

**車廂退回後，有人重送嗎？** 比對 `returned` 和 `forwarded` 兩列的 app 與完整 commit SHA。
同一張票、同一個 app、同一筆 SHA 若有較晚的 `forwarded` 紀錄，表示塔台又轉送了這份車廂單，本機車簿還沒有新的接件紀錄。
調車場的 `opened` 只記錄列車 session 已開啟。
只有 `forming` 和 `departing` 的列車才可能在調車場顯示 `waiting`。
只要 `land` 步驟完成且未作廢，即使失敗，列車也已結束。
列車那一列會標記 `ended`，車廂已合併就顯示 `landed`，否則顯示 `done`。
轉送紀錄 24 小時後就過期，server 重啟後也可能只剩未確認的歷史紀錄。
查不到紀錄，不能斷定沒人重送。
若 `resend` 顯示 `unknown`，請到列車或整合員所在的主機執行 `cli.mjs owner <id> --json`，核對 app 和 SHA。

**界限。** 這個操作只在被請求時跑：用 `fs/promises` 讀檔（最新的 64 個主 agent 容量檔與最新的 64 個列車看板；傳承要追的角色紀錄與收尾紀錄每次請求只讀一次），用容量監看最近一次看到的網路（不呼叫 Herdr 或 git，不開行程），2 秒後停下。`partial` 列出逾時或超過上限的來源，讀不到列車紀錄時也會標記。

**其他裝置。** server 只向同專案的團隊查詢：這張票所屬的專案目錄必須是團隊綁定的目錄，或位在該目錄下。
查持有者時，本機工作池項目或保留紀錄上的完整票號必須只對應到一個專案。
認領時，server 會核對所選工作池裡的保留紀錄。
若無法確認專案，server 不會送出任何訊息，並將裝置列為 `not asked`（未查詢）。
即使專案相符，也要兩台裝置都確認彼此的信任層級是 `dispatch`，且都對同一團隊分享 `status` 後，server 才送出票號。
每台裝置每分鐘向同一台裝置發出與接受的查詢各限 12 次。
查持有者最多用其中 6 次，所以即使查了一長串工單，認領查詢仍有名額可取得回覆。
`cli.mjs owner <id> --here` 只用這台電腦上的資料回答，不問其他裝置。
`peers` 列出對方的回覆：團隊專案裡是否有仍在線的主 agent 持有這張票，票號須完全相符；有的話，只附上遮蔽敏感資訊後的名稱和關係（`doing`、`waiting` 或 `car`）。
看板仍不帶票號，收到查詢的裝置也不會轉問其他裝置。
若 `unknown` 顯示 `pending`，請在第一次查詢後 5 到 15 秒內再查同一張票，就能看到稍晚送達的回覆。
即使同屬多個團隊，每台裝置也只列一次。
`unknown` 裡的 `not asked` 表示無法確認是同一專案、對方版本不支援，或本機設定不允許查詢；`rate limited` 表示本機已用完查詢次數；`no answer` 表示 5 秒內沒收到可用的回覆。
這幾種情況都不代表沒人持有這張票。

**沒有 server 時。** `board_read({ ticket })` 與 `/boss owner` 用 session 自己看到的網路自行讀檔，並說 `cars: unknown (sb server not running)`；`cli.mjs owner` 會拒絕，並說明如何啟動 server。遠端回合裡 `board_read` 不給 `owners`，就像不給 `pool`。塔台回合的 `board_read({ ticket })` 直接問 server 的操作。

</details>

### 現在有事要老闆回答嗎？

指示器可以定期讀取 `<state dir>/attention.json` 或執行 `cli.mjs attention`，兩者都不需要擁有者的控制 socket。
主要 sb 伺服器會一次換上整份檔案，權限為 `0600`，每分鐘至少更新一次。
檔案只有五個欄位：`v`（1）、`state`、`computedAt`（ISO 時間戳記）、`scope`（`boss-waits,owner-dialogs,run-dialogs,link-dialogs`）和 `freshForMs`（60000）。
`active` 表示塔台卡片、本機對話框（含編輯器與 `secret_drop`），或轉送來的提問或核准請求仍在等老闆回答。按過的卡片不再計入，除非下一步還要輸入機密值。橋接程式只回報機密輸入框是否開啟。閒置窗格和排隊等候的建置都不算。
`clear` 表示已讀完範圍內的所有來源。Link 未設定或政策遭拒時，不會有來自 Link 的待答事項；已停止或本機沒有團隊檔案的團隊也不計入。若沒看到待答事項，但應該回報的來源無法回報（例如 Link 持有者尚未啟動），結果就是 `unknown`。
伺服器停止時會寫入 `unknown`，但當機可能留下舊檔。請比照 CLI：檔案不存在、讀不到、時間戳記在未來，或檔案所記時間距今已超過 `freshForMs`，都視為 `unknown`。

### 自動模式

給老闆不在、而且沒有任何事可以等他的時候用（`src/auto.ts`、`autostate.ts`、`autotext.ts`、`autoscope.ts`、`bossauto.ts`、`declined.ts`、`server/automode.ts`、`autoops.ts`、`autoback.ts`、`autotower.ts`、`autoround.ts`、`nightrule.ts`、`nightwords.ts`、`nightlist.ts`、`gui/auto.ts`；原設計見 `docs/specs/2026-11-09-auto-mode.md`，由 `docs/specs/2026-11-21-auto-return.md` 修訂，其中退回擱置卡片的做法已由老闆 2026-12-06 的決定取代；收集輪次和夜間規則見 `docs/specs/2026-12-25-auto-alert.md`）。它涵蓋這台電腦和它上面的每個 Herdr slot；Straw Link 的隊友不會被告知，無人值守裝置也沒有它。

狀態，以及狀態之間的門：

```mermaid
flowchart TD
    Off(["關閉"]) -->|"/boss auto on"| Staged(["暫存"])
    Staged -->|"老闆確認"| On(["開啟"])
    Staged -->|"10 分鐘後<br/>失效"| Off
    Off -->|"頁面上的兩次點擊，<br/>或主塔台的 boss_auto"| On
    On -->|"任何一道門；<br/>寫出回來的清單"| Off
```

#### 一個狀態，只由伺服器寫入

主要伺服器寫入 `<state>/auto.json`（`on`、`since`、是誰切換的、一個 `rev` 和一個雜湊；無法讀回的狀態不會寫入），並在它之前先寫入 `auto-own.json`（同一筆紀錄、一個暫存的 `on`，以及它用過的主塔台用語）。每個 session 都讀 `auto.json`；不是伺服器自己做的寫入，會在 2 秒內以新的 rev 放回去，不取消任何東西，並被列出。讀不了的檔案保留最後的狀態。在伺服器的 `auto-check` 說 rev 是它自己的之前，不會取消任何東西；拒絕則立刻跟著檔案走。

#### 誰可以切換

只有老闆自己的動作：輸入的 `/boss auto`（`on` 暫存一個請求，由終端機詢問；沒有任何東西能透過 socket 一步就開啟）、GUI 的開關，以及主塔台的 `boss_auto`。主塔台的工具依老闆在這次執行所回報為由老闆啟動的輪次（不是按下的事件，或在主塔台 pane 輸入的一行）裡說的話行動，伺服器會對照一份固定清單來讀它：問題、否定、同時兩個方向，或用過的話都會被拒絕。主塔台的工具可直接開啟或關閉，不必確認（老闆在 2026-11-21 的決定：「on/off 都直接切」）。透過控制 socket 送出的 `on` 會先留下待處理紀錄，須由老闆在該終端機或用 GUI 上的按鈕確認；10 分鐘後失效。`/boss auto on` 可帶上老闆的話（最多 180 個字元，不截斷），原話存入紀錄；有[收集輪次](#收集輪次)時，還會送到每個 session。執行 token、operate session 和工作區塔台都得不到。

#### 它拒絕什麼

在每個 session（主 agent、聊天者、火車、子 agent）裡，新的 `ask_user_question`、`question`、`robot_hand`、`secret_drop`、`link_request` 或 `mcp` 瀏覽器登入都被拒絕，並附上一則說老闆不在的備註；若是主 agent，備註也會請它改用卡片提問（見[夜間規則](#夜間規則)）；工具呼叫裡開啟的確認或 prompt 以 Escape 回答，而不畫出來；Straw Link 的關卡確認被拒絕（`no one can confirm this here now`）；pi 的信任問題回答「不信任」，只有頁面的 `open/base` 啟動的 pane 例外：那是人要求開的專案，所以它的問題照常詢問。agent 的 `boss_wait_ask` 同樣被拒絕，開著的也會結束：卡片會擱置到自動模式結束。

<details>
<summary>細節</summary>

sb server 把它啟動的 pane 清單（每個 pane 附它的資料夾）留在自己的記憶體裡，直到該次開啟加入為止，pane 裡的 pi 透過 control socket 問它（`open-intent`）；沒有回答、較舊的伺服器，或重新啟動過的伺服器，都是平常的「不信任」，而且不為此寫入或讀取任何磁碟上的清單。詢問方透過伺服器的紀錄（`server.json`）找到伺服器，和每個 control 請求一樣，所以同一使用者的行程若換掉那份紀錄並回應 socket，就能對任何 pane 回答「是」；這不授予任何信任，問題只是等一個人來回答。老闆自己的 `/boss` 指令仍會畫出它們的確認。`call_tower`、`intercom ask`、`caller_ping`、monitor、loop 和 `subagent` 不被拒絕；`show_doc` 允許，並說不要等它的表單。

</details>

#### 夜間規則

自動模式開著時，主 agent 用 `cli.mjs auto ask` 提問，每次從標準輸入送一張 JSON 卡片，伺服器在同一次呼叫中答覆（`server/nightrule.ts`；老闆 2026-12-25 的話：「能復原的照建議做，早上列給你」）。只有以下條件全都符合，主 agent 才能照自己的建議做：卡片載明不涉及老闆的五個例外（正式區、刪除資料、誰能看或改資料、花錢、對外傳送）；不在 `elsewhere` 造成改動；寫明如何復原；問題、選項或理由的用字都沒有指向任何例外；而且是新問題。其餘卡片保持開啟，留到早上，主 agent 會收到通知，繼續做別的工作。

- **影響範圍。** 每張卡片都要在 `where` 寫明動作會在哪些地方造成改動：`own`（只有主 agent 自己的工作會用到的檔案，以及它自己尚未合併的分支，不論本機或遠端）、`test`（沒有客戶使用的測試環境）、`ticket`（只有自己團隊會看的工單），或 `elsewhere`（其他任何地方，例如共用分支、別人也會用的機器，或其他人）。有 `elsewhere` 就一定要等，沒填 `where` 則直接拒絕。主 agent 比起判斷風險類別，更清楚改動會發生在哪裡；詞表也列不盡所有有風險的動作。
- **用字。** 中英文都比對同一份收錄範圍較廣的詞表，集中在 `server/nightwords.ts`；多留一張本來不用等的卡片，早上也只多一行。大小寫、全形半形、排版符號和簡體字都不影響判斷。提到部署就算正式區，除非文字明確寫著只部署到測試環境（例如「deploy the fix to staging」、「測試區重新部署」）。讀不準就等。若卡片只改動主 agent 自己的工作，大部分與權限和金錢有關的英文詞不比對，因為它們是程式碼裡的名稱；但機密、購買和金額仍會比對，中英文都一樣。
- **復原。** 開頭必須是固定清單上的動作，並寫明對象，例如「還原該提交」、「改回舊的設定值」或 `git revert <commit>`（`server/undoform.ts`）。語帶條件、疑問或否定就不算。其他寫法也視同沒有復原方法，包括「可以復原」和「有備份的話就還原」。如果卡片只因這一項而必須等，主 agent 會收到可用的動作清單，可以用其中一個動作重送同一張卡片。伺服器會重新判斷，並關閉原卡片。
- **問過的問題。** 同一張卡片會得到第一次的結果。同一個問題換了事實，或另一個主 agent 已問過，都要等，除非夜間規則先前已放行。主 agent 今晚已有一張等待中、撤回或關閉的卡片，換句話重問時，只要指名原卡或其工單，或大部分用字相同，也要等。
- **先寫入紀錄。** 主 agent 收到放行通知前，伺服器會先把結果寫到卡片上（`ruled`）。那不是老闆的回答：`auto show Q12` 會顯示「NOT ANSWERED BY THE BOSS」。
- **限主 agent。** 子 agent 請自己的主 agent 提問；火車與分頁內其他 session 透過塔台提問。隊友的輪次不能貼卡：該輪次的每次 shell 呼叫都有標記，不論它執行什麼。

規則依主 agent 填的內容判斷。若它填錯影響範圍，又用詞表沒有收錄的字描述動作，還是會放行；它填的內容會連同影響範圍，以它的名字列在早上的清單上。規則不會增加權限：發版關卡、hook 和信任層級照舊。

#### 收集輪次

`/boss auto alert [words]` 會請本機仍有工作在進行的主 agent 回報計畫和問題，指令立即返回（`server/autoround.ts`；`auto-round.json` 和 `auto.json` 在同一目錄）。
老闆輸入指令的 pane 負責收集回報。狀態列會顯示有多少主 agent 已回、幾張卡片待決。
再發一次 alert 會更新這輪，保留計畫、卡片、答案和目標時間。負責收集的主 agent 會查看老闆的新指示是否改了目標時間。
到達目標時間、距老闆最後一次交代滿 12 小時，或老闆用 `/boss auto off` 結束時，便停止收集。

在本機終端機輸入 `/boss auto ask`，會打開和負責收集的主 agent 不帶 ids 呼叫 `boss_wait_ask` 時相同的決策清單（`src/autocollect.ts`、`src/autosheet.ts`）。
清單按專案分組，每張卡片各有一個分頁，最後是 **Submit**。
不在文字輸入區時，按 Tab、Shift+Tab、→ 或 ← 可以切換分頁，不會作答。
標題列出專案名稱和完整問題；按 PgUp 或 PgDn 可以捲動較長的卡片與確認畫面。
需要決定的卡片先列建議選項，再列其他選項、**自行輸入** 和**拒絕**。
用 ↑ 或 ↓ 選好再按 Enter，也可以直接按 1 到 9 的列號。
游標一移到文字列就會開啟輸入區；Shift+Enter 換行，Ctrl+U 清空草稿。
等待卡會列出可以按的選項、**自行輸入** 和略過。寫在這裡的話，要等確認後才會送出，和用 `/boss wait` 回覆那張卡一樣（`tower-event` 或 `head-event`，帶 `answers`）。
這則回覆會附上老闆看到的那張卡的摘要碼。卡片之後改過或關閉、自動模式開著、裝置無人值守，或內容看起來像金鑰時，伺服器都不會把它排進隊伍。
伺服器把那個等待事項標成已回答，才算送出；否則卡片會留著，並顯示老闆寫的話供他複製。
已經回覆過的等待卡不會再列出來，要由它的塔台結案。
機密卡的輸入欄會註明：這裡只收訊息，不收機密內容。
輸入時按 Tab 鍵不會有動作，但貼上文字裡的定位字元會保留。
按一次 `n` 就會開啟輸入欄，卡片很長時也一樣；最下面一行會註明開的是哪一種。
在需要決定的卡片上，停在選項時是只替那個選項加備註。按 Enter 或 Esc 關閉備註，不會選定該選項。
寫好自己的答案後，也可以回到那張卡片按 `n`，替自己寫的答案加備註。
停在其他列，或在等待卡的任何一列，按 `n` 會開啟這張卡的自行輸入欄。
拒絕不會附帶備註：停在拒絕那一列按 `n`，開啟的是自行輸入欄；確認後，寫的話會取代拒絕，成為這張卡的答案。確認畫面會另外列出未完成的草稿，並註明不會送出。
說明、風險或選項如果還沒全顯示過，按 Enter 會先捲到第一個沒看過的地方，不會標記答案。
選好答案後，清單會標記該分頁，並跳到下一張未答的卡片；都答完了就跳到 **Submit**。
想讓已作答的卡片繼續開著，就回到它的分頁選**清除答案，保留問題**。

**Submit** 按專案列出答案，並顯示還有幾張卡片未答。
確認畫面會統計已作答的卡片中，有幾張涉及正式環境、刪除、存取權、金錢或對外動作，也會統計不能復原和選擇拒絕的張數。
同一張卡片可能算進好幾類。
**採用看過且未答的建議**只會替尚未作答、而且老闆已看過這一版背景和選項的決策卡填入建議答案。
有未完成的答案或備註就不填。確認畫面會列出這些卡片的張數。
只看到分頁名稱不算看過；等待卡一律要逐張選。
只有在**送出答案**上按 Enter 才會送出；沒答的卡片會繼續開著。
選**返回修改**會立刻回到卡片，按 Esc 則離開，不送出。

清單打開時不上鎖：第一個按鍵就有效，還原的草稿或重新整理過的清單也一樣。
由工具開啟清單，或老闆自己下指令後超過一秒才開啟時，確認畫面的游標預設停在**返回修改**。
各類張數顯示滿一秒後，按 ↓ 才會移到**送出答案**。
若老闆的指令在一秒內開啟清單，確認畫面的游標就預設停在**送出答案**。
在確認畫面出現後的第一秒內，若在**送出答案**上按 Enter，什麼都不會送出，這一秒重新起算；行程停住的時間不算。
重新整理後游標仍停在同一題。若那一題已回答、撤回或換掉，它會留在游標下、沒有可選的項目，直到按 Tab、← 或 →。
以 bracketed paste 貼上不會標記也不會送出任何東西；終端機沒有加框的貼上算打字。在確認畫面上，間隔不到 30 毫秒的按鍵也不送出任何東西。

老闆已配對的手機用終端機畫面的按鍵操作這張清單，和這台電腦的鍵盤一樣：按鍵只做標記，只有確認過的畫面才送出。
手機看到的終端機會慢一步，所以手機打過字的清單裡，第一次在**送出答案**按 Enter 不會送出任何東西：游標移到**返回修改**，要送出得再按一次 ↓ 和 Enter。
輸入區的訊息不會進到清單；operate session、隊友的回合、run 和子 agent 和其他地方一樣會被拒絕。
伺服器分不出答案是哪邊的按鍵送出的，所以都記成 `terminal`。
清單裡的 secret 卡仍要在電腦上回答：已配對裝置打過字的清單裡，標記過的 secret 卡不會送出，結果會說明。

清單閒置十分鐘就會關閉，但答案標記和草稿都會保留，在同一個 session 重新載入也不會消失。
讀取失敗就暫停送出。一分鐘仍沒回應，清單就關閉，保留草稿供同一張卡片、同一個摘要值使用。
session 結束時，清單還沒顯示的內容（草稿、勾選時填的文字、還在傳送的答案結果）會留在行程裡等下一個 `session_start`；若行程也結束，就寫到 stdout（`src/sheetwords.ts`）。
伺服器會逐一核對答案是否對應老闆看到的版本，再把記錄下來的回答直接送給各提出者。拒絕時會指明哪張卡片，不影響其他答案。
自動模式開始前沒關閉的卡片繼續等，即使動作可以復原也一樣。老闆可在自動模式結束後用 `/boss auto ask` 回答，或隨時在[頁面和手機上](#ade-裡的留到早上)回答。

老闆已經在別處（聊天、表單、另一個主 agent 的 pane）回答的決策卡，由提問的主 agent 或它輪替後的 session 用 `boss_wait_ask {ids: ["Q12"], quote, where}` 結束，填入老闆的原話和他在哪裡說的（`auto-settle`，`src/server/needsettle.ts`）。
這段話回答整張卡片。若它剛好是某個選項而沒有別的字，就算選了那個選項；其他情況都當作老闆自己的話，不做任何猜測。
卡片會從每一份清單消失，記成由 `owner` 回答，並記下是誰抄錄的，所以 `auto show` 絕不會說老闆是在卡片上回答的。
下列情況會拒絕，卡片維持原狀：別的主 agent、隊友的回合、run、子 agent、無人值守的電腦、看起來像 secret 的文字，以及自動模式開著時、在老闆離開後才提出的卡片。
已經有答案的卡片會連同答案回報。總指揮可以用老闆這一回合在它 pane 裡打的原話結束別的主 agent 的卡片，伺服器會把話送給那個主 agent。
回來時的清單會列出每張這樣結束的卡片和那段話。這種話不能作為[規定](#老闆的規定)的見證。

自動模式會接續這一輪。確認畫面會顯示目標時間、未結卡片有幾張、改動會發生在哪裡，以及哪些主 agent 沒有回報。確認畫面開著時，如果目標時間或未結卡片有變，老闆選 Yes 也不會啟動；畫面會重畫，把「No」放在第一項。接著，session 的 `auto-check` 也會帶上老闆的話、目標時間和負責收集的是誰，通知也會說明。為隊友裝置開啟的主 agent 只收到一般通知，因為通知文字可能傳到那台裝置。Herdr 沒能及時確認 pane 歸誰時，session 不會收到目標時間或老闆的話，會再詢問。老闆在 `/boss auto on` 輸入的話可能另訂時間，因此會叫醒負責收集的 session 重新設定目標時間。此後由老闆啟動自動模式的 pane 負責收集。到了目標時間，伺服器會通知負責收集的 session 一次，請它讓其他主 agent 在安全的停點停下。負責收集的 session 已離開一分鐘且無人接手時，改由主塔台收到這則訊息。收集輪次讀寫失敗，只會影響輪次本身，不影響自動模式切換。

老闆對一項動作的回答有效到自動模式結束；若自動模式沒開，則有效 24 小時。到期時間會寫在卡片上。儲存區會再保留那張卡片 14 天；關於產品本身的回答則保留 90 天。

#### 它取消什麼

開啟時，看到伺服器的 `auto-check` 的 session，會取消它開著的等待：接受取消的擁有者會收到一個，其餘的隨輪次一起結束（中止，然後由一則訊息開始下一個輪次），結果變成 sb 的文字。伺服器的後盾會對每個對話框取消一次，對象是舊的 session 留下、超過 30 秒的等待，並把沒有取消的列為仍在等待；它要等到 bridge 轉來的某個對話框開了 30 秒才讀取網路，而且和對話框轉送器、頁面共用 2 秒內的讀取結果。每個 session 在開啟時被告知一次，結束時被告知一次，但 subagent 只被告知結束：它從被拒絕或被取消的呼叫得知自動模式。沒有輪次在跑時，開啟的通知等下一個輪次，不會自己開始一個，所以絕不會取代 session 啟動時帶的提示。通知不附卡片格式，改由 `auto ask` 在沒有輸入或卡片有誤時印出，並告訴負責收集的 session：收集就是等待。自動模式結束時，若主 agent 或 train 閒置、且在它的 session 裡已經跑過一個輪次（`/reload` 或 session 內的 `/resume` 之後，分支上既有的輪次也算；啟動時，包括 `pi -c`，不算），結束通知會開始一個輪次，讓手上有問題要問老闆的立刻去問（老闆 2026-12-09）；在第一個輪次之前，以及在塔台執行或 subagent 裡，結束通知也等下一個輪次。

#### 塔台

開啟期間，每座塔台和主塔台的簡報會多一行。那時記下的老闆等待事項會被擱置（記憶條目上的 `parked`），開啟時每個開著的也是；卡片的提出者會收到一則 `wait_parked` 訊息，告知不要再問：老闆回來時卡片會拿給他看，他的回答以 `wait_card` 訊息送到。對一個 session 的 `tower_reply`，如果該輪取走了它 `blocked` 的 `call_tower`，會附註它的 `basis`（記憶 id 或不是按下的老闆事件，否則是 `none`）。密鑰卡片的啟動按鈕會被拒絕。

#### 監看

自動模式開著的時候，主要伺服器每 15 分鐘（`WATCH_MS`）讀一次自己的狀態，讀到有新的事才用一則通知 `Auto watch <n>` 叫醒主塔台（`server/autowatch.ts`、`watchops.ts`；設計是 `docs/specs/2026-11-12-auto-watch.md`）。平靜的讀取不叫醒任何人，也不花主塔台一輪：它只推進產出的計時並計數。計時器是伺服器自己的，不是由模型輪詢：它每 30 秒看一次，自動模式結束就停下，重新啟動後接著算，因為它的各項次數和上一次讀取的時間跟著那段期間存在 `auto-period.json` 裡。伺服器停擺超過那個時間（電腦睡眠）時，只讀一次，不會把錯過的每一次都補上。開啟自動模式時若沒有開著的主塔台，伺服器會開一個；夜裡之後才關掉的主塔台不會再開，沒有主塔台的讀取次數會留到早上的清單。讀到新事卻送不到主塔台（沒有開著的主塔台、它已暫停，或它還沒取走上一則通知）會略過並計數，讀不到整張網的讀取也一樣；同一時間只有一則通知在等，正被某一輪主塔台拿著的也算。一則通知要等取走它的主塔台那一輪好好結束，才算一次叫醒，它的發現也才算說過：那一輪結束時把它的鍵寫進主塔台的帳（`head/told.json`），`runs.noticeState` 在主塔台自己的資料夾讀，只有這時才說 `told`。用別的方式離開佇列的通知（伺服器結束了那一輪，例如主塔台被關掉，或佇列被清掉）不算被取走：它的發現仍算沒說過，留給下一則通知和早上的清單。它還在佇列裡或正被某一輪拿著時，它在 `auto-period.json` 裡維持待定，之後的每次讀取都排在它後面略過，平靜的也一樣。在兩輪帶著它當掉後被擱置的通知也不算說過，所以下一則通知會再帶上它的發現；連續兩則被擱置後，監看就不再送通知，直到有一則通知算說過或主塔台重新開啟，這期間的讀取計為略過。通知的鍵帶著通知的序號和讀取的時間，所以一段期間裡不會重複。自動模式結束時，不論有沒有開著的主塔台，監看的通知都從主塔台的資料夾丟掉；正被一輪活著的主塔台拿著的可以做完，那一輪不論怎麼結束，它都跟著消失。這套生命週期以模型檢查過，見 `docs/models/auto-watch/`。次要 Herdr slot 的伺服器不跑監看，這台電腦操作的 box 也不在監看範圍內（它保留自己的監看）。

<details>
<summary>細節</summary>

通知逐一說明每個工作區在伺服器自己讀到的整張網裡的狀況（`factsOf`）：上一次叫醒以來自動模式拒絕或取消的等待，以及此刻正等在對話框上的單位；它的塔台為老闆擱置的等待；已暫停、事件在等卻沒有任何一輪啟動，或握有老闆已回答而它還沒處理的等待的塔台；看板和關卡 30 分鐘沒有動靜（`STUCK_MS`）或寫入者已經不在的火車；主塔台轉交出去、該塔台 30 分鐘沒有取走或沒有動作的訊息；停滯監看還開著的事件；以及上一次叫醒以來的產出。產出是伺服器看得到的部分：寫進看板的行，以及已通知落地的車廂，各自以它發生的時間計。它看不到 commit 和 push，所以不算在內；一個工作區從第一次被看到起 2 小時（`QUIET_MS`）沒有產出就會被標出來，不論它的 pane 顯示什麼，除非它的主 agent 全都閒置、沒有待辦，而且那裡沒有火車在跑。伺服器無法歸到任何工作區的火車或停滯的 session 會另外列出。所謂新的事：上一次叫醒以來被拒絕或取消的等待，或還沒有任何一次叫醒說過的發現。閒置的主 agent 不算：伺服器會[自己喚醒它](#裝置產能)。每個發現在一段期間裡只說一次，主塔台轉交出去而沒有回應的訊息不會在之後的通知裡再出現。

通知有上限：一個工作區裡每種項目三個，需要看的工作區十個（其他的只用一行列出名稱），全文 6,000 字元，從行尾截斷並註明截掉多少。session 寫的每個字（名稱、看板的一行、等待的文字）都經過清理、截短、加引號，看起來像密鑰的會被隱去；通知會說明那些是資料。結尾是主塔台該做的事，這一段永遠不會被截掉。主塔台沒有新增任何工具：它用的是 `tower_send`、`tower_memory`、`board_read` 和 `tower_list`。被擱置或被拒絕的問題若有它記憶裡的長期指示或決定涵蓋，它把那個等待的編號和那條指示的原文送給負責的塔台，由塔台依自己的記憶決定，或把等待記下來留到早上；它絕不超出老闆的授權做決定。主塔台在沒有老闆指示的情況下轉交、而塔台收下的訊息（沒有 `relay` 的 ask）會算成它自己送出的訊息。

</details>

#### 回來的清單

不論以什麼方式結束自動模式，伺服器都會先把每張仍在等待的卡片，不論有沒有擱置（開著、尚未到期，而且還沒按過；密鑰卡只按了第一步的也算）照原樣拿給老闆看（`server/autotower.ts` 的 `showParked`；老闆在 2026-12-06 的決定，取代 2026-11-21 退回提出者的做法：那一夜有六個問題經過擱置、關閉、再問一次，還有一台 box 等了 9.5 小時）。卡片移除擱置標記、保持開著，並標上 `listed`：回來清單取代每張卡片的首次通知；老闆可以在頁面的回來面板、任何 pi 裡的 `/boss wait`，或在主塔台窗格一起回答這些卡片，主塔台以不指名的 `boss_wait_ask` 把它們拿給他看；任何地方第一個回答算數，並像其他卡片一樣送到提出者。不會送任何東西給提出者，也不會叫塔台再問一次，提出者已離開時也一樣。次要 Herdr slot 的伺服器看到主要 slot 關掉自動模式時，也會把自己擱置的卡片再拿出來；回來清單只屬於主要 slot，所以這些卡片不保留 `listed`，會像其他開著的卡片一樣提醒。老闆離開期間已回答的擱置卡片只會移除擱置標記。自動模式開始時塔台沒有運作的卡片從未擱置，但一樣會列入清單，因為它要不是不再通知（先前清單列過），就是在老闆離開時已經通知過了。自動模式結束時沒有運作的塔台不在清單上；它恢復運作後，那份清單漏掉的卡片會移除 `parked` 和 `listed`，像其他開著的卡片一樣提醒。漏掉的卡片包括擱置的卡片，以及先前清單列過、最近一份清單卻沒有列出、仍在等待的卡片。伺服器會拿卡片和存下的清單比對：先比編號，改寫過的卡片則比第一次提出的時間，所以單純重新啟動不會放出任何卡片。清單讀不到時，只放出擱置的卡片。接著伺服器會為這段期間寫入 `<state>/auto-report.json`，並送一個事件給主塔台，請它告訴老闆一次這些卡片在哪裡等，不要一張一張轉告。報告列出每座塔台和主塔台擱置的等待、各 session 的取消與拒絕、塔台決定的回覆、無法取消的等待、外來的寫入，以及夜裡的卡片。報告也記下監看的讀取次數、其中無事發生的次數、叫醒次數、主塔台沒開時的讀取次數、主塔台自行送出的訊息、至少 2 小時沒有產出的工作區，並將所有發現依去向分類：已告知且最後一次讀取時仍未解決、還沒告知任何人（沒有主塔台的 run 取走；若最後一次讀取時已消失，會加註）、只出現在因兩輪主塔台當掉而擱置的通知裡，或出現在最後一則通知裡且還由一輪主塔台持有。每份清單最多列 20 項，其餘只計數；已告知且已消失的發現不列。如果 Mac 睡過，報告、主塔台通知和回來面板都會列出估計的睡眠時間，並註明這段期間沒有巡查。伺服器比較實際經過的時間和每個核心累計的 CPU 時間（含閒置），差距至少一分鐘、也至少占經過時間的 1% 才算睡眠，免得伺服器停機很久後，把累積的時鐘誤差算進去。讀不到計數或計數歸零就不算。喚醒後，伺服器會等 30 秒才補做一次巡查。印出的清單先列卡片（`server/nightlist.ts`）：先列夜間規則決定的動作和各自的復原方法，再列等老闆回答的問題，接著列未經老闆回答就關閉的問題（提出者撤回的，附上同一主 agent 下一張貼的卡；也列出因提出者離開而關閉的問題），再列主 agent 這一晚用它所說的老闆原話結束的等待卡（`boss_wait_ask` 帶 `quote`），因為塔台記憶一天後就會刪掉這些紀錄，最後對照各主 agent 的計畫和它自己回報做到哪裡。沒有送 `reached` 的主 agent 會列為「No word of what it reached.」，不算失敗。在任何 pi 裡用 `/boss auto` 都能重印這一段，自動模式已關閉時用 `/boss auto off` 也可以。只要還沒有終端機印過這一段，下次的清單就會帶上夜間規則的決定。頁面的回來面板目前不顯示這一段，所以送給主塔台的事件會列出卡片張數和這個指令。`/boss auto off` 會印出完整報告，`board_read` 在 `towers` 區段顯示摘要，GUI 的回來面板則把擱置卡片畫成可按的卡片，其間已回答的只計數。每份清單在每台裝置上只開啟一次面板：頁面載入時、頁面自己的開關結束自動模式時立即開啟；一直開著的頁面，則在自動模式從任何地方結束後，收到第一份快照時開啟；2026-11-21 到 2026-12-06 之間寫的清單仍會說明當時每張卡片的去向。`/boss memory done|choose|decline W<n>` 可處理任何卡片。

#### 仍然可能的事

同一位使用者的行程可以寫檔案、對控制 socket 說話，或在 pane 裡打字。每一次切換和暫存都會通知每個 pane，並列出它的請求者；透過 socket 暫存的請求仍須由老闆確認。主塔台的 `boss_auto` 不必確認，因此模型若誤解老闆一句符合清單的話，可能會開啟自動模式，就像先前也能直接關閉一樣。注入的文字無法切換模式，因為伺服器只讀老闆親自說的話。隊友輪次的標記放在 shell 呼叫的環境變數裡，因此移除標記的指令（`env -u SB_TURN_REMOTE`）能以主 agent 的名義貼卡，或設定收集輪次的目標時間。它不能回答任何卡片，而且 Straw Link 的關卡會先就該次 shell 呼叫詢問。

### 開啟主 agent

沒有 session 擁有某個請求時，塔台會自己用 `boss_open_main` 為它開一個 main，不先問使用者。它先找出寄件者，在塔台自己的工作區新開一個分頁（不搶焦點），在那裡以 main 啟動 pi，並把請求交給它。任何失敗都會關掉它建立的分頁，什麼都沒交出去。

<details>
<summary>細節</summary>

塔台把請求分配給主題範圍符合它的主 agent（聊天者不接）。從 0.163.0 起，塔台交出的每件工作都是一個池子項目：它用 `tower_reply` 的 `forward` 把項目提供給一個主 agent，或開一個認領它的主 agent（[派工](#派工)）。沒有 session 擁有它時，塔台不再把它退還給寄件者：它呼叫自己的工具 `boss_open_main`，而且不先問使用者。它其他的限制不變：它不執行 shell 指令、不送行程信號，也不編輯檔案。這個工具只在塔台登記，接受請求（原文照錄，它所引用的每個使用者決定也照錄）、寄件者（intercom 名稱或 session id）和可選的分頁標籤，並做這些事：

1. 把寄件者解析成一個運作中的 session；沒有該名稱或 id 的運作中 session 時，會在開啟任何東西之前就失敗，因為新的主 agent 無法回報。
2. 在塔台自己的工作區裡建立一個分頁，位置在工作區的 checkout 路徑（沒有時用塔台的 cwd），帶 `--no-focus` 和 `STRAW_BOSS_ROLE=main`。它絕不切換使用者的焦點，也絕不往已存在的 pane 裡打字。給另一個工作區的工作，用 `call_tower` 交給那個工作區的塔台；這個工具不會在其他地方開啟。
3. 在那個分頁的 pane 裡，以 Herdr 的 agent 名稱 `main-<8 hex>` 啟動 pi，使用為主 agent 選定的模型（`towerModel` 只適用於塔台）。以 `STRAW_BOSS_ROLE=main` 啟動的 pi 和任何 session 一樣加入，然後像 `boss_promote` 那樣自己升任：已有運作中主 agent 的分頁會拒絕它，而這個 pi 帶著警告維持聊天者。
4. 最多等 60 秒讓那個 pane 發布 `sb_role=main`，然後在[標頭](#塔台之間的對話)之下（`kind=handoff`、`reply=expected`），送給新的主 agent 一則 intercom 訊息，附上寄件者的名稱和 session id、塔台的名稱和 session id，以及原文的請求，所以它的第一個 prompt 就是主 agent 的。訊息要主 agent 把結果回報給寄件者和開啟它的塔台，然後等待：由塔台關閉它（[關閉開啟的主 agent](#關閉開啟的主-agent)）。以 `duty: "standing"` 開啟的主 agent 沒有終點，所以它的交接訊息說的不一樣：設好監看、向寄件者（隊友的請求則向塔台）說一次它在看什麼和目前狀態，並且別指望被關閉，因為塔台會讓這個分頁一直開著，直到老闆關閉它。

這個工具也開啟火車（`role: "train"`，以清單作為請求，每份程式碼一次；見[合併火車](#合併火車)）。在 sb server 的執行裡，火車只為這台電腦上該專案唯一的整合員開啟，以它的工作階段 id 指名（從不用名稱），而且不為替隊友裝置開啟的主 agent 開啟（它的窗格標記或路由表會說明）。火車拿到的是那位整合員原樣送來的清單，而不是這次執行自己的文字：執行從整合員收下的 `call_tower`（`why=shared`）中，清單的 `project:` 和 `code:` 與請求相同的最新一則，連同 sb 附加在後面的車廂單。server 只從這份清單的車廂單（帶 tickets、branch 和 40 位十六進位 `head:` 的 `car:`）讀出火車可以設定哪些車廂；簡報或車廂單審查文字裡的 `head:` 不算車廂。所以執行改寫車廂的寫法（2026-11-30 有一次寫成 `1. PROJ-123 branch … head 34d6f3b1…`，那班火車的四節車廂一節也設定不了）不會改變任何事。沒有那則訊息就不會開出火車：由整合員重新送出清單。開啟器只以工作階段 id 認這位寄件者：那時若它已經不在，就什麼也不開，也不會由同名的工作階段代替。清單的車廂單和火車、整合員送清單的呼叫讀法相同，從行首讀起，所以簡報某一行裡引用的車廂單不算車廂。同一個代號的第二次開啟，用的是 server 第一次開啟時保留的清單，從不用執行的文字。這份保留有其限度：只存在 server 的記憶體裡（重新啟動後不會還原，所以重啟前開過的代號沒有保留的清單，也不會依執行的文字再開一次），超過 500 班時會整份清空後才保留下一班（最多 501 班）。

從 0.74.0 起，它也是專案整合員的門（`role: "integrator"`，只在 sb server 的執行裡；見[合併火車](#合併火車)的「交接與分配」）：那個主 agent 是塔台自己的，所以它的 pane 標記為 `sb_opened_by=integ:<project>`，下面寄件者的限制不算它；一個塔台在自己的工作區最多開 2 個整合員，而一個專案在整台電腦上只有一個。

這個限制是從運作中的 Herdr pane 計數的，所以塔台重新啟動後仍然有效：工具用一個 token（`sb_opened_by=<sender session id>`，由開啟的主 agent 保持新鮮）標記新的 pane，當寄件者已經有一個由塔台開啟的運作中主 agent 時，會以錯誤拒絕，由塔台轉達給寄件者（開啟是串行的，所以進行中的一個也算）；分出一定會開啟，它的主 agent 也不算任何寄件者的那一個。從 0.138.0 起，工作區不再限制已開啟主 agent 的數量（原本是 2；老闆，2026-12-04：「用意是防止協調台不停地自動開新主代理 不需要這個防護，這件事情完全沒發生過」）。拒絕不會被記住，所以一個主 agent 結束後，同樣的請求可以再試。

`STRAW_BOSS_ROLE=main` 會留在新分頁的 shell 裡，所以 pi 只有在 pane 也帶有一次性 token `sb_open_main` 時才會自己升任，第一個這樣的 pi 會消耗它；之後在那個 shell 裡啟動的 pi 維持聊天者。可選的 `duty`（`coordinator` 或 `standing`；整合員只能經由 `role: "integrator"` 開，火車不接受）會以 `sb_open_duty` 寫在它旁邊，由同一個 pi 隨認領一起消耗：它附加種類條目（`opened by tower <id> as <duty>`），並把種類記進它的角色紀錄，所以在第一則訊息之前的 Herdr 還原也會帶著種類把這個 main 帶回來。整合員的門自己寫 `sb_open_duty=integrator`。

任何失敗（啟動、等待、遞送）都會關閉工具所建立的 pane，絕不關分頁（老闆在等待期間在那裡切出的 pane 會留著；分頁空了由 Herdr 關掉），沒有任何東西被交出去，並以錯誤的形式到達塔台的模型，它的 prompt 要它轉達給寄件者。塔台在它 session 的存續期間記住每位寄件者和請求：同樣的請求絕不會開啟第二個主 agent，不論第一次嘗試還在執行、已成功（重複的請求會回答已開啟過一個主 agent），還是失敗（重複的請求被拒絕，不重試）。期間重新啟動的塔台會忘記，而不同的措辭就是不同的請求。

</details>

#### 選擇主 agent 的模型

新開的主 agent 預設使用 pi 的預設模型。
如果希望負責開發 pi 擴充套件的協調者優先使用 Astra，其次選用 Opus，思考等級固定為 `medium`，請在 `~/.pi/agent/jev-picks.json` 加入以下設定：

```json
{
  "mainModel": {
    "criteria": {
      "agent-tooling-dev": {
        "description": "Development of pi extensions such as pi-straw-boss and pi-team-work.",
        "kinds": ["coordinator"],
        "result": { "model": ["openai-codex/gpt-6.3-astra", "claude-bridge/claude-opus-5-5"], "thinking": "medium" }
      }
    }
  }
}
```

選模型時，Jev 只看主題名稱、範圍、儲存庫路徑、主 agent 的種類，以及寄件者的名稱和種類，看不到請求內文。
在 `boss_open_main` 或 `boss_fork` 明確指定 `model`，就以指定的模型為準，不由 Jev 選擇。
在類別的 `result` 或 `mainModel.fallback` 裡，`model` 可以填一個完整的 `provider/model-id`，也可以按優先順序列出一個以上的模型。
啟動時，塔台會從工作階段的模型目錄裡，依序選出第一個已登入且支援指定思考強度的模型；如果都不符合，就沿用 pi 的預設值。
塔台在轉交請求前，會把候選清單和選擇結果記在主題裡。
主 agent 從啟動到結束都用同一個模型，重新啟動或交棒時，即使另有指定，也會沿用原來的紀錄。
開啟結果和主 agent 收到的第一則訊息都會說明選擇的理由。用 `board_read` 可查看模型和思考等級；設定有誤時，`sb_doctor` 會列出要修改的檔案和欄位。

#### 派工

從 0.163.0 起，塔台交出的每件工作都以池子項目送到主 agent，絕不是一段自由文字（[規格](specs/2026-12-11-tower-dispatch.md)，`src/pool/dispatch.ts`、`src/server/dispatch.ts`）。項目帶一筆只有 sb 會寫的 `dispatch` 紀錄：請求者（送出的工作階段；老闆自己的訊息、head 的轉達或別的塔台送來的，則是轉交它的塔台）、原樣的請求、老闆的話從哪來（他自己的訊息，或由 head 轉達並附 ask id）、回合，以及每一次提供。它的說明永遠從這筆紀錄重建，所以持有者的修改不會改寫請求者的原話；持有者的筆記放在自己的標題下。它的檢查是請求裡的 `check:` 那一行，沒有時就是「結果已送達請求者」的裁定。

塔台在工作事件上用 `tower_reply {to, forward: <event id>}` 提供：轉交呼叫、老闆的訊息、head 的轉達、別的塔台送來的訊息、`pool_waits` 通知（它的項目會被轉換，保留原 id 與貼文者；但指定給某個工作階段、或綁著 ticket 或隊友裝置的項目維持原樣）、`dispatch_handed`，以及持有者交回後的 `dispatch_returned`。程式碼用事件本身的文字貼出項目，並以塔台身分送出一則提供（`kind=dispatch item=<id> reply=none`），附上認領與退回的呼叫。它拒絕聊天者、塔台、火車、整合員或 worker 類的主 agent、主題不涵蓋項目目標的主 agent、先前被提供過或持有過這個項目的主 agent 及其傳承，以及同一回合的第二次提供。`boss_open_main {forward}`（或 `{pool}`，或一般的開啟，它同樣把請求貼成項目）開一個在保留的工作階段 id 下認領項目的主 agent，位置在擁有目標的 checkout，不計入寄件者一次只能有一個已開主 agent 的規則。另一個工作區擁有項目的 repository、這個工作區沒有時，什麼都不開：項目以 `dispatch_handed` 通知交給那個工作區的塔台；沒有任何工作區擁有時，主 agent 就在這裡、在 repository 的主 checkout 開啟。

被提供的主 agent 用 `pool {action:"claim", item}` 接受（跨池子尋找，所以別的專案裡的主 agent 也拿得到），用 `pool {action:"return", item, why}` 婉拒。用文字回覆不算接下：主 agent 在持有未決提供時寫信給塔台，收件處會提醒它一次哪個呼叫才算接下。提供從送達起 15 分鐘內只屬於那個主 agent；婉拒、逾時或傳承已關閉，會以 `dispatch_returned` 把項目還給放置它的塔台，由塔台為它開一個主 agent：每個項目每回合只提供一次。持有者交回或租約失效會開始下一回合；第 3 回合的交回則改為把項目留給老闆。被退回的項目在有人處理前每 2 小時再通知一次。

塔台執行時能看見各專案目前的統籌，以及包含其他工作樹在內的本機協調者數量。通常派給明確的負責人；若歸屬不清，或工作要由多位主 agent 分擔，塔台可優先派給統籌。接到派工者自行決定怎麼處理，可以自己做、使用子 agent（包括巢狀子 agent），或請塔台開啟主 agent。任何持有者都能用 `pool {action:"offer", item, for:"<session id>"}` 轉派。同一項目會開始新一回合，沿用原請求者、原文和檢查。先前收到派工或持有過項目的主 agent 及其接班者，都不能再接到這次派工。轉派後請刪除自己留下的舊待辦。即使寄件者已離開，server 仍會送出派工。

統籌在本機輪次中可以自行開啟協調者：用 `boss_open_main {pool:"<held item>"}` 交付手上已有的派工（另開一回合），或用 `{request:"<new work>"}` 交付新工作。`project` 填 checkout 根目錄的絕對路徑（也可以是子模組），`topic.repos` 填目錄的絕對路徑。server 會核對統籌席位與專案，用工作區塔台的機制開啟協調者，記進塔台帳本，但不喚醒塔台。裝置亮紅燈時，等收到啟動許可再重複同一個呼叫。資源仍由塔台調配，塔台可以請統籌暫緩。統籌不能關閉或喚回主 agent。

每回合請求者最多收到兩行不喚醒的訊息：工作提供給了誰，以及誰把它接成 todo（若是婉拒或逾時後開的主 agent 接下，會說明原因）；塔台請求者不收這些。從此工作就是持有者的，它不向任何人回報進度或完成（[規格](specs/2026-12-23-car-settle.md)）。只有兩種東西會送回去：附上原因退回的工作，以及只有請求者能回答的問題。需要結果的請求者在請求裡寫一行 `result: wanted`，持有者就會送回一次結果，送給塔台時用 `milestone`。問主塔台的問題一律要送回答案。沒有 `check:` 那一行時，待辦的檢查就是照請求做完；要結果的，則是結果已送出。只有塔台、被提供或持有它的主 agent 及其傳承、請求者的傳承，以及老闆的 GUI 看得到派工項目（老闆，12/11：「維持現在的範圍」）：其他主 agent 的 `board_read` 和 `pool list`、同伴的標題與數量都不列出它，它也絕不會升級成 ticket。沒有主 agent 持有時，請求者的傳承可以用 `pool {action:"drop", item}` 撤回自己的項目（老闆，12/11：「允許撤回」），未決提供的主 agent 會收到提供作廢的通知；已被持有的項目要透過持有者處理。`pool.enabled: false` 時，轉交和 forward 照舊以文字送出。

### 主 agent 的主題

從 0.124.0 起，每個主 agent 都帶著一個主題：一個簡短的名稱、一行範圍說明，以及它負責的 repo 或 app 資料夾。主題由塔台決定。工具呼叫超出主題時，sb 會提醒主 agent；它可以繼續做，也可以用 `call_tower` `why: route` 把工作交給主題涵蓋它的主 agent，或交給塔台（[規格](specs/2026-11-30-topic-mains.md)）。sb 也記下主 agent 欠的回覆，並提醒它。

<details>
<summary>細節</summary>

**存放位置。** `<state>/topics/<session id>.json` 記著 `name`（1 到 40 個字元）、`scope`（1 到 160）、`repos`（1 到 8 項：絕對路徑、repository 名稱，或 `name/app`），以及 `by`：`tower`、`proposed` 或 `derived`。連結的 worktree 算作它的 `gitdir` 所指的 repository，所以 `~/.herdr/worktrees/<repo>/<branch>` 算作 `<repo>`；app 資料夾只涵蓋它底下的東西；不在任何 git checkout 裡的路徑不是 repository，永遠不受檢查。用名稱指定時，可填資料夾名，也可填 `origin` 網址最後一段去掉 `.git` 的名稱，比對時不分大小寫。絕對路徑仍指定本機的儲存庫與資料夾。用 `tower_topic` 在 `repos` 新增項目時，要填儲存庫名稱或絕對路徑：要整個儲存庫就填 `editor`，只要某個 app 就填它的絕對路徑。既有的 `name/app` 仍只涵蓋原儲存庫裡的那個 app。要保留或移除舊項目，可以照抄原值，也可以用畫面上的名稱。兩條路徑顯示同名時，要填原先儲存的路徑。

**由誰設定。** 塔台（老闆，2026-11-29：主題由塔台決定，也只有它能把主題改大）：`boss_open_main` 在新主 agent 加入之後、交接之前記下呼叫給的 `topic`（預設是分頁標籤，以及主 agent 開啟所在的資料夾），交接訊息會寫出它；`tower_topic` 則確認、改寫或擴大它工作區裡某個主 agent 的主題。`boss_promote` 帶 `topic` 只是提議一個，絕不取代塔台的紀錄。主 agent 只能用 `boss_topic` 改自己的主題：改寫名稱或範圍，以及縮小 repos；它沒有的 repo 會被拒絕，並附上請塔台處理的 `call_tower` 參數。沒有主題的主 agent（0.124.0 之前的，或升任時沒給的）會在下一輪推導出一個，只推導一次，`by: derived`：它的名稱、它資料夾所在的 repository，以及它未完成的待辦的錨點已經寫到的那些。推導出的主題，名稱會跟著主 agent 的名稱走：工作階段還沒有第一個名稱時，寫成 `main of <tab>`，不會用 pi-intercom 的暫時代號 `subagent-chat-<id>`；已掛起和閒置的主 agent，由 server 每分鐘校正一次檔案。塔台記錄的、主 agent 提議的，以及主 agent 自己改寫或縮小過的主題，名稱都不變。`boss_handover` 在交接訊息送到之前，就把舊主 agent 的紀錄交給接班者，寫不進去時就中止交接。整合員沒有主題（`holdsTopic`）：不推導、不顯示、不記錄，也不會被轉交工作。每次寫入都取得檔案的鎖；除了第一筆之外都帶 `rev`，根據已經過時的版本做的寫入會被拒絕。本機塔台的簡報會列出過去 24 小時的 `tower_topic` 修改，由新到舊，最多六筆。每筆記著時間、寫入的塔台、主 agent、版本、改了什麼與 `why`；若有來源事件，也會列出編號與已知的寄件者。舊紀錄只顯示最後一次寫入的塔台與理由，不推測修改內容。

**顯示在哪裡。** `board_read` 指定 `level:"detail"` 才會顯示所選主 agent 的 `topic`，塔台記下之前帶著 `provisional`（`derived` 或 `proposed`）；`tower_list` 給出每個分頁的，塔台執行的簡報則寫在每個主 agent 那一行。

**把關。** 只對分頁的主 agent 適用（不包括塔台、火車、整合員或聊天者，塔台執行裡也不算）。以下三類工作超出已記錄的主題時，sb 仍允許繼續，每個目標只提醒一次；在暫定（推導或提議）的主題之外，同樣的呼叫會通過，每次通過都記錄下來，並且每個 repository 只在呼叫的結果裡告訴主 agent 一次，請塔台確認主題，附上 `call_tower` 參數。子代理實際啟動的位置（呼叫的 `cwd`，空字串代表主 agent 的資料夾，否則是角色自己的，照 Maestro 自己的規則）在主題之外某個 repository 裡的寫入型 `subagent`，以及 session 檔寫著這種資料夾的 `subagent_resume`：除了 `reader`、`scout`、`reviewer`、`adversarial-reviewer`、`media-tester`、`visual-tester`，以及名稱表明是偵察、研究或審查的角色之外，所有角色都算，不帶角色的派工也算；sb 的子代理宿主在工具呼叫之內、Maestro 看到它之前，經由事件匯流排詢問主 agent。在這種 repository 裡執行的 `git worktree add`、`git branch <new>`、`git checkout -b`、`git switch -c`（以及 `--orphan`）或 `herdr worktree create`（看 Herdr 選的 repository：`--cwd`，否則是 `--workspace` 的 checkout，再否則是它選取的工作區的；sb 判斷不出時要求帶 `--cwd`），在 `bash` 的 `tool_call` 檢查：只看一個簡單指令實際執行的那個字，子 shell 裡的 `cd` 隨子 shell 結束，`bash -c` 的字串也會讀，但指令執行的腳本不讀。`anchor` 或 `metadata.cwd` 指向這種 repository 的待辦，在一次變更把它指到新地方時逐項檢查（建立一筆、一批、更新、匯入清單中未完成的任務），由 pi-todo-ledger 的變更守衛 `sb-topic` 檢查，沒有 ledger 時則在 rpiv-todo 的 `tool_call` 檢查。通知會寫出主題、目標位置（含 app 資料夾），以及已知涵蓋該位置且仍在線的主 agent。可以繼續做，也可以轉交工作（`why: route`，該資料夾放在 `route`），或請塔台擴大自己主題的範圍（`why: blocked`，不帶 `route`）。

**選填的稽核引文。** 不需要覆寫就能繼續。若要在紀錄裡留下老闆的原話，仍可把它放在 `topicOverride`（派工）、`metadata.topicOverride`（待辦），或 `# sb-topic-override: <his words>` 註解（指令）。引文必須出自老闆在這個 session 的終端機親自送出的提示。例如他輸入 `/work fix the tests`，「fix the tests」可以引用，範本展開後才出現的字不算。壓縮對話時排隊送出的提示仍可引用。如果 pi 把整行當作指令執行，例如 `/boss` 或 `/settings`，它就不是提示。未註冊的 `/x …` 若被 pi 當成一般文字送出，則可以引用。只輸入 `!` 或 `!!`，字數太少，不能引用。pi 還在回覆時，按 Alt+Enter 送出的 `! some words` 是追加提示，可以引用。pi 閒置時按 Alt+Enter 則和 Enter 一樣，會當作 shell 指令執行。intercom、Straw Net 或擴充套件代送的內容都不算；pi 對話紀錄裡的自訂條目也不算。只要 Straw Net 往編輯器送過按鍵、貼上文字或送入提示，整份草稿就不能作為引文。代送途中即使清空、重打也不算，因為送出的字可能還沒到。若每筆代送都成功，請先清空或送出草稿，再重打要引用的話。只要有一筆逾時或失敗，sb 就無法確認是否送達。請等最後一筆代送結束滿一分鐘，親自清空編輯器後再重打；按送出不算清空。只要有一筆代送一直沒有返回，這份草稿就不能作為引文。sb 在 `<state>/typed/` 留存自己的紀錄。同一個作業系統帳號執行的程式若刻意修改這份檔案，這項檢查無法防止。若原話是在更新前輸入的，請再輸入一次。sb 把每筆已核實的引文記到 `<state>/topics/overrides.jsonl`，並在窗格裡說明。

**轉交。** 帶 `why: route` 和 `route`（repository 或 app 的路徑）的 `call_tower` 會在標頭裡帶 `why=route route=<path>`，主 agent 和塔台執行發出的都一樣。從 0.135.0 起，sb server 的收件處用程式碼轉交工作（[規格](specs/2026-12-02-tower-direct.md)，`src/server/towerdirect.ts`）：這台電腦上恰好只有一個在線的主 agent（任何工作區，寄件者除外）的主題涵蓋該路徑時（app 的主題不涵蓋整個 repository；相對路徑在寄件者的資料夾或其 checkout 裡解讀，`apps` 這類不帶路徑的主題項目則在它自己主 agent 的資料夾裡解讀，前提是第一層資料夾在那裡，所以某個 repository 送出的 `apps/web` 不會對上另一個主 agent 的 `apps`），而且那個主 agent 對上的主題項目是 app 資料夾或更深（整個 repository 的主題交給塔台執行判斷範圍），sb 就把請求貼成池子項目並提供給那個主 agent（`kind=dispatch`），由它認領成 todo，或附理由退回，在帳本記下這次轉交（`route`），並告訴寄件者送去哪裡；寄件者自己的主題就涵蓋該路徑時，sb 會請它自己做。其他情況（沒有主 agent 涵蓋、有好幾個、sb 讀不到網路、轉交是塔台送來的、寄件者或對象是替隊友裝置開的主 agent，或對象沒有確認收到）塔台執行會像收到 `blocked` 一樣立刻醒來，在同一則事件裡讀到 sb 的轉交建議和寄件者的完整原文。建議會列出主題涵蓋該路徑的在線主 agent，並附上它們的範圍，讓塔台用 `tower_reply` 的 `forward`（事件 id）把項目提供給範圍符合的那一個；都不符合時，就用 `boss_open_main` 的 `forward` 指定 `topic` 開一個，不去擴大別的主 agent 的主題。若同一位寄件者還有訊息等這次塔台執行讀取，塔台必須先讀完，才能為這次轉交開新的主 agent；其他寄件者的訊息不影響開啟。常駐塔台只收到原始呼叫，不附轉交建議。`config.json` 裡的 `towerRuns.direct: false` 會關掉程式碼轉交。

**欠的回覆。** sb 從主 agent 的分支讀出每一則到達它的 intercom ask，以及每一則標頭寫著 `reply=expected` 的訊息（`handoff` 除外，它的回答是開啟者會追蹤的完工報告）。每輪開始時，sb 提醒主 agent 哪些請求在先前的回合還沒回覆。`intercom pending` 列出的原生 ask 要用 `intercom reply` 回覆，指定訊息 id，只銷那一筆。sb 的請求不是 broker 的 ask：用 `intercom send` 傳給寄件者的 session id，不要帶 `replyTo`；也可以用 `call_peer` 傳給同一位寄件者。只要送達，即使對方改了名字也算已回覆。遠端來源標記的是工作從哪裡發起，不是回覆地址。塔台送來的 sb 請求則用 `call_tower` 回給那座塔台；但塔台轉交、標著 `fwd-from=` 的工作，欠的是那個 session，要用 send 回給它。提問者若用新訊息取代或重送，舊請求就會清除；滿 24 小時也會失效。每一輪結束時，sb 寫入 `<state>/owed/<session id>.json`，`board_read` 只在 `level:"detail"` 以 `owed` 顯示，塔台執行的簡報則寫成 `owes N replies`。提醒主 agent 之前，sb 會檢查程序紀錄是否指明提問者是子代理，且已送出 `bye`。如果只是程序退出，sb 會保留提問，因為主 agent 仍可重新連線。對於原生 ask，sb 也會檢查 broker 是否還留著未逾期的待回覆紀錄。讀不到 broker 的目錄，或重新載入後本機的待回覆清單變空，都不算取消。如果 broker 拒收回覆時確認提問已關閉，或提問者已離開，sb 也會清除該筆提問。看板檔把移除的訊息 id 與原因另行記錄，不列入待回覆的清單。

</details>

### 把主 agent 的工作分出去

從 0.125.0 起，工作開始分成兩包的主 agent，可以用 `boss_fork` 把其中一部分交給一個新的主 agent：它點名的待辦移到 sb 預留的 session id，塔台用這個 id 開出主 agent 並記下主題，再由那個主 agent 匯入這些待辦（[規格](specs/2026-11-30-boss-fork.md)）。子 agent 還在跑的待辦留在原處，等結果回來再說。

<details>
<summary>細節</summary>

**呼叫。** `boss_fork {ids, topic: {name, scope, repos?}, why, replies?}` 給持有主題的分頁主 agent 用；塔台、火車、整合員、聊天者、隊友裝置開出的主 agent，以及隊友的回合都會被拒絕。待辦清單必須是 pi-todo-ledger 的（0.12.0 以上），因為只有它能移動任務。只要有待辦的子 agent 還在跑，sb 就拒絕整個呼叫，並點名每個待辦和子 agent：它的 run 在這個行程的 pi-subagents 登記裡（它的某個 `metadata.herdr` run id，或它的 `owner`）、某個 Herdr pane 還在跑那筆綁定記下的 session 檔，或這個 session 的啟動腳本列出它還沒結束；後兩項在來源的 pi 重啟後仍然看得到。Herdr 的 pane 清單沒有回應時，有綁定的待辦視為不明，留在原處。橫跨這批待辦的未完成相依也會被拒絕（兩端都放進來，或先完成其中一個）；另一端已完成或已刪除的相依邊則直接拿掉。`repos` 預設是這些待辦指向的每一個 repository，有空位時把主 agent 自己的資料夾排在最前面；超過 8 個時，什麼都還沒移動就拒絕，給定的 `repos` 也做同樣的涵蓋檢查。`replies` 列出這批工作會回答的欠回覆。

**步驟。** sb 替一個隨機的 session id 寫下 `<state>/forks/<id>.json`，再透過 `ctx.executeTool` 用 `todo move` 移動待辦，所以每一道把關都會審這次移動。它依移走的待辦寫出交接檔 `<state>/forks/<id>.md`（每個待辦的錨點、`metadata.cwd`、負責人、最後一筆驗證紀錄與相依；每個資料夾的 checkout、worktree 與分支；要轉過去的回覆），先寫到暫存檔再改名就位，並送給塔台一則 `call_tower`，標頭寫著 `why=fork fork=<id>`。只有在分出的紀錄把 broker 給的 sender 記為來源時，塔台的把關才會為它喚醒一次執行，其他的一律拒絕。塔台用帶 `fork` 的 `boss_open_main` 開主 agent：紀錄必須已經移動，來源必須是 sender，主題（預設是提議的那個）必須涵蓋移走的待辦所指向的每個位置。主 agent 用 `pi --session-id <id>` 在來源的資料夾裡開啟，分頁以主題命名，第一則訊息要它先匯入、再做別的；主題寫上磁碟、這則訊息送達之後，這次開啟才算完成。它的 `todo import`（`append: true`）成功時，它的 sb 先接下跟著移過來的回覆，再記下每個舊 id 與新 id，刪掉移動檔，並送給塔台一則里程碑（`why=milestone fork=<id>`），塔台的把關只記錄它、不喚醒執行，除非塔台問過那個主 agent 事情。

**查詢交接進度。** 來源主 agent 或紀錄上的接班者，把預留的完整 session id 填入 `boss_fork {"fork":"<id>"}`，就能查詢進度，不會送出訊息。
`asked` 只表示請求已送出，還不確定塔台有沒有處理。
從上次嘗試算起，五分鐘後仍未確認，sb 就顯示 `stalled`；舊紀錄沒記下上次嘗試的時間，就從預留編號時算起。
`opened` 表示塔台已記下主題並送達交接訊息；`imported` 表示接手方的待辦清單已記下原本那次移動和整批待辦。
如果窗格與 session 清單對不上，或塔台還在開分頁，sb 會顯示 `ambiguous`，不送出訊息。
復原後，照查詢結果顯示的指令重試，例如已嘗試一次時，使用 `boss_fork {"fork":"<id>","retry":1}`。
來源會核對原本的移動紀錄，並鎖住交接紀錄來登記下一次嘗試，所以同一個重試指令執行兩次也只會送一次。
只有塔台能開分頁，查詢有沒有執行中的 session 之前，就得先登記由它開啟這次交接，原本的請求晚到也不會另開一個分頁。

**中途停下。** 每一步都寫在磁碟上，也不會往回走。用同樣的 ids 再呼叫 `boss_fork` 可以補回遺失的交接檔，但只接這個主 agent 自己的分出：紀錄必須記著這個主 agent、正好這些 ids，以及墓碑帶著的那次移動，所以一般的 `todo move` 絕不會被接管。移動結果遺失時，它再問一次 ledger，ledger 從墓碑重建移動檔、不會移動第二次；它也重寫交接檔，並補寫已轉出的回覆標記，每個分出只寫一次。用原本的待辦編號再呼叫一次，不會只因為一直沒收到回覆就重送。移動後第一次接續、換了接班者、主 agent 已加入但還沒收到交接，或已開出的主 agent 不在了，才可能再請塔台處理；帶 `fork` 的 `boss_open_main` 會開同一個 session id，pi 從它的日誌接續，或者在主題與交接送到之前就已加入的主 agent 的 pane 裡把開啟做完。塔台替新主 agent 記下的主題寫上磁碟之前，它不會被提醒匯入，`sb-fork` 也會拒絕它的匯入，所以待辦絕不會在暫定主題下落地；之後它在每一輪不帶交接的回合開頭都會被提醒，結果遺失的匯入從快照的 `receivedMoves` 找回來，回覆在匯入算數之前就先接下，塔台沒收到的里程碑則在下一輪再送一次。待辦絕不會同時出現在兩份清單裡：來源留著 `update` 改不了的墓碑，而且只有預留的 session 能匯入那個檔案。

**移動時的把關。** 除非每一道變更把關都用 `moves: true` 表明接受，pi-todo-ledger 會拒絕移動；sb 的三道把關都表明了。`sb-fork` 拒絕移動子 agent 還在跑的待辦，不管是誰呼叫 `todo move`。火車把關 `sb-train` 拒絕火車裡的任何移動。在主 agent 裡，它在任何東西移動之前先審整批，留下火車持有的待辦：火車待辦（`metadata.sb`）、等著某個火車待辦的待辦，以及某個火車待辦等著的待辦，即使 `dropBlockers` 會切斷那條相依也一樣；一次拒絕會列出每個這樣的待辦和原因，整批都不移動。沒有 `dropBlockers` 時，跨過這次移動的相依會先被 pi-todo-ledger 自己拒絕，那時還沒有任何把關執行，它也只列出第一條；帶 `dropBlockers` 時，火車把關才看得到整批，並全部列出。附加匯入則只就附加的任務審查：只有整合者能收下火車待辦，而且只收它手上火車待辦所屬專案的，也絕不收火車的步驟。主題把關 `sb-topic` 讓移動通過，因為移動不會讓任何待辦指向新的地方，附加的任務則依接收者的主題審查。

**留下的東西。** 監控、迴圈、`boss_watch` 的監看，以及還在跑的子 agent 都留在來源，交接檔也會這樣寫。

**開啟，以及誰持有待辦。** 老闆，2026-12-04，針對一次因兩個無關、由塔台開出的主 agent 擋住而一直等待的分出：「他媽的只有兩個主代理是什麼設計」。分出一定會開啟：它的來源是在切分自己的工作，所以沒有任何已開啟主 agent 的限制會拒絕它，而它的主 agent（由記下它 session id 的紀錄認出）在開啟與救回時都不佔來源那一個的位置。它的主 agent 開出之前，這些待辦屬於這次分出，放在它的移動檔裡，不在來源的清單上：來源每一輪都會被提醒這次分出還在等、它不可以做這些待辦；開啟的每個拒絕或失敗也都這樣說，並說明原因修好後由塔台再開一次；沒有任何訊息叫來源留著它們。sb 自己不重試開啟：限制拿掉之後，會拒絕分出的東西（它的紀錄、它的主題、pi 不可在其中啟動的資料夾）都要塔台或老闆先改些什麼。

**交接。** 老闆，2026-11-30：「讓接班的 main 接管」。接班者收到交接之後，`boss_handover` 才把舊主 agent 開出、還沒匯入的每一次分出交給它；交接沒送到，就一個也不交出去。每一次分出都先用舊主 agent 的墓碑補齊（它的移動檔與 `moved` 步驟，和重新接手時一樣），移動從未提交的預留則留在原處。紀錄改記接班者為來源，並留著待辦移出的那個 session。舊主 agent 會直接告訴接班者它接下了哪些分出（每次分出的 id、它的待辦在舊清單裡的編號，以及接著做要呼叫的 `boss_fork`），接班者的 sb 也會在每一輪開頭提醒它，直到每次分出的主 agent 都開出來為止。接班者用交接編號呼叫 `boss_fork`，因為交接不會匯出已刪除的待辦，自己的清單也可能重複使用舊編號。

</details>

### pi 在資料夾裡啟動之前：設定檢查

pi 1.4.0 在啟動時讀取 `<folder>/.pi/settings.json`，整份讀、沒有大小限制，在任何擴充載入之前，也在信任問題之前（`dist/main.js` 裡以預設信任專案的 `SettingsManager.create(cwd, agentDir)`；上游 issue [earendil-works/pi#11421](https://github.com/earendil-works/pi/issues/11421)）。指向 `/dev/zero` 的連結會讓 pi 無限增長，`/dev/stdin` 或 FIFO 會讓它永遠卡住，而巨大的檔案會被整份讀進來。沒有任何擴充能介入，所以由啟動 pi 的人先看：Straw Boss 在為新的 pi 建立任何東西之前做這件事（`src/trust/settings.ts`）。

#### 探測

在老闆自己的行程裡檢查路徑，永遠和核心替 pi 做的事不一致（`.pi -> /proc/self/cwd` 表示不論誰看，不是 UTF-8 的連結目標、不分大小寫磁碟上的 `/DEV`、Windows 路徑），所以由核心來解析。成本：沒有 `.pi` 時對 `<folder>/.pi` 做一次 `lstat`（`ENOENT`/`ENOTDIR` 表示沒有檔案，沒有子行程）；有 `.pi` 時，一個短暫的子行程（`process.execPath`、`--max-old-space-size=32`、沒有輸入、工作目錄 `<folder>`，和 pi 的相同）。子行程先對相對於那個目錄的 `.pi` 和 `.pi/settings.json` 做 `lstat`。

<details>
<summary>細節</summary>

不涉及連結時，`ENOENT`、`ENOTDIR` 或 `EACCES` 表示沒有檔案（pi 的 `existsSync` 為 false，或它的讀取錯誤被接住：`core/settings-manager.js` 裡的 `tryLoadFromStorage`）；無法跟隨或開啟的連結會被拒絕，不論是什麼錯誤。接著在開啟任何東西之前，跟隨連結對路徑做 `stat`：目錄沒問題（pi 會接住 `EISDIR`），而不是一般檔案的任何東西都是 `special`，絕不開啟，所以不會放走 FIFO 的寫入者，也不會碰任何裝置。一般檔案以 `O_RDONLY|O_NONBLOCK` 開啟，再做一次 `fstat`，並以固定的緩衝區透過描述符讀取，不論 `st_size` 說什麼（所以大小為 0 而無止盡的 `/proc/self/pagemap` 會立刻停下），收到超過 256 KB 就是 `large`。它印出一行 JSON（母行程把輸出截在 4 KB）。任何其他錯誤，包括連結迴圈（`ELOOP`），都以 `unreadable` 拒絕。

</details>

#### 什麼會被拒絕

不是一般檔案的 `settings.json`（裝置、FIFO 或 socket，或終點是它們的連結）、超過 256 KB 的、無法查看的（`unreadable`）、檢查無法跟隨或開啟的連結，不論原因（懸空的連結也會被拒絕，雖然 pi 自己會略過它：像 `/proc/self/fd/17` 這種每個行程各自的連結，對檢查來說不存在，但對 pi 是它自己的終端機），以及檢查沒有完成的（檢查本身啟動失敗也算）：5 秒內沒有回答（子行程被殺掉）、崩潰，或輸出不是預期的那一行，就是 `unchecked`（「could not be checked in time」）。**什麼沒問題**。

<details>
<summary>細節</summary>

沒有 `.pi`、沒有檔案、路徑上是目錄，以及最多 256 KB 的一般檔案，經過連結也一樣。在檢查和 pi 啟動之間被換成裝置或連結的檔案不在涵蓋範圍內；那個時間窗是開啟的那幾秒。查看是非同步的，所以老闆的 event loop 不會被擋住；每一次開啟（新的主 agent、聊天者或基地、塔台的分頁、開啟的主 agent）都在建立任何東西之前就拒絕。回報不出資料夾的接管塔台 pane，會當作塔台所屬的資料夾來檢查（工作區的 checkout，否則是開啟時的 cwd），因為 herdr 沒給更好的。

</details>

#### 有界的停滯

掛在卡住的網路或 FUSE 掛載上的 `settings.json` 可能讓讀取停滯；子行程的逾時限制了它，然後開啟以 `unchecked` 被拒絕。**剩餘的缺口**。子行程的檔案描述符和 pi 的不同：它的 `/dev/stdin` 和 `/dev/fd/0` 是 `/dev/null`，它的 stdout 和 stderr 是 pipe。所以指向 `/dev/stdin` 或 `/dev/fd/N` 的連結永遠看不到 pi 真正的描述符：子行程的 pipe、socket 和裝置是 `special`，而子行程沒開過的號碼，則當成無法跟隨的連結被拒絕。在 macOS 上，子行程的 `/dev/fd/6`、`8` 和 `10` 是目錄 `/`，pi 的也是，所以這類連結被當成目錄放行。

<details>
<summary>細節</summary>

只有在 pi 在某個號碼上持有一般檔案、而子行程在那裡持有別的東西時，檢查才會錯，而 Straw Boss 開的分頁都不會這樣安排。

</details>

#### 它在哪裡執行

每一條在資料夾裡啟動 pi 的路徑：GUI 的＋新基地、＋新聊天者（新分頁和分割）和＋主 agent（`spawn.ts`）、塔台的 `boss_open_main`（`opener.ts`）、塔台自己的分頁（`towertab.ts`，新的或接管的）。拒絕發生在工作區、分頁或 pane 建立之前，所以沒有東西要清理。

#### 使用者看到什麼

部署面板的第一步（`create`）失敗，並以頁面的語言（先繁體中文，再英文）說明沒有啟動任何東西、是哪個檔案、為什麼。伺服器的回答帶著事實（`settings: {path, why, size?, limit?, code?}`），由頁面措辭。工具或 LLM（`boss_open_main`）得到一句英文，帶著同樣的路徑和原因。上游 issue 只在這裡提到，絕不出現在介面裡。

<details>
<summary>細節</summary>

pi 修掉 #11421 之後，這道防護就可以移除。pi 比 1.4.0 新的時候，檢查它 `dist/main.js` 裡的 `SettingsManager.create`（以及 `core/settings-manager.js` 裡的 `FileSettingsStorage`）：一旦它在信任問題被回答之前會略過不受信任專案的 `settings.json`，或是以大小和檔案類型的限制來讀它，就刪除 `src/trust/settings.ts`、上面各路徑裡對它的呼叫，以及 `deploy_settings_*` 訊息。

</details>

### 關閉開啟的主 agent

塔台開啟的 main 在工作完成時會告訴寄件者和塔台，然後等待；塔台用 `boss_close_main` 關掉它，除非該 main 說它在等老闆的決定。塔台只能關閉自己工作區裡、由它自己開啟、且 Herdr 回報為 idle 或 done 的 main，而 main 自己決定要不要接受退出的請求。

<details>
<summary>細節</summary>

塔台為本機工作開啟（`boss_open_main`）的主 agent 自己負責那件工作，不送完成報告。沒有剩下的事時，它呼叫 `boss_wrap`，記下里程碑並關掉自己的窗格，不必由別人關閉。這次收工不問任何人，除非老闆在那個主 agent 裡寫過訊息（輪替或交接之前寫的也算），或在輸入框留了還沒送出的草稿。交接訊息指名寄件者和塔台（`Sender:` 和 `Tower:`，附上它們的 session id）：主 agent 只在三種情況寫給寄件者：附上原因退回工作、問只有它能回答的問題，或請求寫了 `result: wanted` 時送一次結果。替隊友裝置開的主 agent 仍要回報，因為那台裝置在等答案。值守主 agent 的交接訊息不承諾關閉。`boss_close_main` 會拒絕值守主 agent（session 工具與塔台 run 都一樣），帶 `duty: "standing"` 的 `boss_open_main` 則回答不會有完成報告；只有老闆能關閉值守主 agent，不過對方裝置離開團隊或失去 `dispatch`，或收到簽署的停止時，box 仍會結束由對等端開啟的那一個。這個工具只在塔台登記，接受主 agent 的 intercom 名稱或 session id。塔台先從 Herdr 的角度檢查：

- session 在塔台自己的工作區裡，而且是主 agent（`sb_role=main`）；
- 它的 pane 帶有 `sb_opened_by`，所以是塔台開啟的它，或它的角色紀錄說它已交接、接班者也活著（見[關閉交接過的主 agent 與死掉的 agent 窗格](#關閉交接過的主-agent-與死掉的-agent-窗格)）：老闆自己開、又沒有交接的主 agent 絕不會被塔台關閉；
- Herdr 回報它是 `idle` 或 `done`。

然後它透過 intercom 擴充頻道 `straw-boss/control`（「capable」受眾；一則訊息只給一個 session，`to`；寄件者 id 和每個 pi-intercom 身分一樣是自我申報的，所以這個頻道依賴同一位使用者的信任邊界：冒充塔台的同一位使用者的行程，可以關閉閒置的、塔台開啟的主 agent，而那位使用者本來就能用 `herdr pane close` 做到）請主 agent 自己的擴充離開，就像 `/boss close` 那樣。它不使用可能已停止的 GUI 伺服器，而橋接的 `close` 只回答那個伺服器。只有塔台開啟的主 agent 會登記這個頻道（在它消耗 `sb_open_main` 之後），交接過的主 agent 與每座塔台也一樣。

開啟者連同它的 pane 一起存在 session 裡，而且只有同一個 pane 裡的同一個 pi 會還原它：在那裡 `/reload`、`/resume` 或 `/fork` 之後，主 agent 會再寫一次 `sb_opened_by`，並再登記一次頻道。重新啟動的 pi（`pi --session`、`pi -c`），以及任何其他 pane 裡的 session，都算作老闆的主 agent，沒有塔台會關閉它，不帶開啟者的 `/new` session 也一樣。之後的認領會把它自己的開啟者，也就是沒有，存在較早的那個之上。

```text
{type: "close-main", to: <main session id>, reqId}                              tower → main
{type: "close-main-result", to: <tower session id>, reqId, accepted, reason?, busy?}   main → tower
```

由主 agent 決定，而且只有在下面這些全部成立時才接受：寄件者是它的工作區的塔台 token 持有者，它自己的 pane 帶有 `sb_opened_by` 或它已交接（它的 `successor` 紀錄），而且沒有任何執行中的東西會遺失，關閉前會檢查（沒有執行中的輪次、沒有排隊的訊息、沒有開著的對話框、沒有執行中的背景 monitor，來自橋接的 `closeCheck`），再加上沒有仍在執行的子 agent（pi-herdr-agents 在它的 session 底下的活動檔案）。接受時它先回答，然後像 `/boss close` 那樣離開：pi 關閉，它的 token 被清掉，它的 pane 關閉（變空的分頁一併關閉）。拒絕時會說明原因。

因為有東西在執行而拒絕（`busy: true`）的，會每 3 秒再問一次，最多 15 秒，因為主 agent 是從緊接著結束的那個輪次送出它的完成回報；任何其他的拒絕都是最終的。10 秒內沒有回答的主 agent（沒有這個頻道的 pi-straw-boss）會讓工具帶著錯誤離開，而且什麼都不關。接受之後，工具最多等 30 秒，讓 session 離開 intercom，並說明它有沒有離開。

塔台 run pi 的預設模型，除非你在 `~/.pi/agent/straw-boss/config.json`（設了 `PI_CODING_AGENT_DIR` 時在它底下）為它設定一個：

```json
{ "towerModel": "claude-bridge/claude-sonnet-5-5" }
```

Straw Boss 每次啟動塔台時，都會把它當作 `--model` 傳給 pi，並在每次啟動時讀這個檔案，所以更改會套用到下一座塔台，不必 reload。已在執行的塔台保留它的模型；要改那一座，就重新啟動它（或在它的 pane 裡用 `/model` 切換）。

</details>

### 救回死掉的主 agent

死掉的 main（當掉、被 kill、它的窗格或分頁在 Herdr 裡被關掉）由它的塔台救回成原本的自己：同一個 pi session 開在新分頁裡，帶著它的角色、種類、名稱、看板列、待辦，以及它握著的等待。程式找出死亡，用一則 `main_died` 通知喚醒塔台的一次執行；由那次執行用 `boss_revive_main` 決定。main 從不救別的 main。老闆關掉的分頁，如果裡面的事全都在等待，就不算死亡，sb 會[把它收起來](#老闆親手關掉的分頁)。只有一種死亡不需要執行來決定：死掉的 main 有 monitor 已經跑完、結果在等它時，sb 會自己重新打開那個 main。

<details>
<summary>細節</summary>

**死亡長什麼樣子。** main 的角色紀錄（狀態資料夾裡的 `roles/<key>.json`）只有刻意關閉才會刪掉。不是關閉、也不是 `/reload` 的關機，會在紀錄裡寫上 `ended: {at, reason}`：`/quit` 或 Ctrl-D 寫 `quit`，同一個 pi 換到別的 session 寫 `new`、`resume` 或 `fork`，pi 把 SIGHUP 或 SIGTERM 轉成退出時寫 `signal`（一個加在 pi 自己的監聽器之後的監聽器分得出兩者）。當掉、`kill -9`，以及 Herdr 關掉的窗格或分頁，完全不跑關機流程，也就不留標記：2026-11-23 的實測發現 `herdr pane close` 和 `herdr tab close` 結束 pi 時沒有 `session_shutdown`。接著由一張表（`src/dead.ts`）判定每筆紀錄：`closed`（沒有紀錄）、`invalid`（它的檔案沒通過下面的檢查）、`live`（有窗格在跑它的檔案、broker 列出它的 id，或檔案在最近一分鐘內動過）、`quit`、`stale`（檔案 24 小時沒動）、`restoring`（Herdr 的復原時窗還開著，或這次死亡只看到一次），以及 `dead`。用 `boss_handover` 交接過的 main 不論之後怎麼結束都判為 `handed`，從不通知也不救回：它的工作在接班者手上。

#### 老闆親手關掉的分頁

老闆關掉協調者的窗格或分頁，或用 `/quit`、Ctrl-D 結束它的 pi 時，只要每一項未完成的待辦都在等 sb 能追蹤的事，sb 就會記成已收起，等同自己[掛起](#閒置主-agent-的收工)（`src/server/handclose.ts`）：它會列在看板摺起來的那一列，連結達成或時間到了就重新打開，它的定時迴圈在那之後觸發。用 `/quit` 或 Ctrl-D 結束時，主 agent 會先查看自己的連結，記下哪些還沒達成；其中有一個在 server 下一次查看前達成，分頁就會馬上重開。server 如果沒開，或連同重試超過兩秒沒回答，主 agent 就改讀磁碟上的紀錄，認不出來的連結留給 server 查。主 agent 查不到的連結，以及沒留下退出紀錄就關掉的窗格，server 有達成時間就依時間判斷；沒有的話，第一次查看就已達成的連結，只有在關閉後五秒內查看時，才算關閉前就達成。只要有一項待辦可以接著做、只用文字說明在等什麼，或連結在那之前已經達成，或是沒有未完成的待辦、還有子 agent 在做事、有事件觸發的迴圈開著，關掉窗格就照舊算死亡，`/quit` 照舊算退出。永久關閉的分頁（**結束這個 agent**、`/boss close`、完成收工）不留紀錄，也不會再回來。
只有在有人要求關閉時，Herdr 才會送出 `pane_closed` 或 `tab_closed`。pi 或 shell 自己結束或被終止時送的是 `pane_exited`；Herdr 停止、更新或電腦重新開機時兩種都不送，所以這些情況都不會把分頁收起來。事件不會說是誰要求的：agent 執行 `herdr pane close`，看起來就跟老闆關的一樣。分頁當掉後，老闆才關掉留下的窗格時，要是每分鐘一次的查看已經先看到它死了，仍然可以救回；在那之前就關掉，則算是收起來。關掉整個工作區，或在 Herdr 或 sb server 啟動後一分鐘內關掉分頁，都會當成死亡。

#### 死亡由誰處理

sb server 的塔台每分鐘巡一次它服務的每個工作區。一個 main 或火車若在相隔一分鐘的兩次巡視中都是 `dead`，且不在 Herdr 的復原時窗內，就成為該工作區佇列上的一則 `main_died` 通知，每次死亡一則（以發現時 session 檔的大小與 mtime 為準）；通知寫出這個 main、它的種類、分頁、看板那一行、檔案多久沒動，以及依類別分的子 agent。救回後 10 分鐘內又死的 main，或最近 24 小時內救回失敗過的 main，只列出、不通知。執行的簡報在「未經關閉就結束的 main」下列出工作區裡死掉與已退出的 main，給死掉 main 的 `tower_reply` 會留給它的救回並告訴執行這件事，而替一個自己的 main 已死的寄件者呼叫 `boss_open_main` 時，結果會說那個 main 可以救回。pi 塔台有同一個工具，但不巡視。

**main 死後才跑完的 monitor。** `MonitorCreate` 的指令在它的 pi 死掉後仍會繼續跑，pi-todo-monitor 會把結果留到那個 session 下次啟動。所以每次巡視都會為每個死掉的 main 或火車問 pi-todo-monitor 一次：有沒有已經跑完的 monitor 還欠它一次 `onDone` 或 `onSignal` 喚醒，一分鐘問一次。有的話，sb 會依照下面的步驟和拒絕條件，自己重新打開同一個 session，main 會收到結果一次。它的交接會寫出是哪個 monitor，並說明 monitor 和迴圈都還在，所以不必重新啟動。塔台會收到一則 `main_reopened` 通知，不需要決定什麼。如果無法重新打開（最近 24 小時內已救回兩次、上次救回後 10 分鐘內又死掉，或開啟程序拒絕或失敗），塔台會收到 `main_died` 通知，附上等待中的結果和原因。若結果留在 sb 完全不能救回的 main 裡（狀態為 `invalid`，例如工作資料夾不在該工作區的 checkout 裡），每次 main 死掉，塔台也會收到一次通知，列出是哪個 main、結果、原因，以及手動開啟它的 `pi --session` 指令；log 也會記一行 `main-result-waits`。沒有待領結果時，只會把這類 main 列在清單上。子代理的 session 檔或已消失的 session 檔都不會觸發通知。還活著、已收工、已停放、特意關閉、已交棒或已退出的 main 都不會重新打開；monitor 還在跑，或沒有 `onDone` 也沒有 `onSignal` 的也不會。執行程式失聯的 monitor，要相隔一分鐘的兩次檢查都是如此才算數。窗格或分頁在 Herdr 裡被關掉的 main 也不會重新打開：當掉時窗格會留在它的 shell，所以 sb 只在那個窗格還在時重新打開 main，其餘交給執行決定。這需要能回答這個問題的 pi-todo-monitor；版本較舊時，每次死亡都由執行決定。

**`boss_revive_main {action, session, reason}`。** `list` 列出工作區裡有角色紀錄的 main 與火車及其狀態；`revive` 接受 session 的 id、8 個字元以上的 id 前綴或它的名稱，以及一行理由。本機執行與 pi 塔台有這個工具；盟友執行與總塔台沒有。以下情況它會拒絕、說明理由，並且什麼都不開：

- 聊天者（它沒有角色紀錄，也沒有塔台需要還原的東西：用 `pi --session` 接回）和塔台（它會自己回來）；
- 替隊友裝置開的 main（`sb_opened_by=link:<device>`）：它的路由已經失效，裝置的信任也可能變了，所以由裝置重新請求；
- 有窗格在跑、broker 列出，或檔案在最近一分鐘內動過的 session，pi 啟動前會再查一次；
- session 檔不是 pi 的 sessions 資料夾裡的一般檔案、標頭 id 與檔名中的 id 不同、帶著子 agent 的 policy 附檔，或工作資料夾在工作區的 checkout 之外；
- 別的工作區的 session（由那個工作區的塔台救）；
- 塔台開的 main，而它的寄件者現在已有另一個開啟的 main（分出的 main 既不被拒絕也不被計算；這裡、整合者與火車代號的檢查，都只在窗格裡有 pi 在跑、且 broker 在那裡列出 session 時才算它：死掉的 pi 留下、最多存活 10 分鐘的 token 不算，死掉 main 自己的舊窗格也不算）；
- 整合關閉時，或它的專案已有活著的整合者時的整合者；
- 已經試過一次的死亡、最近 24 小時內救回失敗過的 session（失敗的救回關掉的 pi 會留下一次新的死亡，所以失敗是記在檔案上，要不要重試由老闆決定），以及最近 24 小時內已救回兩次的 session。

`quit` 的 main 只有在請求點名它時才救。救回與開啟共用開啟者的佇列（pi 塔台的兩個工具共用一個開啟者；server 的盟友執行在自己的佇列上開啟），狀態資料夾裡的一把鎖讓 pi 塔台和 server 的塔台不會同時救同一個檔案。

**怎麼做。** 塔台在紀錄的工作區開新分頁（cwd：session 自己的資料夾；標籤：session 的名稱，火車則用它代號的標籤），帶 `STRAW_BOSS_ROLE=main`（火車是 `train`），寫上 `sb_open_main=1`、`sb_revive=<key of the file>`、紀錄的 `sb_opened_by`、火車的 `sb_train`，以及在 session 沒有種類時把紀錄的種類寫成 `sb_open_duty`，再啟動 `pi --session <file>`，不給 `--name`（pi 會還原它自己的）。它最多等 60 秒，等窗格的 `sb_role`，也等 broker 在那裡列出死掉 session 自己的 id；換成別的 id 就算失敗。若那時已有另一個窗格在跑這個檔案，就關掉救回的 pi 的窗格，讓那一個保有它。救回的 pi 像開啟的 main 一樣消耗這些 token，並收到一則由程式寫的交接：它何時、如何結束，哪個塔台救了它、為什麼（在隊友的回合裡給的理由會框成那位隊友的話），什麼回來了、什麼沒有（監控、迴圈、看守、子 agent 的監看器），現在要做什麼，它握著的連結等待與等待卡（老闆按下但通知沒送到它的那次會點出；server 的塔台知道這些，pi 塔台的救回一項也不列），以及替它留下的訊息。舊分頁只有在由塔台開啟、且唯一的窗格是停在空 shell 的死窗格時才關掉（`herdr pane process-info` 只列出 shell），做法是關掉那個窗格，Herdr 隨之關掉分頁；其他舊分頁都留著。每次嘗試都記在 `<state>/revive/<key>.json`。值守主 agent 或發布者的交接，以及它接班者的第一則訊息（`boss_handover`），會多兩行：照交接檔或看板重新設好它的看守、監控與迴圈，因為重啟會讓它們退役；退役的監控或迴圈並不是做完了，所以收到完成通知、動手之前，先檢查它自己的結束條件（2026-11-26，[值守規格](specs/2026-11-26-standing-prompt.md)）。Herdr 重啟後恢復的值守主 agent 或發布者，在還原讓它重新成為分頁的主 agent 時，會在一則 `straw-boss-arm` 訊息裡收到同樣這兩行，不論有沒有子 agent。

**什麼會回來。** intercom id 就是 pi 的 session id，所以以它為鍵的一切不必複製就找得到救回的 main：它的看板列、塔台等的回覆、告知它的連結等待、它提出的等待卡，以及它的待辦（在它自己的 session 裡）。它的角色、種類、開啟者與名稱來自紀錄與 session 的條目。火車在它的火車看板說仍在進行、寫入者已不在、那塊看板是它寫的、且沒有活著的窗格帶著它的代號時，會以同一列火車回來；開啟時「一個代號只用一次」的規則在這條路上放寬，sb server 重啟後整合員重開、把 session 仍在跑的火車收回來時也放寬（[合併火車](#合併火車)，車廂簿的存檔副本）。

</details>

### 帶著未完成子代理被關閉的主 agent

刻意關閉（`/boss close`、頁面上的關閉、`boss_close_main`、閒置收尾）且沒有接班人的主 agent，會一併停下它未完成的子代理 run，由它的塔台決定誰接手：把那個 main 重開，或開一個領養它工作的 main（老闆：「一併關閉，通知塔台」；[規格](specs/2026-12-01-straggler-rescue.md)）。

<details>
<summary>細節</summary>

- **收尾。** 在 pi 結束前（最多 20 s），main 在自己的程序裡寫入 `<state>/closeouts/<key>.json`，記下它的角色紀錄與每個未結束的 run（名稱、角色、todo、session 檔、worktree 與分支），再停下它們：追蹤中的 run 用宿主自己的 `subagent_cancel`，取消結果說它隨 main 一起關閉，不開始新的一輪；證明是 run 自己的窗格用 `herdr pane close`；有人手動開的窗格絕不關。之後每個 run 的掉隊紀錄寫成 `closed-out`。當掉的 main 保留角色紀錄，由 `main_died` 處理。
- **塔台的通知。** sb server 每分鐘的巡檢把每筆完成的收尾紀錄變成工作區佇列上的一則 `main_closed` 通知，列出每個 run 與它的結果，附上兩個呼叫。停在 `closing` 的紀錄等 2 分鐘後才通知，並說明停止未經確認。超過 24 小時就不再通知。
- **重開。** `boss_revive_main` 帶 `action: "revive"` 可接受 closed-out 的 main：在復活鎖之下從收尾紀錄還原它的角色紀錄，再當作 quit 的 main 復活。它的啟動掃描把 closed-out 的 run 當作掉隊的子代理提供救援。
- **領養。** `boss_open_main` 帶 `adopt` 會以預留的 session id、在被關 main 的資料夾、帶著它的主題開一個 main；第一個指示是對被關 main 的檔案做 `todo {action: "import", session}`。它的通知等匯入完成（最多 10 分鐘），匯入前的救援會被擋下，因為那樣綁不到 todo。重開與領養只能擇一：先到的寫入 `taken`。

</details>

### 主 agent 自己交接

**當一個 pi 行程執行了很久。** 預設情況下，行程已執行至少 8 小時且使用至少 700 MB，或不論執行多久、使用至少 1,024 MB 時，sb 會建議交接。提醒會附上讀數。它絕不會自行開始交接，也不會擋下工作。若有工作要交出去，先把 todo 更新到最新，再照下面的步驟做。`/reload` 和 `boss_rotate` 都不會換掉行程。

提醒的對象是做 sb 工作的本機協調者、值守主 agent（包括專案統籌），以及處於兩列火車之間的整合員。它會等到某一輪已停定、佇列是空的，且沒有開著的對話框、子 agent、monitor、迴圈、watch 或擱置中的工作。若兩小時過去仍沒有這樣的空檔，sb 改把提醒加進下一次本機執行。整個主 agent 的 `boss_snooze` 會暫緩這兩種形式。兩者合計在同一個行程中每 12 小時最多出現一次，即使經過 `/reload` 或 `boss_rotate` 也一樣。新的 pi 行程不會沿用這個限制。

要更改門檻，請在 `~/.pi/agent/straw-boss/config.json` 設定 `"longRun": { "enabled": true, "hours": 8, "mb": 700, "anyAgeMB": 1024 }`。把 `enabled` 設為 `false` 即可關閉提醒。每個門檻都要填正數。缺少或無效的值使用預設值，檔案讀不到時也一樣。每分鐘檢查最多每 15 分鐘取樣一次記憶體（這裡的 1 MB 是 1,048,576 位元組）。在 macOS 上，它讀取本行程的實體記憶體用量（physical footprint），其中包含壓縮記憶體。若 `footprint` 失敗，sb 保留上一次讀數，免得一次逾時讓兩小時的等待重新起算。沒有先前讀數時，或在其他平台上，它使用常駐記憶體（resident memory）。

輪替 session 的 main 用 `boss_handover` 自己開出接班者：不用 `/new`，老闆也不必做什麼。接班者在同一個工作區開新分頁，沿用舊 main 的名稱與種類。第一則提示會指出交接檔的位置。
提示也會依序引用上一次正常回答後、所在回合失敗的老闆訊息。若是在回合中要求交接，就不引用，因為那個回合可能正在處理這些訊息。
原主 agent 保留自己還在處理的請求，包括要求交接的請求。老闆按 Esc 中斷的請求一律不轉送。
若第一則提示送出後有回合失敗，原主 agent 會在關閉前把未回答的原話轉送一次。
若訊息沒有文字可轉送，或 broker 無法確認送達，原主 agent 會保持開啟。
寫檔前，舊 main 先只帶 `reason` 呼叫 `boss_handover`：sb 先不開任何東西，只列出要寫進交接檔的未完成工單。接手的是同一位負責人，不必在工單系統發文；`team_work handoff` 是交給另一位使用者或另一台電腦時用的。只有 `metadata.ticket` 填了非空白的工單編號字串，待辦才算綁定工單；`metadata.ticketSource` 可選填工單系統名稱。標題不影響判定。若未註冊 `team_work` 工具，sb 不提醒交接，也不指示整合者關閉工單批次。`boss_fork` 也會提醒，但只看這次移走的待辦。sb 不會替人把交接紀錄貼到工單上。
若舊 main 在交接檔旁存了待辦清單（`handoff.md` → `handoff.todos.json`），提示會請接班者先匯入。任務編號、相依關係與驗證紀錄都會保留，已完成的任務也在內；只有已刪除的任務不帶過去。
匯入之前，sb 的守門 `sb-carry` 會拒絕新增 todo（`create` 或 flow 的匯入），並列出兩種匯入：那個檔案，以及 `todo {action: "import", session: <old session file>}`（舊 session 檔）；第一則提示也會列出後者，作為備援，舊 main 寫不出清單時則只列它。更新與刪除照常通過。匯入就結束這份交接；一直沒匯入，30 分鐘後失效，並告知一行。輪替出來的新 session 也欠同樣的交接。交出工作的 main 寫容量檔時不再算任何未完成工作；從知道接班者 id 的那一刻起，sb 就把它標為繼承者（`pool/heirs/<old id>.json`），直到它的角色紀錄寫下 `handedOver`。

<details>
<summary>細節</summary>

`boss_handover {handoff, reason}` 是已加入的 main 的工具。交接檔必須存在；`reason` 是一行。它走開啟者的安全啟動：檢查 main 資料夾的設定、開一個不搶焦點、以 main 名稱為標籤的新分頁、帶一次性 `sb_open_main` 的 `STRAW_BOSS_ROLE=main`、main 自己的 `sb_opened_by` 與寫成 `sb_open_duty` 的種類、`sb_handover_from=<old id>`，並以 `--name <old name>` 啟動 pi。新 pi 成為分頁的 main 後會收到一則訊息：讀交接檔並照 session 輪替規則做，它的種類已經設好，並用 `call_peer`（`to: caller`）告訴舊 main 它已接手。接著舊 main 會被告知如何交出角色（`boss_duty coordinator`、`boss_rename` 成 `old <name> (handed over to <id>)`、停掉監控與迴圈、清空看板），它的工作區塔台也會收到交接的通知（一則 `why: milestone` 的 `call_tower`，指名兩個 session，它的標頭指名接班者 `handed-to=`，所以塔台的閘把它當成事件排入）。之後舊 main 會自己關閉（2026-11-26，[輪替關閉](specs/2026-11-26-rotation-close.md)）：接班者照提示在自己的輪次裡用 `call_peer`（或 intercom `send`，不是 ask）傳給它的那一則，接班者的擴充套件從工具結果看到，經 `straw-boss/control` 告訴舊 main 的擴充套件（`took-over`；只有聽到它的那個行程、或那個行程 `/reload` 之後會照做）；等舊 main 沒有任何東西在跑（沒有輪次、排隊訊息、對話框、monitor、迴圈、watch 或子 agent，每分鐘看一次；讀 Herdr 或 watch 清單失敗也算在跑），sb 就清掉它的看板，像 `/boss close` 那樣關掉它和它的窗格，auto 模式下也一樣；這段期間送到它的子 agent 結果會轉給接班者，標明是子 agent 的結果；擋了 6 小時仍關不掉，就告訴塔台一次（`why: blocked`），不關閉。它的角色紀錄會標成已交接，之後它的分頁被關掉時不會發 `main_died`，也沒有塔台會救它。一次只能有一個活著的接班者：第一個接班者的窗格還在時，第二次呼叫會被拒絕；交接進行中，或 Herdr 說不出那個窗格是否還活著時也一樣。聊天者、火車、塔台（它沒有這個工具）、替隊友裝置開的 main（它的接班者會跑在裝置的撤銷與簽章停止之外）以及隊友的回合都會被拒絕；失敗時會關掉它建立的分頁。

</details>

### 主 agent 自己輪替

主 agent 要換一個乾淨的上下文，又要留在同一個 pi 程序、窗格與分頁，就用 `boss_rotate`（[原始設計](specs/2026-11-30-boss-rotate.md)）。
新 session 沿用主 agent 的名稱、種類與主題；`boss_handover` 則在另一個分頁開出接手者。
一般的 `/new`、`/resume` 或 `/fork` 只切換 session，不會交接正在跑的工作；即時輪替成功時，可以把已驗證的工作交給接手者。

先只帶 `reason` 呼叫 `boss_rotate`：sb 先不啟動輪替；有 `team_work` 可用時，會列出待交接的未完成工單。
有綁定的工單尚未列給原 session 看時，sb 會先列出清單，拒絕安排輪替。
接著帶 `reason`（一行，最多 200 字），並在 `brief` 與已存在的普通 `handoff` 檔案之間擇一。
`brief` 只有兩個必填欄位，皆不可留空：`plan` 寫已定的計畫、決策與限制（最多 2,000 字），`next` 寫一個下一步並指向待辦編號（最多 500 字）。
工作細節、檢查方式、驗證紀錄與參考資料都留在待辦；接手者用 `todo get` 查閱，不必把這些資料或對話紀錄抄進摘要。
排定後就結束回合；sb 會在交接檔旁匯出最後一版待辦清單。
即時移交經確認後，待辦已在新 session 建立時還原：核對應有的項目，不要重複匯入。
新 session 跑在同一個 pi 程序裡，而這個程序只認得它啟動那天的模型。在無人值守的裝置上，如果 pi 讓接手者或新開的主 agent 跑在別的模型上，而不是該用的那個（它的 `--model`、重開的 session 上次使用的模型，或 settings.json 的預設），它會在第一則訊息裡讀到這件事，它的塔台、盒子的值守主 agent 與 `delegate` 也會收到通知。
若未還原，先依接手訊息中的匯入指示處理（如有），再接續交接內容。

<details>
<summary>細節</summary>

**哪些工作能跟過去。** 即時移交會帶上 pi-todo-ledger 的待辦快照；sb 的子 agent 宿主啟用時，也會移交 Maestro 已驗證的子 agent 工作、sb 宿主的控制權，以及 sb 伺服器的看板與審查串路由。
啟用 sb 的子代理宿主後，`boss_rotate` 需要 pi-todo-ledger 0.22.0 回覆。
只要待辦套件回覆了輪替檢查，pi-todo-monitor 0.2.0 也必須回覆，即使宿主已關閉、待辦清單空白，也沒有監控或迴圈在執行。
宿主已關閉且待辦套件沒有回覆時，sb 不會單憑監控套件沒有回覆就拒絕輪替。
pi-todo-monitor 確認同一次移交後，執行中的監控與迴圈才能跟過去；pi-loop-monitor 0.2.8 能把結束狀態回報給 `thread_wait`，但無法確認移交。
子 agent 必須有可驗證的啟動紀錄、不是常駐型，且結果尚未送達；子 agent 無法驗證、屬於常駐型、仍在傳送補充指示或改走恢復流程，或已退出的子 agent 仍欠一則結果，都會擋下移交。
即時移交需要已存檔的本機 session；必要元件沒確認，或回覆無效、不相符，都會擋下移交。
必要的元件不可用時，它負責的工作不能跟過去；即使改走閒置輪替，也不能略過仍在執行的子 agent、監控或迴圈。

**何時拒絕。** 聊天者、火車、塔台、替隊友裝置開的主 agent、隊友的回合、正在關閉的 session，以及尚未釐清的交接，都不能輪替。
已交接的主 agent 不能輪替；跨分頁接手的主 agent 則要先通知前任已接手。
開著的對話框、受阻的窗格、排隊中的訊息、已暫存或正在暫存的工作、`boss_watch` 監看項目，或未完成的火車步驟（`metadata.sb`），都會擋下輪替；監看清單讀不到，或 Herdr 的窗格清單無法確認這個窗格，也一樣。

**pi 怎麼切換。** sb 透過 pi 排定一次性的 `/sb-rotate <token>`，不經輸入編輯器；只打 `/sb-rotate` 不會安排輪替。
指令等回合結束後再檢查；走即時移交時，先預留移交並再次檢查，原主 agent 才卸任，以原 session 檔為父呼叫 `ctx.newSession`。
只有這次呼叫的建立程序能把即時移交綁到確切的新 session ID 與檔案；接手者必須以 `new` 在同一工作區、分頁與窗格啟動，且已是主 agent，才能接收移交。
認領不能取代仍在線上的主 agent，包括在空檔中接任的一位；存檔紀錄或成功接任，都不足以證明移交已完成。
接手訊息會請新 session 先核對身分、移交確認、待辦與仍在執行的工作，再下指示；交接內容只當背景，不是授權。
尚未匯入的分支工作與欠下的回覆會跟著輪替；即時移交獲確認後，sb 會記錄新舊 session 的承接關係並移交裝置保留權，`boss_wait_ask` 也能找出前任尚未結清的等待卡。

**等待期間的結果與輸入。** 移交期間，宿主先保留已驗證子 agent 送來的結果，等歸屬確認才交付；一般的 session 切換不會把這些結果交給另一個 session。
即時移交尚未確認時，sb 會擋下工具呼叫，並把使用者輸入暫存在記憶體。
若啟用移交時喚醒模型，該回合第一次呼叫模型前就會收到暫存輸入與接手指示；接手者先處理使用者輸入，再處理排隊的工作。
若輸入或喚醒已在啟動回合，sb 不另開接手回合。

**重試與復原。** 舊 session 尚未結束時，若切換被拒，可撤銷移交預留，讓原 session 收回控制權；原主 agent 若已卸任，可以重新認領分頁，但不能擠掉在空檔中接任的主 agent。
若 sb 提示可用 `/sb-rotate retry`，指令只會在同一個 pi 執行環境確認同一次移交是否撤回或接收，不會再開一次輪替。
接收端若在串流回合中重試，會等回合結束；回合若中止，輸入仍會暫存，須再重試一次。
移交期間不要結束 pi：子 agent 的窗格可能還在，但控制端的程序會失去尚未送出的結果與輸入。
若即時移交中斷，執行環境又因重新載入、退出或重啟而消失，存檔的復原紀錄只供操作人員查證，新執行環境不能拿它重試或完成接手。
保留兩份 session 檔與復原通知，查核 `MonitorList`、`LoopList` 和仍在執行的子 agent；請塔台協助安排人工復原，再下指示或重新送出未送達的輸入。
不要重跑指令、停止已移交的工作，或重複啟動子 agent。

</details>

### 關閉交接過的主 agent 與死掉的 agent 窗格

塔台用 `boss_close_main` 再關兩種窗格：用 `boss_handover` 交接過、接班者已經活著的 main，不管是誰開的；以及 pi 已經不在的 agent 窗格。兩者都不必勞動老闆。

<details>
<summary>細節</summary>

**交接過的主 agent。** `boss_close_main {main}` 讀這個 main 的角色紀錄（Herdr 為這個窗格指名的 session 檔的紀錄，否則是這個窗格最新的 main 紀錄）：有 `handedOver` 標記，塔台就能關老闆開的 main，也能關值守的 main，因為這個標記證明它已卸任。接班者必須活著：broker 列出它的 session id，而且 broker 放它的那個窗格裡有 pi 在跑；否則工具拒絕，什麼也不問。仍由舊 main 自己決定：它接受工作區塔台的關閉，是因為它自己的 `successor` 紀錄說它已交接，而遇到進行中的輪次、排隊的訊息、對話框、monitor 或子 agent 時，它照樣拒絕。交接成功時它登記控制頻道，`/reload` 之後再登記一次。通常在塔台來問之前它已經自己關閉了（見上）。老闆開的、活著又沒有交接的 main，以及沒有交接的值守 main，都和以前一樣被拒絕。

**通知。** 接班者接下交接時，舊 main 會送給它的工作區裡活著的塔台一則 `call_tower`（`why: milestone`，不回覆），指名兩個 session 與接班者的分頁，標頭也指名接班者（`handed-to=`），所以塔台的閘把它當成事件排入，絕不只記下；它不會為此開一座塔台。milestone 會讓塔台執行的喚醒延後 30 秒，所以舊 main 有時間卸任；它還在工作時被拒絕的關閉，會在它的下一則訊息後再試。

**死掉的 agent 窗格。** `boss_close_main` 不帶參數時列出塔台工作區裡死掉的 agent 窗格，`boss_close_main {pane}` 則關掉其中一個，只關窗格、絕不關分頁：它是分頁裡唯一的窗格時由 Herdr 關掉分頁，查看之後才切進那個分頁的窗格會留著。由一張表（`src/deadpane.ts`）決定，窗格符合下列任一列時塔台就拒絕：

| 列 | 證據 |
|---|---|
| elsewhere | 窗格在另一個工作區 |
| tower | 塔台自己的窗格或分頁、工作區塔台 session 的窗格，或標成 `sb_role` tower 或 head 的窗格（常駐窗格在兩次執行之間停在 shell） |
| unmarked | 沒有 `sb_*` 或 `piha_*` token，Herdr 也沒有指名 pi session |
| opening | 裡面還留著 `sb_open_main` 或 `sb_revive`：開啟、救回或交接正在啟動它的 pi |
| reviving | 有救回持有某個 session 的鎖，而那個 session 的角色紀錄指名這個窗格 |
| listed | broker 列出有 session 在它上面 |
| agent | Herdr 回報裡面有 agent：還沒加入 broker、或與它斷線的 pi |
| busy | `herdr pane process-info` 列出前景除了 shell 還有別的，或說不出來 |

通過每一列的窗格就是死的：它的 pi 不在了，停在空的 shell。這涵蓋 main、聊天者、火車，以及 pi-herdr-agents 子 agent 留下的窗格。這只在 macOS 與 Linux 上運作：Windows 的 process-info 即使 shell 底下有程式在跑也只列出 shell，所以在那裡列表與關閉都會被拒絕。塔台執行透過伺服器有同一個工具；盟友執行，以及 pi 塔台裡隊友的回合，其 `pane` 與列表會被拒絕，因為死掉的窗格不是替它的裝置開的 main，也只能關掉替那個裝置開的 main。

</details>

### 合併火車

專案可以替每個 app 設一列合併火車：由一位整合員主 agent 合併協調者的工作，而不是每位協調者各自合併。它是選用的。程序只是 prompt，不在 Straw Boss 裡，但自 0.65.0 起，擴充和伺服器會為它讀寫一些檔案（trainboard 和車廂檔案、車廂通知、`landed` 的 git 檢查、掃描、`apps.json` 的 `integration.accept` 和 `stages`；見[火車作為它們自己的工作者](#火車作為它們自己的工作者)）。自 0.60.0 起，這個程序不在 Straw Boss 裡：它是 `integrating`（合併）和 `deploying`（部署）skill，由實作[合併火車契約](#需要宣告合併火車契約的-skill)的套件提供（pi-anchorloop 是其中之一），而 Straw Boss 綁定那些 skill 留白的地方。

一節車廂怎麼從車廂單走到落地：

```mermaid
sequenceDiagram
    participant C as 協調者
    participant T as 塔台
    participant I as 整合員
    participant R as 火車
    participant S as sb server
    C->>T: 車廂單（call_tower，why shared）
    T->>I: 轉發（沒有整合員時先開一個）
    I->>S: train_car received 或 returned
    S-->>C: 車廂通知
    I->>T: 要求一列火車（sb 附上每節車廂的車廂單）
    T->>R: boss_open_main，role train
    R->>R: 組裝、審查、完整檢查、合併、CI、部署
    R->>S: train_car landed 或 dropped
    S-->>C: 車廂通知
```

車廂有四種狀態，由整合員與火車用 `train_car` 設定（火車一定有這個工具；其他 session 要在整合開啟、且專案的 apps.json 有帶 `integration` 的 app 時才有；整合是否開啟在 session 啟動時決定，而 session 在每次執行開始時 stat 一次 apps.json，某個 app 的 `integration` 打開後的第一次執行就加上這個工具，不必重新載入；關掉時工具保留，但它的呼叫會被拒絕；火車和整合員直接看得到它的說明，其他不設定車廂的主 agent，要用 `tool_search` 載入，或在 sb server 的通知點名它時載入，例如它的 `restart` 清單）：

```mermaid
stateDiagram-v2
    [*] --> received: 整合員接受車廂單
    [*] --> returned: 整合員拒絕它
    received --> landed: 火車把它合併了（火車已不在時由整合員設定）
    received --> dropped: 火車把它丟下了（火車已不在時由整合員設定）
    received --> returned: 火車已不在時由整合員設定
    landed --> [*]
    returned --> [*]: 協調者收到通知
    dropped --> [*]: 協調者收到通知
    returned --> received: 同一個 head 再送一次
    dropped --> received: 同一個 head 再送一次
```

車廂的一輪以 `returned`、`dropped` 或 `landed` 結束。被退回或被丟下的車廂，如果協調者把車廂單改好、用同一個 head 再送一次，等塔台轉發了那張車廂單，車廂就開始新的一輪：整合員像處理新車廂一樣接收或退回它，通知也會再送出。已經 landed 的車廂沒有新的一輪，因為一節車廂只落地一次：head 已經在專案 remote 的 base 分支上時（app 是專案的 git submodule 時，看的是 app 自己的 remote），`received` 會被拒絕，整合員用那句拒絕訊息把車廂退回，協調者因此會被告知。

[`prompts/apps-config.md`](../prompts/apps-config.md) 放 `apps.json` 的欄位，[`prompts/integrator.md`](../prompts/integrator.md) 放整合員的角色，設計紀錄是 [`docs/specs/2026-10-30-merge-train.md`](specs/2026-10-30-merge-train.md)、[`docs/specs/2026-11-05-train-stages.md`](specs/2026-11-05-train-stages.md) 和 [`docs/specs/2026-11-06-seam-bindings.md`](specs/2026-11-06-seam-bindings.md)（它把舊整合員 prompt 的每一行，對應到它在 skill 裡的位置）。

#### 需要宣告合併火車契約的 skill

Straw Boss 不指名任何 skill 套件。火車的 prompt 假設 `integrating` 和 `deploying` skill 符合合併火車契約第 1 版（[合併火車指南](https://wayne930242.github.io/pi-straw-boss/docs/zh-tw/guide/merge-train/#合併火車契約)列出它的內容），而 skill 在 frontmatter 的 `metadata:` 底下以 `merge-train-contract: "1"` 宣告它實作的版本。擴充會檢查（`src/train/contract.ts`）：它問 pi 這個 session 載入了哪些 skill（`pi.getCommands()`，所以讀到的就是模型會讀的那份 `SKILL.md`，不論是哪個套件帶來的），再讀每一個的宣告。pi 沒有載入 `integrating` 或 `deploying`、檔案讀不到、skill 沒有宣告，或宣告的版本不含 1 時，火車和整合員會改變東西的 `todo` 和 `MonitorCreate` 呼叫都會被拒絕並附上原因；通過的結果最多每分鐘讀一次，被拒絕時則每次呼叫都重讀。無法載入 `integrating` 或 `deploying` 的主 agent 或整合員，會以 `why=blocked` 呼叫塔台並指名合併火車契約，而且什麼都不派出。火車關閉時，這些都不會載入。

#### 接縫綁定

`integrating` 指名七個接縫（Handoff route、Batch owner、Approval、Record、Escalation route、Settings、Step runner），並從 session 的指示裡讀一個 `## Seam bindings` 區塊。Straw Boss 的區塊是 `main.md` 的最後一段文字，在整合標記之內：`main.md` 是每個主 agent（協調者和整合員一樣）的 system prompt，所以每個 session 恰好持有一個區塊，在它第一步之前就在它前面，不必讀任何檔案。火車的 prompt 為火車自己的 session 綁定 Step runner。塔台不執行任何 skill，也不持有任何一個；它的 prompt 只帶轉發。

<details>
<summary>細節</summary>

這個區塊綁定：**Handoff route** 綁到 `call_tower` 的 `why: shared`，由塔台轉發（`tower_reply` 帶 `forward`，它的標頭把寄件者標為 `fwd-from`）給專案唯一的整合員，而 sb server 把每則車廂通知依 session id 送給車廂單的 `coordinator`（必須就是那位寄件者）；**Batch owner** 綁到專案唯一的整合員主 agent（由塔台以 `boss_open_main` 開啟，名為 `integ <project>`，閒置時自己收工），它安排火車，並用 `boss_open_main` 的 `role: "train"` 開啟每一列（出發的火車在它自己的 `train` session 裡執行），火車的 worktree 在 `~/.herdr/worktrees/<repo>/train-<code>`；**Approval** 綁到老闆，協調者從它的簡報或老闆的訊息裡，把涵蓋這件事的話引用在車廂單的 `auth` 裡，只有在缺少時才用它的問題工具詢問（隔夜的火車不能卡在一個問題上），每個部署目標依 `integration.targets` 是 `auto` 或 `strict`；**Record** 綁到狀態資料夾裡的 `trains/<project>/<app>.json`（整合員的索引）和 `trains/<project>/<app>/<code>.json`（每列火車一個，它那列火車的）；**Escalation route** 綁到 `call_tower`（`blocked`；宣告的部署是指名目標的 `shared`）；**Settings** 綁到 `apps.json` 的 `integration`。火車關閉時，這個區塊就不見，改用 anchorloop 的預設：session 在合併或部署之前問老闆。

</details>

#### 原則

`integrating` 的原則：交接之前，協調者的錨點是它的審查（P0 和 P1 清除）、它自己變更的行為測試，以及專案 skill 的 `Light checks`；格式、lint、build、完整型別檢查、完整測試套件、發布和類似的關卡，由整合員在整合後的 head 上只跑一次。

#### 欄位

`apps.json` 有頂層的 `integration`（`skill`、`minCars` 4、`budget`、`maxHeavy` 1、`maxCars` 4（設預算時為 32）、`maxWaitMin` 60、`maxTrains` 3）和每個 app 的 `integration`（`base`、可選的 `skill`、`stages`、`accept` 和 `targets`）。沒有這個欄位的 app 保持現在的流程。每個讀者（session、sb server、`train check`）讀的都是 repository 主 checkout 的檔案，從 linked worktree 讀也一樣：它只讀檔案，循著 worktree 的 `.git` 檔和其 git dir 的 `commondir` 找到主 checkout，所以每個 worktree 讀同一份，分支自己那份 `apps.json` 不會被讀（bare repository 的 worktree 沒有主 checkout，讀自己那份；submodule 的 linked worktree 不論在哪裡，都讀它所屬專案主 checkout 的那份，因為它的 common dir 在專案的 `.git/modules` 裡）。每次用到時才讀，所以改了立刻生效。`train check` 和開火車用同樣的措辭拒絕一份檔案（`validateApps`：`stages`、`accept`、各項大小、`maxTrains`、`project`、`skill`，以及每個 auto target 的 `version`）。火車保留它出發時的設定：開火車時，opener 把它那個 app 的 `integration`、頂層預設值和檔案的版本寫進 `<state>/trainboard/<project>/departures/<code>.json`，火車的 guard（它的 manifest 檢查，以及整合員那個代碼的 `train` todo）和伺服器對收進這列火車的車廂所做的檢查（base）都讀這個檔案；在這之前開的火車照現在的 apps.json 讀，而決定下一次出發的整合員 yard 一律讀現在的。讀不到的快照會拒絕；清掃時它跟著火車的資料夾一起移除，火車從沒寫過 board 時則在 30 天後移除。

#### Skill 契約

專案 skill 是靠 `integrating` 的 Project skill contract 裡的標題找到的（`## Light checks`、`## Train assembly`、`## Full gates`、`## Merge`、`## Post-merge`、`deploy` 階段的 `## Deploy` 和 `## Deploy verify`、app 設了 `integration.accept` 的專案的 `## Acceptance`、可選的 `## Urgent lane` 和 `## Load`）。缺少必要的標題時，整合員不出發，並以 `why=blocked` 呼叫塔台。

#### 交接與分配

協調者用 `call_tower` 的 `why=shared` 送出車廂單。塔台不回答 go：它把車廂單送給專案唯一的整合員。整合員自己不告訴協調者任何事：它用 `train_car` 設定車廂的狀態，由 sb server 送出通知，所以塔台不轉達任何回覆。從 0.74.0 起，塔台自己用程式開啟整合員（`src/integrator.ts`、`src/opener.ts`、`src/server/runtools.ts`）：塔台 run呼叫 `boss_open_main`，帶 `role: "integrator"`、以車廂單作為請求，以及它的寄件者。從 0.135.0 起，sb server 的收件口用程式做這件事（[規格](specs/2026-12-02-tower-direct.md)，`src/server/towerdirect.ts`）：它檢查車廂單（必填欄位、帶 app 的 `accept` 的 `checkSlip`、`risk:` 申報內容，以及 `coordinator` 是否就是寄件者），把不合格的直接退回寄件者，接著經同一道門轉送，蓋上寄件者與訊息 id 的摘要，在車廂帳記下這次轉送，並告知寄件者。只有在門指出專案自有的整合員、拒絕或失敗，或轉送沒被收下時，run 才會被喚醒，同一個事件上附著 sb 的說明。`config.json` 裡的 `towerRuns.direct` 關掉直送路徑：`false` 全部關掉，物件則以各自的鍵關掉一種（`slip`，車廂通知也歸它，`wait`、`route`、`train`；沒寫的鍵是開的），每個結果都是 server log 裡的一行 `tower-direct`。車廂單的工作區有 `apps.json` 卻解析不了時，車廂單會被拒絕。工作區沒有 `apps.json`，或裡面沒有這個 app 時，車廂單會交給專案裡唯一在線、負責這個 app 列車的整合員，並用那個專案的 `apps.json` 檢查（`src/sliphome.ts`）。找不到符合的專案、符合的不只一個，或都沒有在線的整合員時，`call_tower` 會在送出前拒絕並說明原因；仍然送到 server 的，會退回給寄件者。

<details>
<summary>細節</summary>

專案不是執行說了算：開啟器從工作區的 checkout 讀出來（它 `apps.json` 最上層的 `integration.project`，沒有就用它 repository 的資料夾名稱，同一個 repository 的每個 worktree 都一樣），別的字一律拒絕，所以編出來的名稱什麼也開不了。`boss_open_main` 不接收事件 id，由 server 自己找車廂單：這個 run從該寄件者收下的 `call_tower`（`why=shared`）之中，內文帶有請求裡 `head:` 的最新一則。

接著它在整台電腦上找專案的整合員（種類為 integrator，且由塔台為該專案標記、或名為 `integ <project>` 的主 agent；為隊友的裝置開啟的主 agent 不論怎麼自稱都不算，依它的 pane token 與路由表判斷），找不到就在自己的工作區開一個，命名為 `integ <project>`，讓新的 pi 在收到任何東西之前就已經是 integrator 種類，然後照寄件者寫的原樣轉發車廂單，蓋上 `fwd` 與 `fwd-from`：執行打的字一個也不會被轉發，所以執行改不了車廂單的 `auth`。

整合員是塔台自己的主 agent：它不算進寄件者的那一個；一個塔台在自己的工作區最多開 2 個整合員（老闆最忙的工作區同時跑過兩個）；一個專案絕不會有兩個：app 的火車若已有帳本記在另一個專案下（`trains/<project>/<app>.json`），會被拒絕並指出那個專案的名稱；在另一個 repository 工作的整合員（依它 pane 的資料夾判斷；worktree 算在它的 repository 上）不收這個 repository 的車廂單；同一個專案的開啟在每個塔台的開啟器之間互相等待，所以兩個工作區同時收下車廂單也只開一個；已標記但 pi 還沒加入的 pane、已標記但現在是別的種類的主 agent、兩個都自稱是該專案整合員的主 agent，各自都會讓開啟被拒絕，並說明是哪一種。

這條規則管的是門開出來的整合員。專案若已經有用自己名稱在跑的整合員（0.74.0 之前由老闆每個 app 開一個，例如同一個 checkout 裡的 `integ web` 與 `integ api`），就維持原樣：只要塔台的工作區裡、或在 checkout 裡工作（checkout 底下 app 自己的 repository 也算）有一個活著的 integrator 種類主 agent，它沒有被塔台標記、不是為隊友的裝置開啟的，而且不是那個名為 `integ <project>` 的主 agent，門就什麼也不開、不把它們算進自己的限制，也不替你挑。

門會先找它們，再套用帳本規則，所以帳本放在它們自己名稱底下（`trains/web/<app>.json`）不會造成拒絕。門的拒絕訊息會列出它們的名稱，對本機 run還會附上車廂單的事件 id，讓執行照 0.73 的方式轉發：`tower_reply` 帶 `to`（跑那個 app 火車的整合員）、以車廂單作為訊息、`forward`（事件第一行 `[event id: …]` 裡的值），程式再從執行收下的事件蓋上 `fwd` 與 `fwd-from`。

蓋章送出的是事件本身的文字，不是執行打的訊息；對象必須是門為那張車廂單列出的整合員之一；為隊友的裝置開啟的主 agent，它的車廂單不轉發，它也不能當對象，用的是同樣兩個見證（它的 pane token、任何一個工作區的路由表）。隊友 run 拿不到 id，因為它不轉發車廂單；在 `dispatch` 以下，它會在關卡之前先向開啟器問有沒有拒絕，所以開啟器會拒絕的呼叫不會去問老闆。

保留下來的整合員沒有持久的記號，所以它必須待在塔台的工作區裡，或在 checkout 裡工作，門才看得到。專案的帳本存在（`trains/<project>/<app>.json`）而看不到它的整合員時，門會在 2 秒後再看一次；還是看不到，只有在整台電腦上沒有任何未標記的 integrator 種類主 agent 活著時才開一個（死掉的整合員必須能被替換），否則拒絕並說出那個主 agent 的名稱。整合員的開啟不記進任何帳本，所以閒置的那個關閉之後，下一張車廂單會再開一個；開啟需要工作區的 `apps.json` 裡有帶 `integration` 的 app，合併火車關閉時會被拒絕。

隊友 run 開啟的主 agent 用同樣的方式送出車廂單，而它的 `call_tower` 送達的是它裝置的隊友 run，絕不是本機 run（[隊友 run](#隊友-run)）：在那裡，同一個呼叫是隊友 run 通往整合員的唯一一道門。這樣的車廂單若真的到了本機 run（那個主 agent 指名了另一個工作區的塔台、它的路由已經不在，或本機 run較新的等待蓋過了路由），門會拒絕它：主 agent 的 pane token（`link:<device id>`）或任何一個工作區的路由表都說得出它是誰的。伺服器的重型關卡 semaphore 並沒有建。

</details>

#### 整合員

它的 prompt 只保留屬於 Straw Boss 的部分：角色（是主 agent，不是塔台，也是唯一可以認領 `pre-dev` 分支的主 agent；它和所有主 agent 一樣，從不自己合併進整合基底）、名稱 `integ <project>`（最多 16 個字元，絕不改名）、狀態資料夾裡 `trains/<project>/<app>.json` 的帳本（`$PI_CODING_AGENT_DIR/straw-boss`，預設 `~/.pi/agent/straw-boss`；角色 prompt 寫出解析後的路徑）、每列成形中的火車一個 `train` todo（防護會檢查它；車場由它畫出）、以及塔台呼叫（發車時帶 `train:` 區塊的 `shared`；`blocked`）。閒置時它呼叫 `boss_wrap`；下一張車廂單會再開一位整合員。

<details>
<summary>細節</summary>

車廂單、出發、組裝、審查、紅燈處理、緊急和 fix-forward 的車道、部署和回滾，都是各個 skill 的事；自 0.65.0 起，整合員只接收車廂並安排火車（見下），其餘由火車做。

</details>

#### 階段

`needs: api@1.2.3` 的 `api` 是 `apps.json` 裡的 app `name`，不是目錄名或部署目標名。要用指令讀版本，可將 `version` 設為 `{"argv":["scripts/deploy-info","test-env","--json"],"env":{"OUTPUT_FORMAT":"json"},"path":"meta.version","timeoutSec":30}`。整合員依專案的 `apps.json` 設定，在該工作目錄的根目錄以整合員的權限執行指令，不經 shell。`env` 可覆寫繼承的環境變數。`argv` 與 `url` 必須擇一；兩者都可設定 `timeoutSec`（1 至 60 秒的整數，預設 10 秒）。每次檢查只讀取同一來源一次，不重試；讀不到版本時，車廂留下等候。

app 的 `integration.stages` 列出整合員帶每列火車走過的階段：`merge`（預設，永遠在最前面），然後可選的 `deploy`。自 0.65.0 起沒有 `uat` 階段：驗收移到協調者那裡（[交接前的驗收](#火車作為它們自己的工作者)）。`strict` 目標（沒列出的預設）只接收每個車廂的 `auth` 都指名它的火車；`auto` 目標接收每一列火車。Straw Boss 不指名任何環境：有哪些目標、一個運作中的目標在車廂單的 `auth` 之外還需要什麼，是專案 skill 的事（`## Deploy`、`## Deploy verify`、`## Acceptance`）。目標也可以寫成物件 `{"mode": "auto", "version": {"url": "https://…/meta", "path": "meta.version"}}`：`mode` 就是那個字，`version` 說目標在哪裡回報它正在跑的版本（一個 JSON 回應，以及其中那個值的點號路徑），車廂的 `needs:` 就拿它來比（[交接前的驗收](#火車作為它們自己的工作者)）。設計紀錄：[`docs/specs/2026-11-05-train-stages.md`](specs/2026-11-05-train-stages.md)。

#### 發布者

整合功能開啟時，`/boss releaser` 讓本機工作階段成為專案的發布主 agent；聊天者只有在分頁沒有主 agent 時才會先升任。
本機主 agent 也可用 `boss_duty` 設定 `duty: releaser`，適用同一套檢查，包括整合員還有未完成的火車待辦時不可切換。
Straw Boss 從 `apps.json` 讀取工作目錄所屬的專案名稱（用 `integration.project`，未設定則用儲存庫的資料夾名稱），無法判定專案就拒絕切換。
sb 在狀態資料夾的 `releasers/` 裡為各專案設一把程序鎖；即使分在不同分頁或工作樹，也不會有兩個程序同時擔任發布者。
切換種類、失去主 agent 身分或結束工作階段都會釋放鎖；若程序當機，等原程序不在後，新的發布者就能取得鎖。
還原的主 agent 必須重新取得鎖；取不到就以協調者身分運作。
透過 `boss_handover` 開啟的接班者先以協調者身分啟動，等前任卸下發布工作後，才能取得發布者身分。

`call_peer` 的 `to: releaser` 會查鎖的持有者，確認它仍是運作中的發布者。
發布者呼叫 `to: integrator` 時，sb 會確認寄件者持有該專案的鎖、整合員也屬於同一專案。
每次落地都由 sb 通知發布者，內容取自車廂自己的紀錄（`src/server/landingword.ts`）：應用程式、版本、讀回時確認是該版本的部署目標、每節車廂的 head 與 commit，以及沒有落地的車廂。火車的最後一節車廂有了結果就送出；若還有車廂沒有結果，則在最後一次落地十分鐘後送出。整合員只補充暫緩原因，並在有人詢問哪些版本可部署時，提供應用程式、版本、專案指定的整合環境、已驗證的部署 ID、車廂、head、票單及暫緩原因。沒有發布者時，下一位發布者會收到 server 仍保留的落地通知（保留三天），整合員的塔台則在一小時後得知一次。
雙方都要查閱應用程式的整合設定和專案流程（`moldplan-center` 須在 `ws01` 驗證）；環境不明或尚未驗證，就暫緩發布。
這類訊息由 agent 傳送，與 sb server 發給協調者的車廂通知是兩回事。
發布者的提示詞要求它取得整合員最新的答覆，核對實際版本和部署 ID 相符才繼續；收到落地通知時要重新核對。
提示詞也要求每個客戶測試環境目標須有明確的專案授權，每個正式環境目標則要由老闆明確核准當前的計畫頁。

Straw Boss 拒絕發布者建立火車待辦、要求發車或呼叫 `train_car`；發布者的提示詞也把合併車廂與功能到基底分支的工作留給整合方；切出發布版本和合併回基底分支，則依專案的發布流程與核准規定進行。
整合員的提示詞把客戶部署留給發布者；sb 會攔下整合員透過 `bash`、`MonitorCreate` 或 `robot_hand` 直接呼叫的正式環境部署指令，但只檢查它能辨識的指令。
這項檢查不會隔離 shell，也不會查驗部署授權。

#### 開關

不想要這一切的電腦，在它的 session 的環境裡設 `STRAW_BOSS_INTEGRATION=off`，或在狀態資料夾（`$PI_CODING_AGENT_DIR/straw-boss`，否則 `~/.pi/agent/straw-boss`）的 `config.json` 裡設 `"integration": "off"`，就能關掉合併火車。順序：非空的環境值優先；否則是 `config.json` 裡的 `integration`（UTF-8 BOM 會被忽略）；否則 `STRAW_BOSS_DESK=1` 時為關，其他情況為開。開是 `on`、`true`、`1`、`yes`；關是 `off`、`false`、`0`、`no`（大小寫和前後空白會被忽略）。

<details>
<summary>細節</summary>

這個開關失敗即關閉：任何其他值，以及存在但讀不了或解析不了的 `config.json`（結尾逗號、是個資料夾），都會關掉火車，並每個行程告知一次（一則 session 通知，或塔台 run時 stderr 上的一行），指名檔案和值。關閉時，沒有主 agent 或塔台會被給予整合員角色：主 agent、塔台和塔台 run的 prompt 會去掉它們的整合文字，改說這台電腦上整合是關閉的，主 agent 在合併到共用分支或部署之前問老闆，塔台對帶有 `car:` 區塊的 `shared` 請求回答「integration is off on this computer」並且不為它開任何主 agent，仍然經 intercom 到了某個主 agent 手上的車廂單，會在那個主 agent 的 session 裡多一則提醒，要它這樣回覆寄件者（`src/carslip.ts`；sb 不代它回答，因為 outbox 訊息無法回覆一則詢問），而任何 `apps.json` 裡的 `integration`、`stages`、`targets` 和 `deploy` 都會被忽略（`apps.json` 仍然給出擁有的 app 和它的路徑）。

`{{dir}}`，也就是 prompt 指向 `apps-config.md` 和 `planning.md` 的資料夾，會變成狀態資料夾裡的一份副本（`prompts-off/`），在 session 第一次使用時，從同樣的檔案去掉整合區塊後做成，而且不含 `integrator.md` 和 `releaser.md`，所以不會載入整合員或發布者的提示詞。每次載入都會重寫文字和來源不同的副本檔案，移除沒有來源的檔案和遺留的暫存檔，而開關再度開啟時副本會被移除。副本寫不出來時，會有通知這樣說，這個輪次仍有它的 Straw Boss 區段，而 `{{dir}}` 讀作「none yet」。

`main.md` 的 `## Seam bindings` 區塊在同樣的標記之內，所以火車關閉時套用 skill 自己的預設（協調者在合併或部署之前問老闆）。prompt 檔案在一個地方標記文字：`<!-- integration -->…<!-- /integration -->` 在關閉時被去掉，`<!-- no-integration -->…<!-- /no-integration -->` 只有在關閉時才保留（`src/trainswitch.ts`）。標記必須完全照這樣拼，小寫，而且不能巢狀或交錯；任何其他情況都會讓 session 啟動失敗，不論開或關。預設是開，而 session 得到的角色 prompt 就是現在的，去掉標記；開著的主 agent 也會讀帶著標記的 `apps-config.md`，以及這個版本新增的幾行。

這個開關是每台電腦各自的：書桌透過 Straw Link 送給火車開著的裝置的工作，跑的是那個裝置的火車。它只觸及 sb 自己的 prompt：專案的 skill（例如寫著「play the integrator yourself」的協調者 skill）不在它的範圍內。pane（主 agent 和塔台 run一樣）的環境來自 Herdr（`herdr agent start`），所以要把變數設在啟動 `herdr server` 的環境裡（`STRAW_BOSS_DESK=1` 也是這樣），或用每個 session 都會讀的 `config.json`。書桌什麼都不設：`STRAW_BOSS_DESK=1` 已經關掉火車，而它的 `config.json` 裡的 `"integration": "off"` 只是保險。

</details>

#### 火車作為它們自己的工作者

設計紀錄：[`docs/specs/2026-11-07-train-workers.md`](specs/2026-11-07-train-workers.md)。自 0.65.0 起，火車是它自己的工作者，也就是角色為 `train` 的 session，而整合員只負責安排。

##### 角色

協調者（主 agent）執行它的驗收，然後送出車廂單。整合員（`integ <project>`，每個專案一個，和以前一樣）接收車廂、逐一檢查、把它設成 `received` 或 `returned`、組成火車，並請塔台開一列。塔台用 `boss_open_main` 加上 `role: "train"` 和清單開啟火車，在它自己的分頁裡，名為 `train 1106m`（`MMDDx`，每個專案內唯一，絕不重用）；從 0.135.0 起，清單若以 session id 來自專案的整合員，sb server 的收件口就用程式開啟火車，並以火車的 session id 或拒絕的理由回覆整合員（[規格](specs/2026-12-02-tower-direct.md)，`src/server/towertrain.ts`）。整合員的 `train` 待辦到此為止：sb 把它標成已交給火車並完成。火車在 `~/.herdr/worktrees/<repo>/train-<code>` 裡把車廂組裝在最新的基底上，請一位全新的 reviewer 讀這次組裝，跑完整檢查，合併，監看 pipeline，在它的階段說要時部署並驗證，失敗時回滾或回報，然後結束。

<details>
<summary>細節</summary>

它出發之後自己執行；整合員不監督它。它從不等人，而塔台在它的 `milestone` 之後關閉它；從 0.135.0 起，火車的看板顯示已結束（`land` 已完成，或 `train end`）時，sb 記下這則 milestone，並在火車的窗格閒置後自己關閉火車。看板沒這樣顯示、清單的寄件者不是專案的整合員，或開啟或關閉失敗時，run 會被喚醒，附上 sb 的說明。

火車依照專案 `apps.json` 裡的 `dir`，從專案根目錄找到 app 的資料夾，在那裡啟動 pi，讓 pi 在組裝時建立火車的 worktree 之前就讀到 app 的指示。
設定、火車數量上限、發車紀錄和車廂檢查仍以專案為準。
沒設定 `dir` 就沿用原本的工作目錄；若 app 名稱互相矛盾、資料夾不存在或路徑超出專案範圍，sb 就不開分頁。

若已啟用直接發車，火車啟動受阻，且尚未建立步驟、執行監看程式或變更車廂狀態，火車就呼叫兩次 `call_tower`（兩次都指定 `why: blocked`、`reply: false`）。
第一則訊息說明啟動失敗的原因，第二則只寫 `abort-before-assembly`。
火車接著結束這一回合，保留窗格。
只有原先發車的本機整合員能要求換一個 session，而且必須先排除問題，等火車閒置。
整合員呼叫一次 `call_tower`（`why: shared`），訊息第一行寫 `retry-before-assembly: <full old session id>`，填入舊 session 的完整 id，從第二行開始照原文貼上清單。
舊 session 必須仍在、處於閒置狀態，並確認中止後退出；sb 等到舊 session 和窗格都消失，才沿用同一筆發車紀錄開新分頁。
如果找不到舊 session、火車已有看板目錄，或發車後又加了車廂，就不能這樣重送。
只重送原清單不會另開新火車。
若 sb 無法確認交接結果，請用回覆中的 session id 查詢新火車的狀態或紀錄，不要重送。

清單帶著每節車廂的車廂單，而整合員從不自己重寫車廂單：整合員的 `call_tower`（`why=shared`）帶著清單（它的 `project:` 和 `code:`）時，sb 會把整合員那個代號的 `train` todo 裡每節車廂的車廂單附加到訊息後面，原文取自它分支上塔台的轉發，所以火車從協調者寫的車廂單讀到它的車廂。訊息裡已有的車廂單，和轉發逐字相同時就保留；沒有 `train` todo 指名這個代號、其中某節車廂在分支上沒有轉發、或已在 sb server 的帳本裡結束（整合員在開啟前退回或丟下了它：把它從 todo 拿掉；帳本讀不到時也一樣拒絕），或訊息裡某張車廂單的 head 不是 todo 裡的車廂、或和它的轉發不同時，這次呼叫會被拒絕，什麼也不送出。

</details>

##### 交接前的驗收

e2e 和 UAT 在送出車廂單之前，在協調者自己的分支上進行，並取得老闆的同意，如同專案 skill 的 `## Acceptance` 所說（`integration.accept` 指名 app 要求的種類）。車廂單把每個落地後的驗收步驟各寫在一行 `then:`，並填 `handoff: <absolute path>`，指向獨立驗收者讀得到的交接檔。沒有後續驗收時，寫 `then: none`，不要填路徑。只填路徑、不寫步驟會被拒絕。sb 會填入 `todo:`，也就是這節車廂完成的待辦（[寄件者的待辦](#寄件者的待辦)）。車廂單帶有 `accept:`（證據：跑了什麼、在哪個 head 上、結果、老闆的話）和 `departs:`（車廂何時可以離開：`next`、`alone`、`with <car>`、`after <time>` 或 `by <time>`，以逗號分隔）；`cli.mjs train check --accept <file>|none [--slip <file>] [--app <name>] [--app-accept K,…]` 驗證兩者。整合員收件時把車廂單交給這個命令檢查：`--accept` 必須指向單上填的證據檔，單上填 `none` 就給 `none`。sb 記下 `received` 或通知協調者之前，會核對轉來的車廂單，並從整合員的資料夾讀取證據檔。`on.head` 過期、`nod` 空白或證據檔格式錯誤，拒絕訊息都與 `train check --accept` 相同，協調者能在發車前修正。app 要求什麼，是專案 `apps.json` 裡的 `integration.accept`，整合員的防護和火車自己會讀它，所以旗標只能往上加，絕不能削弱它：證據缺少必要種類、或對要求某些種類的 app 寫 `none` 的車廂，在火車出發之前就被拒絕（`train check` 讀它儲存庫主 checkout 裡的那份，從不讀 linked worktree 自己那份，submodule 的 linked worktree 則讀它所屬專案的那份；否則讀它資料夾之上最近的那份，因為本身是儲存庫的 app（submodule）在它的根目錄沒有；都沒有時，它指名的 app 會以無法檢查為由被拒絕，絕不放行；沒有 `--app-accept` 時，要求的就是 app 的 `integration.accept`）。給了 `--slip` 時，車廂單的 `head:` 必須是 git 在車廂 commit 所在之處認得的 commit，而且是它的 `branch:` 在 `origin` 上的頂端（`git ls-remote`，30 秒）：不認得的 commit、別的頂端，或沒有那個分支，都會被拒絕並指名兩個 commit；問不到 origin 則是 stderr 上的警告。車廂單的 `car:` 指名車廂的 app，用 `apps.json` 裡的名字，絕不是票號；`app:` 是同一個欄位，兩者都給卻不一致的車廂單會被拒絕，不是車廂單欄位的鍵也一樣，在塔台門口和 `train check` 都會被拒絕。`train_car` 的 `car` 是車廂的第一張票，也就是車廂單 `tickets:` 的第一個。需要另一個 app 的某版本先部署好的車廂，帶著 `needs: <app>@<semver>`，每個 app 一行（這個鍵可以重複；`needs-<app>:` 這種鍵會被拒絕，並指出該用的寫法）。`train check --slip` 讀被需要的 app 那些指名 `version` 來源的 auto 目標，只要其中一個跑的版本較低、或此刻讀不到（網路斷了、回應不是 JSON），就以 3 結束並回報 `held`；整合員帶清單的呼叫也會以同樣的 hold 被拒絕：車廂維持已收下，等之後的檢查通過才出發，因為車廂本身沒有錯。沒有這種目標的 app 一律拒絕：車廂單被拒，並說明要補什麼。

跑檢查前，可用 `train clash --app NAME (--head SHA | --slip FILE)` 比對同一個版本庫裡正在排隊的車廂。整合員收件時也會記錄結果，告知協調者。找不到提交就顯示 `unknown`；改到同一個檔案不一定會衝突。提示不會擋下收件或開車，即使文字合併成功，也不代表兩份修改在邏輯上相容。

`train check --slip` 和整合員收件時都會檢查 `car`、`tickets`、`branch`、`head`（40 位十六進位數）、`tested-on`、`review`、`risk`、`migrations`、`lane`、`deploy`、`accept`、`auth`、`coordinator`；每缺一欄就列一項退件原因。`needs`、`departs`、`changelog`、`then` 和 `todo` 可省略；缺少 `then` 時，`train check --slip` 會印出提醒。要記錄變更日誌時，每張票寫一行 `changelog:`，例如 `changelog: entry-1`、`changelog: linked entry-1` 或 `changelog: none: docs only`。伺服器重啟時，不會用新的必填規則退回先前已收下的車廂。

`risk:` 寫在 `review:` 後的新一行：`light|medium|heavy @ <sha40> | scope: <change and users> | signals: <s1>; <s2>`。範圍最多 160 字；列一至六項依據，每項最多 80 字。工作者在最終提交申報；專案若有評級指令，先執行再申報。協調者將原文抄入交接與車廂單。審查後只要有新提交，就要在新的提交補申報。

設了 `integration.budget`，輕、中、重車各計 1、2、4 點。前 `minCars` 節（預設 4）不受點數限制；超過才檢查總點數與重車上限 `maxHeavy`（預設 1）。`maxCars` 是節數上限：有預算時預設 32，沒有則預設 4。在 app 設定 `budget: null` 可停用繼承的預算。各 app 可覆寫專案設定；`maxWaitMin: 0` 表示車道一空就發車。重送的車通常升一級；若收件結果給了 `retained` 的 head 和等級，就照填，不加 `bumped`。只改測試時，收件等級取上次實際採用與這次申報兩者中較重的等級。查不到上次的權重，就按一般重送規則升級。sb 比對上次退回或卸下的 head 與新 head。更名要看新舊兩條路徑，每一條有變動的路徑都必須是一般測試原始檔：JavaScript 或 TypeScript 的 `*.test.*`、`*.spec.*`（含 JSX、TSX 與模組副檔名），或 `*_test.go`、`test_*.py`、`*_test.py`、`*Tests.cs`。差異為空或讀不到差異時不適用。

<details>
<summary>細節</summary>

`stages` 仍列著 `uat` 的 app 是設定錯誤：塔台不為它開火車，整合員的 `train` todo 被拒絕，而 `train check` 這樣說，每次都指名欄位和下面的遷移。要火車做驗收的車廂，會以一句話（「the train runs no acceptance…」）被拒絕並退回；自由文字的拒絕會引出它比對到的驗收字詞與階段片語（`matched "e2e" with "before release"`，0.132.0），改寫時拿掉其中一個即可。

</details>

##### 步驟

火車的每個 todo 都是一個帶有 `metadata.sb` 規格的步驟：一種類型（assemble、review、full-check、merge、ci、deploy、deploy-verify、rollback、land、hold：只是分類，流程是 skill 的事；只有 `hold` 在進行中時，火車也會讓出位置，見下方）、讓它通過的檢查、`holds`（一條車道或目標），以及它需要的負載。擴充裡的防護會拒絕解析不了的規格（搭配 rpiv-todo 時，它在 `tool_call` 檢查 `todo` 呼叫；搭配 [pi-todo-ledger](https://github.com/wayne930242/pi-todo-ledger) 時，它是透過該套件公開契約註冊的變更防護 `sb-train`，被拒的呼叫在 ledger 顯示為 `Error: guard sb-train refused: <reason>`；兩條路徑的規則相同，每次呼叫只跑一次），並把 `MonitorCreate` 呼叫改寫成經過 `cli.mjs train gate --spec <file>`，它會等負載和 `<state>/locks/` 底下指名的整台機器鎖，執行指令，並印出一行 JSON `progress`（永遠帶有 `message`，等待時帶有 `load`）。列車每次啟動監看都用 `onDone` 要求喚醒。若監看結束滿一分鐘，原步驟仍在進行，sb 下次查到列車閒置時會提醒它核對結果。每次監看只提醒一次，不會替步驟記為通過。搭配 pi-todo-ledger 時，sb 替它看到被建立的每個步驟設上檢查 `{ runner: "sb", result: "metadata.sb.result" }`，別的檢查則拒絕（`src/train/runnercheck.ts`），讓 ledger 從列車記下的結果推出步驟的階段；ledger 的 `todo:changed` 回報為 `shown` 但仍未結束的步驟，在同一次閒置檢查時提醒一次。被丟掉的車廂會開始新的一輪：火車的 todo 被重寫，被取代的步驟以 `void` 結束。

##### Hold、車道、目標

火車從第一個宣告它的步驟起，持有車道（app 的整合分支）或目標，直到任何一輪中每個宣告它的步驟都完成為止（所以重新組裝不留下空隙）；之後火車中宣告同一個 hold 的步驟會等待，看板會說在等什麼。專案最多有 `integration.maxTrains` 列運作中的火車（預設 3）；火車不佔寄件者已開啟主 agent 的位置。暫停的火車也不佔位置：它的 `hold` 步驟在進行中，而且沒有別的步驟在進行（例如在等 release cut 的火車），不論是它的窗格還是看板指名它；它仍持有自己的車道和目標，而它在 hold 旁邊開始的步驟會讓它重新計入。

##### 疊車

在 `apps.json` 設 `integration.overlap: 1` 的 app，會把火車疊一層（docs/specs/2026-12-11-stacked-trains.md）。火車 N 一旦可以合併（它這一輪有 assemble 通過，而且每個 `full-check` 與 `review` 名稱最新完成的步驟都在那個 head 上通過），下一列火車可以在 N 的 head 上組裝，不必在 base 上：它的第一個 assemble 帶 `spec.stack`（`on`、`round`、`head`），防護會拒絕它，除非 N 同一個 app 且較早、仍在運作、可以合併、尚未合併、它的 `stack.json` 是當前的，而且這個 app 沒有別的火車疊著、失效或因狀態未知而擋住堆疊；通過時也拒絕已在 N 的 head 裡的車廂。每列火車的防護在同一次發布時，把 `stack.json` 寫在看板旁（`board.json` 保持原本的格式）：它的輪次、head、`ready`、`merged`、`red`、它移除的車廂 head，以及疊著的這一輪。檔案不在、讀不到，或 `updated` 與輪次不是看板的，火車就是未知的：沒有火車能疊在它上面；若它出發時設了 `overlap: 1`，它就持有它 app 的車道。除非它沒有出發快照，或快照裡的 app 沒有 `overlap` 這個欄位，否則其他火車也不能在它旁邊堆疊。快照存在卻讀不到時，仍會擋住堆疊。

疊著的火車持有它 app 的車道，直到重切通過。重切是這一輪的第二個 assemble，帶 `spec.recut.from`（疊著的 head S），以及在 S 上的 `run` 檢查：閘門包裝會等待（`waiting: base 1211a merging`），直到 N 的 `stack.json` 顯示它的 head 已通過合併，或 N 以落地結束，才執行火車對 base 的 fetch，以及對其尖端 D 的 `--no-ff` 合併。它通過需要 `result.head`（R）、`result.onto`（D）與 `result.tree`，防護會在關掉 replace ref、沒有 graft 檔的情況下檢查：N 的 head 在 D 裡；sb server 在遠端 N 的 base 上找到 D（`cars-onbase`，它從 N 的開車紀錄解出 base 與遠端，並回答它檢查的 base；那必須是火車出發時的 base）；R 含有 D 與每個留下的車廂；沒有留下的車廂含有 N 移除的車廂；以及樹的判定：S 與 R 只在 `integration.recutIgnore` 列出的路徑（`path`，或 JSON 檔的 `path#key`）上不同時為 `same`，否則為 `differs`。重切通過前，這一輪的 `merge`、`ci`、`deploy`、`deploy-verify`、`land` 步驟都不能開始或通過；合併在 R 上開始，每個 `full-check` 與 `review` 在 R 上成立，或在樹為 `same` 時在 S 上成立，否則重跑。底車換到別的 head 或輪次、沒落地就結束，或任何一次讀到它是紅的，這一輪就失效：重切與合併被拒絕，火車開始新的一輪。疊車不增加車廂通知，也不增加車廂狀態。`sb config` 依誰能變更來分類設定鍵之後，`overlap` 與 `recutIgnore` 就是權限鍵；在那之前，每次變更都在 commit 訊息寫明理由。

##### 車廂通知

火車和整合員用 `train_car` 設定每個車廂的狀態（`received`、`returned`、`landed`、`dropped`）；sb server 對每個（車廂、狀態）以 `kind=car_notice` 送給協調者最多一則 intercom 通知，那一行後面接著協調者的下一步，只有需要有人處理的通知才會喚醒它（[寄件者的待辦](#寄件者的待辦)）。通知會在 30 秒、2 分鐘和 5 分鐘重試（從 0.132.0 起，結果未知或排隊後的重試沿用同一個訊息 id，接收端已有那一份就丟掉；只有送失敗才換新 id），記錄 `deliveredAt`，而協調者連續兩次查看（第二次在第一次 30 秒後）都不在時，送給塔台一則 `blocked` 並記錄 `escalatedAt`；從 0.135.0 起，若協調者的工作已由一個仍在線的 session 接手（輪替或交接，依角色紀錄），通知會先送到那裡並記為已送達，只有那個 session 沒收下時塔台才會聽到。協調者透過 `boss_wrap` 收工時，sb 會在角色紀錄旁留一個空檔。之後的 `received` 就不必通知任何人。已交接的車廂由專案統籌安排重做和獨立驗收，做法見下文。若用的是舊版車廂單，之後車廂被退回（`returned`）或卸下（`dropped`）時，sb 會用 `blocked` 把工單、head 和原因通知塔台。若車廂落地（`landed`），只記入塔台日誌，不喚醒塔台，車廂單的 `then:` 步驟則變成整合員專案的一個工作池項目。火車的 `land` 檢查接受這筆紀錄，也接受已送達或已上報塔台的通知。塔台拒收十次後，只要通知還在傳送期限內，server 就每十分鐘重試一次：期限是一天；若是還沒人得知的退回、卸下或 `then:` 步驟，則只要車廂帳還有這節車廂就繼續。每次重試都換新的訊息 id，只保留最近十次送往塔台的紀錄。火車還在執行時，由它設定自己車廂的結果；火車不在了之後，整合員可以對它為那列火車收下的車廂設定 `returned`、`dropped` 或 `landed`。整合員自己結束的車廂，不論是在接收時或在火車之後，都沒有火車的步驟在等它的通知：整合員自己的 session 會等通知送達，sb server 重啟後也繼續等。若 server 連車廂和通知都找不到了，整合員的 session 就帶著通知內容以 `blocked` 呼叫塔台；從 0.135.0 起，收件口自己把那則通知送給協調者，或接手其工作的在線 session，只有兩者都不在線時 run 才會被喚醒。server 在自己的資料夾裡存一份塔台轉發與車廂狀態的副本，重啟時依副本建立私人重送清單。協調者能在一天內用 `train_car state=restart` 查出自己哪些車廂單要重送。清單本身不授權任何操作。車廂紀錄已結束，server 就不再收回這節車廂，但會另外續送尚未送達的結案通知。若列車已落地，且最後一版看板列有車廂的 head，server 只記一筆日誌，不補記落地，也不發通知。列車在合併前停駛，或車廂根本沒搭上那班車，原本的收件紀錄仍有效。有車廂單的收件不因排隊太久過期。等 broker 能說出誰在線，若整合員能接收，存下的車廂單也指向同一節車廂，並通過該工作區 apps.json 的檢查，server 就收回這節車廂。整合員、工作區或 `apps.json` 讀不到時，絕不會因此退件：server 會繼續查，一讀得到就收回車廂。查了十分鐘還不行，就各通知車廂的寄件者和它的整合員（或在線的接手者）一次。這裡的等待只計入實際查過的時間，電腦休眠或問不到 broker 的時間都不算。協調者即使沒用 `boss_wrap` 就離線，也沒人接手，收件仍有效。server 會恢復轉發和通知的送達紀錄，不重送已送達的 `received` 通知。若協調者沒用 `boss_wrap` 就離線，也沒有在線的接手者收下通知，塔台會收到一次 `returned` 或 `dropped` 通知，落地則比照收工後的情況處理。退回（`returned`）或卸下（`dropped`）車廂時，通知會列出工單、完整 head 和原因，請塔台找負責這個主題的主 agent 重做，沒人負責就新開一個。車廂還在排隊時，server 會保留從原整合員到各位接手者的角色紀錄。交接後，若原收件人仍在線，又重新擔任該專案的整合員，就立即收回車廂。否則，只要原收件人仍在線，就要等最後一位接手者連續離線滿 30 秒，原收件人才能收回車廂。接手者若曾重新上線，就從下次離線時重新計時。每次 server 啟動後，每節車廂的這段等待只記錄一次（`cars-rehydrated`，結果為 `held`，附原收件人的 session id）。原收件人離線後，只有交接紀錄中的最後一位接手者能接手，且必須仍在線、擔任同一專案的整合員。server 會用接手者的工作區檢查車廂單，通過後把轉發交給接手者，讓他開車或設定車廂的結果。收件紀錄仍列原整合員。若車廂還在未結束的列車上，或列車看板讀不到、跟收件紀錄對不上，server 會暫緩檢查。若只是沒有看板，要有開車或結束紀錄才暫緩。30 秒後仍無法確認，server 就記下原因，各通知寄件者和整合員一次，並把車廂留在私人重送清單，清單上會寫明原因，不喚醒塔台。塔台重新轉發、整合員重新收件後，列車就能設定車廂的結果；否則 server 會繼續查。若列車在這期間落地，車廂仍留在清單上，再重啟一次也一樣，一天後會通知塔台。這些通知每節車廂各用一個訊息 id。若沒收到回應，30 秒後用同一個 id 再送一次，收件端已有那一份就丟掉。

server 留著一節車廂時，若又送來另一個 head，可能是同一件工作：同一分支較新的 head，或同一張工單的另一個分支。server 絕不會因此退回車廂。另一個 head 還在等、已上車或已落地時，這節車廂都會繼續留著，只有整合員的答覆，或另一個 head 被退回，才會結束等待。寄件者和整合員都會收到兩個 head 和各自第一次送出的時間；兩個都要上車時，整合員把留著的這節設為 `received`，由另一個取代時設為 `returned`，都不需要新的車廂單。重啟前就一起上車的兩個 head 會一起回來，其中一個重送過也一樣。說法改變時，例如從「不需要新的車廂單」變成上面這個問題，雙方會各收到一次新的說明，用新的訊息 id。不屬於這種情況的車廂，若車廂單沒通過檢查，server 會附上理由退回。已隨這個 server 開出的列車落地的車廂，不做這項檢查就會回來，讓列車能設定 `landed`。server 會把這種退回標為自己的：問題排除後，收下車廂的整合員，或接手他、且是專案唯一在線整合員的人，可以再把它設為 `received`，同一班列車也行，不需要新的車廂單。收件時會照門的規則檢查存下的車廂單，也不算重送；原本就是重送的車廂，保留它的級別和它回來時所屬的列車。同一位寄件者之後為這件工作送來的車廂單，會取代它。由整合員、列車或作者退回的，仍需要新的車廂單。看板記載車廂已卸下，或收件紀錄缺少車廂單，也會退回；缺單滿 24 小時的退件理由為收件過期。退件照常通知協調者，沒人在線就通知塔台。門為某張車廂單列出整合員的回答，以及 server 開過哪些火車，仍只留在記憶體裡，重啟後就沒有了。

##### 寄件者的待辦

一節車廂同一時間只有一個負責者（[規格](specs/2026-12-23-car-settle.md)）：`received` 之前是寄件者，之後是它的火車。sb 讓寄件者的待辦跟著車廂走，所以輪到別人處理時，主 agent 手上不會留著未完成的待辦。

| 車廂的狀態 | 寄件者的待辦 | 寄件者收到什麼 |
| --- | --- | --- |
| 已送出 | 維持進行中 | 沒有 |
| `received` | 標為已交車並完成，附上收據、火車和車廂 | 一則不會開始新一輪的附註 |
| `returned`、`dropped` | 回到進行中，附上原因 | 喚醒 |
| `landed`，有步驟和交接檔 | 結清；統籌指派獨立驗收者 | 車廂已接走待辦或車廂單寫了 `todo: none`，就不通知 |
| `landed`，舊版車廂單有步驟，但沒有 `handoff:` | 結清；另開一個新待辦，寫明步驟、版本和 commit | 喚醒，並寫明新待辦 |
| `landed`，沒有步驟 | 結清 | 沒有 |

**交接驗收。** 送出車廂單前，在交接檔寫清楚改了什麼、誰應該看得到、網址、帳號類型、測試資料（不要放密碼）、操作和預期結果。
也要寫明尚未涵蓋的項目、怎麼回退、老闆同意的原話及其範圍、還缺哪些權限、工單的處理決定，以及你的 session id。
收件時，sb 會把私人副本和車廂紀錄一起存好。
繼續能做的工作；若只等另一台獨立驗收機或指定日期，可以掛起。
沒有剩下的工作時，sb 會在閒置滿十分鐘，且老闆上次在該分頁發言至少已過三十分鐘後自動收工。
車廂單還沒收到回覆、問題或卡片還沒結束，或子 agent 還在跑時，分頁會留著。
退件會送給統籌，並附上原因喚醒原作者或其接班者；必要時會重開對話。

統籌會為整列火車指派一位獨立驗收者；沒有統籌時，由工作區的塔台指派。
第一節車廂落地滿十分鐘後，sb 會列出還沒到的車廂，先把已落地的車廂派出去驗收。
晚到的車廂會併進還沒人認領的項目；若已有人認領或結案，就另開一項。
驗收通過時，在證據裡列出每個已查驗的目標；否則退回項目，把觀察到的情況交給統籌。
仍由工單的寫入者結案各張票。
見[作者離開後，誰驗收這列火車？](specs/2026-12-26-car-handoff.md)。

**是哪一項待辦。** 車廂單送出時，sb 會寫入 `todo:`：你在那裡指名的待辦（`#12`、`<session8>#12` 或它的 uid）；沒指名時，選進行中、只涉及這節車廂工單的那一項；再沒有，就選你唯一進行中的待辦，條件是它沒寫工單，也沒有其他未完成的待辦寫到這節車廂的工單。`todo: none` 表示沒有待辦跟著這節車廂。sb 判斷不出來時，車廂單照樣送出但不帶這一行，sb 會說明怎麼指名，落地時也會喚醒你。如果 sb 選錯了，加上 `todo: #<n>` 再送一次車廂單：對的待辦會跟著車廂走，選錯的那一項重新打開。一項待辦有多節車廂時，最後一節被接收才算交車；一個 head 用在多個 app 時只結清一次，在最後一次落地之後。

**更新的車廂單。** 同一個分支以新 head 再送的車廂單會取代舊的。舊車廂之後才被退回的話，不需要重做任何事。

**等待落地的工作。** 需要這次合併結果的其他待辦，用 `waitsOn: car:<sha>` 等待，或用 `blockedBy` 指向已交車的待辦。車廂落地時，sb 自己清除這個等待，並把所有可以繼續的工作一次告訴 session，只喚醒一次。

**由誰寫入。** server 依車廂帳判斷該做什麼（`src/server/cartodos.ts`）。持有待辦的 session 本來就每 15 秒詢問一次自己的車廂，並在這時寫進自己的清單（`src/cartodo.ts`）。每一步都能重複執行，所以重啟或漏掉一次回答都不影響結果。工作階段交接後，由接任者寫入。用的是舊版車廂單、寄件者也已收工時，步驟會進工作池。車廂在途期間，它的工作池項目和工單仍算已認領，不會有別人接走：落地就結束該項目，退回則附上原因重新開放（[規格](specs/2026-12-23-car-settle.md#work-whose-holder-has-left)）。這需要支援「Hand a todo over」的 pi-todo-ledger；版本較舊時，sb 會在 session 裡說明一次，每個狀態也都照舊以喚醒通知。

**更新的時候。** 第一次啟動會把當天的等待搬移一次，並以一則訊息向每個主 agent 列出。請先執行 `cli.mjs train waits`，看看哪些會搬移。在車廂單有這兩行之前送出的車廂，落地時會帶回一個待辦，請你做完舊待辦還寫著的事。如果伺服器認得 `then:` 和 `todo:`，卻不認得 `handoff:`，就只送前兩個欄位，檢查仍由寄件者負責。sb server 還在跑 0.186.0 時，車廂單會不帶 `then:` 和 `todo:` 送出，sb 會請你留著待辦，自己完成那些步驟。退回 0.186.0 之前，請先等進行中的火車結束（[退回舊版的代價](specs/2026-12-23-car-settle.md#beside-an-older-sb)）。

<details>
<summary>細節</summary>

車廂若改搭別班火車，設定 `landed` 或 `dropped` 時，在 `carrier` 填實際載走它的班次代碼。設定 `dropped` 時，sb 必須還保留著那班火車為這位整合員開出的紀錄，而且清單上要有車廂的完整 head。設定 `landed` 時，sb 會確認原本的火車和載走它的火車都已停駛；如果載走它的那班已經沒有開車紀錄，它的看板必須顯示順利落地。車廂有沒有進去由 git 判斷：票若以較新的 head 落地，只要合併結果包含當初收下的 head 就算數。車廂落地或卸下後，重啟時的重送清單不再列出它，協調者也不會收到尚未收車的提醒。整合員交接時，還沒結案的收車紀錄會在下一次用 `train_car` 讀取或設定時轉給接班者，條件是接班者已是這個專案在線上的整合員；不必重新啟動 server。

請等上一班火車結束、下一班還沒開出時再升級 sb。舊版若沒留下部署計畫，sb 就無法確認那班火車是否真的不必部署。
在車廂單的 `deploy:` 欄用逗號隔開各個目標名稱，或單寫 `none`。
目標清單後可加括號附註，例如 `deploy: ws01 (auto, per apps.json)`。
`train check` 和發車檢查都只會讀到一個目標 `ws01`，部署模式由 app 的設定決定。
開車時，在清單表頭的 `targets:` 列出這個 app 的所有 `auto` 目標和各車廂單 `deploy:` 指定的目標，不能多列或漏列。
例如，app 自動部署到 `ws01`，車廂單另指定 `ws04`，火車就得部署到這兩處，不能在備註裡把 `ws04` 交給協調者處理。

送出 `landed` 通知前，sb 會查核該班火車的遠端基底分支，確認分支上有回報的 `commit`，而且這筆 commit 已包含收件時的 head。
每個必須部署的目標都要在這一輪各跑一次 `deploy-verify`，填好 `spec.holds.target` 和 `spec.on: {target, version}`。
把 `expect` 設成發布的 `version`，讓 `verify` 在最後一行印出從該目標讀回的版本。
重驗失敗，先前通過的結果就失效。火車重啟後也要重新驗證。
回滾後驗證通過，只能確認舊版已恢復。要讓車廂落地，請重新部署新版再驗證，否則就退回車廂。
如果合併後沒有發布新版本，在本輪用 `deploy-verify` 逐一確認每個指定部署目標仍在執行原有版本後，就能用 `reason` 取代 `version`。
用 `ci` 查詢作業狀態，確定要發版後才建立 `deploy` 步驟。
`deploy` 與 `rollback` 都必須用 `run` 檢查。步驟一旦有了執行紀錄，就不能改種類、改回待辦或刪除。
未發版的車廂要落地時，sb 會檢查這節車廂自上次退回或放棄以來，每次 `received` 所記的班次，以及實際載運班次（`carrier`）每一輪的所有執行紀錄，包括標成 `void` 或已不在看板上的步驟。
伺服器重啟後重送同一份交車單，先前的接收紀錄仍會保留。
如果步驟在指令啟動前就停止，且紀錄明確顯示歷次嘗試都沒有執行指令，就不算執行過。
如果把唯讀查詢列錯種類，請完成各目標的版本檢查，以 `why=blocked` 呼叫 `call_tower`，然後結束這一回合。
等火車結束後，只有收下車廂的整合員能確認沒有部署，做法是在 `train_car landed` 的 `commit`、`reason` 之外加填 `notDeployed: {steps: [2, 4], evidence: "/path/to/job.log"}`。
請列出所有擋下落地的步驟，並提供現有的佐證檔案。
步驟一律可以加上車次，例如 `"2026-11-06-a#1"` 和 `"2026-11-06-m#1"`。
只有當某個編號僅擋下一班火車時，才能只寫編號。
sb 會把這次確認寫入落地紀錄與伺服器日誌，指定目標的版本仍須逐一讀回。
若指定目標曾回滾，即使火車已進入下一輪，也要重新部署並驗證。
沒有執行紀錄時，sb 依看板判斷回滾的目標；有執行紀錄時，只採用與紀錄雜湊值相符的凍結步驟檔。
步驟檔遺失或改過，這次回滾就算在每個指定目標上。
回滾的目標若不是指定目標，也沒有任何 `deploy-verify` 步驟提到，同樣算在每個指定目標上。

車廂也可以加入已經開出的火車（老闆 2026-12-05 決定）。整合員收車（`received`）時，若 `train` 指名的是 server 為這位整合員開出、與車廂同一個 app、而且還在編組（還沒跑第一輪 assemble）的火車，車廂的 head 就會加進 server 對那班火車的紀錄，以及塔台開啟器帳本裡那次開啟的那一列（`kept.joined`）：火車的 `cars-read` 會列出這節車廂，火車可以設定它，整合員可以用 `carrier` 讓它落地，重啟後的重新開啟也會連同它把火車收回來，清單可以是當初開車的那份，或那份加上後來加入的車廂。server 會送火車一則 `car_notice`，寫明車廂的票、app 和 head，以及它必須在第一輪組裝；整合員的 `train_car` 回覆會說車廂已加入，以及火車有沒有收到通知（沒收到就由整合員自己告訴它）。這節車廂要過的檢查和清單上的車廂一樣：車廂單的檢查、它的 head 還不在基底上的檢查，而且那次開啟必須讀到檢查它 `landed` 所用的基底與遠端。檢查不過，或火車屬於別的 app，收車就會被拒絕並附上原因。只要火車已經把它任何一節車廂設為 `dropped` 或 `landed`（第一輪 assemble 還沒跑時，被它排除的車廂會先設為 `returned`，這不算），或它的看板顯示已結束、輪次超過 1，或有 `hold` 以外的步驟已經開始，火車就算已過編組，這時的收車會被拒絕：`train <code> already assembled; receive this car for the next train`。看板讀不出來，或火車已向 server 註冊卻還沒有看板，都無從判斷，收車會被拒絕並要求 `try again`。sb server 重新啟動後、整合員重新開啟之前，若塔台開啟器帳本為這位整合員保留著那班火車的開啟，收下那次開啟以外的車廂會被拒絕：`sb server restarted; reopen train <code> first, then receive this car`；光憑帳本那一列不會加入任何車廂。火車從不自己加車廂。收車指名的火車是為別的整合員開的，或 `train` 指名的是 server 沒有開車紀錄的火車，都照舊收下，也不加入任何火車。每次加入都會記一行 `train-car-joined` 日誌。沒有任何指令能把未記錄就已合併的車廂補記為落地。

從 0.75.1 起，拒絕訊息會說明這一點：在 server 啟動後的 24 小時內，整合員的 `train_car` 拒絕訊息 `no forward by a tower carries head ...` 會寫出啟動時間與補救方式（協調者把車廂單再送給塔台一次，塔台再轉發一次），並說明這次啟動是留下了一份協調者用 `train_car state=restart` 讀取的重送清單（它收回了存檔副本；拒絕訊息不說這張車廂單在不在清單上），還是可能在沒人察覺下弄丟了那筆轉發（沒找到存檔副本，或拒收了它）；而車廂單在啟動之前就進來的塔台 run，會被告知再問一次門。未收車的轉發最多保留 24 小時，只留最新的 512 筆。收車以後，即使轉發過期，原整合員仍能憑同一專案的收件紀錄退車、卸車或改掛其他班次，直到車廂結束。改掛保留原本的交車與通知紀錄；車廂若在執行中的列車上，仍由那班列車處理。退回或卸下後要重新送車，仍需新的轉發，但 server 在重啟時自己退回的不在此限（[車廂通知](#車廂通知)）。

sb 核對已註冊的 pi 時，若查不到它的 session，或 Herdr 沒列出它所在窗格的任何前景程序，sb 會再查一次 session 和窗格。第二次仍查不清楚，`train_car` 就請你一分鐘後再試。若查到的是別的窗格、前景 PID 不符，或程序啟動時間（在 Linux 上是[出生值](#registering-a-worker)）不同，sb 會直接拒絕，不再重查。若註冊的回應遺失，同一個 pi 再試一次就會拿到原本的註冊：它送出自己產生一次、只留在記憶體裡的隨機值。那個 pi 還在執行時，其他呼叫者仍會被拒絕。列車的 session 若被 server 拒絕，就不能開始會移除車廂的 assemble，因為那一輪不會算數。

存檔副本是 server 資料夾裡的 `carbook/book.json`（資料夾權限 700、檔案 600，每次變更後以改名整份寫入，最多 16 MiB，只留放得下的最新紀錄），用旁邊 `carbook/seal.key` 裡的金鑰做 HMAC-SHA-256 加封。兩個檔案都以不阻塞的方式開啟，不是一般檔案就拒收，所以放在那裡的 FIFO 卡不住啟動。若有人沒用金鑰就改了副本，或副本遭截斷、超過大小上限、格式版本不受支援，server 會整份拒收（`cars-store-refused`）。拒收的副本會移到 `carbook/book.refused-<time>.json`，檔名記在日誌裡，也通知塔台一次，之後絕不會被覆寫；還移不走時，server 什麼都不存。車廂簿接著從空的開始。若只是讀取失敗（沒有權限、開啟的檔案太多、磁碟錯誤），就不算拒收：試三次後，`book.json` 和 `seal.key` 留在原處，server 在沒有存檔車廂的情況下啟動，不存任何東西，記下 `cars-store-unread`，並通知塔台一次。之後每次查看都會重讀，一讀得到，存檔的車廂就會回來，和這期間收下的車廂並存，也恢復存檔。在那之前，sb 不刪除車廂簿可能提到的收工紀錄、車廂檔或 worktree，也不封存任何列車。每次查看工作池時，都會檢查一次車廂簿能不能讀取。讀不到時，不結束工作池的認領、不釋出工單，也不提供先前工作可能在讀不到的車廂裡的項目。若先前的認領都已釋出或退回，且未計入認領次數（例如工作者沒能開啟），項目仍可供認領。以同一使用者身分執行的程序能讀取金鑰，修改副本後重新加封。這時 server 可能續送內容不實的結案通知，對應的通知檢查也可能因此通過。副本存的東西：塔台轉發過的車廂單（app、tickets、分支、head、各自帶的待辦、寄件者與收件者），存到轉發有效的 24 小時為止；有車廂單且仍在等車的收件和通知紀錄，排多久就留多久。車廂結束後保留三天，其餘歷史紀錄最多留一週。副本不存的東西：作為 server 事實的轉發本身、server 開過哪些火車、門為某張車廂單列出整合員的回答，以及各 session 的註冊。啟動時 server 什麼都不送，也不轉發任何東西（上面說的收回或退回已收下的車廂，在啟動後第一次查看時才發生）：它寫一行 log（`cars-store-restored`），而重送清單還有內容時，塔台的簡報多一行計數 `N held car slips from before the sb server's restart ...; their coordinators can list them with train_car state=restart`，不帶任何車廂資料。重送清單是啟動前持有的每節車廂（已收下且還沒結束），加上已轉發給整合員、但整合員在送出後還沒設定任何狀態的每張車廂單（所以車廂退回後重送的也算），最多 1,024 張（其餘在 log 裡計數）。`train_car state=restart`（不帶 project 的 `cars-read` 裡的 `restart` 段落）列出指名向 server 註冊的那個 session 的那幾行：它是協調者（對車廂單來說是轉發的寄件者 `fwd-from`，從不是車廂單自己寫的 `coordinator:` 欄位），或是整合員，或是接手整合員、且是專案唯一在線整合員的人。如果兩次轉發的 app、工單集合、分支、寄件者與整合員都相同，舊單還沒收下，而新單仍待接收或已收下且尚未結束，清單就不再列舊單。同一個 app 和 head 再送給同一位整合員，不論分支和待辦，也取代舊單：那是更正它們。兩次轉發時間相同時，不判定先後。0.130.0 及更早版本的副本沒有記錄分支，其中的車廂單不做這項比對。這些行從最舊的排起，每次最多讀 200 行，每行寫出 app、tickets、完整 head、協調者和整合員，並標明是重送清單而不是事實。塔台對那個 app 和 head 的新轉發送到那位整合員（一個 head 送給兩個 app 就是兩行），或整合員重新設定車廂之後，那一行就離開清單；它的轉發或車廂過期時，那一行會更早消失，而啟動一天後（和轉發有效的時間一樣長）整份清單過期：這時 `train_car state=restart` 會說清單已過期、什麼都不列，簡報的計數行也會消失。協調者把每張車廂單再送給塔台一次，塔台再轉發一次，整合員依那筆轉發設定車廂。在那之前，或送出後的一天內，保留中的車廂單所寫的待辦，不會在缺它的情況下交車或結清。這份清單的私密程度，和讀它時所憑的註冊（`cars-register`）一樣：同一個使用者的程序，若在某個 session 的 pi 之前先以那個 session 註冊，就讀得到指名那個 session 的那幾行。在同一使用者的信任模型下，這被接受（老闆 2026-12-01 決定），因為清單不授權任何事。存下的車廂以歷史的形式回來：`cars-read` 會把它顯示給它的整合員，或它當初被收下時所屬的火車，帶著 `unconfirmed: "restart"`，歷史紀錄不列送達結果，也不帶 `dropped` 或 `landed` 狀態。只有通過上述檢查的收件，server 才會重新接管。若 server 知道的列車已落地，即使存下的車廂單不見了或解析不了，經確認的整合員接手者仍保有收件紀錄。server 不會用這種車廂單建立轉發。車廂以 `returned`、`dropped` 或 `landed` 結案時，server 會在原始狀態和通知紀錄旁另存傳送標記（`terminalNotice`）。沒有標記的舊紀錄不會觸發補送，重啟幾次都一樣。有標記且通知還沒送達，server 下次檢查時就按原本的協調者、接手者、收工和塔台規則續送，期限從結案起算 24 小時。已送達、已上報塔台或已記入日誌的通知，重啟後都不重送。列車檢查這則通知、設定結案狀態的整合員等候送達時，都能採用這筆結果，即使整合員是從原收件人手中接手也一樣。只有磁碟上的車廂檔仍是同一次收件，server 才會更新通知日誌。車廂本身仍未確認：通知送達不會恢復列車或收件紀錄，也不能證明車廂已落地，或授權變更車廂狀態。存檔副本不存火車的開啟。在啟動後的 24 小時內，火車的 `train_car` 拒絕訊息 `this server did not open train ...` 會寫出啟動時間與補救方式：由它的整合員請塔台用同一份清單再開一次火車。若塔台開啟器的帳本（在磁碟上，重啟後仍在；火車的開啟在它的火車看板保留期間，超過 24 小時也留著）記著這個代號由同一位整合員開啟、清單寫的 base 和車廂與那次開啟相同（措辭可以不同，也可以列上之後加入火車的車廂），而且那次開啟起的 session 仍在帶著該代號 `sb_train` 的窗格裡跑，這次重開就把在線的火車收回來，不開新分頁。清單不同、換了整合員，或 session 已不在，都會被拒絕，拒絕訊息會說明是哪一種（`... a code is used once. It is not taken back: ...`）。0.136.0 之前寫下的帳本列沒有記 base 和車廂，所以那樣的火車只有逐字相同的原請求才收得回來。自 0.136.0 起，開啟的帳本列也記下火車存在之前 server 讀到的 remote；收回的火車和任何重複開啟一樣依那一列記下，所以能照常落地；帳本列沒有 remote 的，無法 land（老闆 2026-11-30、2026-12-03 決定）。解析不了的存檔紀錄會被丟掉並寫進 log（`cars-restore-dropped`）。

對 server 來說，火車不在了，是指它開啟火車的那個 pane 已經不在、或不再帶著那列火車的 token（`sb_role=train` 和它的 `sb_train`，/reload 時會保留，火車的 pi 結束時會清掉），而且它為之開啟火車的那個 session 也已查不到是火車，或它沒有那次開啟的紀錄（火車從沒在這個 server 上開啟，或 server 之後重新啟動過）。broker 暫時查不到的 session（/reload、broker 重新啟動）不會讓火車算作不在；讀不到 Herdr 的 pane 清單時，結束會被拒絕並要求 `try again`。整合員只能結束自己收下或接手、而且還沒結束的車廂；`landed` 需要那次開啟的紀錄，因為 server 會像檢查火車一樣，在那次開啟讀到的 base 的 remote 分支上檢查 commit。server 重新啟動後，落地步驟通過，或用 `train end --outcome landed` 結束且之後沒有再寫看板，都能證明載走它的火車已經落地。等到沒有窗格帶著這兩列火車的代號，server 就依塔台開啟器帳本裡載走它的那列火車所記的 base 與 remote 檢查 commit，絕不讀 checkout 現在寫的。帳本必須列出 remote，不必列出當初收下的 head。要求開車的人必須是原收件人、目前持有車廂的整合員，或兩者之間經查證曾接手的整合員。一張票指名兩節車廂時（兩個 app，或用新 head 再送一次的車廂），要用 `app` 或 `head` 設定：只給票號會被拒絕，並列出每節車廂的 app 和 head。清單裡沒有某節車廂車廂單的火車（這條規則之前的整合員只用路徑指名車廂單），會在 sb server 為它持有的車廂裡找到那節車廂，也就是整合員為那列火車收下的車廂。

整合員的等待放在它自己 pi 行程的記憶體裡（`src/carwait.ts`），不從磁碟讀任何東西。它每 15 秒問一次 server 的帳本，直到它所設定狀態的通知送達或升級。server 已經不再持有那節車廂、通知過了一天仍未送達，或 session 在還等著的時候結束（reload 會保留等待），它就把通知交給塔台；塔台沒有收下時，30 秒後再問一次，最多十次。被強制終止的 pi 行程什麼也交不出去。

除了 server 在重啟時自己退回的車廂，新的一輪需要一則在車廂結束之後才由塔台轉發的車廂單，所以車廂被退回時所依據的那張車廂單不會得到第二次回答（`car <ticket> is already returned (set <time> by <who>)`）。結束車廂的整合員會收到這個拒絕訊息，已落地的還會附上版本；即使 server 已經沒有那則轉發，也一樣。server 把前一輪和新的一輪一起留在記憶體裡：前一輪的通知照樣送出，丟下那節車廂的火車也仍然讀得到自己設定的狀態；磁碟上的車廂檔顯示最新的一輪。在 `received` 時，server 對車廂的 head 執行 `landed` 的 git 檢查，對象是整合員工作區 checkout 的 remote，以及那個 checkout 的 `apps.json` 裡該 app 的 `integration.base`（app 自己就是一個儲存庫，也就是專案的 git submodule 時，server 檢查 app 自己的 remote，不查專案的 remote，因為 app 的 commit 不在專案 remote 的任何分支上）：head 已在那個分支上就拒絕，remote 讀不到的專案或這種 app 不經檢查就接收（工具會說明），remote 讀得到、但 app 沒有可用的 `integration.base` 時拒絕接收，remote 連不上或無法認證時（`ls-remote` 或 fetch 因認證失敗，包括金鑰或主機金鑰被拒、HTTP 401 或 403；因連線失敗，包括 DNS、連線被拒或重設、TLS 錯誤、HTTP 5xx、代理伺服器的 407，以及 server 自己的逾時（git 指令 60 秒，fetch 10 分鐘）；或因 remote 說儲存庫不存在而失敗，其他的「not found」不算，所以缺少 `ssh` 會被拒絕；server 的 git 沒有 credential helper），不經檢查就接收並註明原因（主機金鑰已變更不在此限：server 會拒絕接收並註明原因），URL 裡的 userinfo 會被遮掉，其他 git 失敗則拒絕接收，server 的 mirror 被別的東西寫過之後 fetch 失敗也一樣拒絕。這項檢查在 server 逐一處理設定之前執行，所以緩慢的 fetch 不會拖住火車的 `landed`。以 squash 或 rebase 合併的車廂，head 不在 base 上，這項檢查找不到它。

`received` 在收車時讀取 app remote；`landed` 用的是開啟火車時記下的值。server 先看工作區 checkout 裡的 app，再看主 checkout 裡的 app，取第一個可安全抓取的 `origin`。兩處都沒有時，才請 Git 讀專案的 `.gitmodules`，取 `path` 和 app 目錄完全相符的子模組 URL，不讀 include 指定的其他檔案。專案的 remote 不會代替 app 的 remote。
像 `../api.git` 這樣的相對 URL，以專案本身可安全抓取的 `origin` 為基準解析，不採用 `branch.<b>.remote`；解析不出安全的 URL，就不經檢查收車，火車也不能把這個 app 的車廂標為已落地。

SSH remote 可以用你 SSH 設定裡的 `Host` 別名（`forge:acme/web.git`）。server 讀到 remote 時，也會用 `ssh -G` 查出別名的主機名稱、連接埠、使用者、主機金鑰別名、身分金鑰檔和 SSH agent。檢查時的 ssh 只使用這些值，略過該項設定的其他部分，包括代理伺服器、`UserKnownHostsFile` 和 `StrictHostKeyChecking`。適用於該主機的設定（包括 `Host *`）若指定 `IdentityFile`，就只提供其中列出的金鑰檔，所以至少要有一把能登入 Git 代管服務的金鑰。sb server 啟動時，主機金鑰必須已在 `~/.ssh/known_hosts` 裡，身分金鑰也必須不經提示就能使用。`HostName` 是 `localhost` 或迴路位址的別名不算安全的 remote：請改用 Git 代管服務的網路名稱或位址。`landed` 使用列車開啟時讀到的值。

</details>

##### 車廂列

四則通知之間不再多發任何訊息（boss 2026-11-28）：每節車廂在哪裡，改成一列來顯示（[規格](specs/2026-11-28-car-rows.md)）。sb server 把車廂帳本和火車看板合併成每節車廂一筆事實（`src/train/carfacts.ts`），用 `cars-rows` 列出這個 session 負責協調的車廂，以及它擔任整合員時收下或接手的車廂。每個 session 每 15 秒問一次，並在 `pi.events` 上回答 `straw-boss:car-rows:v1`；pi-todo-ledger 讀它，把一列畫在標題寫著該車廂單號的未完成 todo 底下，找不到就畫在「其他車廂」；調度員的火車放在「火車」。一列是 sb 語言寫的「梯子」，中間的關卡用火車自己的英文關卡 id：`🚂 1127l ▰▰▰▱▱▱▱ merge 12m · waits 1127j`，格子是同一個 app 上一班落地火車走過的關卡，重跑的關卡寫成 `merge (try 2)`（中文介面是 `merge（第 2 次）`）。編組中火車裡的車廂顯示發車規則，結束的車廂顯示版本號或原因的第一行，在結束後再留 30 分鐘。

`/boss cars` 印出同樣的列和時間。GUI 裡主代理的單位卡顯示同樣的車廂，附 `See this train ›`（看這班火車），點了開調車場並捲到那班火車。session 用 `call_tower`（`why: "shared"`）送出的車廂單，在 server 持有那節車廂之前顯示為 `📮 sent`（已送出）。送出滿 15 分鐘後，如果仍沒有調度員收車，sb 會提醒空閒的協調者一次（問調度員，或重送車廂單）。協調者忙碌時，sb 會繼續查收件紀錄，不把提醒排進訊息佇列。這份記憶是 pi 行程自己的，`/reload` 會保留，也不寫任何檔案。

##### 指令

`cli.mjs train gate|check|status|clear|end|notices|archive|waits`。`status` 顯示現場資料夾裡的每列火車、它的步驟、等待、鎖和車廂（`--train CODE` 顯示一列火車，已結束的也可以；`--state live,stale,ended,unreadable` 只留下處於這些狀態的列，文字和 `--json` 都一樣，`ended` 還會加上封存區裡最新結束的火車，總共最多 64 列；被 `train end` 結束的火車會顯示它的結果、commit、原因和證據；`--watch [--every <seconds>]` 預設 60、至少 10、至多 2147483（計時器能等的最長時間），每隔這段時間再看一次，直到被停止，每看一次印一行 JSONL，不論有沒有變化：`{"progress":{"message":…}}`，第一次以及火車或鎖有變化的那幾次再加上 `--json` 的狀態，所以開在它上面的 `MonitorCreate` 每看一次就續期一次，而不是只在有變化時，因為監控一看到 `progress` 行就重算閒置逾時；某次查看失敗時，也印一行說明，監看照樣繼續；它等 stdout 收下一行之後才看下一次，stdout 關閉或出錯時以結束碼 1 結束）；`clear` 釋放 session 已經消失的火車仍然持有的東西（在讀取目標的版本之後），也釋放開了卻從未寫出看板的火車所持有的東西（它的 app 的合併道與部署目標），條件是它沒有步驟在跑、沒有 Herdr pane 帶著它的 session，且它的開啟紀錄與資料夾 10 分鐘內都沒有變動；釋放寫進它資料夾的 `clears.json`，不替它寫看板；`end` 結束一列不會再有 land 步驟來結束的過時火車，因為它的車廂都離開了，或它的 session 在合併之後死掉：`--outcome landed --commit <sha>` 或 `--outcome none`，加上 `--reason` 和 `--evidence`，對存活、已結束或讀不到的火車會像 `clear` 一樣拒絕，對仍持有部署目標的火車也是（先讀目標跑的版本，再 `clear --target`；車道隨結束一起釋放）；結束寫進 `board.json` 旁的 `end.json`，`board.json` 的 schema 維持舊版讀得懂的樣子，從此火車讀成已結束，不持有任何東西，監看也不再回報它（回來的 session 會重寫它的看板，比結束還新，結束就被忽略）；自 0.136.0 起，`landed` 的結束會在 `cars` 裡列出整合員為這列火車收下、還沒結束的每節車廂與它的協調者（取自磁碟上的 journal），但不設定任何一節：由整合員逐一用 `train_car landed` 設定；`notices` 從磁碟上的 journal 列出每個車廂的狀態（`--project`、`--pending`、`--json`；`--train CODE` 從封存區讀取已結束火車的狀態）；`archive` 印出封存區有幾列已結束的火車，並用 `--off` 和 `--on` 切換（見[已結束的火車](#已結束的火車)）；`waits` 依主 agent 列出 sb 現在會怎麼處理正在等車廂或火車的待辦，不寫入任何東西。

##### 檔案

帳本（帶有 `index` 的 `trains/<project>/<app>.json`，以及每列火車一個檔案）仍然是模型的。trainboard（`<state>/trainboard/<project>/<code>/board.json` 和 `yard.json`）由擴充衍生；在 Linux 上，寫入者的[出生值](#registering-a-worker)另存在它們旁邊的 `writer.json` 和 `yard-writer.json`，因為舊版會拒收帶有未知欄位的 board；`<state>/trainboard/<project>/cars/` 是伺服器對車廂狀態和通知的 journal，由伺服器寫入，只在重新啟動後為了顯示才讀；伺服器自己的車廂簿副本是它資料夾裡的 `carbook/book.json`，journal 從不讀回車廂簿。車廂的驗收標籤是由程式依它檢查的證據所陳述的（完整證據檔案的種類，或 app 沒有要求時為無要求），而證據無法檢查時，標籤說它是未知的；模型在那裡寫的任何字都不顯示。

<details>
<summary>細節</summary>

一輪移除的車廂連同它們的 head 留在看板上，車場才能顯示協調者是否已收到通知。
sb server 在啟動時及之後每 24 小時檢查自己的資料目錄。
讀不到 Herdr 或 pi-intercom 時，伺服器會記下略過的原因，不動資料。

| 資料 | 伺服器何時移除 |
|---|---|
| `roles/` | 超過 14 天，且找不到對應的 pane、仍在線的 session、最近更新的 session 檔或仍需要交接標記的接任者。尚未結束的火車保留紀錄，以便恢復。清理要等 Herdr 的還原期間結束，且第二次檢查須與第一次至少相隔一小時，確認 pane 與 session 仍不在。 |
| `trainboard/`、`trainarchive/` 和 `trains/` | 合併火車功能開啟時，火車結束滿 30 天才清理。執行中或尚未結束的火車不動，只做過 `train clear` 的也不動。保留整合員的索引、索引仍引用的火車檔，以及其他保留的看板或車場仍在用的車廂檔。沒有任何現場火車或車場載著的車廂檔，在車廂最後一次改變狀態滿 30 天後移除，除非某個 server 的車廂帳還列著它。 |
| `tower/<workspace>/` | 第一次成功查詢、卻沒找到工作區後滿 14 天。再看到工作區就重新計時。佇列還有檔案，或有隔離存檔，就保留資料夾。 |
| `revive/` | 帳本超過 7 天未更新，且沒有角色紀錄或復活鎖。 |

`cli.mjs prune --dry-run` 只列出各類數量，包含原本會第一次記下缺席日期的工作區，不在資料目錄寫入或刪除任何檔案。
主塔台歷史、Link 狀態和行程追蹤資料仍照各自的規則保留。

每天本機時間約 06:30，或者電腦喚醒後的第一次檢查，主伺服器會向值守的主塔台送出當天唯一一則 `ledger_sweep` 通知。
在資料目錄的 `config.json` 把 `ledger.janitor` 設為執行檔路徑（例如 `~/.local/bin/ledger-janitor`）；沒設定時，伺服器會在 log 記下略過，仍會定期清理自己的資料。
主塔台透過掃描工具執行伺服器清理，再用 `--apply --json` 執行指定程式，不經過 shell。
主塔台只比對已有塔台在線的工作區：若項目的路徑對應到其中一個工作區的 Git checkout，就轉給該塔台；找不到或對應到多個，就列在主塔台工作看板。這次清理不會開新塔台，也不問老闆。

</details>

##### 已結束的火車

火車一結清就離開現場資料夾：火車已結束，每節車廂都已退回、卸下或落地，每則通知都已送達或放棄，每項待辦也都處理好了（[寄件者的待辦](#寄件者的待辦)）。session 不在時，它的待辦不會拖住火車。
主要 server 每分鐘查看一次。結束一小時後，火車無論如何都會離開，log 會寫明還有什麼沒結清（`train-archive-missing`）。
只有這些情況會留得更久：它的 session 還在跑；有進行中的火車疊在它上面，或可能疊在上面（專案裡有看板或疊車紀錄讀不到）；它自己的檔案讀不到；另一個行程正在處理封存區（`train archive --off`，或同一個狀態資料夾上的第二個 server）；或較晚才有 `train_car` 時，再留 10 分鐘。log 會寫明是哪一種（`train-archive-held`）。

封存區是 `<state>/trainarchive/<project>/`：每列火車一個 `<code>.json`，包含看板、步驟、閘門、疊車紀錄、結束紀錄、發車設定、車廂、通知，以及開啟者帳本裡的那一列；`index.jsonl` 則每列火車一行。
列出火車時不讀封存區。查一列火車直接用代號；依車廂或工單查詢則讀索引。
瀏覽器檢視要列出的最新幾列已結束火車，保存在 server 的記憶體裡。
整合員設定已離開火車的車廂時，server 會先把火車放回現場資料夾，讓落地檢查和原本一樣；10 分鐘後火車再次離開。

要退回還沒有封存區的版本，請先執行 `cli.mjs train archive --off`。
它讓使用這個狀態資料夾的所有 server 停止封存，並把每列火車照原樣放回；`--on` 會重新開始封存。
30 秒後仍有 server 在搬移火車時，指令不放回任何東西，指出是哪個行程，並以結束碼 1 結束；請再執行一次。

##### 閒置的 Git 工作樹

`cli.mjs worktrees prune` 列出 `~/.herdr/worktrees/<repo>/<name>` 下可清理的連結工作樹：不能有已暫存或未暫存的修改，也不能有未追蹤的檔案，但 Git 忽略且可重新產生的建置檔案除外。
忽略的路徑必須位於名稱為 `node_modules`、`dist`、`build`、`out`、`.next`、`.nuxt`、`.svelte-kit`、`.turbo`、`.cache`、`coverage`、`target`、`__pycache__`、`.pytest_cache`、`.mypy_cache`、`.ruff_cache`、`.venv`、`venv`、`bin`、`obj`、`.gradle`、`.parcel-cache`、`playwright-report` 或 `test-results` 的目錄內；目錄深度不限。
忽略的路徑中若藏有另一個 Git 儲存庫，即使位於建置目錄內也會保留整棵工作樹；報告最多列出五條阻止清理的忽略路徑。
分支必須已合併到 `origin/HEAD`（沒有時依序查看本機的 `main`、`master`），或是分支設定的上游在本機已沒有對應的 ref；檢查不會從遠端抓取資料。
HEAD 指向的提交、工作樹的索引與 HEAD 檔案，以及上述目錄以外被 Git 忽略的項目，都必須至少 48 小時沒變動，且不能有 Herdr pane 或在線的 sb session 以這棵工作樹或其子目錄為工作目錄。
報告會說明略過的原因，包括工作樹內有已初始化的子模組；加上 `--json` 可取得方便程式讀取的格式。
只有加上 `--apply` 才會先執行 `git worktree remove`，成功後再用 `git branch -d` 刪除分支；任一步遭 Git 拒絕，sb 都只回報失敗，不強制刪除。
主伺服器每 15 分鐘檢查一次本機時間；自 06:30 起，若當天還沒有報告，就寫入 `<state>/worktrees/YYYY-MM-DD.json`。電腦喚醒後同樣會補寫，報告保留 14 天；`config.json` 裡的 `worktrees.prune` 預設為 `report`，也可明確設為 `apply` 或 `off`。

##### agent 自己清理建置資料夾

agent 可以用 `cli.mjs tidy [--look] PATH…` 刪掉下次建置會重新產生的資料夾，不必問老闆。指令會逐一路徑回報：`deleted` 表示已刪除，`kept` 則附上保留的原因。
只有以下條件全都符合才會刪除：名稱是建置工具或套件管理器會用的（`src/buildnames.ts`），或裡面有 Cargo 寫的快取標記（`CACHEDIR.TAG`）；Git 忽略它，裡面也沒有 Git 追蹤的檔案；它位於這個工作階段或子代理啟動時所在的連結工作樹、這個工作階段自己建立的連結工作樹，或 pi 的 agent 目錄下 `scratch` 裡供它們啟動的資料夾。不能有其他仍在執行的工作階段在該工作樹或暫存資料夾裡工作，也不能有程序在目標資料夾裡工作、開著裡面的檔案，或在命令列寫到它（呼叫這道指令而只在參數裡列出它的不算）。其他工作樹、其他暫存資料夾、`~/.local/share`、`/tmp` 和仍在執行的工作階段所在的 checkout，都不能有指向它的連結。
sb 判定工作樹是這個工作階段自己建立的，要看它的工作階段檔案有沒有一筆成功執行的 `bash` 呼叫，透過 `git worktree add` 建立工作樹，且該工作樹的 `.git` 是呼叫期間建立的，沒有任何工作階段檔案記載自己是在那裡啟動的。指令必須寫出從根目錄、`~` 或 `$HOME` 起算的完整路徑，直接接在 `git worktree add` 後面，或交給一個單獨使用的變數（`W=~/w/a; git worktree add $W`）。用變數拼出的路徑（`$W/a`）不算，從上游工作階段分岔後繼承的呼叫也不算。其他工作階段若只用 `cd` 或 `git -C` 到那裡工作，sb 看不到它；若有程序在用建置資料夾，資料夾仍會保留，否則那個工作階段可能得重跑建置或安裝。
`build`、`dist`、`target`、`coverage`、`bin` 和 `obj` 也有人用來放原始碼或腳本。這類資料夾若在 Git 儲存庫外、在 Git 整個忽略的資料夾裡，或只靠沒指名的規則（`*`）忽略，就會保留，除非裡面有 Cargo 的標記。
資料夾裡有 Git 儲存庫、另一個磁碟，或指向工作樹外的連結，也會保留。主要 checkout 不算任何工作階段專用；讀不到的資料也不能當作沒問題，例如 Windows 上的程序。有提交紀錄但 Git 索引是空的，也不刪。
sb 先把資料夾移到旁邊 Git 會忽略的 `.sb-tidy-<name>-<pid>-<n>`，再檢查一次工作階段和程序，確認後才刪除。第二次檢查沒過就移回原位。
如果呼叫在中途被打斷，下次對原路徑呼叫時，sb 會指出留下了什麼。這種搬移用的資料夾若已經空了，下次在同一工作樹呼叫時會移除；`worktrees prune` 也把它算作建置產物。
兩個路徑若一個在另一個裡面，sb 只判斷外層，內層跟著一起刪除或保留。
搜尋連結最花時間，所以 sb 只在搬移前查一次。一台忙碌的電腦上，有些檔案放在硬碟，上百個工作樹加上塞滿的 `/tmp`，共 36.5 萬個資料夾，查了 35 到 85 秒，也可能花上幾分鐘。不要把呼叫的逾時設得太短。搜尋途中才建立的連結可能漏掉，這時就得重新建置或安裝。
每次刪除都會在 `<state>/tidy.jsonl` 記一行，包含時間、工作階段、路徑和大小；`--look` 不會改動任何東西。
指令防護（cc-safety-net）擋下 agent 用 `rm -rf` 刪除這類資料夾時，sb 會在拒絕訊息附上這道指令（`src/tidyhint.ts`）。它只會帶入絕對路徑，其他路徑會請 agent 補填，因為拒絕訊息看不到 `rm` 之前的 `cd`。指令防護本身沒有改變。

##### 它顯示在哪裡

火車的 pane 帶有 `sb_role=train` 和 `sb_train=<project>/<code>`，所以網、側邊欄和工作看板顯示的是火車，不是聊天者；Herdr 的側邊欄依序排列塔台的子 agent、整合員，然後依代碼排列火車（[側邊欄的網檢視](#側邊欄網檢視)）。頁面（規格 §11.2）：每個專案一個車場，從基地標頭的標籤開啟，有成形中的火車和它們的車廂、每個車廂的驗收標籤和出發條件、每列火車一列（代碼、車廂、輪次、依類型排成藥丸狀的步驟、用文字說明的等待、它需要的負載、每個車廂的通知，取自伺服器自己的紀錄，對於伺服器自啟動以來沒看過的車廂，則取自磁碟上的 journal 並如此標示），以及火車的火車頭卡片；禪的長條只多出火車數和等待數。

#### 把專案遷移到 0.65.0

1. 先安裝宣告合併火車契約的 skill（pi-anchorloop 3.15.0 或更新的版本）。
2. 在 `apps.json` 裡，從每個 app 的 `integration.stages` 移除 `uat`（仍列著它的 app 是設定錯誤：塔台不為它開火車，整合員的 `train` todo 被拒絕，而且什麼都不出發）。為要求驗收的 app 加上 `integration.accept`，如果 3 不合適，再加上 `integration.maxTrains`。
3. 在專案 skill 裡，把 `## UAT` 改名為 `## Acceptance`：它現在告訴協調者怎麼在它的分支上驗收。替 `## Load` 給一個數字，把 `## Full gates` 逐項列出，並用一行是 pipeline 結論或目標版本的文字，結束 `## Post-merge` 和 `## Deploy verify`。
4. 協調者送出 `departs:` 和 `accept:` 行；有 `uat:` 而沒有 `accept:` 的車廂單會被退回。
5. 帳本裡已有、但沒有 trainboard 的火車屬於歷史紀錄：整合員不再接手，之後的出發會開啟火車 session。帳本不會被重寫。0.64.0 的塔台轉發、而仍停在整合員佇列裡的車廂，無法被接收或退回（伺服器沒看到它的轉發）：它的協調者重新送出車廂單，整合員則說出指名該車廂的 `blocked`，讓塔台去要它。

## 塔台儀表板

有 TUI 的塔台 session 會在編輯器上方顯示一個監控小工具。它是唯讀的：不取得焦點、不跳出提示，而且只在 session 持有塔台角色時才顯示（讓出角色的塔台、無頭塔台和主 agent 都不會顯示）。它的第一行說明這個 pane 是什麼，也就是主 agent 彼此用 `call_tower` 聯絡的頻道；GUI 伺服器有回應時，還會給出 straw net GUI 的連結（否則要用 `/boss gui` 開啟）。

```text
╭─ ? 󰐻 Alpha ─────────────────────────────────────────────────────────────╮
│ Control tower: main agents talk here (call_tower).                       │
│ GUI  http://127.0.0.1:52662/<token>/                                     │
│                                                                          │
│ this net                                                                 │
│ ├─ tab api-main                                                          │
│ │  ├─ ○  api-main            main                                       │
│ │  │  └─ ⠸ [sub] psb-sleeper  subagent  bash                             │
│ │  └─ ○  docs-chatter        chatter                                    │
│ └─ tab other                                                             │
│    └─ ?  ops-main            main      waiting on a question            │
│ other towers                                                             │
│ ✓ 󰐻 Beta                      tower                                      │
╰──────────────────────────────────────────────────────────────────────────╯
```

<details>
<summary>細節</summary>

- **This net**（本網）的細節：在這個工作區加入的 session，依分頁列出（先是主 agent，再是聊天者），每個都帶著它啟動的子 agent，以及這個工作區的子工作區。沒有加入的 session 不會列出，其他工作區裡的任何東西也不會。
- **Other towers**（其他塔台）：有主塔台時先列主塔台（`head tower`，附狀態），接著每個有存活塔台的工作區各一行（工作區與狀態）。沒有任何工作區塔台帶有主塔台標籤。
- 每一列都帶有 Herdr 側邊欄顯示的角色標記（見[側邊欄的網檢視](#側邊欄網檢視)），但不含專案統籌的星形，使用寬度為一欄的 Nerd Font 字符：塔台和標題用無線電塔（U+F043B），有種類的主 agent 或被派出的子 agent 用它種類的字符（見下方的 `sb_mark`），不知道種類的主 agent 用 Font Awesome 的星形（U+F005），聊天者用人形（U+F007），沒有種類的子 agent 用 `[sub]`。分頁和子工作區沒有標記。它們的顏色是 pi 佈景主題的角色，所以會跟著目前的佈景主題變：塔台是 `warning`，主 agent 種類的字符（和星形）是 `accent`，人形是 `success`，全部粗體，子 agent 種類的字符和 `[sub]` 是 `dim`。種類欄仍是角色的字詞。
- 每種狀態一個字符、一個佈景主題顏色：執行中是強調色的旋轉符號，等待問題回覆是 `?`（warning），指揮中是粗體標題色的 `◈`（閒置的 session，但它的子 agent 正在工作或等待），閒置是暗色的 `○`，完成是 `✓`（success），失敗是 `✗`（error）。顏色來自目前的 pi 佈景主題。標題上的標記顯示這個網裡最緊急的狀態。
- 旋轉符號以每秒 1 格運轉，而且只在有東西正在工作、且塔台的分頁在畫面上時才轉（也就是 Herdr 焦點工作區的作用中分頁）：每一格都會重繪塔台的整個 TUI，在每秒 8 格時，只要網裡有東西在工作，每個閒置的塔台都會吃掉 5–13% 的 CPU。資料在 Herdr 回報變動時重新讀取：儀表板訂閱 Herdr 的 `pane.*`（建立、關閉、更新、移動、結束、偵測到 agent）、`tab.*`（建立、關閉、改名、移動、取得焦點）和 `workspace.*`（建立、更新、中繼資料更新、改名、移動、重新排序、關閉、取得焦點）事件，一連串事件合併成第一個事件之後 0.5 秒的一次讀取。

  pi-intercom 的上線、加入或離開事件會立刻重新讀取。任兩次讀取的間隔不會短於 0.5 秒，在間隔內或讀取進行中收到的請求，會在讀取結束後再讀，而不是被丟掉。每 30 秒一次輪詢是保底：它補抓漏掉的事件，以及沒有事件會告知的資料（子 agent 的活動檔，裡面記著它正在執行的工具）；事件串流重新連線時，也會在同樣的 0.5 秒後重新讀取，所以漏掉事件造成的畫面錯誤不會超過這段時間。關閉或失去塔台角色時，會移除小工具、訂閱和所有計時器。

資料的來源：pi-intercom 的 `listSessions()`（狀態 `idle`、`thinking`、`tool:<name>`，以及每個 session 的 Herdr 位置）、Herdr 的 pane 清單（`sb_role` token、Herdr 的 agent 狀態，其中 `blocked` 表示等待問題回覆，以及 pi session 檔）和工作區清單（工作區狀態、`tower` token、linked-worktree 欄位），這些由一次 `session.snapshot` 請求一併回答（snapshot 的 panes 與 workspaces 就是 `herdr pane list` 與 `herdr workspace list` 印出的內容）。子 agent 透過 pi-herdr-agents 自己的目錄配置連到它的父層：父層的 session 檔指出它的 artifacts 目錄，那裡的 `subagent-activity/<child id>.json` 記錄每個子層的活動，子層的 pane session 檔則包含子層 id。

所以子 agent 不論在哪裡執行，都歸在啟動它的 session 底下，而且絕不算作它所在的工作區或分頁的網成員。每個子層的 pane 是掃過一遍 pane 找到的（它們的 session 檔名以子層 id 建立索引），這兩個目錄只在時間戳改變時才重新列出（最近兩秒內有變動的目錄一律重新列出），啟動腳本只在內容改變時才重新讀取。

</details>

### Herdr 如何被讀取

各種清單（`pane list`、`workspace list`、`tab list --workspace`）是對 Herdr socket 的請求（`pane.list`、`workspace.list`、`tab.list`），不是另外啟動的 `herdr` 指令；回覆與 CLI 的相同，所以每個讀取者都一樣。每一個寫入（`report-metadata`、`tab create`、`agent start`、關閉等）仍然執行 CLI。清單失敗時，會以 Herdr 自己的錯誤拒絕，不會退回 CLI。只讀取的請求（各種清單、`pane.current`、`pane.get`、`pane.read`、`pane.process_info`、`pane.layout`、`session.snapshot`）逾時或連線在回答前關閉時，會在 250 ms 後再問一次；會改變東西的請求只送一次。儀表板和瀏覽器檢視從同一個 `session.snapshot` 一併讀取 panes 與 workspaces。瀏覽器檢視的輪詢（有頁面在監聽時每 2 秒一次）仍然是輪詢：它的網還包含只有 session 檔和 intercom 才知道的內容（單位在等什麼、它的佇列、它的對話框），這些沒有任何 Herdr 事件會告知。

## 子代理宿主

**試用 core（預設關閉）。** `/boss core on` 和 `/boss core off` 選擇目前專案新主代理的宿主，也適用於從該專案 linked worktree 交接時新開的主代理，以及 `ship` 在那裡開的分頁。
`core.newAgents` 設定預設宿主（`"herdr"` 或 `"core"`）；`core.exceptProjects` 列出改用另一個宿主的專案主 checkout 路徑。
`/boss core on all` 和 `/boss core off all` 會設定預設值，並清除例外。
在 core 開新主代理時，sb 會先保留一個 id，再用一次 `open` 把程式、工作區和 token 送給 `sbcore`。
主代理的 worker 在同一組、同一個分頁執行啟動指令稿，使用 `on_loss: "tell"`；core 不會重新啟動 worker。
列車、塔台、塔台 run 和常駐窗格仍留在 Herdr。
只有開新主代理時，且確認 sb 尚未送出請求，才可改用 Herdr。
主代理停放或救回後仍使用同一個宿主。
主代理當掉時，core 會用它的接續指令還原；core 不再重試時，`boss_revive_main` 會要求就地 `restore`。
自動重啟後，塔台會收到一次通知；若主代理在一輪對話中途被打斷，取回角色後會收到一次提醒。
如果是塔台要求還原，成功送達的交接訊息會取代那則提醒。
如果交接訊息送不出去，主代理仍會收到自己的提醒。
第一則訊息前就停下來的主代理，沒有對話可接續。

標有 `sb_view` 的 Herdr 分頁執行 `sbcore attach`，不參與通訊網。
core 裡的主代理不會讓 Herdr 工作區保持開啟，而 Herdr 會在最後一個窗格關閉時關掉工作區。因此，停放與塔台閒置關閉時，只算 Herdr 自己的窗格。在主代理、手動關閉的塔台或已死代理的窗格退場而使工作區失去最後一個窗格前，如果 core 還有主代理在該工作區執行，sb 就會開啟它的檢視分頁（`src/sbcore/view.ts`、`holdsOpen`、`keepWorkspace`）。
core 的紀錄會保留檢視用的終端機 id，因此定期巡查或有人要求顯示檢視時，可以補回遺失的標記，不會把重用的窗格 id 認成原本的檢視。
關閉分頁不會結束主代理；關閉後只有 `/boss core show` 能叫回檢視。
`/boss core` 顯示宿主設定、版本、數量和連入指令；`/boss core install` 會先詢問，再執行設定好的執行檔。
`/boss core off` 不會動到現有代理。

`/boss core move [id]` 把執行中的主代理在 Herdr 與 core 之間搬移，不改專案設定。
sb server 會檢查主代理自己的編輯器、佇列、尚未回答的問題、子代理、monitor 和迴圈，包括重新載入後仍在的項目。
sb server 在持有對話的救回鎖時，向 broker 和兩邊的宿主核對檔案與行程，再把 `moving` 寫進角色紀錄。
sb server 對 Herdr 的 pi 送 SIGTERM，或對 core 送 `end`，然後等行程和 broker 的登錄消失，且舊窗格不再占用該檔案。
第一次 15 秒的檢查若無法確認已關閉，server 就保留 `moving`，稍後再查。
server 先記下新的窗格，再以原檔啟動 pi，並確認同一段對話以主代理身分加入。
搬移成功不算救回。
只會關閉未分割分頁中只剩一個 shell 的舊 Herdr 終端機。

重啟後，server 會先確認是否還有待完成的啟動，再試著回到原宿主啟動。
無法確認啟動結果時，不能再開第二份。
4 分鐘後 server 不再啟動新的副本；5 分鐘後恢復平常的死亡檢查。
server 會記下每次嘗試；搬移結束時若仍無法確認主代理已加入，就在工作區塔台的佇列放一則通知。
搬到 Herdr 後，若斷電使 `end` 失效，`core-notices/` 裡的憑據會指出必須再次結束哪筆 core 紀錄。
反過來，Herdr 還原的 pi 若從自己的角色紀錄確認，core 的完整清單上有同一段對話的副本正在執行，就會在加入前退出。
core 還不能回應或仍在還原該筆紀錄時，該 pi 最多等一分鐘才加入。
工作區在 sb server 上沒有塔台，就會拒絕搬移，因為搬移失敗時沒有人會收到通知。

每個子代理啟動時都會設定建置和測試的執行緒上限，Windows 也一樣；主代理與塔台不設定。在 14 核心、48 GiB 記憶體的電腦上，每項工作預設用 4 條執行緒。專案可以讀取 `SB_JOB_THREADS`，也可以自行設定工具的環境變數；啟動腳本會保留既有值。將 `capacity.jobThreads` 設為 0，就不會匯出這些變數。

pi-straw-boss 自己當子代理的宿主，跑在 Maestro 引擎上（`@weihung1017/maestro`，從 npm 安裝 0.2.0 版），用簡單模式：每個子代理一件任務，開在 Herdr 的分割窗格，結果以一則訊息送回來。一般的 `pi install npm:pi-straw-boss` 就會裝好它；派工只需要 Herdr。`worker` 在 macOS 與 Linux 上以 nice 10 啟動（啟動腳本在 pi 開始前先 renice 自己，所以工作者跑的東西都繼承它）：資源吃緊時，sb server、broker、塔台和你正在打字的 session 會先被服務。`config.json` 的 `capacity.workerNice` 設定它（0 到 19；0 表示關閉）；Windows、其他代理，以及 renice 失敗時，維持一般優先權。

- **工具。** `subagent`（`name`、`task`、`agent`、`model`：精確 id、備援清單或 `task:<category>`、`thinking`、`cwd`、`item`、`solutionSpace`、`systemPrompt`、`skills`、`tools`、`fork`、`interactive`）、`subagent_cancel`、`subagent_resume`、`subagents_list` 與 `/subagent`；子代理有 `caller_ping`，不會自己結束的子代理還有 `subagent_done`。名稱和參數都沿用 pi-herdr-agents，所以 prompt 和 skill 不必改。不註冊的有：常駐專員（`subagent_send`、`subagent_stop`）、`subagent_interrupt`、受管 worktree（`worktree_list`、`worktree_remove`、`/worktree`）、任務模型寫入器（`subagents_write_task_models`、`/subagents-init`）、Herdr Core 與 Herdr 側欄外掛。帶了 `persistent`、`notify`、`worktree` 或 `accept` 的呼叫，或指名一個定義成常駐的角色，會被拒絕，並說明改用什麼做法。
- **補充指示給執行中的子代理。** 對 agy 子代理，`subagent_steer` 會把訊息輸入它的 Herdr 窗格。`delivered` 只表示已輸入，不表示 agy 已讀。若 agy 正等人回答自己的提示，或無法判斷窗格狀態，工具不會輸入任何文字。用 `intercom` 對 agy 子代理執行 send 或 ask 時，呼叫會被攔下，並提示改用 `subagent_steer`。Codex 子代理不收訊息：`subagent_steer` 和 intercom 都會拒絕傳送；要補充指示，先取消，再帶著訊息恢復執行。傳給 Pi 子代理才需要 pi-intercom 0.19.0 以上版本；sb server 仍可使用 0.18.1。`subagent_steer({ name, message })` 或 `subagent_steer({ id, message })` 只能傳給這個 session 派出或恢復的子代理。同時有兩個同名子代理時，用完整的 run id 指定。忙碌的子代理會在下一步讀到訊息，閒置的則開始新回合。子代理的 pi 收到指示後，會透過 pi-intercom 回報並記入活動紀錄。這份回執能證明指示已進入子代理的 pi，前提是信任同一作業系統帳號下的程序：這些程序本來就能寫入 session 檔案，也能在子代理的窗格輸入文字。十秒內沒有確認就回傳 `unconfirmed`，不要逕自重送。如果訊息已失效或子代理已結束，拒絕訊息會附上 `subagent_resume` 的參數。火車也能補充指示給自己的子代理，包括它派出的審查員。聊天者、塔台、盟友執行及遠端回合不能使用這項工具。
- **誰可以派工。** 任何 pi session：main、chatter、train，或從沒加入網的 session，有沒有 todo 都可以。沒帶 `item` 就派出去的 worker（臨時的 scout、計畫外的檢查）是一般的 worker：沒有任何地方會對它發出警告，它的顯示也和綁了 todo 的一樣。
- **派工前檢查。** 帶 `item` 的 `subagent` 或 `boss_pair` 呼叫，會先看那一個 todo（[規格](specs/2026-11-28-todo-preflight.md)；老闆 2026-11-28），讀取派工者分支上從 `todo/v1` 快照和後續 `todo/delta-v1` 變更還原的完整清單。那個 todo 所等待的 `blockedBy` 有循環時，呼叫被拒絕並寫出循環的路徑，因為那個 todo 永遠不會就緒。沒有 anchor、anchor 沒有指出可以執行的檢查（沒有指令，也沒有看得到的具體結果，例如 `tests pass`）、blocker 已刪除或不存在，以及 item 指不到清單裡的 todo 或指到已刪除的 todo，都只在呼叫結果上加一行警告。別的 session 的 `<session8>#<id>` 由那個 session 自己檢查。帶有 `check` 的 todo 不受這些 anchor 警告：帶 `item` 的 `subagent` 或 `subagent_resume` 改在開任何窗格、佔任何容量名額之前，於子代理的目錄向 pi-todo-ledger 詢問（`todo:check`，同步的回覆欄位），檢查裡的指令子代理的 repository 沒有時，呼叫被拒絕並轉述 ledger 的原話（ledger 2026-12-10 todo-anchor 規格的老闆決定 6）；沒有 check 或只有 verdict 的 todo 一律照常派工，沒有 ledger 回答時派工照樣進行並附上警告。在 5,000 列、每個 todo 最多 12 個 blocker 的清單上，每次派工的 CPU 時間中位數不超過 5 毫秒；最慢的幾次會更久（每一列都未完成時，p95 接近 20 毫秒）。
- **誰負責哪項檢查。** 呼叫 `subagent` 或 `subagent_resume` 時帶上 `item`，子代理的第一則訊息會以唯讀的上層項目開頭：待辦的主旨、pi-todo-ledger 提供的檢查說明、連結 `parent: {session, item}`，以及一行說明子代理自己的待辦只能細分這一項；它的環境同時得到 `PI_SUBAGENT_PARENT_ITEM`（待辦的 uid）與 `PI_SUBAGENT_PARENT_SESSION`（上層的 session 檔），兩個都給或都不給，子代理的 ledger 據此寫下 `parent`（`src/host/parentlink.ts`）。沒有 ledger 回答時，改在任務後面附上該項待辦的 `anchor`（舊版待辦用 `metadata.anchor`）。凡是 `blockedBy` 列有這項待辦的，檢查都由派工者負責。訊息會列出這些待辦的名稱和檢查內容；列不下時會註明還有幾項。沒帶 item 時，訊息就維持原樣。
- **還要驗哪些項目。** 派工者清單裡的待辦若已綁定分支且尚未結案，sb 每次派工或接續時都會向 pi-todo-ledger 查詢指令的最新驗證狀態（呼叫 `todo:phase`，帶上 `fresh: true`，並把子代理工作目錄的絕對路徑填入 `renderCwd`）。
  只有待辦與工作目錄相符，而且工作目錄乾淨時，才會用 ledger 回覆的 `rendered` 取代 `todo:check` 原本的說明。
  只要工作目錄仍然乾淨，提交也沒變，就不必重跑標有 `green on head` 的指令。若要求先看到測試失敗或另做獨立審查，這些要求仍然有效。
  一秒內沒收到有效的說明時，就算 ledger 沒列出任何缺項，sb 也會保留原本的檢查。
  子代理只能替派工時指定的待辦提供由 ledger 記錄的執行；結案和留在派工者手上的後續檢查，仍由派工者負責。
- **已在執行的重型檢查。** 在 `settings.json` 把 pi-todo-ledger 放在 sb 前面，才能讓 ledger 在 sb 改寫前讀到原指令。
  `bash` 或 `MonitorCreate` 的重型呼叫若符合 ledger 的認列條件，sb 會先登記檢查再等名額，登記只在本機有效（`todo:attempt`）。
  要拒絕重複執行，工作目錄、最新提交和正規化後的指令都須相同，且已登記的呼叫須能替所有相關待辦提供證據：它要由同一工作階段執行，或由呼叫者為這些待辦派出的子代理執行。
  無關的工作階段、不同的工作目錄或提交、重新導向輸入的指令、列車閘門，以及以老闆或塔台身分跳過排隊的呼叫，都不共用這項登記。
  `sb: not run` 表示沒有執行也沒有通過；等通知點名的呼叫結束，再讀 ledger 並補跑仍缺的檢查。
  若相符的舊登記還在移除，sb 會要求重試，不給結果；若根本無法登記檢查，仍照一般重型工作名額規則處理。
  能明確對應到呼叫的監控會持有登記直到監控結束，而非開啟監控的呼叫一返回就釋放；休眠喚醒後的寬限期可保留仍在執行的登記，已結束的行程不會因此保留登記。
- **worker 顯示在哪裡。** 在 pi 裡，透過 `pi.events` 上的 `pi-herdr-agents:run-rows:v1`，事件名稱、內容與認領方式都照 pi-herdr-agents 的定義：pi-todo-ledger 把 run 畫在它的 todo 底下，沒有 todo 的畫在「其他 worker」群組。沒有被任何呈現者認領的列，顯示在編輯器上方的 Subagents 方框，一個 worker 一列：名稱 · 模型 · 狀態 · 時間；派在有 uid 的待辦上的子代理，再加上它在那一項上自己的待辦進度，例如 `child 3/5, armed`，讀自 ledger 的 rollup 檔（`<agent dir>/todo-ledger/rollup/<parent uid>/`，依資料夾時間快取，最多每 2 秒看一次），從不打開子代理的 session；這些都不會經過 Straw Link。worker 顯示在派工的 session 底下，分頁以外的 session 也一樣。另一個 main 呼叫 `subagent_resume` 時，子代理沿用原本的逐字稿，但 Herdr、看板和待辦清單都把這次執行列在接手的 main 底下。結果和停滯通知也送給它。原本 main 的待辦不會跟過來。恢復時可用 `item` 帶入自己待辦清單裡的檢查；只有當自己的清單裡恰有一項未刪除的待辦已經記下該 session 路徑，這次執行才會綁到那一項。
- **todo 的 run 花了多少。** 綁定到 todo 的 run 結束時，pi-todo-ledger（0.10.0）把它的 tokens、費用、實際耗時、執行次數與模型記在那個 todo 上（`metadata.herdr.spend`），加總這個 todo 的所有 run 與每次備援嘗試；session 頁面在 todo 的細節那一行顯示總數，不顯示 session 路徑。Maestro 在每個結束上標明 run id，所以 sb 的 host 會為模型可能沒讀到的結束送出 `subagent:run-end`，ledger 只算一次。這些數字是從子代理的逐字稿估算的，不是帳單（[規格](specs/2026-11-28-todo-preflight.md#b-run-spend-on-the-todo)）。
- **模型。** `<agent dir>/herdr-agents/config.json`（預設 `~/.pi/agent/herdr-agents/config.json`），也就是 pi-herdr-agents 讀的那個檔：`models.default`、`models.agents`、`models.tasks`、`models.tasksThinking`，以及 `status`、`supervision`、`panes`、`spawning` 各段。沒有這個檔時，套件的 `config.json.example` 提供模型以外的設定。手動編輯，然後 `/reload`。
- **續跑時讀不到逐字稿。** `subagent_resume` 啟動子代理後，如果模型服務無法還原 session，或找不到逐字稿裡的訊息，sb 會先看子代理在續跑後寫了什麼。只有在它尚未開始工作時，sb 才會呼叫一次 `subagent`，以相同的名稱、角色、模型、思考層級、工具和工作目錄開新子代理，沿用原本綁定的待辦。新子代理會讀到找得回來的原始任務與最後一份報告，再讀這次的續跑指示。`/boss unpark` 和救援掉隊子代理也依這條規則處理。新子代理啟動時，派工者先收到一行通知，完成後照常收到結果。如果無法沿用原設定，或派工檢查沒有放行，通知會說明原因。取消、一般工作失敗，或續跑後助理已經開始工作，都不會再開子代理。
- **worker 失聯。** worker 的窗格關掉，或它的 pi 在回報前結束時，Maestro 會送出一則失敗結果。在模型讀到之前，Straw Boss 在裡面加一段，寫上 worker 的名稱、它的 session 檔與準備好的那一個 `subagent_resume` 呼叫（它的 `name`、它的 todo `item`、互動式 run 的 `autoExit: false`，以及救援訊息）；救援後 10 分鐘內停了兩次的 run 不給呼叫。其他什麼都不做：下面的孤兒催報、接手、還原與復活是給 pi-herdr-agents 的 run 用的，對 sb 宿主的 run 一律讓開。沒人看著時停下的 run 是[掉隊的子代理](#掉隊的子代理)。
- **pi 丟掉的結果。** Maestro 把 run 的結果或提問當成 steer 交給 pi。父 session 正在跑回合時，它在 pi 的佇列裡等，而 pi 的 TUI 在按 Escape、擴充功能中斷（robot_hand 為放進提示列的指令先停下就是一例）以及按它的取回按鍵時，會清空這個佇列，只把打過的文字還回來。sb 自己的 steer 也走同一個佇列：接手的 run 的結果、落單 run 的提議、復原 run 的接手請求、救回子層的結果、`/boss unpark` 的請求，以及 `boss_watch` 的喚醒。宿主把交給忙碌父 session 的這些訊息都留著，直到 pi 送達為止。沒有中斷而結束的 run 已經清空 pi 的佇列，所以那時還留著的就是被丟掉了：宿主再送一次，由它開始回應它的那一回合。中斷不會開始回合。在 TUI 裡，中斷 3 秒後，留著的訊息不開回合直接寫進逐字稿，老闆的 Escape 和 robot_hand 的停下都算數，下一回合會讀到它；壓縮造成的中斷會留下佇列，而這 3 秒內開始的 run 或切換 session，都讓它繼續留著等之後再處理；中斷的 run 還在收尾時才到的訊息也一樣，因為它還在 pi 的佇列裡。如果那個 run 結束前佇列又被清空一次（再按一次 Escape 或按取回按鍵），這種訊息會等到下一次沒有中斷而結束的 run 才送。TUI 以外（RPC）的中斷會留下佇列，被中斷丟掉的訊息，要等下一次沒有中斷而結束的 run 才再送。每則只送一次，唯一的例外是：壓縮的工作在中斷 3 秒以後才開始（只有某個擴充功能在 settle 時把 pi 卡住那麼久才會發生），這時它會出現兩次。中間 `/reload` 照樣留著，`boss_rotate` 的接班 session 會接過去，`/resume`、fork 或單純的 `/new` 則拿不到它，它留著等自己的 session 回來。留超過 24 小時，或排在最新 50 則之外的訊息，會丟掉並記一行日誌。
- **worker 閒置太久。** 子代理的回合已結束（Maestro 的 `waiting`：Herdr 顯示 `idle` 或 `done`），而且閒置了 `subagentNudge.idleMinutes`（預設 10 分鐘）還沒交回結果時，sb 會請它收尾：每段閒置提醒一次，總共最多 `subagentNudge.max` 次（預設 2），之後在 `Subagent status` 那一行用 sb 的語言告訴父 session 一次，行數上限不會把它擠掉。提醒經由子代理自己的 pi 送進它自己的 session：父 session 在子代理的 session 檔旁的 `<session>.sb-nudge/<run id>/` 寫下請求，子代理入口只在它還在啟動時那個 session 裡才接，而且要子代理閒著、輸入框裡沒有未送出的文字、它自己也沒有還在等的子代理、請求寫下後也沒有開始新的回合，才把它當成一則使用者訊息送出；提醒帶著請求的標記，30 秒內真的進了它的 session，才回覆 `sent`；寫下超過 20 秒的請求它不接。子代理會被告知寫好最終報告再呼叫 `subagent_done`，真的在等呼叫端時改用 `caller_ping` 說明。自動結束的子代理一律不提醒，因為新的一回合會讓它關閉，把沒做完的工作當成完成交回：它會這樣回覆，改由父 session 收到一次通知。一律不提醒：互動式子代理、常駐專家、回合還在跑（包括很長的工具呼叫）或卡在對話框的子代理，以及正在取消的子代理；取消或開始新的回合都會撤回還沒處理的請求。子代理回覆 `busy`、`draft` 或 `stale`，或父 session 寫不進請求時，父 session 會依序等 1、2、4、8 分鐘再試，之後每次等 10 分鐘，直到這段閒置結束。這些嘗試不計入 `subagentNudge.max`。請求一分鐘內沒有得到回應就不再重送，並告訴父 session 一次。`/reload` 或結束 pi 會撤回還沒處理的請求；reload 後次數和通知都會留著，通知要等 pi 把它的訊息收進父 session 才離開佇列。提醒搭著狀態迴圈跑，所以 `status.enabled: false` 也會關掉它，`subagentNudge.idleMinutes: 0` 則只關掉它。設計：[docs/specs/2026-11-28-done-nudge.md](specs/2026-11-28-done-nudge.md)。
- **選擇。** 先看 `PI_STRAW_BOSS_HOST`（`sb` 或 `off`），再看 `<agent dir>/straw-boss/host.json`（`{ "host": "sb" }` 或 `{ "host": "off" }`），再看 `~/.pi/agent/straw-boss/host.json`；都沒有就開啟。
- **只有一個宿主。** pi 載入期間，宿主什麼都不註冊。到了 session 開始時，每個擴充都已註冊完畢，所以它讀 pi 自己的紀錄：`pi.getCommands()` 在任何去重之前列出每個擴充的 `/subagent`，`pi.getAllTools()` 列出勝出的那個 `subagent` 來自哪個擴充，兩者都附上註冊它的擴充的解析後路徑，再由上方最近的 package.json 認出套件。若 pi-herdr-agents 或另一份 pi-straw-boss 已經註冊了，sb 的宿主就退讓：什麼都不註冊，doctor 會說明原因。如果是 pi-herdr-agents，sb 在每個 session 警告一次（沒有介面時寫到 stderr），列出載入路徑和 `pi remove` 指令，並提醒移除後執行 `/reload`。載入順序、pi-herdr-agents 的載入戳記、先前載入留下的 runtime 槽位一律不讀。否則它就載入 Maestro 並註冊工具。
- **打包。** 每次啟動用 `-e` 傳入的子代理入口是 `src/host/child.ts`，這個路徑在每個版本都保持不變。sb server 需要 pi-intercom，一般安裝不會帶它（`pi install npm:pi-intercom`）；沒有它仍可派工，但不能補充指示。操作指南是套件附的 skill `pi-straw-boss-subagents`。

### 停放與恢復

機器負載過大時，老闆用 `/boss park` 暫時停下一個主 agent 的子 agent，之後用 `/boss unpark` 讓它們再跑；`/boss park all` 與 `/boss unpark all` 在這台電腦上每個活著的主 agent 裡做同樣的事。它們是老闆自己輸入的指令：沒有工具會停放。如果只要停放或恢復一個主 agent 的子 agent，就在該主 agent 的 pane 輸入斜線指令。

- **停放。** 主 agent 先寫下停放紀錄，也就是它 session 的 artifacts 資料夾裡、與啟動紀錄並列的 `straw-boss-park.json`，所以紀錄撐得過 `/reload` 與主 agent pi 的重新啟動：每個正在跑的子 agent 的 run id、名稱、session 檔、資料夾（它 session 標頭的 `cwd`）、worktree（該資料夾所在 git checkout 的頂層）、角色、綁定的待辦（`item`：`metadata.herdr` 裡有這個 run id 的待辦），以及時間。接著它透過宿主自己的 `subagent_cancel` 取消每個子 agent，結束它的行程，而 worktree、checkout 與 commit 都留著。常駐的專家不會被停放。老闆會看到停放了幾個、各叫什麼，或是沒有子 agent 在跑、什麼都沒停放。
- **取消的結果。** 被停放的 run 的 `subagent_result` 不寫取消的文字，而是說它被老闆停放，不要把它、也不要把它擋住的待辦回報成失敗或取消，而且它不會開始新的一輪：主 agent 在下一輪才讀到它，平常處理失敗或取消子 agent 的流程不會啟動。
- **恢復。** 主 agent 用一則會開始一輪的訊息，請自己的模型對每個被停放的子 agent 各呼叫一次 `subagent_resume`，帶它的 session 檔、名稱、待辦，以及一段固定的訊息：它被老闆停放以減輕機器負載，現在恢復了；它的 monitor 與 loop 沒有撐過停放，所以重建還需要的那些，再從停下的地方繼續。依 session 檔恢復讓 pi-todo-ledger 把新的 run 綁到同一個待辦，同樣的名稱讓待辦的負責者不變，而恢復會保留 `metadata.boundBranch`。一筆紀錄在它的恢復開始時離開紀錄；恢復失敗會告訴老闆，紀錄留著，下一次 `/boss unpark` 再請一次。取消前就已結束、或已經又在跑的子 agent 會被略過並列出；session 檔不見的子 agent 留在紀錄裡並列出。
- **每個主 agent。** `/boss park all` 詢問 sb server（控制 socket 上的 `park-all`），server 讀取網，再詢問每個主 agent 的 bridge（hub 頻道上的 `park`，與關閉請求到達 session 的方式相同）。每個主 agent 在自己的行程裡、用自己的紀錄停放或恢復自己的子 agent，並在自己的 pane 裡說明。回答逐一列出每個主 agent 的數量、它略過的子 agent 與失敗。bridge 沒有表示會回應停放的主 agent 跑的是較舊的 sb，列為略過；一分鐘內沒有回應的列為失敗。
- **從命令列執行。** 如果 pane 無法輸入，老闆可以從另一個 shell 執行 `cli.mjs park --all` 或 `cli.mjs unpark --all`，也可以指示主 agent 代為執行。兩個指令都會逐一列出各主 agent 的結果，與斜線指令相同；加上 `--json` 可取得 `mains` 陣列。結束碼 0 表示 sb server 詢問的主 agent 都已回覆；哪些子 agent 被略過或處理失敗，要看各自的回覆。結束碼 1 表示有主 agent 未回覆，或 sb server 無法執行請求。指令不會啟動 sb server。

### 掉隊的子代理

sb 宿主的子代理 run 在沒人看著時停下、沒有回報（它的 main 的 pi 重開過、它的窗格被關掉，或 Herdr 重啟後把它帶回來卻沒有子代理功能），就是掉隊的子代理。每次啟動時，main、chatter 或 train 會檢查自己與前任派出的 run，對每個掉隊的子代理只告訴自己的模型一次，附上救回它的那一個呼叫；由模型決定（老闆：「通知 main，由 main 決定救不救」）。Straw Boss 從不自己去救（[規格](specs/2026-12-01-straggler-rescue.md)）。

<details>
<summary>細節</summary>

- **檢查哪些 run。** session 的世系裡的 run：它自己，以及角色紀錄寫著交棒給它的每個前任（`boss_handover` 或 `boss_rotate`），最多往回 8 步；pi 還在跑的前任保留自己的 run。只讀最近 24 小時內有動靜的 run，來源是派工者 artifacts 資料夾裡的啟動紀錄。啟動掃描在每次 `session_start`、Herdr 確定 session 位置後跑一次；之後 15 s 的計時器只再看它留下未決的 run。塔台與子代理什麼都不看。
- **判定表。** `src/straggler.ts` 依呼叫者蒐集的事實為每個 run 分類，第一個成立的列勝出。Maestro 追蹤中的 run、世系的對話紀錄裡已有結束的 run、停放紀錄裡的 run，以及已經告知過的 run，都不處理。常駐專家、不是 public 的 session、從沒開始的 session 會略過；閒置超過 24 小時的 run 算過期。留下 `.exit` 的 run 會送上它的報告（以子代理自己的話編碼），並送出 `subagent:run-end`，讓帳本記下它的花費。自己的腳本還在窗格裡工作的 run 會被盯著，結束時報告送到這裡；繼續做事的[重新開啟的工作者](#重新開啟的工作者)也一樣。隔一分鐘的兩次檢查都看到 pi 不在的 run 就是掉隊的子代理，會提供救援。
- **在派工者以外被叫起來的窗格。** Herdr 在 run 自己的窗格裡重啟的（終端機與 run 被追蹤時記下的不同、只有一個單純的 pi、閒置或完成滿一分鐘），以及 run 自己閒置在提示字元的互動式子代理，會被收養：救援呼叫先重新確認證據，再關掉那個窗格。檔案上的其他 pi（有人打了 `pi --session`）是外來的：只列出它的窗格，絕不關閉（老闆：「只回報，不關它」），等那個 pi 結束後才提供救援。
- **通知。** 每次檢查最多一則引導訊息、最多 12 個 run，每個 run 在每個狀態只說一次；訊息送出前先寫入派工者 artifacts 資料夾裡的 `straw-boss-stragglers.json`，所以 `/reload` 與接班人都不會重複。每個提供救援的 run 有一行 `subagent_resume`，帶 `sessionPath`、`name`、`item`、`autoExit` 與 `message`：Maestro 的 resume 讓它以這個 main 的子代理身分、帶著原本的角色、模型、思考層級、工具與資料夾回來，pi-todo-ledger 把新 run 綁到同一個 todo。訊息說明它的 monitor、loop 與 watch 沒有留下、它啟動的背景程式可能還在跑，以及它上一輪斷在哪裡。老闆在 main 的窗格看到一行，塔台的摘要也記一行。
- **限制。** 派工者的停放紀錄裡還有沒要求恢復的 run 時，救援先等著（先 `/boss unpark`）。一個 session 檔最近兩次救援各在 10 分鐘內又停下時，只列出不給呼叫，一小時內對它的 `subagent_resume` 會被擋下：改用它的任務開新的 run。
- **resume 的防護。** 對一個有活著的窗格在跑的 session 檔做 resume 會被擋下（同一個檔案上兩個 pi 會把它弄壞），除非那個窗格正是通知提供收養的那一個，而且證據還在；模型為其他原因做的 resume 照舊放行。

</details>

### 重新開啟的工作者

電腦重新開機或 Herdr 重新啟動後，Herdr 會依 session 檔重新開啟子 agent 的窗格，工作者通常會自己接著做。它仍然是當初啟動它的主 agent 的工作者（[規格](specs/2026-12-01-straggler-rescue.md) §4a）。

- **它的主 agent** 會先收到一行，說明工作者在哪個窗格繼續做、由 Straw Boss 盯著，之後再收到報告。工作者若在一輪的中途停下，一分鐘後會提供救援呼叫給主 agent。
- **工作者**會收到一則文字，說明它是誰的工作者。它不加入網路，所以沒有主 agent 的角色、主題、看板列、工具和提醒。它的回合結束時，會送出報告並關閉窗格，和其他做完的工作者一樣。在那之前，它會先等自己還在工作的子 agent，以及結束時會叫醒它的監看。互動式工作者會保持開啟；它的主 agent 會收到救援呼叫，並附上它的最後一則訊息。
- **想把它當成主 agent 來對話**，在它的窗格輸入 `/boss`。這會永久生效，原本的主 agent 會收到一次通知，說明不會再有報告，並附上記錄這份工作的 session 檔。在子工作區或火車的分頁裡，任何 session 都不能當主 agent，所以它會說明這一點，並繼續當工作者。

Straw Boss 只憑啟動者自己的紀錄認定工作者：某個尚未結束的 run 的 session 檔和窗格，以及和重新啟動前記下的不同的終端機。沒有這些證據，session 就照一般方式啟動。工作者的標記是 `<session>.sb-worker.json`。

## 孤立的子 agent

> 以下復原機制只適用於已停用的 pi-herdr-agents 宿主。現行工作者的行為見[子代理宿主](#子代理宿主)。

```mermaid
flowchart TD
    c["每 15 秒，每個 session<br/>檢查它啟動的子 agent"] --> s{"有子 agent 被孤立？"}
    s -->|"有"| m["對子 agent 送一則訊息：<br/>送出最終報告後停止"]
    m --> r["報告抵達啟動它的 session"]
    s -->|"沒有"| n["不送任何東西"]
```

本節與接下來三節是給 pi-herdr-agents 的 run 用的：[sb 自己的宿主](#子代理宿主)的 run 一律不會被這些機制催報、接手、還原或復活。sb 的宿主對閒置太久的子代理有自己的提醒。

子 agent 的結果只有在啟動它的 session 自己的行程持有 pi-herdr-agents 的 watcher 與已啟動子層的登記簿（`runningSubagents`，位於行程全域的槽位 `globalThis[Symbol.for("pi-subagents/runtime")]`）時，才會送達那個 session。`/reload`、`/new`、`/resume` 和 `/fork` 會保留它們，結束 pi 會抑制送達，崩潰或重新啟動則會永久丟失：pi-herdr-agents 在完全重新啟動後不會恢復 watcher。完成後仍保持開啟的子 agent（例如互動式的）就此被擱置：它完成後停在自己的 pane 裡，沒有人被告知。

<details>
<summary>細節</summary>

Herdr 中每個本身不是子 agent 的 session，每 15 秒檢查一次這種情況。只要 session 沒有被擱置的子 agent，一次檢查就只讀登記簿和一個目錄；只有未被追蹤、且自身活動顯示在等待的子 agent，才會帶出一次 pi-intercom session 清單，之後每次檢查再有一次 `herdr pane list`（以及在即將詢問它時的一次 `herdr pane process-info`）。符合以下全部條件時，子 agent 會被要求回報：

- **啟動它的 session 不再追蹤它。** 它的 id 不在那個登記簿裡。登記簿讀不到時（pi-herdr-agents 沒有載入，或不再把它存在那裡），無法確定有東西遺失，所以什麼都不送。
- **它的結果不在啟動者的逐字稿裡。** 沒有任何 `subagent_result` 或 `subagent_ping` 訊息指名該子層的 session 檔。
- **它已經完成。** 它的活動檔顯示 `waiting`（它結束了自己的回合），它的 pane 執行 pi 且 Herdr 顯示 `done`（或 `idle`，pane 在有人看過之後會變成這個），而且 pi-intercom 顯示該 pane 中的 session 為 `idle`。仍在工作、等待問題回覆或尚未開始的子層不會被動。
- **連續兩次都這樣判定，** 間隔 15 秒，以免把剛好正要送出的結果當成遺失。
- **它的 pane 執行的就是這個子層本身。** 該 pane 的前景行程（`herdr pane process-info`）包含這個 session 為該次執行寫下的啟動腳本 `artifacts/<session id>/subagent-scripts/<name>-<run id>.sh`。只是重用該次執行 session 檔的 pane，例如另一個 session 接手的執行，或有人在該檔上自己啟動的 pi，都不是這個子層；Herdr 沒有列出其行程的 pane 也不是。

Straw Boss 接著向該 session 送一則 intercom 訊息：啟動者的 session id 與名稱，以及請它透過 intercom 把最終報告送給那個 session 並停止的要求。啟動者會顯示一則通知。每次執行最多送一則訊息，這裡的一次執行指一個子層 id：它的活動檔以此命名，而子層自己的 `/reload` 會重新啟動該檔，所以檔案的建立時間不能說明任何事。這次執行在訊息送出之前就寫入啟動者的 session（一筆帶有 `nudged` 鍵的 `straw-boss` 項目），所以重新啟動不會重複送，送出失敗則顯示為警告，不再重試。

找不到 pane、pane 沒有執行其啟動腳本，或沒有自己的 pi-intercom session 的子層，看過四次後就放棄，直到下一次 session 啟動（reload 也算）。行程已結束的子 agent 無法被詢問；它的結果留在它的 session 檔裡。被接手的執行（`subagent_resume`）有自己的 id，而它的 pane session 檔裡沒有任何東西指名這個 id，所以它永遠找不到，也永遠不會被詢問。

這是子 agent 自己的啟動者做的事，不是塔台：只有啟動者的行程知道它追蹤了什麼，所以塔台絕不會催促其他 session 的子 agent，而自己啟動了子 agent 的子 agent 也不會這樣做（它不執行 Straw Boss）。

</details>

### 救回的主 agent 接回它的子 agent

塔台救回的 main 跑的是同一個 session 檔，所以它的 artifacts 資料夾就是死掉那個 main 自己的：它自己接回死前啟動的子 agent，不必交給別的 session。

<details>
<summary>細節</summary>

在它認領時（窗格的 `sb_revive` 指名它的檔案），以及之後每次啟動時，救回的 main 會看它 `subagent-activity/` 裡每一個 pi-herdr-agents 沒在追蹤、結果也不在它對話紀錄裡的執行，並交給它的模型一則引導訊息（`straw-boss-orphan-result`）：

- **已完成**（子 agent 的 `.exit` 附檔寫 `done` 或 `error`）：子 agent 的最後一則訊息，也就是它的報告，由 Straw Boss 讀出並逐行框起來（每一行加上 `| ` 前綴、控制與不可見字元寫成跳脫形式，最多 16,000 個字元），所以子 agent 的文字不會被當成 Straw Boss 或老闆說的話；
- **求助**（`.exit` 寫 `ping`）：它的問題，用同樣方式框起來，以及回答它所需的 `subagent_resume` 參數；
- **被切斷**（沒有 `.exit`，也沒有窗格在跑它）：列給 `subagent_resume`，附上 session 路徑、名稱、一則後續訊息，以及它的對話紀錄對最後一輪的說法；
- **仍在執行**，在它的窗格裡：持續看著，等它的 `.exit` 出現時用同樣方式帶回結果；
- 停在提示符的 **閒置** 子 agent：交給上面的孤兒提醒，它會請對方回報一次；
- **受管工作樹的執行** 或 **常駐專家**：只列出，從不接續（pi-herdr-agents 兩者都拒絕）。

每個執行只告知一次：訊息送出前先寫一筆帶 `inherited` 鍵的 `straw-boss` 條目，而孤兒提醒和下面的還原讀的是同樣的條目，所以 `/reload` 之後不會重複。任何 session 呼叫 `subagent_resume` 時，只要那個 session 檔正由活著的窗格在跑，就會被拒絕：同一個檔案上跑兩個 pi 會把它弄壞。

</details>

### Herdr 還原後變成一般 pi 的子 agent

還原的情況，一張圖看完：

```mermaid
sequenceDiagram
    participant H as Herdr
    participant P as 還原的 pane
    participant S as Straw Boss
    participant L as 啟動者的 session
    H->>P: 重啟在每個有 agent 的 pane 啟動一般的 pi
    S->>P: 找到它（每 15 秒檢查，連續兩次）
    S->>L: 寫入 closing 鍵，關掉 pane
    S->>L: 一則帶著後續動作的訊息
    L->>L: subagent_resume（pi-herdr-agents）
```

上面的催促要求子層仍然是 pi-herdr-agents 當初啟動的樣子。Herdr 重新啟動後就不是了：在 `resume_agents_on_restore`（預設開啟）下，Herdr 會在每個曾經回報過 agent session 的 pane 裡啟動一個一般的 `pi --session <file>`，包括子 agent 的 pane。那個 pi 沒有子層的任何設定（沒有 `subagent-done.ts` 擴充功能、沒有 `PI_SUBAGENT_*` 環境變數、沒有 `caller_ping`、沒有自動結束、沒有 `<session>.exit` sidecar），所以它停在提示字元上閒置，任務沒做完，也永遠不會回報，而還原後啟動者的登記簿是空的，之後也不會再被填入。沒有任何東西能讓它自己回報，所以啟動者改為接手那次執行，方式是透過 pi-herdr-agents 的公開工具 `subagent_resume`。

<details>
<summary>細節</summary>

同樣每 15 秒的檢查（`restored.ts`）在以下全部條件成立時找出這種執行。它只在還有執行可能被記下或找到時才列出 Herdr 的 pane：永遠不可能符合的執行（常駐專家，或啟動腳本不存在或沒有指名該次執行自己的 session），會在那之前就被剔除，所以不會花一次清單或一次行程查看。

- **啟動者沒有追蹤它，而且它的結果不在逐字稿裡。** 與催促時相同：它的 id 不在登記簿裡，也沒有 `subagent_result` 或 `subagent_ping` 指名該子層的 session 檔。它不是常駐專家（啟動腳本中有 `PI_SUBAGENT_PERSISTENT=1`），pi-herdr-agents 無法接手常駐專家。
- **它從未結束。** 它的 session 檔旁沒有 `<session>.exit`，而且 Straw Boss 先前沒有對它採取過行動（`straw-boss` session 項目中沒有它的 `resumed` 或 `nudged` 鍵）。
- **它的 pane 是被還原的那個。** 啟動腳本的標頭（`# Session:` 與 `# Surface:`）指名子層的 session 檔與它執行所在的 pane，而還原會保留 pane id。Herdr 列出同一個 pane，agent 為 `pi`、session 檔相同，狀態為 `idle` 或 `done`。
- **確實發生過還原。** 子層還在以 pi-herdr-agents 當初啟動的方式執行時（它的 pane 前景執行啟動腳本），啟動者會把該 pane 的 `terminal_id` 記在自己的 session 裡（一筆帶有 `seen` 與 `terminal` 的 `straw-boss` 項目）。Herdr 會給還原的 pane 一個新的 terminal，而 pane id 不變，所以只有 terminal 與記下的不同時，這個 pane 才算數。有人在同一個 pane（同一個 terminal）手動啟動的 pi、從未被看見在執行的執行（重新啟動發生在第一次查看之前），以及不回報 `terminal_id` 的 Herdr，全都是未知，而未知絕不會被關閉。
- **那裡沒有別的東西在執行。** `herdr pane process-info` 剛好列出一個 argv0 為 `pi` 的前景行程，而其他每個行程都有可讀的 argv，且不含啟動或接手腳本（含 `/` 或 `\` 的路徑）。仍在執行啟動腳本的 pane 屬於催促的情況；另一個 session 接手的執行位於自己的 pane，執行的是接手腳本；這些都不會被動。在 Windows 上，清單無法證明腳本不存在，所以那裡的 pane 絕不會被當成已還原。
- **啟動者本身不是子 agent，而且這次執行是一般的執行。** 檔案旁有 `.pi-herdr-subagent-policy.json` 的 session（還原後的巢狀子 agent）什麼都不做。由子層自己的 policy sidecar 決定：`persistent` 的執行不動，owner 不是 `public` 的執行按 worktree 執行處理。
- **連續兩次都這樣判定，** 間隔 15 秒，因為 pane 在重新啟動後可能還在啟動中。沒有這種 pane 的執行，看過八次後就放棄，直到下一次 session 啟動。

接著依序進行：把該次執行的 `closing` 鍵寫入啟動者的 session，用 `herdr pane close` 關閉還原的 pane（而且只關那個 pane；舊的 pi 不能和接手的那個同時持有 session 檔），Straw Boss 最多等五秒讓它消失，然後啟動者收到一則自訂訊息；session 接收之後，寫入 `resumed` 鍵。在關閉與訊息之間 reload 或結束，會留下沒有 `resumed` 的 `closing`：啟動者的下一個實例會找到這次執行，看到它的 pane 已不在，就在那時送出訊息。

如果 pane 仍然開著，表示關閉從未生效（行程先死了）：`closing` 鍵會被收回（session 中的 `unclosed` 鍵，讓 reload 不會再讀它），這次執行從頭再經過一次還原的證明。之後不再符合資格的執行（沒有還原的 pane、同一個 terminal、不是一般 pi）會和其他任何情況一樣算作一次落空，第八次落空而放棄時，會有一則警告指名它的 session 路徑。這則訊息以 `sessionPath` 和名稱指名每次執行，引述要傳遞的後續指示（完成你拿到的任務，並回報結果），並告訴模型對每次執行呼叫一次 `subagent_resume`（以 `PI_SUBAGENT_AUTO_EXIT=0` 啟動的執行則設 `autoExit` 為 false）；接手後的執行隨後以一般的 `subagent_result` 回報。

它是會觸發回合的 steering 訊息，就像 pi-herdr-agents 自己送達 `subagent_result` 的方式，也像塔台 run被驅動的方式：閒置的啟動者立即醒來，忙碌的啟動者在下一步收到它。Straw Boss 不呼叫該工具、不匯入 pi-herdr-agents，也不替子層寫結果：這次執行是否、如何被接手，仍由 pi-herdr-agents 和模型決定。

身為塔台的啟動者完全不做這些（塔台由伺服器的佇列驅動，而不是由這類訊息）。每個失敗的步驟都顯示為警告，記為 `gaveUp`，不再重試：關不掉（或關了仍開著）的 pane 不會被接手，放不進 session 的訊息則連同它本來要指名的 session 一起顯示，方便手動接手。

**managed-worktree** 執行（在 `artifacts/<session id>/worktree-runs/` 下有一份 manifest）是例外。它的 pane 是保留下來的 worktree 工作區的根 pane，所以 Straw Boss 不關它，而 pi-herdr-agents 的 `subagent_resume` 既不會重新接上 worktree 的生命週期，也不接受這樣的 session。訊息會說明這點，指名 pane、worktree 與分支，告訴模型不要對它呼叫 `subagent_resume`，並讓還原的 pi 停在提示字元等使用者繼續（回合中途被切斷的執行，會被告知繼續，見下文）。

</details>

#### 回合中途被切斷的子層，會被告知繼續

重新啟動或重新開機可能正好發生在子層回合的中途，還原的 pi 於是停在提示字元，沒有事可做：被打斷的工具呼叫沒有結果，也沒有人接續該回合。在一次執行交給啟動者之前，`cut.ts` 會讀子層 session 檔的結尾（它的最後一段，會增長到包含最後一則助理訊息；大檔案不會整個讀）。只有 `message` 項目，以及啟動回合的自訂訊息（intercom 訊息、巢狀啟動者的結果、Monitor 的喚醒、aaaav 的 second-thought 或文件審閱通知、robot-hand 的後續）才算數，所以自訂項目、模型變更或任何其他通知都說明不了什麼。

<details>
<summary>細節</summary>

符合以下任一情況，session 即為**被切斷**：最後一則助理訊息的最後幾個工具呼叫沒有結果，或最後一步是模型從未讀過的工具結果，或最後一步是沒有人回答的訊息，或最後一則助理訊息是重新啟動會留下的錯誤：claude-bridge 的 `Claude Code process terminated by signal SIGHUP` 或 `exited with code 129`（SIGTERM 或代碼 143 可能是手動砍掉的，沒有任何東西顯示重新啟動發生在它之後，所以不算被切斷）（回覆在寫到一半時被切斷，不論是否有已開始串流的工具呼叫）。

以下情況不算被切斷：最後一則助理訊息結束了它的回合（stop；abort，也就是老闆自己按的 Esc；任何其他錯誤，例如配額或被取代的對話）、回合停在一個問題上（`ask_user_question`、`caller_ping`、intercom 的 `ask`：子層和重新啟動前一樣在等答案）、檔案讀不到，或檔案沒有任何步驟。只有單純的工具名稱（字母、數字、`_`、`.`、`:`、`-`，最長 64 字）會被引述進文字，其他的稱為「a tool」，時間必須是 ISO 時間。

子層只會被告知一次，在一則訊息裡：它的最後一個回合被 Herdr 重新啟動或重新開機切斷（附上它最後一筆記錄步驟的時間），該工具呼叫（以名稱）沒有得到結果，在重新執行任何會改變狀態的東西之前，應先檢查目前的狀態，然後繼續任務並回報。怎麼送達則視這次執行而定：

- 被接手的執行（pane 已被關閉）把它當作後續指示收到。啟動者的訊息把這次執行列為在回合中途還原的，附上那段文字，並告訴模型把這一段而不是通用的後續指示傳給 `subagent_resume`。這次執行只會被接手一次，所以只會被告知一次。
- managed-worktree 執行保留它還原的 pane，所以 Straw Boss 自己透過 intercom 送出文字（與上面回報要求相同的送法），對象是 Herdr 位置為目前且位於該次執行 pane 中的 broker session（位置不可用時，會保留它註冊時的 pane id，所以不算）。還原的 worktree pi 不會自己向任何人回報，所以文字中也指名啟動者（它的名稱與 intercom session id），並像上面的回報要求一樣，請它把最終報告送到那裡。它絕不會被打進 pane，所以老闆在提示字元裡有的東西會保留。

  只有在該 session 自己的 intercom 狀態為 `idle`（且 pane 在查看時為 idle 或 done）時才送出，而且在送出前會再讀一次逐字稿：已有人讓它繼續的子層不會被告知。尚無法連上的 session（pi-intercom 在 pi 啟動後一會兒才連線）會在接下來的查看中再看，最多四次；之後告知啟動者無法連上它。`continued` 在送出之前就寫入啟動者的 session，所以每次還原最多告知一個子層一次，即使跨過 reload 或送出失敗也一樣。
- 兩種情況下，啟動者收到的那一則訊息都會說明哪些執行是在回合中途還原的，對 worktree 執行還會說明子層是否已被告知（「not idle, wait for its report over intercom」；此時訊息不會讓啟動者為這次執行去那個 pane）或沒有（原因，並請在它的 pane 裡讓它繼續）。

</details>

#### 限制：老闆正在輸入的草稿

Straw Boss 看不到另一個 pi 的提示編輯器，而 intercom 訊息在狀態為 idle 時就會立即啟動子層的回合。如果老闆在還原後的第一分鐘內在還原的 pane 裡有草稿，草稿會保留（不會打任何東西進編輯器），但子層可能在老闆送出之前就先行動。文字會告訴子層先檢查狀態。子層這邊的防護（它自己的 Straw Boss 擴充功能在編輯器清空前先扣住訊息）需要兩者之間專屬的通道、一個確認，以及對擴充功能版本較舊的子層的備援，所以不屬於這個版本。

<details>
<summary>細節</summary>

未涵蓋：本身已被接手（`subagent_resume`）的執行，不會在第二次重新啟動後被復原。它的接手腳本命名為 `<name>-resume-<time>.sh`，標頭（`# Session:`、`# Surface:`）確實給出 session 檔與 pane，但沒有該次執行的 id（它只在腳本的指令中，作為 `PI_SUBAGENT_ID`），而這裡其他每項證明都繫於這個 id。被接手的執行重用原本的 session 檔，檔名帶的是原本的 id，所以 pane 和逐字稿都無法與新 id 對應（`ownFile`），而原本那次執行的 `subagent_result` 指名同一個 session 檔，所以逐字稿也說不出被接手的執行是否完成。

要涵蓋它，就得憑猜測關閉 pane，所以接手之後的重新啟動維持未知，什麼都不關；而留下未被取用的 `.exit` sidecar，表示子層已完成，所以這次執行不動，它的結果必須從 session 檔讀取。

</details>

### 死掉的子 agent 會被救回

子 agent 自己的 pi 在啟動它的 session 還活著時死掉（當掉、`kill -9`），會自己回來；窗格被關掉的不會。啟動者的 Straw Boss 在它的 session 檔上重跑這次執行自己的啟動指令，放在啟動者分頁裡的新窗格，並在它結束時把它的報告帶回給啟動者，就像 pi-herdr-agents 原本會做的那樣。

```mermaid
sequenceDiagram
    participant W as 子 agent 的 pi
    participant H as pi-herdr-agents
    participant S as Straw Boss（啟動者）
    participant M as 啟動者的模型
    W->>W: 死掉（當掉、kill）
    H->>M: subagent_result：失敗，附上 Straw Boss 加的一段話
    S->>S: 相隔一分鐘的兩次查看都是死的
    S->>W: 重跑它的啟動指令，第一則訊息換成救回通知
    S->>M: 一行：已在窗格 P 救回
    W->>S: 結束時寫下 .exit
    S->>M: 它的報告（straw-boss-orphan-result）
```

<details>
<summary>細節</summary>

**什麼算死掉。** pi-herdr-agents 在子 agent 的 `.exit` 附檔、啟動腳本的 `__SUBAGENT_DONE_<code>__` 那一行，或窗格消失時結束一次執行，並交給啟動者一則 `subagent_result`。子 agent 在退出前寫好 `.exit`，所以它自己的報告一定經由附檔送達。一張表（`src/childdead.ts`）讀這則結果的 details：行程在留下任何證據前就結束（pi-herdr-agents 自己的兩種錯誤文字），或 pi 以 0 和 130 以外的代碼退出、且沒有自己的錯誤，就是死掉。窗格消失不算：pi-herdr-agents 把啟動腳本打進窗格自己的 shell，所以 pi 當掉或被 kill 時 shell 還在，只有老闆、agent 關掉窗格或關掉分頁才會出現那段文字。取消（`error: "cancelled"`）、完成（exit 0）、子 agent 回報的錯誤（供應商錯誤）、常駐專家的當掉、求助（`subagent_ping`），以及在窗格裡按 Ctrl-C（exit 130）都不算。

**誰動手、何時動手。** 啟動者自己的 Straw Boss，跟上面的提醒和還原用同一個每 15 秒一次的查看：只有那個行程知道它啟動了什麼，也只有它能交給自己的模型一則訊息。相隔至少 60 秒的兩次查看都發現它死了，才會動手：沒有 Herdr 窗格在跑那個 session 檔、broker 沒列出子 agent 的 session、檔案在最近一分鐘沒動過，而且 pi-herdr-agents 沒在追蹤這次執行。任何一次查看中有窗格在跑那個檔案、broker 列出它，或 pi-herdr-agents 又在追蹤這次執行（啟動者自己接續了它、一次還原、老闆），表示有別人拿著它：由那次執行收尾，這次死亡就永遠不去動它，並給啟動者一行說明。這裡不必等 Herdr 的復原時窗：Herdr 重新啟動會結束每個窗格的 pi，啟動者的也一樣，所以還活著的啟動者在這次死亡之後沒遇過重新啟動。

**絕不救回。** 啟動者的 artifacts 裡沒有任何啟動或接續腳本指名它的檔案的執行、不是 pi-herdr-agents 自己格式的指令（`[cd '<folder>' && ]<environment> pi --session … ['@<message>']; echo '__SUBAGENT_DONE_'$?'__'`）、常駐專家、從沒開始過的 session（啟動失敗）、任務直接寫在指令裡而不是 `@file` 的首次啟動（fork 執行，救回會讓它從頭再做一次任務）、資料夾已經不在、最近 24 小時內救回失敗過的檔案，以及同一個檔案救回後 10 分鐘內又死掉。被更新的東西取代的死亡也不救：啟動者第一次查看時已超過 10 分鐘的（這個版本之前的對話紀錄），或之後有 `subagent_result`、`subagent_ping`，或死亡之後產生的啟動或接續腳本指名它的檔案。每一種都告訴老闆一次並記在 session 裡；啟動者的模型自己處理那則失敗，若那則失敗附有下面那段話，還會收到一則開始新一輪的說明；被取代的死亡則直接略過、不對它說什麼，因為跑著它的那次執行會回報。

**救回。** 動手之前，先在啟動者的 session 寫一筆 `{workerRevive: {death, file, step}}` 條目，以失敗那則條目自己的 id 為鍵，所以一次死亡只處理一次，`/reload` 之後也一樣。Straw Boss 分割啟動者自己的窗格（`herdr pane split --direction right --cwd <folder> --no-focus`），把新窗格標上這次執行的名稱並記在第二筆條目裡，再確認一次沒有窗格在跑那個檔案、broker 沒列出它、pi-herdr-agents 沒在追蹤它，也沒有更新的腳本指名它，然後在新窗格裡打入 `bash '<script>'`。這個腳本放在 `artifacts/<launcher>/straw-boss-revive/`，是這次執行最新的啟動或接續指令，只改兩處：第一則訊息是救回通知而不是任務，`PI_SUBAGENT_SURFACE` 指向新窗格。所以救回的 pi 有同一個 session 檔、資料夾（受管工作樹的 checkout 也是）、模型、thinking、工具、環境，以及 pi-herdr-agents 的子層擴充，它結束時會寫下自己的 `.exit`。通知說明它何時、怎麼死的，它的最後一輪是什麼狀態（[cut.ts](#回合中途被切斷的子層會被告知繼續)），啟動者在等它的報告，重跑任何會改變狀態的動作前先檢查現況，然後完成任務並回報。Straw Boss 最多等 60 秒讓 Herdr 列出新窗格裡跑著那個檔案的 pi：等到了，步驟就是 `revived`；等不到，就關掉那個窗格，步驟是 `failed`，並告訴啟動者去接續或重新派一個。

**結果。** pi-herdr-agents 不再追蹤這次執行，所以由 Straw Boss 看著它。它的 `.exit` 出現且帶有 `type` 時（寫到一半被讀到的，等下一次查看），步驟變成 `delivered`，啟動者的模型收到一則引導訊息：這次執行的最後一則訊息（框法與[救回的 main 接回的執行](#救回的主-agent-接回它的子-agent)相同：每一行加前綴、控制字元寫成跳脫形式、最多 16,000 個字元）、它的錯誤，或它的問題以及回答它所需的 `subagent_resume` 參數。`.exit` 會被移除，就像 pi-herdr-agents 的監看會取用它一樣，而 pi 離開那個窗格後窗格就會關掉。救回的 pi 又不見了、也沒留下 `.exit`，相隔一分鐘的兩次查看都如此時，會連同它的最後一則訊息告訴啟動者，而且不再救第二次。啟動者 `/reload` 時，這些都從條目讀回來；被 reload 打斷的救回，若有窗格在跑那個檔案就算 `revived`；開始 60 秒後仍沒有，就關掉它開的窗格，算 `failed` 並告知。

**啟動者的模型看到什麼。** 那則失敗，加上 Straw Boss 在模型讀到之前附加的一段話（pi 的 `message_end`）：這不是這次執行自己的報告，Straw Boss 大約一分鐘後會救回它並帶回報告，所以不要接續、重新派或取消它。接著，執行回來時收到一行，不會開始新的一輪；它結束時收到報告，會開始一輪。救不回的執行不會被加上那段話。Straw Boss 沒能兌現的情形（啟動失敗、又死掉）會說出來，並說明該怎麼做。

**限制。** 巢狀的子 agent 不會被救回：子 agent 不跑 Straw Boss 的 session。worker 上限算的是 pi-herdr-agents 的登記表，而救回的執行已不在其中。受管工作樹的 manifest 保留 pi-herdr-agents 在死亡時寫下的狀態。pi 當掉而它所在窗格的 shell 也死掉時，看起來跟被關掉的窗格一樣，不會被救回。失敗剛好在 Herdr 重新啟動前送達、而還原又在它的檔案上啟動了一般 pi 的執行，會維持 `live`、不被救回（上面的還原也不會接手，因為已有結果指名它的檔案）。Mac 睡眠不算死亡；重新開機也會結束啟動者，而[救回的 main](#救回的主-agent-接回它的子-agent) 會自己接回它的子 agent。設計紀錄：[docs/specs/2026-11-24-worker-revive.md](specs/2026-11-24-worker-revive.md)。

</details>

## 瀏覽器檢視

`/boss gui` 會在你的預設瀏覽器顯示整個網：一張遊戲風格的地圖，即時且帶動畫，你可以讀任何單位的通訊畫面，也可以對它的 session 打字。

![瀏覽器檢視](straw-net-gui.png)

這一節分成六組：[地圖、基地與單位](#地圖基地與單位)；[警示與提問](#警示與提問)；[單位頁面顯示的內容](#單位頁面顯示的內容)；[關閉、開啟與信任](#關閉開啟與信任)；[提供頁面](#提供頁面)（遠端與 Wi-Fi 存取、server）；以及[檢視、主題、手機與設定](#檢視主題手機與設定)。

### 地圖、基地與單位

#### 任何 session 都能開啟它

任何 session 都能開啟它，不論在 Herdr 工作區或子工作區，不論有沒有加入。它不改變任何角色，也不寫入 token。已加入的 session 透過它的分頁頻道讀取各 session；無法加入的（子工作區）則用它自己的頻道（`straw-boss/view/<hex of the pane id>`，絕不具備 owner 資格），這個頻道不參與任何分頁。在 Herdr 之外，擴充功能不啟用，所以沒有這個指令。

#### 它顯示什麼

網所涵蓋的每個工作區都是一個**基地**：有存活塔台，或有已加入 session 的工作區。兩者皆無的工作區，以及沒有加入的 session，都不顯示。基地有它的**塔台**（主塔台戴著皇冠；沒有塔台的基地顯示暗色的幽靈）、每個分頁的主 agent 和聊天者（作為單位）、啟動它們的 session 底下的子 agent、塔台底下塔台自己的子 agent（連結方式與儀表板相同，不論它們在哪裡執行），以及作為父層底下**前哨**的子工作區。

<details>
<summary>細節</summary>

單位卡片顯示它在目前狀態已經多久（從伺服器看到它進入該狀態起算）、它的 todo（完成數／總數與進行中的任務，來自 pi-todo-ledger 或 rpiv-todo，由該 session 的 bridge 轉送），以及它最近幾步，以一排標記顯示在卡片底部。地圖下方的**時間軸**標出網在最近 30 分鐘內的加入、離開和狀態變化（參考 [zoetrope](https://github.com/furkankly/zoetrope)）：等待和錯誤在最上，工作在中間，其餘在下，滑鼠移上去顯示名稱，並連到它的單位。伺服器保存這些資料，所以重新載入的頁面仍然有；手機則把這條時間軸收合成只顯示最新的事件。

基地像 masonry 一樣依閱讀順序排列。地圖超出視窗時，角落的總覽以各基地的狀態顏色顯示每個基地，點擊哪裡就捲動到哪裡。

</details>

#### 狀態

狀態在各處看起來都一樣：

| 狀態 | 外觀 |
| --- | --- |
| 執行中 | 旋轉的環和旋轉符號徽章 |
| 等待問題回覆 | 琥珀色的 `?` 會跳動，帶脈動環 |
| 閒置 | 暗色的 `z` |
| 完成 | 綠色的 `✓` |
| 錯誤 | 紅色的 `!` |

<details>
<summary>細節</summary>

變化會有動畫；頁面遵守 `prefers-reduced-motion`。通訊畫面開著的那個 session 正在做什麼（思考、使用工具、看著 Monitor、指揮、等待老闆）不是紀錄中的一列：它工作時，輸入框外圍有一圈環繞著跑，等待老闆時環靜止並呈琥珀色，同樣的意思也在 live region 裡用文字說出。

</details>

#### 路由

| 檢視 | 路由 |
| --- | --- |
| 地圖 | `/<token>/` |
| 基地 | `/<token>/w/<workspace id>` |
| 單位 | `/<token>/w/<workspace id>/s/<session key>`，可選擇加上 `?at=<entry id>`，把它的通訊畫面開在某一筆項目 |

<details>
<summary>細節</summary>

連結是真正的連結（中鍵點擊和複製連結都能用）；一般點擊、上一頁和下一頁會在不重新載入的情況下切換檢視，Escape 則上移一層。標頭中的 **Straw Net** 標題會回到地圖。深層連結會直接載入它的檢視。

</details>

#### 放大的基地

工作區路由把基地大幅畫在地圖的格線上：它的塔台、每個分頁作為一個由單位 token 組成的小隊（圖示和狀態徽章都相同）、繫在啟動它們的單位或塔台底下的子 agent、前哨，以及工作區裡其他的 pi pane，作為未編列的單位（在網之外，灰色，帶虛線環）。每個單位顯示它最後一行助理輸出，從它的 session 檔結尾讀取。進入基地時，會從它在地圖上的位置縮小離開（zoom out）。

#### 單位的通訊畫面

session 路由把該 session 的對話顯示為通訊紀錄，側欄顯示單位的檔案（頭像、角色、狀態、模型、context 用量、目錄、基地、小隊、啟動者、派出的子 agent）。它的**終端機**按鈕會把單位的終端機鏡像開成紀錄旁的一格。串流重新開始時（重新連線，或切到禪再切回來），你往上捲著讀的紀錄停在原處，只加入新的內容；停在末尾的紀錄繼續往下跟；兩者都保留你在紀錄表單裡打的字；內容歷史已改變的紀錄則從末尾開啟。

##### 紀錄

你的訊息在右邊，金色；單位的傳送在左邊，帶著它的圖示。每個工具呼叫是一張收合的動作卡片，帶狀態徽章（執行中、完成、失敗），思考內容折疊在它的長度後面，壓縮（compaction）顯示為分隔線。助理訊息的標頭寫的是單位的角色（塔台、主 agent、聊天者、子 agent）加上模型和時間，而不是 session 的名稱（頁面標頭已經顯示）；轉送來的訊息仍然寫出它的寄件者。

<details>
<summary>細節</summary>

新的項目在 pi 寫入時出現；還在串流中的文字還不在檔案裡，所以會顯示在回覆的結尾。紀錄開在最新的項目，並固定在那裡。往上捲時它留在原處，一顆浮動按鈕（**跳到最新**，有新項目進來後則是 **N 則新的**）會捲到結尾並再次固定。往上捲時會載入較舊的頁面；頁面中最多保留 600 筆項目。

</details>

##### 終端機鏡像

**終端機**按鈕會在紀錄旁開一格該單位 pane 的即時鏡像。伺服器只送出顏色與屬性，頁面用文字畫出各列；pane 有變動時，鏡像在一秒內更新。

<details>
<summary>細節</summary>

這一格顯示單位的 pane 所顯示的內容，帶顏色和屬性，在內容變動時一秒內更新（每秒最多讀 4 次，由所有顯示它的頁面共用，沒有頁面顯示時則不讀）。伺服器只送出顏色和屬性的跳脫序列，頁面用文字建立各列。**符合寬度**把它縮放到符合該格並捲到底部，也就是 pi 編輯器所在處；否則它保持原尺寸並可橫向捲動，和手機上一樣。session 在等待 secret（`secret_drop`）時不讀取任何東西，該格也會這樣說明。某一格在它的瀏覽器分頁被隱藏 5 秒後暫停，顯示時恢復。唯讀的問題面板也提供**顯示終端機**。在手機上，鏡像僅供顯示：在裡面打字或點按不會送出任何東西。

</details>

##### 按鍵板

鏡像下方的按鍵板每點一下送出一個按鍵：`esc`、`tab`、`⇧tab`、方向鍵、`enter`、`space`、`⌫`、`home`、`end`、`pgup`、`pgdn`，以及 `1`–`9`（收合起來）。它沒有字母、`/`、Ctrl 或 Alt；只有 ADE 手機上的按鍵板有 `Ctrl+C`，收在**更多按鍵**裡。

<details>
<summary>細節</summary>

- 它只在該格即時顯示終端機時（最近 3 秒內有一格畫面）才作用，每秒最多 8 個按鍵。
- session 在等待 secret，或停在它的面板可回答的問題時，只有 Escape 有作用。已配對的裝置同樣只送 Escape，而且在 `link_request` 開著時不送提示。
- 送出 **enter** 之前，伺服器會問 session：這個 Enter 會提交什麼。如果那是結束或取代 session 的指令（`/reload`、`/new`……，從歷史叫回來的也算）、另一個 `/` 或 `!` 指令，或是讀不到的編輯器，就會先要求確認。在閒置的 session 上一秒內第二次按 Escape（會開啟 pi 的樹狀（或 fork））也會詢問。
- 確認時，按鍵板用頁面自己的話說明原因，由伺服器的 `confirm` token 選出（`gui/confirmwords.ts`；只有頁面不認識的 token 才用伺服器的英文），上方是兩顆等高的按鈕：送出的那顆帶著它的標籤（**Send Enter**），實心填色；**Cancel** 只有外框，焦點落在它上面。
- 按鍵板的按鈕和打字的按鍵走同一個寫入佇列：寫入進行中按下按鈕，會輪流等待，期間按鈕保持可用。Escape 送到 pane，不是送到頁面。

</details>

##### 對鏡像打字

在桌面（細緻指標）上，點進鏡像會讓它取得鍵盤，直到點到別處；拖曳選取文字以便複製則不會，而把 session 檢視切換到它的終端機時會取得一次。按鍵落在鏡像角落的一個隱形文字框裡，所以輸入法在那裡顯示它的候選字。

<details>
<summary>細節</summary>

在手機上沒有東西會自己取得鍵盤，因為點一下 pane 不會開啟螢幕鍵盤。終端機的**鍵盤**按鈕（鍵盤）會把焦點放到同一個文字框並開啟螢幕鍵盤（再點一下，或離開終端機，就會關閉）。在裡面打的字會以文字送出（輸入法的組字在結束時以一次寫入送出），Backspace 和 Enter 在螢幕鍵盤沒有送出按鍵時，改從它的 `beforeinput` 讀取。切換到終端機時，輸入框也會放掉焦點，所以按鍵絕不會落到隱藏的對話裡。

送出的有以下這些，全都走同一個 `keys` 端點、受同樣的防護：

- 按鍵板的按鍵以它們自己的按鍵送出（方向鍵、Enter、Escape、Tab、Shift+Tab、Backspace、Home、End、Page Up、Page Down），Delete 則以它的序列送出；
- Ctrl 或 Alt 加字母、Alt+Enter、Alt+Backspace，以及 Ctrl 或 Alt 加 ← 或 →，用 Herdr 的命名（字母取自按鍵的位置，因為 Mac 上的 Alt 打 A 會打出 å）。Ctrl+Z 絕不送出：pi 會在背景停住，而這裡沒有任何東西能把它帶回來。Ctrl+D 會先詢問（在空的編輯器上它會離開 pi），一秒內第二次 Ctrl+C 也會（pi 在第二次離開）。⌘ 仍歸瀏覽器，非 Mac 上對選取文字的 Ctrl+V 和 Ctrl+C 也是；
- 字元（包括 `/`、`!` 和輸入法的文字）作為打字文字（`{text}`）：一次原始寫入，1 到 64 個可列印字元，所以不會夾帶換行、tab 或跳脫序列，Enter 仍然單獨送出並先詢問；
- 貼上作為一次貼上（`{paste}`）：最多 4,000 個字元，可含換行和 tab 但不含其他控制字元，伺服器會把它包進終端機的括號式貼上標記，所以 pi 把它當成貼上，其中的換行不會提交任何東西。

寫入一次一筆，最快每 130 毫秒一次，同樣受每秒 8 次的限制。這期間打的字元併入下一次寫入，按住的按鍵只會在佇列為空時重複（Enter、Escape、Tab 和組合鍵絕不重複），被拒絕或要求確認時，會丟掉仍在佇列裡的內容。

</details>

##### 輸入框

紀錄下方的輸入框透過 Herdr 打進單位的終端機，就像在那裡打字一樣：

- **Send**（Enter；Shift+Enter 換行；輸入框空時停用）在單位閒置時送出提示，在它工作時送出引導訊息；
- **After this**（Alt+Enter，在它工作時顯示）把一則訊息排到目前任務完成之後；
- **Stop** 在確認後送出 Escape。

<details>
<summary>細節</summary>

輸入框裡只有 `/` 和正在打的名稱時，上方的選單會列出該 session 中相符的指令（擴充功能指令、提示範本和 skill，照它自己的 pi 所列；也列出 pi 內建指令，但不列 `/import`、`/export`、`/share` 和 `/bug`）：↑ 和 ↓ 移動，Enter、Tab 或點擊把 `/name ` 放進輸入框（名稱已打完整時，按 Enter 就送出；觸控螢幕上按 Enter 一律不送出），Escape 關閉它。這份清單由該 session 的對話框 bridge 回答，所以是該 session 自己的集合，一秒內沒回答時選單什麼都不顯示。

**指令按鈕**（`gui/cmdrow.ts`、`src/picommands.ts`）在輸入框下排成一列：`/compact` 旁顯示 token 用量，接著是 `/reload`、`/model`、`/new`、`/tree`，以及**更多**，可搜尋這個 session 提供的所有指令。點清單裡的星號，可把指令加入這一列或移除；每台裝置各自保留最多八個。手機上按 **+** 旁的 `/` 開啟清單，禪的 ⌘K 面板裡有加星號的指令。塔台和主塔台沒有這列按鈕。

按一下就會送出指令，輸入框的草稿不變。指令會在終端機開啟或印出內容時，頁面接著顯示終端機。會結束或換掉 session 的指令會先問；agent 在忙時，按下或打出 `/compact` 也會先問，因為 pi 會為它停下這一輪（按下時 server 會再查一次；若這一輪是在上次查看之後才開始，或已有壓縮在跑，就請頁面先問）。此時 `/reload` 無法使用，因為 pi 會拒絕。`/name` 和所有非 pi 內建的指令則只放進輸入框，排在草稿前面。

按鈕只能送到空的編輯器（`input` 帶 `clean: true`）。server 先問該 session 的 bridge：終端機的編輯器裡有字就以 409 `draft` 拒絕，鍵盤由選單或其他程式接管就回 `covered`，session 沒有回答或判斷不出誰在接收按鍵就回 `unread`。session 用的 bridge 較舊，或 pi 是沒有指令清單可讀的單一執行檔時，不提供內建指令，這一列也不會顯示它們。

**在 ADE 裡**（`gui/adetalk.ts`、`gui/adetail.ts`、`gui/adelimits.ts`），同一段對話排成一欄。工具呼叫占一行，可以展開。展開編輯紀錄就看到那次的差異：每頁對話紀錄最多帶 4 KB 的差異，其餘可以再要求讀取。超過 12 行的回答、超過 20 行的差異會收合，最新的回答一律不收合。問題出現在對話末尾，回答或取消前不能使用輸入框和指令；agent 透過塔台提出的等待也在那裡，但不會停用任何東西，並且會跟到 agent 的下一個 session。讓 agent 停下來的錯誤會用白話說明，附上原始訊息。**再試一次**以你的身分送出 `請接著做`，每個錯誤只送一次，且只送到閒置 session 的空編輯器。token 用量要達到 pi 自動壓縮門檻的九成，才會顯示在 `/compact` 旁。session 的 bridge 依模型的上下文視窗和 pi 的 `compaction` 設定算出門檻（`src/compactpoint.ts`）；算不出時就不顯示。operate session 不會收到差異，也不會收到這個門檻。

開頭的 `/` 或 `!` 會執行 pi 或 shell 指令；結束或取代 session 的指令（`/quit`、`/exit`、`/new`、`/resume`、`/fork`、`/clone`、`/import`、`/reload`）會先詢問。文字會落在終端機編輯器裡尚未送出的任何內容之後，並一起送出。輸入框只在 Herdr 確認收到輸入後才清空，並保留這期間打的任何內容；沒有被確認的送出絕不重送（請查看終端機）。答案到達時頁面無法說的事（你在別的 session，或頁面重新載入了）會保留下來，在你回來時顯示：為什麼某次送出被拒絕、它沒有被確認，或者，如果你編輯了已經送出的文字，原本的已經送出。

串流中斷、session 不在了，或它在等對話框時，輸入框會停用並說明原因（能在上方面板回答的就在那裡回答，否則在終端機）。**已關閉的頻道**不接受打字：輸入框說明原因（「This session is no longer live; its history stays readable.」），通訊畫面標頭顯示「channel closed」，伺服器對它拒絕輸入和按鍵（409 `not_live`）。session 離開網，或它是沒有任何 pane 為它執行 pi 的已完成子 agent（它的 pane 已不在，或回到 shell）時，頻道就關閉；pi 仍在執行的已完成子 agent（互動式、沒有自動結束的），在已配對裝置的頁面上和在這台電腦上一樣保有輸入框。其他子 agent 像任何 session 一樣直接打字。

Ctrl+C 和 Ctrl+D 絕不從瀏覽器送出。在觸控螢幕上，Enter 換行，按「送出」才送出；草稿在重新載入後仍在。主 agent 輪替或交接後仍是同一位 agent：舊 session 離開網路後，開著它的頁面或禪裡作伴的 session 會接到下一個 session（`gui/agent.ts`），並在輸入框下方說明。沒送出的文字只移到新輸入框一次，不會送出。銜接期間，輸入框最多維持開啟 20 秒，送出會等接手。頁面不會為此搶走焦點，也絕不會把鍵盤切到終端機。如果你打開的是早已結束的 session，頁面會留在那裡，附上目前 session 的連結。`a/<agent id>` 開啟 agent 目前的 session；id 是它第一個 session 的 id。Markdown 渲染成 DOM 節點，絕不當成 HTML；只有 `http`、`https` 和 `mailto` 連結是連結；引言區塊和清單最多巢狀 16 層，更深的層級維持為文字。

</details>

### 警示與提問

#### 警示與面板

```mermaid
flowchart TD
    q["單位等待問題<br/>或對話框"] --> a["標頭佇列裡的<br/>警示（問題優先）"]
    a --> d["你打開它：一個對話框"]
    d --> s["回答"]
    d --> l["稍後：回到佇列"]
    d --> o["開啟通訊"]
    f["單位失敗，或<br/>子 agent 完成"] --> n["通知按鈕底下的通知"]
```

只有需要你回答的單位才會發出警示。警示在標頭排成佇列，絕不自己打開：你把它打開成對話框，然後回答、用**稍後**放回佇列，或用**開啟通訊**跳到該單位的通訊畫面。失敗和已完成的子 agent 是**通知**：它們另外放在通知按鈕底下，絕不搶走焦點。

<details>
<summary>細節</summary>

只有需要你回答的單位才會發出顯眼的警示：正在等待問題或對話框的單位（標記為等待，或有待處理的對話框）。失敗的單位（標記為錯誤，或失敗、或沉默的 Monitor）以及完成的子 agent 是**通知**：它們絕不佔用標頭的警示、不會排入對話框佇列，也不搶焦點。警示絕不會自己開啟任何東西：它加入標頭的佇列（問題在前，其次是通知，各自依最舊的在前），並在單位繼續往下走時離開佇列。

標頭的警示、Space 和對話框佇列的計數只算問題；通知等在它旁邊的**通知**按鈕底下，只在有通知時顯示，其中有失敗時呈紅色。頁面開啟之前發出的通知不算新消息。你從佇列開啟警示，或點擊正在等待的單位；它們會在側欄上方的 dock 中以對話框開啟。

你再開啟的第二個對話框疊在上面，下面那個露出一部分；點擊露出的部分可以把它帶到上面（真正落在條帶下方某個控制項上的點擊，例如設定連結，會交給那個控制項）。你正在閱讀的對話框絕不會被你沒開啟的對話框蓋住：警示只會排隊，沒有經過你的操作而開啟的對話框，會放在最上層對話框下面，不取得焦點。關閉最上層會顯露下面那個，下面沒有時，則顯露佇列中下一個問題或錯誤。

**稍後**把警示放回佇列，不開啟任何其他東西；如果單位在對話框開著時已經繼續往下走，警示就已過期，改為離開。對話框絕不會在你面前被關掉：如果它的單位在對話框開著時離開了網，對話框會顯示**已離開**（「left the net」），不再有它的問題或開啟通訊。佇列在標頭（它的提示）與每個對話框（「Also queued: 1 needs you · 1 finished」）中的計算方式相同：問題和錯誤需要你處理，也是關閉對話框後下一個會顯露的；只是完成的單位則留在佇列裡等你開啟，另外計算。

**開啟通訊**會前往該單位的通訊畫面，停在警示所指的那筆項目（警示到達時讀取：附上它所等待的工具呼叫的回覆，否則是它最後一則回覆），必要時載入較舊的頁面，並讓那筆項目亮一下；通訊紀錄會停在那裡，並帶著**跳到最新**，直到你往下捲。它會關閉警示，而不開啟下一個排隊中的，所以不會有東西蓋住你前往的通訊畫面。項目記在 URL 裡（`?at=`），所以上一頁、下一頁和連結本身都會再次落在它上面；已不在歷史中的項目會開在最新的一筆，以其他任何方式開啟單位時也一樣。

Escape 只關閉最上層的對話框，焦點回到原處，對話框不是 modal（頁面仍可使用，沒有東西困住焦點）。文件則改以**並排區塊**開在目前檢視旁，共用它的寬度；自行到達的區塊不取得焦點，狹窄的視窗把區塊顯示為分頁。對話框顯示單位、它的最後一行，以及它正在等待的工具呼叫，並附上通往它通訊畫面的連結。

</details>

#### 問題與選擇器

```mermaid
flowchart TD
    w["單位在等一個對話框"] --> p["頁面顯示它<br/>（警示對話框、session 檢視）"]
    p --> a["送出答案"]
    a --> k["開啟該對話框的<br/>套件來結算"]
    k --> e["終端機的對話框關閉，<br/>agent 只收到一次答案"]
    p --> r["其他情況：唯讀，<br/>附顯示終端機"]
```

單位在等對話框時，頁面會在警示對話框和 session 的輸入框上方顯示它。有四種可以從頁面回答：pi-robot-hand 的選擇器、rpiv 的問卷、pi-code 的 hook gate，以及擴充功能自己的 `select` 或 `confirm`。**送出答案**會交給開啟該對話框的套件，由它像終端機的答案一樣結算，所以 agent 只收到一次答案。其他一律唯讀，而 `secret_drop` 永遠不能從頁面回答。

<details>
<summary>細節</summary>

單位在等待對話框時，它的警示對話框和它的 session 檢視（輸入框上方）都會顯示它。有四種可以從頁面回答：pi-robot-hand 的選擇器（`robot_hand` ≥ 0.3.0：照原樣顯示它的標題，每個選項附上它作用的位置和終端機的編號，以及**複製指令**，它透過瀏覽器複製，不回答任何東西）；@juicesharp/rpiv-ask-user-question 的問卷（`ask_user_question`：一到四個問題，每題有標頭標籤、附說明的選項（單選為選項鈕，可複選時為核取方塊）、「Or type your own answer」和「Note (optional)」）；pi-code 的 hook gate（任何工具受管控的呼叫之前的確認，例如「Allow bash?」：**Allow** 或 **Deny**）；以及任何擴充功能自己的 `ctx.ui.select` 或 `ctx.ui.confirm`（見[任何擴充功能的 select 與 confirm](#任何擴充功能的-select-與-confirm)）。

**送出答案**交給開啟該對話框的套件，由它像終端機答案一樣處理，所以終端機的對話框會關閉，agent 只收到一次答案。面板接著顯示「Answered.」；終端機先答時顯示「It was already answered in the terminal.」；套件拒絕時顯示擁有者的理由（對話框仍可回答）；沒有收到確認時顯示「Not confirmed. Check the terminal」和**再檢查一次**（重送同一個答案，絕不送新的）。

**取消**（在送出旁邊；在標準、極客和手機版面中，手機上是 44 px 的點按目標）以和終端機中按 Escape 相同的方式結束對話框，不選任何東西：rpiv 收到 `{cancel: true}`，它的工具呼叫以它自己的已取消結果結束；`ctx.ui` 的 select 解析為 `undefined`，confirm 解析為 `false`；link gate 與 link 核可把它當成拒絕；pi-robot-hand 0.8.0 的 `robot_hand` 收到帶著對話框 digest 的 `{cancel: true}`，只限 `pending` 說了 `cancellable: true` 的對話框（0.7.x 不說，也就不收），它的工具呼叫以已取消返回，不結束這一輪。它走和答案相同的答案路由，所以第一個答案獲勝、重送會重播，卡片顯示「Cancelled.」。沒有取消路徑的擁有者（pi-code 的 gate、`secret_drop`、0.8.0 之前的 `robot_hand`）沒有這顆按鈕：什麼都不送、沒有按鍵、不讀畫面。

頁面上的 Escape 仍然只關閉對話框檢視，不會取消問題。取消是一種拒絕，所以已配對的裝置在它能選某個選項的地方都可以取消。選項全是 `hereOnly` 的對話框（`/boss` link 核可、它的 confirm 和它的措辭 select，以及 `gui rotate`、`gui unpair all`、`server stop` 和 `restart` 的 confirm）會被拒絕來自已配對裝置的請求（403 `local_only`），在那裡也不顯示取消。信任、移除、角色、輪替或離開的 link 核可保有一個已配對裝置可以選的拒絕，所以它可以取消（也就是拒絕）。

問題可以只用鍵盤回答：對話框開啟時，焦點在第一題已選或第一個選項上，而不是在開啟通訊上。方向鍵在選項之間移動（單選在焦點移動時就選取；複選只移動，用 Space 切換）；Tab 和 Shift+Tab 在題目之間移動（最後一題之後，依序到它自己的話的輸入框、它的備註和送出）；Enter，或單選上的 Space，確認一個選項並前往下一個未回答的題目，再到送出，在那裡按 Enter 就送出。在題目最後一個選項再往下，會到它自己的話的輸入框，在那裡 Enter 做同樣的事，Shift+Enter 換行。

焦點在文字框時，頁面自己的按鍵停用，Escape 除外。作用在這台電腦上的選項（robot_hand 的剪貼簿）在已配對裝置的頁面上也提供，並附上說明它作用在哪裡的備註，也接受從那裡送出的答案。不送任何按鍵，也絕不讀畫面：每個 session 的對話框 bridge（在 Herdr 裡的每個 pi，子 agent 也一樣）把它的套件發布在 pi 事件匯流排上的對話框，經由只有該 session 才能擁有的 intercom 擴充功能頻道，轉送給 GUI 伺服器的 session。伺服器只在對話框是該 session 唯一開著的對話框、屬於 session 檔裡開著的呼叫之一（擁有者自己的工具呼叫，hook gate 則是它所指名的呼叫），而且與頁面所顯示的相符（對話框 id 與摘要；見[回答 pi 對話框](specs/2026-10-18-dialog-answers.md)）時，才讓頁面回答。

其他一切都維持唯讀，並附上原因和**顯示終端機**，它會在頁面上開啟它的畫面：`ask_user`（pi-ask-user）、多個開著的對話框（只有在 bridge 轉送超過一個，或它轉送的那個沒有指名開啟中的呼叫、而開啟中的呼叫裡又不是剛好只有一個是提問時，頁面才會這樣說；最後一則訊息留下多個未回答呼叫的 session，若它唯一轉送的對話框指名其中一個，仍可回答）、已在途中的答案、太長而無法轉送的對話框，或與 session 檔不一致的對話框。某個 session 在等待，但它的對話框 bridge 已經一分鐘沒有連上伺服器（其他 session 的有），頁面會說它沒有連到 sb，通常 `/reload` 就能重新連上。

`secret_drop` 絕不能從頁面回答：secret 只在終端機輸入。pi-intercom 的身分是自行申報的，所以同一使用者的行程可以假冒提問 session 的 bridge，在自己的 key 下轉送 secret 對話框，並收到頁面封給它的值。在 intercom 能驗證 bridge 是誰之前，bridge 根本不轉送 secret 對話框（標籤、步驟、目的地和 key 都不離開 session），並拒絕對它的任何答案；伺服器不從任何請求取用 `value`（這台電腦的頁面回 400，已配對裝置回 403），也不送出任何值。

在每個頁面上，面板都是唯讀的等待，沒有欄位，也沒有顯示終端機（鏡像保持隱藏，按鍵板只剩 Escape）：這台電腦的頁面說明機密只在終端機輸入，已配對裝置的頁面則寫成「For security, entering a secret is not supported remotely」（安全考量，遠端不支援）；兩者都指名終端機。加密的程式碼留在樹裡，等這條路徑恢復的那一天；規格說明了什麼擋住它（[回答 pi 對話框](specs/2026-10-18-dialog-answers.md)，「Why a secret is terminal only」）。

`secret_drop` 呼叫本身仍會連同它的引數（標籤、步驟與目的地）顯示在裝置的通訊歷史中，和任何工具呼叫一樣；值絕不會。在另一個開著的對話框旁邊，單位只顯示它在等待機密。有開著對話框的單位立刻算作等待；否則在 Herdr 回報它的 pane 為 `blocked` 期間算作等待，這由 pi 根據 `herdr:blocked` 事件回報。Straw Boss 把 rpiv 的 `rpiv:ask-user:blocked` 轉送進去，每份開著的問卷一次，pi 自己的對話框也一樣（見[被擋住的對話框](#blocked-dialogs)）。

顯示的問題是 session 目前分支上最新未回答的呼叫（對在多個開啟呼叫中被回答的 hook gate，則是它管控的那個呼叫；若多個開啟中的呼叫裡只有一個提問、而且沒有 `secret_drop`，就顯示那個提問，並註明終端機上顯示的可能是別的）；超過 256 KB 的呼叫會從檔案更前面讀取（最多 16 MB，顯示時截短），更長的則說明它太長而無法讀取。

</details>

#### 任何擴充功能的 select 與 confirm

每個擴充功能的 `ctx.ui` 是同一個物件，所以 Straw Boss 包住 `select` 和 `confirm`（`input`、`editor` 和 `custom` 不動，因為那裡可能打入機密）。被包住的呼叫會開 pi 自己的終端機對話框，同時把同一個問題轉送到頁面；先到的答案勝出，另一邊隨即關閉。對話框絕不會變差：無法轉送的呼叫就是原本的呼叫。

<details>
<summary>細節</summary>

每個擴充功能的 `ctx.ui` 是同一個物件，所以 Straw Boss（在 Herdr 裡的每個 pi，子 agent 也一樣）取代它的 `select` 和 `confirm`，而不動 `input`、`editor` 和 `custom`（那裡可能打進 secret）。被包裝的呼叫照原樣開啟 pi 自己的終端機對話框，並在同一次呼叫裡，把對話框以 `straw-boss:ui` 底下的 dialog-contract v1 擁有者身分發布在 pi 的事件匯流排上，所以 bridge、hub 和答案路由把它當成任何擁有者的對話框處理，所有既有的檢查都適用（只有一個開著的對話框、摘要、答案已在途中、`secret_drop` 開著、太長）。

`select` 連同它的選項轉送；`confirm` 則是一個對話框，文字是它的標題、一個空行，再加它的訊息，附上**是**與**否**。第一個答案獲勝，另一邊被關閉：來自頁面的答案透過它的 `signal`（與呼叫者自己的合併）中止終端機的對話框，擴充功能的呼叫以該答案解析（選到的選項，Yes 為 `true`，No 為 `false`），只有一次；在終端機的答案則關閉頁面的對話框（`stale`，已在終端機回答）。

對話框絕不會變得更糟：無法轉送、或轉送啟動失敗的呼叫，就是什麼都沒留下的原始呼叫，拋出或拒絕的對話框則原樣傳遞它的錯誤。

*何時綁定。* 對話框只在剛好有一個工具呼叫進行中時才被轉送，並綁定到那個呼叫（hub 需要它在 session 檔開著的呼叫之中，和 pi-code 的 gate 一樣）；頁面把它寫成「opened while {tool} was running」，因為它可能與那個呼叫無關。沒有呼叫、有兩個以上，或有 `secret_drop` 進行中時，它留在終端機；呼叫的工具有契約擁有者（`robot_hand`）而擁有者什麼都沒轉送時也一樣。頁面顯示的文字中的 Unicode 格式字元（雙向覆寫、零寬標記）以 U+FFFD 畫出。

  只轉送最外層的對話框（`input`、`editor` 和 `custom` 只計數，原樣通過；計數在 `agent_end` 和 pi 更換它的 ui 物件時重設）：在另一個對話框開著時開啟的對話框，會撤回已轉送的那個（頁面無法分辨一個答案會關掉哪個對話框），而它自己不被轉送。超過 100 個選項的 `select`，或標題與選項超過 12,000 個字元的，不轉送。
*擁有者優先。* 有契約擁有者的對話框（`robot_hand`、pi-code 的 gate、`call_tower` 的老闆提問）由它的擁有者轉送，同一個工具呼叫上被攔截的孿生對話框會被丟掉，不論哪個先開。`ask_user_question` 透過 `ctx.ui.custom` 開啟它的問卷，那個沒有被包裝。
*遠端。* 已配對的裝置回答 `select` 和 `confirm` 的方式和這台電腦的頁面相同：轉送的對話框帶 `confirm: true`（由它的摘要區分，所以轉送者無法把其中一種冒充成另一種），每個頁面都顯示 Yes 和 No。機密是例外：沒有任何頁面接受。取消遵循和任何選項相同的規則：已配對的裝置可以取消 select 或 confirm，除非它的每個選項都是 `hereOnly`。
- *生命週期。* 包裝會在它包裝過的 `ui` 物件上做記號，所以載入了套件的多份副本時只會包裝一次。pi 在綁定新的 UI context（模式變更）時會取代該物件，所以記號在 session 啟動時和每次工具呼叫之前檢查，並把包裝放回新的物件上；關閉時，轉送的對話框會被關掉，原始方法也會還原。沒有 UI 的 session 有 pi 共用的 no-op 物件，絕不去動它。

</details>

#### 需要終端機的答案會開啟終端機

```mermaid
flowchart TD
    a["你在頁面上選了<br/>需要終端機的答案"] --> c["終端機卡片開啟"]
    c --> p["放進 pi 輸入列的指令：<br/>送出或取消"]
    c --> n["在新 pane 的指令：<br/>該 pane 自己的畫面"]
    p --> x["這一步結束時<br/>卡片關閉"]
    n --> x
    c --> f["完整終端機<br/>（ssh、vim 之類）"]
```

有些選擇把下一步留在終端機：robot_hand 可以把指令放進 pi 的輸入列，或在新的 Herdr pane 裡執行或輸入。擁有者接受這種答案後，頁面會開一張小的**終端機卡片**放著那條指令，這一步結束時卡片就關閉。需要更多時，**完整終端機**會開出整個終端機。

<details>
<summary>細節</summary>

有些選項把下一步留在終端機：robot_hand 的 *Put it in my prompt*（指令在 pi 的提示字元等著 Enter）、*Type it into a new Herdr pane* 和 *Run it in a new Herdr pane*（在 pi 下方的新 pane 顯示或執行指令；該 pane 會自己關閉，它的輸出以訊息傳回）。選項以可選的 `next` 這樣說明（`"terminal"` 或 `"pane"`，和 `note` 一樣是提示，不納入雜湊）；pi-robot-hand 不送，所以它的 adapter 從它顯示的標籤判讀，自己送的擁有者則保留它自己的。

擁有者接受這類答案時，答案路由的回覆會帶 `then`（來自已儲存對話框的選項，絕不來自請求），頁面在每個檢視中為它開啟**終端機卡片**：一張小卡片，裡面有答案放在那裡的指令（pane 則是它畫面最後四列）、一行附有**隱藏我輸入的內容**切換的輸入，以及一顆按鈕：提示字元中等著的指令是 *Run*（執行），pane 是 *Send Enter*。卡片送出按鍵板送出的內容，走同樣的寫入、受同樣的伺服器檢查。

對 pi 提示字元中的指令，第一次點按會遇到伺服器對指令的確認，卡片把它畫成一對內嵌按鈕，*Send it* 與 *Cancel*（頁面依伺服器的 token 用自己的話；Cancel 取得焦點，所以第二次或按住的 Enter 無法確認）。最後一列以冒號結尾，且在 *password*、*passphrase*、*passcode*、*PIN*、密碼或口令之後時，會自己把該行變成密碼欄位並說明；開關可手動遮住，手動遮住在它所回答的那個 Enter 之後結束。

這個欄位在任何表單之外，送出時清除；提交輸入法候選字的 Enter 不送出任何東西。attach 被拒絕或失敗的卡片可以從它的按鈕重新 attach（不送按鍵），最多每秒一次，持續失敗時倍增到 8 秒，並在這期間說明它正在連線。只是回顯上方顯示的指令的列（一個提示字元，然後是指令）會被省略。

按鍵或鏡像的拒絕，以伺服器的代碼（`no_mirror`、`blocked`、`rate`、`standing`、`not_found` 等）用頁面的語言說明；頁面不認識的代碼則顯示伺服器自己的文字。頁面對每個帶有 `then` 的被接受答案都這樣做，在這台電腦和已配對裝置上都一樣；只有一條規則，沒有 robot_hand 的特例，在一次呼叫中完成（`openThen`，`gui/terminalthen.ts`），每個檢視都從答案的結果到達它（`gui/ask.ts`，所以警示對話框、session 檢視和禪都一樣），任何其他以終端機結束的東西也可以呼叫它。

它交給頁面一個步驟，`{kind: "prompt" | "pane", key, command}`，由檢視只決定卡片擺在哪裡：標準和極客放在覆蓋層的 dock（非互動視窗，手機上是底部的面板，上面開啟的對話框會蓋住它，並立刻關閉把老闆送到那裡的警示對話框），禪則作為它終端機層的卡片模式（用墨色，在頁面中央，右上角有「回到禪」 / *Back to Zen*）。較新答案的卡片取代正在顯示的那張。

**卡片在它的步驟結束時關閉**，依它送出了什麼或它自己的 pane 發生了什麼，絕不依單位的標記：提示字元的卡片在它自己的 Enter 被接受時，pane 的卡片在 pane 結束時（`ended` 畫面、404 或 409 `pane_closed`）；在標準中 × 和 Esc 會關閉它，在禪中則由該層的 Esc Esc 返回。

**完整終端機**開啟卡片出現之前的終端機，用於 ssh、vim 之類：標準的 session 終端機模式或該 pane 的區塊，在禪中則是同一層的完整模式（頁面唯一的終端機，和標準相同的鏡像、按鍵板與鍵盤，只 attach 一次；它取得鍵盤時 Esc 送給它，焦點在該層其他地方時 Esc Esc 返回，沒有別的東西會結束它）。pane 關閉或它的授權結束、提示字元自己的 Enter 被接受，或單位又開始工作時，該層列上有一行安靜的字說明步驟已完成；2.5 秒後該層用 1.5 秒淡出，禪恢復呼吸。在它消失之前於該層點一下、按鍵或捲動，它就會留下，之後老闆用**回到禪**返回。只是開來看的終端機（沒有步驟）會一直留著，直到老闆返回。

禪的*開啟終端機*按鈕（被擋住的提示字元、唯讀對話框）直接開啟那個完整模式，並處於*待命*：單位的第一件工作就是那個步驟的結束，這一點由該列說明。沒有執行中塔台的塔台，在卡片上顯示它的句子而不是各列。標準絕不會從禪造訪，原本在那裡的畫面（項目、同伴或閒置）會照原樣再次顯示。pane 由伺服器找出：答案送出之前先記下該分頁的 pane，答案被接受後，再以猜不到的 id 授予一個新 pane，連同它的終端機 id 一起保存（重複使用的 pane id 會被拒絕），最多 8 個、6 小時。**哪個 pane** 取決於擁有者。

選項說明 `tagged` 的擁有者，會用 Herdr 的 pane token `sb_answer=<the answer's answerId>` 標記它開啟的 pane；伺服器只對分頁中恰好帶有該值的新 pane（3 秒內）授權，不授權給其他任何 pane，不論未標記的 pane 多新，兩個 pane 帶有它則什麼都不授權。不標記的擁有者（pi-robot-hand 0.3.x）則由伺服器依時間判斷：3 秒內恰好一個沒有執行 agent、也沒有 `sb_role` token 的新 pane。

它的殘餘風險是：把 pane 與答案連在一起的只有時間，所以同一分頁中在那個時間窗內單獨出現的 pane（Herdr 還沒偵測到它的 pi 的子 agent 或 `/boss open` 分割、老闆自己的分割、另一個 session 的答案）會被授權，並在 Herdr 回報它的 agent 之前接受裸按鍵（之後授權結束）；Herdr 的偵測可能延遲，這對 pi 沒有量測過。標記的擁有者沒有這種殘餘風險。兩個新 pane（未標記的擁有者）、沒有，或讀不到的版面，都不授權（`then.pane` 為 `null`；卡片說明 Herdr 中開了一個 pane）。

授權絕不會到達執行 agent 或帶有 `sb_role` 的 pane，並在它的 pane 一變成這樣時就結束：下一個按鍵被拒絕（409 `pane_closed`），鏡像每個畫面都重讀該 pane，一旦它成為 pi session 或塔台就不再送出，授權連同它的讀取器一起被丟棄。

`POST /api/panes/<grant>/mirror` 和 `/keys` 對它做鏡像（「裸」讀取器，背後沒有 session）並對它送按鍵（按鍵板的按鍵、組合鍵、打字文字與貼上，受同樣的速率與即時鏡像前提，但沒有 pi session 的防護、探測或確認），對老闆的頁面和已配對的裝置與對 session 的終端機按鍵相同；`hereOnly` 的選項仍然拒絕已配對的裝置。不開啟的：唯讀的對話框（`secret_drop`、同時多個對話框、太長的）保留它的**顯示終端機**連結，不會自己開啟任何東西，而「未確認」或「另一個答案在途中」的結果，在面板中提供**再次確認**，終端機檢視會把它隱藏。

- **一鍵送出提示字元。** 當選項把 shell 指令放進 session 的提示字元時（robot_hand 把它放成 `! <command>`），伺服器為該答案保留一次點按的授權（答案 id、session、它自己的隨機 nonce，以及 `! <command>` 這一行的 MAC），而 `then` 說 `run: true`。卡片的「執行」以 `run: <answer id>` 送出它的 Enter。

  只有對那個 Enter，伺服器才會連同探測把授權的 nonce 交給 session 的 bridge，而 bridge 對 `command` 草稿回答 HMAC-SHA-256(nonce, 它的提示字元行)（沒有 `run` 的 Enter 不帶 nonce，所以不會為它產生草稿的 MAC；草稿本身絕不離開，但在本機 intercom broker 上、同時看到那一個 Enter 的 nonce 與 MAC 的監聽者，仍可以對短指令測試猜測）。只有 MAC 等於該指令的 MAC 時，Enter 才通過 `command` 確認。

  **`run` 的 Enter 絕不會送出不是那個指令的一行：** 被編輯、清空，或變成文字或結束型指令的提示字元，不論編輯器是在哪裡讀到的，都會被拒絕（`run_changed`，什麼都不送）；唯一改為要求確認的情況，是來自不送 MAC 的 bridge（較舊的）的 `command` 行。結束型指令（/reload、/quit 等）和讀不到的編輯器，不論 MAC 為何仍會詢問。**一鍵只涵蓋沒有可補全 token 的 `! ` 行。**

  含有 pi 補全選單可能在其上開啟的 token（`/` 路徑或 pi 指令、`~`、`@`、`#`、引號、以 `.` 開頭的 token，或結尾的空格）的指令，得不到一鍵：選單可能在行不變的情況下開著，而對 `/` token，Enter 這時會提交選單的選項。

  殘餘風險：在一個單純的字（`ls foo`）上按 Tab 之後，沒有任何規則能把它和指令字區分，選單可能是開著的；一鍵的 Enter 這時只會填入選項而不執行任何東西，授權用掉了，卡片像指令執行了一樣關閉，被改過的行留在提示字元裡等著。pi 不告訴擴充功能它的選單是否開著，所以探測看不到。它的 Enter 保留確認，而 `then` 沒有 `run`。

  授權只回答一次，不論它回答什麼，屬於它的 session，2 分鐘後過期；被改過的行、另一個 session 的或未知／重播的答案 id，以及過期的授權，會以 `run_changed`、`run_unknown`、`run_expired` 被拒絕（用頁面的話說明），下一個不帶 `run` 的 Enter 則照常要求確認。只有 pane 的答案、沒有 `next` 的選項，或擁有者沒有接受的答案，不留下授權。只保存或記錄 MAC。

</details>

#### 等你回答的問題

每一個問老闆的問題都會記下來，讓老闆知道是誰在等他、在哪裡等（[規格](specs/2026-11-28-boss-asks.md)；老闆 2026-11-28）。sb server 把每一題存成一筆 Ask，放在它自己那個 slot 的資料夾（預設 Herdr 是 `<state>/asks/`，其他 Herdr 是 `<state>/servers/<hash>/asks/`，所以不會有兩個 Herdr server 寫同一份），一題一個檔，以 rename 寫入，伺服器重啟後還在。`call_tower` 的 boss 問題會開一筆阻塞的 Ask：第一個合格的答案勝出，不論老闆是在 pane、這台電腦的頁面，還是配對的手機上回答（session 的對話面板，或 `POST api/asks/<id>/answer`），其他地方隨之關閉；晚到的答案得到 409，並說明已在哪裡答過；同一個 answer id 重送，會重播第一次的結果。按 Esc、turn 被中止或 auto mode 開始時會關閉這筆 Ask；如果那時已經有答案勝出，就以那個答案為結果。Ask 開好之後，答案或關閉請求沒有收到回覆，會用同一個 id 重送；工具呼叫已經結束的 Ask，即使發問者還在網路上也會關閉。sb 只看得到、不歸它管的問題會鏡像成 Ask，但不從原擁有者手上接走：塔台記憶裡開著的等待卡（主塔台的也算）、隊友的等待放上老闆清單的卡，以及在等 `ask_user_question` 或 `ask_user` 的單位。原擁有者撤下問題，或發問者離開網路時，鏡像就關閉。每筆 Ask 在第一次記錄時綁定它卡住的 todo：明確的 `boss.item` 或 `item`；子代理的問題綁到發起它的那一方、綁著這次執行的 todo（綁定須仍屬於該 todo 目前的 owner）；都沒有，就綁發問者進行中的 todo。

單位的圓牌上有一個金色小標，寫著它開著幾題 Ask（等待卡算在發起者身上，隊友的算在塔台上）；主塔台頁和工作區頁只列出該頁尚未以等待卡顯示的問題（Q3 · 要你決定 · 主旨 · 發問者 · 位置 · 7 分鐘）。點一下會打開它的卡片，沒有卡片就打開發問者的通訊；**終端機**會打開發問者的 pane。在 pi 裡，`/boss asks` 列出所有待答問題，這個 session 和它的子代理排前面，並寫出每一題卡住哪個 todo（server 沒有回應時會直說；清單來自[舊的讀取](#a-slow-reading-of-the-net)時，也會說有多舊）；每個在 pane 裡的 session 也會在 `pi.events` 上回應 `straw-boss:ask-rows:v1`，讓 pi-todo-ledger 把一列畫在它卡住的 todo 底下，或放進自己的一組；等待卡的列以 `W<n>` 和 `/boss wait` 開頭，並跟著卡片走；超過 45 秒沒有得到 server 確認的列會被撤掉。

#### 通知

通知一經開啟就算讀過：它們沒有稍後，關閉一則也不會把它放回佇列。它們與需要你處理的東西分開等著，放在標頭的**通知 N** 按鈕底下：它會開啟已完成或失敗單位的清單，每個附上它的基地和最後一行；點一列會前往該單位的通訊畫面並清除它，**全部清除**則清除每一則（問題仍在，等著回答）。

<details>
<summary>細節</summary>

pane 已關閉的已完成單位，以及pi-herdr-agents 記錄為完成的子 agent（它的 `subagent-activity` 檔中的 `phase: "done"`，即使它的 pane 仍在執行 pi），在它的聲音和提醒之後會自己從清單清除：它的父層有結果。地圖仍會把已完成的子 agent 顯示十分鐘。

</details>

#### 放大

警示對話框的 ⤢ 會把對話框停靠區變成視窗中央一個寬面板，適合長的問題；⤡ 則放回去。這個選擇依瀏覽器保存。

<details>
<summary>細節</summary>

警示對話框在 × 旁邊的 ⤢ 會把對話框 dock 變成視窗中央一個寬的面板（最寬 880 px，幾乎和視窗一樣高），供長的問題使用；⤡ 放回去。這個選擇按瀏覽器保存（`sb.dialog-wide`），所以下一個對話框以同樣的大小開啟。手機沒有放大：它的對話框本來就佔滿寬度。三個按鍵驅動對話框：**Space** 開啟下一則警示，和標頭的警示按鈕一樣，**F** 按下最上層對話框的 ⤢ 或 ⤡，**Escape** 關閉最上層對話框。你在打字時（輸入欄位、輸入框及它的 `/` 選單、終端機的按鍵接收器）、按住 Ctrl、Alt 或 ⌘ 時、輸入法組字時，或確認對話框、圖片檢視器或彈出視窗開著時，頁面不處理按鍵；答案選項上的 Space（它會選取或切換），或你用鍵盤把焦點移到的按鈕或連結上的 Space，則保留它自己的啟用行為。

被滑鼠留下焦點的按鈕或連結（點擊之後的標誌）不會扣住 Space：它仍會開啟下一個警示。沒有作用的按鍵（沒有排隊時的 Space、沒有對話框時的 F）不會被攔下，所以頁面照常捲動。

</details>

### 單位頁面顯示的內容

#### 文件

用 pi-better-show 顯示文件的 session，會把文件列在它檔案的**文件**底下，點一下就在目前檢視旁開成一格。在 ADE，每個 `show_doc` 呼叫裡的文件在對話中也各有一張卡片，寫著檔名、agent 的理由和**打開來看**，按下會在面板裡打開。session 裡是 pi-better-show 0.15.0 以上時，只要 session 還列著這份文件，它在這裡和已配對手機上都讀得到，即使電腦上的瀏覽器分頁已經關掉。HTML 文件在沒有腳本的沙盒框裡執行；文字文件以唯讀方式顯示。

<details>
<summary>細節</summary>

用 [pi-better-show](https://www.npmjs.com/package/pi-better-show) 0.1.0 或更新版本顯示文件的 session（`show_doc`，或自行開啟的 Mini SDD 規格），會在 2 秒內把它們列在它的檔案的**文件**之下，而單位 token 上的羊皮紙徽章會計算仍顯示在它終端機畫面上的文件數（塔台只在它的檔案中列出）。在該 session 的通訊畫面上，到達的文件會在紀錄旁以並排區塊開啟且不取得焦點，除非已經開了四個區塊（它絕不會擠掉你開啟的）；在其他任何地方（地圖、基地、另一個 session）只有徽章改變，而在有文件的 session 上開啟的頁面則一個都不開。Straw Boss 仍會列出來自已封存的 pi-herdr-doc-review 的文件；只有 pi-better-show 會把互動 Markdown 區塊的答案送回文件的擁有者。

只要有伺服器在接收某個 session 的文件，該 session 的 bridge 就告訴 pi-better-show（`better-show:reader`），pi-better-show 0.15.0 以上便在所有分頁關閉後仍保持它的頁面伺服器運作。`show_doc` 照舊打開瀏覽器分頁。session 結束，或伺服器消失滿一分鐘時，bridge 會收回這個通知；伺服器回來時再通知一次。較舊的 pi-better-show 會忽略這則訊息：它的文件只有在電腦上還開著分頁時才能在這裡讀，否則頁面會說那份文件的頁面已經在電腦上關掉。

管理介面用內建的 pi-better-show 0.15.0 顯示 Markdown 區塊。
填寫多題表單（`form`）時，按下「送出全部答案」前都可以修改，答案只留在本機。
如果選項送出的值與標籤不同，sb 會先顯示實際送出的文字，等你確認後才傳送。
在獨立的 `options` 區塊按「選擇並送出」，就會立刻送出該選項，不會再請你確認。

在檔案中點擊會開啟一個，`show_doc` 卡片上的**在旁開啟**在它的文件被列出時也會（較舊的卡片維持文字）。在 ADE 則由卡片上的**打開來看**開啟，不在清單上的文件會在原處說明；圖片只在電腦上打開，你在操作的那台電腦上的文件也是。位於 session 資料夾和家目錄之外的文件只用檔名列出：只有 agent 的理由也吻合、而且沒有其他列出的文件也吻合時，卡片才提供打開，所以不會誤開另一個同名檔案。Markdown 文件會顯示它自己資料夾裡的圖片；點一下圖片會放大，並可切換到文件裡的其他圖片。HTML 文件是沒有腳本的 sandbox 框架：頁面的屬性與伺服器的政策都讓它成為不透明的 origin，所以它不執行任何腳本、不能讀取 API 或 cookie，只從它自己的目錄載入圖片、樣式表和字型。它的連結在新分頁開啟，而帶有 `action="cgi-bin:pi-answer"` 的表單，回答 session 的方式與 Chawan 提交完全相同（由擁有者送達）：每次頁面檢視只能送出一次，所以**上一頁**再送出會顯示「Already sent」，**重新載入**則再送一次。

答案放在 GET 的 URL 裡，和 Chawan 一樣，並留在瀏覽器的歷史中：不要把 secret 放進文件表單。**在新分頁開啟**顯示同一個沙箱頁面。文字文件以唯讀方式轉譯，`.md` 為 markdown，其他為純文字。擁有者回報新的修訂版時，正在顯示的區塊會重新載入，隱藏的（另一個區塊分頁）會說明並在顯示時載入；在它的 session 中被關閉的文件，或已結束的 session，會讓它的區塊顯示它已不在清單中。

電腦忙到無法在時限內交出文件時，頁面會說文件還開著，並提供**再載入一次**；這時送出的回答不會送達，頁面會請你再送一次。

一個 session 最多列出 32 份文件。太大而無法放進對話框頻道的清單只保留最新的（檔案會說明較舊的沒列出來），而文件絕不會扣住它的對話框。

</details>

#### 檔案

在輸入框貼上、拖放，或用 **+** 挑選的檔案，會以它的位元組 POST 到 `sessions/<key>/upload`，受和打字輸入相同的 origin 與 CSRF 檢查（已配對的手機也一樣），最多 20 MB。伺服器把它存在暫存目錄的 `pi-straw-boss-uploads` 之下（資料夾 700，檔案 600），名稱經過清理，頁面把路徑放進游標所在處的訊息中，就像貼進 pi 終端機的圖片會變成暫存檔路徑那樣；session 用它自己的工具讀取它。文字則以文字貼上。

#### 提醒與音效

設定頁（這個裝置）上有兩個開關，各是一顆標示清楚、以文字顯示開或關的按鈕，按瀏覽器存在 `localStorage`：提醒（預設開）和音效（預設關，所以開啟的頁面不會發出聲音；音效其實是兩個開關，音效與背景音，在下一則說明）。它們作用在 snapshot 所引發的警示：單位轉為等待回答、轉為錯誤，或已完成。

<details>
<summary>細節</summary>

提醒是系統通知（問題的可能發出嗶聲；失敗或完成的則無聲，是安靜的通知），只在頁面隱藏或沒有焦點時發出，每個警示一則，以單位標記，點擊會把頁面帶到那個單位；有焦點的頁面本來就顯示警示佇列。第一次按提醒會請求瀏覽器的權限；在獲得授權之前，開關顯示琥珀色，瀏覽器封鎖時顯示紅色。音效只給等你處理的事（老闆，2026-11-24）：一批裡有問題、待決的對話框或信任提問時，播放一次問題片段；完成或失敗不播任何片段（系統通知照樣無聲，頁面上的通知照樣留著）；這個片段是 `marimba.mp3`，卡斯伯音效庫的一聲馬林巴（不是 MIT；見 NOTICE.md），打包成帶雜湊的 MP3 檔，在第一次播放時才取得。補給板不發出聲音。

音效有 0 到 100 的音量（預設 60，以 `sb.volume` 存在 `localStorage`），底下有試聽按鈕；每次變更都會播放問題片段。裝置的偏好設定存放在同一處；另一個分頁的音效開關或音量會立刻套用到開著的頁面。這些片段透過 Web Audio 以音量的平方播放（響度跟隨平方，而且 iPhone 會忽略 audio 元素的 `volume`）。兩者都跟隨每個 snapshot，包括隱藏頁面的，並透過它們自己對聽過什麼的記錄：警示佇列的記錄只在頁面顯示時才前進，所以它仍會把隱藏期間到達的排入佇列。頁面開啟時已經在等待的，兩者都不發出。

</details>

#### 音效與背景音

設定頁的一個音效開關和音量變成兩個，在*這個裝置*之下各有自己的開關和音量：**音效**（事件的提示：標準與佈景主題的問題片段，需要你處理的新連線通知的鈴聲，禪的缽聲與敲擊聲）和**背景音**（在頁面底下播放的：禪的音樂、鴉閣的雨聲和雷聲，以及繪本在地圖和總塔頁播放的鳥鳴（日間）或蟋蟀聲（夜間））。兩者預設都關。繪本遇到問題時會響一聲拇指琴；禪的角落選單和它的調色盤也都帶有兩者（各一個開關和兩段音量調整）。

<details>
<summary>細節</summary>

音量是 0 到 100（預設 60），以平方的形式只作為它那一類的增益進入頁面的音訊核心；每個開關只由它那一類的來源檢查，所以關掉音效會讓提示音靜音、雨聲還在，關掉背景音則讓雨聲、雷聲和音樂靜音、提示音還在。音效有試聽按鈕，並在開啟或放開音量時播放問題片段；背景音沒有樣本，因為它播放的東西本來就聽得到。

舊的 `sb.sound` 和 `sb.volume` 在某一類沒有自己儲存的值時，被當作兩類的起點讀取（舊的開是兩者都開、用舊的音量，舊的關是兩者都關），而且絕不寫入，所以同一個瀏覽器上較舊的頁面仍讀它自己的。

</details>

#### 圖片

使用者訊息或工具結果中的圖片（png、jpeg、gif 或 webp，如 pi 存在 session 檔中的）在對話中顯示為縮圖：在訊息下方，或在工具卡片下方，不論它是開著或關著。頁面從 `api/image/<key>/<entry id>/<n>` 載入每一張，它讀取那一筆項目並以圖片的位元組回答，快取一天，因為項目絕不改變；歷史本身只帶數量。縮圖開啟燈箱：圖片縮放到符合螢幕，點按則顯示它自己的尺寸，← → 或方向鍵切換同一則訊息的其他圖片，可按 Escape、點 ×、點圖片旁的空白處，或在縮放至符合螢幕的圖片上向下滑來關閉。

#### 排隊中的訊息

```mermaid
flowchart TD
    t["agent 工作時你打字"] --> q["pi 的佇列：<br/>引導或後續"]
    q --> b["對話下方變淡的氣泡"]
    b --> e["編輯：把整個佇列<br/>取回輸入框"]
    q --> n["某個 turn 取走它們"]
```

agent 工作時打的內容會在 pi 的佇列裡等著：引導訊息在 agent 的下一個 turn 到達，後續訊息在這次執行結束時到達。session 檢視在對話下方把它們顯示為變淡的氣泡，直到某個 turn 取走；**編輯**會把整個佇列取回輸入框。底下是這次取回如何保持安全的細節。

<details>
<summary>細節</summary>

agent 工作時打的內容會在 pi 的佇列裡等著：引導訊息在 agent 的下一個 turn 到達它，後續訊息在這次執行結束時到達。session 檢視在對話下方把它們顯示為變淡的氣泡，標示為引導或後續，直到某個 turn 取走它們。pi 只告訴擴充功能有沒有訊息在等，所以每個 session 的對話框 bridge 記下它看到到達的訊息，並在對應的使用者訊息開始時移除一則（文字相同的那則，否則最舊的）；pi 用別的方式（Esc、它的取回按鍵）清空的佇列，會在 bridge 下一次檢查時清除，2 秒內。

bridge 連同對話框轉送最舊的五則，每則截到 200 字元。每個排隊中的列最多顯示三行，以省略號截斷；被截斷的列點擊、按 Enter 或 Space 會展開成完整文字，再按一次收回。**編輯**（佇列下方的一顆按鈕，附提示說明所有排隊的訊息會合成一段文字取回，已經送達的無法取回）把整個佇列取回輸入框。

它就是 pi 自己的取回按鍵（`app.message.dequeue`）：Alt+Up，但在 pi 使用它的 Windows 按鍵綁定的地方（Windows，以及 WSL 下的 Linux）是 Alt+Q，或使用者的 `keybindings.json` 綁定的按鍵。pi 讓擴充功能讀取它的即時按鍵綁定，卻不讓它執行這個動作，所以在 pi 內執行的 session bridge 說出該按鍵：pi 對它的即時綁定中，伺服器願意按的第一個（一個 Alt 或 Ctrl 組合鍵，絕不是 Ctrl+C、Ctrl+D 或 Ctrl+Z）；即時管理器沒有這個 id 時，改讀 `<agent dir>/keybindings.json`（讀法和 pi 相同，無效的值整個丟掉），否則用平台的預設值。伺服器對同一份清單再檢查一次，然後送出。

這個鍵會清空每個佇列，並把 steering 訊息，然後是 follow-up，以空行連接，放在 pi 的編輯器原本內容的前面。頁面為每次取回產生一個 id（存在分頁的 `sessionStorage` 中，直到某個答案結案），並 POST 到 `POST …/sessions/<key>/dequeue`（從這台電腦的頁面和已配對的裝置都一樣，不需要鏡像，因為打字也不需要）。

伺服器先問 session 的 bridge（有沒有東西排隊、編輯器裡有什麼、bridge 自己的鏡像說排了什麼），只有在有東西時才把那個按鍵送到 pane（送之前再看一次 pane，所以這期間改變的 session 不會收到按鍵），然後再問一次（最多等 1.5 秒讓佇列清空，讀取編輯器，檢查草稿前面的東西恰好就是鏡像的訊息，先引導再後續，把草稿放回去，只交出訊息）。

終端機的草稿絕不離開 session：草稿前面任何不是恰好等於鏡像訊息的東西（開始與按鍵之間在終端機打的文字、pi 展開過的訊息，例如 `/template` 或 `/skill:`、被擴充功能改寫的）都會被以 `changed` 拒絕，訊息連同草稿留在 pi 的編輯器中。pi 自己的還原會忘記草稿中貼上區塊的內容（只留下它的標記）；此時 bridge 把編輯器設成這些訊息加上完整的草稿，貼上的內容放回原處。

hub 告訴 `finish` 它的期限（從請求起 2.5 秒，用這台機器的時鐘）並等 4 秒；超過期限減 0.3 秒後，bridge 什麼都不清，所以訊息留在 pi 的編輯器中，答案是 `not_cleared`。交出的訊息在 bridge 中以取回的 id 保留十分鐘：同一個 id 再問一次（答案遺失了：頁面離開、網路中斷、頁面重新載入）不用按鍵就會拿到它們，所以再按一次「編輯」就能取回。

頁面把回覆放在它的框裡原有內容之前，或在它的輸入框已不在時，放在該 session 已儲存草稿之前（輸入框回來時附上一則說明），所以沒有東西取決於輸入框是否掛載；pi 的編輯器保留它自己的草稿，不再持有這些訊息，所以從頁面送出不會重複它們。

空的佇列不送按鍵（`{empty: true}`，「nothing is queued any more」），在檢查與按鍵之間被送達的佇列給出同樣的答案，而對話框等待時的按下，與任何按鍵一樣被拒絕，只有 Escape 除外，且在 `link_request` 開著時，來自已配對裝置的也被拒絕（403 `local_only`，在按鍵之前再檢查一次）。

讓訊息留在 pi 編輯器中的拒絕會這樣說明：pi 的 dequeue 鍵只綁定到頁面不會送的按鍵（`no_key`，什麼都沒送）、pi 沒有取回它的佇列（訊息指名送出的那個鍵，它可能不是它的 dequeue 鍵；較舊的 bridge 不指名任何鍵，伺服器於是送出它平台的預設）、編輯器中途改變了、文字超過 12,000 位元組、編輯器無法清空（當它也會留在編輯器中時，不交出任何東西），或按鍵送出後取回逾時（`stale`）。沒有 `pull` 的 bridge（該 session 中較舊的 pi-straw-boss）不回答，頁面說明它不確定。使用者開啟的列按 session 和按列記住（相同列中的第 n 個分開計算）。

</details>

#### Monitor

session 來自 [pi-todo-monitor](https://www.npmjs.com/package/pi-todo-monitor) 或 [pi-loop-monitor](https://www.npmjs.com/package/pi-loop-monitor) 的背景 monitor（`MonitorCreate`）顯示在它的 todo 之下：收合時是有幾個在執行、幾個失敗，以及最新執行中那個的最後一行輸出；展開時是每個 monitor（最新的在前，執行中的在已結束的之前，最多六個），附上它的描述或指令、它的狀態（執行中、已完成、失敗、沒有輸出而停止，或已停止）、它的結束碼、它的行數和它的最後一行。每個 session 的對話框 bridge 監聽監控套件在 session 匯流排上發出的事件（`monitor:started`、每 2 秒最多轉送一次的 `monitor:output`、`monitor:finished`），去掉終端機跳脫序列和控制字元，把文字截到 160 個字元，並連同它的對話框轉送清單；已結束的 monitor 會在清單上保留 15 分鐘。

<details>
<summary>細節</summary>

這份清單是唯讀的。要停止監控，請在所屬的工作階段使用 `MonitorStop`。失敗（結束碼不是 0）或沉默（被它的閒置逾時停止）的 monitor 會發出它自己的錯誤通知，與它單位的狀態分開（它歸在通知之下，而不是標頭的警示）：它的對話框指名這個 monitor，而開啟通訊、它的對話、它的終端機和提醒的點擊都前往該單位。完成或被停止的 monitor 不發出任何東西。當 session 不再列出該 monitor 時，警示離開佇列。

</details>

#### 指揮中

自身閒置、但它的某個子 agent 正在工作、等待或指揮中，或它的某個 monitor 正在執行的單位，會顯示它自己的標記，**指揮中**（zh-TW 指揮中），而不是閒置。它自己的狀態優先：工作和等待維持原樣，已完成的子 agent 不算數。這對主 agent、聊天者、塔台，或任何有子 agent 或 monitor 的單位都成立，在塔台儀表板和瀏覽器檢視中皆然（由伺服器決定；monitor 還會保留紅色的「看著 monitor」備註）。

<details>
<summary>細節</summary>

它有自己的顏色（紫羅蘭）、符號（`◈`，一顆菱形）和呼吸般的光暈，出現在地圖上單位的名牌、檔案、小隊的 token、通訊畫面標頭，以及 HUD 的指揮中數字上（在 `prefers-reduced-motion` 下和頁面靜止後不再動），圖例裡也有一行。含有指揮中單位的基地或小隊把它彙總為工作中（它的子 agent 本來就在工作；只看著 monitor 的單位會讓它的基地變成工作中）；HUD 和統計把每個標記各自計算，所以工作中不包含指揮中。

警示佇列把指揮中當作工作中：它不引發任何警示。pi-herdr-agents 記錄為已完成、但它的 pi 還活著且有 monitor 在執行的子 agent 還沒有完成：它不是 `ended`，所以顯示為指揮中（備註：看著 monitor）而不是完成，沒有移除按鈕，不在「移除已完成」之內（伺服器也拒絕移除它），也不引發完成通知。monitor 停止且 pi 閒置時，它又回到完成。

任何單位，不論是不是子 agent，只要它的 pi 還活著，都一樣：在 monitor 執行期間被 Herdr 標為完成時，它顯示為指揮中而不是完成，在 monitor 停止之前不引發完成通知或完成音效。塔台自己的 TUI 儀表板沒有 monitor 的資料（monitor 只到達托管 GUI 的 session），所以它對這樣的單位的字符不變。

</details>

#### Todo

用 [pi-todo-ledger](https://github.com/wayne930242/pi-todo-ledger) 或 [@juicesharp/rpiv-todo](https://www.npmjs.com/package/@juicesharp/rpiv-todo) 維護 todo 清單的 session，會把它顯示在輸入框上方：收合時是 `Todos done/total` 和進行中的任務，展開時是每個任務（○ 等待、◐ 進行中、✓ 完成；已刪除的不列出）。伺服器從 session 檔讀取它，和讀取歷史一樣：從目前分支上最近一份有效的 `todo/v1` 快照開始，依序套用後續最多 31 筆 `todo/delta-v1` 變更（它勝過任何 rpiv-todo 紀錄，無效的會被略過），否則是最新的 `rpiv-todo-state` 項目，再否則是最新 `todo` 結果的 details（這些項目出現之前的 session），隨歷史的第一頁、每次重設，以及每個加入 snapshot 的變更一起送出。終端機模式把它隱藏，因為 pi 自己的小工具在那裡顯示它。

### 關閉、開啟與信任

#### 關閉

```mermaid
flowchart TD
    q["在單位、小隊或基地上按關掉"] --> a["先詢問"]
    a --> b["詢問每個 agent 的 bridge<br/>是否退出，pane 保留"]
    b --> r{"有拒絕<br/>或沒回應？"}
    r -->|"是"| k["什麼都不關"]
    r -->|"否"| c["分頁或工作區關閉"]
```

在單位、小隊或基地上按**關掉**會先詢問，再請每個 session 自己的 bridge 退出，和 `/boss close` 一樣。只要有一個拒絕或沒回應就什麼都不關；每個 agent 都離開後，分頁或工作區才關閉。已完成的子 agent 改用 **Dismiss**。

<details>
<summary>細節</summary>

地圖上、基地、小隊或單位上的**關掉**（不含子 agent：由啟動它的單位關閉），以及基地名稱下方只關掉塔台的**關掉塔台**，會先詢問。× 只關閉對話框。關掉也出現在單位自己的通訊畫面標頭，桌面和手機都一樣：就是地圖上該單位的同一顆按鈕（塔台的是關掉塔台），只在地圖顯示它的地方才顯示（子 agent、已完成子 agent 的移除，或頁面無法控制的單位都不顯示），確認、請求和拒絕都相同；取消或被拒絕時留在通訊畫面，關掉成功則回到該單位的基地。

接著它對基地 POST `close/all`（基地的關掉會先像 `/boss close all` 一樣檢查，只要有執行中的東西會遺失，就會連同所有原因一併拒絕）、`close/tab` 或 `close/unit`。關閉是每個 session 自己的事：伺服器請 session 的 bridge 像 `/boss close` 那樣讓它結束（pi 的 `shutdown`，原因 `quit`，所以它的 token 清除，而塔台的結束會把主 agent 降為聊天者）。

sb server 所執行的塔台（塔台服務）沒有 pi，也沒有可詢問的 bridge：它的**關掉塔台**POST 同樣的 `close/unit`，伺服器像 `close-tower` 那樣結束該服務（關掉它的常駐 pane，絕不關分頁：老闆在那裡切出的 pane 會留著，ally run 的 pane 隨它們的 run 關掉，分頁沒有 pane 時由 Herdr 關掉；token 隨 `sb_tower_quit=<members>` 消失，基地的主 agent 變成聊天者）；小隊或基地被關閉時，不詢問那個身分，也不詢問服務 pane 中執行的 pi（老闆對話或事件 run），而服務隨分頁或工作區結束（正在工作的執行的 pi 仍會拒絕基地的關掉）。

沒有回答的 session 會在對話框中被告知，並提示它可能執行較舊的 pi-straw-boss（對它 `/reload`）。pi 結束後，單位隨即從一個脫離的行程關閉它自己的 pane。在關掉之前，session 會用 token `sb_closing` 標記它的 pane（TTL 10 分鐘，session 絕不清除）：pi 還在關閉時它就離開 intercom，而 Herdr 仍列為沒有 session 的 pi 的 pane，在那幾秒會顯示成「網之外」下一張已完成的未加入 pi 的綠色卡片，所以網會把帶有這個 token 的 pane 排除在外，被關掉的主 agent 從它的分頁直接消失。

對小隊或基地，其中網的每個 agent（主 agent、聊天者和基地的塔台）都被詢問，並保留它的 pane；一次拒絕或沉默就什麼都不關，30 秒後仍在執行的 agent 會讓小隊或基地保持開啟，否則分頁或工作區連同裡面剩下的東西（shell、子 agent）一起關閉。

已完成的子 agent 有**移除**而不是關掉（它會在每個頁面隱藏它，直到它離開網），位置列中 HUD 下方的**移除已完成**（n）則經由同一條路徑一次隱藏網上每個已完成的子 agent（按鈕只在有已完成的子 agent 時顯示，這台電腦的頁面和已配對裝置的頁面都一樣）。盟友 box 的已完成子 agent 也一併隱藏，各用自己的 key，與該列的「移除」相同（伺服器的 `all` 不會到 box，否則會隱藏那裡每個團隊的已完成單位），而且只計入連線中且列出 `dismiss` 的 box 的子 agent；手機的左窗格也有它，在底部、緊貼在「回到地圖」上方，拇指碰得到兩者。顯示著被關閉內容的頁面會上移到剩下的東西：從被關閉的基地到地圖，從被關閉的小隊或單位的通訊畫面到它的基地。

</details>

#### 開啟 agent

```mermaid
flowchart LR
    f["選資料夾"] --> c["建立"] --> s["啟動"] --> j["加入"] --> d["送達"]
```

**+ New base** 在你選的資料夾開一個 Herdr 工作區，裡面有一位聊天者、沒有塔台；**+ Chatter** 和 **+ Main** 則在新分頁多開一個 agent。頁面會顯示開啟的各步驟（建立、啟動、加入，有第一則訊息時還有送達），伺服器強制執行的規則和指令相同。

<details>
<summary>細節</summary>

**＋新基地**是地圖上最後一張卡片，它在你挑選的資料夾中開啟一個 Herdr 工作區，第一個分頁有一個聊天者，沒有塔台：基地絕不是空的，開啟失敗時會再把工作區關掉。沒有塔台的基地只接受聊天者：基地上的 **＋聊天者**在挑選的資料夾中的新分頁開啟一個，而在小隊上則把一個分割進該小隊的分頁，在它主 agent 的資料夾（或它第一個 pane 的資料夾）。它的塔台依塔台的規則開啟，絕不從頁面開。

有塔台的基地只接受主 agent：**＋主 agent** 在挑選的資料夾中的新分頁開啟一個，而且它一加入就自己升任；塔台自己的通訊畫面在它的標頭帶有同樣的 **＋主 agent**（手機和桌面都一樣），它為塔台的基地開啟那個區塊，並前往新主 agent 的通訊畫面。每個表單都可以帶一則可選的第一則訊息，在新 agent 加入後打給它。

資料夾以 Finder 風格的欄位挑選：有主目錄、桌面、文件，以及開著的基地所在的資料夾等捷徑；選取資料夾的每一層各有一欄，方向鍵在其間移動（欄內上下、欄間左右、Enter 選定）；有上一頁與下一頁的麵包屑；以及**新資料夾**，它在選取的資料夾內建立一個資料夾（單純可見的名稱，沒有分隔符號、沒有開頭的點、不含 Windows 拒絕的字元；已存在的就只是選取它）並選取它。選取資料夾的真實路徑一律顯示，基地的名稱預設為資料夾本身的名稱，直到被改打。

單位開啟時，區塊以部署面板取代表單：伺服器在 `open/progress` 以頁面隨開啟一起送出的 id 回報開啟的步驟（建立、啟動、加入，有第一則訊息時還有遞送），頁面每秒輪詢兩次，執行中步驟的計時會跳動，完成的開啟會閃現「unit ready」（無聲：完成不播片段），然後頁面前往新單位；失敗時會指出它失敗的步驟和伺服器的理由，**回到表單**則回到原樣的表單。

伺服器強制同樣的規則（基地在它的塔台 session 存活時算作有塔台），讓挑選器留在主目錄內、不進隱藏的資料夾（開頭的點在各處都會隱藏；Windows 上還有 Hidden 或 System 檔案屬性，全新的設定檔會把它放在 AppData 和舊的相容性 junction，例如 Application Data、Cookies、My Documents 與在地化的開始功能表：它們不列出、不可挑選、不能在其中建立，也不能經由經過其中之一的路徑抵達；所列資料夾的屬性用一次 `cmd.exe` 呼叫（`dir /a:h` 和 `/a:s`）讀取並保留 10 秒，資料夾讀不了時，請求會帶著理由失敗，而不是憑猜測列出），一次只執行一個開啟（整個伺服器行程共用一把鎖，所以 GUI 在其中停止再啟動、或 token 輪替，都不會讓重試和仍在加入中的開啟並行：重試會被告知 429 `busy`），並在開啟失敗時關閉它建立的東西。

帶有 `deploy` id 的 `open/base`，在工作區一建立就會被記錄下來（它建立的工作區、分頁和 pane、它的資料夾與標籤，以及第一則訊息進行到哪裡；最近 64 個 id），所以這個 id 在伺服器重啟後仍然有效：用同一個 id 重複請求，會找到那個工作區並用它回答，它的 pi 還沒加入就等它加入，而且不會為該資料夾建立第二個工作區。

Herdr 會重用已關閉工作區的 id，所以記錄只在它的工作區還開著、記錄的 pane 還在而且在記錄的資料夾中執行、而且重複請求指名同一個資料夾時才算數。沒有回報資料夾的 pane（Herdr 的 `cwd` 是可選的，Windows 的 pane 在剛啟動時可能不回報）只在記錄的工作區 id、pane id 和工作區標籤全都仍然相符時才算數；更弱的條件一律丟掉記錄，因為錯的工作區比重複的更糟。有回報但不同的資料夾會讓記錄過期。被丟掉的記錄讓重複請求成為一次新的開啟（每個帶 id 的 `open/base` 也會忘掉工作區已不在的記錄）。

第一則訊息按 id 保存為 `none`（這次開啟沒有）、`pending`（從未嘗試）、`sending`（在呼叫打出它之前設定）和 `sent`。重複請求只在 `none` 或 `pending` 時打出它，這是伺服器在 join 期間重新啟動的情況；在 `sending` 或 `sent` 時它絕不再打。有訊息的 `open/base` 的回覆和重複請求的回覆帶有 `delivery`：`sent`（由這次呼叫打出，或由完成的較早一次打出）、`unknown`（較早的一次開始打它，而伺服器無法判斷它是否到達），或 `not_sent`（較早的一次有一則從未打出的訊息，而這次呼叫沒有帶訊息）；`open/progress` 在開啟完成後帶有同樣的 `delivery`，而重複請求的 `deliver` 步驟在每種情況下都是完成的，所以完成的開啟絕不顯示待處理的步驟。

沒有到達的第一則訊息（502 `prompt_failed`，或對無法打字的伺服器 503 `unavailable`）會留下工作區和它已加入的 pi，並保留該 id，所以重複請求會找到它，不會建立第二個基地；在第一則訊息打出之前就拋出的開啟（pi 從未加入，或記錄無法寫入）會關閉工作區並釋放該 id。自己的 pi 沒有加入的重複請求會在 `join` 失敗（502 `open_failed`），並留下工作區和記錄，因為這兩者都不是它建立的：下一次重複請求再等一次。

無法寫入的記錄，在建立工作區時或在訊息要被打出時，會以固定的原因「The opening could not be recorded, so it was not kept.」讓開啟失敗（在 `create` 或 `deliver`；原因和它的路徑以 `opening-record-failed` 寫入 `server.log`，絕不進入回覆），而建立了工作區的開啟會在任何東西被打出之前把它關掉，而不是讓重試去建立第二個；這樣失敗的重複請求會留下工作區和記錄，那不是它建立的。

等待新 pi 加入預設是 60 秒；`open/base` 接受可選的 `joinWaitMs`（毫秒的整數，10000 到 300000；其他任何值都在建立任何東西之前被以 400 `bad_request` 拒絕），供 Windows 之類的慢電腦使用，而在這段時間內沒有加入的 pi 會讓開啟在 `join` 步驟失敗（502 `open_failed`，指名等待的秒數）。信任問題開著的時間不算在它之內，和以前一樣。`open/member` 和 `open/main` 保持 60 秒。

</details>

#### 專案信任

在帶有專案資源（`.pi/settings.json`、`mcp.json`、`extensions`、`skills`、`prompts`、`themes`、`SYSTEM.md`、`APPEND_SYSTEM.md`，或該資料夾或其上層的 `.agents/skills`）的資料夾中啟動的 pi，會在載入該資料夾的任何東西之前，停在 pi 自己的「Trust project folder?」，而這個提示只繪在 pane 的終端機裡。Straw Boss 在 Herdr 中的每個 pi（子 agent 也一樣）註冊一個 `project_trust` handler，它也會詢問正在執行的 GUI，所以只使用 GUI 的人會看到警示，而不是卡住的開啟。沒有 GUI 時，它回答 `undecided`，pi 照舊自己詢問。

<details>
<summary>細節</summary>

- *何時詢問。* handler 立刻回答 `undecided`，讓 pi 自己的順序保持不變（先是 `--approve` 或 `--no-approve` 覆寫，再是 `trust.json` 中已儲存的決定，再是 `defaultProjectTrust`），除非同時符合：pi 在終端機上以它的 TUI 執行；這是行程的第一個 runtime（`/new`、`/resume` 或 `/fork` 到另一個資料夾，是 pi 自己的提示）；該資料夾或上層沒有儲存的決定（讀不到的 `trust.json` 算作一個決定：pi 會回報它）；`defaultProjectTrust` 是 `ask`；而且有一個讀取信任請求的 GUI 在為這個 Herdr 執行（`gui.json` 帶有 `trust: 1`，指名這個 Herdr 的 socket，沒有停止，並在 1 秒內回答）。

  頁面只有在記錄的伺服器被證明就是正在執行的行程之後才取得 token：它的 pid 還活著，且它的啟動時間就是記錄的那個。在 macOS 上這是 `ps`，立刻完成；在 Linux 上則是 `/proc` 提供的出生值（[server 保存什麼](#registering-a-worker)）。在 Windows 上，啟動時間是一次 CIM 讀取，快取冷的時候要 3.5 到 5 秒，所以新的 pi 可能要等到 6 秒，問題才會到達 GUI（如果 `gui.json` 指名一個存活、且讀取信任請求的伺服器，這個讀取在 pi 載入時就開始，所以到那時多半已在進行；6 秒內沒有拿到的啟動時間是未知，什麼都不送，pi 在終端機詢問）。指名已死亡 pid、已停止的伺服器，或什麼都沒有的 `gui.json`，不花任何等待，也不啟動 PowerShell。
- *頻道。* pi 還沒有加入網，所以它透過 `<state>/trust/` 中的檔案（模式 700，檔案 600）與伺服器溝通：它的請求 `<id>.json`（它的行程、pane、角色、資料夾、信任會載入什麼，以及對資料夾和那些發現的 digest）、伺服器的 `<id>.answer.json`，以及 pi 的 `<id>.result.json`（哪一邊回答的），全都以 rename 寫入。在 Windows 上，資料夾必須位於使用者的設定檔之內（見 [Windows](#windows)）；其他地方 pi 在它的終端機詢問。伺服器只在 Herdr 是它自己的、它的行程還活著、而且 Herdr 列出它的 pane 時才列出請求；行程已結束的請求會被移除。是連結、屬於別人、太大，或 digest 與它的發現不符的檔案不會被讀取。
- *競爭。* pi 的啟動提示一旦繪出就無法關閉，所以終端機印出三行（資料夾、「The question is in the Straw Boss window.」、「Press any key to answer here instead.」）並讀一個按鍵。GUI 的答案作為決定傳回給 pi（pi 的提示永遠不會出現）；按鍵則交給 pi 自己帶有全部選項的提示，警示則以在終端機回答而關閉；15 秒內沒有伺服器回答也同樣交出。等待期間的 `SIGINT` 或 `SIGTERM` 會移除請求。沒有任何東西逾時：agent 不應因為沒有人看就信任或不信任一個資料夾。
- *警示。* 每個資料夾和 digest 一個，不論有多少 agent 在等它，排序視為問題（它計入 HUD，Space 開啟它，提醒和聲音是等待的那種）。它指名資料夾和 agent 在哪裡執行，說明信任會載入資料夾的設定、擴充功能、skill、提示、佈景主題和 MCP 伺服器，並安裝它的設定所指名的套件（擴充功能和 MCP 伺服器在這台電腦上作為程式執行），列出資料夾裡有什麼（超過五項就收合），並提供**信任**（儲存在 `trust.json` 中該資料夾之下）、**只信任這一次**和**不信任**（只限這個行程，所以下一個 agent 會再問）。pi 的「信任上層資料夾」留在終端機。
- *誰能回答。* `POST /<token>/api/trust/answer {id, digest, choice, answerId}`，受頁面慣用的檢查（origin、`Sec-Fetch-Site`、CSRF、64 KB）：這台電腦的頁面，以及遠端 listener 上已配對的裝置（如同轉送的確認）；Straw Link 的對等端絕不行。答案必須帶有請求的 digest，所以它針對的恰好是顯示出來的內容；頁面送來的任何東西都不是路徑。每個請求只接受一個答案（另一個得到 `busy`；同一個答案再送一次會聽到它的結果），寫入該資料夾和 digest 的每個請求，回覆是 `accepted`（某個 pi 取用了它）、`stale`（終端機或 pi 的結束先發生），或 `unknown`（5 秒內沒有結果；再次確認會再看一次）。
- *開啟。* 等待信任問題的新 pi 還沒有加入，所以每個等待新 pi 的等候（頁面的開啟、`boss_open_main`、塔台的啟動）在它的 pane 有請求時停止計時，並在十分鐘之後以「No trust decision for <folder> within 10 minutes」失敗，關閉它建立的東西。部署面板在 start 與 join 之間有一個**信任**步驟，內嵌同樣的三個選項；該頁面的警示佇列於是不為它開第二個對話框，而已配對的裝置或另一個分頁仍然收到警示，而面板的 120 秒放棄不計這段時間。
- *桌面模式與團隊設定檔。* 不需要更多東西：桌面視窗就是這台電腦的頁面，而桌面堆疊上的每個 pane 都執行這個 handler。把 `defaultProjectTrust` 留在 `ask`，這樣每個新資料夾問人一次，而**信任**會記住它（`always` 會不經詢問就載入任何複製來的儲存庫的擴充功能；`never` 會丟掉團隊儲存庫自己的 `.agents/skills`）。

</details>

### 提供頁面

#### 在 ADE 查看 agent 載入了什麼

選一位執行中的 agent，打開**資訊**並按**看它載入了什麼**，就能看到各部分占了模型多少上下文空間。
如果能算出 pi 會在用量達到多少時自動壓縮對話，用量條就會用一條直線標出那個位置。
用量較大的項目排在前面。
打開**資訊**時，頁面會向工作階段查詢一次用量占比。
明細會在打開時和每輪對話結束後重新讀取工作階段；即使順序改變，已展開的項目也不會收起。
分頁不在前景時不讀取，等回到前景再讀一次最新資料。
如果讀取失敗，明細會標明顯示的是上次的數字，並提供重試。

pi 透過 `getContextUsage()` 回報總用量。
各部分的用量由工作階段用 pi 的 `estimateTokens` 估算，計入 pi 仍會送出的訊息、已啟用工具的名稱、說明和參數，以及目前系統提示的文字。
技能在這裡只計入名稱和簡介。
如果 agent 讀了技能檔，讀到的內容會算在對話裡的工具結果。
規則檔會整份計入。
擴充套件加入的訊息按類型另計，即使對話畫面上看不到也一樣。
**分不開的部分**包含 pi 自己的指示，以及估算值與回報總量之間的差額。
如果各部分的估算加起來超過總量，明細就按比例調低各項數字。
還沒有第一則訊息，或 pi 回報的用量是零時，明細會從各部分估算一開始的總量。
剛壓縮完對話時，pi 可能還沒有總量可回報。
這時明細會把各部分的估算值加起來，只計入摘要和 pi 保留的訊息，不計入摘要取代的訊息。
明細看不到擴充套件在送出請求前一刻做的變更，也看不到模型服務自己加的文字。

只有這台電腦上的頁面和擁有者配對的裝置可以讀取明細。
透過遠端操作連線的工作階段和隊友的裝置都不能讀取。
用 `{}` 呼叫 `POST /<token>/api/loaded/<session key>`，會傳回明細各列和每項最多 400 個字元的預覽。
按**看全文**會把該列的 `id` 送到同一個端點，再用文件面板以純文字顯示最多 64,000 個字元。
橋接程式會為這次請求重新讀取工作階段。
伺服器不會儲存這些文字，也不會寫入紀錄。
前往工具箱的按鈕只會打開對應項目，不會變更設定。
如果這個工作階段還在用舊版橋接程式，請按訊息框下方的**重新載入**。
如果是 pi 本身缺少必要的介面，請更新 pi，結束這位 agent，再接續同一段對話。

#### ADE 的規定和偏好

agent 清單下方的**規定**，或手機上**更多**裡的**規定和偏好**，會打開你交代過 agent 的事。
快照裡有 `rules: { rev, inForce, unseen }` 時才有這個按鈕，`unseen` 大於 0 就顯示數字；不記規定的 server 不會送這個欄位。
頁面的程式另外載入。它讀取 `GET /<token>/api/rules`，看得見的時候，每次收到回覆十秒後再讀一次。
回覆裡有每一條、可以選的專案（`scopes`）、sb 擋得住的動作（`stoppable`），以及 sb 還不認得規定的工作階段（`oldSessions`）。

| 請求 | 作用 |
|---|---|
| `POST /<token>/api/rules/<id>/lift` | 讓生效中的一條失效。刪除偏好時送的也是這個。 |
| `POST /<token>/api/rules/<id>/undo` | 表示你沒說過。 |
| `POST /<token>/api/rules/<id>/restore` | 讓解除過或取消過的一條重新生效，直到它的結束日期；過了那天會回應 409。 |
| `POST /<token>/api/rules/<id>/edit` | 修改 `means`、`scope`、`except` 或 `end`；頁面只送你改過的。 |
| `POST /<token>/api/rules/<id>/delete` | 刪掉已經結束的一條的紀錄。 |
| `POST /<token>/api/rules` | 新增你自己的一條。 |
| `POST /<token>/api/rules/seen` | 把 `rev` 以前的都標成看過，離開頁面時送出。 |

每個動作都帶著你看到的那一版 `rev`。
409 附上 `rule` 時，內容是那一條現在的樣子：頁面會顯示出來，等你再按一次。
表單裡只在別處改過的欄位會換成新的內容，你也改過的欄位則會問你要哪一個。
409 附上 `clash` 時，內容是已經擋著同一個動作的那條規定。
每一條的 `may` 列出這位使用者看得到的動作，只用來決定畫面；每個請求仍由 server 判斷。

沒收到回答時，頁面會照實說，不會當作已經完成。
它不會重送動作，而是重新讀取，再告訴你剛才的動作有沒有送到。
你輸入的內容會留在分頁的 session storage，直到存檔或按下**取消**。
型別在 `src/contracts/rules.ts`。

#### ADE 裡的「留到早上」

要你處理底下的**留到早上**會按專案打開 agent 替你留著的問題，這台電腦和已配對手機都可以。
只有還有開著的卡片時才有這一行。
收集輪次進行中時，它顯示**睡前要先問你**並排在最前面。
它的數量不算在要你處理的數目裡，也不算在手機底列的數目裡。
snapshot 只帶數字 `need: { open, oldest, round? }`，不帶任何卡片文字。
頁面在第一次有卡片時以自己的 chunk 載入，讀取 `GET /<token>/api/need`，可見時每次回覆後 10 秒再讀一次。

卡片只能在它自己的頁面上回答：在清單上、捲動或滑動時都不會標記任何東西，卡片出現後的前半秒也不會。
建議的選項排在最前面，但不會替你預選。
**看要送出的題目**會列出每一題和你的回答，以及有幾題涉及正式區、刪除資料、更動權限、花錢、對外發送，或不能復原。
在那一頁按**送出**之前不會送出任何東西，而且那個按鈕出現後第一秒不接受按下。
那份清單上若有卡片結束或變動，要先再看一次。

`POST /<token>/api/need/answer` 接收 `{ answers: [{ id, digest, answerId, replies }] }`，像 `/boss auto ask` 一樣逐張判斷。
回覆對每張卡各有結果，並列出收到通知的 agent 名稱（`src/contracts/need.ts`）。
你在別處回答過的卡片會說是在哪裡回答的（agent 代你抄錄的則說是在別的地方），你打的字會留著，直到你按**不用留了**。
一次請求最多 64 KB，所以頁面每次最多塞 48,000 位元組的回答：大約兩百個簡單回答，或三個最長的。
沒收到回覆時，頁面會直說，不宣稱任何結果；再送一次用同一個 `answerId`，所以回答不會算兩次。
你選的和打的內容在送出前都留在分頁的 session storage。

| 誰在問 | 數量 | 文字 | 回答 |
|---|---|---|---|
| 這台電腦的頁面 | 有 | 有 | 可以，記成 `gui` |
| 已配對裝置 | 有 | 有 | 可以，記成 `phone` |
| operate session | 沒有 | 403 `operate_refused` | 403 `operate_refused` |
| 無人值守電腦上的任何人 | 沒有 | 409 `unattended` | 409 `unattended` |
| 未配對的遠端瀏覽器 | 沒有 | 401 | 401 |

這個頁面不能婉拒卡片或收回卡片；`/boss auto ask` 可以婉拒。
阻擋式提問的路由 `asks/<id>/answer` 和 socket 的 `ask-answer` 仍然拒絕決策卡。

#### 頁面上的上線清單

快照以 `ship: { repos }` 帶著[上線清單](https://wayne930242.github.io/pi-straw-boss/docs/zh-tw/guide/ship-list/)，每個用過 `ship` 的 repository 各有一個 `ShipView`（`src/contracts/ship.ts`）。
server 從記憶體裡的登記簿產生它，所以讀一次網不會為它開任何檔案。
沒有這樣的 repository 時，就沒有這個欄位。
它和 `yards` 並列，一個 repository 一定在其中一邊，不會兩邊都有。
唯一的例外是 server 啟動時讀不到 `apps.json`：在讀到之前，用火車的 repository 可能兩邊都有。
ship 開著時，它在 `ship` 裡；`/boss ship off` 之後，要到正在合併的做完、合併隊伍不再停住，它才離開。
關掉的清單上，只有設了時間的暫停會自己結束：其他停住的都要按 繼續，因設定錯誤而停住的則隨著關閉一起結束。
除此之外，它自己的 app 裡有任何一個在 `apps.json` 有 `integration` 就在 `yards`，一個都沒有就在 `ship`。
在 `ship` 裡的 repository，它的火車不會列進 `yards`，舊的也一樣。

`readAt` 是 server 第一次看到這份內容是現在這樣的時間。
內容沒變的就沿用它，所以單是時間經過不會產生新的快照，頁面用自己的時鐘算經過多久。
對 sb 會自己重試的停住，下次嘗試的時間每 15 分鐘往後移一次。

| 請求 | 做什麼 |
|---|---|
| `GET /<token>/api/ship/<repo>/run/<run>` | 某個指令紀錄的結尾：最多 200 行、64 KB 的純文字，不含憑證。`gone` 表示紀錄已經不保留了。 |
| `POST /<token>/api/ship/<repo>/hold` | 暫停合併隊伍，帶 `until` 時暫停到那個時間。 |
| `POST /<token>/api/ship/<repo>/go` | 讓它繼續。`since` 指出老闆看到的是哪一次停住。 |
| `POST /<token>/api/ship/<repo>/allow`、`ship/plan`、`ship/answer` | 在 sb 能部署到目標之前一律回 422 `refused`，對目標的 `hold` 和 `go` 也一樣。 |

`repo` 和 `run` 只在 sb 給過的 id 之中查，不會用它們組出任何路徑。
每次按下都走 `/boss ship` 用的同一個操作，並記成老闆做的，附上從哪裡來：`gui` 或 `phone`。

每次按下都有一個 id：`press`。
同一個 id 再送來，會拿到第一次的回答，不再多做任何事：兩個同時到達時如此，之後一小時內也如此，server 重啟後也一樣（狀態資料夾裡的 `ship/presses.json`）。
按下所寫的事件也帶著這個 id，保留一天以上，所以回答因當機而遺失的按下，仍看得出已經做過。
這個 id 若已經被另一次按下用過，而那次的動作、停住或 repository 不同，就回 400 `bad_request`，什麼也不做。
按下所指的東西若已經不是那樣，回答是 409 `changed` 並附上目前的清單，什麼也不做。
503 `unavailable` 不會保存：同一次按下可以再試。

| 誰在問 | 清單 | 紀錄 | 按鈕 |
|---|---|---|---|
| 這台電腦的頁面 | 可 | 可 | 可，記成 `gui` |
| 已配對裝置 | 可 | 可 | 可，記成 `phone` |
| operate 工作階段 | 沒有 | 403 `operate_refused` | 403 `operate_refused` |
| 無人值守電腦上的任何人 | 沒有 | 409 `unattended` | 409 `unattended` |
| 沒有配對的遠端瀏覽器 | 401 | 401 | 401 |

Straw Link 和遠端回合都拿不到這些。

#### ADE 工具箱

按**工具箱**才會載入這個頁面的程式。原來的對話不會卸載，草稿也會保留。
工具箱顯示時，每次收到回覆後再等十秒，就重新讀取設定。
第一次從本機桌面打開時，只有套件清單和技能清單裡沒有 `pi-straw-boss`、`pi-intercom` 及其技能以外的項目，才會出現起始選項。
只要有規則、個人角色、角色模型設定或各類工作的模型設定，也不會出現起始選項。
瀏覽器只記住已經走過起始選項，不會留一份設定副本。
**在編輯器打開**透過 `vscode:` URL 叫起編輯器，頁面也會顯示原檔路徑。

`POST /<token>/api/toolbox/read` 依設定檔順序傳回套件，並列出各套件停用的部分、個別技能、規則檔、角色與模型選項。
讀個人設定時送 `{}`；要讀某個專案時，送 `{ "project": "…" }`，其中的值從回覆的 `projects` 清單選取。
專案設定寫入該資料夾的 `.pi/settings.json`，同事可能共用這份檔案。
讀取或變更時附上上次的 `revision`，回覆的 `elsewhere` 就會列出在別處改過的項目名稱。
伺服器重新讀取 pi 的檔案，只保留名稱和雜湊供比對。
`check` 向 npm 查詢已安裝的套件有沒有新版。
如果套件資訊指向 GitHub 儲存庫，伺服器就找目前安裝版本之後、到可更新版本為止的作者說明，先查 GitHub Releases，再查 `CHANGELOG.md`。
`skip` 接受套件的 `id` 和這次提供的 `version`，將這個範圍的選擇記在 `<state dir>/toolbox/` 下。
清單和 `updateAll` 不再提供這一版；再有新版時則照常列出。
請求和回覆的型別定義在 `src/contracts/toolbox.ts`。

**選用簡介。** 工具箱為常見套件和內建角色附上英文與繁體中文簡介。
其他項目預設顯示作者原文；若要另外產生簡介，在 `<state dir>/config.json` 設定 `toolbox.model`，例如 `"toolbox": { "model": "provider/model-id" }`，並選用 pi 不載入擴充套件也能使用的小型模型。
這會用到該模型的額度，也會把文字送到模型供應商，可能包含未公開的規則。
在這台電腦打開工具箱時，每項最多傳送 800 個字元，取自套件說明、技能簡介、個人角色說明或規則開頭；沒寫說明時就取原文開頭。
在這台電腦檢查更新時，每個套件的更新說明也可能送出最多 2,400 個字元。
配對裝置可以讀取已儲存的簡介，但不會叫模型產生新簡介。

伺服器在暫存資料夾一次執行一個 `pi --print`，每次最多處理十個項目，逾時上限為 45 秒。
它使用指定的供應商和模型，不載入工具、MCP、擴充套件、技能、提示範本、專案內容或已儲存的工作階段。
英文和繁體中文一起以純文字傳回，可以在閱讀區和作者原文一起看。
伺服器依來源文字的雜湊把結果存到 `<state dir>/toolbox/words/`，不寫進 pi 或專案的設定。
產生失敗的項目隔一天再試；成功的結果會沿用到來源文字有所變動為止。
移除 `toolbox.model` 就會改回只顯示作者原文，不會清除已存的簡介。

所有呼叫都會檢查頁面的來源與 CSRF 憑證，`read` 也不例外。
只有這台電腦的頁面能用 `search` 搜尋 npm、用 `lookup` 查套件名稱或 `npm:` 來源、用 `install` 安裝，或用 `edit` 取得要在編輯器開啟的原檔。
對內建角色呼叫 `edit` 時，會先建立一份個人副本。
安裝前會顯示作者、用途和確切版本；查得到時，也會列出上個月的下載次數。
要安裝這一版，請把 `source` 指定為 `name@version`。
伺服器向 npm 確認名稱與版本，再以私有的設定檔和目標範圍的 npm 資料夾執行 `pi install`。
指令若失敗，原有設定不變，回覆會帶上原因與原始訊息。
選**最少**不會送出請求。
只有這台電腦能選**完整**（`full`），已經在設定中的套件不會再裝，`workflow` 為 false 時也不會裝 `pi-anchorloop`。

配對裝置也可以讀取設定（`read`）、檢查更新（`check`）、跳過版本（`skip`）、開關套件（`switch`）或技能（`skill`）、設定角色的模型（`model`）或改用預設（`default`）、更新一個（`update`）或全部（`updateAll`）npm 套件，以及移除（`remove`）、改回沿用個人設定（`inherit`）、復原（`undo`）或重新載入（`reload`）。
配對裝置只能用識別碼指定已安裝的套件，不能提供套件來源。
代操作的工作階段和隊友的裝置連工具箱都不能讀取。
本機頁面和配對裝置都不能停用或移除 `pi-straw-boss`。

伺服器一次處理一筆變更，先在 `<state dir>/toolbox/` 儲存私有備份，再以重新命名的方式替換設定檔。
`remove` 只移除設定裡的項目，留下快取中的套件檔供復原。
送回回覆中的 `undo` 憑證，就能在目前的檔案上只還原受影響的項目。
停用套件時，`extensions`、`skills`、`prompts` 和 `themes` 都設成 `[]`。
沿用個人設定的套件是例外：pi 會忽略 `autoload: false` 的專案覆寫設定中的空清單，因此這種情況會把 `!**` 放進每個清單。
重新啟用會還原原來的篩選條件；`inherit` 則刪除該專案的設定項目。

若明確指定 `task:`，就優先採用 `models.tasks` 的設定，而不是角色預設的模型。
角色檔的設定優先於 `herdr-agents/config.json` 的 `models.agents`。
**跟預設一樣**只移除目前生效的設定：角色檔前置資料的 `model`，或 `models.agents` 中這個角色的設定。
選單會顯示接下來改用哪個模型；角色本身和 `models.default` 都沒指定時，就跟指派工作的 agent 用同一個模型。
子 agent 宿主在啟動角色時讀取角色檔，但只在擴充套件載入時讀取上述設定檔。
變更後，`question` 會分別列出仍用舊設定的閒置與忙碌工作階段數量。
`reload` 只為這些工作階段啟動或加入既有的重新載入流程；忙碌中的會等這一輪結束，照常通過重新載入前的檢查。

#### 伺服器

伺服器一次在一個 session 中執行，也就是開啟它的那個，或接手它的倖存者（見每台機器一個伺服器），在 `127.0.0.1` 上以兩個隨機的空閒 port 執行：本機 listener 供這台電腦的瀏覽器使用，遠端 listener 則是 `tailscale serve` 唯一指向的目標。哪個請求是本機的，由它到達的 listener 決定，而不是它自己宣稱的：遠端 listener 上的請求不論它的 `Host` 或標頭怎麼說都是遠端的，而本機 listener 只放行帶有 `Host: 127.0.0.1:<port>`、且沒有 `tailscale serve` 加上的任何轉送標頭（`X-Forwarded-*`、`Tailscale-*`、`Forwarded`、`Via`）的請求，其餘以 403 拒絕（第二道防護）。兩個 listener 執行同一個 handler。

<details>
<summary>細節</summary>

兩個 listener 執行同一個 handler。每個 URL 都以隨機 token 開頭（`http://127.0.0.1:<port>/<token>/`）；沒有它或帶有另一個 `Host` 標頭的請求會被以 403 拒絕，所以其他本機頁面讀不到網。工作階段的寫入走 `/<token>/api/sessions/<key>/` 底下的 POST：`input`；`keys`，它接受來自即時顯示該終端機的頁面的一個按鍵板按鍵，或 Stop 的 Escape；`commands`，它向 session 的 bridge 詢問符合所打 `/name` 的指令，不呼叫任何 Herdr 方法；`answer`，它把對話框的答案交給它的擁有者，不送任何按鍵；以及 `mirror`，它在頁面自己的串流上顯示 pane 的畫面。只有這台電腦的頁面還可以送出（已配對裝置會得到 403）`server/stop`、`remote/pair`（新的一次性配對碼：配對屬於桌面）、`remote/on`、`remote/off`、`remote/devices`、`remote/unpair`、`remote/unpair-all`，以及 `/<token>/api/dismiss`（一個已完成的子 agent，或 `all`）。每一個都需要頁面自己的 `Origin`、有送時的 `Sec-Fetch-Site: same-origin`、最多 64 KB 的 JSON 內容，以及寫進頁面的 CSRF secret；對 `input`、`keys` 和 `answer`，伺服器還會當場向 Herdr 確認該 pane 仍在該 session 的檔案上執行 pi（鏡像在第一次讀取之前和每 2 秒檢查一次，session 移到另一個 pane 時重新開始）。

打字的文字絕不記錄。頁面是建置好的靜態 bundle；任何路由都回答同一個頁面，它帶有 `<base href>`，所以從任何深度都能載入。串流（`/<token>/events`）先報上自己的名字（`hello`，一個頁面用來附掛終端機鏡像的隨機 id；還沒讀過網的伺服器在第一次讀取後才報名），並在連線時送出完整快照。已配對的裝置收到的是整條壓縮的串流（`src/server/guiwire.ts`）；線路塞住的頁面在追上之前不會再收到快照，追上後收到最新的一份完整快照。預設每次變動也都送完整快照。頁面若開啟 `events?delta=1`，而只傳變動的部分比較省，就會收到 `event: delta`；內容是 `[from, to, text]`，起訖位置以 UTF-16 碼元計算。串流每 15 秒送出一個 `ping`；讀不到 Herdr 或 intercom 時送出 `problem` 事件，恢復讀取後的第一份快照仍是完整的。`events?watch=<session key>` 加上該 session 的歷史，`events?watch=w:<workspace id>` 加上那裡每個單位的最後一行。

`/<token>/api/history/<key>` 和 `/<token>/api/entry/<key>/<entry id>` 分頁讀取 session，以及完整取得一筆項目（上限 1 MB）。文件以 capability 提供，也就是伺服器給每份被列出文件的隨機 128 位元值，絕不用路徑：`/<token>/doc/<cap>/` 是 HTML 文件（最大 2 MB），其中每個 `cgi-bin:pi-answer` 表單指向一次性的 nonce（30 分鐘，綁定該文件），`/<token>/doc/<cap>/<file>` 是文件自己目錄之下的圖片、樣式表或字型（最大 8 MB，沒有 `..`，沒有指向目錄之外的 symlink），`/<token>/doc/<cap>/answer/<nonce>` 是一個表單答案（最多 64 個欄位，16 KB 的 query，12 KB 的答案，除了 tab 和換行之外沒有控制字元），而 `/<token>/api/doc/<cap>` 是以 JSON 提供的文字文件。

只提供 session 目前列出的文件。每個 `/doc/` 回應都帶有沒有 `allow-scripts` 或 `allow-same-origin` 的 CSP `sandbox`，而它的來源指名伺服器的 origin（WebKit 在 sandbox 文件中不符合 `'self'`）；app 只能框住它自己的頁面，並送出 `Cross-Origin-Opener-Policy: same-origin`。重寫也會丟掉文件自己的 `<base>`、referrer policy，以及它按鈕的 `formaction`、`formmethod`、`formtarget`；這是對 HTML 文字盡力而為，真正守住的是 sandbox 和政策。

頁面在監聽時每 2 秒讀一次網；沒有頁面時仍每 10 秒讀一次，所以時間軸會保留手機睡著期間發生的事。頁面可以安裝成 app：bundle 帶有 `manifest.webmanifest`（它的 `id`、`start_url` 和 `scope` 是 `./`，所以它們在 token 路徑之下解析）、PNG 與 SVG 圖示，以及 `apple-touch-icon.png`；頁面的政策加上 `manifest-src 'self'`，並以 `crossorigin="use-credentials"` 連結 manifest，所以已配對裝置的 cookie 會一起送出。唯一的 service worker 用來顯示[借用 Mac 的手機通知](#把-mac-借給-agent)，不回應任何請求；每個頁面仍由執行中的伺服器提供自己的建置版本。

</details>

#### Session 檔

伺服器從網取得 session 檔的路徑，不接受瀏覽器提供的路徑。一般 session 只讀 pi 的 sessions 目錄下的 `.jsonl`（`PI_CODING_AGENT_DIR` 或 `~/.pi/agent` 裡的 `sessions/`，目錄和檔案都會解析 symlink）。從 pane 取得檔案時，該 pane 必須正在執行 pi。intercom session 的檔名還得帶有該 session 的編號，以免在 `/new` 期間把舊 session 配到下一份檔案。目錄限制只有一個例外：工作區塔台自動執行事件時，塔台和唯讀的執行卡片都能顯示 `tower-sessions/` 裡的檔案，前提是工作區、執行紀錄和伺服器核發的 session 編號都對得上。

<details>
<summary>細節</summary>

檔案以 8 MB 為單位，依每一行的頭尾位元組建立索引，記憶體裡只留索引；要送出的頁面則依位移讀取項目，一次最多同時讀 64 個，因為 server 忙的時候，每一次要等前一次讀完的讀取都得多等一輪。建立索引、附加和讀取依序一次執行一個，所以 pi 在第一次建立索引期間寫入的項目會等它，而讀取絕不使用已被取代的檔案的索引。被重寫的檔案或分支移動會重設頁面。讀不到的第一頁會在下一次網讀取時再試。

離開網的單位仍可讀取十分鐘，如果有的話，附上通往該 pane 新 session 的連結。session 檔開啟時，在最後一步不跟隨 symlink（`O_NOFOLLOW`）：在網解析它的路徑之後被換成連結的檔案不會被讀取。在平台沒有 `O_NOFOLLOW` 的地方（Windows），會在開啟之前才檢查連結，這在檢查與開啟之間留下一個短暫的空窗；能在 pi 的 sessions 目錄中換檔案的同一使用者的行程可以利用它，讓 GUI 顯示該目錄之下另一個 `.jsonl`，而讀到結果的只有使用者和他已配對的裝置。讀取 `tower-sessions/` 裡的檔案時，伺服器會用現有的執行紀錄核對實際開啟的檔案。若紀錄裡有結束時留下的檔案識別與異動資訊，也一併核對。只要核對不過或執行紀錄已淘汰，即使還不到十分鐘，監看也會停止讀取。若監看的 session 換到另一份可讀的檔案，就接著讀新檔。其他存放在 pi 目錄外的 session（`--session-dir`、`PI_CODING_AGENT_SESSION_DIR`，或 pi 的 `sessionDir` 設定）會顯示在地圖上，但沒有歷史，也不能對它打字。

</details>

#### 遠端存取

```mermaid
sequenceDiagram
    participant P as pi session
    participant S as sb server
    participant T as Tailscale
    participant M as 手機
    P->>S: /boss gui remote
    S->>T: tailscale serve 項目（HTTPS 8443）
    S-->>P: QR 與一次性連結
    M->>S: 掃描、開啟連結
    S-->>M: 裝置 cookie，完成配對
```

`/boss gui remote` 請 sb server 用一條 `tailscale serve` 項目把 GUI 放上你的 tailnet（HTTPS、port 8443，只指向遠端 listener，絕不用 Funnel）。session 會在 pi overlay 顯示 QR；以這台機器的使用者登入 Tailscale 的手機掃描後，會拿到一個裝置 cookie。每個遠端請求還必須帶著這台機器的 Tailscale 身分。

<details>
<summary>細節</summary>

在任何 pi session 裡執行 `/boss gui remote`，會請 sb server 把 GUI 放上你的 tailnet：它新增一筆 `tailscale serve` 項目，在 8443 連接埠提供 HTTPS，代理到 server 的遠端 listener（絕不使用 Funnel，也絕不指向本機 port），然後 session 在 pi 的覆蓋層顯示一個 QR code。這個 QR code 是在本機根據 server 的回應繪製的，所以 QR code 與它的一次性連結都不會進入 server 的 log 或模型的對話。用以這台機器的使用者身分登入 Tailscale 的手機掃描即可（若是已安裝的 app，則輸入 QR code 下方印出的短代碼：見下方 **已安裝 app 的入口**）。

在覆蓋層裡，**c** 複製連結，**o** 在這台電腦的瀏覽器開啟連結（桌面堆疊 desk stack 中的 session，`STRAW_BOSS_DESK=1`，沒有 **o** 鍵，也不列出連結：由 shell 自己顯示頁面）；每一次 QR、複製與開啟都是各自獨立的一次性連結，十分鐘內只能使用一次，**Esc** 或 **q** 會關閉它。覆蓋層開啟期間，這個 session 視為等待中，所以來自瀏覽器的輸入會被拒絕，而不是在裡面遺失。設定頁的「手機與裝置」區塊也會在頁面中顯示新的 QR code；它只顯示在這台電腦的頁面（127.0.0.1），不會顯示在已配對裝置的頁面，也不會顯示在 desk 視窗中（[頁面中的 Desk 模式](#瀏覽器檢視)）。

已配對的裝置會拿到一個 session cookie（HttpOnly、Secure、SameSite=Strict、90 天，範圍限定在 token 路徑），並一直維持配對，直到桌面端解除配對、GUI 換了新 token（配對屬於 token：重啟會保留，但連接埠被佔用、`gui-secrets.json` 遺失或損毀，或 `/boss gui rotate` 都會產生新的 token，需要新的 QR code）、這台機器的 Tailscale 身分（host 或 login）改變，或連續 90 天沒有使用為止；每次使用都會續期，回應會再次設定 cookie（儲存的到期時間最多每小時移動一次）。

server 只保留 cookie 的 SHA-256，連同裝置名稱（配對時從其 User-Agent 讀取的平台與瀏覽器）、配對時間與上次使用時間，存放在 `gui.json` 旁的 `paired.json`（mode 600）；它在遠端關閉再開啟、server 重啟之後都會保留，但新的 GUI token 會讓所有裝置解除配對，因為它們的 cookie 範圍限定在舊 token 的路徑，反正也無法連線；身分與要開啟遠端的意願會保留，log 會寫 `devices-cleared`，手機再掃新的 QR code（見[每台機器一個 GUI](#瀏覽器檢視)）。

每個遠端請求都從遠端 listener 進來，而且必須同時帶有這台機器的 Tailscale 使用者，放在 `tailscale serve` 設定的 `Tailscale-User-Login` 中，並符合確切的 MagicDNS host。機密只在本機 listener 的頁面輸入，所以丟掉轉送標頭的 proxy，或仍指向本機 port 的 serve 項目，都無法把遠端請求變成本機請求。文件自己的請求（`/<token>/doc/…`）需要該身分與文件的 capability，但不需要 cookie，因為 Chrome 不會在沙箱 frame 的請求中帶上 SameSite=Strict cookie：在 tailnet 上，同一個 Tailscale 使用者的裝置只要持有文件的連結，不必配對就能讀取文件並回答其中的表單。

8443 port 只有在空閒或已經是這個 server 的時候才會取用，包括遠端 listener 出現之前、指向這個 server 本機 port 的舊項目：開啟遠端（或頁面上的「開啟遠端存取」）會把它改指向遠端 listener；如果 Tailscale 沒有接受這項變更，遠端維持關閉，訊息為 "tailscale serve did not take the entry as asked"，且不記錄任何東西，所以經由舊目標的請求會被本機 listener 以 403 拒絕，而不是被當成本機請求處理。指向其他地方的項目絕不會動。

關閉遠端，以及啟動一個不恢復遠端的 server，都會移除舊目標的項目；以「想要遠端開啟」狀態啟動的 server 則會把它改指向遠端 listener（同樣遵守「空閒或已經是自己的」規則），只有在維持關閉時才移除。`/boss gui remote off`（或這台電腦設定頁「手機與裝置」區塊中的**關閉遠端存取**）只移除那一筆項目（其他 serve 項目絕不會動），結束每一條遠端串流，並忘記曾經想要開啟遠端；已配對的裝置仍維持配對。

`/boss gui stop` 不會動它（該項目指向遠端 listener，會隨 GUI 一起停止），但 server 結束時會在 server 不在的期間移除該項目，而遠端仍維持「想要開啟」：下一個啟動的 server（來自 `/boss gui`、`cli.mjs up`、重啟、升級，或 pi session 的 look）會自己再把遠端開啟，沿用同樣的安全檢查，也不需要 QR code；做不到時（Tailscale 關閉、8443 被佔用），它會在 `cli.mjs status`（`remote.note`）與 `up` 的 `remote_off` 警告中說明原因，並在下次啟動時再試。

**解除配對**：這台電腦設定頁的「手機與裝置」區塊列出已配對的裝置（名稱、配對時間、上次使用），每一台都有「解除配對」，另有「全部解除配對」，這兩者都會立刻結束該裝置已開啟的串流；裝置清單絕不會提供給已配對的裝置。有終端機存取權的已配對裝置，等同於老闆自己的鍵盤一樣受信任：頁面路由拒絕它進行配對、遠端、Wi-Fi 與 server 管理，它的輸入框與新 session 的第一則訊息會拒絕對應的 `/boss` 指令（以及 `/boss gui view <mode>`）以防誤觸，但按鍵板的終端機按鍵不會被過濾，所以它可以輸入 pi 接受的任何東西，包括 `!` shell 指令，而按鍵板的 Escape 可以關閉任何已開啟的對話框，包括所有 `hereOnly` 的；這是拒絕，絕不是核准。

Tailscale 身分改變、已 90 天沒使用，或 GUI token 被取代的裝置，需要新的 QR code（在 app 裡則是新的代碼）。**恢復時會檢查身分**：新的 server 只有在 Tailscale 身分（host 與 login）與裝置配對時一致（paired.json 記得它）的情況下，才會自己開啟遠端；若是另一個身分（登入了另一位使用者或另一個 tailnet），它維持關閉、移除找到的任何 serve 項目、說明原因（一則警告），並保留意願與舊裝置不動，所以下次以被記住的身分啟動時會再開啟遠端，在那之前每次都會重複同樣的說明；以新身分手動開啟遠端（`/boss gui remote`）才會讓舊裝置失效。

無法寫入的 `paired.json`（磁碟已滿、沒有寫入權限的資料夾）不會讓請求丟出例外，變更會在記憶體中持續生效直到 server 停止（解除配對的裝置維持解除配對，遠端關閉維持關閉），但會回報：解除配對、全部解除配對、開啟與關閉遠端會回應 `500 save_failed` 並附上原因（「手機與裝置」區塊會顯示它），session 也會顯示警告，因為重啟後被撤銷的裝置會再度配對，或遠端會再度開啟。`access.saveError` 存放原始錯誤。舊版的 `paired.json`只有在其中某個 session 尚未過期時才算「想要」。

遠端關閉時，如果它的項目仍存在於另一個 host 名稱下（Tailscale 身分改變），會保留 `remote.json`，讓之後的關閉能移除它。當 Tailscale 不存在、已登出、是帶標籤的節點、沒有 MagicDNS，或 8443 提供的是別的東西時，它會說明原因，且不改變任何東西。

版面可在手機上使用：沒有橫向捲動、觸控目標較大、有安全區域內縮，且輸入框停留在螢幕鍵盤上方。自 0.26.0 起，手機上的 session 占滿整個螢幕（‹ 回到它的基地，**資料**以全螢幕開啟它的檔案，且自 0.26.1 起，塔台的檔案在每種螢幕上都列出它基地的小隊與單位），輸入框固定在鍵盤上方的底部，圖塊也以同樣方式在其上開啟；輸入框把輸入欄放在上方，**+** 放在送出那一列，備註行在空白時不占空間。

當手指按住或甩動通訊記錄時，沒有任何東西會把它拉回最新的一筆。網的記錄可從標題處收合，在手機上只顯示最新的兩筆。要當成 app 使用，先在瀏覽器配對，再加到主畫面：iOS 只在安裝時把瀏覽器的 cookie 複製進 app 一次，之後兩者各自保有獨立的 cookie，所以配對連結（會在瀏覽器開啟）永遠到不了 app；在 app 自己的入口輸入配對代碼則可以。在 Android 上，從 Chrome 安裝的 app 與 Chrome 共用 cookie，但啟動它是從另一個網站發起的導覽，會讓 SameSite=Strict cookie 被留在後面：沒帶 cookie 且 `Sec-Fetch-Site` 不是 `same-origin` 的頁面載入，會得到一個自己重新載入一次的頁面，而那次同源的重新載入會帶上 cookie。

**已安裝 app 的入口。** 已安裝的 app 無法跟隨會變動的 token（連接埠被佔用、儲存檔遺失或 `/boss gui rotate` 都會換新的），而且在 iOS 上它有自己的 cookie jar，在 Safari 開啟的連結永遠到不了那裡。所以遠端 listener（僅限遠端；在本機 listener 上 `/sb-app/` 會被視為錯誤的 token 而回答 403）還會回應一個固定、不含 token 的路徑 `/sb-app/`，而它對遠端頁面提供的 manifest，`start_url` 是 `/sb-app/`、`scope` 是 `/`；本機頁面的 manifest 維持原樣。

這個入口執行與頁面相同的身分檢查（遠端已開啟、確切的 MagicDNS host、沒有 Funnel 標記、這台機器的 `Tailscale-User-Login`），它的頁面不含 token，也不含任何機密。帶有效裝置 cookie 的 GET 會回應 302 到目前的 `/<token>/` 並再次設定 cookie；沒有 cookie 的則顯示一個有八個格子、每格一個字元的頁面，用來輸入**配對代碼**（它有自己的 `form-action 'self'` 與 `Referrer-Policy: same-origin`，因為在其他頁面 `no-referrer` 之下的表單 post 會帶 `Origin: null` 而被拒絕；`/sb-app/entry.js` 提供的腳本在同樣嚴格的 `script-src 'self'` 下負責在格子間移動並接受貼上，沒有它時，這些格子就是 server 會合併的 `c1` 到 `c8` 欄位，或是單一的 `code` 欄位），或者，對於不是 `Sec-Fetch-Site: same-origin` 的文件載入（Android 啟動 app 時，會讓 SameSite=Strict cookie 被留在後面），則回應與帶 token 的頁面相同的一次性自我重新載入。

POST `/sb-app/pair` 接收代碼：它必須是來自入口自己頁面的表單 post（`Origin` 等於 https 名稱、送出時 `Sec-Fetch-Site` 為 `same-origin`、`application/x-www-form-urlencoded`、最多 1 KB），所以來自其他網站的 post 永遠碰不到代碼，也不會產生任何作用。代碼是取自 32 個符號字母表（不含 I、L、O 與 U）的 8 個字元（40 位元，顯示為兩組各四個字元並以空格分開，`ABCD EFGH`，絕不使用連字號；大小寫、全形字母（NFKC）、任何空格或破折號與外觀相似的字元都會被寬容處理），在 `/boss gui remote` 執行時產生（在它的覆蓋層中的 QR code 下方，絕不出現在對話顯示的文字中），以及「手機與裝置」區塊要求時（在 QR code 旁）產生；它只能使用一次，十分鐘內有效，並在遠端關閉或身分改變時失效；最多同時有十六組等待。

輸錯五次之後，所有等待中的代碼都作廢，入口回應 429，直到這台電腦要求新的代碼（這會把五次機會還回來），所以 tailnet 上的裝置無法暴力猜測那 40 位元。用代碼完成的配對與掃描完成的配對相同（有名稱的裝置、90 天、使用即續期），它的回應會設定兩次 session cookie：頁面用 `Path=/<token>/`，入口用 `Path=/sb-app/`，各自都是 HttpOnly、Secure、SameSite=Strict，所以配對絕不會被送到該 host 上的其他路徑；QR 配對與續期也會同時設定這兩個。

這台機器的使用者對失效 token 發出的文件載入，或對目前 token 發出、沒有配對且 `Sec-Fetch-Site: same-origin` 的文件載入，會回應 302 到 `/sb-app/`，所以在入口出現之前就安裝的 app（它的起始 URL 是舊的帶 token 位址）會自己找到入口；其他任何請求則照舊得到拒絕。其餘情況的 401 文字會告訴你在已安裝的 app 中輸入代碼。重啟會保留 token 與配對，所以已配對的 app 會自己繼續運作；代碼用於第一次配對，以及被新 token 解除配對的裝置。

</details>

#### Wi-Fi 存取

```mermaid
flowchart TD
    on["/boss gui lan"] --> w["讀過風險，<br/>回答 y"]
    w --> ca["這台電腦自己產生 CA"]
    ca --> ph["每支手機安裝一次"]
    ph --> pr["配對，在這台<br/>電腦上核准"]
```

`/boss gui lan` 讓與這台電腦同一個 Wi-Fi 的手機不用 Tailscale 就能開啟 GUI。它預設關閉，開啟後在重啟之間保持開啟，直到 `/boss gui lan off`。Tailscale 存取不變，仍是獨立的開關；兩者可以同時開啟，手機也可以透過兩者各自配對。終端機使用英文；手機看到的頁面依瀏覽器的第一語言使用英文或繁體中文。

<details>
<summary>細節</summary>

**先讀風險。** Wi-Fi 存取需要一個由這台電腦自己建立、每支手機安裝一次的憑證授權單位（CA）。信任該 CA 的手機會接受 CA 簽署的任何東西。任何拿到 CA 金鑰副本的人，都能在手機連上的任何 Wi-Fi 上，對該手機冒充這台電腦，也能冒充任何私有網路位址（路由器或 NAS 的 `192.168.x.x` 頁面），直到手機上的憑證被移除為止。

金鑰放在 `lan-ca.json`，所有以你身分執行的程式都讀得到，包括你執行的 agent，而且它可能出現在 agent 資料夾的備份中。macOS 會把這個檔案排除在 Time Machine 之外，但 Time Machine 的本機快照可能仍保有被取代的金鑰，最長一天。CA 受名稱限制所約束（見下），而這只在手機的軟體會強制執行時才有效。所以請在手機的熱點上使用 Wi-Fi 存取，或在讓手機直接連到這台電腦的 Wi-Fi 上使用，這樣網路上就沒有其他人。

第一次 `/boss gui lan` 會顯示這段警告，且只有在你回答 **y** 之後才建立 CA；頁面的 Wi-Fi 分頁在開啟任何東西之前，也會顯示同樣的文字。

</details>

##### 提供什麼

這台電腦每個符合條件的位址（僅限私有 IPv4）各有自己的 listener，預設為 `8445`。IPv6、Tailscale 位址、link-local 位址和公開位址一律不提供。

<details>
<summary>細節</summary>

- 這台電腦每個符合資格的位址都有自己的 listener（預設 `8445`，記錄在 `lan.json`，因為 port 是已安裝 app 的 origin 的一部分）。
- 位址符合資格的條件是：它是 `10/8`、`172.16/12` 或 `192.168/16` 內的 IPv4，位於真實的網路介面上（不是 loopback、不是 `utun`、WireGuard 這類通道，也不是 `/31` 或 `/32` 的連結），且前綴合理。
- 絕不提供：IPv6、Tailscale 位址、link-local 與公開位址。
- VM 與容器的橋接會被提供，因為沒有任何東西能把它們與 Wi-Fi 區分開來；第二層 VPN 介面卡也可能被提供。覆蓋層、頁面與 `cli.mjs status` 都會列出每個被提供的位址與它的介面，讓你看得到它，也能關閉 Wi-Fi 存取。
- 每個連線都必須來自與被提供位址同一子網路的私有位址；其他任何連線都會在讀取任何位元組之前關閉。
- listener 以第一個位元組分辨 TLS 與純 HTTP。TLS 得到 GUI；純 HTTP 只回應憑證頁面。
- server 每 5 秒監看網路介面：新位址得到 listener，消失的位址失去它，從睡眠喚醒時會重新綁定全部位址。
- 位址上的 port 被其他程式佔用，會讓該位址不被提供並附上說明；只有此時 `/boss gui lan` 才會移動 port，而安裝在舊 port 上的 app 必須重新加入。

</details>

##### 憑證

CA 只產生一次，存在 `lan-ca.json`；每個提供的位址各有一張短效的 server 憑證，只寫這台電腦的 `.local` 名稱和該位址。CA 的名稱限制為私有 IPv4。

<details>
<summary>細節</summary>

- `lan-ca.json` 存放一個有效期兩年的 ECDSA P-256 CA。每個被提供的位址都得到一張 90 天的 server 憑證（保存在記憶體中，剩不到 30 天時更新），其中只列出 `<computer name>.local` 與該位址，沒有別的。
- CA 只能簽署那個名稱、私有 IPv4 位址，不含 IPv6、電子郵件位址與 URI。若讀不到電腦名稱，CA 就只簽署位址，QR code 帶的是位址。
- 到期前六十天，`status` 與頁面會提醒；到期後，Wi-Fi 存取會自己關閉，直到你更新為止。
- `/boss gui lan reset` 會詢問：**r** 產生新憑證並保留配對（舊的即將到期，或電腦改過名稱）；**u** 另外把所有 Wi-Fi 裝置解除配對（金鑰或手機可能被偷）。不論哪一種，每支手機都必須移除舊憑證並安裝新的；移除它才能讓舊金鑰的副本失效。
- `/boss gui rotate` 不會動 CA。
- 損毀、屬於他人、是連結或權限過寬的 `lan-ca.json` 會讓 Wi-Fi 存取維持關閉並附上說明；沒有任何東西會在你背後建立新的 CA。

</details>

##### 讓手機信任它（每支手機一次）

每支手機要信任這個 CA 一次。最好的方式是從這台電腦用 AirDrop 或 Quick Share 把設定檔（iPhone）或 `.crt`（Android）傳給手機；憑證頁面是後備。

<details>
<summary>細節</summary>

- 最好：從這台電腦用 AirDrop 或 Quick Share 把描述檔（iPhone）或 `.crt`（Android）傳給手機。覆蓋層的 **f** 鍵會把這些公開檔案寫到 `lan-ca-files/` 並顯示出來；頁面的分享按鈕會下載它們，每個檔案一個連結。Wi-Fi 上沒有人碰得到這條路徑，而且除非手機問你要不要接受來自未知寄件者的檔案，否則不需要任何檢查。
- 否則掃描憑證 QR code，或開啟 `http://<name>.local:8445/sb-ca/`，這是一個純 HTTP 頁面，提供檔案以及該手機平台的步驟。任何控制 Wi-Fi 的人都能掉包那個頁面提供的內容，而且頁面本身不顯示指紋，因為掉包頁面的攻擊者會印出真正的那個。所以檢查在這台電腦的螢幕上進行，它顯示真正憑證的 SHA-256 開頭，以及在手機上要看哪裡：
  - iPhone，在按**安裝**之前：描述檔的「包含」列只寫一張憑證，「更多詳細資訊」恰好列出一張憑證，沒有別的，且它的 SHA-256 以顯示的位元組開頭。
  - Android，安裝之後：「信任的憑證」、「使用者」恰好顯示一個 Straw Boss LAN CA，沒有你沒加入的任何東西，且 SHA-256 相同。
  - Mac：「鑰匙圈存取」恰好顯示一張，且 SHA-256 相同。
  - Windows：匯入期間恰好出現一個安全性警告，且它的 SHA-1 憑證指紋與顯示的相符。任何其他情況都代表要把加入的東西移除。
- 描述檔與檔案各自恰好只含一張憑證，所以數量不同就表示被掉包了。
- 在 iPhone 上，安裝描述檔後，要到「設定」、「一般」、「關於本機」、「憑證信任設定」中開啟該憑證。在 Android 上請使用 Chrome；它信任你安裝的憑證，而 Firefox 預設不會。
- 12 版之前的 Android 手機可能無法解析 `.local`；在覆蓋層按 **i** 改用位址。從位址安裝的 app 會在位址改變時失效。
- 頁面 `/sb-ca/check` 顯示手機是否信任這個名稱的某張憑證。它分不出是這台電腦的還是攻擊者的。

</details>

##### 配對，並在這台電腦上核准

overlay 的 QR 帶的是不含 token 的連結，手機要先按**配對**；一個代碼只能用一次，兌換後只會產生待核准的裝置，必須由這台電腦核准。

<details>
<summary>細節</summary>

- 覆蓋層的 QR code 帶有不含 token 的連結 `https://<name>.local:8445/sb-app/pair/<code>`，它會在手機使用代碼之前，要求手機按下**配對**，所以連結預覽無法消耗它。已安裝 app 用的輸入式代碼只在被要求時才顯示。
- 代碼只能使用一次，十分鐘內有效，且每個介面（一個覆蓋層、一個頁面分頁）最多只有一組有效代碼；產生新的會讓先前顯示的作廢。
- 兌換過的代碼只會產生一個待核准的裝置，並在手機上顯示四位數字。你要在這台電腦上輸入那個數字來允許它，可以在覆蓋層或頁面的 Wi-Fi 分頁中輸入。兩處都不會印出那個數字，也沒有按鈕可以允許列出的請求，所以用到被看見的代碼的旁觀者，不可能被你反射性地允許。覆蓋層用 `d` 拒絕一個請求（有多個等待時，上下鍵標記是哪一個；頁面上則是「拒絕」），或用 `n` 全部拒絕；拒絕不需要數字。輸錯三次數字，會拒絕所有待處理的請求；兩分鐘沒有回應就捨棄該請求；每個結果都會在覆蓋層、session、頁面與 log 中公告。
- 輸入的代碼依對端位址鎖定（五次錯誤），而且在所有位址累計 200 次錯誤後作廢；有人似乎在猜測時，頁面會說明。
- 在 `/boss gui lan` 畫面開啟時，已配對的裝置（不論哪個網路）只能對該 session 送出 Escape，而且每個畫面在開啟後的 1.5 秒內只接受 Escape。對該 session 的 `/boss send` 也受同樣的時間點限制（該 post 會寫 `guarded`），因為已配對的裝置可以讓另一個 session 送出它。手機無法回答它正在看的那個畫面。
- 在沒有畫面開啟時到達的請求，會在每個 pi session 與頁面中發出通知。
- 核准無法擋住被掉包的憑證：中間人攻擊者會轉送真正的數字。指紋檢查才擋得住。

</details>

##### 配對之後

核准後手機持有一個 Wi-Fi cookie，只設給 GUI 的路徑，和遠端的 cookie 分開。Wi-Fi 裝置能做的和已配對的 tailnet 裝置一樣，沒有更多。

<details>
<summary>細節</summary>

- cookie 是 `__Secure-sb_lan`（HttpOnly、Secure、SameSite=Strict、90 天、使用即續期），只為 `/<token>/` 與 `/sb-app/` 設定。遠端與 Wi-Fi 的 cookie 位於不同的 host，絕不會混用。
- 允許的裝置存放在 `lan.json`，綁定 GUI token：新 token（連接埠被佔用、儲存檔遺失、`/boss gui rotate`）會讓它們解除配對。它們在 Wi-Fi 存取關閉再開啟、重啟、新位址與 CA 更新之後都會保留。
- Wi-Fi 裝置能做的事與已配對的 tailnet 裝置相同，不會更多。server、遠端、Wi-Fi 與大部分 Straw Link 的控制項仍只在這台電腦的頁面上。
- 在 Wi-Fi 裝置上開啟的文件，需要裝置針對文件本身的 cookie，而文件載入的一切（圖片、樣式、回答）都經過頁面 `<base>` 中一張短效的票證，所以外洩的連結什麼也開不了。解除配對、關閉 Wi-Fi 存取或新 token 都會讓票證失效。
- 這台電腦頁面上的設定頁「手機與裝置」區塊有 Tailscale 分頁與「同一個 Wi-Fi」分頁，以及一份兩者共用的裝置清單，每台裝置都標示它的網路。Wi-Fi 分頁顯示風險與熱點建議，只有在你按下它的按鈕時才開啟 Wi-Fi 存取，並提供憑證檔案（每個檔案一個連結，標示它適用的平台）、指紋步驟、配對 QR code、代碼、位址切換、待處理的請求，以及輸入手機數字的欄位。

  來自 server 的說明與事件（連接埠被佔用、防火牆、電腦改名、沒有位址、憑證到期、裝置配對或被拒絕）都附有代碼與它的參數，頁面用英文或繁體中文呈現；防火牆說明中的 PowerShell 與 macOS 指令則完全照 server 給的內容。表示手機現在無法連線的說明（Wi-Fi 存取被擋下、連接埠被佔用、憑證已到期、防火牆封鎖）以錯誤顯示；移動過的 port、VPN、即將到期的憑證與事件則只是告知。

  來自同一位址被拒絕的配對代碼合併成一行，附上次數與最近一次的時間。當配對請求在等待而 Wi-Fi 分頁沒有開啟時，頁面的標頭會說明，按下它就會開啟該分頁。這個圖塊不會顯示在 desk 視窗或已配對裝置的頁面上。
- Straw Link 不變：加入 tailnet 仍只透過 Tailscale，而且 link 的任何部分都不在 Wi-Fi 上監聽。
- 只有預設 Herdr 的 sb server 提供 Wi-Fi 存取；其他 slot 的 server 會這麼說明。

**已安裝 app 在 Wi-Fi 上的入口。** Wi-Fi listener 也回應固定的 `/sb-app/`，使用 Wi-Fi 自己的代碼、cookie 與等待頁面。輸入的 Wi-Fi 代碼顯示為 `ABCD EFGH`，並在與 Tailscale 入口相同的八個格子中輸入，同樣寬容地解讀（大小寫、全形字母、空格、任何破折號與不可見字元）。入口的頁面會送出 `Referrer-Policy: same-origin`：在 listener 慣用的 `no-referrer` 之下，表單 post 會帶 `Origin: null`，而兌換會拒絕它。從名稱安裝的 app 在電腦位址改變時仍能繼續運作。

**防火牆。** server 絕不更改防火牆；它讀取不需提權就能讀到的資訊，並附上修正方式的說明。

- macOS：當應用程式防火牆開啟，而且封鎖所有連入連線或封鎖 `node` 時，說明會要你到「系統設定」、「網路」、「防火牆」、「選項」中允許它。
- Windows：見 [Windows](#windows)。
- Linux：不檢查；允許該子網路連到該 port，例如 `ufw allow from <subnet> to any port 8445 proto tcp`。
- 封鎖本機流量的全通道 VPN 會讓位址被提供卻連不到；說明會要你在 VPN 的設定中允許本機網路存取。

手機是否會對你安裝的憑證強制執行 CA 的名稱限制，是各平台自己的行為，要量測，不能假設。目前還沒有量測任何東西：每個平台都算未量測，並得到強烈的警告。憑證頁面、同一個 Wi-Fi 分頁和 `/boss gui lan` 覆蓋層都明白說出，手機是否限制該憑證還沒有被驗證，而金鑰的副本可以對它假冒成任何網站。下表在這道關卡（見發布說明）執行之前一直維持「未量測」；通過的平台會得到較窄的文字。

| 用戶端 | 作業系統與瀏覽器版本 | 允許位址之外 | 另一個 `.local` 名稱 | IPv6 | 已到期的 CA | 無名稱 CA 之下的另一個 DNS 名稱 (f) | 無名稱 CA 的真實葉憑證 | 郵件與程式碼簽署的葉憑證 (g) |
|---|---|---|---|---|---|---|---|---|
| iPhone、Safari 與主畫面 app | 未量測 | 未量測 | 未量測 | 未量測 | 未量測 | 未量測 | 未量測 | 未量測 |
| Android、Chrome 與已安裝的 app | 未量測 | 未量測 | 未量測 | 未量測 | 未量測 | 未量測 | 未量測 | 未量測 |
| macOS、Safari 與 Chrome | 未量測 | 未量測 | 未量測 | 未量測 | 未量測 | 未量測 | 未量測 | 未量測 |
| Windows、Edge 與 Chrome | 未量測 | 未量測 | 未量測 | 未量測 | 未量測 | 未量測 | 未量測 | 未量測 |

</details>

#### Server 面板

設定頁的 **伺服器**區塊只在這台電腦的頁面上（127.0.0.1；已配對的裝置看不到，server 對它回答 403 `local_only`）顯示，打開後呈現 sb server 的狀態（運作中、重啟中或已停止；版本；模式；運作時間；最後一個錯誤）、**重新啟動伺服器**（就地確認，說明頁面會保留它的位址並自己重新連線，接著 server 重啟，回來時頁面重新連線，若沒有就附註請開啟 `/boss gui`：只有 port 被佔用時位址才會改變）以及 **顯示記錄**（`server.log` 的最後 200 行，其中沒有訊息文字或機密）。從頁面重啟時，log 中請求者的名稱是 "GUI"；原因是一行、最多 200 個字元。

#### 每台機器一個 GUI，由 sb server 提供

GUI 執行在 sb server（[sb server](#sb-server)）中，而不是在 pi session 裡：server 在登記好它的 intercom id 之後，綁定它的兩個 loopback listener（本機與遠端），而在 Wi-Fi 存取開啟時，每個被提供的私有位址再各多一個 listener（[Wi-Fi 存取](#瀏覽器檢視)），而 `/boss gui`、`/boss gui stop`、`/boss gui remote` 與 `/boss close all` 都透過控制 socket 請 server 處理。pi session 不承載任何東西、不接管任何東西、不取代任何東西，也沒有對話框 hub，所以頁面不依賴哪個 pi 還活著。server 寫入 `gui.json`，並把同樣的 port 與 token 記錄在 `server.json`（`gui: { port, token, stopped }`）。**token 比 listener 活得更久（D27）。** 老闆決定在重啟之間保留 GUI token、CSRF 機密與已配對的裝置。

<details>
<summary>細節</summary>

老闆選擇讓 GUI token、CSRF secret 和已配對的裝置在重啟之後仍然保留。token 與 CSRF secret 放在 `gui-secrets.json`（模式 600，以 rename 寫入，和 `paired.json` 一起在僅限擁有者的資料夾；在 Windows 上由狀態資料夾的 ACL 涵蓋；ACL 回讀只在主要 slot 的資料夾列出它，次要 slot 的副本繼承資料夾的保護而不回讀），連同它們綁定的那一組 port。

server 的重啟或升級、崩潰或不正常結束後啟動的 server、重新開機，以及 `/boss gui stop` 之後的啟動，都會再次綁定記錄的 port（舊 server 仍在釋放的 port 最多等 5 秒），並保留 token、CSRF 機密與 `paired.json` 中的裝置：開著的頁面與 desk shell 會自己重新連線，手機帶 token 的起始 URL 與已安裝 app 的固定入口繼續運作，而遠端存取在曾經被想要開啟的情況下，會隨著 serve 項目指向新的遠端 listener 而恢復。兩份記錄都在 `restarting` 被清除之前帶有 token。

**新的** token 會讓每台裝置解除配對（log 會寫 `devices-cleared`；身分與意願會保留），發生在三種情況：`gui-secrets.json` 遺失、損毀或過期（一行 log，`newToken=true why=missing`、`corrupt` 或 `stale`；從 0.47 升級後的第一次啟動沒有它；由另一個帳號擁有的連結或檔案取代它的位置算 `corrupt`；`stale` 是 token 與記錄所指的不同的儲存檔，在忽略儲存檔的版本在這段期間用這些 port 執行時留下：降版，或 0.45 host）、listener 無法取回它的兩個 port 而移動了（`why=moved`；遠端 port 也算），以及 `/boss gui rotate`（確認之後；同樣的 port 換新 token 與 CSRF 機密，每支手機都解除配對，已停止的 GUI 被啟動，並開啟新位址；`why=rotate`）。

接著舊 token 與 CSRF 機密會得到 403，開著的頁面會說這個位址在此無法使用（在舊位址載入頁面會得到同樣的說明，是一個簡短的 HTML 403，當 `Accept-Language` 要求時會是繁體中文），而手機要掃新的 QR code（已安裝的 app 則輸入配對代碼）。**老闆接受的風險：** 另一個帳號若在兩個 server 之間的空檔綁定了 port，就會收到開著的頁面或 app 送出的東西（URL 中的 token、請求中的 CSRF 機密），而且在它釋放 port 之後這些機密仍然有效。

在遠端 port 上，空檔更寬：正常離開（以及嚴重的 JavaScript 錯誤）會把 serve 項目拿掉，但 SIGKILL、記憶體不足被終止或斷電，會讓它仍指向已死的 port，所以佔住那裡的人會收到已配對手機的請求，路徑中帶有 token。它因此得到的比那支手機更多：有了 token，它就能在本機 port 上開啟這台電腦的頁面（本機 listener 根據 token 與行程自己設定的 `Host` 標頭來放行），並讀取 CSRF 機密，那就是本機頁面的完整權力（重啟、link 設定、spawn、輸入機密）。

把手機解除配對不會終結它；只有 `/boss gui rotate` 會，而「port 被佔用」規則只抓得到下一個 server 啟動時仍佔著 port 的佔用者，抓不到已經放手的。`/boss gui rotate` 就是面對你不信任的空檔時的答案。升級後的第一個 server 可能發現 0.45 或更舊的 pi session 仍在承載 GUI：它請那個 session 交接，這是新版一直都能做的（`server/stop` 搭配 `take`；它的 serve 項目會隨之移除），等待最多 5 秒直到沒有東西接受它的 port 上的連線（等待期間不會對該 port 送任何東西），並在取回時，用自己的 token（舊 host 從未儲存過）綁定同一個 port（只有在 `gui.json` 指名的行程仍在執行、而且它的啟動時間已知並與 `gui.json` 記錄的一致時：記錄的行程已不在的 port 不會收到任何東西，行程啟動時間尚未知或沒有記錄的也不會，因為在 Windows 上崩潰 host 的 pid 常是另一個行程的，它可能佔著那個 port。

啟動時間最多等 6 秒；等不到時，交接會被略過並記錄為 `gui-reclaim-skipped`，server 的 GUI 移到另一個 port），所以遠端存取會恢復在 server 的 listener 上（舊 host 提供的頁面停止運作：它的 token 屬於舊 listener）。server 本身絕不被接管：對它要求的接管會得到 409，舊的 session 接著把 GUI 回報為過期並放著不管（只有該版本單純的 `/boss gui stop` 會被接受，當成刻意的停止）。

`/boss gui` 是老闆自己的啟動：沒有 server 在執行時啟動 sb server，啟動刻意停止的 GUI，開啟瀏覽器，並印出 URL。`/boss gui stop` 只停止 GUI listener（`gui.json` 中的 `stopped` 與 `server.json` 中的 `gui.stopped`）；server 繼續執行它的其他服務，而重啟會保留這個停止，老闆自己的 `/boss server restart` 也一樣（它只清除 server 自己的刻意停止，`/boss server` 與 `cli.mjs serve` 也是如此；只有 `/boss gui` 與 `cli.mjs up` 的 gui 步驟會啟動刻意停止的 GUI）。

沒有任何自動請求會啟動刻意停止的 GUI：`/boss close all` 會說它被停止，並留給 `/boss gui` 或 `cli.mjs up` 處理。當遠端存取開啟時，`remote.json` 記錄 serve 項目的目標、server 的 PID，以及該行程何時啟動（`paired.json` 比 server 活得更久：遠端是否想要開啟、身分，以及裝置，這些只會隨新的 GUI token 消失），所以下一個 server 會移除崩潰的那個留下的項目：只有當記錄的 PID 已不在，或屬於在另一個時間啟動的行程時，記錄的項目才算過期，所以真正在執行的 server 會保住它的項目。

如果遠端 port 被佔用（兩個 server，或另一個行程），server 會取得另一個空閒的 port，而 `remote.json` 與下一筆 serve 項目就會寫它。

</details>

#### `gui.json` 是一份契約

除了 session 之外，顯示 GUI 的程式（straw-boss-desk shell）會讀取 state 資料夾 `$PI_CODING_AGENT_DIR/straw-boss/` 中的 `gui.json`（沒有設定該變數的 pi 使用 `~/.pi/agent/straw-boss/`）。它可以讀取 `port`、`token`、`pid`、`started`、`stopped`、`version`、`herdr`、`owner` 與 `view`；`csrf` 與其餘欄位是給 session 用的（`trust: 1` 告訴 pi 由 server 讀取它的專案信任詢問，[專案信任](#瀏覽器檢視)）。

<details>
<summary>細節</summary>

自從 GUI 移進 sb server 之後，`pid` 與 `started` 指的是 sb server，也就是提供 GUI 的行程，`owner` 是 `sb server (pid N)`，`ownerSession` 是 server 的 intercom id，`view`（選填，`standard`、`geek` 或 `raven`，老闆沒設定預設值時不存在）是 GUI 的預設檢視（`/boss gui view`；該值改變時會重寫記錄，GUI 停止期間也一樣，不認識該欄位的 shell 會忽略它），而 `stopped` 表示 GUI 被刻意停止（`/boss gui stop`）而 server 持續執行；整個 server 被刻意停止的情況則是 `server.json` 的 `stopped`。

這個檔案含有 token，所以它是機密：絕不要寫進 log。URL 是 `http://127.0.0.1:<port>/<token>/`，結尾帶斜線。**就緒**：記錄存在、不是 `stopped`，而且對 URL 的 GET 回應 200。**已移動**：重啟、升級、崩潰或不正常結束後的啟動、`/boss gui stop` 之後的啟動，以及重新開機，都會用同樣的 `token` 與 CSRF 機密以及同樣的 `port` 重寫記錄（D27：token 與它所屬的那一對 port 一起保存在 `gui-secrets.json`）。

新的 `token` 會伴隨被佔用的 port（遠端 port 也算：被佔用的那個會把 listener 一併移到新 token）、遺失、損毀或過期的 `gui-secrets.json`、從 0.45 host 的交接（它從未儲存過，並讓在它之前的儲存檔過期），以及老闆的 `/boss gui rotate` 而來。舊 token 與 CSRF 機密此後會得到 403，而且在讀取者可以把 server 當成運作中之前，兩份記錄都帶有新 token。監看該資料夾（或每 2 秒讀一次檔案），並在新 URL 回應之後，於 `port` 或 `token` 改變時重新載入；載入舊 URL 的 shell 沒有需要保留的頁面。

**消失**已不再依賴 pi session：沒有停止就掛掉的 server 會被下一個 pi session 的 look（任何 pi 在執行時約 6 秒）、它的 supervisor，或 shell 在啟動時執行的 `cli.mjs up` 重新啟動；各種狀態，以及 shell 在每種狀態下的做法，見[給 shell 的狀態](#shell-的狀態)。每次寫入都是寫到同一資料夾的暫存檔（mode 600、以隨機名稱新建）再 rename 到位，所以讀取者永遠不會看到寫到一半的檔案。

server 重啟期間，`gui.json` 仍指名它，但沒有 `started`：舊版本只在記錄有 `started` 時才接管 GUI，所以 0.45 或更舊的 pi session 都不會在重啟中途接管它，而下一個 server 會再寫入 started。這份記錄沒有 schema 版本：請釘選 pi-straw-boss 版本，這些欄位的改動只會隨新的釘選到達你。`server.json`（在它旁邊）描述整個堆疊，是 shell 要移往的後繼者：它可以讀取 `pid`、`started`、`version`、`herdr`、`mode`、`desk`、`stopped`、`restarting`、`lastError`、`log`，以及 `gui: { port, token, stopped }`；`socket`、`secret`、`intercom` 與 `intercomId` 只給 session 使用。

`gui.json` 會留在磁碟上，沒有在發布說明中註明就絕不會被移除。環境中帶有 `STRAW_BOSS_DESK=1` 啟動的 session（desk shell 自己顯示頁面）會為 `/boss gui` 印出 URL，且不開啟瀏覽器。

</details>

#### 頁面與 session 中的 Desk 模式

頁面與 session 中的 Desk 模式（`STRAW_BOSS_DESK=1`；desk shell 帶著它啟動自己的 Herdr server，所以底下的一切都有它，而 `server.json` 記錄 `desk`）。帶著這個開關執行的 server，會在它提供的頁面中，把 `<meta name="sb-desk" content="1">` 放在 `sb-csrf` 旁邊，而頁面在載入時讀取一次它，就省略 GUI 遠端存取（設定頁的**手機與裝置**區塊）；這在每次重啟之後仍成立，因為每個 server 都從自己的環境讀取該開關（`up` 會重啟沒帶它執行的 server）。

<details>
<summary>細節</summary>

隱藏只是呈現層：路由仍在，而 URL 不論如何都是憑證。desk stack 中的 session 會為 `/boss gui` 印出 URL 並且不開啟瀏覽器，而且它的配對覆蓋層沒有 **o** 鍵。當 shell 的 preload 暴露 `globalThis.strawBossDesk.pickFolder({ defaultPath, title })`（回答資料夾路徑或 `null`）時，資料夾選擇器（**＋新基地**、**＋聊天者**、**＋主 agent**，以及 Straw Link 的資料夾步驟）會顯示一個**選擇…** 按鈕：選到的路徑會經過與點擊麵包屑相同的 `POST api/dirs`，所以 server 仍是它的裁判（只限家目錄、沒有任何隱藏項目，拒絕會顯示在選擇器的備註中），而 `null` 不改變任何東西。瀏覽器沒有這樣的 hook，所以沒有按鈕。

每個 session，不論是否為 desk，在啟動 20 秒後都會檢查 Herdr 的 pi 整合是否已為它的 agent 資料夾就位：當 Herdr 回報它的 pane 中有 agent 但沒有 `agent_session` 時，它會警告一次："Herdr's pi integration is missing for this agent directory, so this session cannot join the net; run `herdr integration install pi` and restart pi."（`src/integration.ts`；列表失敗則什麼也不說）。

</details>

#### 背景分頁

頁面在 45 秒沒有訊息之後，把串流視為已死，並以從 1 秒加倍到 30 秒（±20 %）的退避重新連線，在 8 次失敗後放棄，直到分頁再次被使用。回來時（可見、取得焦點、`pageshow`、`online`），若串流已關閉或已安靜 20 秒，就立刻重新連線，並取得全新的完整快照，而不是重播錯過的內容。斷線期間，地圖會變暗，橫幅會說明並附上最後一次更新的時間。

<details>
<summary>細節</summary>

一個強制回應的覆蓋層（`gui/connect.ts`）從第一個位元組起到串流的第一份快照為止，以及每當串流中斷時，都會蓋住頁面：「連線中…」或「重新連線中…」，在 8 次失敗之後則是放棄的說明，附上「重試」。app 根節點是 inert，沒有任何點擊或按鍵能到達它後面的頁面。隱藏的分頁會暫停它的動畫，回來時只繪製最新的快照，而且除了卡住偵測之外沒有任何計時器。

</details>

#### QR 編碼器

QR 編碼器是套件自己的（`src/qr.ts`），部分改編自 Project Nayuki 的 QR Code generator library（MIT，見 [`NOTICE.md`](../NOTICE.md)）；仍然沒有任何執行期相依套件。

#### 動態會休息

一個沒人動的頁面會以影格消耗手機的電池，所以那些永不停止的動畫（旋轉的環、等待單位的 ping、工作徽章的轉圈、連線點的閃爍、地圖連線上的封包）會在 30 秒沒有輸入後停止，並以同一狀態的靜止標示取而代之（凍結的環或轉圈、等待單位的淡淡光暈）；任何觸碰、按鍵、滑鼠移動或捲動都會讓它們回來。連線的封包只在它兩端的塔台之一正在工作時才行進，而手機上位於全螢幕通訊畫面底下的檔案不會被繪製。在 `prefers-reduced-motion` 下，頁面沒有這類動態，這些都不會執行。

### 檢視、主題、手機與設定

#### 主題

每份樣式表都宣告 `@layer standard, theme;`，所以主題的一般規則優先於標準檢視，不受選擇器權重或載入順序影響。
`!important` 的層級順序相反：頁面靜止、系統要求減少動態或資料過期時，仍由標準檢視的規則停止動畫，帶有 `[hidden]` 的元素也維持隱藏。
用 `<html>` 的 `data-view` 限定主題規則的作用範圍，以免已載入的主題影響其他檢視。

每個時段都要設定必填的 CSS token；選填的 token 沿用標準檢視的預設值。
`--tint` 是覆蓋層的色調，`--glow` 控制光暈強度，`--scrim` 是互動對話框背後的遮罩，`--err-text` 是錯誤文字顏色，`--ansi-*` 則是終端機的 16 種 ANSI 顏色。
標準檢視會產生八種裝飾用的 `data-slot` 元素，預設都隱藏：`backdrop`、`stage`、`head`、`map`、`hud`、`chat-edge`、`chat-corner`、`composer-edge`。
主題可以用絕對或固定定位顯示裝飾，讓它不佔版面空間，也不攔截點擊。

內建主題在 `gui/themes/<view>/theme.json` 裡宣告瀏覽器的主題色，並視需要設定時段、徽章顏色、是否顯示寄件者圖示與聲音；背景音片段也會記下實測的平均響度。
主題可用約定的資料屬性：`data-phase` 區分白天與夜晚，`data-mark` 表示單位狀態，`data-vary` 給每個項目 0 到 7 之間的固定值，清單重新排序也不會變。
`gui/themes/contract.json` 列出可用的 token、裝飾位置、選擇器與宣告檔欄位；`tests/theme-contract.test.ts` 固定 v1 的名稱清單，並依約定檢查各主題。
第 1 版只允許新增；移除項目或改名都必須升版。

裝飾若會隨即時資料重繪，請用點陣圖或 CSS 漸層。
即時地圖用 `node scripts/paint-trace.mjs` 量測：兩次追蹤都停用 Chrome 的 `NavigationPredictor`，主題在 10 秒內的 `PrePaint` 事件數不得超過標準檢視的 3 倍。
執行 `npm run gui:build` 後，`npm run budgets` 會列出所有檔案的原始大小，以及 CSS 和 JavaScript 的 gzip 大小。
測試除了檢查原始大小是否超過設計上限，也檢查各項量測是否超過記錄值加上容許量；容許量取記錄值的 1% 與 2,048 位元組中較大者。
樣式檢查用 `scripts/style-matrix.mjs` 在五條路由、兩種寬度下擷取頁面靜止時可重現的樣式快照和截圖，每個建置版本都須一次跑完整套，不可拿不同次的結果拼湊。
標準檢視既有元素的計算樣式必須與基準完全一致，新加的裝飾位置也必須隱藏。
另以標準檢視的截圖比對像素差異。
完整規則與擷取指令見[主題介面約定規格](specs/2026-11-26-theme-contract/spec.md)。

#### 手機版面

手機版面（未發行；螢幕寬度最多 640 px，桌面不變）。紀錄佔滿螢幕：在主 agent 有三則 steer 排隊或塔台正在等老闆時，紀錄至少佔 390 × 844 視窗的 55%（原本是 29% 和 33%），而第一個基地從地圖頂端 160 px 以內開始。

<details>
<summary>細節</summary>

地圖沒有位置列，也沒有單位的關掉：**單位的關掉只在它的通訊畫面標頭中**；**基地和小隊的關掉**（同一個按鈕，同樣的確認和拒絕）在它標頭的 `⋯` 後面，而標頭自己的 `⋯` 在存在時容納**移除已完成**。塔台的通訊畫面標頭是一列（返回、名稱、資料、`⋯`），**＋主 agent** 和**關掉塔台**在它的 `⋯` 後面，位於通訊畫面｜終端機的切換之上。老闆的對話是一行，附一個 `⋯`，容納離開、新建、該行截掉的資訊，以及事件 run的標籤（只有事件 run時，它寫成「Event runs · n」）。

排隊中的訊息在有兩則以上時收合成一列「n queued」；點按會開啟清單，並可編輯所有 steer。助理的訊息沒有頭像欄，小隊的單位是底板在名稱旁邊的列，而手機的左側窗格寫出塔台和它的狀態。`⋯` 是一個 44 px 的按鈕，開啟 popover（Escape 或點擊外面會關閉它，焦點回到按鈕；方向鍵、Home 和 End 在它的控制項之間移動；有作用的控制項會關閉它，離開和新建則為了它們的結果而保持開著），而在 640 px 以上，這個按鈕不存在，它的控制項回到它們一直所在的列，方向鍵也再次屬於頁面（`gui/menu.ts`）。

已完成子 agent 的**移除**佔它自己在文字下方的一列，所以它的狀態和註記保有卡片的寬度。問題的卡片作為一個整體捲動，在下面還有內容時，送出列上方有「More below」提示和漸層。在 360 px 的螢幕上，老闆對話的那一行可以佔兩行（顯示它結束的時間），輸入框是一列（＋、框、送出），直到框被點按或有文字；有排隊 steer 的主 agent 和正在等待的塔台，紀錄至少佔 360 × 740 的 55%。開著的對話 `⋯` 在頁面重繪時保持開著，並帶著離開或新建的結果。

</details>

#### 檢視：自動、標準、極客、鴉閣

檢視：自動、標準、極客、鴉閣、繪本、淡墨（每台裝置各自設定，預設值來自 server）。設定頁的「這台裝置」群組有六個選項（自動、標準、極客、鴉閣、繪本、淡墨；鴉閣與繪本在接下來的項目中說明），選擇保存在這個瀏覽器的 `localStorage`（`sb.view`）。ADE 有自己的檢視（`sb.view.ade`），預設是淡墨，系統要求更高對比時則是極客。設定頁會標示並調整你進入設定前所用模式的檢視（從禪進入時是「儀表板的檢視」）。`gui/view.ts` 最先讀取這些設定，並在任何東西繪製之前，於 `<html>` 上設定 `data-view`（以及瀏覽器的 `theme-color`）。禪不是檢視，而是一種模式，從任何檢視都能用頁首的模式切換進入（繪本之後的項目）。**標準**就是上面的色盤。**淡墨**在儀表板裡沒有立體效果或動態：兩種深色背景、兩種灰色文字，另有一種顏色，只標出等你處理或因錯誤停下來的地方。在 ADE 裡，它給每種狀態各自的顏色，清單有自己的底色，並依裝置時鐘在 06:00 到 17:59 使用淺色。

<details>
<summary>細節</summary>

**極客**是一個終端機：黑色表面、一種 13 px 的等寬字型、每種文字顏色在每個表面上至少 7 : 1，每條邊框至少 3 : 1（`tests/geek-contrast.test.ts` 對樣式表的 `[data-view="geek"]` 區塊做這個運算，包括色調），沒有動態、光暈、漸層或按下凹陷（「動態會休息」的靜止標示一律開啟），四邊都是一條單純的邊框，而每個狀態也以單位名稱前的文字標籤呈現（`[WORK]`、`[WAIT?]`、`[CMD◈]`、`[IDLE]`、`[DONE✓]`、`[ERR!]`、`[UNKN]`），連線用文字表示，提醒、音效與背景音的開關顯示為 `[On]` 與 `[Off]`（標準在圓點旁顯示同樣的字），而被選取的東西（分頁、模式開關、選取的資料夾）以反白顯示。

**自動**，以及遺失或無效的儲存值，在老闆設定了預設值時跟隨 server 的預設值（見下），否則是標準，而在系統要求更高對比時是極客（`prefers-contrast: more`，即時跟隨）；沒有淺色版本。**server 的預設值**只能從 pi 設定：`/boss gui view geek`（或 `standard`、`raven`、`storybook`、`quiet`，或會清除它的 `auto`；`zen` 會被拒絕，因為禪是模式；單獨的 `/boss gui view` 會告訴你目前的值，而 `gui-prefs.json` 仍寫著 `zen` 時會多一行說明，這個值讀作 `auto`）透過控制 socket（`gui-view`）請 sb server 處理，設定它是老闆自己的指令，所以它會啟動沒有在執行的 server，但不會啟動被停止的 GUI，而告知只是讀取：它什麼也不啟動，所以被刻意停止的 server 會維持停止），server 把它保存在 `gui.json` 旁的 `gui-prefs.json`（`{"v":1,"view":"geek"}`，mode 600、以 rename 寫入；遺失、損毀或屬於他人的檔案，或這個版本不認識的值，都是 `auto`，寫入失敗會被告知且不改變任何東西；明確設定記憶體中已有的值仍會重寫沒有寫著它的檔案，所以 `/boss gui view auto` 會取代這個版本讀不懂的值，而啟動 server 不會重寫任何東西）。

退回較舊的版本，之後再升級：舊的 server 把它不認識的值（鴉閣之前的 `raven`）讀成 `auto` 並提供自動，但它不動這個檔案，直到被告知不同的值，所以升級會把這個值帶回來，除非老闆在舊版本上設定了另一個預設值（在那裡明確設定自動對它是 no-op，因為記憶體中的值已經是 `auto`）。禪還是檢視的版本寫下的 `zen` 也同樣讀作 `auto`，並留在檔案中，直到老闆設定預設值。頁面絕不寫入它，而已配對的裝置（Tailscale 或 Wi-Fi）也沒有任何路由能寫入：唯一的入口是控制 socket。

server 會把它寫進它提供的每個頁面，作為 `<meta name="sb-view" content="auto|standard|geek|raven|storybook|quiet">`，所以跟隨 server 的裝置在第一個影格就畫出預設值（沒有閃爍，在 desk 視窗或已安裝的 app 中也不必設定任何東西），把 `view` 放進每條串流的 `hello`，並在它改變時對開著的串流送出 `view` 事件，所以開著的頁面立刻切換而不需重新載入（錯過事件的串流會在它重新連線的 hello 中得知）。處於自動的裝置跟隨它，在設定頁標示為**跟隨伺服器（極客）**；選了標準或極客的裝置保留它的選擇，而預設值絕不存放在裝置上。

當預設值是 `auto` 時，每台裝置都回到它自己螢幕的對比偏好。`gui.json` 把預設值當成選填的 `view` 帶著（`standard`、`geek`、`raven`、`storybook` 或 `quiet`，絕不是 `zen`；`auto` 時不存在），給在頁面載入之前就繪製視窗的 shell 使用。在 `forced-colors` 下，系統的顏色接手，而狀態形狀會得到外框；QR code 與終端機保留它們自己的顏色。`calm.ts` 在極客和淡墨中不執行任何計時器，ADE 除外。

</details>

#### 鴉閣（Raven Keep）

鴉閣（Raven Keep）是標準檢視的哥德式外觀，版面與互動都相同（只在頁面顯示它時才載入）。只有深色：帶冷紫調的近黑底色、骨白文字、等待用燭金、失敗用血紅、休息用霧灰，每種文字顏色的對比至少 4.5 : 1。

<details>
<summary>細節</summary>

它帶來自己的十個角色圖示（每個圖示都透過 `iconRef`；標準的保留作為後備）、自己的英文與繁體中文角色名稱（主塔台是 Raven Keep / 鴉閣，老闆是 the Count / 伯爵，塔台是 Steward（管家），主 agent 是 Spawn（血僕），聊天者是 Wolf，子 agent 是 Bat，前哨是 Coffin chamber，未編列的單位是 Ghost，通訊是 Ravens（中文為通信）），以及在繁體中文裡隨名稱一起切換的一組句子（每則說到塔台的訊息改說管家，說到主塔台的改說鴉閣，沒有塔台的基地改說自主活動；英文句子沿用基本用詞）。它還有一個給分頁圖示用的紋章，一聲鐘樓報時的鐘響，取代標準的問題片段，仍在同一個音效開關和音量之後（鐘是在要求答案；這裡完成和失敗同樣不響），以及天氣的兩段錄音，在背景音開關和音量之後：背景圖下一段 4 秒的雨聲，以一個 Web Audio buffer source 無縫循環，和每次閃電後 1 到 2 秒的遠處雷聲，兩者都很小聲（`bell.mp3`、`rain.mp3`、`thunder.mp3`：Casper 免費音效，單聲道，第一次用到時才取得，不屬 MIT 授權；見 NOTICE.md）。

主塔台頁面與地圖在它們後面畫一幅插圖（霧上的城堡與地窖門），只用 CSS 做動態：飄動的霧、亮著的窗與燈籠、蝙蝠、一隻烏鴉，以及遠方的閃電，最多每 61 秒一次（第一次在圖片顯示後 7 秒：天空中一道分岔的閃電，以不到 0.3 秒的雙脈衝出現，接著圖片亮一秒，然後是雷聲）；減少動態時既不畫閃電也不畫光暈。地圖的面板與圖例在圖片上疊 0.66 的黑，所以文字在最亮的閃電畫格仍保持 4.5 : 1；聊天、工作區與設定頁維持素面。單位的聊天頁面依單位的角色在通訊畫面後畫出城堡的一個房間（塔台是書房，主 agent 是大廳，子 agent 是地窖，其他是圖書室），罩著一層深色紗，燭光以透明度呼吸。

標準會掃雷達、轉環與 ping，城堡則在同一座塔、名牌和徽章上畫出別的圖形，而且沒有東西旋轉：工作中的單位得到一個印記，一個環從底部兩側向上畫到頂端的菱形，然後淡去（4.2 秒），盤下有兩層呼吸的霧，小徽章上有一隻拍翅的蝙蝠（0.9 秒）；等待中的單位得到在盤內脹縮的魂火（3.2 秒），上方是呼吸的點狀環，它的小徽章上下浮動（2.4 秒）。兩者不只在色調上不同，形狀也不同。每個圖形只移動或淡化一張固定的圖（只用 `transform` 和 `opacity`），所以不論多少單位在工作，一個畫格都不需要重繪任何東西。這一切與天氣，在 `prefers-reduced-motion` 下、頁面靜止後（`data-calm`），以及強制色彩下都會停止，每種狀態此時保留一個靜止的圖形：帶菱形的實心印記，或帶魂火的點狀環。連線覆蓋層的環同樣是帶魂火的點狀環。在細緻指標上，靜止不會停掉閃電、烏鴉的光與轉頭，、雷聲與雨。

手機（600 px 以下）把圖片畫成覆蓋螢幕高度、靠左固定讓城堡露出，沒有蝙蝠、飛行者和主塔台頁面上棲息的烏鴉；瀏覽器支援 `backdrop-filter` 時，大型面板（基地、通訊畫面、檔案與時間軸、設定群組、面板）是蓋在圖上的毛玻璃（#0a080e 的 72%、8 px 模糊，面板為 88%；主塔台頁面的通訊畫面較薄，2 px 模糊下 18%，所以城堡能在後面讀出來），文字在閃電高峰時圖片最亮處仍保持 4.5 : 1。

每個檢視都把 pi-better-show 的 `--pbs-*` token 對應到它自己的色盤（`tests/pbs-tokens.test.ts`），所以文件或聊天項目中的 pbs 元素跟隨檢視。`/boss gui view raven` 和其他的一樣設定 server 的預設值；當預設值移到 raven 時，顯示禪的頁面維持禪，而帶 `prefers-contrast: more` 的自動仍是極客。

</details>

#### 繪本（Storybook）

繪本（Storybook）是標準檢視可愛、舒心的繪本外觀，版面、互動與用詞都相同（只在頁面顯示它時才載入）：一本壓花手帳，卡片是用紙膠帶貼住的紙頁。它跟著裝置的時鐘走：06:00 到 17:59 的白天是奶油色紙與深梅紫墨色，18:00 到 05:59 的夜晚是深藍夜空上的灰紫紙頁，兩者每種文字顏色的對比都至少 4.5 : 1。

<details>
<summary>細節</summary>

時段看裝置的本地時間，不看 server 的，也沒有設定（`gui/phase.ts`；示範頁用 `&phase=day` 或 `&phase=night` 指定）。`boot.js` 在設定檢視時一併在 `<html>` 設定 `data-phase`，並在第一個影格之前塗上該時段的 `theme-color`（白天 `#fbf5e9`，夜晚 `#111a35`），所以夜裡開啟的頁面不會先畫成白天。頁面上，主題的時鐘排一個到下一個 06:00 或 18:00 的計時器，並在頁面再次顯示時（`visibilitychange`、`pageshow`）以及收到快照時（最多每分鐘一次）再看一次，因為睡著的手機會跳過計時器，而時區改變會移動分界。到了分界，顏色立即切換，不需重新載入，分頁的 theme-color 與等待徽章會重畫（白天是奶油色上的蜂蜜色，夜晚是夜空上的燈金色）；焦點、草稿、捲動位置與開著的對話框都維持原狀。

每張卡片、按鈕、分隔線與文字框都保留手繪的線：一條細而略不平整的外框，由 `border-image` 中的一張 PNG 畫出（每個時段一張），疊在細緻的紙紋上。一條紙膠帶把每個基地、主塔台橫幅與提問對話框貼在頁面上，提問卡是一張有橫線的紙。通訊頁是一整張筆記本紙頁：橫線與紅色邊線、左側的打孔、頁頂兩條紙膠帶，每位說話者的動物以印章蓋在頁緣；通知在網路找得到寄件者時蓋上寄件者的動物（子代理的回報是蜜蜂），找不到時是青鳥。老闆的訊息是天藍色紙條，通知是紫色便條，收起的工具呼叫是一枚小標籤貼紙。寬頁面上，角落小插畫（白天是兔子看書，夜裡靠著提燈打盹）停在對話的角落；窄頁面上則放在最後一則訊息之後，文字欄寬約 800 px 為止，所以文字不會壓到插畫。送出是深綠色的印章。這些都不會動，也沒有任何濾鏡做動畫；只有單位工作時，一隻蜜蜂沿著輸入框上緣飛。它是第一個淺色主題：覆蓋層混入墨色，`--glow` 設為 0，終端機在兩個時段都維持深底。強制色彩下既不畫紙膠帶也不畫手繪線。動物代表角色：老闆是兔子，主塔台是貓頭鷹。單位工作時，鉛筆寫上兩筆；等待時，信封翹起一角；出錯時，小旗搖一下；閒置時則是一彎月牙。白天有浮雲、蝴蝶和落葉，夜裡有星光、螢火蟲和樹屋的窗燈。進入靜止狀態、減少動態或使用強制色彩時，圖形都靜止不動。開啟音效，收到問題時會聽見一聲拇指琴。背景音有獨立開關，只在背景圖可見時播放：白天是鳥鳴，夜裡是蟋蟀聲。

</details>

#### ADE

ADE 是日常開發用的模式：左邊是一列 agent，旁邊是一段對話。從頁首的模式切換進入，**ADE** 排在三個選項的第一個，接著是**儀表板**和**禪**。ADE 有自己的檢視，預設用淡墨。沒選過模式的裝置會在儀表板開啟。

<details>
<summary>細節</summary>

清單和對話周圍的介面是一個獨立的載入區塊（`gui/ade.ts`、`gui/adelist.ts`、`gui/ade.css`），頁面第一次進入 ADE 時才載入。對話則是每種模式都有的 session 檢視（`gui/session.ts`）。設計見 `docs/specs/2026-12-24-ade.md` 第 4 節。

**清單。** 最上面是 `要你處理` 這一組：先列出所有在等你的 agent，再來是因錯誤停下的，最後是停住的，各自以等最久的在前，並寫出它問了什麼，或還有幾項待辦可以接著做。這裡顯示五位，其餘只計數。底下是各專案和所屬的 agent，按手機抽屜的方式分組（`gui/grouping.ts`）。每一列只出現在一個地方，專案會標明有幾位列在上面。專案的塔台不另占一列：它是專案標題列右側的按鈕，有塔台圖示和狀態（閒著時不寫字），按下去就打開塔台的對話；塔台的子 agent 排在該專案的最前面幾列。塔台需要你、出錯或停住時，也會列在**要你處理**底下，以專案名稱稱呼；搜尋 `塔台`、`tower` 或專案名稱都找得到。每位 agent 占一行：圖示、名稱和狀態（`gui/adestate.ts`，對話的頁首也讀取它）。子 agent 收合在啟動它的 agent 底下。指標或鍵盤停在清單上時，各列不會移動，狀態和時間仍會更新。搜尋框不會讓清單停住。切換到另一位 agent 時，它那一列會捲進畫面。搜尋也會查收合的項目，按 Enter 開啟第一位找到的 agent。按 **＋** 在目前的專案開啟一位 agent。每一列對應的是 agent，不是 session：交接後沿用同一列和同一網址（`a/<agent>`）；前一個 session 還在關閉時，會在底下另列一行。

**每一列的選單。** 在清單的列上按右鍵、長按（觸控螢幕，500 毫秒）或按鍵盤的選單鍵（或 Shift+F10），會列出能對它做的事。agent 有*開啟對話*、*終端機*、*資訊*、*複製名稱*、*展開*或*收起*子 agent，以及分隔線下方的*結束這位 agent*；子 agent 沒有終端機和結束，結束後則有*移除*；一般終端機、專案、收合的項目和已收起的列各有自己的動作。選單只列出頁面別處也有的動作，每個動作都走同一條路徑，也會一樣要求確認。在手機上，它是蓋在清單上的共用面板。按住 Shift 再按右鍵，會打開瀏覽器自己的選單（`gui/ademenu.ts`、`gui/adeacts.ts`）。在清單、頁首、選單和`看下一位`裡，名稱會省略開頭的 `main · `，開頭的 `tower · ` 則改用頁面的文字（`塔台 · `）；搜尋和*複製名稱*使用完整名稱。

**agent 為什麼停著。** 沒在做事的 agent 會在該列末尾標出原因：*停住了*、*監看中*、*15:00 再看*、*排隊第 3*，或*等某人*。server 從 session 的 bridge（`src/restfacts.ts`）以及自己掌握的盯守與隊伍（`src/restnet.ts`）取得資料，對主 agent、工作者和子 agent 都用同一套規則（`src/rest.ts`）。**停住了**表示上一輪結束至少 5 分鐘、還有可以接著做的待辦、沒有任何工作在跑，也沒有東西會叫醒它：沒有迴圈、`boss_watch`、隊伍裡的位置，或已知何時解除的用量限制。任何一項讀不到，該列就寫明狀態不明。剛停下來或沒有未結事項的 agent 則顯示*閒著*；點**資訊**可看到是哪一種。停住的子 agent 不論有沒有收合，都會自己列在**要你處理**底下。

**上線清單。** 用 [`ship`](specs/2027-01-01-ship-registry.md) 交件的 repository，在它專案的主 agent 底下有一列 **Ship list**（`上線清單`），末尾最多兩個數字，例如 *合併中 2 · 等合併 1*。它放在這個 repository 原本的火車、整合員和發布者所在的位置；還在用火車的 repository 維持那些、沒有這一列，同一個視窗可以兩種都有。一週沒有東西進來的 repository 沒有這一列，第一天除外。主 agent 的列在原本顯示時間的位置寫它最新那一件到哪裡了；*已上線* 在你看過之後消失。等你處理的放在 **要你處理**：一份計畫、還沒經你同意的部署指令，以及無法告訴任何 agent 的停住。已經有 agent 接到的停住不算你的，不會放進去。
點這一列打開頁面（`gui/ship.ts`、`gui/shipread.ts`、`gui/shippiece.ts`；自成一個分塊，清單和總覽顯示的部分在 `gui/shiplines.ts`）。它依序回答：有沒有事在等你、什麼在路上、什麼已上線、什麼退回來了，以及每個地方是哪一版。寬視窗上，你打開的東西顯示在右邊；手機上這個頁面是一張面板，每一件是 返回 的一步。路上那一件的列會帶你到它 agent 的對話；退回或失敗的那一件會打開原因和紀錄的結尾。
每次按下都指明你看到的是什麼。回答顯示在按鈕旁，原本打開的東西不在了也會留著。只有 sb 的清單顯示出來了，頁面才說某件事被暫停或繼續了；十秒內清單沒有顯示，頁面會照實說，你可以再按一次。回覆遺失後，按鈕會把同一次按下再送一次，sb 只做一次；那裡的東西之後有任何變化，就算新的一次。按下所指的東西已經變了時，什麼也不做，頁面顯示現在的狀況。指令、原因或紀錄裡，會隱藏或倒轉旁邊字母的字元，以跳脫形式顯示，例如 `\u202e`。會讓東西上線或放行的按鈕，單獨放在它所做一切內容的末尾，剛出現或剛改變後的半秒內按了不算，按著 Enter 也不算。你指著清單時任何一列都不移動，各列自己寫明它後來怎麼了。沒有連線時，頁面寫明內容是什麼時候的，按鈕都不能按。
在**總覽**上，同樣的數字是基地上的一個標籤，這裡沒有基地的專案則放在頁首，點它會在地圖上方打開這個頁面。展示：`?ade&ship=<state>`（`gui/demo-ship.ts`）。

**資訊**會寫它從什麼時候起停著、在監看或等待什麼，以及哪些待辦能接著做、哪些還不能做。**請它接著做**會對停住的 agent（包括子 agent）送出和**再試一次**相同的訊息，每次停住只送一次；過了 5 分鐘還沒開始新一輪，按鈕才會再出現。舊版 session 仍顯示原本的狀態。另一台電腦上的 agent 目前不顯示原因。如果主 agent 只用文字向你提問，sb 會先給它一輪改用卡片提問，ADE 才把它列為**停住了**。不需要你回答的主 agent，同一則提醒會要它寫下在等什麼，或接著做。那一輪之後仍符合條件，或提醒送不到時，ADE 才會列出它。停住的 agent，對話末尾的卡片上也有同一個按鈕，並寫出可以接著做哪些待辦。按卡片上的`知道了`，它就會離開**要你處理**，直到下次停住為止；這只記在這個瀏覽器裡，agent 不會收到任何訊息。

**對話。** ADE 沒有地圖，所以會回到你在這台裝置上次查看的 agent；沒有的話，打開第一位在等你的。問題出現在對話末尾，不會跳出對話框；只有詢問是否信任資料夾仍用對話框。按**終端機**會在對話下方開啟終端機（手機上則取代對話），再按一次關閉。**資訊**會以面板顯示 agent 的資料，裡面有「結束這位 agent」。agent 展示的文件會留在面板裡，不會自行開啟。Escape 只關閉面板，不會離開這位 agent。手機上的面板都用同一種樣式（`gui/psheet.ts`）：從底部列上方滑出，不會蓋住底部列；在面板把手、標題列，或尚未捲動的內容上向下滑即可關閉，不能向左或向右滑。有問題、終端機操作步驟或已輸入內容的表單時，面板會改收在標題列下方，只留一行；按返回或點面板旁邊也一樣，不會回答問題、關掉操作或遺失輸入。轉動手機不會改變目前開啟的內容。

**一般終端機。** 專案內沒在跑 agent 的窗格，例如開發伺服器，列在該專案末尾（`src/plainpanes.ts`）。這台電腦的頁面和已配對裝置都看得到，operate session 則看不到。打開後會看到即時畫面，可以像在 agent 的終端機一樣輸入：電腦上用鍵盤，手機上用按鍵板和它的**鍵盤**按鈕。按鍵直接送到在那裡執行的 shell 或程式，不需確認，和在 Herdr 裡一樣。沒有東西在跑的終端機，那一列的尾端有個叉，選單裡也有*關閉*，按一下就關，不會再問。`關閉 N 個空白的` 會關掉專案裡所有這樣的終端機，可以從終端機那一行或專案選單按。除了提示字元自己的輔助程序，沒有其他程序占用這個終端機（前景、背景、暫停或已脫離的都算），而且 shell 停在提示字元等輸入，才算沒有東西在跑（`src/shellidle.ts`）。打了字卻沒送出時看起來也是這樣，載入的指令檔用 `select`、`vared` 或 `read -e` 提問時也一樣。有頁面在看的時候，每次讀取整個網，會由一個程序一起讀所有終端機。頁面送出 `close/plain {ids}` 後，server 會在關閉前再讀一次每個終端機（`src/plainclose.ts`）：已經有東西開始跑的會留著，那一列會寫出在跑什麼。專案的最後一個窗格也會留著，因為關掉它，Herdr 會連工作區一起關閉。讀不到狀態的不提供關閉，在 Windows 上則全部不提供。

**記住位置。** 頁面開著時，ADE 保留自己的網址：切回儀表板會回到離開時的位置，切回 ADE 則回到原來的 agent。agent 與收合狀態保存在這個瀏覽器的 `localStorage`（`sb.ade.agent`、`sb.ade.folds`）。

</details>

#### 禪

```mermaid
stateDiagram-v2
    [*] --> rest
    rest: 靜止（呼吸圓圈）
    rest --> card: Enter，有項目在等
    card --> answered: 回答或稍後再說
    answered --> card: 下一個項目
    answered --> rest: 沒有了
```

頁面有三種模式：ADE、儀表板（以裝置自己的主題顯示的頁面）和禪；切換鈕在頁首最前面，三種模式下位置都相同。禪是模式，不是檢視，Esc 絕不會離開它。禪一次只顯示一件事。**項目**就是在等你的事，例如單位的問題、信任問題或塔台的等待，會以一張卡片出現。禪靜止時是一個呼吸圓圈，沒有卡片會自己佔住畫面：它們等你按 Enter。你讀著的卡片絕不會被換掉或抽走。

<details>
<summary>細節</summary>

禪一次只顯示一件事（`gui/zen.ts`，一個只在模式顯示時才載入的 chunk；選擇存放在純模型 `gui/zenmodel.ts`）。**項目**就是在等你的東西：等著回答的單位、待處理的對話框、專案信任詢問，或塔台對你的等待，依它們開始等待的順序排列（會卡住 agent 的問題，例如對話框、信任詢問、盒子轉送的問題或隊友的確認，排在塔台的等待、配對請求或記憶提案之前；沒有任何卡片會在任何狀態下自己占滿螢幕，而是等待 Enter，卡住的優先，而螢幕上的卡片絕不會被取代或抽走；標準的順序不變），所以 HUD 的警示清單是同一組。

**模式。** 禪在每台裝置上是開或關，不論它的主題為何（`gui/mode.ts`；設計：`docs/specs/2026-11-26-storybook-theme/spec.md` Part A）。模式切換（`gui/modeswitch.ts`：寫著 **ADE**、**儀表板** 和 **禪**，在手機或較矮的視窗只顯示圖示）負責開關禪。它在頁首最前面，禪會隱藏頁首的其他部分，所以它始終在同一個位置；蓋在禪上面的圖層（終端機、調色盤、選單、清單）會遮住它。切換就只是切換：回到禪時和離開前一樣，卡片和你在上面選的、打的，作伴的 session，以及主塔台的條帶和草稿都在（問題在期間已回答或已改變的卡片除外）；按 **儀表板** 則顯示原本的頁面，捲動位置不變。焦點回到你原本所在的控制項，不論在卡片、對話框或訊息框裡；在切換鈕上連按兩次 Enter 或空白鍵時，第二次不會按到那裡的任何東西；按目前的模式則沒有作用。兩種模式都開著的 session 共用一份草稿：在一邊打字或送出，另一邊也會顯示。螢幕閱讀器會念出新的模式。從禪開啟的 session 會在儀表板開啟；在設定頁按 **禪** 會先離開該頁。模式保存為這個瀏覽器 `localStorage` 的 `sb.zen`，所以重新載入、新開的頁面，以及因新版本而重新載入，都會在禪中開啟。它只在頁面載入時讀取：在一個分頁進入或離開禪，絕不會切換另一個分頁。存著舊檢視 `zen`（`sb.view`）的裝置會處於禪、主題為自動，直到它離開禪，而那個鍵絕不會被寫入。設定頁暫停禪（顯示主題的頁面），離開設定頁又回到禪；在那裡選的主題在離開禪時顯示。server 不能讓頁面進入禪：`/boss gui view zen` 會被拒絕。禪顯示時，裝置的主題會在頁面閒置時載入，所以離開時直接顯示它，不會先閃過標準；它的聲音與動態只在它顯示時執行。

另外四種問題，標準把它們顯示在 Link 按鈕、Wi-Fi 通知與塔台的通知中，在禪中各是一張卡片（`gui/cardalerts.ts`、`gui/zendecide.ts`）：隊友的塔台向這台電腦提出的**確認**（允許或拒絕，下面附工具的完整參數）、**Straw Link 盒子轉送的對話框**（共用的問題面板）、**配對請求**（手機顯示的四位數字，允許或拒絕），以及塔台 run的**記憶提案**（確認或駁回）。

每一種都透過與標準那一列相同的函式回答（`gui/asks.ts`），由 server 的清單決定卡片何時結束（它不再列出的卡片會留在螢幕上，附上*已經在別處回好了*，或在它的單位離開網或關閉時附上*這個單位已離開*，它的回答關閉，直到你按 Enter、Esc 或它的按鈕關閉它；卡片的敲擊聲會響一次，之後的拒絕或失敗仍會響低沉的缽聲，而在轉送之前就被取走、之後才得到對話框的卡片會變成可回答，而不是結束），而已配對的裝置保有它在標準中擁有的權限：它不會得到配對請求卡片，因為 server 對它回答 `local_only`。加入請求留在標準。

頁面只顯示目前的項目，連同它的問題卡片（標準對話框的卡片，以同樣方式回答，包括需要終端機的回答），絕不顯示數量，也不暗示還有更多在排隊。有多個問題的對話框放在同一欄中（`gui/zenquestions.ts`）：一個問題被聚焦，展開並維持完整強度，其他的各折成一行淡化的線（標題或問題，一旦有答案就在一個點之後附上答案），其控制項不繪製，所以只有點按、Enter 或 Tab 在該行上才會被聽見，並把那個問題帶進來。

一次滾輪手勢或一次滑動移動一個問題（聚焦問題自己的捲動優先，甩動的慣性不會移動第二個），指標選取單一選項、Tab 與 Enter，以及點按某一行也是如此；比空間更高的問題會在自己裡面捲動，並且總是從頂端開啟。送出、取消、結果與**晚點再說**無論視窗多大都留在頁面上，是問題區域讓出空間。

當它因你自己的回答或取消而離開螢幕時，回答被接受時已經在等待的下一張卡片，會在 1.2 秒的結果之後接著出現，帶著缽聲而沒有停頓（回答之後才到的卡片等 Enter；在最初的 400 毫秒內，那張卡片會忽略重複的或更早的 Enter，以及任何 Enter、點按或 Esc，所以回答用的那個按鍵不能按下它；隱藏的頁面上、沒有焦點的頁面上、終端機層、調色盤或選單底下，或你在回答之後離開了禪，都不會連鎖：回來時看到的是呼吸的圓）。

最後一個回答、**晚點再說**（讓卡片休息 10 分鐘或直到它的問題改變），以及問題已在別處結束的卡片被關閉（點按可略過它）之後，會有 3 秒的呼吸停頓，而下一個項目等待 Enter。Enter 按下你取走的那張卡片的主要按鈕（絕不在文字欄位中），而終端機層的確認也接受 Enter，不過在它顯示時你輸入的按鍵會把焦點移到取消而不是確認，而它顯示後 400 毫秒內的 Enter（雙擊 Enter 的第二下）什麼也不確認。

禪中沒有任何東西會從你手上奪走螢幕：從卡片開啟的終端機會留著，直到你回去；結束或失去控制的作伴 session 會帶著一則安靜的說明（*已結束*、*已失去控制*）留著，它的輸入框唯讀、送出關閉，直到你離開它；server 預設檢視的改變只改變禪底下的主題，等你離開時才顯示；頁面的新版本（較新的 pi-straw-boss 接管了 server）也不會在你手上載入：當卡片、終端機層、作伴 session、主塔台的對話或展開的輸入、調色盤或選單開著時，一行安靜的文字會說新版本已就緒，而頁面會在禪回到呼吸的圓、沒有任何東西開著時（每秒檢查一次）重新載入一次，或在頁面隱藏、或離開禪時立刻重新載入。如果重新載入會讓你已經開始的東西消失，頁面就不會重新載入：卡片或對話框裡的回答、表單、主塔台輸入框裡的字，或還在傳送的檔案；這時儀表板會在橫幅說明。連線中斷時也會等，恢復即時更新後再決定。沒有東西會消失時，儀表板立刻重新載入。

沒有項目時，就是一個呼吸的圓與一行有出處的正念句子（`gui/zenlines.ts`）：頁面載入後從那裡開始，重新載入後不記得任何東西。`[` 與 `]` 逐一切換到一位**同伴**，一個有即時記錄與輸入框的作用中 session，經由核心的候選清單，清單在尾端繞回到圓，而調色盤的*回到呼吸*會回到圓；切到儀表板再切回來，同伴仍在；沒有 session，包括塔台，能取代它。選單與音樂清單在一層會接住關閉它們的按壓的紗幕上開啟，所以那一下絕不會到達它底下的卡片。

**Esc** 是一張表（`gui/zenkeys.ts`）：角落選單先關閉，接著有文字的欄位只失去焦點，接著按下項目的取消（無法取消時則是晚點再說），接著當主塔台的條帶的行都已清除時讓它休息，否則什麼都不會發生：不論按幾次，Esc 都不會離開禪。在禪裡的完整終端機中，焦點在終端機外時，600 毫秒內按兩次會回到禪。角落有一個全螢幕按鈕與一個選單（語言、聲音、音量、團隊；主題屬於設定頁）。

點擊、點按或按 Enter、空白鍵才能開啟選單，滑鼠移過去不會開啟；按 Esc、點選單外的空白處、選擇語言或團隊，就會關閉選單。
色盤只用深墨色。

換上新的對話框或狀態訊息時，卡片會立刻調整大小，新內容則花 0.3 秒淡入。
只有當伺服器接受你從這張卡片送出的回答（包括取消）時，卡片才會用動畫調整高度（`gui/zenresult.ts`）。
你選的項目或寫下的答案會留在卡片上，沒選的項目和其餘按鈕則逐漸淡出。
接著，卡片會收合到剩餘內容所需的高度，文字大小不變，然後整張卡片淡出。
卡片的寬度一律不做動畫。

呼吸圓圈下方的第一句引文、出處和日文原文（若有）會一起淡入。
換句時，這幾行文字會一起淡出，下一句才淡入。
開啟「減少動態效果」後，卡片會立刻顯示結果，引文則停留在第一句，不淡入淡出，也不換句。

**聲音**分為音效與音樂，兩者各有開關。

**音效**以 Web Audio 合成（`gui/zensound.ts`，沒有音訊檔）：項目占據螢幕時是一聲頌缽，完成時是一聲木魚敲擊，出錯時是一聲較低的缽；它們是音效：只在設定頁的音效開關開啟時才播放（預設關閉），音量是其音量的平方，每次播放時讀取，而且只在頁面的第一次手勢之後才響（瀏覽器讓音訊從暫停開始；在那之前到期的音效會被丟棄，絕不排隊）。

角落選單的*試聽音效*會播放它們。標準與極客保有自己的片段，而禪絕不播放那些。**音樂**是你的：agent 資料夾中 `straw-boss-music/` 的音訊檔（mp3、m4a、aac、ogg、oga、opus、wav、flac）（`~/.pi/agent/straw-boss-music/`，與 state 資料夾並列而不在其中）；GUI 的 server 在 `GET api/music` 列出它們，並以 range 請求串流（`src/music.ts`），放在與每個其他 `api` 讀取相同的 token 與 cookie 之後，而套件不附帶任何東西。每次禪顯示時都會讀取該資料夾；沒有檔案時，角落沒有 ♪。

音樂是背景音：角落的 ♪ 選擇禪是否播放它（預設關閉，存放在 `sb.zen.music`），而它只在設定頁（或角落選單）的背景音開關開啟時才發聲，音量是該開關的音量；背景音關閉時，♪ 保留位置並寫著*音樂：開啟，但背景音已關閉*，不取得任何東西，而正在播放的曲目立刻停止。

♪ 與點按喚醒音樂的頁面是瀏覽器要求的手勢，所以從角落選單開啟背景音會立刻開始一首曲目，而從另一個分頁開啟則等待一次點按。它旁邊的 ⌄ 在有兩首以上時選擇曲目（`sb.zen.track`）。播放器（`gui/zenmusic.ts`，自己的 chunk，只在音樂開啟後才取得）使用兩個 audio 元素，並在最後 6 秒把曲目與它自己交叉淡出，所以迴圈沒有空隙；音效響起時會把它壓低 6 dB。

播放從手勢開始：已儲存為開啟的開關會等第一次點按並寫著*點按以播放*，被鎖定的手機或拒絕的瀏覽器所停止的也一樣。在觸控螢幕上，頁面隱藏時音樂暫停；在桌面上它持續播放。離開禪會停止它。iPhone 的鈴聲開關會把它靜音，如同任何網頁音訊。由回答開啟的終端機（robot_hand 的*Put it in my prompt*或新的 Herdr pane，或被擋下的提示的**開啟終端機**）在禪中顯示為全螢幕層，角落有**回到禪**（上面的「需要終端機的回答會開啟它」一段）。

示範以 `?zen=item|questions|secret|words|trust|idle|alone|terminal|blocking` 開啟一個狀態（`gui/fixture.ts`；`blocking` 是塔台的等待，一個盒子的問題在 `&box=<ms>` 之後才到（`&box=<ms>` 可用於任何狀態），`settled` 是 `item`，它的問題在 `&settle=<ms>` 後於別處被回答；`terminal` 是 `item`，附一個在顯示 20 秒後自己關閉的 pane；四個 link 狀態是 `gui/demo-link.ts`，`&refuse` 讓 server 拒絕回答，而配對數字是 4821）。

禪中的按鍵：`[` 與 `]` 在你能交談的 session 之間逐一切換同伴（閒置的與塔台優先；也可以用 Option 或 AltGr 輸入，絕不在文字框內），而 ⌘K（非 Mac 上是 Ctrl+K，文字框中也可用）開啟命令調色盤：頁面的動作（同伴的 session 或終端機、設定、切換到儀表板）與角落選單的偏好（語言、聲音、音量）。頂端一行安靜的字說明有幾個單位在工作、幾個閒置，從不計算有幾件在等。

頂端一條安靜的帶子說明有多少單位在工作、多少閒置；它絕不計算在等待的。**H** 在卡片上開啟 *Context（脈絡）*：卡片內的單位 session 記錄，唯讀，只在第一次開啟時取得，同時仍可回答；H 或 Esc 關閉它（它是 Esc 表的第二步，在角落選單之後）。**Shift+Esc** 讓鍵盤離開禪中的終端機，否則終端機會接管每個 Esc（pi 會因它而中斷）；Enter 或空白鍵提早結束呼吸停頓，點按也一樣。指標留下淡淡的漣漪，而一切會動的東西在 `prefers-reduced-motion` 下停止，漂移的底色在強制色彩下停止；與標準不同，禪不論頁面休息多久都持續呼吸（圓、同伴記錄後面淡淡的圓，以及以半分鐘為潮汐漂移的底色）。

同伴的記錄與輸入框沒有方框：訊息、工具呼叫、程式碼與表格靠空白與較安靜的灰燼色區隔，而輸入框是一行。禪的其餘部分遵循同一條規則（規格的**視覺語言**）：選項是一行帶圓點的文字，選取時填滿，hover 或按鍵聚焦時變亮；選單、音樂清單與調色盤浮在模糊的紗幕上，沒有面板；你說的話以灰燼色靠右；朱砂印只標記鍵盤所在，作為圓點的環或一個字下的一條線，絕不是方框外的環。

在手機上，卡片、停頓與角落保有 44 px 的目標，選單與音樂清單開在頁面上方，而角落的全螢幕按鈕，在瀏覽器沒有 Fullscreen API 的地方讓位給一次性的「加到主畫面」提示。任何狀態上的 `&upgrade=<ms>` 會在頁面啟動那麼久之後宣告新版本（每個瀏覽器 session 一次）。示範為了畫面開啟更多狀態：`history`（已開啟脈絡的項目）、`palette`（開著調色盤的同伴）、`pause`（被擱置的項目，所以停頓會顯示），以及 `?music=<n>`（有 n 首虛構曲目的音樂資料夾；沒有音訊檔，所以開啟的曲目寫著*點按以播放*）。

</details>

#### 標準與極客中的主塔台

標準與極客中的主塔台（`gui/headpage.ts`；設計見 `docs/specs/2026-11-04-head-tower.md`）。路由 `head`（`/head`）是以鍵 `sb-head` 呈現的塔台通訊畫面：記錄中每個章節開始處有章節分隔線，輸入框（「叫醒主塔台」；`/quit` 與 `/new` 不需確認）、附有**離開對話**與**開新對話**的對話框、記憶面板、附有重試、重新送達與捨棄的通知，以及終端機模式。

<details>
<summary>細節</summary>

不同之處在標頭（通訊畫面標誌所在處是一頂金色皇冠、標題*主塔台*、狀態行）、對話框下方的**廣播卡片**（[規格](specs/2026-11-07-head-log-cards.md)：主塔台轉送的每一項指示一張卡片，它收合的那行是帶標籤的部分：*你說*（老闆自己的話，由 server 從 relay 指名的事件保存）、*主塔台送出*（它的第一行，不含老闆的引用副本）與*送給*，接著是 `11m ago · 2/3 handled`；點按會展開完整的文字與每座塔台的狀態（`answered`、`handled`、`received`、`waiting`、`no answer`；可能從沒收到訊息的等待中塔台會標示*投遞未確認*）、它最新的回答文字，以及通往它通訊畫面的連結；被主塔台指名為由較晚的一項指示所更正的指令，會帶著刪除線折疊在最新的卡片之下，附上 `corrects N earlier` / `corrected by the next`），以及對話框 ⋯ 選單中的**關閉主塔台**，它會詢問一次。在主塔台存在之前，頁面顯示輸入框與一行「第一則訊息會開啟主塔台」。

三種入口：每個路由上標頭的**皇冠按鈕**（當主塔台最新的回覆比這台裝置看過的更新時，帶一個小圓點，絕不是數字）、地圖的**主塔台橫帶**（[規格](specs/2026-11-07-head-band.md)；`gui/headband.ts`，由 `gui/render.ts` 中的 `fillHeadNode` 繪製：地圖裡的第一個東西，置中在基地網格上方，最寬一個網格欄寬、高 44 px，在版面流中所以隨地圖捲動；皇冠、*主塔台*、最新的一行，以及一個帶有主塔台等待老闆的數量的 chip，為 0 時隱藏，計算方式與主塔台頁面的列相同；整條橫帶是一個通往 `/head` 的連結，它的狀態放在無障礙名稱與 hover 中。

最新的一行是最新廣播的一行摘要（當它在最近一天內有活動時），否則是主塔台最新助理文字的第一行（最多 160 個字元），由 server 依主塔台記錄的篩選條件從對話檔的尾端讀取（`HeadUnit.line`）；兩者都沒有時為空。當主塔台未開啟時，橫帶是淡淡的虛線，寫著*未開啟*，沒有那一行或 chip。在手機上它是至少 44 px 的一行；最新的一行以省略號截斷，當橫帶窄於 240 px 時捨棄，而皇冠、名稱與 chip 一律保留。

極客與鴉閣會為它換樣式；禪沒有地圖），它是地圖連線的樞紐，連線是虛線，且只有正交線：從橫帶底部中央往下一條線到網格上方空隙中的匯流排（橫帶下方約 32 px），匯流排沿著欄與欄之間的間隙，然後沿著每一欄左邊的間隙往下，再橫跨到每座塔台的中心，所以一欄讀起來就是一條主幹加分支，而且沒有任何線段穿過卡片。連線的封包在任一端工作時沿著同一條路徑行進，以及手機抽屜的第一列。沒有任何基地再有皇冠。![主塔台的頁面：附轉送內容的對話、以 chip 呈現的詢問，以及對話框](gui-head.png)

</details>

#### 禪中的主塔台

在圓的畫面上（沒有項目、沒有停頓、沒有同伴），主塔台以一條帶子的形式位於呼吸的圓之下：它的行在老闆叫出它們之後顯示（高度容得下多少完整的行就顯示多少，最新的在腳邊、靠近輸入框；安靜時是三行，手機上是兩行；圓會先讓出空間，絕不低於 80 px），老闆的以灰燼色靠右，它的回覆以紙色靠左，而轉送（`→ Harbor API tower`）與回答各有一行簡短的註記。

<details>
<summary>細節</summary>

每一行從它第一次出現在螢幕上起清晰 20 秒，然後在三分鐘內淡到幾乎看不見並停在那裡；淡化是每一行一個 CSS 動畫，所以沒有計時器重繪。在帶子上 hover 或聚焦，或在手機上點按它（10 秒），會在 0.6 秒內把每一行緩和到清晰，並在指標離開 1.5 秒後回到它淡化所在的位置（淡化的時鐘從不停止：hover 只是把行抬起，`gui/zen.css` 中的 `--lift`）；等待老闆的等待事項會讓它的那一行保持清晰。

正念句子只在每一行都淡去時顯示，所以同一時間只有一樣東西是紙色：行變清晰時它在 0.6 秒內淡出，再以它自己緩慢的步調淡入，而在休息時它與*全部對話*連結保有它們的空間，hover 或點按只會抬起那些行，絕不填滿頁面，所以指標底下沒有任何東西會移動（醒著的帶子的行會填滿空間，沒有正念句子）。連結在輸入提示的安靜灰燼色中指出它的按鍵，*全部對話 · H*，而觸控螢幕（沒有鍵盤）不顯示該按鍵。

在行的下方，輸入是一條細線，提示是「按 Enter 和主塔台說話」；在圓上點擊、點按或按 **Enter** 會展開它（Enter 送出，Shift+Enter 換行，Esc 收起它並保留草稿，拒絕時以陶土色顯示 server 的話並保留草稿）。**H**、*全部對話*連結、向上的滾輪手勢或向上滑動，會在淡淡的圓之上以同伴的形式開啟完整的歷史（捲動時載入較舊的頁面，轉送讀起來是安靜的一行，「已送給 Harbor API 塔台」），而 Esc、H、*回到呼吸*或向下的手勢會關閉它。

**帶子預設是休息的**：頁面載入後，禪從呼吸的圓、正念句子與收起的輸入開始，不顯示主塔台的任何一行。點按或點擊收起的輸入、對它聚焦、**Enter** 或 **H**（第一次 H 把行帶上來，第二次開啟全部對話）會把行叫出來，從那時起清晰 20 秒；**Esc**、點按或點擊空白處，或焦點離開帶子（失去焦點的空輸入）會讓它再度休息，而關閉全部對話則回到休息。休息中的帶子對主塔台自己的行（塔台的回答、它自己開始的回報）以及對你的等待或問題（那是一張卡片，算在下面的提示中）保持休息，只對你送出的東西的回覆浮現。帶子的狀態屬於頁面自己：切到儀表板再切回來，它照原樣休息或清醒，輸入框的草稿也還在，而你期間在儀表板讀的內容不會叫醒它。

**卡片等待 Enter**：當禪停在呼吸的圓上休息時，不論種類（單位的對話框、信任詢問、盒子轉送的問題、隊友的確認、塔台的等待、配對請求、提案）或主塔台自己的等待，沒有卡片會自己占滿螢幕；輸入上方一行安靜的文字說明有多少張在等（「1 張卡等 Enter。不急，等你準備好。」），而 **Enter** 或點按那一行會取走下一張，卡住的問題優先。完成時，禪再度呼吸，下一張等待 Enter，只有一個例外：你自己被接受的回答之後，下一張卡片會立刻接著出現，沒有呼吸。螢幕上的卡片絕不會被打斷。當卡片在等待時，輸入的提示寫「點一下和主塔台說話」，因為 Enter 會先取走卡片。

**絕不打斷，而且 Enter 就是行動**：卡片在任何狀態下都不會自己占滿螢幕，包括作伴 session、主塔台的全部對話與終端機層；在那裡，提示放在名稱之下，或層保持原樣，而在等待期間就解決的卡片會離開計數，從未被繪製。當你閱讀時問題結束的卡片會留著，說明這件事，並由 Enter、Esc 或它的按鈕*回到呼吸*關閉；單位的下一個問題等待 Enter。

取走卡片時，焦點落在它的主要控制項（對話框的第一個選項、開啟終端機、信任、等待卡片的第一列、允許、確認、配對數字、終端機步驟的執行），而下一次 Enter 會按下它；Enter 絕不在文字欄位中觸發，而終端機按鍵板的確認（送出 Enter、送出 Escape、送出按鍵）在禪中只由 Enter 確認，絕不由按住的按鍵，或在確認顯示之前就開始的按鍵確認。沒有人在看的頁面（隱藏，或在前面但沒有焦點）會為每張卡片得到一則系統通知，只要 server 仍列出它就只通知一次。

帶子在每種狀態下都為連結保留一列、為提示保留一列，而頁面較矮時圓會讓出空間，所以卡片來去時沒有任何東西移動，而圓絕不會坐在*工作中 · 閒置*那一行後面。隊友基地的單位狀態回報與 Link 通知絕不是禪中的卡片。調色盤新增*和主塔台說話*、*主塔台的全部對話*與*在標準檢視開啟主塔台*。

減少動態時沒有淡化與緩動（清晰 20 秒，然後立刻休息；hover 立刻抬起各行）；強制色彩顯示未淡化的行，能容納多少就顯示多少（醒著時最多 24 行），並帶有 `CanvasText` 邊框。你取走的項目先占據螢幕，而帶子隨圓一起離開。![禪的帶子在圓之下：主塔台的最後幾行與收起的輸入](gui-zen-head.png) ![帶子展開輸入並有草稿，行在指標下清晰](gui-zen-head-open.png) <img src="gui-phone-zen-head.png" width="220" alt="手機上的帶子">

</details>

#### 禪中的無介面 run

打開無介面 run 後，run 在等的對話框會成為這台電腦網頁上的禪卡片，一個對話框一張，和會卡住人的問題排在同一級；圓圈下的輸入以一個對象按鈕開頭，挑了某座塔台，它的對話就是陪伴，直到你離開它（docs/specs/2026-11-24-zen-f.md）。開關關著時，禪和原來一樣。

<details>
<summary>細節</summary>

**run 卡片。** 伺服器把每個 run 的對話框以 `run-dialogs` 事件送到這台電腦自己的串流，不管頁面在看什麼；配對的裝置和 operate 控制端都收不到，所以它們的提示從不把它算進去。卡片和其他卡片一樣排隊：只有提示的字會變，沒有聲音、沒有動態，焦點不動；Enter 或點提示就取下一張，最久的卡住型卡片先來。卡片寫出誰在問（塔台和它的 base、主塔台，或這台電腦上隊友的 run）、對話框的標題與內容（核准的參數用暗色等寬字放在淡底上，每一行都列），以及塔台最後說的話；**H** 打開塔台的紀錄。核准或 confirm 有允許與拒絕（是與否），select 把選項排成選擇列再加送出，input 是一條細線欄位加送出，每張卡都有取消與稍後再說；每個回答都是標準檢視那一列送出的同一個請求。取卡時焦點落在允許、是、第一個選項或欄位上；核准卡會擋 400 毫秒，按住的 Enter 或在卡片出現前就開始的 Enter 都不作用。在螢幕上結束的卡片會留著並說明（已在別處回好，會敲一聲；執行已結束；或時間到）以及*回到呼吸*；排隊時就結束的卡片，不現身就離開計數。run 的 `boss_wait_ask` 畫出的對話框不是第二張卡：等待卡就是那張，run 在等它時它排在卡住型。

**即時文字。** run 正在寫的訊息只出現在那段對話自己的畫面（被指定塔台的陪伴、主塔台的完整對話），灰色、靜止：沒有標籤、沒有動態、沒有 live region，每 2 秒變一次；工作階段檔案的那一筆接手時不淡入。圓圈下的帶子仍只有一行工作中，暫放的通知和其他塔台的 run 行從不進入禪。

**對象按鈕。** 在展開的輸入開頭（被指定塔台的輸入框也一樣），是對象的名字加一個箭頭，44 px，沒有框。點一下、Enter、Space，或在輸入框按 Alt+↓，會在遮罩上打開清單（手機上是從底部升起的一欄，鍵盤收起）：主塔台第一，接著是頁面載入後指定過的塔台，再來是這台電腦的 base，每列最多一個灰字（對話中、工作中），從不顯示數字；桌面上清單頂端有篩選欄。↑ ↓ 移動，Enter 選定，Esc 關掉清單（它自己的 Esc 列，排第一），點遮罩也會關。選了一座塔台，或伺服器接受了打的 `@<workspace> text`，它立刻成為陪伴，草稿和焦點一起過去；標頭寫*直接對話 · <base>*。還沒有塔台的工作區顯示淡淡的圓圈、一行字（第一句話會叫醒它），以及一個帶 `to` 經主塔台路由送出的輸入框。主塔台那一列回到圓圈並展開輸入，沒有別的可關時按 Esc 回到休息中的呼吸。切到儀表板再切回來，對象不變；重新載入才會忘掉。

</details>

#### 主塔台的示範狀態

`?head=absent|talk|answers|waiting|busy` 讓主塔台上網（未開啟；一段對話；工作交給三座塔台，其中一座已回答；對老闆的等待；以及一個拒絕老闆所送內容的，用於帶子的拒絕），而 `?zen=head`、`?zen=head-open`（輸入展開並有草稿）、`?zen=head-history` 與 `?zen=head-rest`（頁面啟動後一會兒按 Esc，然後主塔台自己做出一份回報，休息的帶子不會顯示它）在禪中顯示帶子。無介面 run：`?zen=run-approval|run-select|run-input|run-ended|run-expired`（run 的對話框，兩秒後取下；`&queued` 讓它繼續等，`&rundialog=<ms>` 晚點才送），`?zen=head-pick`（對象清單打開），`?zen=addressed`（某座塔台成為陪伴並有即時文字；`&notower` 是還沒有塔台的），以及任何狀態都可加的 `&headless`。

#### 設定頁

設定頁（尚未發布；路由 `settings`，`gui/settings.ts`，GUI 改版的第 5 步）。標頭的齒輪是通往它的連結，任何人都能複製的連結也是（`settings`，或用來開啟某個區塊的 `settings/phone`、`settings/wifi`、`settings/teams`、`settings/server`；server 對每一個都回應該頁面，與任何路由一樣放在 token 之後）。

<details>
<summary>細節</summary>

它取代了設定彈出視窗，以及原本開在地圖旁邊的手機、團隊與 server 圖塊，所以地圖保有它的欄。**這台裝置**放的是人設定一次、而且一直都在的東西：檢視（自動、標準、極客；server 的預設值仍是 pi 指令）、寫著開或關的有標籤按鈕——提醒與音效（提醒還會說允許？或已封鎖，並在下面附一行說明它的意思）、音效的音量與試聽，以及語言。**手機與裝置**（Tailscale 與「同一個 Wi-Fi」分頁、標題旁有「全部解除配對」的已配對裝置）、**團隊**與**伺服器**是關閉的區塊，打開時才填入，並在關閉或離開頁面時捨棄，所以關閉的區塊背後沒有任何東西在輪詢或產生：打開手機區塊才會要求配對代碼，如同手機按鈕原本那樣。

誰可以使用各區塊與先前相同：手機與伺服器只在這台電腦的頁面上（已配對裝置的頁面有「這台裝置」與團隊，而 server 仍對它回答 `local_only`），而 desk 視窗沒有手機區塊。標頭的等待請求通知會開啟 `settings/wifi`；Escape、頁面的返回箭頭與齒輪會回到開啟頁面前所在的位置（若它是第一個頁面則回到地圖）。在「同一個 Wi-Fi」分頁中，當 Wi-Fi 存取關閉時，完整的警告（風險、尚未驗證、熱點）留在開啟按鈕上方，該按鈕是實心按鈕；只有在 Wi-Fi 存取開啟之後，它才折疊到「詳細說明」之下。在手機上每個控制項都是 44 px（`tests/phone-targets.test.ts`）。

</details>

#### 單位的圖示是它種類的

協調者是舵輪，整合員是兩支箭頭匯合，發布者是火箭，值守是燈塔，火車是原本的火車頭，被派出的工作者、偵察、規劃、審查依序是扳手、望遠鏡、鉛筆加尺與放大鏡。塔台（控制塔）與主塔台（皇冠）保留自己的，不知道種類的單位仍用位置的圖示（主 agent、聊天者、子 agent）。圖示由 `unitIcon(role, duty)`（`gui/icons.ts`）決定，畫在原本畫單位角色圖示的每個地方：地圖上的 token 與卡片、放大的基地、抽屜、檔案資料、警示的臉孔、聊天頭像，以及隊友卡上盒子主 agent 的那一列（用盒子送來的種類）。

<details>
<summary>細節</summary>

被派出的子 agent 的種類以 `Unit.duty` 傳到頁面，讀自它 session 檔前 64 KB 中第一個 `straw-boss { agent }` 條目（在它的第一個 turn 之前，由啟動腳本的 `PI_SUBAGENT_AGENT` 代替）。被續跑的子 agent 會從 pi-herdr-agents 拿到新的 id 和一支不帶角色的 `<name>-resume-<ts>.sh` 腳本，它靠帶有其 `PI_SUBAGENT_ID` 的那支腳本找到，再經由那支腳本的 session 檔與執行它的 pane，所以它保有自己的名稱、運作中的標記和種類。鴉閣與繪本各有七種單位專用的圖示；火車仍用火車頭。極客沿用標準檢視的圖示。

</details>

#### 圖示

圖示來自 Lorc 與 Delapouite 的 [game-icons.net](https://game-icons.net)，[CC BY 3.0](https://creativecommons.org/licenses/by/3.0/)（詳情見 [`gui/ICONS.md`](../gui/ICONS.md)）。沒有任何東西從網路載入：沒有 CDN、字型或執行期相依套件。

![瀏覽器檢視切換狀態](straw-net-gui.gif)

## Pane 平衡

第二個擴充套件入口 `src/balance.ts` 讓 Herdr 的分頁保持均衡。當 pi 在分頁中啟動時（每個行程一次，所以 `/reload` 不算），以及 pi 結束而 Herdr 關閉它的 pane 之後，該分頁的 pane 會沿著每個分割得到相等的寬度，而堆疊的 pane 得到相等的高度。它在 Herdr 內的每個 pi 中執行，不論是否加入，並且不動被放大的分頁。比它的 pi 活得更久的 pane（你留著的 shell）不會改變任何東西。

<details>
<summary>細節</summary>

這項工作在 `src/balance.mjs` 中以分離的 `node` 行程執行：啟動時是 `balance.mjs now <pane>`，結束時是 `balance.mjs after-close <pane> <tab>`，因為正在結束的 pi 會在 Herdr 關閉它的 pane 之前就離開。它以 `windowsHide` 啟動，所以在 Windows 上，分離的主控台子行程不會得到自己的主控台視窗。每次調整大小都根據剛讀取的版面來規劃，而系統暫存目錄下每個分頁一個的鎖（`pi-straw-boss-pane-balance/`）讓並行的 session 輪流進行，而不是把同一個變更套用兩次。

本機塔台 run的 pi（以 `--sb-run` 啟動，或在 server 把常駐 pane 交給它時由執行模式標記，`src/runmark.ts`）絕不啟動 `after-close`：它的 pane 會留下，所以輔助程式只會空等它的 30 秒。在 Windows 上這個等待很要緊：Herdr 以 `Start-Process -Wait` 啟動 `pi.cmd`，它會等待整個行程樹，所以在輔助程式結束之前，pane 都不顯示提示，而那裡下一個 `herdr agent start` 就撞上自己的逾時。隊友 run 的 pane 會在 pi 一結束就由 server 關閉，所以它的 pi 保留 `after-close`，而塔台分頁就像任何 pane 那樣重新平衡（一旦聲明這麼說，執行模式就把行程標記為 `ally`）。

</details>

## 被擋住的對話框

```mermaid
flowchart TD
    d["擴充功能開啟對話框"] --> a["herdr:blocked<br/>active: true"]
    a --> b["計數大於零時，Herdr<br/>把 pane 顯示為 blocked"]
    e["對話框結束"] --> z["herdr:blocked<br/>active: false"]
    z --> w["計數回到零：<br/>pane 恢復顯示它的狀態"]
```

Herdr 的 pi 整合在它對 `herdr:blocked` 事件的計數（`{active: true, label}` 加一、`{active: false}` 減一）大於零時，把 pane 顯示為 `blocked`，而 pi 自己的對話框什麼也不發出，所以等著其中之一的 session 看起來像在工作。第三個擴充套件入口 `src/blocked.ts` 為 Herdr 內的每個 pi 補上這個缺口，不論是否加入，包括子 agent。它把兩個來源轉送成 `herdr:blocked`：

<details>
<summary>細節</summary>

- **rpiv 的問卷**：`rpiv:ask-user:blocked`，每個開啟的 `ask_user_question` 一次。
- **任何擴充套件的每個 `select`、`confirm`、`input` 與 `editor` 對話框**（`mp-infra` 的指令審查、pi-robot-hand 的選擇器），來自 pi 的 `ui_prompt_start` / `ui_prompt_end` 事件（pi 0.84.4 及之後；在更舊的 pi 上它們從不觸發，也不轉送任何東西）。這個 relay 不包裝任何東西：pi 為所有擴充套件在每個 runner 上包裝 `ctx.ui` 一次，並對每個最外層的對話框發出一對事件（上面的回答 relay 會再包裝同一個物件，並呼叫 pi 的包裝，所以這些成對事件不變），所以重疊的對話框構成一對，從第一個 start 跨到最後一個 end，而被解決、被取消、被中止、逾時或丟出例外的對話框都同樣會結束它。

  標籤是 `Waiting for your answer: <title>`，其中控制與格式字元被換成空格，標題截斷為 80 個字元（沒有標題時是 `<kind> dialog`）。沒有 UI 的 session（print 模式）得到 pi 的 no-op `ui`，它從不被包裝，所以不發出任何東西；`/reload` 與新的 session 會載入全新的 runner 與全新的 relay，而舊的連同它們的 runner 一起被丟棄。

pi 不等待就發出這兩個事件，並逐一走過各擴充套件，所以在較早的擴充套件的緩慢 handler 之後，對話框的 end 可能比它的 start 先到達這個 relay（以真實的 runner 量測）。因此 relay 保存一個帶正負號的計數，並且只在它大於零時才回報 blocked：提早的 end 與晚到的 start 互相抵銷，而它發出的成對事件總是交替出現並平衡地結束。`custom` 對話框是刻意排除的：pi 自己的程式狀態也不把它們算成阻擋，而真正等待使用者的那些會自己回報（`ask_user_question`、`secret_drop`、配對 QR 覆蓋層）。

因為 pi 只回報最外層的對話框，所以在 `custom` 對話框已開著時開啟的 confirm 也不會被回報。同時也回報自己的對話框的工具（pi-robot-hand 的 `robot_hand` 選擇器、pi-ask-user 的輸入）在它開著時會多加一對平衡的事件；Herdr 兩個都計算，並一起清除它們。在那裡略過 relay 的那一對，會在工具的那一對先關閉、而另一個對話框仍開著時丟失 blocked。被擋住的 pane 沒有可以顯示的問題，所以 GUI 把它列為等待中，並寫著「它在等一個對話框。」，而當 Herdr 回報 pane 為 `blocked` 時，它的輸入框會拒絕提示。

</details>

## 角色包

sb 隨附它的 agent 所用的 pi-herdr-agents 角色：`roles/` 裡的 `worker`、`isolated`、`designer`、`writer`、`reader`、`scout`、`planner`、`reviewer`、`media-tester`、`visual-tester`、`adversarial-reviewer`（0.83.0 讓 `watchdog` 退休：[盯守](#盯守)）。第五個擴充入口 `src/rolepack.ts` 在每個 pi（子 agent 也一樣）把這個資料夾登記到 pi-herdr-agents 的探索事件（`pi-herdr-subagents:roles:discover:v1`，API 版本 1），並在 `session_shutdown` 時撤掉。pi-herdr-roles 帶著同樣的名稱，兩者會衝突，pi-herdr-agents 會停用這些角色：請解除安裝它。全域（`~/.pi/agent/agents/`）或專案裡的同名角色，仍然優先於角色包。

每個角色的 `tools:` 列會成為子 agent 的工具允許清單。`worker` 與 `adversarial-reviewer` 沒有這一列，可用所有工具。`/boss roles-check [folder]` 把列出的每個名稱，和它所在 session 的工具、以及只有子 agent 才有的名稱比對：pi-herdr-agents 的 `caller_ping` 與 `subagent_done`，以及 sb 的 `thread_post` 與 `thread_wait`（[審查串](#審查串)）和審查者的 `ship`（[規格](specs/2027-01-01-ship-registry.md)）。session 沒有的名稱算失敗，只有上層才有的名稱也算失敗：sb 自己的工具（`src/tools.ts` 的 `PARENT_ONLY`，全都在子 agent 之外登記）以及 pi-herdr-agents 的 `worktree_list` 與 `worktree_remove`。它預設讀 sb 自己的 `roles/`，不啟動任何程序；以 `--tools` 或 `--exclude-tools` 啟動、工具清單被縮小的 session 會拒絕執行。

### 盯守

<a id="監控者"></a>

主 agent 或火車用 `boss_watch` 請 sb server 盯著網裡的一個單位（0.83.0，[規格](specs/2026-11-23-lite-b2-d-e-f.md) §3），只有需要採取行動時，server 才喚醒它：不派子 agent 盯，主 agent 也不在自己的輪次裡查看。它取代了 `watchdog` 子 agent、它的兩個工具 `watch_read` 與 `watch_report`、server 的 `watch-report` 路由，以及 `cli.mjs watch`；後者現在以 2 結束，並指向 `boss_watch`。使用者全域或專案資料夾裡名為 `watchdog` 的角色仍能啟動，但只是一般的子 agent，沒有盯守工具。

<details>
<summary>細節</summary>

**`boss_watch({ key?, quiet?, idle?, until?, stop?, everyChange? })`**。`key` 是這台電腦的網裡某個單位的鍵或 session id，或隊友裝置的 `link:` 鍵（見下）。`quiet` 與 `idle`（`30m`、`2h`；至少 `1m`）要求 `stalled` 與 `idle` 的判定；`until` 是盯多久（值守主 agent 預設 `48h`，其餘預設 `6h`；上限均為 `48h`）；`stop: true` 結束 `key` 上的盯守；不給鍵時，工具列出這個 session 的盯守，各附最新的狀態。聊天者、塔台、隊友的輪次，以及塔台執行關閉時（`towerRuns.enabled: false`）都會被拒絕，因為送出那一行的是工作區的塔台身分；它和 `call_tower` 一樣，會先確保那個身分存在。server 回答單位此刻的狀態，第一次變化就以它為準。每個 session 的每個鍵只有一個盯守（新的取代舊的），每個 session 最多 8 個，每台 server 最多 64 個。

**判定。** 每個盯守是 server 裡一個跑 `watch-read` 的迴圈，就是監控者的工具用過的那種等待（最多 45 秒，然後再問），戳記 `since` 在 server 裡串接。預設會喚醒主 agent 的情況包括：遇到阻礙或有問題要問、停滯、閒置、離線、離開網路、完成或失敗、monitor 失敗、連結等待結束、火車停止或失敗，以及盯守到期。升級前設下的盯守也適用。
標記變更、待辦進度、步驟通過，還有其他子 agent 在執行時個別子 agent 的啟動或完成，以及單位仍在工作時順利結束的 monitor 或最後一個子 agent，都會顯示在盯守清單，並隨下次喚醒一併送出。monitor 結束後單位就此停下時會喚醒；隊友裝置的 monitor 不論怎麼結束都會喚醒，因為那台裝置不送出它的結果。
單位中間跑過一輪後再度閒置時，只有它的待辦或火車有進展，或它底下有東西結束，才會再喚醒盯守者。看不到待辦也看不到火車的單位，例如隊友的主 agent，每次閒置都會喚醒。
指定 `everyChange: true` 後，除了 `unchanged`，每個判定都送出一行：

| `state` | 什麼時候 |
|---|---|
| `changed` | 單位的標記、它在背景等待的監看或喚醒通知、某個 monitor 的狀態或結束碼、todo 進度、火車的狀態、步驟或等待事項、某個子 agent 的標記，和上次告知的不同。 |
| `stalled` | 設了 `quiet`，而單位已經這麼久沒有動靜：標記和備註沒變、沒有新的 tick、monitor 沒有新的輸出行。每段安靜期只回一次。子 agent 只有標記和備註可以算動靜。 |
| `load` | 某個 monitor 最新的進度行帶著超過它自己上限的負載（實際上這種 monitor 是火車的 gate 包裝）。每次越線只回一次。 |
| `idle` | 設了 `idle`，而這個單位或主 agent 讀起來閒置（塔台單位待命、主 agent idle 或 done）已達那麼久，從第一次讀到它閒置時算起，算到最後一次讀取開始的時間。兩次讀取之間的空檔最多只算一分鐘，因為沒有人看到它那段時間在做什麼。每段閒置只回一次。 |
| `waiting` | 這個鍵上的 link 等待開啟或改變狀態：對這台電腦的主 agent，是它發起或認領的等待；對裝置鍵，是與那台裝置之間的任何等待；對盒子的主 agent，是它發起的等待。 |
| `offline` | `link:` 鍵的裝置最後一次狀態已超過 3 分鐘（頁面的過期規則）。每段只回一次。 |
| `expired` | `until` 已過。盯守結束。 |
| `gone` | 單位離開了網；有 session 接替它時，附上接替者的鍵。盯守結束。 |

工作階段看似閒置時，本機看板和 watch 會列出它在等什麼：監看還在執行，或迴圈已觸發、工作階段尚未處理完喚醒通知。watch 會顯示等了多久，不會把這段時間報成閒置或停滯。同一個迴圈再次觸發時，原本的等待時間繼續累計。迴圈過期時，尚未送達的喚醒通知會清掉。若迴圈沒告知就丟棄通知，等候滿五分鐘後，只要工作階段已閒置且沒有排隊的訊息，sb 就不再顯示這筆等待。同時符合好幾項時，順序是 `gone`、`expired`、`offline`、`waiting`、`changed`、`load`、`idle`、`stalled`。輸出行、monitor 的最後一行、備註、tick，以及沒有超過上限的負載讀數，都不會喚醒。那一行由程式寫成，只有一行：`watch <key>: <state> · mark … · todo d/t … · monitor <id>: <status>[ exit n][, load x/y] · train … · subagents … · N link waits`；裡面沒有對話紀錄、沒有路徑，也沒有 monitor 的指令。

**讀網**。server 用 GUI 讀網的結果來判定（有頁面開著時每 2 秒讀一次，其他時候每 10 秒）。GUI 停掉時，只要還有盯守，這條路由就自己每 10 秒讀一次網。兩次讀網相隔超過 60 秒（電腦睡眠）時，安靜的計時重新開始。

**送達**。server 以工作區的塔台身分（`sb-tower-<ws>`）在 `straw-boss/control` intercom 頻道上送出那一行，也就是塔台請主 agent 關閉時用的頻道，並等主 agent 回答 10 秒。主 agent 只接受自己工作區塔台身分送來的行，交給 pi 一則自訂訊息（`straw-boss-watch`），帶 `triggerTurn` 與 `deliverAs: "followUp"`：閒置的主 agent 會開始一個輪次，忙碌的會在這一輪結束後收到，從不插進正在進行的輪次。session 沒接下的行一分鐘後再送。結束（`gone`、`expired`，以及看守的 `finished` 或 `dead`）每次重送都帶著發現時的 id，所以主 agent 會丟掉已收過的那則，並一直送到 session 收下為止；只有在 session 離開網路 15 分鐘，或送了 6 小時之後，才記進日誌、在沒送達的情況下結束盯守。

**頻率**。每個盯守每分鐘最多一則訊息，而且只送最新的狀態：等著那一分鐘的行會被更新的取代，和上次送出的相同（同樣的狀態與事實）的行則丟掉。每個 session 的所有盯守加起來每小時最多 12 則；之後的變化先留著，等這一小時過去，再用一行說明有幾則，以及它們所在的每個盯守最新的狀態。`gone` 與 `expired` 一定送出，也計入次數。

**存續**。盯守連同各自上次告知的內容存在 server 資料夾的 `watches.json`，所以 server 重啟後仍在，也不會重複（重啟後的第一個判定是事實相同的 `changed`，會被丟掉）。盯守在 `gone`、`expired` 或 `stop` 時結束，或在它的 session 離開網達 15 分鐘時結束；復活的主 agent 保有原本的 session id，盯守也跟著保留。session 從第一次呼叫 `boss_watch` 起就在這個頻道上聽，之後每次加入網時，只要 server 上有它自己的盯守就再聽一次，所以 `/reload` 之後仍收得到。

**隊友裝置的鍵**（`link:`，[規格](specs/2026-11-21-box-mac-waits.md) §5）。`link:<short>` 是這台電腦的 Link holder 最後一次在 `unit-status` 裡聽到的那台裝置（[盒子回報什麼](#盒子回報什麼)），`link:<short>/<unit>` 是它的一個塔台單位，`link:<short>/main/<handle>` 是它讓這台電腦看到的一個主 agent。讀它不花裝置任何成本：讀的是記憶體裡最新的狀態。它的檢視是裝置標籤與短 id、單位列（`state`、回報的第一行、`monitors`）或主 agent 的 `state`、`name`、`kind`、它的 `mains`、裝置的 `board`（是否在線、條目數、產能點數、預算、停機數），以及未結的 `waits`；文字照卡片的方式清理、截斷。叫醒 `changed` 的是內容：`link:<short>` 看的是它主 agent 的狀態、它看板的條目（每個主 agent 的 `now` 與項目），以及看板是否在線。只有產能變動時不會喚醒盯守；重新整理、塔台 run 的狀態與它的回報只叫醒 `link:<short>/<unit>`（2026-11-26，[值守規格](specs/2026-11-26-standing-prompt.md)）。那一行依狀態列出裝置的主 agent，並列出它的看板（`mains 3 (2 working, 1 idle) · board 3 entries · capacity 2/6 pts`）。holder 30 分鐘沒聽到的裝置、狀態裡已不再有的單位或主 agent，都是 `gone`（不認得的鍵會立即被拒絕）。

**常駐提示**。用 `boss_watch` 開始盯守的 `coordinator` 主 agent，每個 session 會在那次呼叫的結果上收到一行：它的工作看來是常駐的盯守，`boss_duty standing` 會把它設成這個種類。sb 自己從不切換種類。

server 還會再回答 `watch-read` 一個版本（舊版的監控者子 agent 會呼叫它），對 `watch-report` 則回答 `watch-report is retired in pi-straw-boss 0.83.0 …`。

</details>

### 審查串

`boss_pair` 在 `T<n>` 上保留 worker 和 reviewer 的名稱。主 agent 先派出 worker，等它貼了 `review`，sb server 才叫醒開串的主 agent 派出 reviewer。之後兩個子 agent 直接在串上討論修正（[規格](specs/2026-12-16-deferred-review/spec.md)）。

<details>
<summary>Details</summary>

**`boss_pair({ worker, reviewer, rounds?, item? })`**。名稱就是主 agent 接著交給 `subagent` 的名稱；`rounds` 是這個串允許幾輪修正，1 到 3（預設 3）；`item` 指明這一對負責的工作項目，是 todo 的 uid 或 `<session8>#<id>`，[事件帳本](#事件帳本)與 pi-evals 靠它把串對到項目上。server 為每個主 agent 的審查串各自編號 `T<n>`。兩份任務說明裡都要有一行 `Thread: T<n>`。主 agent 用 `board_read` 讀取請求，將最新的 `review` 值連同保留的 reviewer 名稱和角色交給 `subagent`。太早派工會回傳 `deferred`，不啟動子 agent、不開窗格、不排隊等名額，也不計一次執行。配對前要先啟用 sb 宿主，可用 `/boss doctor` 檢查。聊天者、塔台和隊友的輪次不能開串。同一個主 agent 最多同時開 8 個串，名稱不能和還沒關閉的串重複。這個工具在加入時和網的工具一起註冊，所以主 agent 從 session 開始就有它。

**聊天者資格**。子 agent 證明是哪個主 agent 派它出來的方式，和 0.80.0 的監控者相同（`src/server/childtie.ts`）：它的 `PI_SUBAGENT_SESSION`、`PI_SUBAGENT_ID` 與 `PI_SUBAGENT_ACTIVITY_FILE` 必須對得上那個主 agent artifacts 資料夾裡的一個啟動或接續腳本，而腳本的名稱（pi-herdr-agents 對交給 `subagent` 的 `name` 做的 `safeName`）必須是這個串的 worker 或 reviewer。同一個主 agent 的其他子 agent、別的主 agent 的子 agent，以及執行已結束的子 agent 都會被拒絕。控制 socket 不帶對方的身分憑證，所以同一個使用者的程序仍能對這一個串貼出假訊息。

**子 agent 的工具**。sb 在每個子 agent 裡註冊 `thread_post` 與 `thread_wait`，不論在不在 Herdr 裡，預設不啟用。子 agent 第一次執行、第一次呼叫模型之前，會問 server 自己是不是成員（`thread-member`）：成員的啟用工具集會加入這兩個工具，其他子 agent 則會把它們拿掉，即使角色的 `tools:` 列有這兩個工具也一樣，例如 `reviewer`、`writer` 和 `reader`。這個答案在整個 session 都有效，所以第一次呼叫之後工具清單不會再變。`thread_post({ thread, to, tag, text, refs? })` 貼文；server 寫上編號 `#n`、時間，以及 `from`，也就是連結證明的那個成員。`thread_wait({ thread, since? })` 會立刻回傳 `since`（預設是上一次等待結束的地方）之後點名呼叫者的貼文，或回傳 `closed: { by, tag, at }`。若沒有未讀貼文，worker 在第一次請求審查前等待，工具會立刻回傳 `guide`，提醒它先完成驗證再要求審查。排隊的測試要等測試本身的完成通知。若雙方都在等貼文，不論誰先等，貼了 `review` 就由 reviewer 收到 `guide`，貼了 `fix` 則由 worker 收到。貼 `note` 不換回合。合理的等待由 server 每次保留最多 45 秒，子 agent 再問一次，最長 50 分鐘。每次重新輪詢都會動到活動檔，所以 pi-herdr-agents 的卡住提醒保持安靜；中止或有訊息抵達會結束它，server 沒回應就再問（`src/holdpoll.ts`，也就是監控者的 `watch_read` 跑的那個迴圈）。等待中的子 agent 不花 token。

**等待期間監控結束**。下次 server 回應或請求逾時（55 秒）時，`thread_wait` 會先列出貼文、關串消息或行動提示，再回報呼叫者自己的監控狀態。
通知若已在等候，子 agent 只查一次審查串，不再長時間等待。
從最近一次啟動、輸出或訊號算起，若五分鐘沒有動靜，工具會提醒一次「監控狀態未知」，此時命令可能還在執行。
同一個監控稍後結束，呼叫者仍會收到通知；之後若收到 `onDone` 訊息，指的也是同一次執行。
請核對原來的程序、收據或紀錄，確認是同一份工作和版本。若結果或造成的變更仍不明，請回報主 agent，不要重跑命令。

**server 守的規則**。只有 worker 能貼 `review` 給 reviewer。送審程式碼時，附上分支、最新提交編號和工作樹路徑。送審文章時，`writer` 只要附上完稿路徑，即使檔案沒有改動或改動還沒提交也能送審。主 agent 在同一個工作樹派出 `reader`。只有 reviewer 能貼 `fix` 給 worker 或貼 `done` 表示核准。每個 `fix` 是一輪修正；超過 `rounds` 的 `fix` 會被拒絕，server 以「N repair rounds used」把串關成 `blocked`。`done`（reviewer 的核准）或 `blocked`（任一成員）會關閉這個串，之後的貼文一律拒絕。2 小時沒有貼文、配對後滿 24 小時，或某個成員的執行在沒有關閉的情況下結束（它的活動檔寫著 done 或已消失），都會以一則來自 `sb` 的貼文把串關成 `blocked` 並寫明原因。`main` 只能和 `done` 或 `blocked` 一起被點名；點名只是路由，成員的等待只回傳點名它的貼文，不含它自己的。文字是 1 到 4,000 個純文字字元，每個串最多 200 則貼文。

**主 agent 的喚醒**。同一回合第二次不該等卻呼叫等待工具時，主 agent 會收到一次通知，審查串仍開著。同一次呼叫重送不算。server 會重送沒送達的審查請求。送達一分鐘後還沒人接手，server 會再提醒一次，重啟後也會找回未處理的請求。通知送達不代表 reviewer 已經啟動。若引擎在派送前拒絕啟動，宿主會在主 agent 的工作階段記下這次失敗。若解除保留的通知遺失，宿主可依紀錄重送。若已派送卻沒收到回覆，server 會保留這次請求。即使 server 重啟，或宿主的執行清單上沒有這個子 agent，也不能據此補派。若 reviewer 已經結束卻沒留下結論，必須重新配對。收到 `closed` 時，各成員在最終報告中以 `#n` 引用貼文，然後結束。需要主 agent 決定時，先貼 `blocked`，再呼叫 `caller_ping`。

**閱讀**。`board_read({ thread: "T<n>" })` 和工具進度會顯示 reviewer 的狀態、誰在等貼文、原因、等了多久，以及接下來輪到誰。其他活動一律視為未知。看板也會顯示串上的貼文，最新的在最後、16 KB 以內，裝在一個每行都以 `| ` 開頭的框裡，所以子 agent 的文字不會被當成 sb 的；`<owner8>/T<n>` 讀這台電腦上另一個主 agent 的串（接手者讀前任的）。隊友的輪次不能讀。

**儲存**。server 資料夾裡的 `threads/<owner8>/T<n>.jsonl` 存放貼文（只附加，權限 600），`T<n>.json` 存放擁有者、成員、輪數、成員的活動檔與 `item`，並在 `gate` 記下啟動與重複等待的紀錄，關閉之後再加上 `closed`（毫秒）與 `closedAs`（`done`、`blocked` 或 `abandoned`）。輪數、最後一則貼文與關閉都從貼文讀回，所以 server 重啟後每個串都還在；已關閉的串在關閉 7 天後刪除檔案。

</details>

### 事件帳本

sb 把工作項目的等待與審查串上發生的事，附加到一本它從不清除的帳本（2026-11-26，[規格](specs/2026-11-26-event-ledger.md)），讓 pi-evals 事後還說得出一個項目卡在哪裡、在等誰。等待卡、塔台的佇列與看板都只留最近的狀態；帳本把每個事件記成一行，只有 id、種類與時間。

<details>
<summary>Details</summary>

**檔案**。狀態資料夾裡的 `ledger/<YYYY-MM-DD>.jsonl`（事件發生的 UTC 日期，權限 600），一個事件一行：`{ v: 1, at, kind, id, session, workspace }`，種類有的話再加 `why`、`item` 或 `by`。它從不存訊息、問題、卡片、備註或摘要的文字：不像 id 的 id 寫成 `null`，不在該種類允許範圍內的 `why` 或 `by` 直接省略。sb 從不清除或改寫它。

**誰來寫**。擁有該事件的程序。sb server 寫等待（每次寫入塔台記憶時比對每個等待的前後）、連結等待（路由器唯一的那個帳本變更）與審查串。session 的擴充寫 `call_tower`（塔台收下之後，id 是 intercom 的 request id）、`wrap`（每一次 `boss_wrap` 呼叫）與 `handover`（接手者的 session id）。寫入失敗絕不讓那個動作失敗：只告知一次，寫在 server 的 log，或在 session 裡顯示警告。

**種類**。`wait_raised`（老闆撤回讓卡片結束的答覆時再記一次）、`wait_parked`、帶 `by`（`terminal`、`gui`、`phone`、`box`：box 的控制端，`tower`：塔台收到一則點名該等待的訊息，或 `elsewhere`：提出者記下老闆在哪裡回答）的 `wait_answered`、`wait_returned`（2026-11-21 到 2026-12-06 之間自動模式結束時退回的卡片），以及沒有回答就結束的等待的 `wait_closed`（`why` 為 `resolved`，或離開記憶時為 `dropped`），對象是等待 `W<n>`，session 是提出者；`link_wait_open` 與 `link_wait_done` 對象是 `L<n>`，session 是外送等待的提出者或持有內送等待的主 agent；`thread_open` 與 `thread_close`（`why` 為 `done`、`blocked` 或 `abandoned`）對象是 `T<n>`，帶擁有它的主 agent 與 `item`；還有 `call_tower`（`why` 為 `milestone`、`shared` 或 `blocked`）、`wrap`（老闆同意時 `why` 為 `wrapped`，自動核准為 `auto-wrapped`，拒絕為 `refused`；舊紀錄的 `auto` 表示自動模式阻止收工）與 `handover`。祕密卡的第一步不算回答；之後的完成才算。

</details>

### 閒置主 agent 的收工

工作做完的協調者或整合者主 agent，在關閉之前先在自己的面板裡問老闆（2026-11-25，[規格](specs/2026-11-25-idle-wrap-up.md)第一部分）：主 agent 閒置時，sb 會叫醒它一次，通常是在 30 分鐘後，`boss_wrap` 負責詢問、回報與關閉。自動模式和無人值守的裝置通常會直接核准收工。這個主 agent 或前任放進工作池的項目若還沒人認領，只有老闆能核准收工，`until` 還沒到的項目除外。
收工摘要會列出每筆未到期項目的編號和到期時間。
若確認框開著時有項目到期，sb 會暫停收工，讓老闆決定剛到期的工作怎麼處理。

在 pi 輸入 `/boss wrap`，選擇未完成的個人待辦要留在哪裡，現在就能做的也算在內。
`/boss wrap save [summary]` 把整批待辦移到專案的本機 `ttt` 看板；`/boss wrap leave [summary]` 把原待辦留在這段對話裡。
只有你要求時，主 agent 才能呼叫 `boss_wrap` 並指定 `mode: "save"` 或 `mode: "leave"`，工具一定要填摘要。
閒置提醒不會替你選，原本只處理等待中待辦的 `backlog` 預覽和確認碼也不能和 `mode` 併用。
指令和工具都會先核對目前分支的完整待辦、認領紀錄、尚未回覆的請求、交接情形和執行中的工作。
手動核准只在本機終端機進行，即使中途開了自動模式，按 Esc 仍會取消。
回報會列出去處和筆數，不會附上待辦內容或證據。
儲存中斷時，回到原工作階段與專案，用原摘要重試（原本沒填就仍不填）；sb 會核對看板紀錄和 Ledger 的移轉收據後再回報，儲存未恢復前會拒絕 `leave`。
若塔台已收到里程碑，工作階段卻還開著，請排除問題後用 `/boss close`。
重開同一分支時，sb 會依照分支上的回報紀錄，略過塔台已收下移轉回報的那批待辦。

<details>
<summary>細節</summary>

**叫醒**。時鐘由主 agent 自己的 session 保管（`src/idlewake.ts`），因為它看得到每一輪的開始與結束：一輪結束時開始算閒置，每分鐘看一次。若未完成的待辦都在等待，而且有一項在一小時內到期，主 agent 就保持開啟。只剩更久的等待時，本機協調者閒置滿 10 分鐘、距離老闆上次傳訊息也滿 30 分鐘後，sb 會自動掛起，不會啟動模型回合（主 agent 也可以用 `boss_wrap` 馬上掛起）。若有別的原因讓分頁不能掛起，閒置滿 30 分鐘就會提醒一次，說明原因，即使專案沒有統籌，或每項待辦都已寫明等待條件，也一樣。不管迴圈啟動了幾輪，只有原因改變或老闆傳了訊息，才會再提醒；有能做的工作時，每次都會列出。只剩等待、或有監看或迴圈在跑的主 agent，也會聽到哪些待辦只差收尾（`src/tidy.ts`）：檢查全部通過卻還開著的（還在等連結（例如它的車廂）或未到日期的不算）、用一般文字寫且已滿 12 小時或過了日期的等待、用文字指向可用連結追蹤的工作的等待（會附上連結），以及還在等已到期或已刪除迴圈的待辦。值守主 agent 也包括在內，閒置兩小時後提醒。每個待辦只點名一次，這種訊息一天最多一則。`/reload` 會讓這兩項重新計算。還有能做的工作時，閒置滿 30 分鐘後送出一則 `straw-boss-wrap` 訊息並開始一輪，自動模式下也一樣。電腦有人在用且自動模式關著時，符合 ADE **停住了**規則的本機主 agent，會在閒置滿 3 分鐘後的第一次查看時收到同一則叫醒；如果終端機裡有還沒送出的草稿，就不會叫，之後那一次也會跟著延後。重新載入或重新啟動之前就停下的，以及在處理老闆的訊息時失敗的回合，不論有沒有草稿，都維持 30 分鐘。如果 server 較晚才第一次看到它停住，例如某個等待剛結束，ADE 會從那次讀取起至少留 90 秒，等叫醒送到。需不需要老闆回答，由主 agent 判斷。只用文字問過的問題，它會改用 `ask_user_question` 提問（已有卡片的用 `boss_wait_ask`）；在等待的待辦，它會設定 `waitsOn`；否則就接著做可以做的待辦。新的授權請求比照產能通知處理，不重問尚未答覆或已拒絕的請求。收到明確同意後，只解除對應的等待，在同一輪接著做獲准的工作，其他等待條件仍然有效。已獲授權、可獨立進行的工作繼續做，外部阻礙記在 `metadata.waitsOn`；做完了，就回覆欠著的 intercom 詢問、移除自己開的 worktree、把每個待辦標成完成或刪除、停掉監看與迴圈、有記憶工具就寫一筆當日記憶，再呼叫 `boss_wrap`。叫醒本身開始的那一輪，或單是一則產能通知，都不會換來第二次提醒。對本機協調者，提醒會按編號列出能做的待辦和還沒寫明的等待。先做能做的，再補上等待條件，決定要不要掛起；若要直接回覆，或有其他工作需要這個工作階段，就保持開啟。提早叫醒之後，單是另一位 agent 的訊息也不會：可以做的待辦要有變動，或老闆要再傳訊息。只有進入 sb 工作流程的主 agent 會被叫醒（`src/engaged.ts`；老闆 2026-12-05）：由塔台或主 agent 開的、帶有自己的 sb 標記（用 `boss_duty` 設的種類、輪替、交接、復活、收工）或有待辦清單的，或成功呼叫過 `todo` create 或 import、`subagent`、`subagent_resume`、`boss_pair`、`pool` claim、`boss_promote`、`boss_fork`、`boss_duty`、`call_tower`的；那次呼叫會在 session 的項目寫下 `engaged` 標記，所以重新載入或恢復後仍保留。守衛讓它成為分頁主 agent 的一般聊天 session 永遠不會被叫醒。值守主 agent、發布者、聊天者、火車、塔台、替隊友裝置開的主 agent 都不會被叫醒；對話框開著或 Herdr 顯示面板被擋住、主 agent 還有監看、啟用中的迴圈（本機協調者掛起後仍能保留的定時迴圈除外）、`boss_watch` 或子 agent 在跑、pi 還有排隊的訊息時，也都不叫。值守主 agent 和發布者則有自己的叫醒（2026-11-26，[值守規格](specs/2026-11-26-standing-prompt.md)；發布者從 2026-12-23 起）：閒置 2 小時而什麼都沒設（沒有 `boss_watch` 看守，`link:` 鍵也算；沒有在跑的監控；沒有任何觸發方式的啟用中迴圈，cron 也算；沒有子 agent），就送一則 `straw-boss-arm` 訊息：`sb: you have nothing armed (no watch, monitor, or loop). Re-arm what you mind from your handoff or board, or say on your board why nothing needs watching.` 每段閒置只送一次，要等做了別的工作、再過 2 小時才會再送；自動模式開著時也送，因為值守主 agent 本來就在無人看守下執行。看守清單沒有回應（sb server 停了）時，算作有東西設著，所以要等它回應才會叫醒。

**呼叫一次就能關閉分頁：`boss_wrap({ summary })`。** 每個待辦都完成或刪除，且沒有要回來接的排隊位置或定時迴圈時，它會讓主 agent 收工。還有未完成的待辦、但全都在等待時，它會[掛起對話](specs/2026-12-26-wait-parking.md)，什麼時候回來由待辦決定：`waitsOn` 連結、`until`，以及定時迴圈的下一次時間。摘要就是工作看板上顯示的那一行，不會問老闆任何事。sb 讀不懂某個待辦在等什麼時，會點名那個待辦並寫出要補的一項，例如 `#4: waits on timer: write its until, an ISO time`。有沒回答的卡片、老闆沒得到回答的訊息、執行中的工作，或還沒人認領的工作池項目，分頁就會保持開啟。有能做的工作時也一樣。

**`boss_wrap({ park: { until?, why?, watch? } })`** 用在主 agent 想指定別的時間、多加檢查，或把工作池項目留給別人的時候。`until`（日期或 ISO 時間，要在一小時以後、30 天以內）和 `why` 都可以省略：時間由待辦決定，原因用摘要，沒有摘要就用第一項待辦。本機協調者閒置且待辦全在等待時，sb 也會自動這樣做。統籌和指揮中心不能掛起。說不清自己在等什麼的分頁會保持開啟。在等老闆的主 agent 也會留著，除非它在 `park.boss` 裡[寫明在等什麼](specs/2026-12-26-command-center.md#4-parked-tabs-after-wait-parking)、有主 agent 坐在指揮中心，而且 server 支援提醒。老闆還有沒回答的卡片時，一般收工仍會被擋下。優先用資源隊伍或啟動佇列裡的位置，其次是指向前置工作的 `waitsOn` 連結。一個位置只算在它所指的待辦上。只有要等固定時間，或 sb 無法追蹤何時了結時，才用 `waitsOn: "timer"` 加 `until`，或用定時迴圈（`loop:<uuid>`）。請在摘要寫明原因，看板會顯示。只有 30 天的保險期限，不能掛起。如果老闆關掉沒有喚醒條件的分頁，sb 會記錄缺少什麼，讓分頁照常關閉。下一個定時迴圈觸發前五分鐘就會結束掛起，讓迴圈在重開的工作階段裡觸發；若分頁開晚了，第一則訊息會逐一說明各迴圈錯過了什麼。有事件觸發的迴圈或監看在跑，分頁就會保持開啟。這個主 agent 若與隊友裝置還有一筆自己提出或接下、尚未了結的等待，分頁也會保持開啟。未提交的檔案不會擋住掛起。工作階段重開後會至少維持開啟一小時，sb 才會再次掛起。票和工作池項目要在這台電腦上有紀錄。sb 找不到的發布或待辦仍可接受，這時只有期限是確定的。`ask_user_question` 表單有任何一題還沒答，分頁就會保持開啟。只有日期、沒有 `waitsOn` 的待辦，可以用檢查指令來等。等人回覆的事不能標成計時。server 會看著各項待辦的連結，以及 `watch` 裡的連結，或在工作階段資料夾裡執行的檢查指令。指向同一清單裡未完成待辦的連結，只是清單內的先後順序，和 `blockedBy` 一樣，不算分頁的等待；彼此互等的待辦會點名指出。已掛起主 agent 的待辦從它的清單讀：清單上未完成，對所有等它的人來說就是未完成，不管它較早的車廂後來如何，直到出現晚於掛起時間的落地，或它所複製的工作池項目結束。車廂落地後，待辦若仍在一個已永久關閉的主 agent 清單上未完成，也算未完成，等它的人會被告知沒有人在做。期限到了、連結了結、檢查有結果、經由 sb 送來訊息，或在工作看板按 **繼續**，都會重新開啟同一個 pi 檔案。別台電腦或單純的 CLI 直接交給 broker 的訊息叫不醒它，最多在記憶體裡保留 24 小時，broker 重新啟動就會遺失。這個網路裡的工作階段用 `intercom` 寫給已掛起的主 agent 時，若訊息排進佇列或被退回，結果會寫明對方是哪個主 agent、完整的工作階段 id，以及 sb 是否已要求喚醒它。`noWake`、`ask`，以及好幾個已掛起的主 agent 共用的名稱或短 id，都不會喚醒它，這時那一行會說明怎樣才叫得醒（[做法](specs/2026-12-26-wait-parking.md#from-the-last-turn-to-the-next)）。工作看板、`/boss board` 和 `board_read` 把已掛起的主 agent 摺成一列，顯示掛起的總數、其中有幾個在等老闆，以及下次喚醒時間；清單的每一列都寫著對話在等什麼（用待辦的主旨、車廂的工單或車次代號表示），以及最晚什麼時候回來（有檢查指令時，是檢查滿七天之後）；這裡叫不出名字的，就寫成它自己的待辦在等的東西；重開失敗、等待已不可能了結、正在等老闆，或逾期滿 15 分鐘的主 agent，仍顯示在一般列裡。裝置亮紅燈時，到期的喚醒最多再等 10 分鐘，之後每分鐘開一個分頁，除非記憶體嚴重不足。**繼續** 和 `/boss resume` 會請 server 立刻執行同一項檢查，不必等到下一分鐘。只有記憶體嚴重不足時才會暫緩重開，那一列會寫明原因。老闆可以展開那一列、不喚醒就查看對話，也可以附上一行指示讓它繼續（`/boss board away`、`show`、`/boss resume`）。另一個主 agent 可用 [`call_peer`](#由另一個主-agent-喚醒) 喚醒它。塔台能用 `board_read` 和 `boss_revive_main` 在自己的工作區做這些事，主塔台則不限工作區（[清單說明](specs/2026-12-26-wait-parking.md#the-list)）。在 pi 確定要退出之前，`park: false` 能取消掛起；[老闆在這期間打的字](#分頁關閉途中打字)不會取消，工作階段自己的監看或迴圈發出的叫醒也不會。其他 agent 的訊息則會。之後才到的輸入會喚醒同一段對話。

#### 老闆自己掛起分頁

頁面上，收起的主 agent 都顯示為 **掛起**，分成兩組：有沒有條件會讓它自己回來？sb 或主 agent 自己為了等待而掛起的有條件，待辦還在等、由老闆關掉的分頁也有。老闆可以自己再掛起其中任何一個（[規格](specs/2027-01-01-one-pause.md)）：有設時間，就只等那個時間；不設時間，就等你繼續。分頁還開著的主 agent 目前不能掛起。

`POST board/pause` 和 `/boss pause <name or id> [until <ISO time>] [-- why]` 把這次掛起寫入主 agent 的角色紀錄（`park` 裡的 `byBoss`，見 `src/waitparking.ts`），用的和重開時是同一把鎖。每按一次都會更新紀錄的時間，已經讀過舊紀錄的重開程序就不會打開分頁。讀寫這份紀錄時都由兩個函式判斷：`conditionOf` 說明什麼事會讓它自己回來，`mayWake` 判斷現在能否重開。不能重開時，不論誰提出，`changePark`（`src/roles.ts`）都會拒絕喚醒或移除掛起紀錄。

| 掛起期間 | sb 怎麼處理 |
|---|---|
| 等待的連結了結、原本最晚要回來的時間到了、卡片有人回答、排到或失去佇列的位置 | server 檢查時各記一次在 `met` 裡，最多 20 筆，不重開分頁 |
| 到了該跑檢查指令的時候 | 不執行 |
| 收到訊息 | sb 自己留存文字，broker 已排入佇列的也留。不論訊息是怎麼被退回的，寄件者都會看到是老闆掛起了它。若按名稱寄送，而拒絕可能來自另一個同名的工作階段，就不留。broker 在一天內還可能送達的內容會標為同一則訊息；已送達的就不列。sb 不留附件，只在留存的文字裡註明有幾個。交接沒有文字可留，sb 會告訴寄件者可以怎麼改送 |
| server 自己有通知要給它 | sb 也會留著，並視為已通知 |
| 塔台要喚醒它，或有同一主題的新工作 | 除非塔台引用老闆這一輪寫的話，否則 sb 會拒絕。工作先等著或交給老闆決定，不另開第二個主 agent |
| 它給老闆的卡片或問題還沒回答 | 不再重問老闆 |

老闆按 **繼續**（`board/wake`、`/boss resume`）、到了他指定的時間，或自己用 pi 開啟同一份工作階段檔案，都會在第一次確認舊的 pi 已不在使用該檔案時結束掛起。重開後第一則訊息會交代掛起多久、期間等到了什麼、留存的訊息和老闆寫的話。送出前，server 會再讀一次等待的連結，列出讀不到的項目，也會交代卡片的答案。如果老闆手動打開，又在收到訊息前關掉，原來的掛起會恢復。連續兩次開不起來，sb 會保留掛起並註明原因，等老闆再試。沒設時間的掛起滿 7 天，sb 會問老闆一次；用 `board/keep` 可以先放著，還沒問之前不能用。沒有任何條件會自動結束這種掛起，滿 30 天也不會。

還在跑舊版 sb 的分頁會把這筆紀錄當成一般的掛起。它寫入的喚醒請求照常記下；老闆在舊版的 `/boss wait` 裡按 **立即喚醒**，仍算他親自按下繼續。舊版透過 broker 送的訊息，sb 不會留存，所以第一則訊息會說只有 intercom 收到。若先前已有另一則訊息留下的喚醒請求，舊版這則就不留痕跡，第一則訊息只會提醒可能有這樣一則訊息。server 若退回舊版，就不認得老闆的掛起，仍會按主 agent 原本在等的條件來喚醒它。

#### 由另一個主 agent 喚醒

主 agent 可用 `call_peer`，指定 `to: "main"`，並在 `of` 填入掛起的主 agent 名稱、工作階段 id 或其前 8 個字元。這台電腦上的任何工作區都可以，不必另開塔台 run；訊息會放進重開後的第一輪（`src/peerwake.ts`）。同名時會列出對象，不會喚醒任何一個。未帶 `quote` 且有一個同名的主 agent 已開啟時，照舊把訊息交給它。

| 呼叫方式 | 裝置亮紅燈時 | 老闆親手掛起的主 agent |
|---|---|---|
| `quote` 帶上老闆這一輪的原話 | 比照老闆親手按下繼續：server 立刻檢查，只有記憶體嚴重不足才會擋下 | 會重開 |
| 沒帶原話 | 最多等 10 分鐘讓出空間，回應會寫等到何時 | 不重開，拒絕呼叫，也不留訊息 |

引用必須是老闆這一輪在該窗格打的完整句子或整行文字；指揮中心也可以引用轉送給它的原話。隊友裝置發起的回合、替隊友裝置開的主 agent，都不能喚醒別人。重開的主 agent 會分開讀到老闆的話及時間，以及呼叫者的訊息。老闆在掛起之前寫的話不能用來喚醒。就算呼叫者先不帶引用叫過一次，再帶引用叫一次，訊息也只會在第一輪出現一次。

喚醒有結果時，呼叫者會收到一則訊息，說主 agent 已重開，或無法重開。server 把要通知誰記在狀態資料夾的 `wake-asked/`，重啟也不會遺失。呼叫者若已交接，通知送給接手者。

塔台的 `boss_revive_main` 也收 `quote`，引用的是老闆這一輪寫給該塔台的話；塔台 run 的引用由 server 自己查驗。經 `intercom` 寄給掛起主 agent 的訊息仍按前述規則喚醒，回應會指出可用這個呼叫。聊天者和火車不能喚醒別人。

#### 分頁關閉途中打字

從接受關閉到窗格消失為止，輸入框上方會有一行字，說明分頁正在關閉、什麼時候為了什麼事回來、縮短對話最多要一分鐘，以及打字會讓它先等著（`src/closeline.ts`，使用頁面的語言）。窗格較窄時這行字會變短，只有原因會被截掉。這段期間老闆做的事會有這些結果：

| 老闆做了什麼 | 關閉會怎樣 |
|---|---|
| 打了字但沒送出 | 等著，那行字也會說明。清空輸入框就馬上關閉。草稿放著 30 分鐘沒動，就放棄關閉並留下一行說明 |
| 傳訊息給之後會回來的分頁 | 先回答他的訊息。回答在畫面上留一分鐘，然後自動繼續關閉 |
| 執行指令（`/model`、`/boss …`、`!ls`） | 等指令結束，再讓選單或輸出留在畫面上一分鐘；這一分鐘內按了鍵就重新計時。`!` 指令過了 30 分鐘還沒有結果，sb 會取消關閉並說明原因；在 pi 記下結果之前，這個指令仍會讓分頁開著 |
| 傳的訊息帶來能做的工作、執行中的監看或子 agent、反問、頁面或卡片，或回答失敗 | 分頁保持開啟，並說明原因 |
| 要求分頁留著 | 主 agent 呼叫 `boss_wrap { park: false }` |
| 傳訊息給已經做完、不會再回來的分頁 | 取消關閉，並告訴主 agent |

sb 自己的通知（閒置提醒、沒回答的卡片、認領的工作）只會延後已接受的關閉。其他 agent 的訊息則會取消。
通知讓 agent 開始一個回合後，sb 會再確認一次分頁能不能關。就算塔台已經收到完成回報，只要多了新的待辦、監看或子 agent，分頁就會繼續開著。同一份完成回報，塔台只會收到一次。

由 sb 自動開始的掛起，老闆一按鍵或打字就會結束，閒置時間到了再試一次。

#### 待辦全部完成時

**`boss_wrap({ summary })`**。摘要是一段 1 到 800 字元的話。
老闆說「現在收工」時，主 agent 可以在同一回合請老闆確認。
老闆確認後，sb 記下收工請求。
等回合正常結束，sb 才會搬移已存的待辦、送出里程碑並關閉窗格。
最後的回答是空白也算正常結束。
pi 重試時，仍是同一個回合。
如果回合失敗、老闆中斷回合，或有新輸入，sb 會取消請求，並告訴主 agent 是什麼取消了它、由誰送出（[還在等待的分頁](#分頁關閉途中打字)會先回答老闆，再關閉）。
session 自己的監看或迴圈發出的叫醒不算新輸入，不論排了幾則：請求仍然有效，每次照常回答完叫醒後會再試一次。
如果處理叫醒的那一輪留下未完成的待辦，或還有東西在跑，窗格就會留著，並說明這個原因。
已有請求在等待時，再呼叫一次 `boss_wrap`，會得到第一次仍然有效的答覆。
專案統籌要求的收工，只要有任何新的一輪，仍然會失去統籌的核准。
重新載入時，sb 會略過仍待執行的收工或掛起請求。
如果意外重啟，sb 會回報哪個請求沒做完，不會重新執行。
即使到了 pi 退出前的最後一次檢查，只要還有老闆沒得到回答的訊息，窗格就會留著；還沒送出的草稿則會延後關閉。
塔台為了停下主 agent 而中斷回合時，那個回合不必回答，但新訊息仍然要答。

自動關閉前，或沒有可做或已到期的工作而要發出閒置提醒時，sb 會檢查最後一則正常回答有沒有 `?` 或 `？`，也會查老闆上次發言後是否用 `show_doc` 開過頁面。
符合任一條件，分頁就會留著，也不會發提醒；問號在網址裡也一樣。
明確要求收工或掛起時，略過這兩項檢查。

值守主 agent（只有老闆能關）、聊天者、火車、塔台、替隊友裝置開的主 agent、隊友的回合，以及自動模式沒開又沒有終端機可以問時，都會拒絕；接著用一則拒絕列出每個還沒完成也沒刪除的待辦（依編號；搭配 pi-todo-ledger 時，還附上重新讀取的 `todo:phase` 說每一項缺什麼：`completable now`、在 head 上還沒綠燈的指令、還沒記錄的 verdict，或原因）、pi 裡排隊的訊息，以及每件還在跑的東西（對話框、監看、迴圈、`boss_watch`、子 agent）。拒絕與收工結果也列出 ledger 給這個 session 待辦裡已合併分支的清理指令（`todo:branches`：`git -C <repo> worktree remove <path>` 與 `git -C <repo> branch -d <ref>`，從不用強制形式）以及它保留的分支；sb 一條都不執行（`src/wrapledger.ts`）。還沒人認領的項目若沒設 `until` 或已到期，即使還在等連結，確認框也會逐項列出編號、主旨、指定給誰，並附上這個 session 紀錄中仍存在的 worktree 路徑。沒有終端機時，塔台代問老闆，session 保持開啟。沒有這類項目時，自動模式或無人值守的裝置不需要終端機就能核准。塔台開啟的主 agent 收工時不必確認，除非老闆在它的窗格裡寫過訊息。本機協調者的等待都結束、待辦也全結案時，等到和自動掛起相同的時間門檻，就會[自動收工](specs/2026-12-26-wait-parking.md#a-tab-that-is-done)，不必確認。但若有問題要問老闆，或老闆在結案最後一項待辦的那一輪或之後傳過訊息，工作階段會保持開啟。其餘情況下，sb 在主 agent 的面板裡用確認框問老闆（摘要上方寫 `Wrap up <name>?`），所以 Herdr 顯示面板在等待，GUI 也像轉送其他對話框一樣轉送它。選否或按 Esc：什麼都不關，這段閒置期間也不再叫醒。選是之後（一般收工確認也接受中途開啟自動模式），因為對話框可能開上好幾個小時，同樣的檢查會再跑一次，期間有訊息排進來或有東西開始跑，就什麼都不關、也什麼都不送；否則用 `call_tower` 把摘要送給工作區的塔台（`why: milestone`、`reply: false`）；清掉看板；再像 `/boss close` 一樣關閉，pi 在這一輪結束時退出，只關掉它自己的面板、絕不關分頁：旁邊的面板（worker、老闆的 shell、另一個主 agent）和分頁都留著，分頁裡沒有面板時由 Herdr 關掉分頁，工作區沒有分頁時也一樣（老闆 2026-11-27）。塔台沒收下里程碑時什麼都不關，結果會說明。當日記憶由 agent 在呼叫前自己寫（叫醒訊息這樣說）；sb 不依賴任何記憶擴充。從 0.91.0 起 `prompts/main.md` 不帶收工規則：步驟隨叫醒訊息以及 `boss_wrap` 自己的說明與結果送到主 agent（老闆 2026-11-25：「收工規則也可以在提示收工的時候再給」）。

</details>

## 側邊欄網檢視

`herdr-plugin/` 裡的選用 Herdr 外掛（id `wayne930242.straw-boss`，動作 `net`）可以在側邊欄的 Agents 清單中，於 Herdr 自己的檢視與網檢視之間切換。網檢視先列出主塔台的工作區（若存在；它的那一列是皇冠分頁的 pane，聚焦它會顯示常駐 pane，在那裡按 Enter 即可與主塔台對話），再依 Herdr 的順序列出其他工作區。每個工作區裡，塔台排第一，接著依順序列出各分頁；每個分頁裡先列主 agent，再列聊天者。每個子 agent 都直接掛在啟動它的 session 底下，包括 pi-herdr-agents 在 worktree 子工作區開出來的子 agent。

網不認得的 agent 排在最後，依 Herdr 的工作區、分頁、pane 順序排列，所以不會有任何東西被藏起來，等你回應的 agent 也會留在清單上。檢視開啟時，側邊欄標題顯示 `net`。檢視預設開啟：外掛在 Herdr server 啟動時打開它，按鍵可以關閉，再按一次又打開。同一套順序也用於收合的側邊欄、行動版清單、滑鼠目標，以及 `focus_agent` 的編號與上一個／下一個導覽。這個檢視不會改變任何通知或注意力計數。

### 兩次執行之間的塔台

由 sb server 執行的塔台，只要它的常駐 pane 還在，不論有沒有執行中的 run，都保有它的那一列（塔台閒下來、又沒有卡片等老闆時，pane 就會關掉：[pane 何時關閉](#pane-何時關閉)）：只要塔台提示在常駐 pane 上執行（[常駐 pane](#常駐-pane)），server 就會在該 pane 上回報一個替身 agent `tower`（閒置，訊息為 `standing by`、`3 queued` 或 `held`；工作區有 run 正在處理事情、而提示留在 pane 裡時（例如無介面的 run）是 working，訊息為 `working`；有等待卡片在等老闆時則是 blocked，訊息以 `2 cards wait` 開頭；主塔台的 pane 只計自己的卡片），所以這一列會排在其工作區的第一個位置，作為塔台的標記，`agent.list` 也看得到它。它只是一列，沒有別的作用：網、儀表板、closer 或 reaper 的檢查都不把它算作 agent、主 agent 或聊天者，閒置回報本身也不會觸發 toast、音效或注意力計數；接在 `working` 或 `blocked` 之後的閒置回報，在老闆看過之前是 Herdr 的 done，和任何做完的 agent 一樣。blocked 的替身就是 Herdr 自己的等待狀態，Herdr 給它什麼注意力就是什麼，工作區的彙總也跟著它，所以儀表板的塔台列與頁面的據點都顯示等待中；頁面上的塔台單位在 run 之間仍是閒置，不另外發警示（卡片本身就是它的警示）。run 的 pi 在 pane 裡啟動時，由 pi 自己的那一列取代它；run 結束後它會再回來。隊友 run 的 pane 也是一列，就在塔台的正下方（`[ally] <device label>`，見[隊友 run](#隊友-run)）。

<details>
<summary>細節</summary>

**token。** 網裡的每個 session 都會在 `sb_role` 旁邊寫入顯示用 token，寫在同一份回報裡，沿用同樣 4 分鐘的更新週期與 10 分鐘的 TTL。它也會在自己啟動的子 agent 的 pane 上寫入，因為子 agent 不會加入，自己也不寫任何東西。session 結束時，會清掉自己和其子 agent 的 token。

- `sb_order` 是排序鍵。塔台的是 `WWW.0`。主 agent 或聊天者的是 `WWW.1.TTT.R.PPP`：`WWW` 是它的工作區在基地工作區中的位置（子工作區不算；主塔台的工作區存在時是 `000`，所以此時基地工作區從 `001` 開始），`TTT` 是它的分頁在工作區中的位置，`R` 對主 agent 是 `0`、對聊天者是 `1`，`PPP` 是它的 pane 在分頁中的位置。

  塔台與各分頁之間還有另外兩個位置，給合併火車用（見[合併火車](#合併火車)）：整合員，也就是其 `train` todo 產生了專案 `yard.json` 的主 agent（yard 以寫入者的身分記下它的 session，而且該寫入者的行程仍在執行），是 `WWW.05.TTT.0.PPP`，它那個分頁的聊天者是 `WWW.05.TTT.1.PPP`，其中 `TTT` 是它的分頁在工作區各分頁中的位置，所以它的分頁會往上移到塔台下面，同一工作區有兩位整合員時就是兩個區塊，每個聊天者都緊跟在自己的主 agent 底下；火車是 `WWW.06.YYMMDDLL.HHHHHHHH`，即其代碼的年、月、日，以及代碼的字母（左側補 `0`）（`2026-11-06-m` 是 `2611060m`，`2026-11-06-aa` 是 `261106aa`），再接其專案名稱的 SHA-256 前八位十六進位數字，這部分只用來在兩個專案有相同代碼的火車之間分出先後。

  塔台的子 agent（`WWW.0.NNN`）排最前面，因為 `.` 排在數字之前，接著是 `WWW.05`、`WWW.06`、發布者的分頁（`WWW.07.TTT.R.PPP`），最後是其他分頁（`WWW.1`）。火車的鍵只取決於它自己的代碼與專案，所以一列火車結束時不會移動其他任何一列，只有排在它後面的 `focus_agent` 編號會位移；一個字母的代碼排在兩個字母的代碼之前。火車的 reviewer 與任何子 agent 一樣，比它的火車低一段。每個子 agent 增加一段 `.NNN`，即它在啟動者的執行中與已完成子 agent 之間的位置，任何深度都適用（儀表板每個 session 列出八個，這些鍵涵蓋每一個執行中的子 agent）。

  每個數字都補零，所以單純的字串順序就是數字順序，子 agent 的鍵排在其啟動者的鍵之後、啟動者的下一個同層之前。
- `sb_mark` 用幾個字元說明網上的 session 是什麼：主 agent 只有它種類的字符（自 0.74.0 起：協調者是舵輪，nf-md-ship_wheel U+F0833；整合員是下面的 code-fork；發布者是火箭（fa-rocket U+F135）；值守是燈塔，nf-md-lighthouse U+F09FF，身兼專案統籌時後面再加一顆星；主 agent 的種類不明時只有一顆星，Font Awesome 的，U+F005），聊天者只有一個人形（Font Awesome 的，U+F007），子 agent 則只有它啟動腳本（`PI_SUBAGENT_AGENT`）所指名種類的字符：`worker` 是扳手（nf-md-wrench U+F05B7），`scout` 是望遠鏡（nf-md-binoculars U+F00A5），`planner` 是鉛筆加尺（nf-md-pencil_ruler U+F1353），`reviewer` 是放大鏡（nf-md-magnify U+F0349）。

  角色不在其中、或啟動腳本已不在的子 agent 是 `[sub] <launcher>`，其中啟動者的名稱截為 24 個字元。這些字符就是頁面當作圖示畫的那些（[瀏覽器檢視](#瀏覽器檢視)），並已對照 Nerd Fonts 3.5.1 的字符名稱檢查過。隊友 run 的 pane（由 sb server 處理的一則 Straw Link 訊息）是 `[ally] <device label>`；它的鍵、分支與名稱由 sb server 為它寫入，就像子 agent 的由其啟動者寫入（見隊友 run）。塔台沒有這個 token：它的分頁已經帶有無線電塔圖示。
- `sb_mark` 也用單獨一個 Font Awesome 的 code-fork（U+F126）標記整合員，用火車圖示（U+F238）加上短代碼標記火車（`\uF238 1106m`）。兩者都依 session 自己的紀錄，來自 trainboard 檔案，而不是來自 pane 上的任何 token：整合員是存活的 `yard.json` 所指名的 session（寫入者行程已消失的 yard 不指名任何人），火車則是塔台為該代碼開了 pane 的那一列。

  整合員分頁的聊天者會向 intercom 的清單詢問存活 yard 所指名的 session 在哪裡，若其中有一個在它自己的分頁，就取代整合員的位置（Herdr 會告知某個 pane 在哪個分頁）；yard 變動後，它在下一次更新時重新排序。標記與位置只用於顯示：火車自己的 shell 可以寫出指名某個存活 session 的 yard。
- `sb_step` 只在火車上有：目前步驟狀態的圖示（沙漏 U+F254 等待中、播放 U+F04B 執行中、勾 U+F00C 已通過、叉 U+F00D 失敗、還原 U+F0E2 回復中），加上步驟的種類，最多 24 個字元。目前步驟是進行中的最小一個，沒有進行中的就取最新完成的，由火車自己的看板讀取（經過驗證，所以種類是已知詞彙之一）。火車在看板變動 5 秒後寫入（同一程序寫入看板後會直接通知火車；火車也會監看專案的 trainboard 資料夾，啟動時先檢查一次），此外還有 4 分鐘的更新；控制字元與方向字元會被移除。其他 agent 都不帶這個 token，session 也會清掉 pane 上留下的那一個。
- `sb_main_tab` 是主 agent 的分頁標籤，`sb_tab` 是聊天者的，每種角色一個 token，因為 Herdr 的規則只看得到自己的 token，所以每一列依角色各自上色。聊天者的 token 保留它自 0.7.2 起使用的 `sb_tab` 名稱，因此這一列也適用於尚未重新載入的 session；其他 agent 兩者都不帶。
- `sb_indent` 只在子 agent 上有，是從其啟動者到它的分支，畫法和 Herdr 的 Spaces 面板中的 worktree 一樣：同一個啟動者之後還有被標記的子 agent 時是 `├─`，最後一個是 `└─`。同一個啟動者的子 agent 在任何深度都是同層。塔台、主 agent 與聊天者都不帶這個 token，session 也會清掉 pane 上因執行過子 agent 而留下的那一個。
- `sb_name` 只在子 agent 上有，是 pi-herdr-agents 顯示的它自己的名稱，和 `sb_mark` 裡啟動者的名稱一樣截為 24 個字元。名稱在 pane 有 Herdr 標籤時取自該標籤，否則取自啟動腳本的名稱。Herdr 也把標籤存在 server 的記憶體裡，所以換了新的 server 之後標籤就沒了，這一列只會顯示工作區的名稱；token 會和其他的一起回來（見下文），這一列就可以改顯示它。塔台、主 agent 與聊天者都不帶這個 token，session 也會清掉 pane 上因執行過子 agent 而留下的那一個。

- `sb_line` 是 session 在[資源隊伍](#資源排隊)裡的位置：`using box2`、`your turn: box2`、`box2: no. 2`、`box2: in line`，另有一條隊伍就加上 `+1`，使用 server 的[語言](#語言)。它由 sb server 寫入，不是 session：有變化後 5 秒內寫入，之後每 4 分鐘再寫一次（`src/server/linesign.ts`），session 離開所有隊伍時清除。子 agent 有自己的。

這些 token 依據的是 session 上一次更新時 Herdr 的順序，所以移動分頁或工作區後，網檢視在 4 分鐘內就會反映出來，而有了新同層的子 agent，會在下一次更新時得到它的 `├─`。子 agent 在其 pane 執行 pi 期間會被標記：其啟動者在 `subagent` 或 `subagent_resume` 呼叫返回後的 3 秒與 15 秒會再發布一次，所以新的子 agent 幾秒內就會掛在它底下，而它完成後，它的 token 會在下一次更新時移除。到那時 Herdr 仍未偵測到其 pi 的子 agent（例如它停在 pi 的信任提示上），會在 Herdr 回報它時就被標記，而不是等到下一次更新。

只要啟動出去的子 agent 還沒有 pi pane，其啟動者就會維持一條 `events.subscribe` 連線，監聽 `pane.agent_detected` 與 `pane.updated`（這兩個事件可能把 pane 變成跑著該子 agent session 檔的 pi），而一陣來自啟動者尚未標記的 pane 的連續事件，會設定一個 1 秒的計時器，讀取 Herdr 一次。這次讀取只寫入子 agent 的 token，而且只在與上次寫入的不同時才寫，所以沒有任何變化的事件只花一次讀取、不做寫入。

每個啟動出去的子 agent 都有 pi pane 時，連線就會關閉，所以沒有啟動任何子 agent 的 session 不會持有連線；而最近 10 分鐘內完成的子 agent 也沒有 pane，所以連線在那之後還會保留這麼久。4 分鐘的更新維持為安全網，子 agent 完成後，它的 token 仍會在下一次更新時移除。

</details>

### 新的 Herdr server

Herdr 把 pane 與工作區的 token 存在 server 的記憶體裡，所以接手的 server（更新期間的即時交接，或是停止再啟動）一開始沒有任何 token，網檢視會一直沒有排序，塔台看起來也像不存在，直到每個 session 的下一次 4 分鐘更新。因此，每個能加入網的 session 與每個塔台，都會在 Herdr 的 socket 上維持一條 `events.subscribe` 連線，唯一目的是看它何時關閉；它訂閱的是 `workspace.renamed`，這幾乎不會發生，所以這條連線沒有流量，server 運作期間也不花任何成本。

<details>
<summary>細節</summary>

連線關閉時，session 會在 0.25 秒、0.5 秒、1 秒後重新連線，之後每 2 秒一次；等到有 server 回應，就一次把所有東西重新寫入：先是塔台的工作區 token `tower` 與它自己的 `sb_role`（其他 session 就是靠這兩個找到塔台，沒有它們，空窗期間的 `call_tower` 會開出第二個塔台），然後是 4 分鐘更新的完整發布（它的角色與網 token，以及它啟動的子 agent 的標記）。session 的第一次連線不算接手。

尚未完成加入的 session（或尚未取得其角色的塔台），在接手時不寫任何東西；子 agent 與子工作區中的 session 不持有連線。

</details>

### Herdr 還原

```mermaid
flowchart TD
    r["herdr server stop，<br/>再啟動新的 server"] --> p["Herdr 在每個還原的 pane<br/>啟動新的 pi --session file"]
    p --> c{"pane、分頁、工作區<br/>都和記錄的角色相同？"}
    c -->|"是"| t["session 取回它的角色"]
    c -->|"否"| m["它維持聊天者"]
```

`herdr server stop` 之後換了新 server，Herdr（`[session] resume_agents_on_restore` 預設開啟）會在每個還原的 pane 以 `pi --session <file>` 啟動新的 pi：行程是新的，pane 與分頁的 id 以及 session 檔路徑不變，而 `STRAW_BOSS_ROLE`、token，以及（對尚未有對話的 session 來說，因為 pi 要到第一則訊息之後才寫檔，而且會給接續的 session 一個新的 session id）`straw-boss` 條目都沒了。

<details>
<summary>細節</summary>

若不另外處理，每個接續的 session 都會變成聊天者：退出應用程式再重新開啟的 PM，會失去塔台與所有主 agent。因此，塔台與主 agent 會把自己的角色記錄在狀態資料夾的 `roles/<hash of the session file>.json` 裡（角色、pane、分頁、工作區，主 agent 另外記錄該 pane 的終端機），時機是塔台取得其角色時，以及 session 成為其分頁的主 agent 時；當 session 被刻意關閉（GUI 的結束、`/boss close`、塔台要求它開出的主 agent 結束、第二個塔台讓位）時，就刪除這筆紀錄。

在它所記錄的 pane、分頁與工作區啟動的 session 會取回角色：塔台在 Herdr 把它的 pane 列在塔台分頁裡之後（見下），以塔台身分啟動，寫入它的 token 與帶有新 session id 的工作區 token；主 agent 則加入並自行升任，若該分頁已有存活的主 agent，照常被拒絕（此時它會刪除自己的紀錄，因為它仍是聊天者）。

在與紀錄不同的 pane、分頁或工作區裡的 session、沒有紀錄或紀錄讀不出來的 session，以及被使用者刻意關閉的 session，都維持為聊天者；沒有人會依一筆紀錄取得角色，除非它所指名的 pane、分頁與工作區都相符。主 agent 還需要多一項證明，證明確實發生過重啟：Herdr 會給還原的 pane 一個新的終端機（`pane current` 的 `terminal_id`，而 pane id 不變），而紀錄記下了主 agent 所在的終端機。

在同一個終端機裡啟動的 pi，例如在仍開著的 shell 中 `/quit` 之後又 `pi --session` 或 `/resume` 同一個檔案，不算還原：它維持為聊天者並刪除紀錄，這樣下一次真正的還原就不會把主 agent 角色交給一個從未擔任過的 session。塔台與列車自 0.75.0 起還需要另一項證明：**紀錄與存下的項目只是主張這個角色，由 Herdr 來證明**。兩者都是 session 自己的 shell 寫得到的檔案，所以從前一個聊天者只要在自己的紀錄裡寫入 `{"role":"tower"}`，或在自己的 session 檔裡寫入塔台項目，下一次 `/reload`、`/resume` 或還原時就會以塔台身分啟動。

現在 session 只有在行程本來就是以塔台啟動（`STRAW_BOSS_ROLE=tower`，或同一個行程先前已是塔台），或 Herdr 把它的 pane 列在標籤為塔台圖示的分頁裡，而且該分頁沒有其他 pane 在跑 agent 時，才是塔台；這個標籤在還原後仍在，也不存在任何檔案裡（server 安置自己的塔台時用的就是這項證明）。列車的項目或紀錄，只有在標籤為該代碼 `train <MMDDx>` 的分頁裡才算數，而且 `/reload` 時項目還必須與 pane 保留的 `sb_train` token 相同。

標籤是在啟動時和工作區檢查一起問的，所以分頁清單讀取失敗什麼也證明不了：啟動維持未定位並再問一次，這段期間什麼都不加入。未獲證明的主張會以聊天者身分啟動（列車則不是列車），並發出一則警告，指名是哪個檔案與哪個分頁；因此，在一般分頁裡接回塔台的 session 檔會是聊天者，而分頁標籤被改掉的塔台或列車，還原後也會是聊天者。

`boss_rename` 與 `boss_open_main` 裡主 agent 的標籤都會拒絕這些標籤。`STRAW_BOSS_ROLE=tower` 本身不在這道防護之內：任何 shell 都能設定它。

主 agent 沒有這樣的分頁（它的標籤就是它自己的名稱），所以它的紀錄仍依上述檢查成立（[規格 §29](specs/2026-11-07-train-workers.md)）。由塔台開出的主 agent（見[關閉開出的主 agent](#關閉開啟的主-agent)）也會記錄它的 `sb_opened_by` 標記，還原的主 agent 會把它寫回並重新註冊控制通道，所以其工作區中還原的塔台可以像以前一樣關閉它：還原只是單純的啟動，既沒有 pane 的 token，也沒有存在 session 裡的開啟者，而關閉的權限取決於塔台提出要求時主 agent 所在工作區的塔台 token（上述規則），新的塔台 session 一旦回來就會再度持有它。紀錄只對主 agent 所在的地方（同一個 pane、分頁與工作區）有效，所以在另一個工作區還原的主 agent 沒有標記，而老闆自己開啟的主 agent 也沒有可以帶回來的標記。

主 agent 必須有終端機：若 Herdr 沒有回報 pane 的 `terminal_id`，就不給它還原，session 在啟動時會警告一次。Herdr 可能重用 pane id，所以紀錄也記下 session 檔，而守衛等待某個 pane 時，只限於 Herdr 為它回報的 `agent_session`（若有回報）就是那個檔案的情況。

一個分頁只有一筆主 agent 紀錄：成為該分頁主 agent 的 session 會刪掉該分頁的其他紀錄，所以被 `/boss` 或守衛降級的主 agent，不論哪個 pi 先啟動，都不會以第二個主 agent 的身分回來；如果較舊的紀錄（由早期版本寫的）和新的並存，還原只採用最新的一筆。守衛把主 agent 降回聊天者時不會刪除紀錄，單純的 `/quit` 也不會：從行程內部看，Herdr 的停止與它看起來一樣，而塔台在比它的主 agent 稍早退出時，會先把它們降級。當分頁有塔台但沒有主 agent 時，守衛會讓該分頁的第一個聊天者加冕（見上文的守衛），而它會等待還原正要帶回來的主 agent：只要分頁的主 agent 紀錄所指名的 pane 現在跑在新的終端機裡，守衛就不讓任何人加冕，從它第一次看到該 pane 起算 30 秒。

沒有這段等待，加入還原分頁的第一個 pi 會凌駕紀錄中的主 agent 而被加冕，之後紀錄中的主 agent 就會發現分頁已被占走。以這種方式回來的主 agent 不會開出塔台（工作區的第一個主 agent 通常會開）：它的塔台也正在回來，而塔台沒有回來的基地，會在守衛的寬限期之後照常清掉它的主 agent。超過 90 天沒有動過的紀錄，會在寫入另一筆時被刪除；這項整理，以及刪除對立的主 agent 紀錄，都不會讓紀錄本身的寫入失敗。

連線與重試計時器都不會讓 pi 持續存活，而 `session_shutdown` 會關閉它們：`/reload` 之後只剩一條連線，也就是新實例的那一條，而在同一個實例裡再次啟動的 session 會取代它的連線。拒絕 `events.subscribe` 的 server 與已經消失的 server 一樣處理，所以 session 每 2 秒重試一次而沒有效果，並照舊維持 4 分鐘的更新。側邊欄外掛不需要更多東西：它的啟動 hook 在 server 啟動時（任何 token 出現之前）就打開檢視，而 Herdr 0.9.4 之後的版本會在 token 變動時再次排序檢視。

還原所帶回來的子 agent 是另一回事：每一個都會以沒有擴充套件的普通 pi 回來，沒有讓它成為子層的擴充套件，要請它的啟動者讓它接續（見[被 Herdr 還原成普通 pi 的子 agent](#herdr-還原後變成一般-pi-的子-agent)）。sb 自己宿主的工作者則會以[重新開啟的工作者](#重新開啟的工作者)的身分繼續做。

</details>

### 側邊欄的列

這些 token 也會在 Herdr 自己的分組檢視中顯示角色，只是外掛無法重新排序該檢視。把它們加進 `config.toml` 中 `[ui.sidebar.agents]` 的某一列。`$sb_indent` 放在狀態圖示之前，這樣子 agent 就會像 Spaces 面板裡的 worktree 一樣掛在其啟動者底下；Herdr 會在它後面自己加上 ` · `，沒有這個 token 的 agent 則什麼都不顯示。`$sb_name` 緊接在狀態圖示之後，所以即使 Herdr 弄丟了 pane 的標籤，子 agent 那一列也會說明它是哪個子 agent，而它後面的 `$sb_step` 顯示合併火車正在做什麼。

<details>
<summary>細節</summary>

所有圖示都放在第一列；沒有種類的子 agent 的 `[sub]` 標記保持隱藏，因為分支已經說明了它是什麼，而子 agent 的種類字符會顯示，因為分支沒有說明它。這段範例替主 agent 種類的字符加粗，把顏色交給你的 Herdr 主題；想替標記上色，就在規則裡加上 `fg`。Herdr 會丟掉每個項目都是空的那一列，所以第二列，也就是來自 `$sb_main_tab` 或 `$sb_tab` 的分頁標籤，讓主 agent 和聊天者多出第二行，而其他每個 agent 維持一行；請把這兩個 token 設成星星和人形的顏色。第一列省略了 Herdr 的 `tab`，由第二列負責顯示。

```toml
[ui.sidebar.agents]
rows = [
  [
    { token = "$sb_indent", dim = true },
    "state_icon",
    { token = "$sb_name" },
    { token = "$sb_step" },
    { token = "$sb_mark", rules = [
      { starts_with = "[sub]", hide = true },
      { starts_with = "\uF005", bold = true },
      { starts_with = "\uF007", bold = true },
      { starts_with = "\uF126", bold = true },
      { starts_with = "\uF238", bold = true },
      { starts_with = "\U000F0833", bold = true },
      { starts_with = "\U000F09FF", bold = true },
    ] },
    "machine", "workspace",
  ],
  [{ token = "$sb_main_tab", bold = true }, { token = "$sb_tab", bold = true }, { token = "$sb_line" }],
]
```

Herdr 的預設有帶 agent 名稱的第二列；如果想要，就把 `"agent"` 放回自己的一列，或放進這一列。token 的顏色只接受十六進位值，所以請依喜好在 token 或規則上加 `fg`。`herdr config check` 會接受這段範例，`herdr server reload-config` 則會套用它。

**安裝。** 從 checkout 連結外掛，並把動作綁到一個按鍵。Herdr 是在 server 啟動時執行 startup hook，而不是在連結外掛時，所以已經在執行的 server，要在按一次鍵之後、Herdr 偵測到下一個 agent 之後（`reapply` 事件 hook，見下文），或重啟之後，才會顯示這個檢視：

```bash
herdr plugin link /path/to/pi-straw-boss/herdr-plugin
herdr plugin action list --plugin wayne930242.straw-boss
herdr plugin action invoke wayne930242.straw-boss.net
```

```toml
[[keys.command]]
key = "prefix+alt+n"
type = "plugin_action"
command = "wayne930242.straw-boss.net"
description = "toggle the straw net view"
```

`prefix+?` 會列出已被占用的按鍵，`herdr server reload-config` 會載入新的綁定，`herdr plugin unlink wayne930242.straw-boss` 則移除外掛。外掛需要 Herdr 0.9.5 或更新版本（檢視探測在該版本上檢查過）與 node；在 Windows 上，它透過具名管道連到 Herdr，並有自己的動作 `net-windows`（[Windows](#windows)）。token 來自各個 session，所以仍在執行舊版 pi-straw-boss（0.6.5 之前）的 session 在 pi 重新載入它之前沒有 token，並且排在其他之後。

</details>

### 檢視如何運作

檢視是 Herdr socket 上的一個 `agent.view.set` 請求（CLI 沒有對應的指令），依 `sb_order` token 遞增排序，其次依 Herdr 的工作區、分頁與 pane 順序。Herdr 把有值的排在沒有值的之前，所以沒有 token 的 agent 排在網之後，彼此之間則依該位置順序排列。外掛自己不寫任何 token。0.9.4 之前的 Herdr server 在 token 變動時不會重新排序已安裝的檢視（0.9.4 會）：順序會停在上次安裝時的樣子，直到檢視被關掉再打開，所以請按兩次鍵來更新它。

<details>
<summary>細節</summary>

**啟動時開啟。** manifest 裡的 `[[startup]]` 會在 server 還原完它的 session 之後執行一次 `net-view.mjs startup`，在更新交接中由新 server 接手時再執行一次。它安裝的檢視與按鍵安裝的相同，然後立刻結束；沒有任何行程留著執行，而失敗（Herdr 拒絕該檢視）會記在外掛的 log 裡，不會讓 server 停下來。每次 server 啟動都會把檢視打開，不管先前的 server 留下什麼：按鍵把它關掉的效果，會持續到 server 停止為止。唯一的例外是在同一個 server 裡再次執行的 startup，它不會動該 server 自己的「關閉」狀態。

</details>

### 切換

Herdr 沒有查詢目前檢視的指令，但帶著一個不擁有任何東西的 source（`<plugin source>-probe`；Herdr 的 source 只接受 ASCII 字母、數字、冒號、點、底線與連字號）的 `agent.view.clear` 不會改變檢視，並且會回答目前的檢視（在 Herdr 0.9.5 上檢查過），所以這個動作讀取實際顯示的內容，而不是相信它自己存下的狀態：當自己的檢視是作用中的就清除，否則就安裝。在同一次 server 執行中被取消連結又重新連結，或被停用又重新啟用的外掛，會在沒有 startup hook 的情況下失去它的檢視，而以前第一次按鍵會記下「關閉」卻什麼都沒改變；現在按一次鍵一定會改變側邊欄。

<details>
<summary>細節</summary>

外掛狀態資料夾裡的 `net-view.json` 所存的狀態（「on」或「off」，以及執行中 server 的身分，也就是 socket 檔案的 inode 與建立時間）只是 hook 讀取的意願。下一次按鍵會用以這個外掛自己的 source 命名的 `agent.view.clear` 來清除檢視，所以它絕不會清掉其他擁有者安裝的檢視。重啟的 server 會丟掉它的檢視；startup hook 會把檢視打開並記下來，所以第一次按鍵會把它關掉。

`[[events]] on = "pane.agent_detected"` 會執行 `net-view.mjs reapply`（Herdr 沒有針對連結或啟用的 hook）：當沒有作用中的檢視、而且這個 server 自己的「關閉」沒有被按過時，它就安裝檢視；任何作用中的檢視（本外掛的或其他擁有者的），以及被按下的關閉，它都不動；所以重新連結之後，網檢視會在 Herdr 偵測到下一個 agent 時回來。其他擁有者蓋在這個檢視上的檢視也算作關閉：按鍵會再次安裝這個檢視。

</details>

### 限制

Herdr 每個 server 只保有一個 Agents 檢視，所以其他外掛的檢視與這個檢視會互相取代。檢視開啟時取消連結或停用外掛，檢視會立刻消失；重新連結之後的第一次按鍵只是重設狀態，第二次才把檢視打開。Herdr 以啟動其 server 的行程的 PATH 來啟動外掛指令，而從 macOS 應用程式啟動的 Herdr 只有 `/usr/bin:/bin:/usr/sbin:/sbin`。因此 `run.sh` 會在 PATH、Homebrew、`/usr/local`、mise、asdf 與 volta 的資料夾，以及透過 login shell 尋找 node，找不到時會在外掛的 log（`herdr plugin log list --plugin wayne930242.straw-boss`）裡說明。

## Worktree reaper

第二個選用的 Herdr 外掛位於 `herdr-reaper/`（id `wayne930242.straw-boss-reaper`），會關閉 agent 留在 worktree 工作區裡的 pane，並移除乾淨的 checkout。它是純 JavaScript，不從 `src/` 匯入任何東西，透過 `herdr` CLI（`HERDR_BIN_PATH`）與 Herdr 溝通，並直接與 git 溝通。

一次清掃依下面的順序決定；細節在下面各節：

```mermaid
flowchart TD
    w["linked worktree 裡的工作區"] --> pin{"已釘選？"}
    pin -->|"是"| keep["絕不碰"]
    pin -->|"否"| pane{"跑過 agent 的 pane 現在是<br/>閒置的 shell、沒有焦點，達 60 秒？"}
    pane -->|"否"| left["不動它"]
    pane -->|"是"| close["關掉 pane"]
    close --> last{"每個 pane 都關了？"}
    last -->|"是"| co{"checkout 乾淨，<br/>且沒有東西持有或使用它？"}
    co -->|"是"| rm["移除 checkout<br/>（分支留著）"]
    co -->|"否"| kept["保留它，下次清掃再試"]
```

### 範圍

只有 worktree 為已連結 git worktree（`worktree.is_linked_worktree`）的工作區才會被動到，不論它的標籤是什麼。主 checkout 的工作區，或不屬於任何儲存庫的工作區，一律不動，釘選的工作區所持有的任何東西也不動；唯一的例外是某個 worktree 被歸在其底下的主 checkout shell 工作區（見下文的父 shell）。外掛設定資料夾（`herdr plugin config-dir wayne930242.straw-boss-reaper`）裡可以有選用的 `config.json`，內容 `{ "only_under": ["/path"] }` 會進一步縮小範圍，只涵蓋所列資料夾底下的儲存庫與 checkout；`{ "retain_idle_hours": 72 }` 設定一個沒有在任何 Herdr pane 開著的 pi-herdr-agents 父 session，可以沉默多久才釋放它的 worktree（見下文的 checkout；不是正數的值就用預設值）。

### 什麼會關閉 pane

外掛會記住哪些 pane 跑過 agent：`pane.agent_detected` 事件，以及每次看到 `agent` 有設定的巡檢，都會記錄該 pane 的終端機。曾被記錄、現在沒有 agent、而且 shell 閒置（Herdr 的 `pane process-info` 顯示 shell 是唯一的前景行程）的 pane，就是候選。外掛狀態建立後的第一次巡檢，會把已連結 worktree 工作區中每個沒有 agent 的 pane 都算作已記錄，所以外掛安裝之前遺留的 pane 也會被清掉，而且它在外掛安裝後立刻開始（第一個 hook 啟動 ticker，等 20 秒，候選再等 60 秒：大約一分半）。

<details>
<summary>細節</summary>

沒有只記 log 的第一次執行：清理會立刻開始，所以請先跑 `dry-run` 並釘選。只有第一次巡檢視為遺留的 pane 才會被記錄；因為被釘選、有焦點或正在執行東西而被它跳過的 pane，在之後的巡檢中也仍是使用者的 shell。之後開啟、從未跑過 agent 的 pane 是使用者的 shell，會留著。候選必須維持 `CONFIRM_MS`（60 秒）才會被關閉，所以在同一個 pane 重啟的 agent，或在提示符號下啟動的指令，不會在兩次查看之間被抓到；`reap-now` 動作會跳過這段等待。

有焦點的 pane 絕不關閉，shell 正在執行東西（開發 server、編輯器）的 pane 會被跳過，並指名該行程。每次關閉之前，外掛會再看一次該 pane：它必須仍是同一個終端機（pane id 可能被重用）、沒有 agent、沒有焦點、shell 閒置，而且它的工作區不能被釘選（token 與狀態檔，重新讀取）。自計畫之後有任何變動，就跳過關閉，並在這次執行中保留該工作區的 checkout。

「有焦點」指 Herdr 回報為有焦點的那一個 pane；正在查看另一個 pane 的第二個用戶端（例如網頁 UI）不算，所以有人在那裡盯著看的 pane 還是可能被關掉。關掉一個工作區的最後一個 pane 時，Herdr 會關閉它的分頁，再關閉工作區，不會跳出對話框。

</details>

### checkout

當一個工作區的每個 pane 都在同一次巡檢中被關閉，外掛最多等 5 秒讓 Herdr 關閉該工作區，然後在 checkout 裡讀取 `git --no-optional-locks status --porcelain --untracked-files=all --ignore-submodules=none`（這些選項避免儲存庫或使用者設定，例如 `status.showUntrackedFiles=no`，把檔案藏起來）。當 `git ls-files -v` 顯示有 skip-worktree 或 assume-unchanged 的檔案（`status` 看不到它們的修改）時，它也會保留該 checkout。

<details>
<summary>細節</summary>

移除之前，它會再列一次 Herdr 的 pane 與工作區，只要有任何存活 pane 的 cwd 或前景 cwd 是該 checkout 或在它底下，或有任何存活工作區的 checkout 路徑相同，就保留該 checkout：在常見的 pi-herdr-agents 配置中，worker 的 pane 在父工作區裡，而不是在已連結 worktree 的工作區裡，它不能失去自己的目錄。讀不出來的清單同樣會保留該 checkout。這也適用於從待處理清單重試的 checkout。另有三道守衛，依這個順序決定乾淨的 checkout 是否釋放。

每一道都把它保留為待處理（每次巡檢重試，不放棄），並記錄 `keep checkout <path>: <reason>, branch kept`，在 dry run 中則記為 `would keep`：
1. *pi-herdr-agents 持有它。* pi-herdr-agents 絕不自己移除 worktree：由父 session 以 `worktree_remove` 移除，這會把子層的 manifest 標為 `removed`。manifest 位於 `<session dir>/artifacts/<parent session id>/worktree-runs/<child id>.json`；其中有 `path`、`state`、`name`、`updatedAt`，以及子層的 `sessionFile`。reaper 會在 pi 可能存放 session 的每個資料夾底下讀取：`<pi agent dir>/sessions`，其下每個工作目錄各有一個資料夾（`PI_CODING_AGENT_DIR`，預設 `~/.pi/agent`）；`PI_CODING_AGENT_SESSION_DIR`；使用者的（`<pi agent dir>/settings.json`）與儲存庫的（`<repository>/.pi/settings.json`，相對路徑從儲存庫起算）`sessionDir` 設定。設了 `sessionDir` 時，pi 會把 `artifacts/` 直接放進該資料夾，reaper 也讀這種配置。

   不存在的資料夾每次執行記錄一次（`pi sessions directory <path> does not exist`），並視為什麼都沒有；解析不了的設定檔會保留該 checkout。reaper 看不到 pi 的 `--session-dir` 選項，也看不到只有 shell 設定的變數：Herdr 自己的環境必須帶有 `PI_CODING_AGENT_DIR` 與 `PI_CODING_AGENT_SESSION_DIR`，否則 pi 的設定必須指名該資料夾。manifest 的 `path` 與 checkout 是同一個資料夾時（以正規路徑比較：帶符號連結的前綴（`/tmp` 與 `/private/tmp`）、結尾的斜線或 `..` 段，以及不分大小寫的檔案系統上的字母大小寫，都沒有差別），就算指名該 checkout。

   指名該 checkout 而且不是 `removed` 的 manifest（`provisioning`、`provisioned`、`running`、`ready_for_review`、`needs_help`、`failed`、`cancelled`），在它的父層還活著時保留它，有兩件事可以證明父層還活著。第一是有 Herdr pane 在父 session 上執行 pi（`agent` 是 `pi`，它的 session 檔是 `<time>_<parent session id>.jsonl`，從 `herdr pane list` 讀取），不論父層閒置了多久。第二是活動：manifest、它的 `updatedAt`、父 session 的 `.jsonl` 與子層 session 檔中，最新的修改時間在距現在 `retain_idle_hours`（預設 72）之內。Herdr 的 pane 清單讀不出來時，只由活動規則決定。

   沒有在任何 pane 開著、而且更久沒寫入任何東西的父層已經結束，該 checkout 就歸 reaper。同一路徑上較新的 `removed` manifest 會取代較舊的執行。指名該路徑但解析不了的 manifest（以 checkout 的資料夾名稱比對，不分字母大小寫）、讀不了的 sessions 資料夾，或沒有接上讀取器的 reaper，都會保留該 checkout（失敗即封閉）。關閉這種工作區的閒置 root shell 維持不變，但工作區隨之關閉不再導致移除。
2. *另一個 pane 或工作區在使用它*（上述的檢查）。
3. *有行程在使用它。* 外掛會列出使用者的每個行程（macOS 上用 `lsof -d cwd`，Linux 上用 `/proc/<pid>/cwd`），不只是 Herdr 的 pane，只要有行程的 cwd 在它之上或之下就保留該 checkout（編輯器、開發 server、在那裡啟動的 pi、Herdr 之外的終端機）。在 dry run 中，它將要關閉的那些 pane 的閒置 shell 會被忽略。取不到的行程清單會保留該 checkout；其他使用者的行程不檢查，Linux 不讓它檢查的使用者自己的行程（不可 dump 的，例如 ssh-agent 或 gpg-agent）也不檢查，這些很少會待在 worktree 裡。

   守衛 1 的 manifest 與這份行程清單各讀一次，並重複使用 10 秒（這樣巡檢許多待處理的 checkout 時，每種只讀一次，而不是每個 checkout 讀一次），而剛關閉過 pane 的巡檢會再讀一次行程清單，所以已經結束的 shell 不會持有它自己的 checkout。乾淨的 checkout 以 `git worktree remove` 移除，絕不強制；任何變更，不論有沒有追蹤，都會保留它，沒有任何分支、遠端分支或 tag 包含的 detached HEAD 也會，因為那個 checkout 會是那些 commit 的最後存放處。

   被 git 忽略的檔案不算變更，所以乾淨的 checkout 裡的 `.env` 檔、`node_modules`、快取與本機資料庫會隨它一起刪除；若忽略檔案很重要，就釘選它的工作區來保留 checkout。分支絕不動。移除失敗時，記錄的是 git 自己的 `fatal:`/`error:` 那一行，而不是 node 的「Command failed」標頭。Git 依設計拒絕帶有 submodule 的 checkout（「working trees containing submodules cannot be moved or removed」），所以外掛自己清出路，而且只在沒有東西會遺失時才做：每個已初始化的 submodule（遞迴）都不能有未 commit 或未追蹤的路徑（忽略檔案沒關係），它的 HEAD 必須被它自己儲存庫的某個遠端追蹤 ref，或主儲存庫自己那份副本（`.git/modules/...`）的某個分支、tag 或遠端追蹤 ref 所包含，而且沒有任何本機分支持有遠端追蹤 ref 之外的 commit。

   已連結 worktree 的 submodule 儲存庫位於 `.git/worktrees/<id>/modules/...`，會隨它一起刪除，這就是那些 ref 要算進來的原因。然後外掛執行 `git submodule deinit --all`（不帶 `--force`），刪除那個 `modules` 資料夾（它還在時 git 仍拒絕移除），再執行單純的 `git worktree remove`。檢查失敗時會保留該 checkout，並記錄 submodule 與原因，例如 `keep checkout <path>: submodule community has 2 uncommitted paths, branch kept` 或 `submodule community HEAD abc1234 is in no ref outside this worktree (no remote-tracking ref contains it)`；移除時記錄 `(clean; 1 submodule deinitialized first; branch X kept)`。主 checkout 與它的 submodule 絕不動。

   移除失敗或逾時之後，外掛會檢查 checkout 是否只被移除了一半（資料夾還在，但 git 不再把它登記為該儲存庫的 worktree，或它的 `.git` 不見了，例如 git 刪掉它們之後又在檔案上失敗，比方因為指向自己的 `node_modules`）。若是，log 會說明路徑上還留有檔案、git 不再追蹤它、分支保留，而且使用者可以刪除該資料夾；外掛自己絕不刪除或移動這些殘留。等待之後仍然開著的工作區，會在狀態檔中維持待處理，並由接下來的巡檢重試一小時。

   每個決定都是外掛 log 裡的一行並附上原因（`close`、`remove checkout`、`keep checkout ... uncommitted changes`、`keep checkout ... pi-herdr-agents child ...`、`skip ... workspace is pinned`）。

</details>

### 父 shell

已連結 worktree 的工作區開著時，Herdr 會把它歸在儲存庫主 checkout 的工作區底下，而且若還沒有，就為該 checkout 開一個單純的 shell 工作區。一旦在巡檢中或由 `workspace.created` hook 看到，在 `only_under` 之內，有帶著相同 `worktree.repo_key`（否則 `repo_root`）的已連結 worktree 工作區開著，外掛就把一個非連結的工作區記為父層；從沒看過底下有 worktree 的工作區不會被記住，所以絕不會被關閉。

<details>
<summary>細節</summary>

在巡檢的 checkout 步驟之後，重新查看 Herdr，當它的儲存庫已經沒有任何已連結的工作區、每個 pane 都沒有 agent 且 shell 閒置、沒有任何 pane 有焦點、工作區沒有被釘選，而且它的名稱是 Herdr 給的名稱（儲存庫或 checkout 的資料夾名稱）並且從未被重新命名（重新命名也會釘選它）時，被記住的父層就會被關閉（`herdr workspace close`，絕不用群組形式，所以若同時出現了 worktree 工作區，Herdr 會拒絕）。

**Straw Boss 塔台所在的工作區絕不關閉**，不論它的 pane 看起來如何：sb server 把塔台的分頁放在這個工作區裡，而兩次 run 之間，常駐 pane 是停在提示符號等待的 shell，正是上述規則會關掉的東西。外掛讀取 server 寫入的 token，除此之外不讀 Straw Boss 的任何東西：工作區 token `tower`，以及值為 `tower`（常駐 pane）或 `ally`（隊友 run 的 pane，從塔台的分頁分出）的 pane token `sb_role`。

其中任何一個都會保留該父層，而它同時不會被追蹤為候選；token 不見了（塔台被關閉，或 token 的 10 分鐘壽命到了而沒有存活的 server 來更新它們），就再次由上述規則處理該父層。它必須先符合 `CONFIRM_MS`（60 秒），記在 `parentCandidates` 裡追蹤；關閉工作區只會關閉它的 pane，主 checkout 與每個分支都留著。

log 行有 `wait parent <label> (workspace <id>): ...`、`skip parent ...: <reason>`（worktree 工作區仍開著、被釘選、名稱改過、塔台在裡面、pane 裡有 agent 或執行中的行程、有焦點的 pane），以及 `close parent workspace ...`；dry run 會印出 `would close parent workspace ...`，並把它將要關閉的 worktree 工作區算作已消失。由使用者而不是外掛關閉的子層，以同樣的方式處理，由下一次巡檢（最多 10 分鐘後）與確認等待來處理。

</details>

### 釘選

`pin` 動作是一個切換，在 `workspace` 情境中：它透過 `workspace.report_metadata`，以來源 `wayne930242.straw-boss-reaper`，設定或清除工作區 token `pin`，也就是一個 Nerd Font 的圖釘（nf-md-pin，U+F0403）。Herdr 只在某一列要求時才顯示工作區 token，所以如 README 所示，把 `{ token = "$pin" }` 加進 `[ui.sidebar.spaces]` 的列。用 `[[keys.command]]` 綁定它（README 的範例用 `prefix+i`：`prefix+P` 是 Herdr 預設的 `rename_pane`，而 `alt` 組合常被 AeroSpace 之類的視窗管理器占用）；按鍵會在有焦點的工作區執行它。釘選也會寫入外掛的狀態檔，因為 Herdr 在 server 重啟時會丟掉工作區 token，而巡檢會把 token 放回去。

<details>
<summary>細節</summary>

已連結 worktree 的釘選以它的 checkout 路徑為鍵，所以它比工作區活得更久，checkout 也絕不會被移除；其他工作區的釘選以它的 id（`workspace:<id>`）為鍵，工作區關閉時就消失，所以之後在同一個主 checkout 上開的工作區一開始是未釘選的。巡檢會把舊版本以路徑為鍵的主 checkout 釘選，搬到開在它上面的工作區 id 之下。token 或狀態項目任何一個說它被釘選，工作區就是被釘選；被釘選的工作區會被每次巡檢跳過，它的 checkout 也絕不會被移除。

釘選不做別的事：關閉被釘選的工作區就是關閉它，而已連結 worktree 的釘選會保住它的 checkout，直到 checkout 消失，或你取消釘選其上的某個工作區。

</details>

### 用重新命名來釘選

Herdr 的 `workspace.renamed` 事件不會說是誰重新命名的，但除了使用者之外，沒有東西會重新命名工作區：pi-herdr-agents 與 Straw Boss 在建立工作區時設定標籤，而 `herdr workspace create --label` 與 `herdr worktree create --label` 不會觸發重新命名。對工作區已經開著的 worktree 執行 `herdr worktree open --label` 會觸發一次，並算作重新命名。所以每次重新命名都會釘選該工作區（`only_under` 之內的任何工作區，不論是否為已連結 worktree），並把它的紀錄標為 `renamed`，即使巡檢先記下了新標籤也一樣；已經被釘選的工作區維持原狀。取消釘選會清除 token 與狀態項目，並保留名稱不動。

<details>
<summary>細節</summary>

Herdr 會重用已關閉工作區的 id，所以 `workspace.created` 事件會取代該 id 先前的任何紀錄，`workspace.closed` 事件（或帶走工作區最後一個 pane 的 `pane.exited`）會刪除該 id 的紀錄與任何 `workspace:<id>` 釘選，而巡檢會丟掉它所關閉工作區的紀錄。每筆紀錄也存著該工作區的 checkout 路徑，checkout 與存活工作區不同的紀錄屬於重用 id 的較早工作區，會被忽略。

</details>

### 何時執行

巡檢每 10 分鐘執行一次，並在有 agent 被釋放之後 `CONFIRM_MS` 再執行一次。Herdr 沒有給外掛用的計時器，所以 startup hook 與事件 hook 會啟動一個 ticker，也就是一個小型的獨立 node 行程，每 15 秒檢查狀態檔，並在到期時透過 `herdr plugin action invoke` 執行 `sweep` 動作，這讓每次巡檢都是一個一般的、有記錄的外掛指令。這偏離了 Herdr 的指引（0.9.5）：startup hook 應該是一次性的，而不是被監督的常駐程式，也告訴外掛要在指令結束前停止獨立的背景行程。

<details>
<summary>細節</summary>

ticker 是外掛能依排程巡檢的唯一方法，而它限制了這項偏離：它只有單一行程（一個 beat 檔與一個鎖），除了 beat 與它的 log（狀態資料夾裡的 `ticker.log`，超過 200 KB 時在啟動時截斷）之外不保留任何東西，連續三次呼叫失敗後會自行結束。因此，在解除安裝、取消連結或 server 結束之後，它會活到下一次巡檢到期，最多 10 分鐘，再加上三次重試約一分鐘：大約 11 分鐘。

狀態資料夾屬於外掛 id，所以同一台機器上的兩個 Herdr server（例如具名 session）會共用它：兩者共用一個 ticker，兩個 server 的工作區與 pane id 也會在狀態檔裡互相衝突。請只搭配一個 server 使用這個外掛。ticker 會在 `ticker.json` 裡打 beat；只有當 beat 超過 45 秒沒更新時，hook 才會啟動新的 ticker，同時啟動的兩個則靠一個鎖來決定誰留下。ticker 在連續三次呼叫失敗後結束，這發生在 Herdr server 消失或外掛被取消連結時；新 server 的下一個 hook 會再啟動一個。

事件 hook 只做記帳（`workspace.created`、`workspace.renamed`、`workspace.closed`、`pane.exited`、`pane.agent_detected`），沒有任何一個掛在 `pane.updated` 上，所以不存在逐次輸出的工作。代表釋放的 `pane.agent_detected` 事件，會從那一刻起把該 pane 標為候選，並把巡檢排在它等待結束的時候；其他事件只花一次 `herdr` 呼叫與一次狀態寫入。巡檢絕不重疊（鎖的持有者會持續更新它，所以只有已死執行的鎖會在 10 分鐘後過期，而且一次只有一個等待者接手過期的鎖；第二次巡檢會記錄它被跳過）。

每次 `herdr` 呼叫有 30 秒逾時，每次 git 呼叫 60 秒（移除 checkout 為 5 分鐘），所以卡住的呼叫會失敗，而不是一直占著鎖。在 Herdr 內的終端機執行 `bash herdr-reaper/run.sh reaper.mjs dry-run`，會印出巡檢現在會做什麼，而不改變任何東西，包括狀態檔；它讀取外掛的狀態，所以在外掛巡檢過一次之前，適用第一次巡檢的規則。

</details>

### 限制

狀態是外掛狀態資料夾裡的 `state.json`。只有檔案不存在才會被讀成空的；損毀或讀不出來的檔案會讓巡檢與事件失敗，並在外掛 log 裡附上該檔案的路徑（也會停掉 ticker），而不是退回第一次巡檢的規則並忘掉釘選，所以請修復或移除該檔案。已連結 worktree 工作區裡，比 agent 活得更久的使用者 shell，會像遺留物一樣被關閉：要保留它，就釘選該工作區。被忽略的檔案（`.env*`、`node_modules`、建置輸出、本機資料庫）不會讓 checkout 變髒，所以會隨它一起消失；要保留它們，就釘選該工作區。pi-herdr-agents 的 worktree 不論內容為何，都由守衛 1 保留；忽略檔案的遺失只針對沒有任何東西持有的 checkout。

<details>
<summary>細節</summary>

pi-herdr-agents 沒有「父層還活著」的紀錄，所以對它的 worktree 的保留依賴兩個訊號：Herdr 看到在父 session 上執行 pi 的 pane，以及閒置上限。在 pane 中以 `/new` 接續、fork 或重啟的父 session 是另一個 session id，所以它的舊 id 不再算作開著；在 Herdr 之外的終端機中的父層只由閒置上限保留。這兩種 pi session 只要閒置超過 `retain_idle_hours` 之後才接續，都可能發現它乾淨的 worktree 已被移除（分支保留）。

只有當 payload 指名終端機時（Herdr 0.9.5 記載了 `pane_id` 與 `workspace_id`），agent 事件才會拿它的終端機與 pane 的比對，所以在 hook 延遲內被重用的 pane id，在那裡仍可能被誤讀；巡檢的檢查使用終端機 id。從 macOS 應用程式啟動的 Herdr 的 PATH 很短；`run.sh` 尋找 node 的方式與網檢視外掛相同。外掛需要 Herdr 0.9.3 或更新版本、git、node 18 或更新版本，以及 Unix shell，所以只能在 macOS 與 Linux 上執行。`tests/reaper.test.ts` 對著假的 Herdr 與 git 驅動這些決定與巡檢。

</details>

## 程序衛生與 slot

本節的第 1 版（`docs/specs/2026-11-04-procs.md` 計畫的第 2 層）：worker 啟動的任何東西都隨 worker 一起結束，而且 worktree 不會在還有行程執行時被移除。並行執行重型指令的 slot 與 Linux cgroup 路徑仍在規劃中。已上線的偵測見下文的**停滯監看**。

**原因。** pi 會停止一次 bash 呼叫的行程群組（`killProcessTree`，對它啟動的 shell 的群組送 SIGKILL）。`timeout`、`setsid`、`detached: true` 的 spawn 與測試執行器會把它們的子行程放進自己的群組，所以結束或被殺掉的 worker 會把它們留下，改由 launchd 或 init 接管。11/03 有四個這樣的 node 測試行程，在父層已經移除的 worktree 裡跑了六小時，每個占 55 到 60% 的 CPU。

### 擁有者標記

每個載入 `src/hygiene.ts` 擴充套件的 pi（主 agent、worker、任何 session）都會在自己的 `process.env` 裡設定 `STRAW_BOSS_OWNER=<owner id>`。pi 的 bash 會把這個環境傳給它的 shell，所以每個後代行程都帶著它。id 對 pi-herdr-agents 的 worker 是 `<subagent id>-<pid>`，對其他任何 pi 是 `pi-<pid>`。讀取者只找那一個鍵（Linux 上是 `/proc/<pid>/environ`，macOS 上是 `ps` 的 environment 選項），並在記憶體中比對：任何行程的指令列或環境都絕不會被記錄、回傳或顯示。server 自己的 spawn 環境會丟掉這個鍵，而常駐的塔台 run（server 擁有的 pane）與 Windows 沒有標記。回收時只讀以前沒讀過的行程的環境，依（pid、啟動時間、程式名稱）判斷：程式名稱變了表示 exec 過，會再讀一次；行程啟動後 2 秒內讀到的「沒有標記」不會被保留。

### 註冊 worker

設有 `PI_SUBAGENT_ID` 的 pi（包括 Straw Boss 啟動的工作者）會在 `session_start` 時，透過控制 socket 對 sb server 送出 `procs-hello {pid, started, birth, subagentId, sessionFile, pane, terminal, cwd}`，每 30 秒打一次 beat，結束時送出 `procs-bye`（重新載入或切換 session 會保留行程，所以不算 bye）。server 在自己的行程表中找到該 pid 並檢查出生值（Linux）或啟動時間；它從 `cwd` 找出 worktree 根目錄（往上最近的 `.git` 是帶有 `gitdir:` 的檔案；在主 checkout 裡的 worker 沒有 worktree，也沒有 cwd 規則）。pid 在上一張行程表裡的 hello 直接從表中取得啟動時間，存活擁有者重複送來的 hello 不再比對受保護集合；較新的 pid 會讀一張新表。紀錄存放在 `<slot dir>/procs/owners.json`（權限 600），擁有者開始或結束時立刻寫入，快照或重複的 hello 最多每分鐘寫一次（server 結束時寫入還在等的變更）。

<details>
<summary>細節</summary>

為了查明必須保護哪些行程，server 透過 Herdr 的 socket API，每次最多同時詢問八個 pane 的 shell 與前景行程。
它會等所有請求完成，答案依 pane 順序保存，並跳過不再回應的 pane。

如果 server 拒絕 hello，worker 會說一次，而它啟動的東西不會被清理；沒有 server 在執行時，會在下一次 beat 再試一次 hello；在 Linux 上，0.188.1 或更舊版本的 worker 若啟動時間文字已對不上，也會這樣再試，因為時鐘校正可能移動了那段文字。server 會拒絕 pid 是 Herdr server、pane 的 shell、shell、server 或 broker，或底下有 Herdr 或 pane 的 shell 的 hello。session 的資料夾、session 檔與通知函式在它啟動時讀取，絕不在 await 之後讀，所以進行中的重新載入不會在過期的情境上出錯。

**server 保存什麼。** 每 10 秒（上一次 tick 花了超過一秒時改為 30 秒，連續 10 次快的 tick 後回到 10 秒；第一次 tick 的成本記為 `procs-tick-cost`，每次改變頻率記為 `procs-tick-rate`），server 依 ppid 對每個存活擁有者的後代做快照，格式為（pid、啟動時間、pgid）。之後才換親的行程仍被視為該擁有者的。身分在每個地方都是 `(pid, start time)`，而且每個動作在執行之前都會再檢查一次。在 Linux 上，sb 每一筆以啟動時間指名行程的紀錄與請求，都會一併帶上它的出生值，也就是開機 ID 加上 `/proc/<pid>/stat` 的啟動刻度，並以出生值取代啟動時間文字來判斷（`src/procs/birth.ts`、`src/startof.ts` 的 `sameNow`）：`ps` 是從開機時間算出那段文字，而開機時間會隨系統時鐘校正而移動（WSL2 大約每分鐘一次），存活的行程因此會被看成已經消失，或被看成另一個行程。那段文字仍留在紀錄裡，供舊版讀取；0.188.1 或更舊版本的紀錄沒有出生值，就依文字比對，macOS 和 Windows 上也是如此。work store 是另一個套件，它的鎖仍然只有文字。

**擁有者何時結束。** 在 `procs-bye` 時、它的 pid 已經消失或被重用時，或 Herdr 回報它的 pane 發生 `pane.exited` 或 `pane.closed` 且終端機 id 相符時（Herdr 會重用 pane id，所以終端機不同的 pane 的事件會被忽略）。在 server 停止期間結束的擁有者，會在 server 啟動時依 `owners.json` 清理。

</details>

### 清理什麼

```mermaid
flowchart TD
    e["擁有者結束"] --> k["殺除集合：還活著的後代、<br/>帶有它標記的行程、<br/>在它 worktree 裡的孤兒"]
    k --> t["對每個 group 再對每個<br/>pid 送 SIGTERM"]
    t --> s["10 秒後，對剩下的<br/>送 SIGKILL"]
```

已結束擁有者的擊殺集合是：快照中仍存活且身分相同的後代，加上帶有它標記的行程，加上工作資料夾在它的 worktree 或在最後一次被看成該根目錄的已移除 checkout 裡的孤兒（孤兒的父 pid 是 1，Linux 上則是 `systemd --user`），再加上這些行程在它們底下啟動的東西。要扣除受保護的集合：Herdr server、每個存活 pane 的 shell 與前景行程、`server.json` 中指名的 sb server、intercom broker、其他每個存活的已註冊擁有者及其樹，以及帶有其他存活擁有者標記的行程。

<details>
<summary>細節</summary>

在沒有已註冊擁有者的已連結 worktree 工作區中關閉的 pane（不是 pi 的 agent）只套用 cwd 規則，而且不會套用到另有存活 session 在其中工作的 worktree。主 agent 的結束不清理任何東西：主 agent 會刻意啟動長期存活的 daemon。

**擊殺順序。** 對每個目標群組送 SIGTERM，再對每個 pid 送；10 秒後，對仍存活且身分相同的送 SIGKILL；最後一次查看會被記錄。log 每次清理有一行 `procs-reaped {owner, reason, targets, termed, killed, left, protected}`，有東西仍然存活時還有 `procs-left`（此時它的紀錄會保留給 `reap` 使用）。在測試執行中，每個信號都經過 `src/procs/killguard.ts`，它會拒絕測試沒有啟動的 pid，或 cwd 在 `SB_TEST_ROOT` 之外的 pid，並讓行程失敗。

**`cli.mjs procs`。**

| 指令 | 效果 |
|---|---|
| `procs` | 列出 server 認識的擁有者：id、pid、啟動時間、存活或已結束（附原因）、worktree 根目錄、快照大小、pane。 |
| `procs reap --owner <id>` | 對已結束而留有東西存活的擁有者，再執行一次擊殺順序。對仍存活的擁有者會被拒絕。 |
| `procs reap --checkout <path>` | 殺掉在某個已連結 worktree（或 worker 已知在其中工作的已移除 checkout）裡工作的東西：孤兒與已結束擁有者的遺留。有存活擁有者在那裡工作時會被拒絕：請先結束該 worker 或關閉它的 pane。有行程仍然存活時結束碼為 1；stdout 上的 JSON 會說是哪些。 |

</details>

### 移除守衛

只要有任何行程的工作資料夾在目標 checkout 裡，擴充套件就會拒絕 `worktree_remove`，以及含有 `git worktree remove` 或 `herdr worktree remove` 的 bash 指令（也包括在 `cd`、`git -C`、`&&`、`;`、管線之後，或在 `bash -c "…"` 裡面）。目標是從路徑、分支名稱或 Herdr 工作區 id，透過 `git worktree list --porcelain` 與 Herdr 的工作區清單解析出來的。拒絕訊息會逐一列出每個持有者的 pid、程式名稱（`comm`；在 Linux 上是其執行檔的檔名，因為在那裡 `comm` 是主執行緒的名稱，由程式自己設定，而 node 24 把它設成 `MainThread`；絕不是指令列）、CPU 時間、存活時間與擁有者狀態（存活、已結束、未知或沒有標記），並給出 `cli.mjs procs reap --checkout '<path>'`；清理之後，同一個呼叫就會通過。

<details>
<summary>細節</summary>

目標也可以用 git 唯一的結尾路徑元件解析，而沒有 `--workspace` 的 `herdr worktree remove` 取用 `HERDR_WORKSPACE_ID` 裡的工作區。無法執行的檢查（git 或 Herdr 沒有回應）不算通過。已完成的 worker 保留的閒置 pane shell（Herdr 說它是該 pane 的前景行程），在目標自己的工作區裡時不會擋住移除；其他任何資料夾在那裡的東西都會。`/worktree remove` 斜線指令不經過 `tool_call`：這是有記載的限制，而 reaper 外掛仍會拒絕它自己的移除。

**reaper 外掛的提示。** `herdr-reaper`仍然只會拒絕移除有行程在其中工作的 checkout，絕不殺行程。它的訊息現在以 `node <pi-straw-boss>/dist/server/cli.mjs procs reap --checkout '<path>'` 結尾，因為外掛無從知道套件安裝在哪裡。更新執行中的外掛與套件發行是不同的步驟：再執行一次 `herdr plugin install wayne930242/pi-straw-boss/herdr-reaper`，或連結到 checkout。

**同一個窗格裡反覆做的事。** Herdr 終端裡的 pi 連續兩輪因長度限制（`length`）或錯誤（`error`）結束時，sb 會提醒一次，並說明兩輪之間有沒有壓縮。
連續兩次限流（HTTP 429 或限流錯誤）另行提醒；同一次請求的 HTTP 回應和回合結束時的錯誤只算一次。
回合成功或中止就重新計數。
壓縮連續失敗兩次、兩次壓縮都從同一筆紀錄開始保留，或摘要長達 32,768 個 UTF-16 編碼單位，各有一次提醒。
壓縮成功或中止就清除失敗次數，保留的第一筆紀錄變了就解除邊界提醒，摘要短於門檻就解除長度提醒。
在子代理窗格裡，sb 只計入回合結束時的限流錯誤，壓縮失敗時不會提醒。

待辦摘要和監控活動都沒變時，一分鐘內連續查 5 次狀態（`MonitorList`、`LoopList`、`board_read`），或同一個週期迴圈在 5 分鐘內喚醒 pi 處理了 5 次、期間沒用其他工具做事，sb 也會提醒。
監控完成的通知不算迴圈喚醒，還在執行的長指令也不計次。
提醒只出現在該窗格，不送提示詞、不停工，也不改動等待或排程。
迴圈時間由載入的監控套件決定，重試時間和共用額度由服務商或用戶端管理；sb 既有的 `straw-boss:pause` 事件只回報額度用盡而暫停，沒有共用額度的餘額。

**停滯監看。** 卡死的 pi 會通報給它所在工作區的塔台；server 絕不對它送信號，也不送任何按鍵。11/12 有一個主 agent 的 pi 把一個核心占滿了 40 小時，不收按鍵，也已經從 pi-intercom 的清單掉出去，直到有人請塔台手動救援才被發現。server 每分鐘取用那一次 tick 的行程表，檢查 Herdr 表示有 pi 在跑的每個 pane 裡的那個 pi（Herdr 在該 pane 列出的行程；session 自己回報的 pid，只有 pi-intercom 此刻在那個 pane 找到這個 session，或完全找不到它的位置時才算數；一次取樣最多查問八個 pane，輪流查問，因為 `pane process-info` 會啟動 Herdr 的 CLI，所以 server 啟動後要幾分鐘才會把所有 pane 納入；找不到 pi 的 pane 隔 2、4、8、16 次取樣再問，之後每 32 次問一次，並以 `stall-unresolved` 記錄一次）。三個訊號，各以相隔一分鐘的取樣計數：`cpu`，行程連續 `cpuMinutes`（5）次取樣平均占用一個核心的 `cpuPercent`（75）以上，其中沒有任何一次平靜（低於 `cpuPercent` 的一半），同時 session 檔沒有寫入：機器負載高時，滿載的 pi 偶爾會有一分鐘掉到門檻以下，所以這樣的一次取樣不會讓計數重新開始，平靜的取樣或一次寫入才會，短暫的尖峰和還在寫入的 session 也就不會通報（歷史很長的正常主 agent 在寫入 session 檔的同時，實測一分鐘內占用一個核心的 73% 和 83%，所以分辨工作和卡死靠的是寫入，不是調低門檻）；`missing`，行程還活著，但 pi-intercom 連續 `missingMinutes`（3）次取樣沒有列出它，對象是 server 先前看過列在清單裡的 session，或 pane 帶有角色和 session 檔的 session（broker 會丟掉事件迴圈停住的用戶端；server 讀不到的清單不算數）；`silent`，pane 顯示工作中，session 檔連續 `silentMinutes`（30）次取樣沒有寫入，而且其中沒有進行中的工具呼叫，所以長時間的指令、建置或子 agent 絕不算停滯。晚了超過三分鐘的取樣（電腦睡眠、server 被停掉）會讓所有計數重新開始。已知的 session 和未結的事件存在 `<slot dir>/procs/stallwatch.json`，所以 server 重啟後沒有回來的 session，過了前三次取樣就會通報，重啟前通報過的事件不會再通報一次。一個事件是塔台佇列裡的一則通知事件（子工作區找父工作區的塔台，server 沒有代管塔台的地方找主塔台；兩者都沒有時每分鐘重試，並以 `stall-untold` 記錄一次；`towerRuns.enabled: false` 時塔台是常駐的 session，server 不通報任何塔台，並以 `stall-no-tower` 記錄一次）：它列出 pane、session 的 id 和名稱（兩者都加引號；id 只保留字母、數字和 `._:-`）、pid 和啟動時間、CPU 分鐘數和訊號，並附上處理步驟：把 pane 讀兩次，畫面在動就不要管；畫面不動才送 Esc 再讀一次；只有在有交接檔或老闆同意時，才停掉行程並帶著交接內容開一個新的 session。只有在又一個訊號成立、訊號消失滿三次取樣（恢復了：不要停掉它；`silent` 的 session 有了回應、現在有進行中的工具呼叫，也算恢復），以及過了 `remindMinutes`（60）之後的提醒才會再通報，提醒的等待每次加倍，最長 8 小時；訊號消失期間不發提醒。pi 結束或它的 pane 關閉時，事件跟著結束，不發訊息。設定是 `config.json` 的 `stallWatch`，每次取樣讀取；分鐘數設 `0` 會關掉那一個訊號或提醒，`enabled: false` 關掉整個監看。log 裡有 `stall-told`、`stall-untold`、`stall-no-tower`、`stall-unresolved`、`stall-ended` 和 `stall-error`。看不到的：行程平靜但工具呼叫卡住（進行中的呼叫算是在工作）；行程平靜、而且在監看第一次看到它的 pane 之前就已經卡死超過十分鐘的 session，因為角色 token 由 session 自己更新，到那時已經過期，也沒有別的東西能說明這個行程註冊過（session 檔裡的紀錄會跟著 resume 或 fork 帶到別的行程），這種情況出現在 `stallwatch.json` 還沒有這個 pi 的紀錄時 server 的第一次取樣（帶來這個監看的版本、監看剛打開、檔案遺失）；以及 Windows 上的一切，這裡沒有它的行程表。會誤報的：在另一個 pi-intercom scope 裡的 session 永遠不在 server 的清單裡，pane 帶有角色時就會被當成 `missing` 通報。

**限制。** Windows 沒有衛生機制（擴充套件不作用，並說一次）。worker 刻意啟動、要比它活得更久的行程（開發 server、broker），除非受到保護，否則會被清理；長期存活的行程要透過 `MonitorCreate`，反正 pi 會在 session 結束時停止它。在第 1 版之前載入 Straw Boss 的 pi 同樣沒有註冊，所以它的 worker 留下的東西，只會在 pane 關閉時被 cwd 規則找到。

在 macOS 上重放時顯示出三個限制。(1) 只有程式不是 Apple 平台二進位檔的行程，才讀得到標記：node 與 Homebrew 工具看得到，`/bin/bash`、`/bin/sleep` 與 `/usr/bin/perl` 則看不到，因為系統隱藏了它們的環境，此時移除守衛的拒絕訊息會對它們說「no owner marker」。這些由快照與 cwd 規則負責。pi 本身也看不到標記（它在啟動之後才設定該變數；只有它啟動的東西會繼承）。

(2) cwd 規則不會伸進另有其他 pane 也在工作的 worktree（老闆的 shell、主 agent），因為那個 session 可能擁有在那裡執行的東西；以雙重 fork 逃過每一次快照（在幾毫秒內被 launchd 接管）、又無法靠標記讀取的行程，在這種情況下會留著，而 `cli.mjs procs reap --checkout <path>` 是明確停止它的方法。(3) server 在它的 tick（每 10 秒）才得知已連結 worktree 的工作區：沒有擁有者的 pane，在其工作區建立後 10 秒內關閉，不會被視為 worktree 的 pane。

</details>

### 時間

清理在讀完行程表、孤兒的工作資料夾、標記與受保護集合之後（負載 25 到 35 時約 3 秒，負載更高時更久）立刻送出 SIGTERM，10 秒後送 SIGKILL。在重放中，每個逃脫的行程都在 worker 結束後 12 到 14 秒消失，有一次在機器負載 60 以上時是 22 秒。Herdr 關閉的 pane 會透過 pane 事件立刻結束一般行程（Herdr 在線路上拼成 `pane_closed` 與 `pane_exited`），而真正的 pi 則透過它自己關閉時送出的 `procs-bye`。

### 確認過的 pane 關閉

`herdr pane close` 可能回答成功，pane 卻還列在清單上；而它關掉的 pane 不會跑 `session_shutdown`，所以 pi 啟動的東西（監看、輪詢迴圈的 `sh` 和 `sleep`）會在 init 底下繼續跑，佔住 checkout：11/26 有一個 pane 要關第二次，另一個要關、kill、再關，再跑 `procs reap --checkout`，`git worktree remove` 才過得去。`cli.mjs pane close <pane> [--checkout <root>] [--force]` 走完這些步驟，每一步都確認。

在關閉任何東西之前，它拒絕關掉自己所在的 pane（`HERDR_PANE_ID`）和 Herdr 沒有列出的 pane，也不在 Windows 上執行（這裡沒有行程表）。沒有 `--force` 時，能不能關由[死掉的 agent 窗格那張表](#關閉交接過的主-agent-與死掉的-agent-窗格)決定，和塔台帶 `pane` 的 `boss_close_main` 一樣：pane 在這個指令所在 pane 的工作區裡、帶有 agent 的標記、停在空的 shell（前景沒有 pi 或其他程式，而它的 shell 是 shell、不是程式），也沒有開啟或救回正在裡面啟動；在 Herdr 之外執行的指令沒有工作區，一律拒絕。`--force` 跳過那張表，只給老闆用，對象是別的工作區的 pane，或 pi 仍在跑的 pane。`--checkout` 必須是 linked worktree 的根目錄（不能是其中的子資料夾、主 checkout 或家目錄），同樣在關閉前檢查。接著從 pane 的 shell 讀它的行程樹，絕不從舊行程可能用過的前景 pid 讀：`pane process-info` 在讀行程表之前和之後的兩次回答，必須指名同一個 shell，行程表裡它那一列給出它的啟動時間；行程樹就是這個 shell 和它底下的一切。無法確認的 shell（process-info 沒指名、第二次指名了另一個，或行程表裡沒有它）什麼都不關，因為 pane 留下什麼無從得知。

它關掉 pane，再到 `herdr pane list` 找它四次、每次間隔 500 ms，還列著就再關一次，最多關三次；每次關了卻還列著，就記一筆 `noops`，帶時間和當時前景在跑什麼，這是向 Herdr 回報問題要的證據。關閉綁定在它的目標上：`target` 記下這個指令每次呼叫都連到的 Herdr socket、工作區、terminal，以及 shell（pid 和啟動時間）；同一個 pane id 若列出的是另一個 terminal 或工作區，就算 pane 已消失；每次重試前都重讀 pane：它必須仍跑著同一個 shell，沒有 `--force` 時也必須仍通過那張表、前景沒有程式、它的 shell 仍是 shell，否則不再關（`error`；讀不到 pane 清單時同樣停止重試）。第三次關閉後仍列著的 pane 不做清理：撐住它的正是它的行程，這些行程就是它的 `left`。pane 消失後，行程樹裡仍以同一個啟動時間存活的行程走[程序衛生](#程序衛生與-slot)的擊殺順序，受保護的集合和這個指令連同它所在的上層行程都不動，一次一個 pid，每次送訊號前都重讀它的啟動時間，絕不對整個行程群組送訊號。有 `--checkout` 時，接著跑 sb server 對 checkout 的有界清理，這是一個獨立的請求（`procs-reap-bounded`），比它舊的 server 會拒絕，所以當執行中的 server 是那麼舊時，`--checkout` 在關閉前就被拒絕。有存活的 worker 在那裡工作時，這個清理會被拒絕；它和行程樹的清理一樣，一次只對一個確認過的 pid 送訊號，放過這個指令（以 pid 和啟動時間指名，server 會對照自己的行程表檢查）和它所在的上層行程，不採用任何 worker 紀錄的快照，只停掉在根目錄裡工作的孤兒行程，以及它們的子行程中同樣在那裡工作的。然後再看一次：任一次清理說它留下、而且還在跑的行程，行程樹裡還在跑的行程，或工作資料夾在 checkout 裡的任何行程（這個指令本身和它所在的上層行程除外），都算 `left`。

它印出一行 JSON：`{pane, target: {socket, workspace, terminal, shell}, closed, attempts, noops, reaped: {tree, checkout}, left: [{pid, program, where}]}`；pane 已消失且什麼都沒留下時結束碼是 0，pane 仍列著、有東西留下，或有一步失敗（`error`，或沒有 server 接下清理時的 `reaped.checkout.error`）時是 1；被拒絕時在 stderr 印一行，結束碼同樣是 1。主 agent 用它關掉自己工作區裡死掉的 pane；其他情況歸老闆，要加 `--force`。

### 看守一般 pane

開在一般 pane 裡的 worker（用 `intercom send` 加 `openProjectPaneIfMissing` 開的，或主 agent 自己開的 pane）沒有子 agent 那一列，所以它結束時沒有東西告訴主 agent，而 Herdr 的閒置或完成是錯的訊號：11/26 有一個 pane 監看兩次回報 worker 做完了，其實它只是在等自己的監看。`sb_ward`（主 agent 的工具，只對主 agent 啟用，也是設定看守的唯一方式）把這樣的 worker 交給 sb server，由它在 worker 真的結束時叫醒主 agent 一次，worker 還在工作時絕不叫醒。

看守是 server 的一種[盯守](#盯守)，鍵是 `ward:<pane>`，用它自己的命令設定（`ward-add`；較舊的 server 會拒絕它，而不是把它當成一般盯守收下）。它存在 `watches.json` 旁邊的 `wards.json` 裡，所以會改寫 `watches.json` 的較舊 server 絕不會把它丟掉。server 重啟後它還在，同一個結束也不會說兩次。已經發現的結束（finished、dead、expired）照發現時的樣子、帶著當時的 id，每分鐘送一次，直到主 agent 收下：之後的判定不會取代它，主 agent 收到已收過的 id 也不會再顯示一次。其他已發現但還沒送達的變化，會先和重啟後的第一次讀取核對：還是那樣就送出，已經變了就丟掉。boss_watch 會列出它，boss_watch 的 `stop` 和 sb_ward 的一樣能結束它，它的那一行和 boss_watch 的一樣，由工作區的塔台身分從控制頻道送出，主 agent 在工作時等這一輪結束、閒著時開一輪（所以塔台執行必須開著）。看守的主 agent 由 server 自己對網路的讀取決定，看守開始時會重新讀一次：那個 session 必須是角色為 main 的在線單位，它的工作區和 pane 一律以那個單位為準，不管請求怎麼說，而且只有那個主 agent 能列出看守的 session 檔或停止看守。每次設定、列出和停止還要帶著 server 在 `cars-register` 時交給那個主 agent pi 行程的密鑰，這項登記由 `src/traincar.ts` 提出，`src/server/carregistration.ts` 查核；請求沒帶著它所指名 session 的有效登記密鑰時，server 會拒絕，看守的檔案也只在帶著密鑰時列出。這個密鑰提高了門檻，但不是證明，正如 `src/server/carbook.ts` 對它的說法：「It is defense in depth, not proof」：同一個作業系統使用者的行程可以打開控制 socket，也能讀 pi 行程的記憶體。`cli.mjs ward` 已退役：shell 沒有密鑰，所以它只會拒絕並指向 `sb_ward`（結束碼 1）。看守開始時 server 讀那個 pane：它必須在主 agent 的工作區裡、跑著 pi、Herdr 能指名它的 session 檔，而且不是主 agent 自己的 pane 或 session；server 記下那個檔案、worker 的 session id、pane 的 Herdr 終端機 id、檔案當時的結尾位置、工作項目（像 `PROJ-123` 這樣的單純鍵），以及主 agent 的 id。sb_ward 也把 `{ward, sessionFile, item}` 記成主 agent session 裡的一筆 `sb-ward`。sb_ward 會先在控制頻道上收聽再提出請求，所以不會替聽不到叫醒的主 agent 設看守。看守在某次查看進行中被停止、取代或到期時，那次查看做出的東西一樣都不留。

server 每 20 秒看一次 Herdr 清單裡的 pane、worker 的 session 檔，以及它還有什麼在跑：對話框 hub 為那個 pane 轉送的監看、它的 session 啟用中的迴圈（迴圈檔在卻讀不了也算在跑）、server 為它的 session 持有的盯守、它的 pane 裡在跑的子 agent。session 檔從上一次查看停下的地方接著讀，每次查看最多 2 MiB；讀取還沒追上檔案結尾時，worker 的那一輪算是未知。超過 8 MiB 還沒結束的一行會被丟掉，讀取從下一行接著讀。每次查看都會核對檔案的 session 標頭仍是 worker 的；那個路徑上換成另一個 session 的檔案時，不會被讀。worker 是握著它 session 檔的 pi pane，不管 Herdr 把它搬到哪裡；沒有的話是帶著它終端機 id 的 pane；再沒有的話是它的 pane id，除非那個 id 現在指向另一個終端機。比兩次查看之間的 20 秒還短的被擋住期間，可能不會被看到。**finished**：worker 在看守開始後送了報告給主 agent，或它的最後一則訊息是助理的、沒有呼叫工具，Herdr 沒顯示它在工作，它也沒有東西在跑，而且間隔 60 秒的兩次查看都是如此。報告是結果指名主 agent 的 id、狀態為 `sent` 的 `call_peer`。`intercom` send 不算，不管送達與否：它的結果沒有指名收件人，而它的 `to`（完整 id、名字、前綴或 `cwd`）可能被解析成另一個 session；這樣的 worker 靠它安靜下來的那一輪判定為做完。**blocked**：Herdr 顯示 pane 被擋住，或 worker 最後一次呼叫的是提問工具（`ask_user_question`、`secret_drop`、`robot_hand`、`call_tower`），每段被擋住的期間說一次。**dead**：pane 不見了（沒有 pi pane 握著它的 session 檔、沒有 pane 帶著它的終端機，而它的 pane id 不見了或指向另一個終端機）、它的 agent 不再是 pi，或它跑的是另一個 session 檔。Herdr 現在沒指名 session 檔的 pane，或檔案換成另一個 session 的 pane，不屬於以上任何一種；worker 在自己的監看、迴圈、盯守或子 agent 還在跑時閒著，也不屬於任何一種；它那一輪之後寫入的自訂訊息也不算一輪。

finished 和 dead 結束看守；blocked 說過之後看守繼續等下一個結束。每一行都寫出 pane、工作項目、狀態、原因和下一步（讀報告、看那個 pane，或用 `subagent_resume` 接續那個 session 檔）。看守是唯讀的：絕不關 pane、不往裡面打字，也不對行程送訊號；關閉是[pane 關閉](#確認過的-pane-關閉)的事。

## sb server

sb server 是獨立成一個行程的 Straw Boss 後端，讓塔台、連線持有者與頁面不必取決於哪個 pi session 剛好在執行它們（[規格](specs/2026-10-26-sb-backend.md)）。它擁有行程紀錄、控制 socket、log、與 intercom broker 的連線，以及 GUI server（頁面、它的 API、對話框 hub、遠端存取、關閉路由）。連線持有者在主 server 中執行（見[連線持有者](#straw-link跨電腦的塔台連線持有者)）；塔台在 server 中以[塔台服務](#塔台服務)執行，預設開啟（在 `config.json` 設定 `"towerRuns": { "enabled": false }` 則改為常駐的 pi session）。

這一節包含：[它是什麼](#它是什麼)、[啟動](#啟動)與[重啟](#重啟)、[shell 的狀態](#shell-的狀態)、[桌面模式](#桌面模式up---dir)；接著是塔台服務：[服務](#塔台服務)、[常駐 pane](#常駐-pane)、[主 agent 呼叫塔台時](#主-agent-呼叫塔台時)、[本機 run](#本機-run)、[老闆對話](#老闆對話)、[塔台記憶](#塔台記憶)與[隊友 run](#隊友-run)。

### 它是什麼

每個 slot 一個 server：一組（狀態資料夾、Herdr socket）。預設 Herdr 的 slot 是主 slot，檔案放在 `<pi agent dir>/straw-boss/`；在另一個 Herdr socket 上的 pi 使用 `servers/<first 16 hex of sha256 of the socket>/` 底下的次要 slot，它的 server 不持有連線；當 `towerRuns.enabled` 把塔台放進 server 時，該雜湊的前 8 位十六進位（`slot8`）用來命名它的塔台身分（`sb-tower-<slot8>-w1`）。server 是 `dist/server/cli.mjs` 與 `main.mjs`，由 `npm run build:server`（esbuild，由 `prepack` 執行）從 `src/server/` 建置。建置遇到對 `@earendil-works/pi-tui`、`typebox` 或 `@earendil-works/pi-coding-agent` 的值匯入會失敗，這些是 peer dependency，在 server 執行的位置並不在磁碟上；型別匯入會被抹除。

<details>
<summary>細節</summary>

唯一的執行期依賴 `tsx` 從這個套件解析（它的 ESM 進入點 `dist/esm/api/index.mjs`，從 tsx 的 `exports` 讀取：從 CommonJS 進入點執行的 `tsImport` 在 Node 22.22.1 與 22.22.2 上失敗，在 22.23.4 與 24 上可行），而且只透過它有範圍的 `tsImport()` 來載入 pi-intercom 的 TypeScript 用戶端（pi-intercom 0.18.1 或更新版本，啟動時檢查：這個版本要求它，較舊的 pi-intercom 會讓 server 無法啟動），所以 server 自己的程式碼從不被轉換；載入失敗時會記錄一行，指名 Node 版本。server 透過 headless kit 以 `sb-server-<8 hex>` 連到 broker，並在 Herdr 停止回應後 60 秒離開。它的 broker 用戶端給心跳 20 秒回應（`PI_INTERCOM_LIVENESS_TIMEOUT_MS`，除非已經設定）；失去連線的塔台身分要等 server 自己的連線恢復（broker 離開時是新連線）才重新註冊；`intercom-lost` 與 `tower-lost-intercom` 會寫出原因（`heartbeat-timeout`、`socket-<code>`、`refused`、`closed`）。每 10 分鐘有一行 `server-cost`，回報 server 的 CPU 占比、記憶體與事件迴圈最長的停頓。
`top` 列出耗用時間最多的五項工作，包括依指令分類的控制請求。
`periodic` 給出每個執行過的 GUI、capacity 與塔台工作的次數與耗用時間，即使沒有一項進入前五名。
這些時間包含等待，且可能重疊：GUI tick 包含它讀取工作池與火車的時間，capacity tick 包含它讀取工作池與盯守的時間。

**檔案**放在 slot 的資料夾裡，全部權限 600，資料夾權限 700：`server.json`（紀錄：pid 與啟動時間、版本、模式 `detached` 或 `serve`、桌面開關是否開啟、控制 socket 或 Windows 具名管道與它的 hello 密鑰、server 啟動時使用的 PI_INTERCOM 範圍與傳輸、`stopped`、`restarting {began, since, reason, by}`、`lastRestart`、`lastError`）、`server.lock`（持有者的 pid 與啟動時間；已死的持有者在下一次查看時失去它，而超過 120 秒的鎖即使持有者還活著也會被取走）、`start-error.json`（上次啟動失敗的原因：`loader`、`intercom` 或 `acl`；在啟動嘗試開始時以及 `hello` 之後清除）、`openings.json`（頁面的開啟／基地所建立的工作區，依開啟 id）、`server.log`（5 MB，3 個檔案；只有事件與錯誤，絕不含訊息文字或密鑰），以及 `server.sock`（超過約 100 位元組的 socket 路徑放不進 `sun_path`，此時 socket 是使用者自己的私人資料夾中的 `/tmp/sb-<uid>/<hash>.sock`；server 絕不會 unlink 仍在接受連線的 socket）。

控制 socket 只回應以密鑰開頭的連線（以固定時間比對）；其他連線會被關閉而不回應。在 Windows 上，狀態資料夾的 ACL 設為擁有者與 SYSTEM、受保護，並在 server 啟動前以一次 PowerShell 呼叫依 SID 檢查（失敗就是 `start-error.json` 裡的 `acl`）；該呼叫印出只含 ASCII 的 JSON，所以任何字碼頁的帳號名稱都能讀回，它也會告知 server 自己的啟動時間，所以 server 不會再做其他 PowerShell 啟動。

server 啟動路徑上的 PowerShell 腳本（啟動、ACL、擁有者讀取、啟動時間、行程表）都不呼叫模組的 cmdlet（`Get-CimInstance`、`Get-Acl`、`ConvertTo-Json`、`Test-Path`、`New-Object` 之類）：全新的 Windows PowerShell 5.1 中的第一個會建立它的模組快取，在冷的 runner 上要 41 到 48 秒，這是啟動等待 `hello` 的 60 秒中的大部分。這些腳本改用 .NET 呼叫、以 `[wmisearcher]` 取得啟動時間，以及一個小型的 JSON 寫入器（`firewall.ts` 的 LAN 設定不在啟動路徑上，仍會呼叫它的網路 cmdlet）。啟動時間直接從 CIM 日期時間字串計算，所以夏令時間回撥的那一小時也讀得正確。

不支援 Constrained Language Mode：ACL 腳本拒絕它，而啟動時間與行程表的讀取需要 FullLanguage。資料夾先被保護，不帶 `/T`（那會讓已經在裡面的檔案，也就是鎖與 log，留下空的 ACL），其下的一切再以一次 `icacls <dir>\* /reset /T /C /Q` 重設為從它繼承，所以成本不會隨檔案數量增加；讀回包含每個 slot 的 `server.json`。server 不會為了回應 `hello` 而等待自己的啟動時間（在其他地方，它在時間到達時才填進紀錄），鎖也不等它持有者的。

啟動 server 的人會在 spawn 之前把 `restarting`（原因 `starting`）寫進紀錄，並一直更新它，直到 server 回應，所以在緩慢的冷啟動期間 `status` 說的是 `restarting`，絕不是 `gone`；Windows 上啟動會等 `hello` 60 秒（其他地方 20 秒）。`server.log` 對載入器、ACL 呼叫與開始監聽各有一行 `phase`，以及帶有時間的 `start-requested`、`start-answered` 與 `stop-done` 行。送了幾 KB 卻沒有完整 hello 行的連線會被關閉。`server.log` 一次只由一個寫入者輪替（`server.log.lock`），因為 server、session 與 CLI 都會寫它。

</details>

### server 比啟動它的人活得更久

在 macOS 與 Linux 上，獨立的 server 自己領導一個 session，所以殺掉啟動者的行程群組不會讓它結束。在 Windows 上，`detached: true` 不會離開啟動者的 job object，而且 pane 或 ssh session 可能把它的子行程放在 kill-on-close 的 job 裡，所以 server 是透過 WMI（`Win32_Process.Create`，在一次 PowerShell 啟動中）以 `CREATE_BREAKAWAY_FROM_JOB` 建立，隱藏、沒有 console，並帶著啟動者的完整環境作為 `Win32_ProcessStartup.EnvironmentVariables`（沒有任何東西寫到磁碟）。

<details>
<summary>細節</summary>

同一次 PowerShell 啟動也做 server 的 ACL 檢查（新 pid 的啟動時間、狀態資料夾的重設與讀回），並把結果留在只有 server 的 `--acl-token` 指名的檔案裡；server 在寫入它的密鑰之前自己檢查每個 SDDL，所以啟動與檢查是一次 PowerShell 啟動，不是兩次（`serve` 與單純 spawn 的備援仍然各做自己的）；在建立第一個檔案之前先讀擁有者的情況下，Windows 上的冷啟動共做兩次（如果這個行程已經讀過這個資料夾的擁有者，就是一次，像重啟 server 的 pi session 那樣）。這次啟動是 log 的 phase `breakaway`，帶有 `createMs` 與 `aclMs`。

當 WMI 無法啟動它時，改用單純的 spawn，而且會說出來：`up` 警告 `breakaway_failed`，而 `status`、`boss_server status` 與 `/boss server` 顯示 server 會隨啟動它的 pane 或 ssh session 一起結束。沒有及時回應的 PowerShell，或在 WMI 可能已經建立 server 之後沒有答案的 PowerShell，就是啟動失敗，不會再啟動第二個；一旦 WMI 建立了行程，檢查標記的失敗只會讓等待中的 server 立刻以 `acl` 結束。在到達 create 之前就死掉的 PowerShell（拒絕某個方法的語言模式、AMSI 或 EDR 阻擋），靠腳本在 create 之前印出的一行區分，並明顯地退回單純的 spawn。

PowerShell 的失敗文字是從它的 CLIXML stderr 的錯誤紀錄中讀取，絕不以 XML 顯示；呼叫是用 `-OutputFormat Text` 啟動，並關閉進度串流。已知：在 WMI 已建立行程之後才丟出例外的 `Win32_Process.Create` 仍會退回備援（RPC 中斷），而第二個 server 隨後會因鎖而結束。

狀態資料夾會在每次啟動時，於建立其中第一個檔案、鎖、佔位紀錄或 log 之前被讀取（`whoami`、`icacls /save`，不用 PowerShell），權限不對時就保護並讀回（新的資料夾以暫時名稱建立，並在取得它的名稱之前先保護）；是連結的資料夾會被拒絕。

不存在的資料夾會在旁邊以不可預測的名稱建立、在那裡保護並讀回，再改名到位，所以 server 自己建立的 `straw-boss\` 絕不會在帶著父層寬鬆權限的情況下以它的名稱存在（其他模組，例如看板、連線與交接的程式碼，在它們先到達時仍會以單純的 `mkdirSync` 建立那個資料夾；那些程式碼比這個更早，這是已知的）。

暫時資料夾帶著父層繼承的權限，以沒有人在找的名稱存在 35 到 130 毫秒；最終名稱從不如此。當掃描程式持有該資料夾時，改名會再試大約兩秒，而崩潰留下的暫時資料夾在一分鐘後移除。執行中、但因為權限不足而拒絕這個行程的 server（從同一使用者的過濾 token 看到的提升權限 server），會顯示為存活但無法連線，絕不會被覆蓋啟動或標為已停止；`stop` 會說要從提升權限的 shell 停止它。

`stop`、`status` 與第二次 `up` 除了那一次擁有者讀取之外不啟動任何 PowerShell：回應 hello 的 server 就是足夠的證明。Constrained Language Mode 會被如此告知。

控制連線證明 server 知道密鑰（對新的 nonce 的帶鍵答案），而因權限不足的拒絕，只對紀錄指名的行程有效。腳本只走訪狀態資料夾底下的內容一次，不跟隨連結，並一路讀取每個項目的連結類型與擁有者（讀回會重用該清單，並透過 .NET 讀取每個 SDDL，而不是每個檔案一次 `Get-Acl`：`link\inbox` 中的 3,000 個檔案曾讓檢查花 7 到 9 秒），並拒絕 junction 或符號連結（OneDrive 之類的雲端佔位檔當作一般檔案走訪）；底下的每個資料夾，以及讀回所指名的檔案（五個頂層檔案、`link\` 底下的每個檔案、每個次要 slot 的 `server.json`），都必須屬於使用者。

拒絕訊息會列出前五個問題，以及還有多少個。沒有任何原生呼叫會更改擁有者（成功的 `/setowner` 會接管另一個帳號建立、並授予使用者取得權利的資料夾；新啟動的暫時資料夾可能被換成這樣的資料夾）：既有資料夾以 `icacls /save` 讀取，當它的權限已是擁有者與 SYSTEM 時就不動；權限不對的資料夾，只有在一次 PowerShell 把它的擁有者讀成 SID 並發現是使用者、`BUILTIN\Administrators` 或 SYSTEM 之後，才會更改（而且在呼叫之前會再檢查資料夾仍是同一個；在那一次行程啟動中的對調是有記載的殘餘風險）。

擁有者在任何密鑰存在之前，會在 PowerShell 中再次把關，資料夾自己的擁有者與每個項目的擁有者，會在更改其下任何東西之前讀取；同樣三個擁有者在所有地方都被接受。在狀態資料夾中建立第一個檔案之前（既有的資料夾，或剛建立的新資料夾，在建立之後立刻），一次 PowerShell 會讀取它的擁有者（以資料夾的檔案身分記住，所以 pi session 只讀一次）：另一個帳號的資料夾會被拒絕，其中不建立也不寫入任何東西，原因送到 stderr 與 `up` 的 JSON，而不是資料夾裡。

對持有紀錄的資料夾的查看（session 的查看、`status`、`up`、`stop`、`restart`），在它詢問 pid 是否存活、對紀錄的管道送出 hello，或轉述紀錄中的任何內容之前，都會通過同一道擁有者把關：另一個帳號的資料夾會以同樣的 `acl` 錯誤被拒絕，而且不送出也不寫入任何東西。這次讀取是備忘錄的，所以 pi session 在它第一次查看時花一次 PowerShell（拒絕與失敗的讀取也會被記住，所以每 2 秒一次的查看不會啟動任何一次），而 shell 指令是新的行程，花一次；沒有紀錄的資料夾不會被讀取。

冷的 `up` 與已停止 server 的 `stop` 照舊花一次。這次讀取絕不卡住 pi session 的事件迴圈：它是非同步的子行程（在 VM 上 PowerShell 啟動需要 2 到 5 秒），在它執行期間到來的請求（查看、連線請求、GUI）會等待這一次讀取並取得它的結論，而讀取期間被替換的資料夾會重新讀取，而不是被記住。

沒有 ACL 的地方（macOS 與 Linux），同一道把關是在讀取紀錄之前，對狀態資料夾、slot 的資料夾與紀錄做 stat：另一個 uid 擁有的會被以同樣的 `acl` 錯誤與同樣的措辭（「belongs to another account」，在 shell 中結束碼 3）拒絕，而且不啟動任何行程。走訪與重設的呼叫不是原子的：在兩者之間植入的項目是已知、有界的殘餘風險。因資料夾屬於另一個帳號而被拒絕的啟動不寫入任何東西：原因在錯誤與 `up` 的 JSON 裡（不屬於我們的資料夾不會有 `start-error.json`）。紀錄不再在沒有擁有者讀取的情況下被信任（R13-F003，在 server 承載 session 內容之前結案）。

`icacls /T /L` 會進入 junction，所以走訪中對 junction 的拒絕，是保護它們目標的東西；在走訪與呼叫之間植入的 junction 是已知、有界的殘餘風險。能寫入狀態資料夾的父層的帳號，永遠能贏得暫時資料夾的對調而讓第一次 `up` 失敗（沒有東西被接管）。無法保護資料夾的 server 會寫入 `start-error.json`，所以 `up` 以 `acl` 結束碼 3 結束。無法開啟的 `server.lock` 會以 `icacls /reset` 修復一次。已消失 server 的已停止紀錄，不會把 pi-intercom 範圍釘住到下一次啟動。

資料夾的確切擁有者（`O:`）在 PowerShell 中檢查：在 server 建立之前（另一個帳號擁有的資料夾會讓 `up` 以 `acl` 結束，結束碼 3）以及再次在任何密鑰寫入之前；其下的資料夾會被變成使用者的，也會被檢查。失敗的 `icacls` 會以對應其步驟與結束碼的固定訊息說明該怎麼做（對提升權限執行建立的資料夾：以提升權限執行一次 pi，或刪除它），而程式自己的文字只作為可列印 ASCII 的細節。

系統的程式（`powershell`、`whoami`、`icacls`、`cmd`、`clip`）以 `%SystemRoot%\System32` 的絕對路徑呼叫，而套件啟動的其他每個程式（`herdr`、`git`、`tailscale`、`ps`、`sh`、開啟器與剪貼簿指令）都以 PATH 搜尋找到，該搜尋會跳過空的、`.` 與相對的項目，絕不看目前的資料夾，再以找到的路徑 spawn，所以儲存庫裡被植入的 `git.exe` 絕不會被執行。

</details>

### 擁有者把關在 Windows 上要花 PowerShell 啟動

在請求信任紀錄、或寫入既有狀態資料夾之前，一次 PowerShell 會讀取狀態資料夾、slot 的資料夾與紀錄的擁有者（外來的擁有者會以結束碼 3 被拒絕，且不送出也不寫入任何東西；逾時的讀取是等待，結束碼 1，會再讀取一次）。pi session 對每個資料夾身分讀一次（它第一次查看；之後的查看不花任何成本）；shell 指令是新的行程，自己讀取。

<details>
<summary>細節</summary>

每次讀取之後都跟著一次 `icacls /save`，檢查資料夾是封閉的（只有擁有者與 SYSTEM 的 DACL）：開放的資料夾會當場被保護（`icacls /inheritance:r /grant:r`，再一次 `/save`；它仍顯示的任何其他明確授權，例如提升權限 token 建立的資料夾的 BUILTIN\Administrators ACE，會以 `icacls /remove:g *<SID>` 依 SID 移除，然後資料夾再讀一次，檢查本身不變），然後被記住。

如果那次保護失敗，會說一次（對 `cli.mjs` 是一則行程警告；在 pi session 中由查看說一次，因為 pi 會讓行程警告沉默），而資料夾最多每 60 秒再讀一次（紀錄在其中改變身分時立刻讀），不是每次查看都讀。依指令計算，PowerShell 啟動次數與（括號中的）`icacls /save` 呼叫次數（由假的執行器固定的計數；Windows 時間沒有量測）：session 對有紀錄的資料夾的第一次查看 1 [1]，之後的查看 0；`status` 1 [1]（外加一次 `whoami`）；存活 server 的 `stop` 1 [1]（外加一次 `whoami`）；第二次 `up` 1 [1]；存活 server 的 `restart` 2；冷的 `up` 2 [2：把關的，然後是 `secure` 的 DACL 讀取；新資料夾在把關之前就被保護並讀回，所以它的把關多一次]；開放的資料夾在它的第一次讀取上多一次保護呼叫與一次 `/save`。

在把關之前，`status`、`stop` 與第二次 `up` 不花任何成本，所以在 Windows 上輪詢 `status` 的 shell，每次輪詢要付出一次啟動（2 到 5 秒）；這是接受的。沒有 ACL 的地方，把關是對擁有者的 stat（先是連結本身的擁有者，再是它目標的；root 算作使用者的），不花任何行程。由 `sudo` 執行建立、使用者無法使用的資料夾會被如此告知（用 `sudo chown -R` 它，或以 sudo 移除它）。

</details>

### 啟動

在 Herdr 中有畫面的 pi session 會在 session 啟動時以及每 2 秒查看一次：當它的 slot 沒有存活的 server 在執行時，它會從自己的套件，在 `server.lock` 之下，啟動一個獨立的（`detached: true`、`stdio: "ignore"`、`windowsHide: true`），並持有鎖直到 server 的 `hello`。它建構的環境會丟掉 session 的身分（`PI_INTERCOM_SESSION_ID`、`PI_INTERCOM_STABLE_ID`、`PI_SUBAGENT_*`、`STRAW_BOSS_ROLE`），並保留 `PI_INTERCOM_SCOPE_ID`、`PI_INTERCOM_TRANSPORT` 與 `PI_INTERCOM_TCP`，這些由紀錄保存；在另一個範圍或傳輸上的 session 不使用 server，並說一次。失敗的啟動會連同原因說一次，並在一分鐘後再試。子 agent 與沒有畫面的 session 不啟動任何東西。

<details>
<summary>細節</summary>

**版本。** session 絕不會從比正在執行的更舊的套件啟動 server；它會說一次。較新套件上的 session 會請存活的 server 升級，這會從較新的套件重啟它（log 中的 `restart reason=upgrade`）。回到較舊的套件只能透過 `/boss server restart --downgrade`（或 `cli.mjs restart --downgrade`），並在確認說明它較舊之後。安裝的套件在磁碟上不完整時，也就是少了檔案或相依套件，或 npm 還在替換它，重新啟動、升級、`serve` 接手和整批重新載入都會先等著。原本的 server 繼續運作，提出要求的人會看到缺了什麼；套件連續五分鐘都不完整時，工作階段會提醒一次。

</details>

### 重啟

```mermaid
sequenceDiagram
    participant R as 請求者
    participant O as 舊 server
    participant N as 新 server
    R->>O: 帶著原因要求重啟（持有 server.lock）
    O->>O: 在 server.json 寫入 restarting 後離開
    R->>R: 每 2 秒更新 since
    N-->>R: hello
    Note over R,N: 超過 10 秒沒更新的紀錄視為 gone
```

每次重啟都會在連接埠空閒時保留 server 的連接埠，並保留 GUI 的 token（見[瀏覽器檢視](#瀏覽器檢視)）。請求者取得 `server.lock` 並請 server 以某個原因重啟；舊 server 把 `restarting {began, since, reason, by}` 寫進 `server.json` 並結束（`serve` server 的結束碼是 75），然後請求者每 2 秒更新一次 `since`，直到新 server 的 `hello`（啟動中的 server 也會更新它），而且只在紀錄仍是舊 server 的時候才寫，所以絕不會覆蓋較新 server 的紀錄。10 秒沒有被更新的 `restarting` 紀錄算作已消失。

<details>
<summary>細節</summary>

請求者持有鎖直到新 server 回應，但 `serve` server 例外：它的 supervisor 會啟動下一個 `serve`，而它需要鎖，所以請求者在那段等待中放開它，只有在沒有 supervisor 啟動時才再取得，自己啟動獨立的 server；如果 `serve` 在啟動期間持有鎖超過啟動預算（20 秒，Windows 上 60 秒），請求者會在該 server 回應之後回報重啟已完成，而不是 `busy`。已停止的 server 不論每分鐘一次的限制如何都會被啟動；當另一個請求者的 `restarting` 還新鮮時，已停止的 `serve` server 會以同樣的方式被等待，而不是被獨立的 server 取代。

當請求者的 broker 範圍或傳輸與紀錄的不同時，重啟會被拒絕（`serve` 接管獨立 server 同理），而且 `serve` 絕不取代較新套件的 server（所以從較舊套件啟動的 `serve`，在它的 supervisor 每次在 `KeepAlive` 或 `Restart=always` 之下再次啟動它時，每次都以 1 結束，直到套件升級或較新的 server 消失為止）。`stop` 同樣會從另一個範圍或傳輸被拒絕。

只有某個對象請求的重啟（agent、`/boss server restart`、`cli.mjs restart`）才計入 agent 受限的每分鐘一次限制；升級或 `serve` 接管不計，而該限制在鎖之下檢查，所以同時兩個請求只得到一次重啟。session 以磁碟上緊鄰它將啟動的 `cli.mjs` 的套件版本，而不是它載入的程式碼，來判斷升級，並把新 server 不比舊 server 新的升級視為失敗（說一次），而不是每次查看都再問一次；只有在 server 的版本或套件的版本改變時才會再問，絕不隨時間流逝而問，所以過期的 `dist/` 不會讓 server 每分鐘重啟一次。火車在跑時（它的看板是存活的，且寫它的就是它 session 的程序）重啟，會失去 server 開了哪列火車，車廂簿也只以未確認的歷史和一份私人的重送清單回來，於是火車無法 land：`cli.mjs restart`、`boss_server restart`、塔台執行的重啟，以及 `cli.mjs up` 的升級或桌面開關重啟，都會被拒絕並指名那些火車，帶 `--reason` 的 `--force` 照樣進行，老闆的 `/boss server restart`（確認會指名火車）和 GUI 的 Restart 按鈕（不指名）也一樣；升級則會等待，server 的 log 每次等待說一次（`upgrade-deferred`），等沒有火車在跑時，之後的查看會再問一次。server 開了但還沒寫看板的火車看不到。

**`cli.mjs`**（`node dist/server/cli.mjs …`，或在 checkout 裡用 `npm run server -- …`，它透過 tsx 執行 `src/server/cli.ts`；在沒有 `dist/` 的 checkout 裡，session 會以 `node src/server/cli.ts` 啟動 server，這需要 Node 22.18 或更新版本）：

| 指令 | 效果 |
|---|---|
| `up [--dir FOLDER --label NAME] [--timeout SECONDS] [--exact] [--force --reason TEXT]` | 確保有 server 在執行；印出一行 JSON（`url`（GUI 的，server 回應 200 之後取自 server 自己的答案）、`pid`、`started`、`version`、`package`、`mode`、`desk`、`server` = `found`、`started`、`restarted` 或 `upgraded`、`log`、`steps`（herdr、version、server、gui；帶 `--dir` 時還有 integration、base、tower）、`warnings`）。`up` 是老闆自己的啟動，所以它會啟動被刻意停掉的 GUI；無法恢復的遠端存取是 `remote_off` 警告，想要卻無法回來的 Wi-Fi 存取是 `lan_off`。`--timeout` 限制這次呼叫的等待，也就是鎖的等待與啟動等待加總，以及桌面步驟的每次 Herdr 呼叫（Windows 上預設 90 秒，其他地方 30 秒），從 `up` 在執行中的 `node` 行程裡開始它的步驟那一刻起算：在那之前啟動 `node` 與載入 CLI，以及在答案寫出之後離開，都在它之外（安靜的機器上約 0.5 秒，資源吃緊的機器上還要多幾秒：在 4 vCPU 上跑 16 個忙碌行程時，`--timeout 5` 在牆鐘上 11.7 秒才結束，其中 5.3 秒是呼叫自己的），所以呼叫者對 `up` 自己的上限應該是 timeout 加一點餘裕；等待逾時時，stderr 上的 JSON 會在 `step` 旁邊以 `wait` 指名它：`lock`、`start`、`hello` 或 `exit`。執行中的較新 server 是 `warnings` 裡的 `server_newer`，在 `--exact` 下則是在步驟 `version` 以結束碼 1 結束。`--dir` 與 `--label` 會加入桌面步驟，且需要 `STRAW_BOSS_DESK=1`（[桌面模式](#桌面模式up---dir)）：`integration`，然後在 `gui` 之前是 `base` 與 `tower`，輸出中有 `workspace`、`pane`、`tower`、`created`、`integration`。 |
| `serve` | 在前景執行 server，給 supervisor（systemd、launchd）用。它會在同一個連接埠上（同一個 token 之下）接管獨立的 server；另一個存活的 `serve` 會讓它以 4 結束。 |
| `stop` | 刻意停止 server（`server.json` 裡的 `stopped`）；pi session 不會再次啟動它（它們的查看會放過已停止的 server），只有老闆的指令（`up`、`serve`、`/boss server`）才會清除它。對 `serve` server 會被拒絕，結束碼 5：請停止它的 supervisor。 |
| `status` | 印出一行 JSON：`state`（`live`、`restarting`、`stopped`、`gui-stopped` 或 `gone`，[shell 的狀態](#shell-的狀態)）、紀錄的事實（絕不含密鑰，也不含能開啟老闆頁面的 GUI token）、存活 server 的運行時間與遠端存取（`remote`）、Wi-Fi 存取（`lan`：是否想要且已開啟、連接埠、不含 token 的入口 `url`、提供服務的位址與它們的介面、待處理配對請求的數量，以及一個 `note`），以及它消失時的上次啟動錯誤。`--url` 會加上 GUI 的 `url`，內含 token：供顯示頁面的程式使用，絕不要放進 agent 的輸出。server 停止時也能運作。 |
| `restart [--reason TEXT] [--by TEXT] [--downgrade] [--force]` | 在同一個連接埠、同一個 token 之下重啟（`--downgrade` 到 D27 之前的套件會產生新的 token，並解除每個裝置的配對）。原因是單行 1 到 200 個字元；`--by` 在 log 中指名提出者（GUI 的 Restart 按鈕使用它）。有火車在跑時拒絕，exit 1；需要 `--reason` 的 `--force` 照樣重啟。 |
| `logs [--lines N] [--follow]` | 印出 log 的尾端（預設 200 行）。 |

結束碼：0 完成；1 某個步驟失敗（stderr 上一行 JSON）；2 用法錯誤；3 server 無法執行（`start-error.json` 說明原因）；4 `serve` 發現有存活的 `serve`；5 `stop` 發現是 `serve` server。

</details>

### 重載一輪

安裝新版之後，每個還在跑的 pi session 都留著它載入的 sb，直到它重載為止。重載一輪是指揮中心重載主 agent 的方式（[規格](specs/2026-12-09-command-center.md)），讓這台電腦上閒置的主 agent 和聊天者載入磁碟上的 sb。列車、整合者和正在驗收的主 agent 必須指名才會加入。老闆在任何 pi 裡用 `/boss reload`，或在一般的 shell 裡用 `cli.mjs reload` 啟動一輪。在指揮中心有自己的主 agent 之前，這台電腦的常駐主 agent 也可以從自己的 shell 用 `cli.mjs reload` 啟動；其他主 agent、聊天者、塔台或子 agent 可以請常駐主 agent 代為啟動。這一輪由主要的 sb server 執行，記在 `<state>/reload/<pass>.json`，所以指令可以先結束，這一輪照樣進行；一輪進行到一半時 server 重啟，也會接著做下去。

安裝後，等你要重載 session 時，再執行 `/boss reload` 或 `cli.mjs reload`。主要的 sb server 會把版本變更記為 `reload-install`，即使在自動模式下也不會自行啟動重載。若先前已啟動一輪，server 會把尚未完成的 session 重載到磁碟上的版本，不增加對象，也不延長期限。已送出的重載請求會先等回報。載入預期版本或更新的版本都算成功。版本較舊或無法判斷時，重試一次，仍未達標才算失敗。用 `/boss reload status` 查看進度。

<details>
<summary>細節</summary>

- **對象。** 用 `--session` 指定名稱、session id，或 id 開頭至少 4 個字元。對到不只一個 session 時，這一輪不會啟動。`--except` 指定排除的優先，結果會列出排除對象和原因。`--stale` 略過已載入磁碟版本或更新版本的 session。子 agent、塔台的 run、其他 pane 和隊友的裝置一律不重載。第二次指令只有在選項相同時才能加入，否則會列出執行中的批次編號和查看、取消的方法。工具箱可以加入尚未套用設定的 session，不會更改這一輪的排除名單。尚未完成的 session 不會重複加入。
- **順序。** 最舊的程式先重載，同時最多 3 個，紅燈時 1 個。啟動這一輪的 session 排最後，重載前先聽到其他 session 的結果。
- **在行程內。** server 透過 session 的 bridge 詢問它的 sb（hub 頻道上的 `reload`）。那個 sb 當下再檢查一次：沒有一輪在跑、沒有訊息在等、沒有開著的對話框、編輯區是空的、沒有子 agent 在跑、沒有會阻擋重載的監控工作或迴圈。pi-todo-monitor 0.3.0 以上版本會保留監控工作、迴圈和計時器，重載時不必等。都沒有才在 pi 停定後排入自己的 `/boss-reload`，這個指令呼叫 `ctx.reload()`：不會打字進去，所以草稿永遠不被碰到。新的執行環境透過 bridge 回報，並在 session 裡留一行：`sb: reloaded by the command center (pass r3, sb 0.155.1 → 0.156.0)`。
- **打字。** sb 沒有行程內重載、或兩次都沒回應的 session，由 Herdr CLI 打入 `/reload` 與 Enter（`herdr pane send-text`，再 `send-keys`），這是一輪唯一會啟動的行程。編輯區經它的 sb 讀到是空的閒置 pane 都可以打字進去，聚焦中的 pane 要閒置滿 2 分鐘才行；有文字的永遠不打。server 讀不到的 session（沒有 bridge，例如 server 剛重啟的一段時間）會等待，到期限時記為 `skipped: unknown`。打字的重載只有在 session 以 `reload` 為原因重新開始時才算數；2 分鐘內沒看到就記為 `failed: no reload seen`；pane 上看得到 sb 自己的載入錯誤時，會一併附上。pi 預設用全螢幕，這時對話要比螢幕短，pane 上才看得到這個錯誤。
- **防護。** 由一道閘門決定，`src/server/reloadgate.ts`，附表格測試：pane 正在工作或卡住、有子 agent 在跑、列車或整合者遇上列車步驟正在跑，都要等。session 已經停下來、旁邊只剩重載後仍會繼續的監控工作時，在網上顯示為指揮中；這一輪會像問閒置的 session 一樣問它。一輪對話結束後，pane 也可能一直顯示工作中。所以 session 顯示工作中滿 3 分鐘，這一輪就問它；它回答在忙或沒有回答時，每 3 分鐘再問一次。只有 session 自己答應才會重載；網上沒有顯示為閒置的 session，絕不在它的 pane 裡打字。在隊伍裡有位置，或有一次喚醒還沒處理的 session，仍記為 `busy`；sb 沒有行程內重載可以問的也一樣。使用舊版監控套件時，`--include-armed` 可略過 `monitor` 和 `loop` 兩種等待。否則，監控工作或迴圈還在跑就要等，只有期限（`--deadline`，預設 30 分鐘）後才觸發的排程可以先重載。若排程時間已過或一分鐘內就會到，而迴圈還在等待延遲觸發，仍要等。期限到了，server 再檢查一次：仍受阻的 session 記為 `skipped`，附上原因；若下次觸發時間已在期限後，又不會漏掉延遲觸發的工作，就可以重載。一輪永遠不會中止一輪對話、關掉 pane 或按 Escape。
- **查看。** `cli.mjs reload status` 與 `/boss reload status` 印出一行，`reload r3 · 6/11 done · 3 waiting (api: subagents, web: busy) · deadline 14:40`，加 `--json` 則列出每個對象的狀態。`cli.mjs reload --watch` 每看一次印一行 JSONL 的 `progress`，供 `MonitorCreate` 使用，最後以一行 `monitorOutcome` 結束：`reload r3 ended · 9 reloaded · 1 typed (old: sb 0.150.2 → 0.156.0) · 2 skipped (api: subagents; web: monitor) · 0 failed`。`reload cancel <pass>` 略過還在等的對象。server 的 log 有 `reload-start`、`reload-request`、`reload-typed`、`reload-done`、`reload-skip` 與 `reload-end`。

</details>

### 在 session 中

在 `cli.mjs stop` 之後，session 不會重啟 server：它是被刻意停止的，只有 `up`、`serve` 或 `/boss server` 會再次啟動它。`/boss server` 顯示狀態，並在 server 停止時啟動它，即使它是被刻意停止的也一樣。`/boss server stop` 在一次確認之後刻意停止它，該確認會說明每個工作區隨後都失去它存活的塔台，而主 agent 會在 15 秒後被降級。`/boss server restart [--downgrade] [reason]` 在一次確認之後重啟它，該確認會指名正在跑的火車。`/boss server restart` 指令也會清除刻意停止（它是老闆自己的啟動）。

<details>
<summary>細節</summary>

在有畫面的已加入 session 中註冊的 `boss_server` 工具，給 agent `status`（server 停止時也能運作）、`logs`（`lines`，最多 200；`session` 是 session id 的前 8 個字元以上（給完整 id 時，只含前 8 個字元的行也找得到），`since` 是 ISO 時間或 `15m` 這類時間長度，兩者都在計算行數之前先篩選），以及帶有單行 1 到 200 個字元原因的 `restart`，該原因會連同提出的 session 寫進 log。透過工具的重啟，在老闆刻意停止 server 期間會被拒絕，整台機器每分鐘只接受一次，而且會啟動已停止的 server。遠端的 turn 在任何層級都無法呼叫 `boss_server`，包括 dispatch。這項封鎖只在工具上：`dispatch` 層級的對端仍有 `bash`，所以它可以執行 `cli.mjs stop` 或 `restart`，或殺掉 server 的 pid。在 server 檢查 run token（塔台步驟）之前，這項封鎖在該層級不是界線。

</details>

### shell 的狀態

```mermaid
stateDiagram-v2
    state "GUI 已停止" as gs
    state "Server 已停止" as ss
    [*] --> live
    live --> restarting: 重啟
    restarting --> live: hello
    restarting --> gone: 10 秒
    live --> gs: 停 GUI
    live --> ss: stop
    ss --> live: up
    gone --> live: up
```

顯示 GUI 的程式（straw-boss-desk shell）從 `server.json`（與 `gui.json`）得知堆疊的狀態，或從 `cli.mjs status` 讀取。`restarting.since` 會由正在啟動的 server 每 2 秒更新一次，所以只有在這個更新持續到來時，重啟才算進行中，不論啟動花多久；沒有固定的總上限。

<details>
<summary>細節</summary>

| 狀態 | 如何從檔案判斷 | `cli.mjs status` | shell 做什麼 |
|---|---|---|---|
| live | `server.json` 沒有 `stopped` 也沒有 `restarting`；它的 `pid` 存活且在 `started` 啟動；對 URL 的 GET 回應 200 | `{"state":"live", …}` | 顯示頁面。 |
| moved | live，但 `gui.port` 或 `gui.token` 與 shell 載入的 URL 不同（被占用的連接埠、遺失的 store 或 `/boss gui rotate` 會改變 token；單純重啟不會） | `live`，加 `--url` 時帶新的 `url` | 在新 URL 回應 200 之後載入它；舊的回應 403。 |
| restarting | `server.json` 有 `restarting`，其 `since` 在最近 10 秒內 | `restarting`，帶 `reason` | 保留頁面直到重啟結束；它會重新連到同一個 URL（token 保留），而新的 URL 只有在 token 改變時才以 moved 出現（D27）。 |
| gui stopped | live，且 `gui.stopped`（`gui.json` 的 `stopped`）已設定 | `gui-stopped` | 說明 GUI 已停止；`up` 會再次啟動它。 |
| server stopped | `server.json` 有 `stopped` | `stopped` | 在下一次啟動時執行 `up`（它會清除 `stopped`）。 |
| gone | 以上皆非：PID 已死或在另一個時間啟動，或 `restarting.since` 超過 10 秒，或 URL 已 10 秒沒有回應而沒有東西更新 `since` | `gone`，有時帶 `lastError` 與 `start-error.json` 的原因 | 執行 `up`。 |

在順利的路徑上，shell 完全不讀任何檔案：`cli.mjs up` 印出它需要的一切（`url`、`pid`、`server`、`steps`、`warnings`），而 `cli.mjs status` 把上述狀態印成一行 JSON。檔案是給兩次啟動之間觀察用的，而 `cli.mjs logs` 用於除錯。

**遷移**，分三個版本，由 shell 一次釘選一個：S1（server 隨附）在不變的契約下寫 `gui.json`，並把 `server.json` 作為它有記載的後繼者，附帶 `up`、`status` 與 `logs`，shell 不必做任何改變；S2（晚一個 minor）讓 `server.json` 成為有記載的契約，shell 透過 `up` 的輸出與 `status` 使用它，並保留 `gui.json` 作為備援；S3（在 shell 於它的釘選中確認 S2 之後）移除備援，而 `gui.json` 為舊的 shell 留在磁碟上，在這裡標為已棄用，沒有發行說明就絕不移除。不新增 schema 版本：shell 持續釘選 pi-straw-boss 的版本。

</details>

### 桌面模式：`up --dir`

自己顯示頁面的 shell（straw-boss-desk）以 `STRAW_BOSS_DESK=1` 啟動 `herdr server`，並執行一個指令，建立 shell 的主基地並找到它的塔台（[桌面規格](specs/2026-10-26-desk-mode.md)，S3 到 S6，如 [sb server 規格](specs/2026-10-26-sb-backend.md)的 *Desk mode: what changes* 所列）：

```sh
node <pi-straw-boss>/dist/server/cli.mjs up --dir <folder> --label <name> [--timeout <seconds>] [--exact]
```

<details>
<summary>細節</summary>

GUI 不再等待塔台 pi：sb server 從它自己啟動起就提供頁面，所以 `up` 在 server、基地與塔台的常駐 pane 就位時立刻返回。**shell 可以指望的事：**

- **開關**是啟動 `herdr server` 的環境中的 `STRAW_BOSS_DESK=1`，所以每個 pane 都繼承它，`up` 的環境中也要有。當 `up` 自己的環境缺少它時，`up --dir` 以結束碼 2 拒絕，這能抓到忘了設的 shell；`--dir` 與 `--label` 要一起用（否則結束碼 2）。沒有開關而執行的 server 會帶著開關重啟（`server: "restarted"`）；帶著開關執行、卻被沒有開關的 `up` 找到的 server，則不動它，並給出 `desk_on` 警告。對沒有設定它的機器沒有任何改變。
- **狀態資料夾**是 `$PI_CODING_AGENT_DIR/straw-boss/`，沒有其他變數會移動它（某個 pane 漏掉的第二個變數，會把一台機器分裂成兩個 GUI）。shell 可以在那裡讀取的檔案：`gui.json` 與 `server.json`（[契約](#瀏覽器檢視)、[shell 的狀態](#shell-的狀態)），以及 `desk.json`，`{workspace, dir, label}`，也就是主基地（以改名寫入，權限 600）。`desk.lock` 與其他一切屬於 pi-straw-boss。
- **步驟**，每一步都在失敗時被指名（stderr 上一行 JSON `{step, reason, steps, warnings, log}`，結束碼 1；`up` 的其他結束碼照舊）：
  1. `herdr`：Herdr 的 socket 有回應。
  2. `integration`：讀取 `herdr integration status`，並執行 `herdr integration install pi`，除非它的 `pi:` 行說 `current`（過時的會再次安裝，所以 Herdr 更新會把它帶上）；之後該行必須說 `current`。當 `<agent dir>/extensions/` 不存在時（全新的 agent 資料夾），Herdr 的安裝會失敗（結束碼 1，「extension directory not found」），所以 `up` 先建立該資料夾：也就是 Herdr 自己的 `pi:` 狀態行所指名的檔案的資料夾，不論環境指向哪裡。沒有這個整合，Herdr 永遠不會指名 pane 的 pi session，pane 就留在網之外，每個 session 也會在它啟動 20 秒後為此警告。輸出會說 `current` 或 `installed`（`integration_installed` 警告）。一般模式從不安裝任何東西。
  3. `version`、`server`：與沒有 `--dir` 時相同（啟動、尋找、為了開關而重啟，或升級）。
  4. `base`：在 `desk.lock` 之下（持有它時，第二個 `up --dir` 會在這裡以「busy」失敗；已死行程的鎖、在與鎖所說的不同時間啟動的行程的鎖，或超過十分鐘的鎖，會一次一個被接手，如 `server.lock` 那樣；在 Windows 上，行程的啟動時間來自要花幾秒的背景讀取，比簡短的 `up` 持續的時間更晚，所以在那裡，pid 現在由存活行程持有的鎖無法與它的持有者區分，會一直留到十分鐘過去，而不是讓每個忙碌的 `up --dir` 都等那次讀取），`--dir` 必須是既有的資料夾（先建立它，並放在家目錄下可見的資料夾，例如 `~/Straw Boss`：隱藏的資料夾無法挑選，所以頁面在該基地中的資料夾步驟會從家目錄開始）。

     只要 Herdr 列出 `desk.json` 所指名的工作區，它就是基地，不論這次的 `--dir` 與 `--label` 說什麼（Herdr 還原會保留工作區 id），只要它仍符合紀錄：它的標籤是記錄的那個（`up` 建立它時用的標籤），且不只是它某個 pane 的資料夾名稱（Herdr 會給沒有標籤的工作區那個名稱並跟隨 `cd`，所以這樣的標籤什麼也證明不了），或它有一個 pane 在記錄的資料夾中啟動（以真實路徑比較；在 Windows 上不分大小寫，這在真實機器上沒有驗證）。被手動改名、而且所有 pane 都已離開該資料夾的基地不再符合：會建立新的基地，並給出 `desk_base_replaced`。

     塔台分頁什麼也證明不了，因為每個工作區的塔台分頁都帶著同樣的標籤；所以塔台已結束、而其他分頁在別處工作的基地仍是基地，會得到新的塔台，而有自己塔台的使用者工作區不會被當成它。Herdr 從它還原的最高 id 開始為新工作區編號，所以已結束的基地的 id 可能以使用者的工作區回來；那個工作區不動，會建立新的基地，並由 `desk_base_replaced` 警告說明。保留的基地在記錄的資料夾中開啟它的塔台；`--dir` 只在建立基地時才檢查。

     否則 `up` 會在 `--dir` 中以 `--label` 建立一個工作區，把它的第一個分頁標為塔台分頁，並把它的 root pane 標為 `sb_role=tower`，所以基地沒有多餘的 shell 分頁，並記錄它。它的 shell 得不到任何 Straw Boss 環境。無法標記的基地會再次被關閉。不是紀錄的 `desk.json` 會在 `desk_json_unreadable` 警告中說明，並重新建立基地。
  5. `tower`：對基地的工作區執行 `ensure-tower`（[塔台服務](#塔台服務)）：server 把那個 pane 當作常駐 pane，註冊塔台的身分，並寫入 `tower` token；不啟動任何 pi，也不等待被還原的那一個（還原在常駐 pane 中接續的 pi 會被結束）。當 `up` 在這次執行中建立了基地，它會把 root pane 與時間告訴 `ensure-tower`；只有當該 pane 是工作區唯一的 pane、而且這項聲明不到 30 秒時，server 才相信它。

     同一項聲明接著會結束仍為該工作區 id 註冊著的塔台服務（Herdr 在 session 未存檔的情況下被殺掉，會把新基地編成與遺失的那個相同的號碼），不論該服務在此期間在 pane 裡做了什麼（它可能以任何塔台都有的圖示證明了新基地、在那裡輸入了提示、並顯示了它的替身），所以帶著基地的標籤與資料夾的新塔台立刻取得它的 token，而不是等下一次 4 分鐘的更新；遺失的服務的查看在那一刻停止。

     該 pane 算作全新的 shell，所以在 Windows 上（Herdr 無法分辨閒置的 shell 與忙碌的 shell），`tower>` 提示只有在它同時被標為塔台、沒有 agent，而且此後 server 沒有在該終端機裡輸入過任何東西時（`claimGate`）才會被輸入：不論由哪個服務代表它，提示對一個 pane 只輸入一次。任何其他 pane 在那裡絕不會被輸入。被使用者關閉的塔台已丟掉它的紀錄，所以下一次 `up` 會在同一個基地開一個新的；被使用者結束的基地會被重新建立。它需要塔台服務（`towerRuns.enabled`，預設開啟）：關閉時，這一步會以 server 自己的話失敗。
  6. `gui`：URL 回應 200（[以 `gui.json` 為契約](#瀏覽器檢視)）。
- **輸出**是 `up` 的 JSON，加上 `workspace`（基地）、`pane`（塔台的常駐 pane）、`tower`（它的 intercom id）、`created`（這次執行是否建立了基地或塔台）與 `integration`。第二次執行印出同一個基地與 `created: false`，而且不開任何分頁；在 `herdr server stop` 與新 server 之後，`up` 依它的工作區 id 找到基地與還原的塔台，不開任何東西。
- **頁面在桌面堆疊中隱藏的東西**：GUI 的遠端存取（設定頁的 Phone & devices），只是呈現上的隱藏（路由仍在）；`/boss gui` 印出 URL，不開瀏覽器；當 shell 的 preload 暴露 `strawBossDesk.pickFolder` 時，資料夾選擇器會提供 shell 的原生對話框（[在頁面與 session 中](#瀏覽器檢視)）。
- **停止**是 shell 的事：`cli.mjs stop`，然後 `herdr server stop`。它的下一次啟動會再次執行 `up`。`up` 啟動的 server 是獨立的，並記錄在 `server.json`（`pid`、`started`），shell 用 `cli.mjs stop` 停止的就是它。
- **Straw Link** 只有一個狀態資料夾，所以 `link/` 與 `gui.json` 並排；連線持有者是主 server。主塔台在 shell 的資料夾中工作，所以它不持有任何團隊的訊息（遞送會送到資料夾在團隊專案內的塔台）；訊息會在收件匣裡等待，直到專案中有基地開啟。

</details>

### 語言

sb 自己的文字有英文與繁體中文兩種：server 的（替身的訊息、主塔台工作區的標籤、執行的簡報要它寫卡片用的語言、側邊欄裡 session 的排隊位置）、塔台提示的，以及 pi 裡 `/boss` 指令的（`src/locale.ts`）。`~/.pi/agent/straw-boss/config.json` 的 `locale` 設定它，值是 `"zh-TW"` 或 `"en"`，優先於環境變數；沒有設定時由環境決定，讀法和 shell 相同（`LC_ALL`，接著 `LC_MESSAGES`，再來 `LANG`：`zh_TW`、`zh_HK`、`zh_MO` 或 `zh-Hant` 是繁體中文，其他語言都是英文），再沒有就用系統本身的語言。這個版本不認得的值，或讀不到的檔案，都不算設定。

`/boss locale` 顯示目前的語言與它的來源；`/boss locale zh-TW`、`en` 或 `auto`（改回取自環境）會寫入這個檔案，保留其他的鍵，檔案無法解析時則拒絕。每個讀取者每次都重新讀檔，所以 server 與 `/boss` 指令立即跟上，塔台提示在下次啟動時、執行在下次簡報時跟上；已寫好的卡片保留原本的語言。

### 塔台服務

一個開關，`~/.pi/agent/straw-boss/config.json` 中的 `towerRuns`：`{ "towerRuns": { "enabled": false } }`（`max`，同時最多的 pi run 數，預設 4，是給[本機 run](#本機-run)用的）。**它預設是開啟的**：沒有 `config.json`，或 `towerRuns` 沒有 `enabled: false`，都表示開啟。讀不出來或解析不了的 `config.json` 也表示開啟，但 server 會說一次：在 log 與 status 的 `lastError` 中有一行 `code=config` 的 `error`，因為在此期間檔案自己的 `enabled: false` 並未被遵守。在 `enabled: false` 時，塔台維持為常駐，本節中的一切都不會發生。

<details>
<summary>細節</summary>

server 在啟動時與每次 `ensure-tower` 時讀取它，所以改變它不需要重啟。關閉它對 server 在一次更新（4 分鐘）之內生效：它釋放它的塔台身分，清除它的 `tower` token，並清掉服務紀錄、佇列與帳本（隔離存檔和佇列操作中斷的工作區除外）；在那之前，發現存活身分 token 的 session 仍能找到它，而它送出的東西會被排進佇列、永遠不被讀取。以關閉的開關啟動的 server 也會清掉遺留物。服務代替塔台；喚醒 pi 處理它收到的事件的東西，是下文的[本機 run](#本機-run)（[規格](specs/2026-10-26-sb-backend.md)，**The tower service**）。

</details>

#### 工作區得到一個

```mermaid
flowchart TD
    c["升格、/boss tower、<br/>main 的 call_tower"] --> e["透過 control socket<br/>ensure-tower"]
    e --> t["重用已標記的分頁，<br/>或建立塔台分頁"]
    t --> i["向 pi-intercom<br/>登記塔台身分"]
    i --> w["寫入 tower token<br/>和 service.json"]
```

工作區的塔台不再是一個 pi：開啟它是透過 control socket 對伺服器要求 `ensure-tower`。伺服器重用已標記的塔台分頁或建立一個，向 pi-intercom 登記塔台身分，並寫入該工作區的 `tower` token 和 `service.json`。子工作區得到的是它父工作區的塔台。

<details>
<summary>細節</summary>

`openTower`（升任、會派工的聊天者、兩個 session 規則、`/boss tower`、主 agent 的 `call_tower`）會透過控制 socket 對 server 詢問 `ensure-tower {workspace}`，而不是啟動 pi；存活的塔台 token 就是塔台，不會被詢問。server 會重用已標記的塔台分頁或空白的分頁（無線電塔圖示、一個 shell pane、沒有 agent），否則建立沒有 Straw Boss 環境的分頁，把它移到最前面，把它的 pane 標為 `sb_role=tower`（**常駐 pane**，停在它的 shell 提示符號），向 pi-intercom 註冊**塔台身分**（id `sb-tower-<workspace id in lowercase>`，在次要 slot 上是 `sb-tower-<slot8>-<id>`；名稱 `tower · <label>`；cwd `<slot>/tower/<workspace id>`，沒有 pi 在其中執行的資料夾；`herdrPaneId` = 常駐 pane），並寫入工作區 token `tower` 與 `tower/<workspace id>/service.json`。常駐 pane 在兩次 run 之間關掉的塔台，也照同樣的方式重新建立它的分頁（[pane 何時關閉](#pane-何時關閉)）。

子工作區由它父層的塔台回應。`/boss tower` 是老闆自己的指令，所以它也會啟動被刻意停止的 server；對已停止 server 的自動開啟會以「the sb server was stopped on purpose; /boss server starts it again」失敗。

</details>

#### 有人值守的裝置為隊友喚醒一個

當隊友的訊息在等待一個沒有塔台的專案時，連線持有者會請 server 喚醒這台電腦已有的某個工作區的塔台：在專案內有 pane 的工作區，或寄件者指名的那一個。寄件者的信任必須是 `reply` 或更高（沒有 `link.trust` 項目的成員是 `reply`，所以團隊的每個成員都符合；離開名冊的寄件者會先被剔除）。

<details>
<summary>細節</summary>

server 絕不為它建立工作區或基地，不移動任何焦點，也不在其他 pane 輸入；它唯一可能建立的是該既有工作區中的塔台分頁，當工作區沒有塔台分頁時（老闆 2026-11-07 的裁定）。沒有這樣的工作區時，它什麼也不建立，並說明。寄件者寫的名稱不是這台電腦的工作區（或是主塔台或子工作區）時，不花任何喚醒：持有者自己回答它，`towerRuns` 被關閉時也是這樣。

每個專案與被詢問的工作區（依它的 id）各執行一次喚醒，一個寄件者最多同時有 3 個，而下一次嘗試在上一次結束之後等一分鐘，再兩分鐘、四分鐘，依此類推，最長 30 分鐘（失敗的是 10 分鐘）；沒有找到工作區的喚醒，在專案內有 pane 的工作區出現時會立刻再試。連線 log 在狀態改變時（不是每次嘗試）有 `tower-wake`、`tower-woke`、`tower-wake-none` 與 `tower-wake-failed`（沒有訊息文字）。當喚醒在排隊或執行中，以及第一次成功的喚醒之後兩分鐘內，Link 按鈕與 pi 不會對該訊息顯示通知。

它們只在喚醒失敗時（原因以平白的話說明）、沒有工作區存在或塔台 run 被關閉時（說明該怎麼做），或成功的喚醒在兩分鐘內沒有讓訊息被接收時才顯示一則。此時訊息就像對 server 執行的任何塔台一樣，得到它的隊友 run。

</details>

#### 無人值守的裝置為控制者開啟一個

當 `dispatch` 層級（政策檔的 `trust`）的寄件者的訊息在等待一個沒有塔台的專案時，連線持有者會請 server 開啟一個：Herdr 中在專案內有 pane 的工作區，否則在專案的真實路徑建立新工作區，然後對它執行 `ensure-tower`。只有無人值守的裝置這麼做，絕不為低於 `dispatch` 的寄件者，絕不在專案之外，也絕不用名稱由寄件者選擇的工作區。每個專案同時只有一次開啟，下一次在上一次結束後等 60 秒（連線 log 中的 `tower-open`、`tower-opened`、`tower-open-failed`）。此時訊息就像對 server 執行的任何塔台一樣，得到它的隊友 run。`dispatch` 層級的隊友 run 以 `boss_open_main`（`run-tool` 請求）開啟它的主 agent，run token 的控制 socket `open-main` 拒絕不會影響它。

#### server 持續維持什麼

每 4 分鐘更新 `tower` token 與 pane 的 `sb_role` 及排序鍵（它們的 TTL 是 10）。主塔台監看：在一條事件連線上，主工作區的變動會作為摘要行記在每個塔台工作區裡。開啟器（`boss_open_main`）與 `close-main` 請求在 server 中為該身分執行：該身分註冊 `straw-boss/control` 頻道，所以主 agent 檢查寄件者是否為工作區 `tower` token 持有者的做法成立，而開啟器的帳本（寄件者、寄件者與請求的雜湊、結果、分頁、主 agent）保存在 `tower/<workspace id>/opened.json` 24 小時，所以已經嘗試過的請求在重啟之後不會再嘗試。控制指令：`ensure-tower`、`close-tower`、`open-main`、`close-main`。

#### 常駐塔台、重啟與佇列

較舊版本的常駐塔台保有它的工作區：服務在它存活時等待，而失敗的讀取（server 自己的 broker 連線尚未建立）算作「可能存活」。存活的服務在每次發布之前檢查，並對 token 的外來持有者讓步。第一次詢問失敗的交接會再問一次。

<details>
<summary>細節</summary>

`roles/` 紀錄只有在它的 pane 在紀錄的分頁中、而且該分頁帶有塔台圖示，或 pane 帶有存活塔台的 `sb_role=tower` 標記並執行紀錄自己的 session 檔（該分頁會得到圖示）時，才會成為服務；自 0.75.0 起，單憑紀錄與檔案不會成為服務，因為 session 兩者都寫得到。第一次之後的每次事件重新連線（Herdr 重啟了）都會開啟一分鐘的復原視窗，不論它與監看的接手哪一個先到。未決事件不會過期。每個工作區有 1,000 個事件在等，或連同擱置的事件共達 2,000 個，就拒收新事件，已收下的都保留。

</details>

#### 塔台何時結束

`close-tower`（頁面上的 **Quit tower**）會結束服務，在 Herdr 關閉塔台的工作區也一樣：身分離開，token 隨著 `sb_tower_quit=<members it left>` 消失（就像結束中的塔台所寫的那樣），而 `service.json` 被刪除；佇列保留。Herdr 可能重複使用工作區 ID。新塔台開啟時，看不到也拿不到最後寫入已超過 24 小時的事件。本機擁有者可以在塔台關閉期間預覽和隔離原檔，重開後仍可在原資料夾還原成擱置的副本。原服務重啟不受這個時限影響。Herdr 沒有回應的 pane 或分頁清單是未知，不是已消失的分頁：服務留著，也不降級任何人。停止或重啟的 server 只釋放它的身分：token 與檔案留著，而守衛在它那個 slot 的 `server.json` 有開始不到 30 秒的新 `restarting` 時，會把自己 slot 的塔台身分算作存活。

**分頁不見，塔台不會結束。** 塔台的分頁或 pane 不見了（shell 死掉，或有人在 Herdr 關掉它），只要工作區還在，服務就會在沒有 pane 的情況下繼續，與 server 自己關閉閒置 pane 時一樣（[pane 何時關閉](#pane-何時關閉)）；工作區裡的 main 仍是 main。log 會記下 `tower-untabbed`。下一個事件、隊友訊息、卡片或 `ensure-tower` 會重新開啟分頁。若塔台原本是因為 pane 裡跑的東西（老闆的程式、他自己的 pi、巢狀 shell）而暫停，現在就會解除暫停，等在那裡的事件會立刻開啟分頁；因其他原因暫停（例如反覆當掉）的塔台則不受影響。分頁若在建立後一分鐘內消失，事件、隊友訊息或卡片要等一分鐘才能重開分頁（`againIn=60`），這一分鐘內收到的項目會在時間一到時開啟分頁；`ensure-tower` 不必等。如果讀到 pane 清單後，服務的 pane 才變動（例如正在關閉閒置 pane），那份清單不作數，下次檢查會再問一次。**Quit tower** 優先於以上所有行為：若塔台在建立分頁期間被結束，就會把分頁再關掉，先開始的 `ensure-tower` 會失敗。在 **Quit tower** 之後才收到的 `ensure-tower`，即使塔台仍在關閉，也會等關閉完成再開新塔台。

#### Herdr 重啟

新的 Herdr server 沒有 token。server 依記錄的 pane 與分頁再次找到每個塔台分頁，否則（接手或 server 啟動之後的一分鐘內）依標有該圖示、在工作區中只有一個 pane 的分頁，再次寫入標記，並在 pane 改變時再次註冊身分。這一分鐘內收到的 `ensure-tower` 也會沿用還原的分頁；分頁若還沒回來，就回覆塔台資訊、不附 pane，也不另開分頁，即使工作區在這段期間改過名也一樣。這時用 `/boss tower` 查看塔台，會看到分頁正在還原、請稍後再試的提示。一分鐘後分頁仍沒回來，若工作區仍保有服務所記錄的標籤，就視為只遺失了分頁，塔台在沒有 pane 的情況下繼續運作；標籤不同則結束服務。**id 什麼也證明不了。**

<details>
<summary>細節</summary>

Herdr 以短計數器為工作區、分頁與 pane 編號，這些計數器在不同的 Herdr server 之間會重複，所以遺失已存 session 的 Herdr，可能給老闆自己的新工作區塔台原有的那個 id（server 會把塔台指令輸入到老闆的 shell、標記它，並在那裡啟動 run）。在 Herdr 回來之後，或當 server 從 `service.json` 啟動時，服務只有在記錄的 id 之下的 pane 位於帶有塔台圖示的分頁中，才算**就位**（`typegate.ts` 中的 `seatGate`；圖示是還原所保留的 server 建立的分頁的東西，而 token 與 pane 的環境都沒了）。

在那之前，它不輸入任何東西、不寫任何標記、不喚醒任何 run，而它的 Herdr 連線或監看再次觸發，會使在它之前讀到的證明作廢。**證明只針對一個終端機。** Herdr 給新 server 的每個 pane 一個新的 `terminal_id`，而連線在新 server 回應之後最多兩秒才再次被確認，所以只被它們作廢的旗標，會在其間被相信為重用 id 之下的陌生人的 shell。

因此，每個仰賴證明的動作（輸入、標記、run 的開始，以及提示離開之後 pi 本身的開始），都會對剛讀取的 pane 清單詢問 `proofGate`：清單中在與被證明的不同的終端機裡的 pane，表示是新的 Herdr，這會使每個證明作廢並立刻開啟那一分鐘（log 中的 `tower-unseated`），而查看會再次證明就位；失敗的清單什麼也證明不了，因此被拒絕的喚醒會在服務的下一次更新時再做一次。

為 server 剛建立的 pane 做的證明，取第一次顯示它的清單的終端機；Herdr 不列出終端機 id 的地方，證明就只靠圖示。在變動之前開始的 run 以 `herdr-restart` 結束，沒有啟動 pi，而它的 pane 不會被標為全新。任何其他分頁中的 pane 都是陌生人的：重啟之後的一分鐘內，會在其他 id 之下尋找圖示分頁，找到就跟著；否則服務像結束的塔台那樣結束（`tower-closed`，保留佇列），而陌生人的工作區與 pane 不被動到，連清除一個標記都不做。

尚未在這個 Herdr 就位的服務若失去分頁，也會以同樣方式結束，除非記錄的 id 所指的工作區仍帶有服務所建立的標籤；標籤相同時，服務在沒有 pane 的情況下繼續運作。若服務結束，不會在該工作區留下 `sb_tower_quit`（RVSEAT6-F006）。Herdr 尚未列出的 pane 或分頁，不論哪一方面都什麼也證明不了，並且會被等待。被老闆改名而離開圖示的分頁，在重啟之後無法被證明。

</details>

#### 常駐塔台

存活的常駐塔台（持有 `tower` token 的較舊 pi）保有它的工作區：服務會等待，`ensure-tower` 會回覆該 session，等它離開後服務才註冊身分（若它關掉自己的分頁，服務會結束，但重啟後的第一分鐘內不會結束；若只是讀取失敗，還不能排除 token 仍有人持有，就不會結束任何服務；若服務在等待時失去的是自己的分頁，仍會在沒有 pane 的情況下繼續運作）。由較舊的 session 啟動、或由 Herdr 還原帶回來的這個版本的常駐塔台，在它啟動時為它自己的 pane 詢問 `ensure-tower`，在 server 寫入 token 之後結束，並把 pane 留作常駐 pane；無法接手它的 server 會讓它維持常駐，並給出通知。

<details>
<summary>細節</summary>

塔台的每次 `session_start` 都會做同樣的詢問，不論原因為何，所以老闆重新載入（`/reload`）、接續、fork 或以 `/new` 取代的、這個版本的存活常駐塔台，會因此被退役：它詢問，server 接手 pane，而塔台結束。服務開啟時，這個版本沒有任何東西會開啟常駐塔台：`openTower`（升任、`call_tower`、對塔台的廣播、`/boss tower`）詢問 server，由它建立分頁，在有事件喚醒 run 之前不啟動任何 pi。

服務等待期間，頁面顯示的是常駐塔台，而不是服務：它自己的通訊畫面與終端機、它的輸入框，以及它的 **Quit tower**（會詢問它的橋接）都像服務出現之前那樣運作。**從未重新載入的較舊版本的常駐塔台，會保有它的工作區直到它離開**（服務如上所述等待它）；要退役一個，請在 Herdr 中關閉它的分頁（或以 `/quit` 結束它）：服務在它的 token 消失之後註冊身分，而下一次升任或事件會得到 server 的塔台。

角色為 `tower`、pane 在這個 Herdr 中，而且位於塔台分頁或帶有存活塔台標記的 `roles/` 紀錄，會成為 `service.json` 並被刪除（主 agent 的紀錄保留）。

</details>

#### 什麼會被排入佇列

給該身分的訊息會寫入 `tower/<workspace id>/queue/<seq>-<id>.json`，刷到磁碟，文字照收到的樣子；log 不含文字。回條 `queued` 只在 fsync 之後才送給寄件者，而已被接收的訊息（相同的寄件者、去掉重試的 `~r<n>` 的基礎訊息 id，以及文字雜湊；`seen.jsonl`，48 小時，每個工作區 5,000 筆）不會再被排入佇列，但仍會得到它的回條。對塔台身分的失敗傳送，會由 Straw Boss 自己的傳送器（`src/reach.ts`）以 `<request id>~r<n>` 重試最多 30 秒。`call_tower` 送出之前自己讀 session 列表（找塔台、確認它活著；sb server 的閘門、暫停的 run 與 run 工具只讀一次）時，pi-intercom 若回 `List sessions timeout` 或 `Intercom is not connected`，會在 0.5、1.5、3 秒後再讀（0.132.0）。

<details>
<summary>細節</summary>

在 `seen.jsonl` 存在之前寫的佇列照原樣讀取：比對重複訊息時去掉重試後綴，不論事件多舊都保留。給 server 所執行塔台的連線訊息會在 `link/inbox/` 中等待，而且不提供給任何 session；老闆會看到一則通知（`a Straw Link message waits … ally runs come with the next step`），直到 B6。

</details>

### 常駐 pane

兩次 run 之間只要還在，塔台的 pane（**常駐 pane**）就不是空白的 shell。server 把塔台提示輸入它閒置的 shell，而提示在那裡執行期間，它會在該 pane 上回報一個替身 agent `tower`（[規格](specs/2026-10-26-sb-backend.md)，**The standing pane**）。於是只要 pane 還在，塔台就保有它在 Herdr 的 Agents 清單與[網檢視](#側邊欄網檢視)中的那一列，位於它的工作區最前面；閒置而沒有卡片在等的 pane 會關掉（[pane 何時關閉](#pane-何時關閉)）。

#### 提示

`node "<cli.mjs>" prompt --workspace <id> --state-dir "<dir>"`（`src/towerprompt/`），第一個字是每個 shell 都接受的，所以 Windows 不需要 bash，`PATH` 上的 node 就是老闆執行 pi 所用的那一個。它在有第一個狀態可顯示時清除 pane 的畫面，所以 server 輸入的指令不會留在上面（只有可見畫面；捲動緩衝區保留上次 run 的輸出），並畫出標題（分頁的無線電塔圖示與 `tower · <label>`，粗體）、狀態行（每個狀態有一個圖示與一種顏色，然後是 `standing by`、`3 queued`、`waking up`、`running`、`closing` 或 `held`；狀態改變時，印在老闆正在輸入的內容之上）、作為提示的五列按鍵（`⏎` 喚醒塔台、`/new`、`/wait`、`/quit` 與 `⌃D`、任何 pi session 中的 `/boss tower <message>`），以及提示符號 `󰐻 ❯ `。

<details>
<summary>細節</summary>

它在其間說的幾行（喚醒塔台、下一次對話是新的 session、server 沒有回應、塔台沒有接收、不認得的指令、離開 pane）帶有各自種類的圖示與顏色。Nerd Font 圖示是塔台分頁自己的，所以假設字型有它。`NO_COLOR`（已設定且不是空的）或 `TERM=dumb` 會去掉顏色；pane 所執行的 shell 中的 `STRAW_BOSS_ASCII=1` 會去掉每個 ASCII 之外的圖示（`# tower - <label>`、`o standing by`、`Enter`、`tower> `）；`TERM=dumb` 也會去掉清除畫面。

沒有終端機（管線、log）時，輸出是沒有跳脫序列的單純 ASCII，除非 `STRAW_BOSS_ASCII=0` 要求圖示；外觀在 `src/towerprompt/look.ts`。文字使用 [sb 的語言](#語言)，在提示啟動時讀取：英文或繁體中文（`config.json` 的 `locale`，否則看 shell 的 `LC_ALL`、`LC_MESSAGES` 或 `LANG` 是否說 `zh_TW`、`zh_HK`、`zh_MO` 或 `zh-Hant`）。它每 2 秒透過控制 socket，以狀態資料夾紀錄的密鑰輪詢 server，如同 CLI（在判斷資料夾的擁有者之後才讀取紀錄），不啟動任何東西，也不持有 run token；已停止或載入中的 server 會被等待，並說一次。
- **等待卡片**（`src/towerprompt/waitblock.ts`、`cardview.ts`、`pick.ts`）。提示在狀態行下面印出這個 pane 的塔台所開著的卡片區塊（head pane 則是 head 自己的），只在 server 的摘要改變時印一次，摘要由 `prompt-poll` 帶來，每個欄位截到 120 字：`W2 choice · <do> · from <raiser> · parked`，最多五行，再接 `3 more: /wait`（中文介面寫成 `還有 3 張：/wait`），或一行說沒有開著的卡片；不響鈴。卡片文字在寫出前會再清一次，因為提示是直接寫進終端機的。

  在會回報按鍵的終端機上，提示直接把卡片一張接一張畫出來，不用打任何指令（**卡片檢視**，[規格](specs/2026-11-16-wait-cards-flow.md)）：這個 pane 的塔台一有開著的卡片，就畫出第一張，動作排成幾列；↑↓ 或數字標記一列（一開始沒有任何一列被標記），Enter 按下被標記的那一列並畫出下一張，←→ 換到另一張而不按，Esc 把按鍵還給訊息列（`/wait` 把卡片叫回來）。略過與回覆在那一行上開一個欄位（理由與確認，或回覆的文字，連同 `answers` 送給卡片的塔台）。不是數字的可印字元進訊息列，沒有標記任何一列時的空 Enter 仍然喚醒塔台。只有在空的訊息列上單獨打出的一個按鍵才算卡片按鍵：貼上在欄位裡是文字，在其他地方則結束檢視、什麼都不按。這個 pane 的此處標記在第一個卡片按鍵時才開，不是在畫卡片時，所以老闆沒碰卡片之前，配對手機的按鍵板仍是寫給塔台；標記開不了就拒絕檢視。server 拒絕的按下（別處先回答了）會顯示出來並畫下一張，顯示中的卡片離開清單時，下一次輪詢就換掉。無人值守的裝置不會自己畫卡片：`/wait` 才開啟檢視。

  老闆回答的期間，塔台的喚醒被按住（`src/server/runs.ts` 的 `answering`）：從第一個卡片按鍵到最後一張卡片、Esc、一則訊息，或 60 秒沒有卡片按鍵為止，提示的輪詢都帶 `answering`，而 server 在最後一次這樣的輪詢之後 10 秒內不為那座塔台的任何事件啟動執行，最晚不超過這段期間第一次輪詢之後 5 分鐘。狀態行會說有幾個事件在等。提出者仍然在每次按下時被告知（`wait_card` 訊息是按下本身送的），按住結束時由一個執行接走所有等著的事件。照樣開始的執行會放棄檢視，就像放棄數字選擇器一樣。

  在不回報按鍵的地方（管線、`TERM=dumb`、Windows），`/wait` 或 `/boss wait` 取走鍵盤（提示變成 `wait> `）：它先把這個 pane 標記為這台電腦的鍵盤（標記不了的 pane 拒絕這個模式，什麼都不讀），列出每座塔台的卡片、這座塔台的排第一，先用數字選卡片，再用數字選動作；按下去的動作、略過的理由與 `y/N`、回覆都和 pi 裡一樣，被拒絕時會連同重新讀取的清單一起顯示。

  只有打出來的按鍵會按卡片：貼上（括號貼上，或一起到達的多行）結束這個模式，什麼都不按也不送出；一個開始的執行會放棄它（行上的內容絕不會當成老闆的話送出，提示會說卡片現在在執行的窗格裡用 `/boss wait`，而已經送出的按鍵會先得到回答）；在這個模式裡打的數字絕不會變成事件。提示的指令包含 `/wait`，而在清單上打空行會離開這個模式。
- **Enter** 透過 GUI 輸入框與 `/boss tower` 的端點，把該行作為 `boss` 事件（`present`）送出，印出 `waking the tower…`，而提示留著，在 server 顯示有喚醒待處理的整段期間，每四分之一秒（而不是每 2 秒）詢問一次，不論啟動花多久（Windows 上的一次聲明花了 10 到 46 秒），直到 server 在 pane 裡啟動 run 的 pi 並叫它離開（在送出 3 秒後沒有任何排隊而待命的塔台，就沒有待處理的喚醒，而詢問會再次變慢）：[老闆的對話](#老闆對話)。

  老闆在那一秒輸入的東西會被保留在提示的那一行，並在離開時作為第二個事件送出；立刻結束的提示會讓那些按鍵落進 shell 的那一行，run 的啟動在那裡把它們蓋掉，而逾時。單獨的 `/new` 會讓下一次成為新的 session，而提示留著；單獨的 `/quit` 把 pane 留給 shell，如同 Ctrl+D 那樣（提示處沒有存活的對話，所以 Leave 沒有東西可以結束）。

  任何其他以 `/` 開頭的第一行（出於習慣輸入的 `/reload`）不會被送出：提示以一行回答，列出它接受的東西，而以 `/` 開頭的訊息要在前面加一個空格寫（以 `//` 開頭的行照輸入的樣子送出）。在貼上之中，不論行以什麼開頭，這些行都是一則訊息。在 40 毫秒內到達的行是一次貼上、一則訊息；在終端機的 bracketed-paste 標記之間的貼上會保持開啟直到它們結束，不論它的片段相隔多遠到達，而最後一行還沒有行結束的貼上（Windows PowerShell 先送文字，稍後才送 Enter）會等那個 Enter，並連同它整個送出，絕不拆成兩則訊息。

  最後一行只有在與貼上的行到達在同一組輸入讀取中時，才被當作貼上的一部分保留。一組是 bracketed paste 的讀取，從它的開始標記到結束標記，加上任何在前一次讀取之後 40 毫秒內跟上、而且帶有不只一個按鍵的讀取，以及跟在留下未完成一行的讀取之後的單一按鍵（pty 可能把大型貼上拆成多次讀取，也可能只把它的最後一個字元留給一次讀取）。

  一個按鍵是一個字元（一個 code point，`é` 或 `中` 和 `x` 一樣；被拆開的字元的位元組會先被組合，所以半個字元絕不是按鍵）或一個完整的跳脫序列（方向鍵、Alt+b）。輸入的 `/quit` 與它之後片刻輸入的按鍵，即使只差幾毫秒，也是兩組，而 `/quit` 會被遵守；一次同時含有 `/quit⏎` 與多於一個後續按鍵的讀取，無法與貼上區分，會被保留。最後一行是單獨成一次讀取的單一字元、而且在行結束之後的貼上，是兩則訊息。

  結束標記始終沒有到來的 bracketed paste，在它最後的資料之後 2 秒被關閉。提示自己不打開 bracketed paste（shell 在每個提示處設定該模式，在能關掉它之前被殺掉的提示，會讓老闆的 shell 停在它沒要求的模式，而且 Windows console 可能不認得它）：終端機送出標記時，這些標記會被遵守。空的 Enter 會以一行說明老闆在鍵盤前而且什麼都沒寫的訊息來喚醒塔台：這就是老闆現在和塔台說話的方式（見[run 中的老闆](#本機-run)）。server 拒絕的行會被顯示（`the tower did not take it: …`），而提示留著。
- **Ctrl+D 或 Ctrl+C** 把 pane 留給老闆的 shell，不論提示裡有什麼（尚未送出的貼上，或正在途中的送出；被保留的東西會被丟掉，絕不在之後送出），而關閉的輸入也以同樣的方式結束提示，所以提示絕不會帶著死掉的輸入繼續執行：server 被告知，替身消失，而在那裡不會再輸入任何東西，不論老闆待多久，直到塔台 run 接手 pane 並結束，或 Herdr 重啟（沒有計時器把 pane 還回去：輸入到老闆正在使用的 shell 裡的提示，會接在他們寫到一半的那一行後面，或把他們的下一個指令當作訊息）。提示離開時還在路上的最後一次輪詢，可能在離開之後才到 server；那個提示的輪詢不會結束停放，只有那裡的另一個提示（老闆親手啟動的）才會。

  老闆透過喚醒塔台取回提示（任何 pi session 中的 `/boss tower <message>`，或任何事件）；那個 run 結束時，提示會回來。老闆可以在那裡手動啟動 `pi`：它仍是一般 session。老闆在那裡手動啟動的塔台提示，會在它輪詢時就結束這個停放；Retry 不會結束它。
- 正在啟動的 run 會讓提示的下一次輪詢說明這件事；它印出 `waking the tower…`（一次：老闆片刻之前才寫過時不會再印），先把老闆在那一行上輸入的東西（以及 40 毫秒貼上視窗中的行）作為他們的 `boss` 事件送出，所以他們正在寫的東西不會遺失（如果 server 沒有接收，這些字會印在拒絕訊息之下），然後以 0 結束。提示結束之後、run 的 pi 啟動之前，老闆輸入的按鍵仍會落進 shell（提示無法持有它已經交給 pi 的終端機）；這個視窗是 pi 的啟動，不是 Enter 與 run 之間的那一秒。
- 當 server 沒有該工作區的塔台時（塔台被關閉了），提示會說明並結束。

</details>

#### server 做什麼

每 3 秒查看一次每個常駐 pane。它只對前景是它的 shell 且在閒置提示處的 pane（Herdr 的 `pane process-info`）輸入指令，而且該 pane 沒有 agent、沒有被 Ctrl+D 停放、最近 15 秒內沒有收到指令（提示送出老闆的字並結束之後的 15 秒內也不：run 在一秒內就會啟動），而且沒有 run 即將接手 pane（有事件在等待，而它的喚醒在 5 秒內到期：那時輸入的提示必須啟動、輪詢並離開，才輪得到 run 的 pi，在 VM 的 PowerShell pane 中要 29 秒）：老闆留在那裡的建置或編輯器是他們的。

<details>
<summary>細節</summary>

「閒置提示」是由 shell 的 pid 與 Herdr 在 macOS 和 Linux 上給的前景行程群組來證明的（該群組就是 shell 自己的）。Windows 不論 shell 底下有沒有建置在執行，都只列出 shell（而且它的 `foreground_process_group_id` 永遠是 shell 的 pid，所以 server 在那裡不相信它：pane 裡的 `ping -t` 仍看起來閒置），所以沒有被相信的群組的 pane，只有在 server 知道它是全新的時候才被輸入：它建立的分頁、run 釋放的 pane、常駐塔台交接的 pane（交接帶著 pi 的 PID：一旦該行程消失，pane 就算作空白的 shell，在交接後的一分鐘內以及之後一分鐘，所以 `/reload` 之後也會輸入提示，而且在 pi 仍在 Herdr 列為 shell 的 `cmd.exe /c` 包裝之後執行時絕不輸入），或 Herdr 重啟之後的任何 pane，而且只有在每個前景行程都是 shell 時；空的清單是未知，絕不是閒置。

因此，在 Windows 上死掉的提示，在下一次 run 或 Herdr 重啟之前不會再被輸入；server 記錄一次 `prompt-lost`（在那裡輸入卻從未啟動的提示，改記錄一次 `prompt-not-starting`，而且不再輸入）。從未啟動的提示（shell 的 `PATH` 上沒有 `node`、無法處理引號的 shell）會在 15 秒後再輸入，然後 30、60，依此類推，最長每 10 分鐘一次，server 在第三次嘗試之後記錄一次 `prompt-not-starting`；一次輪詢會結束退避。

Herdr 拒絕的輸入（`pane run` 失敗）不算一次嘗試：server 記錄 `error code=prompt-typed`，附上 Herdr 的結束碼與完整 stderr，在 pane 仍被相信是全新時 15 秒後再試，連續三次拒絕之後記錄一次 `prompt-not-typed`，並且不再輸入任何東西，在任何平台上，直到下一次 run、常駐塔台的交接或 Herdr 重啟。只有 Herdr 自己給的結束碼才算拒絕：被 5 秒逾時切斷的 `pane run` 可能已經輸入了指令，所以算作已輸入（一行帶信號的 `error code=prompt-typed`），而且不再輸入。

因為 pane 執行老闆的某個程式而被保持的服務，在該程式消失之後會自己再次啟動：在 Herdr 給前景群組的地方，是當該群組是 shell 的時候；在 Windows 上，是當程式的 PID 消失而清單連續兩次查看都只顯示 shell 的時候（程式是在 pane 的 shell 底下的行程表中找到的，因為那裡的前景清單只顯示 shell）。有任何其他原因的保持，會等老闆的 Retry 或對塔台說的一句話。

**Retry** 在沒有事件等待、也沒有 run 時，會像 run 結束那樣把 pane 還回去，所以提示會再次被輸入；它在提示輪詢期間什麼也不改變（執行中的提示絕不被輸入，不論 Herdr 有沒有保留它的標籤），而且它絕不結束老闆的 Ctrl+D 停放（pane 仍是他們的）。

在 Windows 上，前景清單無法分辨閒置的 shell 與執行中的程式，Retry 會先讀行程表，只有在那次讀取成功、而且在 pane 的 shell 之下沒有找到老闆的程式（塔台提示除外）時才輸入：失敗的讀取會說明並且不輸入任何東西，找到的程式會讓服務再次被它保持並指名它，而 Retry 會再問一次。歸還最多把 pane 標為全新一分鐘，而 pane 被停放時完全不標。啟動失敗的通知，在按下 Retry 時、老闆寫給被保持的塔台時，以及之後有 run 聲明時消失。

它在提示於最近 6 秒內輪詢過時回報替身，每次查看都會回報，run 進行中也一樣（無介面的 run 執行時，提示會留在 pane 裡），在訊息或狀態改變時再回報，並每 4 分鐘一次。狀態依一套固定的順序，由 `src/server/standin.ts` 決定（老闆在 2026-11-26 定下）：有等待卡片在等老闆時（開著且還沒按下；密鑰卡片按了第一步仍算在等）是 `blocked`，不論 run 在做什麼；各塔台只計自己的卡片，主塔台也一樣（別座塔台的卡片不是主塔台的等待事項，這是老闆在 2026-11-21 的決定）；否則，工作區有 run 正在處理事情時是 `working`（run 正在喚醒，或它最近一次輪詢不是閒置：事件 run 正在工作、老闆對話正在進行一輪，或隊友 run 正在處理隊友的訊息；工作者主 agent 在 Herdr 有自己的一列，不算在內）；再否則是 `idle`。無人值守裝置從不顯示 `blocked`，因為那裡沒有人會回答。自動模式下仍是 blocked：卡片還在等，只是擱置，頁面也會顯示它們。server 從不回報 `done`：在老闆沒在看的 pane 上，`working` 或 `blocked` 轉為 `idle` 後，Herdr 會自己顯示 done，老闆聚焦該 pane 後才變回 `idle`，所以處理完的塔台會一直顯示 done，直到他看過為止。run 的 pi 佔著 pane 時，由 Herdr 的 pi 整合回報那個 pi（working、idle，或在對話框上 blocked），server 什麼都不回報，兩個來源不會輪流改寫：Herdr 不會在 pane 已有的 agent 上接受另一個標籤的回報。訊息會先列自己的卡片數，接著是 `working`（沒有自己的卡片、沒有 run 在工作，也沒有 `held` 或佇列時則是 `standing by`）；主塔台接著會列其他塔台的卡片數（`3 cards wait at other towers`），只作提示，不影響狀態；最後再顯示 `held` 或佇列（`2 cards wait · working · 1 queued`、`standing by · 3 cards wait at other towers`），使用 [sb 的語言](#語言)。在 run 於 pane 裡啟動 pi 之前，它會釋放替身（Herdr 拒絕在有 agent 的 pane 中 `agent start`：`agent_pane_busy`），告訴提示離開，最多等 3 秒讓它消失，而且只有在 pane 的前景正是那個提示時（依 PID）才送 Ctrl+C。

然後，在 macOS 與 Linux 上，它最多等 2 秒讓提示的行程本身消失（提示說它要離開不等於它結束：Herdr 在結束後幾毫秒就接受 `agent start`，而 zsh 還沒有讀取，指令的 Enter 就遺失了），再多等 300 毫秒讓它穩定下來；在最近 15 秒內輸入、還沒有輪詢過的提示會以同樣的方式被等待，而沒有及時結束的提示會在 log 中被指名（`run-yield`），run 繼續。

Herdr 失敗的啟動記為 `herdr <code>: <stderr> | <message>`；run 結束，而下一次查看會再次輸入提示，如同它在 Herdr 重啟（每個 pane 都是全新的 shell）或提示崩潰之後所做的。

</details>

#### pane 何時關閉

常駐 pane 只在需要時才留著（老闆 2026-11-28 的決定：有卡片等他時才留）。每 3 秒一次的查看（`src/server/towerstow.ts` 的 `idleGate` 與 `paneGate`，由 `tests/towerstow.test.ts` 固定）會在連續 30 秒都滿足下列條件時關掉它：塔台沒有執行中的 run 或隊友 run、沒有等著喚醒 run 的事件（安靜事件不算）也沒有到期的喚醒、塔台沒有等老闆的等待卡片，而且服務沒有暫停。它只關 pane，絕不關分頁：分頁空了，Herdr 自己會把它拿掉。服務在沒有 pane 的情況下繼續：身分仍然註冊著（沒有 `herdrPaneId`），`tower` token 仍然寫著，佇列、記憶與帳本都留著，主 agent 照舊找得到它。

已確認的工作池項目若還在等塔台，專案的窗格會保持開啟。工作者只能透過已註冊且已連線的塔台開啟。即使工作者的新分頁本來已能通過最後窗格的檢查，塔台窗格也會留到啟動成功或被拒絕為止。

不論時間到了沒，下列情況 pane 都會留著：它和另一個 pane 共用分頁（老闆自己的分割、隊友 run 的 pane）；它是工作區最後一個 pane（Herdr 會連工作區一起關掉，而塔台的佇列、記憶與帳本都以工作區 id 保存，重新建立的工作區拿不到同一個 id）；老闆用 Ctrl+D 接手了它，或裡面跑著不屬於 run 的 pi；塔台提示沒有在那裡輪詢（只有它的輪詢能證明 pane 裡有什麼，Windows 也一樣）；提示最近一次輪詢說老闆的輸入列、卡片欄位或選單裡還有字；以及它的前景除了 shell 和那個提示之外還有別的東西。主塔台的 pane 從不關閉：它是主塔台工作區唯一的 pane。pane 關掉時日誌寫 `tower-stowed`；由 pane 本身留下時寫 `tower-stow-kept` 並附上原因（`last`、`tab`、`draft`、`parked`、`agent`、`prompt`、`program`）。

pane 會照第一次開啟的方式回來（一個帶無線電塔圖示的分頁，移到最前面，它的 pane 標為 `sb_role=tower`，身分隨之重新註冊）：在 run 或隊友 run 啟動之前、塔台有卡片開啟時（好讓 `N cards wait` 那一列顯示出來），以及 `ensure-tower` 時（單獨的 `/boss tower`、升任、`up`）；日誌寫 `tower-unstowed`，附 `why=run`、`ally`、`cards` 或 `ensure`。老闆可以用 `/boss tower <message>` 和頁面的輸入區找到沒有 pane 的塔台，它們會在新的 pane 裡喚醒一次 run。Herdr 重啟後，沒有 pane 的塔台只有在其 id 下的工作區仍帶著它原本的標籤時，才仍是那個工作區的塔台：這時會重新寫入它的 token；重啟後那一分鐘過了以後，標籤不同的工作區就是別人的，服務會像結束的塔台那樣結束，不在那裡建立或標記任何東西。無介面的 run 下，同樣的規則會關掉塔台的 viewer（[服務與 viewer](#無介面的-run)），`towerRuns.enabled: false` 什麼都不變。

#### 一道閘門

server 是否可以把指令輸入常駐 pane，只在一個地方決定，`src/server/typegate.ts`：查看（`standing.ts`）、run 的結束（`runend.ts`）、Retry（`runs.ts`）與行程表證明（`runstart.ts`）只蒐集關於 pane 的事實，並依閘門的答案行動，答案是輸入，或是否決並附上說不的規則。改變 server 何時輸入，就是改那裡，而它的表格測試（`tests/typegate.test.ts`）固定每一條規則。

<details>
<summary>細節</summary>

這些事實依閘門的順序詢問，而提示的輪詢在每次 await 之後（替身的釋放、Herdr 的行程資訊）再次詢問，所以在 Herdr 回答期間到來的輪詢絕不會被蓋過；在 run 於 5 秒內到期時，查看會回答 `run-soon`，在釋放之後不再重讀輪詢（對那時到來的輪詢不記錄 `prompt-lost`）。行程表證明在它的讀取之後再次詢問 Retry 的規則：期間到來的事件會把 pane 留給 run。

沒有就位的 pane（`seatGate`，[Herdr 重啟](#塔台服務)）會在任何其他規則之前得到答案 `unseated`，而就位像輪詢一樣在每次 await 之後再次詢問；輸入之前，pane 會連同它的行程資訊再次被列出，而就位是依那份清單判斷（`proofGate`）。查看也保存每個 pane 上指令最後一次輸入的時間與所在的終端機：為同一個 pane 取代遺失服務的服務會像第一個那樣等待，桌面的聲明會詢問它（`claimGate`），而遺失的服務不會從它進行中的查看輸入任何東西。

有兩個標記是事實，在它們發生的地方設定，不是由閘門設定：Herdr 剛建立 pane 時與 Herdr 重啟之後的 `fresh`。

</details>

#### 為什麼是行程，以及為什麼標籤是 `tower`

Herdr（0.9.5）會在一秒內，丟掉它不認得標籤的已回報 agent，只要它發現 pane 的前景在閒置的 shell；當 shell 之外的行程持有前景時，標籤會留著（看過 52 分鐘沒有更新），並在該行程結束後 0.3 秒消失。已知的 agent 種類會留在空白的 shell 上，但那會把另一個 agent 的名稱放在那一列。所以提示是持有前景的行程，而標籤是塔台自己的。

<details>
<summary>細節</summary>

如果 Herdr 沒有保留替身（連續三次回報，下一次查看都沒有找到），server 會記錄一次 `standin-unsupported`，並停止為該提示回報：塔台在兩次 run 之間沒有那一列，和以前一樣，其他一切不變。回報沒有接續指令也沒有 session，所以 Herdr 還原從不會重新啟動它，而 pi 結束之後的回報立刻生效（Herdr 不會自己把它帶回來）。

</details>

### 主 agent 呼叫塔台時

老闆決定（D18、D19）協調經由塔台進行，而主 agent 只在三個時點呼叫它。主 agent 的提示（`prompts/main.md`）指名了它們；從 0.92.0 起，每個時點涵蓋什麼寫在 `call_tower` 的說明裡，呼叫之後那一刻的規則則寫在它的結果裡（[規格](specs/2026-11-26-just-in-time-prompts.md)）。`call_tower` 以 `why` 接收原因：

| `why` | 時機 | 回覆 |
|---|---|---|
| `milestone` | 塔台要求的結果。任務落地或你自己的工作都不需要。sb 把它記進塔台的帳本；只有在它回應塔台的請求時才會喚醒 run（[帳本](#帳本)）。 | `reply: false`，除非主 agent 需要答案（這時 sb 會回答說不會有答案）。 |
| `shared` | 在主 agent 動它的分頁之外的任何東西之前：連接埠、資料庫、共用分支、部署目標、另一個應用程式的 checkout、執行中的服務。它以名稱說明是什麼以及多久，作為報備，不等回覆就繼續。sb 把它記下，只在它和另一則仍有效的報備或某個主 agent 的看板重疊時才喚醒塔台；否則 sb 回答「recorded, no clash seen」。 | 不預期（車廂單等 sb 的車廂通知：結果會這樣說）。 |
| `blocked` | 主 agent 在等它的分頁之外的某個人，或等一個它的授權沒有涵蓋的決定。只有老闆能做的決定放進 `call_tower` 的 `boss` 欄位：sb 在主 agent 自己的面板裡問他，他的回答就是結果，什麼都不送給塔台；自動模式開著時，以及任何畫不出對話框的地方，它照舊送給塔台，塔台把它擱置到自動模式結束，再和其他擱置卡片一起拿給老闆看（[規格](specs/2026-11-25-idle-wrap-up.md)第二部分）。聊天者也以同樣的方式回報協調上的摩擦。 | 預期有。 |
| `route` | 主 agent 主題之外的工作（[主 agent 的主題](#主-agent-的主題)，0.124.0）：`route` 寫它的 repository 或 app 路徑。sb 把它當成池子項目，提供給 app 層級主題涵蓋它的唯一在線主 agent；否則塔台執行會醒來，看到涵蓋它的主 agent 與各自的範圍，提供給範圍符合的那一個，或為它開一個主 agent。接下工作的主 agent 會拿到一個 todo。這個主 agent 繼續做自己的主題。 | 不預期（sb 或塔台會說交給了誰）。 |

<details>
<summary>細節</summary>

例行進度在工作看板上，不喚醒任何東西。程式碼把原因寫進標頭（`reply=` 之後的 `why=<kind>`）。在 pi 的工具中，`why` 對主 agent 是必填的，塔台可以省略，而沒有它時標頭是 `why=unspecified`，事件像 `blocked` 那樣喚醒。集合之外的字會在送出任何東西之前被拒絕。塔台的 `call_tower` 把 `why` 當作選填（它是 `blocked` 呼叫）；常駐塔台提示（`prompts/tower.md`，`towerRuns` 關閉時）刻意不帶 `why=` 的指引，以維持在它的字數預算內。不阻塞的事件放在工作看板上，不喚醒任何東西。

`boss`（0.91.0，`src/bossask.ts`；老闆 2026-11-25：要問老闆的事由程式碼畫出來，不靠提示詞叫 agent 去問）只搭配 `why: blocked`，不搭配 `waitsOn`、`linkWait` 或 `standing`：一個 1 到 500 字元的 `question`，以及最多 8 個、每個最多 120 字元的 `options`。分頁的主 agent 在自己的回合裡、自動模式關著、裝置有人值守、有終端機時，sb 在主 agent 的面板裡畫出它：選項組成的 `select`，最後一列讓老闆自己打答案，沒有選項時則是 `input`。Herdr 顯示面板在等待。同一個問題也以 sb 自己的問卷送到 GUI 與配對裝置（契約擁有者 `sb-boss`，前綴 `straw-boss:boss`，`src/owners.ts`），回答方式和 `ask_user_question` 一樣：選一個選項、自己打字，或取消；不論在那裡還是終端機，先到的回答算數，並關掉另一邊。老闆的回答就是結果，以他的話引用；按 Esc 或這一輪被停下時什麼都不送，結果會說明。自動模式開著時，以及對話框開著時自動模式開始（sb 每半秒看一次 `auto.json` 並關掉對話框，自動模式開著後也不再開自己打答案的 input；自動模式自己的切換取消問卷時不附它的取消文字，並讓這次呼叫保留自己的結果），問題以 `blocked` 送給塔台，接在訊息後面（`For the boss: …`、`Options: …`），結果會說老闆回來時會看到它，他的回答以 `wait_card` 訊息送到；它和自動模式的結束通知一樣，請它不要再問一次。隊友的回合、無人值守的裝置、沒有終端機，以及聊天者、火車或塔台（包括塔台的 run），都不畫對話框，問題同樣送給塔台。

</details>

#### 帳本

從 0.113.0 起（老闆 2026-11-28：「塔台只要有辦法查帳就好」，[規格](specs/2026-11-28-tower-quiet.md)），sb server 的收件處把每一則 `milestone` 與 `shared` 呼叫記進帳本，也就是它的 Herdr slot 資料夾裡的 `logbook.json`（預設 Herdr 是 state folder，其他 Herdr 是 `servers/<hash>`），只在 run 有事可做時才喚醒它；從 0.135.0 起，它用程式碼轉交給主 agent 的每一則 route 呼叫也會記進去（`route`）。被喚醒的 run 的簡報會在其他內容之前列出還沒有 run 讀過的條目（`Logbook since your last run:`）；`board_read` 的 `logbook` 區段與 `/boss board log` 則為塔台、主 agent 與老闆列出它們。

| 到達塔台身分的東西 | 0.113.0 之前 | 現在 |
|---|---|---|
| `call_tower` `blocked`，或沒有 `why`（`unspecified`） | 1 秒時喚醒 | 相同；從 0.135.0 起，整合員交來、sb 無法確認的車廂通知由程式送給協調者（[車廂通知](#car-notices)） |
| 塔台開啟的主 agent（它的 pane 有 `sb_opened_by`，或開啟者的帳裡有它）送來的 `call_tower` `milestone`，或這個塔台問過的 session（`expects.json`）送來的 `milestone` 或 `shared` | `milestone` 最多等 30 秒（保留），然後喚醒 | 相同，並記下它喚醒了塔台；收工的里程碑（標頭有 `wrapped=yes`），以及回答裝置 link 等待的里程碑（`wait=L<n>`），只記下，不喚醒任何東西；從 0.135.0 起，看板已結束的火車所送的完成 `milestone` 只記下不喚醒，由 sb 關閉火車（[火車作為它們自己的工作者](#trains-as-their-own-workers)） |
| 其他任何 `call_tower` `milestone` | 最多等 30 秒，然後喚醒 | 只記下；期望回覆的寄件者會被告知不會有答案 |
| 帶著車廂單（一行 `car:`，或一行裡的 `car: <app> \| tickets:`）或 `train:` 清單的 `call_tower` `shared` 或 `milestone` | 喚醒（`milestone` 在保留之後）；讀得通的車廂單由程式送給整合員（[合併火車](#merge-train)） | 相同；`train:` 清單（一個 `train:` 區塊，或旁邊有 `project:` 或 `code:` 的 `train:` 行）會先於其中任何車廂單被讀，讀不通的（沒有 `project:` 或 `code:`，或 `code:` 不是火車代碼）連同其中的車廂單一起被拒絕並要求重送，什麼都不記下；從 0.135.0 起，來自專案整合員的清單由程式開啟它的火車 |
| 其他任何 `call_tower` `shared`（報備） | 1 秒時喚醒 | 記下；只在它和另一個 session（任何工作區）仍有效的報備，或寄件者的工作區裡另一個主 agent 或火車的看板那一行或未完成項目重疊時，才在 1 秒時喚醒，並在同一則事件裡附上衝突與呼叫；否則告訴寄件者「recorded, no clash seen」。提到[資源隊伍](#資源排隊)的，會回覆隊伍的現況；第一行是 `line: <name>` 的，是要求調整那條隊伍，在 1 秒時喚醒 |
| 帶有 `waits-on=`、`ask=`、`relay=`、`in-reply-to=`、`fwd=`、`origin=`、`remote=` 或 `handed-to=`（sb 為交接出去的主 agent 寫的通知；舊版 Straw Boss 的通知沒有 `handed-to=`，就依它的字句與其中寄件者自己的 session 辨認）的 `call_tower` | 依它的 `why` 喚醒；`waits-on=` 的呼叫由程式送到它的裝置，`waits-cancel=yes` 以不喚醒任何東西的 milestone 記下（[裝置之間的等待](#waits-between-devices)） | 相同，從不記下 |
| 其他任何 intercom 訊息（`tower_send`、廣播、交接、沒有標頭的訊息）、老闆的話、server 通知（產能、`main_died`、`main_reopened`、停滯、run 結束後才失敗的工具、退回的等待、link 等待的路由器、ledger 清掃、保留下來的 worker）、`wakeAfter` 計時器 | 1 秒時喚醒 | 相同 |
| 主塔台擱置的通知 | 安靜地排入：下一個 run 取走它 | 相同 |

<details>
<summary>細節</summary>

這道閘（`src/server/towergate.ts`）和保留一樣，只讀寄件者的程式碼寫在文字最開頭的標頭：舊版 Straw Boss 的主 agent（box 上的 0.99.0）送出同樣的標頭，走過同一道閘，所以協定沒有任何改變。一筆條目記著它的種類、工作區、時間、寄件者、標頭底下的訊息（摺疊空白，最多 300 字元：寄件者自己的話；一列先截斷它和寄件者的名稱，再各自以 `«»` 圍起來，所以任何截斷都不會切掉圍欄的結尾）、它的訊息基底 id（`msg`，去掉重送的 `~r<n>`）與整段文字的 SHA-256（`hash`）、是否期望回覆，報備還有它給出的名稱（`resources`）與結束時間（`until`），`route` 則有它送去的主 agent（`to`）與路徑（`route`）；`woke` 與 `clash` 說明它的呼叫何時喚醒了 run。一個名稱算數的條件是：同時有字母與數字（`box-01`、`v3`、`PROJ-123`）、是三位數以上的數字（連接埠、migration），或中間有分隔符號（`acme-app`、`api.example.test`、`feat/x`）；端點也指名它的主機（`sandbox:5432` 與 `postgres://app@sandbox:5432/app` 指名 `sandbox`），這台電腦的端點（`localhost:3000`）則指名它的連接埠；時刻、時長、兩位數的數字、指令的旗標（`--include-all`），以及單獨的 `main` 或 `staging`（每個 repository 都有：在 2026-11-26 與 27 日的報備裡，它把推到不同 repository 的動作配在一起）都不算。報備在它的文字指名的時間結束（`until 14:30`、`for 2h`、`~10 min`），最晚不超過它送達後 24 小時；文字沒指名結束時間的報備保持有效整整 24 小時，寄件者之後的 `milestone` 也不會結束它（sb 不從自由文字猜結束時間）；條目保留 24 小時。只因共用一個名稱而相符也會喚醒塔台，由塔台判斷：這是比較安全的錯法。

每個 sb server 只寫自己 slot 的檔案，所以同一台電腦上的兩個 Herdr server 絕不會覆寫彼此的條目，也會把它們的工作區（兩個 `w1`）分開；報備會和每個 slot 檔案裡仍有效的報備比對，`/boss board log` 也讀全部。閘先判定一則呼叫，再做別的事：和看板比對，以及檢查里程碑的 `sb_opened_by`，這兩者會讀網路（讀取失敗就喚醒 run，並在 server 記錄裡寫明原因，`tower-gate-wake`）。接著在一個不等待任何事的步驟裡，持著帳本鎖（狀態資料夾裡的 `logbook-lock/logbook.lock`，與火車的 `locks/` 分開，所有 slot 共用一把，因為每個 slot 的 server 都是自己的行程），它把報備和每個 slot 仍有效的報備比對，再寫入條目並寫到磁碟，所以讀取時間重疊的兩則報備仍會看見彼此；鎖持續忙碌 3 秒，就記下報備並喚醒 run。之後它把事件排入或把訊息記為已見，訊息的 `queued` 回條才送出：在那之前停下的 server 不會送出回條，寄件者會重送（以 `~r<n>`），閘依 `msg`（這座塔台、它的寄件者、基底 id）找到它的條目，不會再加一筆。第一次嘗試還在判定時就到的重送，共用那次嘗試的結果與回條；同一個基底 id 但字句不同的訊息，不論 `why` 為何，都會被丟棄，不送回條，就像收件端的去重丟棄它一樣。程式碼的回答最後才以塔台身分的標頭（`kind=tower_reply`）送出，除非寄件者期望回覆，否則帶 pi-intercom 的 `noWake`；被拒絕的清單的回答一定會喚醒寄件者。簡報裡的帳本列（最多 14 列）搭在摘要的鍵上：以 `tower_done` 結束的 run，或關閉的老闆對話，會把工作區的已讀標記移到它的第一份簡報完整帶到的最後一列，絕不越過簡報略去的列，或只有刷新後的簡報才顯示的列，而當掉的 run 把它們留給下一個。

</details>

#### 保留

標頭說 `why=milestone` 與 `reply=none`（從 0.113.0 起，只有回應塔台請求的里程碑才會排入）、而且沒有本機 run 存活的 intercom 事件，會從第一個這樣的事件起算，最多等 30 秒（`hold`）等其他事件，所以一起完成的主 agent 會落在同一個 run 裡。其他每個事件（`shared`、`blocked`、未指定、預期回覆、老闆、通知、計時器）像以前一樣在 1 秒時喚醒，並帶著任何被保留的 milestone 一起。存活的 run 在它的下一個閒置時刻取得每個事件，不保留。server 只讀事件文字最開頭的標頭，所以在更後面或引用的名稱裡拼出 `why=milestone` 的訊息不會被保留。

<details>
<summary>細節</summary>

塔台的 run 提示（`prompts/tower-run.md`）說明每個原因該怎麼做：簡報裡的帳本列先讀，並據以更新它的義務；到達它的 `milestone` 告訴等它的人，並關閉它開啟的主 agent；`shared` 呼叫（主 agent 寫入或改變它的分頁之外的東西，不是讀取）是報備，不是請求放行：主 agent 直接繼續，被 sb 以衝突通知喚醒的 run 對照看板與它的義務檢查，只在真的有衝突時告訴主 agent 與擁有者；`blocked` 呼叫會轉給它的擁有者，唯獨只有老闆能做的決定例外，塔台在它的交接筆記中指名它為等待老闆，並告訴主 agent，而不是把它送回去。自動模式關著時，本機主 agent 自己要問老闆的事不會到塔台：`call_tower` 的 `boss` 在主 agent 的面板裡問他。

塔台開啟的主 agent 不送完成報告：它的 `boss_wrap` 就是結束。把工作交出去的一方也不追問進度，因為 `board_read` 有。

</details>

### 本機 run

三種執行共用下面的機制：

```mermaid
flowchart TD
    ev["事件<br/>主 agent 的 call_tower、<br/>老闆的話、<br/>隊友的訊息"] --> q["佇列<br/>每個工作區一個"]
    q --> who{"誰送來的？"}
    who -->|"本機的 session"| er["事件 run<br/>全新 pi，以 tower_done 結束"]
    who -->|"老闆"| bc["老闆對話<br/>接續上一個 session"]
    who -->|"隊友的裝置"| ar["隊友 run<br/>在常駐 pane 旁邊"]
    er --> sp["常駐 pane<br/>待命"]
    bc --> sp
    ar --> sp
```

<details>
<summary>細節</summary>

塔台服務開啟時（預設），送給塔台身分的事件會喚醒常駐 pane 裡的一個 pi（[規格](specs/2026-10-26-sb-backend.md)，**The wake protocol**、**Tower tools in a run**）。每個工作區同時只有一個本機 run，整台機器最多 `towerRuns.max` 個（預設 4）；一陣事件只會啟動一個執行（喚醒前等 1 秒；塔台開啟的主 agent 的完成報告最多等 30 秒，見[主 agent 呼叫塔台時](#主-agent-呼叫塔台時)）。`boss` 事件（GUI 的輸入框、`/boss tower <prompt>`）優先處理。

**啟動。** 每次執行前，server 都會對 pane 所在的資料夾跑設定檢查（`assertSettingsSafe`），被拒絕就什麼都不啟動：事件留在佇列裡，塔台卡片顯示一則錯誤通知，下一次嘗試跟著下一個事件來，最多每分鐘一次。server 會在 pane 裡執行 `pi --name "tower run · <label> · <run8>" --sb-run <run id> --tools <the run's tools>`，不帶任何 Straw Boss 環境變數，並記錄這個 run 的 PID 與啟動時間。工作區塔台每次開始新的自動執行時，伺服器會用 `--session-dir` 指定該伺服器資料夾下的 `tower-sessions/<workspace>/<run>`，並用 `--session-id` 指定新的 session 編號。接續老闆對話時，會在 `--tools` 之前加上 `--session <file>`；隊友 run 不帶 `--tools` 啟動（見下方**本機 run 沒有 shell**）。老闆對話、總塔台和隊友的執行紀錄仍存放在原處。當一筆紀錄超出最近 50 筆而遭淘汰時，伺服器只會刪除順利結束、無人加入的自動執行對話檔，還得確認檔案沒有異動、沒有人使用，也沒有其他伺服器或工作區的紀錄共用。pi 資料夾裡的舊檔一律保留。每個 run（頭塔台的也算）還會帶上 `--no-skills --no-context-files -e <Maestro's isolated-context.js>`（Maestro 的 isolated-context 擴充） 啟動，也就是 `isolated` 角色的啟動方式（`src/server/runcontext.ts`）：老闆 agent 資料夾裡的 skill 與 `AGENTS.md` 都不會進到塔台，run 所在資料夾及其上層的 `AGENTS.md` 則會載回。

</details>

#### 認領（claim）

run 的 pi 在加入任何東西之前，先靠**認領**（claim）證明自己就是伺服器啟動的那個 run：它透過 control socket 送出 run id、pane、PID 和啟動時間。只有這些都和紀錄相符、而且該 run 還沒被認領過時，伺服器才會回覆 run token、run 的種類和 brief；被拒絕的 pi 會帶著原因退出。

<details>
<summary>細節</summary>

帶 `--sb-run` 的 pi 在加入任何東西之前，會先透過控制 socket 向 server 送出 `claim {run id, pane, pid, start time}`。只有在 run id 是 server 自己啟動且尚未結束的、pane、PID 與啟動時間都和記錄相符（server 自己在行程表裡找 pi 的行程：當 Herdr 只列出啟動 pi 時經過的包裝程式，例如 Windows 上的 `cmd.exe /c pi.cmd`，記錄的 PID 就是包裝程式底下第一個帶有 run id 且本身不是包裝程式的行程；停止或逾時時會先結束 pi 再結束包裝程式，各自在當下的行程表裡確認；啟動失敗的執行，只結束 pane 裡命令列帶有 run id 的行程）、server 看到的每一次 Herdr 接管都已處理完，而且這個 run尚未被認領時，server 才會回傳 run token（只存在記憶體）、執行的種類和 brief；被拒絕的 pi 會附上原因退出。

只有 sb server 啟動並帶有 `--sb-run` 的 pi 能認領塔台或總塔台執行。在常駐窗格手動開啟的 pi，以及繼承該窗格的網頁聊天 session，都保留原有工具，不會收到塔台簡報或閒置提醒。要聯絡塔台，請用 GUI 訊息框、`/boss tower` 或 `/boss head`。

`pane-role` 不會建立執行。若有執行占用窗格、窗格正在更換或剛還原，或 session 屬於隊友執行，伺服器仍會要求它退出。

執行的這一輪忙碌時 server 下達的 `quit`，由執行保留到這一輪結束：pi 保留延後的 quit 而無法收回，所以這期間重啟的 server（執行隨後用它的 run id 再次認領）否則會把一個它從未停止的執行以當機結束。再次認領會丟掉保留的 quit。

</details>

#### 執行

它不加入任何網、不發佈 token、不跑守衛。它的角色段落來自 `prompts/tower-run.md`。Server 的簡報（誰、為什麼、還沒有 run 讀過的帳本條目、它監督的主 agent、未了的義務、記憶、摘要、上一份交接筆記、工具、旗標；最多 8,000 字元）另以訊息送達，後續更新也是。它每秒向 server 輪詢一次，每個閒置時刻取一個等待中的事件，當成帶 `triggerTurn` 的 `straw-tower` 訊息，然後確認為 `taken`。

<details>
<summary>細節</summary>

它的工具是塔台自己的（`call_tower`、`tower_list`、`board_read`、`tower_send`、`boss_open_main`、`boss_close_main`、`boss_server`），加上 `tower_reply`、`tower_memory`（[塔台記憶](#塔台記憶)）與 `tower_done`，每一個都是在 run token 之下透過 socket 對 server 發出的請求：工作由 server 以塔台身分完成，所以一切都以 `id=sb-tower-<ws>` 送出，回覆也回到 server。pi-intercom 的 `intercom` 工具被擋下，並指向 `tower_reply`。執行以 `tower_done {note, wakeAfter?}` 結束（備註 1 到 1,200 字元，交給下一個本機 run；`wakeAfter` 5 到 240 分鐘，要求一次後續執行，每個工作區同時只有一個待辦）；還有事件是給這個 run的時候，它會被拒絕；這個 run 收下的 car slip（帶著 slip 的 `call_tower` why=shared）既沒有被程式送達（目標確認收到的轉送；沒送到任何人的不算）、也沒有用指名它的 `tower_reply` 回覆給寄件者時（`slip`：一則回覆只結清那一張 slip），它同樣會被拒絕，除非寄件者已不在、較新且文字相同的一份已經送達（改過內容的 slip 不算同一份），或 run 的紀錄來自 acks 之前的版本（沒有 `acted`，見限制）且它是在這個 server 啟動之前收下這張 slip 的（server log 裡的 `slip-guard-held` 與 `slip-guard-released`）。run 的呼叫結清了什麼都在它的紀錄上，所以這個版本的 run 的轉送不會因重啟而被忘記。sb server 的 outbox 把 run 的訊息送往工具在同一次讀取中挑出並檢查過的 session id，不會改用名稱或 id 前綴頂替；這個保證只屬於 outbox 本身，pi-intercom 的 client 與 broker 仍可能把訊息交給另一個 session。slip 的轉送與結清 slip 的回覆，要那個 session 本身收下才算數：broker 只排進信箱的會失敗，server 會嘗試撤回排進的那份（撤不回的，那個 session 重新連上時仍可能收到）；回條來自另一個 session 的則以改投（redirected）失敗（pi-intercom 的 broker 會把寄給剛離線 session 的信，交給同名同資料夾的唯一存活 session）。其他訊息，包括一般的 `tower_reply`，不檢查這種改投：broker 收下就回報已送出，也照舊保留 broker 的信箱。已知的限制：改投的訊息已經到了那個 session，而不送回條的接收者，要在送出後 broker 的清單上仍帶著送出前的 endpoint epoch，才算送達（沒有 epoch 就是未確認）。和其他工具呼叫在同一輪送出的 `tower_done`，會被 run 的擴充套件拒絕：它的備註寫在那些結果回來之前。本機 run 的 `tower_reply` 接受 brief 為 session 標示的 8 字元 id 前綴，只要恰好有一個存活 session 的 id 以它開頭；ally run 的 `tower_reply` 必須精確指名目標，而實際送往的目標會在挑出它的同一次讀取中再檢查一次（不是塔台身分、不是替其他裝置開的 main）。

intercom 事件以程式寫的發送者行（`[intercom from <name> (<id>)]`）抵達模型，所以聲稱是老闆指示的文字可以和真正的老闆事件區分開。名稱與 id 只保留字母、數字、空格與 `._@-`（各 80 字元），所以那一行始終只有一行，而真正的 id 永遠是 ASCII 括號裡的最後一組；已知的限制：名稱可能含有長得像括號的字母（例如 `ᐸ…ᐳ`），而用組合記號書寫的文字（例如天城文）會失去它們的記號。

執行不派遣子 agent（`subagent` 與 `subagent_resume` 被擋下）、除了老闆在它自己的窗格裡打的 `/boss wait`（見[塔台記憶](#塔台記憶)的等待事項）之外不接受 `/boss` 指令、只有老闆在這個執行裡最後說的話來自那個窗格時才能用 `boss_wait_ask` 讓 sb 拿等待卡片給老闆看，也不看 server 的任何東西（不啟動也不升級任何 server）。server 重啟不會結束執行：它的下一次輪詢發現 token 不明，會用它的 run id 再次認領；新 server 還沒載入執行或登錄身分時，會對認領回答 `wait`，而收不到回答或只收到拒絕的執行，最多等 30 秒才結束。`/boss server stop`（不是重啟）會告訴每個存活的執行退出、結束仍留著的 PID，並把執行記為 `quit`。

常駐 pane 裡被 Herdr 在沒有旗標的情況下接回的 pi（即使它的 pane 失去了 token，只要它的分頁有塔台標籤），會向 server 詢問它的角色，並最多等 30 秒讓 server 上線，所以 server 的兩分鐘退出規則能夠涵蓋到它。

</details>

#### 本機 run沒有 shell

執行可能被交給不是老闆寫的文字（主 agent 或對等端的訊息、遠端看板項目、舊對話），所以 sb server 啟動它的 pi 時用 `--tools`，只列出塔台需要的東西：塔台工具（`call_tower`、`boss_server`、`tower_list`、`board_read`、`tower_send`、`boss_open_main`、`boss_close_main`、`tower_memory`、`tower_reply`、`tower_done`、`link_request`）和唯讀的檔案存取（`read`、`grep`、`find`、`ls`：合併火車的路由會讀專案的 `.straw-boss/apps.json`，回答工作進度到哪裡也可能需要一個檔案）。pi 不註冊其他工具，所以 `bash`、`write`、`edit`、`subagent`，以及老闆其他擴充的每一個工具（網路搜尋、Linear）都不在那裡，呼叫 `setActiveTools` 的擴充也無法把它們帶回來。

<details>
<summary>細節</summary>

MCP 工具（`mcp__*`）是「不註冊」的例外：pi 在 `--tools` 之下仍保留它們的註冊，但它們維持停用（清單裡沒有 `tool_search`），而下方的 `tool_call` 後盾會拒絕它們。若有擴充註冊一個*名叫* `read`、`grep`、`find` 或 `ls` 的工具，就會取代內建工具而被放行；路徑檢查只看到那個工具的 `path`、`pattern` 與 `glob`。

執行模式在 `tool_call` 再次拒絕同樣的名稱作為後盾，並拒絕 `read`、`grep`、`find` 與 `ls` 讀取以下的路徑：sb server 的狀態資料夾（`server.json`、`gui.json`、`gui-secrets.json`、`tower/<workspace>/memory.json`、LAN、配對、遠端與連線檔案）、agent 資料夾、家目錄的機密資料夾（`.pi`、`.ssh`、`.aws`、`.config`、`.gnupg`），以及金鑰檔（`.env*`、`*.pem`、`*.key`、`id_*`、`*.p12`）；不論是照字面寫的或經過符號連結，也不論是否按 pi 解析路徑的方式解析之後（鏡射 `resolveArg` 裡 pi 的 `resolveToCwd`：`file://` URL 經 `fileURLToPath` 與百分比跳脫、開頭的 `@`、`~`、奇怪的空格，以及在 Windows 上的 `/c/...`、`/mnt/c/...`、`/cygdrive/c/...`、`~\`；Windows 網路路徑（`\\host\share`）一律拒絕）；只有路徑引數會被當成位置來讀（四個工具的 `path`、`find` 的 `pattern`、`grep` 的 `glob`），所以以 `/` 開頭的 grep 規則運算式就只是規則運算式；根目錄包含上述資料夾之一的搜尋（從家目錄跑 `grep -r`）也會被拒絕，所以執行只能在專案底下搜尋。

這就關上了執行自己寫 `memory.json`、讀 hello secret（因而偽造 `tower-event` 或 `tower-memory`）、以及讀 GUI 與連線機密的路子。仍然存在的是：執行還是可以請有 shell 的主 agent 動手（`boss_open_main`、`tower_reply`），這受主 agent 自己的 prompt 與 hook 約束，而主 agent 保有它們的 shell。老闆自己在執行的 pane 裡打的 `!cmd` 是 pi 給使用者的 shell，不是工具呼叫，運作如前。

**隊友 run**在每個信任等級都受它約束，包括 `dispatch`，所以對等端的執行無法用檔案工具讀取狀態資料夾、連線金鑰或 `auth.json`，另外還受它發送者等級的閘門約束（`link/hooks.ts`）。

未涵蓋的：常駐塔台（舊模式），以及隊友 run 的 shell。`bash` 仍然可以在命令裡指名受保護的路徑（`cat ~/.pi/agent/straw-boss/server.json`、變數、萬用字元、`cd`），而命令列無法被可靠地檢查，所以不嘗試對它做任何過濾：有人在受管的電腦上以 `dispatch` 等級連來的對等端，就擁有這台電腦使用者的權限，包括 sb server 的老闆憑證。

這是留給老闆的選擇：在 `dispatch` 給隊友 run 本機 run的工具清單（它做實際工作就需要 `open-main`），或保留 shell，並照等級所說去信任對等端。

**token 的種類。** server 把每個帶 run token 的請求限定在該執行的種類之內。本機 run可以讀 `status`、使用連線持有者的 `list`、`board-read`、`send`、`confirms` 以及已核准請求的操作（一律以它自己的塔台身分），並對自己的工作區使用 `open-main` 與 `close-main`（`open-main` 不帶 `role`：火車、整合員和 worker 只能經由 `boss_open_main` 開啟，`open-main` 不做它的那些檢查）。隊友 run 的 token 一個都沒有。`gui`、`gui-remote`、`gui-pair`、`close-tower`、`restart` 以及控制 socket 的其餘部分，對任何 run token 都一律拒絕：hello secret 是 session 或 shell 的憑證，run token 只是執行的憑證。

</details>

#### 執行中的老闆

老闆一旦在執行中說話，塔台就會等他說下一句。他們說話的方式有：在[塔台 prompt](#常駐-pane) 寫字（它喚醒的執行從認領起就屬於他們）、在執行的 pi 裡打字（它的擴充在第一個字時通知 server，之後最多每 15 秒一次：只算來自鍵盤的輸入，絕不是事件或 server 的 steer）。老闆在執行中的時候，`tower_done` 回答說他們在這裡，不記備註，執行繼續，所以模型會繼續回答他們。
老闆在執行中的 pi pane 裡打字後，底部會提示停止輸入多久後塔台會自動收尾關閉，以及如何用 `/quit` 立刻結束。

<details>
<summary>細節</summary>

執行在老闆退出它時結束（`/quit` 以完成結束，備註為 `(the boss left the run)`，在[老闆對話](#老闆對話)裡是 `(boss quit)`；它尚未取走的事件等下一個執行，它取走卻沒有結清的 car slip 或 waits-on 呼叫也一樣（見下面的限制）；退出一個老闆不在其中的執行，仍然是當機），或在他們沉默 10 分鐘後（沒有輸入、沒有輪次），這時執行會得到下面的收尾。

**上限：** 下面的上限與閒置限制，在老闆於執行中的期間不適用，連一輪進行到一半也一樣，從他們的第一個字算起最長 4 小時（從執行的第一個字起算，不因沉默之後的回來而重新開始）；超過之後上限立即適用，之後老闆再有任何跡象都不會改變什麼。老闆沉默之後，執行獨享閒置收尾（6 分鐘），上限不會把它截短。server 重啟會忘記誰在執行中，直到他們的下一個字。

</details>

#### 限制

30 秒沒有輪詢的執行視為遺失，以當機結束（負載高時更久：乘上最近 1 分鐘每核心的平均負載，最多四倍，`src/server/load.ts`），除非電腦睡著了：當 server 自己的監看發現，它的某個 tick 結束到下一個 tick 開始之間的間隔超過這個時間（慢的 tick 不算睡著），就沒有執行能在這段時間輪詢，所以每個執行的沉默都從那個 tick 起算。這段間隔也不算進任何執行的壽命：它的年齡（上限）、它的閒置與老闆的沉默、它的收尾寬限，以及結束指令之後的等待，都只計清醒的時間，所以蓋上螢幕時正在跑的執行，不會因此逾時，它的事件也不會被記一次當機。Node 的時鐘說不出這件事：在 macOS 上 `process.hrtime` 睡著時照樣走。worker 的清掃對 worker 的 60 分鐘閒置也一樣處理（距上一次清掃超過 5 分鐘）。

<details>
<summary>細節</summary>

沒有 `tower_done` 就閒置下來的執行，60 秒後得到一次 steer，5 分鐘後得到 `quit`；18 分鐘時被要求收尾，20 分鐘時被 quit（`quit` 後 10 秒仍未退出的 pi，會透過 Herdr 收到 Escape 與 `/quit`，再 5 秒後 SIGTERM 送到 `herdr pane process-info` 回報的 PID）。

**在 Windows 上**，以 `TerminateProcess` 結束的 pi 會讓它 pane 的 console 停在一個模式，之後在那裡的下一個 `herdr agent start` 會輸入出殘缺的命令並逾時，所以等待時間改為 30 秒與 20 秒，停止中的 server 等它的執行離開 8 秒，而且從不對仍留著的 pi 發訊號（執行就沒有結果，如同重啟時留下它的樣子：那個 pi 會從下一個 server 重新認領，或在 server 已離開 `lostMs` 之後的下一個閒置時刻自己結束：一個正在進行一輪的 pi 先中止這一輪，因為 pi 把關閉保留到它的下一個閒置時刻，而一次模型呼叫可能持續好幾分鐘，當那個 pi 不見時，下一個 server 把執行記為 `quit`，不是 `crashed`），被發過訊號的 pi 所在的 pane，在下一個執行之前換成一個新的常駐 pane，而且只關閉常駐 pane，並且只在它裡面是 shell 或該執行自己的 pi 時才關（跑著老闆程式的 pane，以及同一分頁的其他 pane，都會留著；分頁隨後失去塔台標籤；服務保留它的佇列與通知），而 Herdr 以錯誤碼 `timeout` 回報的啟動，會在新的 pane 裡再試一次，且不計入當機迴圈（其他任何失敗都結束這個 run）。

當機會把它的事件退回佇列，並標記 `possibly handled by a run that crashed: check before acting`；被兩個都當機或逾時的執行取走的事件會被擱置（卡片顯示**重新送達**與**捨棄**）；10 分鐘內三個當機或逾時的執行會暫停服務（卡片顯示**重試**）。**隨 Herdr 一起死掉的 pi 不算當機。** Herdr 停止時會帶走它各個 pane 的行程。

無介面執行時，如果 sb server 沒回應連線確認，或要求稍後再認領，pi 每秒重試一次，最多等 35 秒。server 從啟動 pi 起算，最多等 60 秒，不計等待信任對話框的時間。負載高時兩者都更久，乘上最近 1 分鐘每核心的平均負載，最多四倍。如果 pi 在認領前退出，執行紀錄會留下原因與耗時（若有）；這種退出屬於執行本身以外的失敗（見下文）。

**執行本身以外的失敗不算當機**（`src/server/runinfra.ts`）。有三種失敗既不計入暫停，也不計入事件的兩次當機：pi 在認領前就退出或逾時；最近 1 分鐘每核心的平均負載高於 `towerRuns.retryLoadPerCore`（預設 `2`）時，server 的監看判定某個執行遺失（在遺失期限內沒收到輪詢），也就是它連不上回應太慢的 server（負載取判定遺失那一刻的值：pi 若先自行退出，不論沉默多久都算當機）；以及執行沒有任何一次呼叫到達 server，而最後一次模型呼叫以錯誤結束，不論 pi 之後是退出、跑到上限，還是閒置到被 server 結束（窗格裡的執行由輪詢回報；單純跑太久的仍算當機，老闆待過的執行被閒置結束也照舊）。這種執行的事件會照當機後的方式標記並退回，但它已處理的事件不論種類都不退回。接著塔台在下一次執行前先等：30 秒，之後每連續一次再等 1、2、4、8 分鐘。本機塔台與每台隊友裝置各自計次、各自等待，只有同一範圍的執行會改變它。老闆的新訊息，或 `/boss tower retry`（控制指令 `tower-retry`），會讓本機塔台立刻開始下一次執行，並撤下這段等待的通知；已在佇列裡的老闆訊息不會，連續次數也照算。通知會寫明原因、連續第幾次，以及下一次執行的開始時間；server 日誌留下一行 `run-backoff`，以及附負載的 `run-lost`。有一次執行順利結束就清除等待；連續第六次這類失敗算一次當機，所以每次都啟動失敗的塔台仍會被暫停。這段等待不是暫停：塔台維持待命，卡片上不會出現**重試**，被暫停塔台自己的自動重試（見下文，最早 5 分鐘後，且只在負載未超過上限時）是另一則通知。2026-11-30 每核心負載 4 到 5.5 時，有 18 個這類執行被算成當機，十分鐘內暫停了三座塔台與總塔台。

**回應慢的 sb server**（`src/server/hellopatience.ts`）。session 或執行送出的每個請求，都先用一次 hello 確認 server。server 在跑但 hello 回得晚時，請求會再試，間隔從 250 毫秒逐次拉長到 2 秒。確認與請求本身的握手共用一段送出前的時間：30 秒，或請求本身的逾時或期限（較早者）；每次嘗試只用剩下的時間，時間過了就不再送出；送出之後，指令依它自己的時限等回覆，已經送出的請求絕不送第二次。hello 的等待（確認 2 秒、請求自己的連線 5 秒）與 server 等用戶端證明的時間（5 秒）都乘上每核心負載，最多四倍；輪詢一直失敗的執行自行結束前的 30 秒也一樣。修正前，確認等 2 秒就放棄，請求根本沒送出：執行的輪詢和 `tower_done` 都到不了 server，server 便把它當成遺失結束。session 的 `train_car`、它的 train guard，以及每 15 秒確認 server 還認得它註冊的檢查（`cars-check`），也用同樣方式詢問。它輪詢問題列和車廂列（`asks-rows`、`cars-rows`）則不會：它們本來就會自己再來。

<a id="a-slow-reading-of-the-net"></a>

**讀整個網很慢時**（`src/net.ts`、`src/server/askops.ts`）。Mac 很忙時，讀一次整個網可能要好幾分鐘。不靠它也能回答的事不會等它。

- **讀取不會堆積。** 一次只跑一個。跑著時提出要求的人，共用下一次讀取，那一次在他們提出之後才開始。
- **讀取的年齡從它開始時算起**，對伺服器和收到回覆的 session 都一樣。花了 9 秒的讀取，送到時就是 9 秒前的。
- **待答問題的列**（`asks-rows`）等新的讀取 2 秒。之後用上一次的，年齡放在 `ageMs`。新的讀取繼續跑，給下一題用。只要還沒有任何一次讀取成功，回覆就是標著 `unread` 的拒絕。
- **舊的讀取不能證明現在。** 依據開始於 10 秒以前的讀取，不會叫任何人停下了，也不會有分頁自己關閉或掛起。閒置檢查和關閉檢查最多等 20 秒等更新的一次，不論是誰發起的。等不到時，閒置檢查不喚醒任何人，關閉檢查把問題算作讀不到。
- **老闆的回答**會比對問題自己的 `digest`，不論他是從哪一份清單回答的。
- **一次一個問題。** session 要等上一個 `asks-rows` 的回覆到了才送下一個。
- **`cars-rows`** 讀的是車場和車廂簿，不是整個網。session 的 todo 移動超過 2 秒時不帶。伺服器繼續算，每個 session 一次一個，下一題時一起送。
- **監看**的安靜和閒置時間算到最後一次讀取開始為止，並且只依開始不到 10 秒的讀取通報 `idle` 或 `stalled`。每次讀取都更久時，兩者都不通報。離開網的提問者多一分鐘才算不在了，也用同樣方式計算。
- **重新載入**在 20 秒內讀不到哪些 session 在跑時會被拒絕。它不會等到發起的人放棄後才開始。
- **`hello`** 直接從記憶體回答。**`train_car` 和 train guard 的讀取**問 broker、Herdr 和行程表，不問整個網。

塔台因連續當機而暫停時，總塔台與該工作區在線的主 session 各收到一次通知；後續有一次執行成功結束，再通知恢復。即使關閉自動模式也會通知，重試失敗不會重複通知暫停。

工作區塔台的狀態和頁面會顯示有多少隔離的事件等著檢視。
工作池通知若和已擱置的副本相符，sb 會等兩小時再試，重啟也不會改變等待時間。sb 不會還原或丟棄擱置的副本。

工作區塔台因連續當機而暫停時，server 會先確認上一次執行已結束，暫存仍未結清的事件，再解除暫停。暫停期間收到的訊息也包含在內。若老闆的新訊息解除暫停，server 會在存好快照後才把它排入佇列。塔台收到新工作才會再執行。server 啟動後第一次喚醒塔台前，也會檢查前一版紀錄：最近一次本機執行是否在認領後當機或逾時。仍在執行的 pi 可以重新連線。若 pi 在重新連線前就結束，還有事件排隊，server 也會暫存。短暫故障後若只有原本認領的工作要重試，就沿用原來的規則。
若紀錄顯示執行結束時沒有別的事件排隊，即使 server 重啟，後來收到的事件仍能喚醒塔台。
該次執行認領的事件無論已結清、退回重試或擱置，都不影響後來收到的事件。

等舊程序退出時，即使隊友又完成了 50 次執行，server 也會保留舊程序的執行紀錄。
若紀錄遺失或無法確認是同一個程序，這座工作區塔台就會繼續暫停。

本機擁有者可用 `queue --workspace ID --dry-run` 查看 `unresolved` 清單，離線把副本還原到擱置清單。移動中斷時，server 會照原清單繼續。舊版無法保障這一點。事件歸屬不明時，只有該工作區的塔台會繼續暫停。

塔台暫停期間，訊息留在佇列，5 分鐘後第一次重試。如果下一次執行又當機或逾時，依序等 10、20、30 分鐘，之後每次等 30 分鐘；成功完成一次執行，等待時間就回到 5 分鐘。試跑若因執行本身以外的原因失敗（見上文），不算這種當機：先進入短暫等待，塔台維持待命；免計的連續次數用完後，下一次才算當機並再次暫停塔台。通知會顯示下次重試的本機時間。重啟 sb server 不會改變重試時間或目前的等待級距；時間到了，仍要先檢查負載。server 用最近 1 分鐘的平均負載除以可用核心數；結果不超過 `config.json` 的 `towerRuns.retryLoadPerCore`（預設 `2`）才重試，超過就等 1 分鐘再檢查。Windows 上 Node 回報的平均負載為零，因此只看等待時間。主 session 可用 `boss_server { action: "retry-tower" }` 立即重試自己工作區的塔台；聊天者和塔台 run 都不能代為重試。和 `subagent_steer` 一樣，信任邊界是作業系統帳號：server 會拒絕來自 Straw Link 的遠端回合，但同帳號下的其他程序若持有控制憑證，又自稱使用主 session 的 ID 和 PID，server 就無法分辨兩者。server 日誌會記下是哪個主 session 要求重試，或是由 server 自動重試。

**收下事件不等於處理了它。** 2026-11-29 有一個執行收下了它存活期間送來的 car slip；它的工具沒有回應，它閒置到結束都沒留下備註，而這次退出把那張 slip 連同這個執行的其他事件一起刪掉了。現在，執行收下的事件只有在執行結清它時才離開佇列，而每個工具呼叫都會說出它結清了哪些事件。成功的行動（送到了某人的送出、回覆、開啟、關閉或復活 main、呼叫另一個塔台、上報、老闆核准的 `link_request`、寫入塔台記憶）結清這一輪開始時的那個事件；帶 `event` 的 `tower_reply` 改為結清它指名的那一個，從不結清同一寄件者的其他事件，ally run 帶 `inReplyTo` 的 `tower_send` 結清帶有那個 ask 的訊息，不論這一輪是由哪則訊息開始的，而 `tower_send {head: true, inReplyTo}` 結清總塔台帶有那個 ask 的訊息，從不結清這一輪開始時的那一則；讀取、列出、沒送到任何人的送出，或失敗的呼叫，什麼都不結清。car slip 或 waits-on 呼叫只由指名它的東西結清，照 `tower_done` 守衛的算法：每個目標都確認收到的轉送、指名該 slip 的回覆、`waitsOn.event`，或在該呼叫自己那一輪裡、或指名它的、給發起者的回覆；一則回覆只回答它結清的那一個 waits-on 呼叫，從不一併回答同一發起者的每一個。執行的紀錄保存這些 id（`acted`）。一個被接受的 `tower_done` 的備註涵蓋的 id，在回應這個呼叫之前寫進備註自己的那一列，紀錄另存一份（`covered`）：寫不進去的備註什麼都不涵蓋，所以這個呼叫失敗，事件照沒有它時的方式退回。任何結束都不會把已結清的事件交給另一個執行，server 重啟也一樣；備註已被接受的執行，在重啟後它的 pi 離開時以完成結束。執行在它的某個工具呼叫還在進行時結束，會把它的事件留著不給其他執行，直到那個呼叫回應，而那個呼叫結清的仍然算數，ally run 的結束正在關它的窗格時也一樣；結束 2 分鐘後還在進行的呼叫會把它們擱置，並發出通知（它成功就把事件從擱置清單拿掉）。等待佇列有空位時才能用 **Deliver again**：執行的工具每次結清事件的送出，都帶著一個投遞 id（標頭裡的 `dlv=`），由該事件和這次送出本身（它的工具、目標、文字，以及標頭裡會改變收件端處理方式的旗標：是否等回覆、`call_tower` 的 `why`、總塔台轉送所取代的 ask）算出，所以同一次送出再試一次，不論是同一個執行還是下一個、在擱置或重啟之後，都帶著同一個 id，而該事件的其他任何送出各有自己的 id，要回覆的送出和不要回覆的送出也是兩次送出。每個收件端對同一寄件者、同一 id、同一段文字只留一則訊息。sb server 的塔台與總塔台身分把這個 id 記在去重帳裡 48 小時，收到一則沿用已有 id 卻文字不同的訊息時，當成新訊息排入佇列，並記一行 `tower-dlv-reused` 日誌；這台電腦上其他每個 pi（main、integrator）把第一則帶著它的訊息記在自己的 session 裡 24 小時，之後文字相同的副本在模型眼中只是一行字，說明這是第二次投遞。總塔台的轉送也帶著這樣的 id，而它的 ask 就是這次投遞在每次嘗試之間的紀錄，不論是這個呼叫的嘗試，還是同時在跑的同一則轉送的其他嘗試：再試一次就沿用第一次開的 ask，所以塔台只留一份，總塔台也收得到它的回答。確定失敗的嘗試只有在整次投遞都失敗時才會關掉 ask：沒有其他嘗試還在進行、沒有一次送到，也沒有一次結果不明（回執在回程遺失），而工具會說明 ask 何時保留、為什麼保留。嘗試都以結果不明收場的 ask 會開著保留它的 24 小時，在總塔台的頁面和總塔台的簡報裡標示 *delivery unconfirmed*（投遞未確認），直到有一次嘗試送到、它的塔台把它收進某個執行，或有回答送來為止。sb server 停止時還在進行的嘗試沒有結果：下一個 sb server 啟動時、在它的任何執行能轉送之前，會把這次嘗試當作結果不明結束，所以它的 ask 也會這樣標示，同一則轉送再送一次也沿用它。所以轉送給好幾個 session 卻只送到其中一些，不算轉送，下一次會再送給全部的 session，而已經收到的 session 只留一份。指名兩種投遞的 `tower_send`（`forward` 搭 `device`、`head`、`waitsOn`、`standing`、`for` 或 `inReplyTo`，或 `head` 搭 `device`、`waitsOn`、`standing` 或 `for`）在送出任何東西之前就被拒絕。擱置和 **Deliver again** 都是改寫事件自己的檔案，所以兩步之間當機，事件只會是擱置或排隊中，不會不見。擱置的事件計入 2,000 個事件的總額，不占 1,000 個等待名額。等待佇列滿了，按 **Deliver again** 仍會讓事件留在擱置清單。總塔台給沒人在的工作區的通知是直接寫進那個工作區的佇列，不是送出的訊息：每則通知加上它的 `supersedes` 一份。同一則通知以同樣的 `supersedes` 再擱置一次，會原地取代還在等的那一份，原來的 ask 還在就沿用；同樣的文字帶著另一個 `supersedes`，是另一則通知，有它自己的 ask 和自己的一份。有三種情況不在保證之內：送給隊友裝置的訊息（`tower_send {device}`）不帶對方電腦會讀的 id，所以結果不明之後再試一次，可能讓那台裝置收到兩次；舊版本的收件端仍照舊顯示第二次投遞；下一個執行換了措辭的再試是另一次送出，收件端也會收到（[設計](specs/2026-11-29-tower-delivery.md)）。執行沒有結清的事件會退回佇列：當機或逾時之後照上面的方式標記；Herdr 重啟之後，或 Windows 上留下執行的 pi 不管的停止之後，像當機一樣標記但不計數，上一個 server 的無頭執行（重啟會結束它）的事件也一樣；其他任何結束之後（閒置上限的退出、`/new`、服務結束），標記為 `a run took this before you and ended without acting on it or a handoff note: check what was done, then handle it`，簡報會算出它們的數目。唯一的例外是老闆在其中的執行，它已經把取走的東西告訴了老闆：這樣結束之後，它的事件除了 car slip 或 waits-on 呼叫之外都算已告知。這個例外只適用於那些結束，當機、逾時或 Herdr 重啟之後從不適用。兩次讓事件沒有結清的結束或當機會把它擱置。acks 之前的版本留下的紀錄（沒有 `acted`）什麼都不結清，而它的 car slip 守衛保留 0.117.3 的重啟例外。

ally run 對它的訊息遵守同一條規則，差別有兩點。在不是當機、逾時或 Herdr 重啟的結束之後，它沒有結清的訊息，只有在寄件者仍以交出該訊息時的層級（或更高）留在團隊裡時，才退回給該裝置的下一個執行；寄件者已離開團隊或降到那個層級以下的訊息會被丟棄，就像以前每次退出都會丟棄它一樣。server 為它交給執行的每則訊息保存一列（塔台資料夾裡的 `deliveries/`：哪個執行、團隊與層級，重啟也不例外），而為執行讀取訊息內容的每一處都經過同一道層級檢查：開始下一個執行的那次收件匣查看、那個執行認領時的簡報與其中和該裝置的往來紀錄（在簡報最後一次等待之後才讀，所以寄件者在簡報收集期間降級，也照降級後的層級處理）、把它交出去或再交一次的輪詢，以及它的工具讀到的內容。收件匣與往來紀錄是封好之後才交給 server 的，只有這道檢查能打開它們：為執行挑選訊息的程式只看得到每則訊息的 id 和裝置，看不到它的文字，文字只出現在這道檢查的答覆裡；一個測試從型別與原始碼兩方面確保這一點。被這道檢查丟棄的訊息，它的那一列會保留到往來紀錄不再保存該訊息為止（7 天），所以往來紀錄不會再顯示它。所以結束之後的降級也會丟棄它，不會有訊息落到較低層級的執行手上（當機、逾時或 Herdr 重啟之後，它照舊留在收件匣裡）。結束 2 分鐘後還在進行的呼叫會丟棄這個執行的訊息，並發出通知。兩次這樣的結束同樣會丟棄訊息，重啟算一次，而因為寄件者離開團隊或失去 `dispatch` 而被 server 結束的執行，仍會丟棄它的訊息。啟動的 server 會在啟動任何 ally run 之前，把上一個 server 的 ally run 已結清卻還沒交回的訊息交回，期間也不會把其中任何一則交給 ally run。

server 對 Herdr socket 的監看會說出一個曾經回答過的 server 何時停止（`herdrLost`；記錄行 `herdr-lost` 帶有它的時間，在一次乾淨的停止仍以 `crashed` 結束執行時，用來和執行的 `run-end` 比對），而進行中的接管在它的 look 完成時，讓每個存活的執行以 `herdr-restart` 結束；期間被看見消失的 pi（或在停止後 30 秒內，這是執行可以沉默的時間）等著那個，而且兩者都不計入暫停。Herdr 還在時被看見消失的 pi，只有在下一個 tick 也看見它消失時才是當機，因為 socket 可能在 pane 的行程之後片刻才關閉。

隊友 run 也一樣，它的訊息隨後留在收件匣，等下一個執行。常駐 pane 裡跑著老闆的程式（不是 shell、不是塔台 prompt）時啟動失敗，是 pane 自己造成的：它們的東西一概不關（而且不是 Herdr 的 `timeout` 碼的啟動不會得到新 pane），這個 run像任何當機一樣計入迴圈，那一則啟動通知會指出程式的名稱（它的可執行檔檔名，不含路徑或引數；在 Windows 上，Herdr 的前景清單只顯示 shell，所以在 Herdr 回答 `agent_pane_busy` 時，會到行程表裡 pane 的 shell 底下去找這個程式），而暫停的服務在 pane 的前景回到它的 shell 之後會自己再啟動，如同按**重試**或老闆說一句話時一樣。

**`boss_server` 與重啟限制。** 在本機 run裡，`boss_server` 經過 server：它對隊友 token 拒絕 `restart`、`status` 與 `logs`，而每分鐘一次重啟的限制由 server 自己守著，所以兩個 agent 同時要求也不可能都通過。

</details>

#### GUI

塔台單位以身分的形式留在地圖上：執行工作時是 `working`，在對話框上是 `waiting`，沒有存活的執行時是 **standing by**（待命）。服務自己的狀態在地圖、卷宗與通訊畫面標頭裡有自己的字（**喚醒中**、**收工中**、**已暫停**、**隊友 run · 裝置**），後面接著上一個執行如何結束（當機、逾時、退出）以及最近失敗了多少個執行；地圖卡片帶有等待中訊息數量的計數晶片。等待中的事件以單位的排隊列呈現（種類、發送者、第一行），標示為等待下一個執行，沒有編輯（server 的佇列不是 pi 的）。

<details>
<summary>細節</summary>

通知連同它們的**重試**、**重新送達**與**捨棄**按鈕，顯示在地圖卡片上，也再次出現在塔台的通訊畫面裡；按鈕在 server 回答之前是關閉的，並顯示「處理中…」，拒絕則顯示在該列底下。執行的事件是 `straw-tower` 類型的 `custom_message` 項目，通訊畫面依 server 送出它時帶的 `kind`（`details.kind`：`boss`、`intercom`、`notice`、`timer`、`link`；steer 是 server 通知）來讀每一則：老闆自己的訊息是拿掉 server 標記行的 YOU 泡泡（其後的當機旗標顯示為泡泡裡的一則註記），intercom 訊息、server 通知與喚醒呼叫是帶標籤、沒有標記行的進來的註記，而隊友的訊息（隊友 run 的輸入、主 agent 的 `link_reply`、本機 session 的答覆）則依它的性質加上標籤（request from、reply to your ask from、answer from、message from the device），文字放在裡面，而經過驗證的標頭收在「details」後面。

只有 `details.kind` 能讓一則訊息成為老闆的，絕不是它的文字，而且只在 sb server 所執行的塔台的執行裡才算：在任何其他 session（主 agent、隊友 run 的通訊畫面）裡，種類為 `boss` 的 `straw-tower` 項目顯示為帶標籤的通知，文字照寫的樣子，絕不顯示為 YOU。intercom 訊息從 server 自己的發送者行顯示發送者的名稱與 id（清理成字母、數字、空格與 `._-@`，最多 80 字元），並說明它來自這台電腦；經 Straw Link 來的隊友訊息會寫 teammate，所以兩個同名的發送者不會看起來一樣。尚未說過任何話而待命的塔台，會解釋待命是什麼，以及第一則訊息會啟動一個執行。

**隊友 run**顯示在塔台狀態的旁邊：隊友 run 工作時，狀態寫成 `ally run · <device label>`（或一個數字），而不是「standing by」，而每個執行一個晶片（`ally run · <device label>`，有好幾個時前面先寫數量）放在地圖卡片上、工作區檢視裡，以及通訊畫面標頭底下。

只有在執行的 session 檔案已知時，晶片才會以唯讀開啟該執行的通訊畫面：網把每個這樣的執行當成自己的單位（key `ally-<run id>`，沒有 pane，所以輸入、按鍵與焦點都回答 409 `not_live`），不讓路徑出現在頁面上，並在執行離開網十分鐘後把這個 key 從允許清單拿掉，如同任何 session；標頭寫「唯讀」，而不是開放的通道，輸入框與附加按鈕是關閉的，而輸入框說明隊友的訊息驅動這個 run。

執行連同它的檔案一起回報它的 pi session id，而 server 只有在檔案以那個 session 命名時（`<time>_<session id>.jsonl`）才保留它；執行兩者都回報，所以這只能擋住失手，擋不住說謊的執行，這是依路徑讀檔共有的殘餘風險。工作區檢視帶有和卡片相同的佇列晶片與通知（重試、重新送達、捨棄）。等待隊友 run 的訊息（`served`）說明隊友 run 還沒有取走它，並指向塔台的卡片；轉送來的確認會指出它來自哪一位隊友的塔台。

`link_request` 的對話框維持在擴充寫它時用的語言（英文）：它的標題是 server 用詞、agent 的理由、以及詢問者與裝置名稱組成的一個字串，而把固定用語從中拿掉的頁面，會在下一次改寫用詞時無聲地壞掉，所以頁面照寫的樣子顯示它，旁邊配上自己的在地化外框。輸入框寫著「喚醒塔台」，而**送出**會發出一個 `boss` 事件（不會往 shell 輸入任何東西）；在沒有存活的執行時，它的按鍵、鏡像與焦點回答 409 `standing`，而終端機分頁用一句話說明，而不是顯示按鍵板。

單位的通訊畫面在有老闆 session 時就是老闆 session（它工作時是存活對話的檔案），否則是存活執行的 session，再否則是上一個執行的；事件 run是旁邊的晶片，唯讀（見[老闆對話](#老闆對話)）。

**`/boss tower <prompt>`。** 和單獨的 `/boss tower` 一樣先確保塔台存在，把 prompt 以帶 `present` 的 `boss` 事件送出（它啟動或延續[老闆對話](#老闆對話)，如同 GUI 的輸入框），並回答「Handed to the tower」，不改變焦點。`/boss tower status`、`parked`、`retry`、`deliver <id>`、`drop <id>`、`leave` 與 `new` 是該節的指令。單獨的 `/boss tower` 仍然是開啟並聚焦那個分頁。

</details>

#### `link_request` 與請求主 agent

本機 run有 `link_request`：server 開出請求，老闆的核准對話框（和主 agent 得到的同一個：動作、每個引數、理由、提出請求的 session）由這個 run的 pi 顯示，而動作只在得到 yes 時才由持有者執行；server 拿到核准的 call id，並且只對明確的 yes（執行的對話框以 `allow` 關閉）才接受，所以執行無法自己核准自己。`tower_send` 接受 `device`、`reply: true` 與 `for`，後者是提出請求的工作區裡一個存活的主 agent：server 記錄這個詢問（`tower/<workspace id>/awaiting.json`，24 小時），裝置的答覆直接送給那個主 agent（見[隊友 run](#隊友-run)）。來自 pi-intercom broker 的信箱 flush 被標記為已送達，卻沒有回執；擬議的修正寫在[pi-intercom 提案](specs/2026-10-27-pi-intercom-mailbox-flush.md)。

### 老闆對話

**老闆對話**是當沒有存活的本機 run時，帶 `present` 的 `boss` 事件（塔台 prompt 的 Enter、GUI 的輸入框、`/boss tower <prompt>`）所啟動的本機 run（[規格](specs/2026-10-26-sb-backend.md)，**The boss conversation**；D23）。它**接續老闆上一個 session**；其他每一個本機 run，即**事件 run**，都啟動一個新的 session，並以 `tower_done` 結束，一如以往。每個工作區只有一個對話，不論老闆從哪裡寫的：GUI 的輸入框和 prompt 是同一個 server 函式（`runs.boss(…, {present: true})`），所以兩邊來的訊息都延續同一個對話。

#### 哪個 session

`tower/<workspace id>/boss-session.json`（`{file, run, startedAt, lastAt, turns, fresh?}`，模式 600）指名它。只有對話能移動它，靠它自己的 `run-file` 回報，而且只限 pi 的 `sessions` 資料夾底下的 `.jsonl`（真實路徑，所以不會跟著跳出它的連結）。pi 只在第一則助理訊息時才寫出新 session 的檔案，那是在執行回報它之後，所以該資料夾底下一個尚未在磁碟上的 `.jsonl` 會被擱置（不報錯），並以同樣的檢查，保留到執行的下一次輪詢、老闆的下一個字，或執行結束；始終沒有出現的檔案不留下指標，而一個絕不可能合格的路徑在回報時會被拒絕並記錄。

<details>
<summary>細節</summary>

等待、期間進行的輪次，以及期間要求的 New（塔台 prompt、GUI 或 pi 自己的 `/new`）都記在執行記錄裡，所以 server 重啟不會失去它們，而檔案被標記為 fresh 保留。事件 run永遠不會移動它，老闆在事件 run的 pi 裡打字也不會。在事件 run存活時抵達的老闆訊息會送到那個執行（它不等老闆），塔台的通訊畫面隨後顯示該執行直到它結束；執行記錄保留老闆第一次在其中說話的時間（`bossIn`），而下一個對話的 brief 會指出該執行及它的交接筆記。

當下列每一項都成立時，server 以 `pi --name "tower · boss · <label>" --sb-run <id> --session <file>` 啟動對話，否則就不帶 `--session`，並由 brief 說明原因：該檔案是 `sessions` 底下的一般檔案，在該資料夾以下的路徑任何地方都沒有符號連結，而且屬於老闆自己（POSIX uid），至多 4 MB，老闆在其中的上一輪至多是 7 天前，沒有任何存活 pane 的 `agent_session` 指名它，而且老闆沒有要求新的。`turns` 計算對話取走的老闆事件，以及老闆在它的 pi 裡的打字（最多每 15 秒一次）。認領、run token 與執行模式都是事件 run的；**隊友 run 從不接續它**。

run token 不能啟動、離開或重啟對話，也不能以老闆的身分寫入：`tower-event`、`tower-leave`、`tower-new` 與其他老闆指令，對每個 run token 都一律拒絕（`rungate.ts`），所以接續的 session 的 agent 流量不會得到任何地位；執行的 prompt 只說以老闆行開頭的事件才是老闆的，不論多舊。

</details>

#### 對話期間

老闆從認領起就在執行中，所以[執行中的老闆](#本機-run)底下的一切都成立：抵達的事件在它的閒置時刻送給它，`tower_done` 以留下回答，而 20 分鐘上限與 60 秒閒置 steer 都不適用。brief 的第一段寫著 `Boss conversation: the boss is at this pane. Resumed session from <date>, <n> boss turns` 或 `New session: <why>`，而對接續的對話，還有 `Since you last talked with the boss:`，後面接此後寫下的最多 3 則事件 run備註的第一行（合計 1,200 字元，整段 1,400）。

<details>
<summary>細節</summary>

存活的執行在記憶或上一則本機備註變動時，會得到**較新的 brief**（輪詢回答裡的 `brief`）；它的下一輪會讀到它。老闆在執行閒置時沉默 10 分鐘，或 4 小時上限，會觸發收尾：一次 steer（「The boss has left: call tower_done with your handoff note.」），5 分鐘後 `quit`，備註為 `(ended idle)` 或 `(ended at the 4 h cap)`，記為 `quit`（對話從不是逾時，所以上限永遠不計入當機迴圈）。`tower_done`，以及老闆在對話的 pi 裡的 `/quit`（備註 `(boss quit)`，記為 `done`，長時間沉默之後也一樣），立即結束它。server 重啟會讓對話繼續存活，從它的開始算起。

</details>

#### 離開與 New

`/boss tower leave`（GUI 的**離開對話**、在塔台輸入框打的 `/quit`、socket 上的 `tower-leave`）告訴 pi 退出，並像 `/quit` 一樣結束它；`/boss tower new`（GUI 的**開新對話**、輸入框或塔台 prompt 的 `/new`、`tower-new`）標記指標，讓下一個對話是新的 session，並以同樣的方式結束存活的對話。在對話自己的 pi 裡打 `/new` 有相同的效果。沒有存活的對話（事件 run不算）或它還沒認領時，離開會被拒絕。這些詞必須恰好是 `/quit` 與 `/new`：多了別的字，它們就是訊息。

<details>
<summary>細節</summary>

**`/boss tower`。** `status`（服務狀態、帶期限的對話、通知、擱置的事件、最近的執行）、`parked`、`retry`、`deliver <id>`、`drop <id>`、`leave`、`new`；其他任何東西都是給塔台的訊息。每一個都是 GUI 的按鈕也能觸及的一個控制指令（`tower-retry`、`tower-deliver`、`tower-drop`、`tower-leave`、`tower-new`，以及 `status`），帶著 server 的拒絕；寫入在沒有畫面的 pi 裡會被拒絕，如同 `/boss memory` 的寫入。這些詞有英文與繁體中文。恰好是這些詞之一的 prompt 就是指令。

</details>

#### 另一個塔台、主塔台，以及回答等待事項

`/boss tower -w <workspace id | label | head> <command | message>` 對另一個工作區的塔台動作：工作區用 id 或標籤找出，方式和 `/boss memory -w` 找它一樣（兩個工作區共用的標籤會被拒絕並列出它們的 id：請指名 id；主塔台自己的 Herdr 工作區，不論用 id 或標籤，都是 `head`），那裡每一次寫入都會在 pi 裡詢問並指名塔台，而訊息以帶 `present` 的 `tower-event` 送出，如同 GUI 的輸入框送出的方式，不開啟也不聚焦塔台（它需要塔台 run開著）。

<details>
<summary>細節</summary>

`head` 是主塔台：它的指令是 `head-retry`、`head-deliver`、`head-drop`、`head-leave` 與 `head-new`，由 `/boss head retry | parked | deliver <id> | drop <id>` 不經確認送出；這是標準寫法，而 `-w head` 送出同樣的指令，但會先詢問並說「the head tower」，如同在另一個塔台的每一次寫入。`-w head <message>` 就是 `/boss head <message>`，而單獨只是一個主塔台指令詞的訊息（`close`）在那裡會被拒絕：多寫幾個字，或用 `/boss head`。

`--answers W<n>`（在 `-w` 之前或之後；用在 `/boss tower` 與 `/boss head`）帶著 `answers` 送出訊息：塔台取走訊息後，server 把該等待事項標記為已回答，如同頁面的 Answer 做的（`answered` 是 id，或在記憶已不含它時為 false），而那一行其餘的部分此後一律是訊息；帶 `answers` 的恰好 `/quit` 或 `/new` 會被拒絕（`A command is not an answer to a wait`），如同頁面的輸入框拒絕它。沒有畫面的 pi 拒絕 `-w` 寫入；`parked` 與 `status` 是讀取。

</details>

#### `/boss send` 與 `/boss stop`

`/boss send <name|key> [--after] <text>` 把 `sessions/<key>/input {text, as: "send" | "followUp", guarded: true}` 送到塔台、主 agent、聊天者或子 agent，如同頁面的輸入框做的（`--after` 是輸入框的**接在這之後**；單獨的 `--after` 而沒有文字是用法錯誤，不是訊息）。含空格的名稱要加引號（`/boss send "fix login" hi`）；兩個 session 共用的名稱會列出它們。 `#63` 或 todo uid（`t_` 加十個 base32 字元）指的是這個 session 自己清單裡的 todo，訊息送給它的負責者（`src/planowner.ts`：用 Herdr 子 agent 的 run id，否則用這個主 agent 底下名稱與負責者完全相同的那一個子 agent；沒有負責者、負責者被截到 64 字元、這個主 agent 底下沒有該名稱、同名兩個、或已離開的 todo 都會被拒絕）。子 agent 照 Herdr 顯示的方式指名：列上的名稱或完整的啟動名稱（`PI_SUBAGENT_NAME`；列上顯示的是腳本檔名時，todo 的負責者存的是它）、列上截短並以 `…` 結尾的名稱（只對得上一個名稱時），或 pi-intercom 列出的 `subagent-chat-<id>`。

<details>
<summary>細節</summary>

這個送出來自這台電腦，但已配對的裝置可能是打這個指令的人（它的輸入框，或按鍵板一個字母一個字母地打），所以 `guarded: true` 讓 server 讓它通過已配對裝置自己的寫入會遇到的每一道守衛，不論它的位址為何：僅限本機的文字（`localOnlyText`，它也讀 `/boss send` 的文字，在任何深度，如同讀 `/boss open` 的文字那樣）、未決的 `link_request`，以及 `/boss gui lan` 畫面的標記。一般的守衛也照舊（session 正在等的對話框、長度限制），而結束或取代 session 的指令，會在 pi 裡指名該 session 並詢問，之後才帶 `confirmed` 再送一次。這個 session 本身會被拒絕。

`/boss stop <name|key>` 如同頁面的**停止**一樣詢問（它需要 pi 的畫面），然後把 `{keys: ["esc"]}` 送到 `sessions/<key>/keys`；單獨的 Esc 不需要 `guarded`。兩者都是老闆親自打的輸入：塔台 run或隊友 run 不接受 `/boss` 指令，也沒有任何工具能觸及它們。

</details>

#### `/boss answer`

`/boss answer` 列出其他 session 正在等的對話框；`/boss answer <name|key> [<choice number | text> | --cancel]` 回答其中一個，如同頁面做的。這份清單就是頁面自己的讀法：本機 `events` 串流的一則一般訊息（`readStream`，它讀完會再關閉），其中等待中的單位帶有 `pending.answer`（對話框 id、它的摘要、select 或問題）。

<details>
<summary>細節</summary>

串流在 `hello` 之後先送出它快取的讀數，而沒有頁面在聽時，那個讀數最多是 10 秒前的；所以接在 `hello` 之後的網會繼續讀 0.8 秒，並以最新的為準（在 `hello` 之前的網是剛剛才讀的，立即成立），而剛剛開啟或關閉的對話框，就照它現在的樣子列出。清單與確認會在每個選項底下顯示它的備註與各選項的說明，如同頁面，而串流回報的 `problem` 顯示時不帶它的 JSON 引號。

讀串流對 operate 主機（`host.page()`）算是一個頁面，所以在列出之後約 60 秒內，控制端會保持它到盒子的 operate session 開著，雖然盒子的對話框在這裡被排除；只有 server 旗標能省掉這點。無人值守盒子的單位（`base.box`）以及這個 session 本身會被排除。

答案的建立方式和 `/boss link answer` 建立一個一樣（`bosslink.ts` 的 `build`：select 用數字，問題用數字或文字，什麼都沒打時用 pi 自己的 prompt，多個問題則一次一個），連同問題完整顯示在一個只有這台電腦能回答的確認裡（`hereOnlyOpts()` 並標記 pane，`heremark.ts`），然後 post 到 `sessions/<key>/answer {dialog, digest, answerId, choice | answers | cancel}`，即頁面 post 的路由，從這台電腦發出，如同它的本機頁面。所以 server 保留每一項檢查（`checkAnswer`、依顯示樣子的問題摘要、每個 session 一個開啟的對話框、已配對裝置的 `hereOnly` 選項），而 `stale`、`changed` 或 `unknown` 的結果由它的答覆來措辭。

**機密從不在這裡回答**：當一個等待事項的 `pending.tool` 是 `secret_drop` 或它的 `why` 是 `SECRET`（`ask.ts`、`dialogs.ts` 對機密對話框給的讀法，所以頁面與這個指令共用同一個字串）時，它就是機密；它被列為存在，並在問任何其他事情或 post 任何東西之前被拒絕，即使它的 `pending` 帶著 `answer`（server 從不給），而且這個指令的任何請求都不帶 `value`。

它是老闆親自打的輸入：塔台 run或隊友 run 不接受 `/boss` 指令，沒有任何工具能觸及它，而 `control.ts` 的 `BOSS_LOCAL` 讓已配對裝置的輸入框無法打它（在 `/boss send` 或 `/boss open` 的文字裡也一樣，如同 `link decide`）。

</details>

#### GUI

塔台的通訊畫面是老闆 session（跨執行穩定；它工作時是存活對話的檔案）：一條分隔線開啟每個對話執行（`Boss conversation · resumed · 10:04` 或 `· new session ·`，一旦結束，還帶著該執行如何結束與它的備註），而事件 run是標頭底下的晶片（`event run · 10:12`，在它們的 session 檔案已知時是網的一個唯讀單位，結果與備註在提示文字裡）。

<details>
<summary>細節</summary>

狀態字寫著 `boss conversation · ends after 10 min idle`，執行等老闆時是 `… · waiting for you · …`（塔台那時顯示閒置，不是工作中），或 `… · closing`；輸入框上方的方塊說明它如何開始（接續並附輪數，或新的並附原因）、它現在在做什麼、閒置期限與硬上限，旁邊有**離開對話**與**開新對話**。輸入框的 `/quit` 與 `/new` 在塔台裡不要求確認。

本機與主塔台 run 收到事件時，程式會在第一行末尾寫上 `[event id: <queue id>]`，當機旗標與內文都在下一行之後。
以 `[intercom from work-on (main-1)] [event id: 0123456789abcdef]` 為例，`main-1` 是寄件者的 session id，不是佇列裡的事件 id。
GUI 依標記讀取事件，不顯示事件 id，也能讀取沒有這個欄位的舊訊息。
老闆的訊息標記（`BOSS_MARK`）仍不區分訊息來自 GUI、塔台提示或 pi。

</details>

### 塔台記憶

事件 run從頭開始，所以必須比執行活得更久的東西，另外放在 `tower/<workspace id>/memory.json`（[規格](specs/2026-10-26-sb-backend.md)，**Tower memory**）：老闆的**長期指示**（最多 12 條）與**決定**（最多 24 條），各至多 300 字元，塔台的**等待事項**（開啟中最多 12 個；對 agent 是 200 字元，對老闆是一張短欄位的卡片），以及老闆尚未回答的執行所做的**提案**（最多 12 個）。每個本機 run的 brief 都在一個 Memory 段落裡帶著它們（至多 4,900 字元，排在未了的義務之後；長期指示一律完整放進，在 2,400 字元的預算之內；待處理的提案放最後，標示為未確認）。

<details>
<summary>細節</summary>

當整份 brief 超過 8,000 字元時，記憶最先被砍，所以工具、`tower_done` 那行、當機旗標與 20 分鐘那行始終都在。隊友 run 的 brief 從不帶記憶，而 `server.log` 只保留一次寫入的操作與 id。

</details>

#### 誰寫

```mermaid
stateDiagram-v2
    [*] --> proposal: run 用 tower_memory 提議
    proposal --> live: 老闆確認
    proposal --> [*]: 被拒絕，或 7 天後過期
    [*] --> live: 老闆用 /boss memory 新增
    live --> [*]: 退役
```

老闆寫，用工作區內任何已加入的 pi session 裡的 **`/boss memory`**：`/boss memory` 列出（塔台的提案排最前面，各帶它引用的老闆訊息），`/boss memory confirm P3` 與 `reject P3` 回答提案，`add standing|decision <text>`、`edit S2 <text>`、`delete D4`、`resolve W1 [outcome]` 與 `reopen W1`（重新開啟提出者用老闆原話結束的卡片，見下）改其餘的（`-w <workspace>` 指名另一個工作區；這些詞依 [sb 的語言](#語言)是英文或繁體中文）。pi 是第一個介面：塔台通訊畫面的**記憶**面板與 GUI 的塔台卡片，以同樣的 `rev` 檢查呼叫同一個 server 函式，自己不另加任何東西。

<details>
<summary>細節</summary>

本機 run透過 `tower_memory` 只能**提議**一條長期指示或一項決定，或撤銷其一：提案與存活的項目分開放著等 7 天，只有在老闆確認時才生效（因清單已滿或項目已變動而無法套用的確認會被拒絕，提案留著）。這個工具沒有確認，控制 socket 的 `tower-memory` 指令對每個 run token 都一律拒絕，而執行除了 `/boss wait` 之外不接受 `/boss` 指令（它只按老闆自己清單上的卡片，不造出指示，見下），所以沒有任何執行的工具、隊友、連線信封或訊息能造出一條指示。

這就是全部的保證：它對抗的是這些路徑，不是同一個使用者、握有 shell 的行程。任何有 shell 的 agent（主 agent 和執行一樣）都能讀 `server.json` 裡的機密，並向控制 socket 送 `tower-memory` 指令、直接寫 `memory.json`、打 `pi -p "/boss memory …"`，或往 pane 裡送文字。`/boss memory` 在它的 pi session 沒有畫面（`pi -p`、RPC）時拒絕每一次寫入，這只關上 `pi -p` 這條路；其餘就是整個 server 所依賴的同一使用者信任（限制 T3R-F005，它也涵蓋主 agent）。執行可以用 `read` 讀整份記憶與提案。

在滿額時，老闆自己的新增會被拒絕並附訊息；不會有任何東西被丟掉。隊友 run 依它的 token 種類被拒絕使用這個工具。

**等待事項**是塔台自己的備註，絕不是指示。對 `for: "boss"` 的等待事項是一張**卡片**，欄位由塔台填寫（`type`、`happened`、`do`、`url` 或 `command`、`after`、`options`、`secret.name`，以及 `from`，即引起它的訊息的 session id，會對照執行收到的內容檢查），以 sb 自己的語系寫成；sb 檢查格式、長度、URL 與命令，以及沒有任何東西長得像機密，會連同每一個要修正的欄位把卡片退回，而且從不判斷語言（[規格](specs/2026-11-07-wait-cards.md)）。

尚未到期、也未擱置的卡片可以提醒老闆：dock 的對話框與禪的卡片完整畫出它（發生了什麼、要做什麼、在哪裡、之後會怎樣、誰提出的、多久以前），而塔台卡片、它的通訊畫面與主塔台頁面把它收成一行（種類標籤、要做什麼、誰提出的；點一下展開面板，收起來的一列自己沒有按鈕）；頁面隱藏時，系統通知會說一次。伺服器收到選擇後，卡片會收回一行，顯示你選了什麼，等塔台確認。這時仍可展開卡片，改選略過或回覆；塔台結案後，這一行才會消失。按下「開始輸入」機密時，卡片會保持展開，讓你接著做第二步。

卡片就是警示確認卡片那個提問面板（`gui/askview.ts`，與 `gui/ask.ts` 共用），在標準、極客、鴉閣與禪都一樣：它的頂部放種類標籤、誰提出的與多久以前，以及自動模式的「已暫放，等你回來」標記；要做什麼是它的問題；它的動作是單選群組的列，而且**每一次按下都是先選，再送出**（點一列只是標記它，沒有任何預選，所以不會有誤觸按下去；手機上每一列、送出與連結都是 44 px）。

列依它的種類而定。**動作**卡片有**我做完了**；**選擇**卡片每個選項一列，底下寫著選那個會導向什麼；**機密**卡片有**開始輸入**，它告訴提出者呼叫 `secret_drop`（值在它的終端機裡輸入，從不在頁面上；已配對的裝置顯示「請到電腦上輸入」而沒有開始按鈕），然後是**我輸入好了**。每張卡片都以**回覆塔台**與**略過**兩列作結，而**打開 <raiser>** 是送出旁邊一個安靜的連結。在卡片出現之前寫的等待事項，以塔台的舊用語畫出，並附**請塔台重寫成卡片**這一列。

URL 是點擊才開啟的文字（不會自己開啟或擷取任何東西），而命令是帶**複製指令**的文字：sb 從不執行它。按下去會到記憶路由的 `press` 操作，它依 session id 告訴提出者（一則 `wait_card` 訊息；完成或選擇的那種最後寫著「This is the boss's answer to your wait: act on it.」），然後告訴塔台，塔台的事件會說提出者有沒有收到。**略過**同樣是兩下（先選它，再送出）：選它會顯示誰會被告知與一個選填的理由框，送出則告訴塔台與提出者老闆不會做這件事；等待事項在已解決的狀態停留一天，而不是消失。

**回覆塔台**選了之後在列的底下顯示一個答覆框：Enter 或送出告訴塔台，這些字原封不動送到塔台的 session `input`，如同它的通訊畫面的輸入框送出的那樣；拒絕顯示在保留的草稿底下，塔台取走時對話框關閉，禪的卡片隨敲門離開，塔台卡片那一列或它通訊畫面裡的框清空並取消選取該列（所以第二個 Enter 什麼都不送），而禪裡的 Esc 把該列放回未選並保留草稿，但在答案還在路上時不行。對話框與禪的卡片標題寫一次角色與地點（在 zh-TW 是「塔台 · Harbor API」），而不是單位的原始英文名稱；通訊畫面連結與稍後在對話框的頁尾。

主塔台的卡片用它自己的詞說主塔台（zh-TW 是主塔台，鴉閣裡是鴉閣；卡片訊息的 `_head` 對應版本），工作區的卡片說塔台（鴉閣裡是管家）。

訊息指名它回答的等待事項（文字旁邊帶 `answers: "W3"`）。塔台會先讀到 sb 加的一行 `The boss's answer to wait W3 (<the card's question>):`，再讀到老闆的話，所以一次收到好幾個答案時，不會配錯卡片；這一行存在事件的 `note`，老闆的話保持原樣。一旦塔台取走，server 就把那個等待事項標記為*已回答*（記憶路由的 `answer`）：它留在塔台的記憶裡等執行去解決（執行 prompt，包含主塔台的，說明遇到寫著 `answered by the boss` 的一列該怎麼做；它不占記憶保留的 12 個開啟中等待事項的名額，並像開啟中的一樣 7 天後過期），但它不是警示，所以塔台處理它期間，沒有任何檢視會再次提起它，而卡片與通訊畫面那一行說明按了什麼、誰被告知了，或「Answered, waiting for the tower」（`/boss memory` 說「you answered it; the tower has not resolved it yet」）。

只有等待事項自己的框會標記它：在塔台通訊畫面的輸入框裡打的答案是一則一般訊息，會讓等待事項維持開啟，而帶 `answers` 送出的指令（`/quit`、`/new`）會以 `not_an_answer` 被拒絕。老闆尚未回答時，塔台用 `restates` 改寫卡片，仍從第一次提出時起算，期限只能提前，通知紀錄也會保留。老闆回答後，塔台再提出的問題從提出當下重新計算 24 小時，若另訂較早的期限則以新期限為準。這張卡片會另行通知或列入回來清單，也有自己的到期前提醒。自動模式關閉時，主要伺服器會在到期前的最後一小時，請開著的主塔台提醒老闆一次，用 `/boss wait` 查看。期限較短時，至少等到期限過半才提醒。回來清單上的卡片也會提醒；改寫尚未回答的卡片或重新啟動伺服器都不會重複提醒。

簡報會標出已到期、原本等老闆回答的事項，請塔台結案，不要展延；`for: "agent"` 的等待事項指名一個存活的 session，而來自它的訊息會把等待事項標記為*已回答*（由執行判斷它是不是答案）。開啟中的等待事項 7 天後過期（在下一份 brief 裡顯示一次為已過期）；已解決或已過期的再留 24 小時，在面板裡畫上刪除線。常駐 pane 的「waits for you」那行隨塔台 prompt 而來。示範的 `?waits=cards` 顯示每種種類與狀態各一張卡片，而 `?waits=cards&head=waiting` 在主塔台頁面加上主塔台自己的卡片。

**在終端機裡按卡片**（todo #144，[規格](specs/2026-11-10-wait-cards-tui.md)）。頁面能按的每一個動作也都能用打字的方式按：任何已加入的 pi 裡的 `/boss wait [-w workspace | label | head]` 列出每座塔台與 head 開著的卡片（這座塔台的排第一；`-w` 只列一座），並列出每張卡片可選的動作。
有裝 rpiv 的 `ask_user_question` 時，終端機會直接打開第一張卡片，使用和[今晚的問題](#收集輪次)相同的本機對話框（`src/asklook.ts`）。
按 Tab 或 Shift+Tab 可以換卡，不會作答；每個編號選項都寫明接下來會怎樣。
和今晚的問題不同，等待卡一選就會送出：用 ↑ 或 ↓ 選好再按 Enter，也可以直接按列號。
按 PgUp 或 PgDn 捲動較長的卡片；按 Ctrl+] 收合或還原對話框。
換卡時，每張卡片會各自保留草稿，直到對話框關閉。關閉後，終端機會顯示沒送出的文字，方便複製。
沒裝 rpiv，pi 就沿用原本的清單和動作選單。
選擇、略過或回覆之後，會直接打開下一張還在等的卡片，不會先回清單。有其他卡片時，還可以選**下一張**或**全部卡片**；返回、選擇遭拒，或略過、回覆沒有完成時，才會回到清單。

選「自行輸入」可直接回覆塔台（`answers`）；選「略過」則可填寫原因，確認後才會送出。密鑰卡必須明確選「回覆」才能寫訊息，密鑰本身只填在另外開啟的密鑰輸入框。問卷只接受本機鍵盤操作，不使用 rpiv 的答題通道。常駐提示仍然用數字和 `y/N` 操作，不開對話框（見上面的常駐 pane）。server 用 `boss-waits` 列出它們（一個對每個 run token 都拒絕的控制指令，和 `tower-memory` 一樣），每張卡片被讀出時都再清一次，並帶 `parked` 與 server 的 `auto` 旗標。

選擇器的對話框只在終端機（`terminalOnlyOpts`），以老闆自己的指令執行，整個選擇器都在**此處標記**之內：這個 pane 必須能標記為這台電腦的鍵盤，標記不了的 pane 拒絕選擇器，所以手機的按鍵板驅動不了它。機密的第一步只在那裡提供，自動模式開著時不提供（那一行會說要先關掉）。每次按下都會記錄它的入口（`via=pi`、`prompt`、`run-pane`、`ask` 或 `gui`），絕不記文字；控制 socket 的 `tower-memory` 只從 pi、常駐提示、執行的窗格與詢問的對話框（`ask`）接受 `via`，GUI 的路由永遠是 `gui`。

**agent 再問一次卡片**（`boss_wait_ask`，`src/waitask.ts`，[規格](specs/2026-11-16-wait-cards-flow.md)）。主 agent、本機塔台執行與 head 的執行有一個工具，讓 sb 在終端機裡把開著的等待卡片一張接一張拿給老闆看。收集期間，負責收集的主 agent 不帶 ids 呼叫時，會改開[決策清單](#收集輪次)。其他情況下，agent 只指名卡片（`ids`，1 到 4 張），或不指名，代表它範圍內每一張開著的卡片：主 agent 是它提出的卡片，本機執行是它那座塔台的，head 的執行是任何塔台的。主 agent 還能拿出自己提出、還沒回答的決策卡（`Q<n>`，見[收集輪次](#收集輪次)），排在等待卡片之後，用只含這些卡片的決策清單顯示；`ids` 兩種編號都收。回答照決策清單原本的方式送出：第一個有效的回答算數，伺服器把老闆的話送給提問的主 agent。塔台的執行不顯示決策卡，因為伺服器只接受老闆在主 agent 的 pane 裡作答。sb 照 `/boss wait` 的畫法畫每一張等待卡片（只在終端機、以老闆自己的指令執行、在此處標記之內），所以模型不寫任何字也不選任何東西，只有這台電腦的按鍵能按等待卡（決策清單也接受老闆已配對手機的按鍵）。按下是 session 的請求，帶 `via: "ask"`（用 hello secret，絕不用執行的 token；`tower-memory` 與 `boss-waits` 對 run token 仍然拒絕），並在每個地方了結這張卡片；塔台照常收到每次按下的事件，而問了自己提出的卡片的主 agent，拿到的是工具的結果，不再收到 `wait_card` 訊息（送達狀態 `asked`；按下之後回合被停掉的話拿不到結果，工具便向伺服器要通知，`wait-notice`，`wait_card` 就只送一次；伺服器把這則通知留 25 分鐘，比四張卡片一輪還久，工具的結果正常回來時就丟掉它）。先回答的算數：對話框開著時每 2 秒重讀清單，卡片在別處被按或了結時對話框結束、結果會說明，輸掉競爭的按下則拿到 server 的 409 文字。下列情況工具被拒絕、什麼都不畫：自動模式開著（開始時會結束開著的對話框）、無人值守的裝置、沒有畫面的 session、ally run、子 agent 與火車（它們沒有這個工具），以及老闆在這個執行裡最後說的話不是來自這個 pane 的執行：來自這個 pane 的意思是打在執行的 pi 裡，或是 server 標成 `door: "pane"` 的 `boss` 事件，這個 pane 自己的塔台提示對寫在那裡的每一行與卡片回覆都這樣標，執行的 pane 對它給自己塔台的回覆也是（head 的 pane 對 head）。從 GUI 寫的老闆在那裡就有卡片。老闆用 Escape 離開的卡片，或卡片放了 60 秒沒有選擇（選項列表開著沒動；在打理由或回覆、或在確認時不會被切掉，一張卡片最多留 5 分鐘；回合不會被無限期卡住）的卡片，在那個 session 裡 10 分鐘內不再畫。在 run 裡，老闆最後在這個 pane 的話算 10 分鐘，與 run 等他沉默的閒置時間相同。

**老闆在別處回答的卡片**（2026-12-25，[規格](specs/2026-11-07-wait-cards.md)）。這裡說的是等待卡；決策卡（`Q<n>`）用同樣方式結束，見[收集輪次](#收集輪次)。老闆在表單、窗格或聊天裡的回答，只會送到提出卡片的 session。該 session 用 `boss_wait_ask {ids, quote, where}` 結束卡片，填入老闆原話以及他在哪裡說的。塔台記憶會把卡片記為已解決，並保留這兩項資料和記錄者（`src/server/waitsettle.ts`）。卡片立刻從老闆的等待清單、計數及所有提醒中移除，頁面、禪、終端機和手機上一樣。塔台到下一輪才會讀到一則不喚醒它的通知，寫明這是提出者的記錄，不代表核准任何事；不會為它啟動一輪。

接下來 24 小時，**記憶**面板和 `/boss memory` 的已解決等待會保留這張卡，顯示老闆完整原話、在哪裡和何時說的，以及是誰記下來的。如果不是他的答案，可以在面板按**再問我**，或用 `/boss memory reopen W<n>`，照原樣打開卡片，再給 24 小時；已過的期限會移除。提出者會收到通知：老闆已撤回，卡片沒有答案，同一段話不能再拿來結束這張卡。已配對的手機也能重新打開，agent 的工具則不能。

這個操作不替老闆做任何決定。只有卡片提出者或輪替後的接手 session 能記下答案；祕密卡、已按過的卡、其他主 agent 的卡、塔台自己的卡及隊友的卡都會被拒絕。自動模式開著時，也會拒絕在該模式開始後才提出的卡片：老闆不在，卡片會留在清單上等他回來。老闆之後還是按了卡片，按下的答案會取代記錄，提出者和塔台都會收到通知。舊版 sb server 會拒絕這個呼叫，呼叫結果會說明，卡片維持未結。

老闆在該 session 每次答覆後（訊息、問題的回答或表單），以及該 session 更改一筆有未結卡片的待辦的 `waitsOn` 時，sb 會列出未結卡片及結束的方法（`src/owncards.ts`）。老闆在電腦前、主 agent 閒置滿 3 分鐘時，每段閒置只送一次訊息：先結束已答覆的卡片，再用 `boss_wait_ask` 把其餘的卡片拿給老闆看。自動模式、無人值守的裝置、開著的對話框、輸入框有草稿，或工具還在 10 分鐘的冷卻期，都不會送這則訊息。未結卡片只擋住它所問的步驟。還在等的卡片，其提出者離線滿 10 分鐘時，會通知它的塔台一次（`src/server/straycards.ts`）。

記憶檔案是老闆的文字，所以塔台服務關閉或它的分頁關閉時，它會保留；要清空它，用 `/boss memory delete` 或在面板裡刪除它的項目。

</details>

### 老闆的規定

老闆在一個分頁說的規定或偏好，在它適用的每個分頁都有效，直到期限到了或他解除為止（[規格](specs/2026-12-29-rules.md)）。由聽到的主 agent，或在自己分頁裡的塔台，用 `boss_rule` 記下來；server 只接受 sb 親眼看到他打的字或給的回答，遇到「可以」這種短回答，會連同他回答的問題一起存。存下的那一行和適用範圍會馬上顯示給他看。禁令解除之前說的話，不會讓它恢復。

- 寫明動作的規定會擋下動作：開票（`ticket.create`）和開始做票或工作池的工作（`work.start`）都會被拒絕，並附上他的原話。不論工作階段有沒有連上 sb，子 agent 裡也一樣，server 關著時同樣有效。塔台的派工會先等著，解除後再送出。
- 系統變更請開待辦或工單；團隊長期遵守的做法請寫在專案檔案裡。`add` 需要類別與適用範圍（一個或多個專案，或用 `{}` 表示所有地方）。暫時的 `rule` 需要 `until`：日期、`event:description`（事件發生時明確解除），或 `lift`。
- 個人的 `preference` 可以憑之後經 sb 見證的輸入或回答解除或取代，不必開卡。若你指出記錯了，原登記的工作階段可以用 `withdraw` 刪掉誤記的文字。
- 其他規定和偏好都是文字。適用的工作階段會在下一次執行或收到工具結果時讀到目前的清單，閒置的不會被叫醒。
- 緊急例外依票的優先順序放行。他說過的其他例外，由 agent 為單一動作提出，他看得到。
- `/boss rule` 列出目前有效的規定，`/boss rule lift R1` 會在所有地方解除一條，`/boss rule undo R1` 收回最後一次放行，也就是單獨放行的部分或整條解除；從來沒放行過的規定會整條取消，當作沒說過。
- 沒有結束日期或事件的規定，七天後 sb 會問一次：解除、保留並在七天後再問，或設為卡片上顯示的日期。要設其他日期，請編輯規定。不回答，規定仍然有效。偏好不會收到這種卡片。
- 你打的那一行如果只寫「可以開票」、「可以派工」或「R1 解除」，禁令就會解除。內容再長一點，sb 就用自己的卡片問你，窗格、頁面和手機上都看得到：全部解除、繼續維持，或只放行一部分。選了*繼續維持*之後，同一個問題十分鐘內不會再問；`/boss rule lift R1` 則馬上有效。

ADE 的**規定和偏好**會列出全部，這台電腦和配對的手機都能看：你的原話、agent 讀到的那一行、適用範圍、例外，以及誰用過例外。你可以在那裡解除一條、取消你沒說過的、恢復解除過的，修改那一行、範圍、例外和期限，自己新增一條，或刪掉已經結束的。你的原話不會被改。你在那裡改的算最新的決定：更早說的話不會解除它，也不會把你放行的部分再擋起來。按鈕上的數字，是你上次看過之後 agent 新記下的條數。

擋不住的有：會在內部開票的指令檔、在瀏覽器裡開的票、Linear 自己的工具，以及別台裝置上的工作。塔台自己的執行也會被擋，但不能記錄規定。

### 隊友 run

```mermaid
flowchart TD
    m["給這個 server 所跑塔台的<br/>Straw Link 訊息"] --> i["在 link/inbox 等待"]
    i --> s["每台裝置一個 run，<br/>最多 5 則訊息"]
    s --> p["在常駐 pane 旁切出<br/>一個新的 pi"]
    p --> t["以寄件者的<br/>信任層級工作"]
```

送給 server 所執行塔台的 Straw Link 訊息，由**隊友 run**處理：在塔台常駐 pane 右側分出的 pane 裡的一個新 pi（同一個分頁，沒有新分頁、沒有新工作區），以發送者的信任等級執行，沒有本機 context（[規格](specs/2026-10-26-sb-backend.md)，**Ally runs**）。這修訂了 Straw Link 的規則，即受管的裝置不會為遠端訊息開啟任何 *session*：它會開啟 session，但從不開工作區。

<details>
<summary>細節</summary>

受管的裝置可以把塔台的分頁加到它已有的工作區（絕不是工作區或基地，不聚焦，不往別的 pane 輸入任何東西）；沒有這台電腦工作區的專案所收到的訊息，仍在 `link/inbox/` 等 7 天並發出一則通知，而 server 不為它開啟任何東西（Straw Link 的喚醒段落有這些規則）。

</details>

#### 它在網檢視裡的 pane

隊友 pane 是 agent 清單的一列，像子 agent 的一樣：server 在分出 pane 時於其上寫入 `sb_role=ally` 與四個顯示 token，並隨塔台 4 分鐘一次的發佈再寫一次（一個執行最久 20 分鐘，token 是 10 分鐘）。`sb_order` 是塔台的 key 再加一段（`000.0` → `000.0.000`，第二個隊友 run 是 `000.0.001`），所以這一列正好在塔台底下；`sb_mark` 是 `[ally]` 與裝置的標籤（截成 24 字元）；`sb_indent` 在後面還有被標記的隊友 pane 時是 `├─`，最後一個是 `└─`；`sb_name` 是 `ally run`。

<details>
<summary>細節</summary>

執行結束時，server 在關閉 pane 之前先清掉它們，而其他隊友 run 的 pane 往上移。沒有它們，這一列會掉到清單的最後，混在網不認識的 agent 之間，而它的角色 token 在 10 分鐘後失效。

</details>

#### server 何時碰那個 pane

只有在握有陌生者在重用 id 之下不可能有的事實時，才會標記、在其中啟動並關閉 pane（F10）。這個事實是分出 pane 時產生的終端機，記在執行記錄裡，所以 server 重啟後復原的執行也能證明它的 pane；記錄裡沒有指名任何終端機的復原執行，絕不只憑 id 綁定，分出 pane 的列表從未指名它的 pane 的存活執行也一樣（這個列表最多讀三次）：在 Herdr 會列出終端機 id 的地方，這樣的執行在 Herdr 重啟後，不會憑 id 標記或關閉任何東西。

<details>
<summary>細節</summary>

等待忙碌 pane 的啟動會在每次重試前詢問它，並在執行已結束或 pane 在另一個終端機裡時停止；在不列出終端機 id 的 Herdr 上，一個位於未知終端機的 pane 照舊處理（證明只靠字形）。請求卡住的 pi 退出的按鍵（`esc`、`/quit`、`enter`）只送進已證明屬於該執行的 pane（隊友的終端機，本機 run的塔台座位）；沒有證明就跳過，而以啟動時間檢查 pid 的訊號會結束該執行。

Herdr 重啟之後每個終端機都是新的，所以 server 絕不再碰舊的隊友 pane：不關閉、不標記或取消標記、不啟動或重試、不送按鍵。執行以 `herdr-restart` 結束（它的佇列與認領規則如前），而 pane 留給老闆去關；舊 id 之下的陌生者，一個 shell、老闆自己的 pi 或 claude，也同樣留著不動。一道閘門（`typegate.ts` 的 `allyPaneGate`）允許隊友 pane 的動作，而且只在 pane 仍列在它被分出時所在的終端機時。

Herdr 在舊的隊友 pane 裡接回的 pi 向 server 詢問它的角色時，會隨詢問送上它自己的 session 檔案，並說明它的 session 是否帶有**隊友標記**：隊友 run 在啟動時往自己的 session 寫入一個 `straw-boss-ally` 項目，而 pi 在每次接回時都保留它。

當那個檔案是某個隊友 run 記錄的 session 檔案（重啟之前與之後都看得到），或它回報標記時，回答是 `quit`；標記才是持久的，因為執行記錄會被修剪（每個工作區保留最新 50 筆），而在它的執行很久之後第二次被接回的 session，否則會以老闆的等級、帶著隊友的文字在它的 context 裡，不受約束地執行。那個 pane 裡任何其他 pi，包括老闆自己的 pi 或 claude，以及兩者都不送的 pi（較舊的用戶端），回答是 `none`，並作為老闆的一般 pi 執行。

server 採信用戶端對標記的說法，因為這給出的比什麼都不給還少：`quit` 只是讓那個 pi 自己關閉，沒有任何認領、角色或 pane 動作隨之而來。兩種情況下 server 都不碰 pane，也不送按鍵：接回的隊友 session 自己離開，所以隊友的訊息絕不會以老闆的等級執行。自己開啟隊友 run session 的老闆 pi（`/resume`、`/fork`）帶有標記，並以同樣的方式被 quit。

</details>

#### 每個裝置一個執行

持有者把收件匣項目留在原處；server 依發送者列出等待中的訊息，並為該裝置啟動一個執行，帶最多 5 則，最舊的在前（執行期間來的訊息等下一個執行）。裝置保有它的執行，直到執行結束把它的訊息交還持有者（在那一刻列出的訊息不會交給第二個執行），而 server 記住十分鐘內交還了哪些訊息：持有者隨後片刻仍列出的訊息，絕不會再被收進來。

<details>
<summary>細節</summary>

執行在分出 pane 之前再讀一次它的訊息，而一則都沒剩的就什麼都不啟動（VM 複查 A6）。每個工作區在它的本機 run旁邊有一個隊友 run，並且計入 `towerRuns.max`。離開名冊的發送者，它的訊息被丟棄，什麼都不啟動；在執行期間離開的，執行以 `quit` 結束（server 在每個監看 tick 與每次工具呼叫時都檢查），並在此期間拒絕它的工具呼叫。

</details>

#### 信任等級

執行以發送者的等級認領，來自 `link.trust` 或無人值守的政策；執行的 hook 再讀一次政策，取較低者。整個 session 是釘在那個發送者身上的一個遠端輪次：和塔台的遠端輪次相同的允許清單、拒絕清單、閘門與 `forward` 確認（`src/link/hooks.ts`）。受閘門管的呼叫經 server 詢問老闆（執行的 pi 顯示對話框；在 `forward` 時，確認送到發送者的裝置，它的答案在輪詢時回來），而 server 只在閘門為那個 call id 記錄了對應該摘要引數的 yes 時，才執行隊友 run 受閘門管的工具呼叫，且只一次。在 `dispatch`，閘門是關的。

<details>
<summary>細節</summary>

server 把執行限制在它被認領的等級與裝置現在的等級兩者較低的那個（降低信任會對執行中的執行生效；提高則不會把它抬高）。沒有指名發送者的認領，或無法釘住該輪的 session，會讓執行關閉。`tower_done` 在每個等級都是自由的。server 從它啟動起就記下老闆的 yes，不論 GUI 有沒有在聽，所以 GUI 停止時，終端機的回答仍然有效。

</details>

#### 隊友 run 可呼叫的工具

每個等級都自由的：`tower_list` 與 `board_read`（兩者都限定在發送者的團隊：它專案的工作區與該團隊的看板）、送給發送者裝置的 `tower_send`（`device` 是必需的；任何其他裝置或目標都會被拒絕，不論有沒有 Allow）、`tower_done`、`ally_escalate`（[裝置之間的等待](#裝置之間的等待)），以及執行自己在專案受追蹤檔案之內的 `read`、`grep`、`find` 與 `ls`，如同遠端輪次。塔台自己工具中的其他任何東西（`tower_reply`、`boss_open_main`、`boss_close_main`），server 只在閘門記錄了 yes 時才執行（見下），除了 `dispatch`，在那裡它們不經確認就執行。

<details>
<summary>細節</summary>

`call_tower`、`boss_server`、`link_request`，以及對這台電腦塔台身分的 `tower_reply`，不論等級都被拒絕；`close-tower` 與其他控制指令對每個 run token 都被拒絕，需要 session 身分的連線持有者操作也一樣（`taken`、`gui`、`request-open`、`request-run`、以塔台身分送出；B3R-F003）。`boss_open_main` 帶 `role: "train"` 時，不論等級都被拒絕；帶 `role: "integrator"` 時，只接受為這個 run自己的裝置開啟的主 agent 所送出的車廂單（見下）。執行送給本機 session 的一切，都帶有由 server 蓋上的 `origin=remote:<sender device id>`。

</details>

#### 對本機 session 的提問

本機 session 回給隊友 run 的 `tower_reply`（帶 `reply: true`）或它所開啟的主 agent 的內容，儲存給該裝置（`ally-routes.json`、`ally-answers.json`，24 小時），不會排給本機 run，並等待該裝置的下一個隊友 run；隊友 run 所開啟的主 agent 有自己的帳冊（`ally-opened.json`）。本機 brief 從不列出它們。隊友 run 開啟的主 agent 會持續把它的報告送給該裝置，而不只是第一個答案：它的路由在 40 條路由的上限之外，每個它轉送的報告都會更新它，而沉默 7 天的主 agent 會被放掉。

<details>
<summary>細節</summary>

開啟的路由每個裝置最多 24 條、總共 40 條，而且只修剪 broker 不再列出的主 agent 的列，最舊的先去（在世的列從不修剪；工作者在上限時的開啟改為被拒），broker 不再列出的主 agent 的列，在它沉默 10 分鐘之後、下一個主 agent 開啟時被丟棄，而關閉主 agent 會丟掉它的列。裝置自己對它的主 agent 的 `tower_reply`（帶 `reply: true`）不會增加第二條路由，也不會取代已開啟的那條。即使伺服器不提供 GUI，被閘門管的呼叫的終端機 yes 也會到達 server：它在 `hub.json` 裡為橋接指名它的 session。

</details>

#### 為裝置本身開啟的主 agent

隊友 run 交給 `boss_open_main` 的請求，其發送者是裝置，不是這台電腦的 session，所以執行照原樣傳遞標頭的 `id=`（`link:<device id>`；`link:` 之後的短 id 也行，而重複的 `link:link:` 讀成一個前綴）。server 只在它指名執行被認領時對應的裝置時才接受它（id 來自認領，不是來自引數），並拒絕任何其他 `link:` 發送者、單純的標籤，或沒有 `link:` 的短 id 當成裝置：那些會像本機 run一樣，在存活的 session 之間查找。

<details>
<summary>細節</summary>

執行可以做的其他任何事都沒有改變：在 `dispatch` 以下，開啟仍需要老闆的確認，而離開團隊的裝置什麼都開不了。主 agent 的交接說明這個請求是對等端的，它用 `call_tower` 向塔台回報、無法聯繫發送者，而它的報告會原樣離開這台電腦。一直為開啟的主 agent 而設的路由（`ally-routes.json`）隨後做轉送：每個報告都儲存為給該裝置的答案，從不排給本機 run，並立即喚醒該裝置的一個執行，由它用 `tower_send` 送出。

報告只由它為之開啟的那個裝置的執行讀取，別的不行，而且在那個裝置不再是成員時被丟棄，不開啟任何執行。當開啟主 agent 的執行恰好帶著一個請求（`asks=<id>`）時，路由保留它，報告的標頭再次顯示它，而執行用 `inReplyTo` 回答它，所以報告到達另一台電腦上提出請求的主 agent；執行自己已經回答的請求不被保留，請求在執行回答一次之後就用盡（之後的報告不帶），而角色 prompt 告訴執行，把「進行中」的備註與任何進度報告不帶 `inReplyTo` 地送出，並且只用主 agent 的最終報告來回答請求。

隊友 run 對為另一個裝置開啟的主 agent 所做的 `tower_reply`，不論來自哪個工作區都被拒絕（主 agent 自己的 `sb_opened_by` pane token 與路由表是兩個見證，任何一個指名另一個裝置就拒絕這次寫入，所以本機行程設的 token 絕不會蓋過路由表），而且在詢問老闆的 Allow 之前就拒絕，所以不會為它花掉任何 Allow：那個主 agent 的報告留給它為之開啟的裝置。

拒絕不重複名稱；不存在或有歧義的目標在那裡不會被拒絕，而是像存在的一樣繼續到閘門，所以 `dispatch` 以下的執行被告知的，對不存在的 session 與存在的 session 是一樣的（閘門的確認，不花 Allow），只有為另一個裝置所持的主 agent 會被區分出來。開啟的列保留主 agent 的 pane，而只有當 broker 與 Herdr 都不再顯示該主 agent 時，才當成已死而丟棄。當 session 有好幾列時，先讀開啟的路由。執行已回答的請求集合在 24 小時後被遺忘。執行裡有好幾個請求時，一個都不保留。

</details>

#### 為裝置開啟的工作者

有人值守的 main 用 `pool post` 把工作送往隊友的 `device`。新貼的 `worker` 項目會以 `brief` 為工作說明，全文交給工作者。若用 `move`，請把說明寫在待辦的描述裡。選定的動作和表單用不到的欄位，工具會在張貼前拒絕並列出名稱。帶上 `worker {branch, base?, model?}` 時，對方的 sb 伺服器會檢查派工權限、容量和分支，認領項目後在獨立的 worktree 開啟工作者。不帶 `worker` 時，由對方的 main 認領。

如果這台裝置最後一次看到的狀態是盒子已認領這筆工作者項目，第一次執行 `drop` 不會繼續，只會列出盒子、看到認領的時間、分支，以及預期的 worktree 資料夾。這不是即時查詢。若仍要停止工作者，再執行一次 `drop`。未提交的檔案會留在盒子上的 worktree。

工作者以 `call_tower` 的 `milestone` 回報結果。伺服器把報告或結束收據送回派工者；`Session:` 列出工作者的 session id。後續工作另發一筆工作池項目。

#### 那個主 agent 的車廂單

為裝置開啟的主 agent 在這台電腦上工作，碰到有 `integration` 的 app，最後會用 `call_tower` 的 `why=shared` 送出車廂單，上面的路由把它交給該裝置的下一個隊友 run。那個執行通往專案整合員的門只有一道，和本機 run的一樣：`boss_open_main` 帶 `role: "integrator"`、車廂單，並以那個主 agent 作為 `sender`。

<details>
<summary>細節</summary>

server 只接受這個 run收下的、由為它自己的裝置開啟的主 agent 送出的 `call_tower`（`why=shared`）（路由表這樣記載，主 agent 的 `sb_opened_by` token 若指名裝置，也必須一致），其餘一律在閘門之前拒絕，所以不會消耗 Allow：執行自己編的車廂單、只被寫過訊息的 session 的車廂單、開啟整合員的請求。

在 `dispatch` 以下，開啟仍需要老闆的確認，而確認顯示的是呼叫的引數：所以請求必須是車廂單送來時的原樣（行尾與行末空白不計），別的文字在閘門之前就被拒絕；老闆允許的就是被轉發的那段文字。工作區的 checkout 必須在這個 run的團隊於這台電腦綁定的專案之內。整合員由塔台自己的開啟器開啟，是塔台自己的主 agent：它沒有隊友路由，所以它的報告和它的火車都交給本機 run，也不算進裝置的那一個主 agent 或工作區的兩個。

轉發除了 `fwd` 與 `fwd-from` 之外還帶 `origin=remote:<device id>`，它的 `fwd` 是答案 id 的摘要，因為答案沒有事件 id。這節車廂的協調者是裝置的主 agent，所以 sb server 依 session id 把車廂通知送給它，它的報告照舊送達裝置。一個裝置仍然只有一個主 agent：要求隊友 run 再開第二個來當整合員，照舊被拒絕（這次修正要解決的 2026-11-10 案例）。

**Brief 與對話串。** 執行的角色段落來自 `prompts/ally-run.md`。Server 的簡報另以訊息送達（誰、哪個等級、發送者能看到工作區的什麼、這個裝置的上一份交接筆記、執行帶著的請求、裝置對話串的最後六列，以及它的工具；至多 4,000 字元）。**對話串儲存**（`link/threads/<device id>.jsonl`，模式 600）保留兩個方向，每個裝置最後 20 則訊息，沒有比 7 天更舊的，並隨裝置的名冊項目一起刪除。它保存對等端文字的全文。4,000 字元的簡報只用來提供脈絡。塔台訊息若超過 196,608 個 UTF-8 位元組，會在送出前被拒絕。

</details>

#### 塔台為誰送

裝置的答案從不進入塔台 run，所以為本機 session 把工作送給裝置的塔台，必須發出一個請求，否則這裡沒有人拿得到答案。帶 `device` 與 `reply: true` 而沒有 `for` 的 `tower_send`，取請求者本身：在執行取走的事件之中，向該執行送出期望答案的 `call_tower`（`reply=expected`，來自程式寫的標頭）的那一個 session，當它是存活的主 agent 時（自 0.58.2 起是這台電腦上任何工作區的，不只這個塔台的；見下）；結果會這樣說（「The answer will come to <main> directly (the main that called you for this)」）。

<details>
<summary>細節</summary>

兩個請求者、本身是聊天者或已消失的請求者、不期望答案的呼叫、老闆事件，以及 `reply: false`，都不綁定任何東西；帶 `reply: true` 時，結果會說沒有綁定任何 session（帶 `reply: false` 則什麼都不加），而答案到達隊友 run，所以塔台不承諾它做不到的轉送。`for` 仍然優先；它指名工作區的一個主 agent，或這台電腦上另一個工作區、向這個 run送出期望答案的 `call_tower` 的主 agent。

來自另一個工作區的請求者或 `for` 只由那個呼叫綁定：server 從同樣的事件讀出請求者，對照 broker 與 Herdr 的 pane token（`sb_role=main`）檢查它，並對這個 run裡沒有呼叫過這個塔台、在這個工作區之外的 session 拒絕 `for`（這個工作區的主 agent 不需要呼叫）。請求者只依 session id 查找，絕不依名稱。請求記在塔台的工作區底下、該 session id 之下，而持有者依 id 把答案提供給該 session，所以投遞中沒有任何東西依賴工作區相符。請求只能用一次，24 小時，綁定被詢問的裝置，並在裝置被撤銷時隨它一起丟棄，如前。

</details>

#### 給主 agent 的回覆

`caps` 是每個持有者在每次串流開始、它的 build 改變時，以及每小時送出的全團隊訊息：它接受的功能（`tower.awaitsReply`、`tower-reply`）；超過 2 小時的視為沒有。帶 `for` 的 `tower_send`（見上）對 `caps` 裡沒有 `tower.awaitsReply` 的裝置送出一般的 4 欄位 `tower`，對有的則送出以請求 id 為第五欄位的 `tower`；工具的回答說明是哪一種。帶請求 id 的訊息在它的標頭裡顯示 `asks=<id>`，而隊友 run 用 `tower_send({ device, text, inReplyTo })` 回答它；不是它自己請求之一的 `inReplyTo` 會被拒絕。

<details>
<summary>細節</summary>

不給 `reply` 的 `device` `tower_send` 會綁定 run 唯一的請求者，也就是呼叫它並等回答的主 agent，效果跟 `reply: true` 加 `for` 一樣；`reply: false` 是單純的通知，其結果會說沒有人會收到回答。

答案以 `tower-reply` 種類送給 `caps` 列出它的裝置，否則送一般的 `tower`（在 relay 以 `unknown-kind` 拒絕這個種類時也是；每個裝置每小時記錄一次）。提出請求的電腦只對來自那個裝置、開啟且未使用的請求，才把 `tower-reply` 當成回覆，關閉該請求，並透過 `straw-boss/link` 把它提供給提出請求的主 agent，後者持有它直到閒置，再把它以帶 `triggerTurn` 的 `straw-link` 訊息放進它的 session，在經過驗證的標頭底下加上 `kind=link_reply` 與 `for=<tower>`；如果這個請求是某個連結等待事項的，標頭還會加上 `wait=L<n>`，這則回覆會關閉那個等待事項（0.81.7）。那個主 agent 隨後以回覆裝置的等級執行一個遠端輪次。

忙碌中的在線主 agent 會一直保有這個提供（每 30 秒再提供一次），直到它的請求過期（24 小時）。已經消失、或已不再是它分頁主 agent 的主 agent，會把回覆交給[等待路由器](#裝置之間的等待)，當作對它請求的回答；要連續一分鐘查不到該主 agent，才會交給路由器。在這之前，完整回覆留在收件匣，只要又看見該主 agent，不論在哪個工作區，就會把回覆交給它。broker 的清單可能一時漏掉在線的工作階段，所以路由器之後若在網路上看到原主 agent 或其接手者，會把回覆交給它。回覆到了一分鐘以上、兩次查看都沒找到人，才交給值守主 agent，沒有值守主 agent 就以通知交給工作區塔台；兩者都沒有便維持未結，每分鐘再試。回答不會變成老闆清單上的卡片；舊版已放上去的也會移除。沒有路由器時（server 不跑塔台的電腦）沿用舊規則，5 分鐘後交給隊友 run。對較舊的 build 不會丟掉任何東西：請求以一般 `tower` 回來並得到隊友 run。

**無人值守盒子的回條。** 盒子上的隊友 run 若取走一則帶請求的訊息，結束時（完成、當掉、逾時、退出）卻沒有回答，盒子的 server 會用程式寫的文字和該 run 自己的 `tower_done` 筆記回答這個請求。帶請求的訊息若等了 10 分鐘還沒有 run 開始，或它的塔台開不起來，每則訊息、每種理由會送一則 `notice`，其第四欄 `ref` 指出這個請求（給 `caps` 列出 `notice.ref` 的 build）。在提出請求的電腦上，這樣的 notice 會以程式寫的 `kind=link_notice` 行送到提出請求的主 agent；請求仍然未結。

**`boss_server` 與重啟限制。** 隊友 run 的 `boss_server` 依它的種類被拒絕；對任何執行，server 自己守著每分鐘一次重啟的限制，所以兩個 agent 同時要求也不可能都通過。

</details>

#### 控制者的工作隨它的 dispatch 結束

在 `dispatch` 認領的隊友 run，在它的裝置離開團隊或降到 `dispatch` 以下時（連續兩個 tick，而且只在持有者能讀團隊名冊時），由監看者 quit，原因寫在結束通知裡。隊友 run 在 `dispatch` 開啟的主 agent（路由保留執行的等級；沒有等級的列算作 `dispatch`）由 `revoke.ts` 每 15 秒對照名冊與政策檢查，裝置已不在或低於 `dispatch` 的主 agent，會像 `boss_close_main` 那樣被要求 quit，忙碌時再次被要求，並在它 quit 時連同它的路由一起放掉；團隊的管理員會被告知一次它仍在執行、一次它已結束（[規格](specs/2026-11-05-link-shared-box.md)）。[工作者](#為裝置開啟的工作者)以 `interrupt` 被要求，所以正在工作的會中止它的這一輪。

<details>
<summary>細節</summary>

**當機與限制**沿用本機 run的（閒置下來、20 分鐘、10 分鐘內三次失敗暫停服務），依裝置分別計算。

**線路格式。** `caps`、5 欄位的 `tower` 與 `tower-reply` 在 `src/link/kinds.ts` 與 `tests/link/vectors.json` 裡（Straw Link 規格的 **Message kinds** 表有這些列）；straw-relay 帶有同樣兩列與一份向量的副本，並先重新部署。

</details>

### 無介面的 run

在 `config.json` 設 `towerRuns.headless: true`（0.85.0 預設關閉；關閉時就是 0.84.0）後，每個塔台 run 都是 sb 伺服器的 `pi --mode rpc` 子行程，不佔窗格、不經 Herdr：事件 run、老闆對話、主塔台 run 與 ally run 都一樣（docs/specs/2026-11-23-lite-b2-d-e-f.md §4、docs/specs/2026-11-23-f-entry.md）。在 main 自己窗格裡和它對話的方式完全不變。

**啟動。** 伺服器用它 `PATH` 上的 `node` 執行 `pi` 背後的真實檔案（Windows 上是 npm shim 指向的 JS，不經 `cmd.exe`），有設 `towerRuns.pi` 就用它；工作目錄是工作區的 checkout，先過 `assertSettingsSafe`。run 的環境變數拿掉 `STRAW_BOSS_*`、`HERDR_*`、`PI_SUBAGENT_*` 與 `PI_INTERCOM_SESSION_ID`，再加上 32 位十六進位的 `STRAW_BOSS_RUN_NONCE`。認領時要帶伺服器 spawn 出來的 PID 和這個 nonce，其他認領一律拒絕。stdout 是 RPC（只以 LF 分行），stderr 寫到 `tower/<ws>/runs/<run8>.stderr`（256 KB，保留最近 20 個 run 或一天）。

**只有伺服器會寫 run 的 stdin**，而且只寫 `abort`、`extension_ui_response` 和 `get_state`。老闆的話透過 run 的 extension 以 `straw-tower` 訊息交給模型，從不當成 pi 的輸入，所以開頭是 `/` 或 `!` 的一行只是文字。run 的 `select`、`confirm` 或 `input` 會在 viewer（`/yes N`、`/no N`、`/pick N`）和這台電腦的網頁上等老闆回答；網頁只用按鈕和打字回答（`door: page`），配對的裝置永遠收不到。無介面 run 的 `link_request` 和 ally run 受管制的呼叫，都是伺服器自己開的對話框：老闆答應，或 `forward` 請求由寄件裝置答應，就記下一筆 Allow，綁定那個 run、那次呼叫和核准的內容。run 認領之前，pi 問的專案信任問題也這樣問，答應只對那個 run 信任該資料夾。對話框沒人回答，60 秒後取消；這台電腦開著網頁時改為 10 分鐘，禪會把它排成卡片（核准一律 10 分鐘），核准因此視為不准。

**結束。** 沒有 `tower_done` 就退出的 run 立刻記為 `crashed`，它的事件放回佇列並加上標記。30 秒沒有輪詢的 run 會被殺掉：殺它的行程群組，Windows 上用 `taskkill /pid <pid> /T /F`。重啟時先排空：不再開新的 run，每個還活著的 run 最多有 60 秒收尾，然後關掉 stdin；沒拿走的事件留在佇列，老闆對話在老闆下一句話時接續同一個工作階段。

**服務與 viewer。** 服務不需要分頁：主塔台的轉送、ally 喚醒和控制端的開啟都不開分頁。session 的 `ensure-tower`（升格、main 呼叫塔台、單打 `/boss tower`）在有人值守的裝置上會要一個 viewer：開一個分頁，只打一次 `exec node "<cli.mjs>" prompt …`（Windows 上加 `; exit`），而且只限這次呼叫開出分頁後一分鐘內、viewer 第一次輪詢之前（typegate.ts `onceGate`）。viewer 結束時窗格跟著關，服務則在沒有分頁的情況下繼續。沒有東西等老闆時 viewer 也會關，依 [pane 何時關閉](#pane-何時關閉) 的規則（老闆 2026-11-28 的決定；0.113.0 以前 viewer 會留到它自己結束）：這時紀錄寫上 `stowed`，這樣的 viewer 會在塔台有卡片開啟時，或在 run 或隊友 run 啟動之前，以新的 viewer 回來，照上面的方式只打一次，而且只在有人值守的裝置上（towerstow.ts `reopenGate`）。老闆自己結束的 viewer，或從來沒有 viewer 的服務，不會得到分頁；之後一般的 `ensure-tower` 也不會替沒有分頁的服務開 viewer（0.116.3 起，towerstow.ts `viewerGate`；曾有一次在閒置關閉後 0.2 秒開出，35 秒後又被關掉），只有頁面上的 **Open viewer** 會開；viewer 重開不成時不會擋住 run（`tower-unstow-failed`），主塔台的 viewer 和工作區的最後一個 pane 都會留著。

**viewer** 就是塔台提示，輸入列上方多了 run 的即時文字：`│` 是助理的文字，`▸` 與 `✓`/`✗` 是工具，`·` 是 run 的狀態，`?` 是對話框；每一行都在伺服器清掉跳脫序列，viewer 再清一次，也沒有一行會被讀成卡片。單獨打的一行可以是 `/stop`（伺服器寫入 `abort`；老闆的下一行等 run 閒下來才送）或 `@<workspace> <text>`：老闆的話直接送到那個塔台，用 id 或完整標籤指定，子工作區送到它的上層；主塔台的佇列和詢問都看不到。貼上的文字從不算指令或指定對象。主塔台的 viewer 會列出每個 run 的對話框（自己的排前面），也會顯示被指定的塔台的 run：開始時一行 `↳`，每則講完的訊息一行 `[label]`，結束時一行 `✓` 或 `✗`；別的塔台有等待卡開啟或關閉時，它的卡片檢視會重讀一次。老闆在 viewer 打的話以 `door: viewer` 排入佇列，在這台電腦的網頁上打的以 `door: page` 排入。

**主塔台會暫放通知。** 主塔台的 `tower_send` 若是 `reply: false`、沒有 `relay=boss`，而目標工作區沒有服務也沒有加入的 session，就什麼都不開：它在那個工作區的佇列寫一則安靜事件（同樣的文字會取代上一則），主塔台頁面上那則詢問顯示 `parked`，下一個在那裡執行的 run 會把它拿走。只有安靜事件的佇列不會喚醒 run，這些事件也不會過期。

**網頁。** 塔台的通訊在紀錄最後一筆之後，以純文字顯示 run 正在寫的訊息，每台裝置都看得到。還沒有 viewer 時，終端機分頁會說 run 是無介面的、要看通訊；塔台頁面上的 **開觀看分頁** 會要一個（`ensure-tower` 帶 `view`，只限這台電腦的網頁）。這台電腦的網頁會在輸入框上方列出 run 的對話框，核准會標成核准。主塔台頁面的輸入框和 viewer 一樣接受 `@<workspace> <text>`（`@@` 送出字面上的 `@`），每張詢問卡都連到該塔台的通訊。`+` 前面的對象按鈕替這一頁的每一行挑一座塔台（提示文字會說明）；直接送出後仍留在主塔台頁面，並留一行連到那座塔台通訊的說明。禪的 run 卡片和對象挑選在[禪中的無介面 run](#禪中的無介面-run)。ally run 是塔台上的一個小標籤，沒有窗格列。

**開關打開後還沒有的：** `/to` 和 `/runs` 還沒做，主塔台的 viewer 關掉時主塔台會像分頁關掉一樣結束，Windows VM 和 box 也還沒跑過。

## 診斷（doctor）

agent 需要的工具看似不見了（`subagent`、`intercom`、`todo`、`MonitorCreate`）時，doctor 先說出是哪一種故障，免得有人繞過它：**H1**，它的套件在這個程序裡什麼都沒載入（`/reload` 治不好程序自己保留的狀態：交接給新的 session）；**H2**，套件註冊了工具，但某個擴充套件的 `setActiveTools` 把它排除了（`/boss doctor fix` 會讓它重新啟用）；**H3**，pi 裡它是啟用的，但 provider 沒有把它呈現出來，這只有直接呼叫那個工具才分得出來。**過期**的載入，也就是程序執行的 pi-herdr-agents 或 pi 比已安裝的舊，會一併回報。

**它讀什麼。** 每個角色預期 settings 所列套件的工具：main、chatter、train 和尚未加入的 session 預期六個 `subagent*` 工具、`intercom`、`todo` 和 `MonitorCreate`；塔台預期後三個（它不執行 subagent）；子代理預期以上全部再加 `caller_ping` 和 `subagent_done`，扣掉啟動時被拒絕的（`PI_DENY_TOOLS`）。工具沒有註冊，或註冊為 `direct` 卻沒有啟用，就算缺少；`deferred` 工具不必啟用也能取用。pi-herdr-agents 每次載入都寫一個載入戳記（`globalThis[Symbol.for("pi-herdr-agents/load-stamp")]`：它的版本、根目錄和 HEAD、Maestro 的 build、時間、世代，以及載入拋錯時的 `failed`），doctor 拿它和 settings 的 pin 及安裝目錄的 HEAD 比對。

**在 session 裡。** `sb_doctor`（已加入的 session 和塔台，與其他網路工具相同）和 `/boss doctor`（窗格裡每個不是子代理的 session）回報結論、缺少的工具及其狀態、戳記、pi 版本和模型。每次 session 開始（啟動、`/reload`、new、resume、fork）後的第一個回合，窗格裡每個不是子代理的 session 都做一次同樣的檢查：缺少預期的工具時，它顯示警告，並在那個回合加入一則訊息，說不要用一般窗格繞過它，要執行 `sb_doctor` 並交接。子代理不會收到這則訊息：它的工具由啟動方式決定（角色的工具清單會略去 `intercom`、`todo` 或 `subagent`；自動結束的啟動沒有 `subagent_done`），由父代理監看，而被叫去交接的子代理還沒開工就停了（2026-11-26）。

**宿主。** 報告會寫出子代理宿主是誰：sb 的（`active`，附上 已安裝的 Maestro 版本與路徑）、`stood down`（是誰、從哪裡註冊了 `subagent`）、`off`，或 `failed to load`。在 sb 的宿主下，各角色預期的是 pi-straw-boss 的五個工具，而不是 pi-herdr-agents 的六個。doctor 會提醒：補充指示和 sb server 需要 pi-intercom，派工則不需要。

**從 shell。** `cli.mjs doctor --session <id|prefix|pane> [--json]` 檢查另一個 session，例如工具不見的那一個。它讀不到那個程序，所以讀得到的都讀：用 pi 自己的 loader 對同一個資料夾和 settings 做一次新的載入（在一個沒有該 session 的 Herdr、subagent 和 intercom 環境變數的子 `node` 裡），錯誤就是 pi 的錯誤；session 檔，找出 pi 程序啟動後 provider 回答「No such tool available」的預期工具；以及 Herdr 裡的窗格，拿它的 pi 啟動時間對照 pi-herdr-agents 的安裝時間。新的載入有、session 卻被拒絕的工具就是 `H1-or-H3`：故障在那個程序裡，在它裡面執行 `sb_doctor` 就分得出是哪一種。健康時結束碼是 0，有故障或無法查看時是 1。

## 工具

Straw Boss 給 agent 一組工具（`boss_*`、`tower_*`、`call_tower`、`board_*`），也給老闆 `/boss` 斜線指令。哪個 session 可以呼叫哪個工具，取決於它的角色。表格列出每個工具適用於誰、做什麼，再列出每個 `/boss` 指令。

主控可以呼叫 `tool_search {query:"boss_fork"}`，下一輪就能用 `boss_fork`。有 pi 內建的搜尋工具時，sb 會按需載入 `boss_fork`、`boss_rotate`、`boss_duty`、`sb_ward`、`sb_doctor`、`link_request`、`link_job`，以及非整合員的主 agent 用的 `train_car`。sb 在提示詞、通知或工具結果裡要求使用哪個工具，就會載入那個工具。如果通知在一輪進行中送達並載入工具，通知會註明下次呼叫模型時就能用。常駐主控和已連線的無人值守裝置一開始就有 `link_job`。子代理若會自動結束，sb 啟動時不會替它加上 `tool_search` 或 `link_job`，但通知仍可載入 `link_job`。角色改變後，有些工具可能就搜不到了。沒有搜尋工具時（例如塔台執行任務時），session 保留原有的工具。

`call_tower {why:"help"}` 和 `pool {action:"help"}` 只會傳回用法，不會送出訊息或喚醒任何人。`pool {action:"help", topic:"done"}` 只列出 `done` 的用法。工具拒絕呼叫時也會附上相關說明。在命令列上，子指令前後都可以加 `-h` 或 `--help`，程式會印出用法並以結束碼 0 離開。`--` 後面的旗標則交給要執行的程式。

<details>
<summary>細節</summary>

| 工具 | 誰可以用 | 做什麼 |
|---|---|---|
| `boss_promote` | 分頁裡沒有主 agent 或火車的聊天者 | 成為這個分頁的主 agent；分頁已有存活的主 agent 時會被拒絕。`topic`（名稱、範圍、repos）提議它的主題，由塔台記下（見[主 agent 的主題](#主-agent-的主題)）。 |
| `boss_watch` | 分頁的主 agent 與火車（聊天者、塔台、隊友的輪次，以及塔台執行關閉時都不行） | 請 sb server 盯著網裡的一個單位（`key`、`quiet`、`idle`、`until`、`stop`；不給鍵就列出盯守），在需要時喚醒你（`everyChange: true` 也通知進度）：每個盯守每分鐘最多一則、只送最新狀態、每小時 12 則，你在工作時等這一輪結束再送（見[盯守](#盯守)）。 |
| `boss_pair` | 分頁的主 agent 與火車（聊天者、塔台與隊友的輪次都不行） | 派工前把一個 worker 和一個 reviewer 配到審查串 `T<n>` 上（`worker`、`reviewer`、`rounds` 1 到 3，預設 3，以及可選的工作項目 `item`：todo 的 uid 或 `<session8>#<id>`）；主 agent 先派出 worker，等它第一次貼 `review` 才派出 reviewer（見[審查串](#審查串)）。 |
| `boss_open_main` | 塔台與專案統籌 | 統籌只能為自己的專案開啟協調者，可用 `request` 交付新工作，或用 `pool` 交付已持有的派工。塔台可以在自己的工作區開一個新分頁，以新的 pi 作為它的主 agent，交給它一個沒有任何 session 擁有的請求，每個請求一次（見[開啟主 agent](#開啟主-agent)）。帶 `role: "train"` 時開啟火車；在 sb server 的執行裡帶 `role: "integrator"` 時，把車廂單送給專案唯一的整合員，沒有在跑的就開一個，當成塔台自己的主 agent。`topic`（名稱、範圍、repos）是新主 agent 的主題，塔台在交接之前記下（預設：標籤與它開啟所在的資料夾）。 |
| `boss_close_main` | 僅塔台 | 要求這個工作區的主 agent（依 intercom 名稱或 session id）像 `/boss close` 那樣 quit：這個塔台開啟的、交接過且接班者已活著的，或已送出收工里程碑（`boss_wrap`）且之後沒再做事的（下一輪、自己關閉失敗，或不是同一個 pi 在同一窗格的啟動，例如 `pi --session`，都會清掉這個標記），不論是誰開的。帶 `pane` 時關掉一個死掉的 agent 窗格（pi 不在、停在空的 shell、沒有 session），只關窗格（分頁空了由 Herdr 關掉）；兩者都不帶時列出這些窗格。對老闆開啟又沒有交接的主 agent、另一個工作區的主 agent、Herdr 回報在工作中的，以及正在進行一輪、有排隊訊息、有對話框、有 monitor 或有子 agent 在跑的，以及沒有交接的值守主 agent（只有老闆能關），都會被拒絕；有活著的 pi、塔台的、另一個工作區的，或正在開啟或救回的窗格也會被拒絕（見[關閉開啟的主 agent](#關閉開啟的主-agent) 與[關閉交接過的主 agent 與死掉的 agent 窗格](#關閉交接過的主-agent-與死掉的-agent-窗格)）。 |
| `boss_close_wrapped` | 值守主 agent | 要求這台裝置上任一工作區、已送出收工里程碑（`boss_wrap`）卻還開著的主 agent quit，走 `boss_close_main` 用的同一條關閉通道（老闆 2026-12-02）。沒送過里程碑的，以及正在進行一輪、有排隊訊息、有對話框、有 monitor 或有子 agent 在跑的，都會被拒絕。跟網路工具一起註冊，只對值守主 agent 啟用。若帶 `request: true`，則只有專案統籌能請本專案的一位協調者執行 `boss_wrap`；請求本身不會關閉任何工作階段。 |
| `boss_revive_main` | pi 塔台與本機塔台執行（盟友執行與總塔台沒有） | `list` 列出工作區裡有角色紀錄的 main 與火車及其狀態（`dead`、`quit`、`live`、`stale` 等）；`revive` 依 session id、8 個字元以上的 id 前綴或名稱，附一行理由救回其中一個：同一個 session 開在新分頁，回來的是它自己。聊天者、塔台、替隊友裝置開的 main、活著的 session、沒通過檢查的檔案、別的工作區的 session、寄件者或工作區已達上限、整合關閉或專案已有整合者時的整合者、已試過一次的死亡、最近 24 小時內救回失敗過的 session、交接過的 main，以及 24 小時內的第三次救回，都會被拒絕（見[救回死掉的主 agent](#救回死掉的主-agent)）。 |
| `boss_handover` | 分頁的主 agent（聊天者、火車、塔台、替隊友裝置開的 main 與隊友的回合會被拒絕） | 為 session 輪替開出自己的接班者：工作區裡的新分頁，一個用它的名稱與種類、第一則提示會指出 `handoff` 檔與要匯入的待辦清單（若有）的 pi；一次只能有一個活著的接班者（見[主 agent 自己交接](#主-agent-自己交接)）。 |
| `boss_rotate` | 分頁的主 agent（聊天者、火車、塔台、替隊友裝置開的主 agent 與隊友的回合會被拒絕） | 安排在回合結束後於同一個 pi 程序與窗格開新 session。先只帶 `reason` 取得工單提醒，再加 `brief {plan, next}` 或已存在的 `handoff` 檔案。已驗證的執行中工作可以跟過去；監看項目或無法驗證的工作會擋下輪替。適用條件、交接與復原見[主 agent 自己輪替](#主-agent-自己輪替)。 |
| `boss_rule` | 分頁的主 agent 與塔台（聊天者和隊友的回合都拒絕；子 agent 沒有這個工具） | 記下老闆說的規定或偏好（`add`）、解除規定或偏好（`lift`）、刪除誤記的偏好（`withdraw`）、請 sb 用自己的卡片問他（`ask`）、聲明某個動作符合他說過的例外（`except`），或列出來（`list`）。server 會拿引用的話和他打過、答過的內容比對（見[老闆的規定](#老闆的規定)）。 |
| `boss_wrap` | 種類為協調者、整合員或發布者的分頁主 agent（常駐主 agent、聊天者、火車、塔台、替隊友裝置開的主 agent、隊友的回合都拒絕） | 替做完的主 agent 收工（`summary`）。未完成的待辦全都在等待時，同一個呼叫會[把它掛起](#閒置主-agent-的收工)，等待結束再重新打開；`park` 可以另外指定時間。只有在使用者要求時，主 agent 才能用 `mode` 儲存或保留未完成的個人待辦。一般收工時，每個待辦都已完成或刪除、它也沒有東西在跑時，工作池中還沒人認領的項目，`until` 還沒到的列入摘要，其餘的問老闆；其餘情況由自動模式或無人值守的裝置直接核准，或在面板裡問老闆；核准後把摘要當作 `milestone` 送給塔台、清掉看板，再像 `/boss close` 一樣關閉（見[閒置主 agent 的收工](#閒置主-agent-的收工)）。 |
| `tower_list` | 僅塔台 | 每個工作區的塔台，沒有塔台時則是它的主 agent 或聊天者：`reach`、狀態、主塔台與自己的標記，以及每個分頁的主 agent 與聊天者的名稱（見[塔台之間的交談](#塔台之間的對話)）。 |
| `tower_send` | 僅塔台 | 在標頭之下送一則訊息給另一個塔台（工作區 id 或完整標籤，預設是其他每個塔台）；帶 `device` 時，經 Straw Link 送到隊友電腦的塔台（[連線持有者](#straw-link跨電腦的塔台連線持有者)）；沒有塔台的工作區透過它的主 agent 觸及，否則透過它的聊天者。`reply` 說明是否期望答案。在主塔台的執行裡它只接受 `workspace` 與 `message`（它會開啟那個工作區的塔台），而在工作區塔台的執行裡，`head: true` 加 `inReplyTo`（請求 id）回答主塔台（[主塔台](#主塔台)）。在塔台 run裡，`for`（工作區裡一個還活著的主 agent；搭配 `device` 和 `reply`）把裝置的答案送給那個主 agent（省略時，server 取為這件事呼叫塔台的那一個主 agent；[塔台為誰送](#隊友-run)），而在隊友 run 裡，`inReplyTo`（請求 id）回答對主 agent 的請求（[隊友 run](#隊友-run)）。 |

| `tower_reply` | 僅塔台 run（不含主塔台） | 以塔台的標頭，用 intercom 名稱或 session id 回答一個本機 session（主 agent 或聊天者）。`reply` 說明是否等待答案；`basis` 在自動模式下指出對 blocked 的 `call_tower` 的回答依據什麼；`forward` 把車廂單（[合併火車](#合併火車)）或 route 呼叫的工作（[主 agent 的主題](#主-agent-的主題)）照原樣送出，標上寄件者。 |
| `tower_done` | 僅塔台 run | 以一份給下一次執行的交接筆記結束這次執行：每行一項，1 到 1,200 個字元。`wakeAfter`（5 到 240 分鐘）要求一次後續執行，只限本機 run。老闆在執行裡時，執行不會結束（[執行中的老闆](#執行中的老闆)）。 |
| `board_read` | 塔台、主 agent；聊天者只拿到 `towers` 區段 | 工作看板：`list` 每位主 agent 一行，並列出各區段筆數；`query` 篩選這些行，`detail` 讀一位主 agent 的檢查清單。用 `only` 選區段：未結的 link 等待、`towers`（每個分頁的主 agent 與種類、這個工作區的塔台、主塔台、其他塔台；0.83.0 之前是 `boss_status`）、`logbook` 區段（sb 為塔台記下的里程碑與報備）、`lines`（這台電腦的[資源隊伍](#資源排隊)，遠端回合裡沒有），以及主 agent 的審查串；`thread` 讀一個串的貼文；`only: "waits"` 只回傳 `waits` 區段，`wait: "L<n>"` 只回傳一個等待，以 JSON 形式（見[工作看板](#工作看板)）。 |
| `boss_snooze` | 已加入且不是塔台的 session（只有分頁的主 agent） | 延後停滯提醒；延後整個主 agent 時，也延後長時間執行提醒：`why`，加上 `for`（`30m`）或 `watch`（一個 `boss_watch` 鍵，直到它下次變化）；`todo` 只延後一個 todo。它在 0.134.0 取代了 `board_set`；主 agent 的看板行由它的 todo 清單而來。 |
| `link_request` | 設好 Straw Link 的受管電腦上的每個 session（session 啟動時決定），以及本機塔台 run | 以一個理由請求一個 Straw Link 動作（create、invite、invite-unattended、join、trust、leave、remove、role、rotate）。老闆在一個顯示動作、每個引數、理由與這個 session 的對話框裡核准每一個；沒有任何東西會未經詢問就執行。在無人值守裝置上與遠端輪次裡會被拒絕。 |
| `call_tower` | 已加入的 session 與塔台 | 在標頭之下送一則訊息給這個工作區的塔台，或依 id 或完整標籤送給另一個工作區的。沒有塔台在跑時會開啟塔台分頁。`why`（在 pi 裡必填：`milestone`、`shared`、`blocked`，或 `route` 搭配 `route`，也就是主題之外那件工作所在的 repository）寫進標頭。`reply`（預設 true）說明是否期望塔台回答。`boss`（搭配 `why: blocked`）是只有老闆能做的決定，在本機主 agent 的面板裡問（見[主 agent 呼叫塔台時](#主-agent-呼叫塔台時)）。sb 把 `milestone` 或 `shared` 呼叫記進帳本，只照[帳本](#帳本)說的時機喚醒塔台。 |
| `boss_duty` | 分頁的主 agent（聊天者、火車、塔台與子 agent 會被拒絕或沒有這個工具） | 設定主 agent 的種類：`coordinator`、`integrator`、`releaser` 或 `standing`，附一行理由（至多 200 字元）。整合關閉時不提供 `integrator` 與 `releaser`。卸任專案統籌時，`to` 指定一位本機協調者接手剩餘工作。還有未完成的 `train` 待辦時，不能從 `integrator` 切換出去；Straw Link 遠端輪次也不能切換種類。寫入種類項目、重新 brief（一次 steer，帶完整的新角色 prompt；system 段落不變）、發佈 `sb_duty`，並記到塔台的摘要裡。 |
| `boss_rename` | 已加入的 session，不含塔台 | 把 session 的名稱（`pi.setSessionName`）設成描述它目前工作的短語，去除空白，至多 40 字元（分頁標籤放得下 16 個）。網與 GUI 依名稱顯示 session，而主 agent 用它來標示它的 Herdr 分頁（和 pi-auto-tab-name 一樣截成 16 字元，所以那個擴充在載入時，會把標籤當成自己的，並在壓縮之間把它當成選定的名稱保留）。主 agent 自己重新命名分頁，是因為 pi-auto-tab-name 不動別人標示過的分頁，例如老闆命名的分頁，或塔台帶著標籤開啟的分頁；聊天者不動它的主 agent 的分頁。主 agent 的 prompt 讓它在工作轉向另一個任務時呼叫這個。塔台沒有這樣的工具：網依它的名稱認出它。名稱若是塔台或列車分頁的標籤（塔台圖示、主塔台圖示、`train <MMDDx>`）會被拒絕：還原之後，證明角色的就是這個標籤。 |
| `boss_broadcast` | 已加入的 session 與塔台 | 在標頭（指名每個收件者）之下，送一則訊息給某個範圍內的每個其他 session。`tab`、`workspace` 與 `towers` 只觸及加入網的 session（Herdr 裡幾乎每個 pi，不含子工作區的 session；`towers` 透過主 agent 觸及沒有塔台的工作區，否則透過它的聊天者）；`all` 觸及這台機器上每個 pi session，不論有沒有加入（用於像是要去睡覺之類的通知）。預設 `workspace`。塔台對其他塔台用 `tower_send`。 |
| `boss_server` | Herdr 裡每個有畫面且已加入的 session | sb server 的 `status`（它關著時也可以）、`logs`，或附理由的 `restart`（見 [sb server](#sb-server)）。遠端輪次裡不可用。 |
| `sb_doctor` | 已加入的 session 和塔台 | 這個 session 自己的工具和載入：它的角色預期的工具、各自有沒有註冊和啟用、pi-herdr-agents 的載入戳記對照安裝的版本，以及結論（H1、H2、過期、健康）和該做什麼；見[診斷（doctor）](#診斷doctor)。 |
| `thread_post`、`thread_wait` | 主 agent 配成對的子 agent（從第一次執行起啟用；其他子 agent 會拿掉） | 在審查串上貼文（`to`、`tag` 為 review、fix、done、blocked 或 note、`text`、`refs`），以及等待點名你的貼文或串的關閉（見[審查串](#審查串)）。 |
| `tower_memory` | 僅本機塔台 run | 保存比執行活得更久的東西：長期指示或決定，須是執行取走的某則老闆訊息的逐字引用（server 會檢查），撤銷一條用同樣的證明，以及塔台自己的等待事項（add、resolve、drop；給老闆的等待事項是一張有欄位的卡片，見[塔台記憶](#塔台記憶)）。隊友 run 會被拒絕。見[塔台記憶](#塔台記憶)。 |
| `boss_topic` | 分頁的主 agent（只在主 agent 身上啟用） | 顯示它的主題、改寫名稱或範圍，或縮小 repos；它沒有的 repo 會被拒絕，並附上請塔台處理的 `call_tower` 參數（`why: blocked`，不帶 `route`），只有塔台能把主題改大（見[主 agent 的主題](#主-agent-的主題)）。 |
| `tower_line` | 塔台與本機塔台 run（隊友 run 和主塔台除外） | 調整一條[資源隊伍](#資源排隊)：`line`、`op`（`order`、`pause`、`resume`、`width`、`cap`、`yield`、`suggest`、`drop`、`remove`），以及該 op 需要的參數（`entry`、`before`、`entries`、`why`、`until`、`width`、`cap`）。不呼叫它，隊伍也會自己往下交接。 |
| `tower_topic` | 塔台與本機塔台執行（盟友執行和總塔台不行） | 為它工作區裡的某個主 agent 記下主題（`main`、`name`、`scope`、`repos`、`removeRepos`、`why`）：確認暫定的主題、改寫它，或在交給這個主 agent 新工作、或它提出要求時擴大它。`repos` 會取代整份清單；要刪的每一項都要在 `removeRepos` 明列，附註寫進 `scope`。儲存庫名稱也可用 `origin` 網址最後一段去掉 `.git` 的名稱，比對時不分大小寫；絕對路徑的規則不變（見[主 agent 的主題](#主-agent-的主題)）。 |

| 指令 | 效果 |
|---|---|
| `/boss` | 接手成為這個分頁的主 agent，即使它已經有一個。 |
| `/boss releaser` | 整合功能開啟時，成為工作目錄所屬專案的[發布者](#發布者)；不會取代既有的主 agent，也不會授予部署權限。 |
| `/sb-rotate retry` | sb 提示時，在同一個執行環境確認同一次未完成的移交。延後重試與人工復原見[主 agent 自己輪替](#主-agent-自己輪替)。 |
| `/boss status` | 顯示 `board_read` 在 `towers` 區段列出的內容。 |
| `/boss tower` | 沒有塔台在跑時開啟這個工作區的塔台，然後聚焦它的分頁。 |
| `/boss tower -w <workspace\|head> [--answers W3] <command\|message>` | 另一個工作區的塔台，或主塔台：寫入會先詢問並指名它；見**另一個塔台、主塔台，以及回答等待事項**。 |
| `/boss send <name\|key> [--after] <text>`, `/boss stop <name\|key>` | 以老闆的身分寫給一個 session，或在其中按 Esc；見 **`/boss send` 與 `/boss stop`**。 |
| `/boss answer`, `/boss answer <name\|key> [<choice number \| text> \| --cancel]` | 列出其他 session 正在等的對話框，或透過頁面的路由回答其中一個；機密會被列出但從不回答；見 **`/boss answer`**。 |
| `/boss head [status\|retry\|parked\|deliver <id>\|drop <id>\|leave\|new\|close\|[--answers W3] <message>]` | 從任何有畫面的 pi session 與主塔台交談：訊息以老闆自己的名義送出，單獨的 `/boss head` 會建立主塔台工作區並聚焦它的分頁，而 `status`、`retry`、`parked`、`deliver`、`drop`、`leave`、`new` 與 `close` 對應 `/boss tower` 的（[主塔台](#主塔台)）。 |
| `/boss memory [-w workspace] [list\|confirm P1\|reject P1\|add standing\|decision <text>\|edit S1 <text>\|delete D1\|resolve W1 [outcome]\|reopen W1]` | 讀取並更改塔台的記憶，並回答塔台的提案；GUI 的記憶面板是同一個操作。見[塔台記憶](#塔台記憶)。 |
| `/boss rule [list\|lift R1\|undo R1]` | 列出你目前有效的規定和偏好、在所有工作階段解除一條，或收回最後一次放行、取消你沒說過的規定（見[老闆的規定](#老闆的規定)）。 |
| `/boss gui` | 在瀏覽器裡開啟整個網（任何 session；不加入任何東西）。它詢問 sb server，server 關著時會啟動，並印出 URL。`/boss gui stop` 從任何 session 停止 GUI，它會一直停著，直到下一次 `/boss gui` 或 `cli.mjs up`（`/boss close all` 不會啟動它）。`/boss gui rotate`（經確認之後）給 GUI 新的 token 與 CSRF 機密，並讓每支手機解除配對，包含 Wi-Fi 的；Wi-Fi 憑證保留。 |
| `/boss gui lan`, `/boss gui lan off`, `/boss gui lan reset` | 不經 Tailscale，從同一個 Wi-Fi 上的手機連到 GUI（[Wi-Fi 存取](#瀏覽器檢視)）。`lan` 顯示風險並在第一次執行時製作這台電腦的憑證（在你回答 **y** 之後），開啟 Wi-Fi 存取，並開啟一個帶有憑證步驟與配對 QR 的畫面；你打它顯示的數字來允許每支新手機。`lan off` 關閉監聽並忘掉這個意願；已配對的手機仍保持配對。`lan reset` 詢問是要更新憑證並保留配對，還是製作新的並讓每個 Wi-Fi 裝置解除配對。 |
| `/boss gui view`, `/boss gui view auto\|standard\|geek\|raven\|storybook\|quiet` | 顯示或設定 GUI 的預設檢視（控制 socket 上的 `gui-view`，保存在 `gui-prefs.json`）；設為自動的裝置跟隨它，自己選了檢視的裝置保留它的選擇。禪是從頁面頁首進入的模式，`zen` 會被拒絕。見瀏覽器檢視裡的**檢視：自動、標準、極客、鴉閣**。只有這個指令能設它：沒有任何頁面可以，已配對的手機也不行。 |
| `/boss server [stop\|restart [--downgrade] [reason]]` | 顯示 sb server，並在它關著時啟動它；刻意停止它；重啟它。見 [sb server](#sb-server)。 |
| `/boss close all` | 讓這個基地的塔台、主 agent 與聊天者 quit 並關閉它，否則什麼都不做。 |
| `/boss close <name\|key>`, `/boss close all <workspace>` | 在 pi 裡經確認後，讓另一個單位、小隊或基地 quit，做法是向 sb server 的 GUI post `close/unit`、`close/tab` 或 `close/all {workspace}`（頁面的 Quit 所 post 的）。只限老闆親自打：這個指令在塔台 run或隊友 run 裡會被拒絕，也沒有任何工具能觸及它。 |
| `/boss dismiss [all\|<name>]` | 隱藏已完成的子 agent（`dismiss {all}` 或 `{key}`）。 |
| `/boss park [all]`, `/boss unpark [all]` | 停放這個主 agent 正在跑的子 agent（先記錄再取消；worktree 與 commit 都留著），或恢復它們，並告訴每一個它的 monitor 與 loop 已不在；`all`：這台電腦上每個活著的主 agent，各在自己的行程裡。見[停放與恢復](#停放與恢復)。 |
| `/boss open base <dir> [label]`, `open chatter [dir]`（`open member` 仍可用）, `open main <dir> [prompt]` | 頁面的 + 基地、+ 聊天者、+ 主 agent（`open/base`、`open/member`、`open/main`，帶著和頁面一樣的 `deploy` id 一起 post；`src/bosspaths.ts`）。資料夾依 session 的 cwd 解析；沒有資料夾的聊天者是這個 session 分頁的 `{workspace, tab}`，有資料夾的是 `{workspace, dir}`。開啟請求在途中時，指令輪詢 `open/progress`；進度裡的 `trust` 依每個 id 與摘要用 session 的 select 問一次，並以 `trust/answer {id, digest, choice, answerId}` 回答（沒有 pi 畫面：留給 GUI 或終端機）。失敗會寫出 `step` 與 `reason`；沉默的 server 會說這個單位仍可能開啟。prompt 搭乘頁面送出的同一個內容，所以已配對裝置第一則訊息的閘門相同（`open` 路由、`BOSS_LOCAL`）；遠端輸入框的 `/boss open <kind> <dir> <text>` 也在任何深度被測試，因為新的 pane 會從這台電腦執行 `<text>`（`control.ts` 裡的 `localOnlyText`）。失敗像頁面一樣指出步驟（Create the base、Open a tab、Split a pane、Start the agent、…），而沒有資料夾的聊天者以它的基地的標籤來稱呼。trust 問題的 select 隨開啟結束（它的 `signal`）。 |
| `/boss link [status]`, `link decide <id> approve\|refuse` | 讀取 `link/state` 取得團隊與 `joinRequests`，並以 `link/decide` 下判決。id 是請求的雜湊，或四個以上字元的唯一開頭。核准會先在 pi 裡詢問：受管請求透過它的詞組集合的 select（`{id, pick}`；「none of these」是 `{id, approve: false}`），無人值守的透過 confirm（`{id, approve: true}`）；拒絕不經詢問直接送出 `{id, approve: false}`。`link decide` 在 `BOSS_LOCAL` 裡，因為路由拒絕已配對的裝置（`REMOTE_LINK` 只有 `state` 與 `confirm-answer`）；`link` 與 `open` 不在。詞組集合的 select 與無人值守的 confirm 都以 `hereOnly` 詢問（每個選項，`src/intercept.ts` 的 `hereOnlyOpts()`）：ctx.ui 的包裝仍會轉送恰好一個工具呼叫在跑時開啟的對話框，但已配對的裝置看得到它，卻無法回答它。其他 `BOSS_LOCAL` 指令（`gui rotate`、`gui unpair all`、`server stop` 與 `restart`）的確認以同樣方式是 `hereOnly`，而這些畫面各自在期間持有 pane 的覆蓋標記（`src/heremark.ts`），所以已配對裝置的按鍵板只對它送 Escape；`close` 仍可從已配對的裝置回答，如同頁面讓它關閉。 |
| `/boss link confirms`, `link confirm <id> allow\|deny`, `link asks`, `link answer <id> <number \| text>`, `link invite show\|cancel <hash>`, `link join cancel`, `link leave <team> [--force]`, `link create <relay> <dir>`, `link join <invite \| @file>`, `link invite <team> [unattended <device id>]`, `link trust <device> <level>`, `link role <team> <device> admin\|member`, `link remove <team> <device>`, `link rotate <team>` | 原本只有頁面能做的 Straw Link 操作，post 到 `link/confirm-answer`、`link/dialog-answer`、`link/invite-text`、`link/invite-cancel`、`link/join-cancel`、`link/leave`、`link/create`、`link/join-start`、`link/join-project`、`link/invite`、`link/trust`、`link/role`、`link/remove` 與 `link/rotate`；細節、`hereOnly` 確認，以及 relay token 與邀請文字如何不進入逐字記錄，都在*GUI 裡的團隊設定*的 **In pi** 底下。全部都在 `BOSS_LINK_LOCAL` 裡。 |
| `/boss link units [box]`, `link stop <box> <main \| handle start> [--interrupt] [reason]` | 讀取 `link/state` 取得盒子的 `units` 與 `mains`，並以 `link/unit-stop {team, device, handle, mode, reason}` 做停止，在一個指名盒子、主 agent、它的派工者與模式的 `hereOnly` 確認之後。主 agent 依名稱（不分大小寫）或它的 handle 開頭，在盒子最新的狀態列所列的主 agent 之中找出；理由至多 200 位元組。隊友寫的東西，其中的控制字元與雙向字元會以跳脫形式顯示。 |
| `/boss gui devices`, `/boss gui unpair <id\|all>` | 列出已配對的裝置（`remote/devices`）並解除其中一個或全部的配對（`remote/unpair`、`remote/unpair-all`；全部要經確認）；位址不變。 |
| `/boss server logs [n]` | server 記錄的最後 `n` 行（至多 200），如同 `boss_server logs`。 |
| `/boss doctor`、`/boss doctor fix` | 這個 session 的 doctor 報告；`fix` 讓已註冊但未啟用的預期工具重新啟用（H2）；見[診斷（doctor）](#診斷doctor)。 |

`/boss` 與 `boss_promote` 在子工作區裡不可用。

</details>

### 關閉基地

`/boss close all`（`POST close/all {by}`）只檢查發出指令的 session 所在的基地。伺服器先檢查忙碌的 pane，再詢問每個 bridge 是否有執行中的輪次、排隊的訊息、開啟的對話框或背景監看。只要有一方拒絕或未回覆，就不關閉基地。關閉前伺服器會再檢查基地，每個 session 退出前也會再檢查一次。

不在網上基地裡的 session 不會關閉任何東西；在 server 沒有回答時仍然活著的發起者，會被告知去檢查還有什麼是開著的。

## 它寫入什麼

Straw Boss 把狀態放在 state 目錄的檔案裡（先是 sb server 自己的檔案），以及 Herdr 在 pane、分頁和工作區上的 token。清單列出每個檔案或 token，以及誰寫入它。

<details>
<summary>細節</summary>

- sb server 的檔案（`server.json`、`server.lock`、`start-error.json`、`server.log`、`server.sock`），在狀態資料夾裡，或對另一個 Herdr 的 slot 是在 `servers/<hash>/` 裡，以及它的 intercom 身分 `sb-server-<8 hex>`（[sb server](#sb-server)）。
- Herdr pane token `sb_duty`（主 agent 的種類：`coordinator`、`integrator`、`releaser` 或 `standing`；其他每個角色是 `null`，關閉時清除），與 `sb_role`（`main`、`member` 或 `tower`；塔台分頁在建立後也立即被標記；為請求而開的分頁建立時帶有環境變數 `STRAW_BOSS_ROLE=main`，這讓它的 pi 自己升任）及工作區 token `tower`（塔台的 intercom session id）一起寫入，兩者每 4 分鐘更新一次，TTL 為 10 分鐘，新的 Herdr server 接管時立即再寫一次（見[新的 Herdr server](#側邊欄網檢視)），並在關閉時清除（只有那個 pane 的塔台 quit 時，會接著關閉它自己的分頁）。
- Herdr pane token `sb_opened_by`（發送者的 intercom session id，在塔台為請求開啟的 pane 上；隊友的裝置是 `link:<device id>`，塔台當成自己的主 agent 開啟的整合員是 `integ:<project>`；由它的主 agent 更新並在關閉時清除，所以開啟數量的限制只計存活的已開啟主 agent）與 `sb_open_main`（開啟者設的一次性標記，由第一個據此自己升任的 pi 消耗）。
- 在塔台的常駐 pane 上，Herdr 的 `pane.report_agent` 與 `pane.release_agent`（來源 `straw-boss`、agent `tower`、idle、以狀態作為訊息，沒有 resume 指令或 session），在塔台 prompt 於那裡執行期間，以及打進 pane 閒置 shell 的那個 prompt 的指令（[常駐 pane](#常駐-pane)）。
- Pane token `sb_order`（排序 key）、`sb_mark`（角色標籤），在子 agent 上還有 `sb_indent`（樹的分支）與 `sb_name`（子 agent 的名稱），在火車上還有緊接 `sb_role` 的 `sb_step`（它目前的步驟），以及 session 啟動的子 agent 各 pane 上的子 agent 那些 token，更新、TTL 與接管時重寫都相同；它們供給側邊欄的網檢視與下面的選用列（見[側邊欄網檢視](#側邊欄網檢視)）。sb server 會在排隊中的 session 的窗格寫入 `sb_line`，也就是它在資源隊伍裡的位置。
- 狀態資料夾裡的 `rules.json`（權限 600）：老闆的規定和偏好，只由 sb server 寫入。同一處的 `said/<session>.jsonl` 存他打的字和給的回答，保留 90 天；`rule-uses/` 存最近一天用掉的例外（[老闆的規定](#老闆的規定)）。
- 狀態資料夾裡的 `work/`（無人值守的機器）和 `remote/<device>/`（有人值守的電腦）：各件工作和它的送出者，以及送給各機器什麼、它最後怎麼說（權限 600 的檔案，[機器上在跑什麼、是誰送的](#機器上在跑什麼是誰送的)）。
- 狀態資料夾裡的 `roles/<hash>.json`，每個塔台、主 agent 或列車依 pi session 檔案一筆記錄：它的角色、pane、分頁與工作區，讓 Herdr 還原時把角色還回去；紀錄只是主張，塔台與列車要由 Herdr 列出的分頁來證明（見 [Herdr 還原](#側邊欄網檢視)）。
- 一個 pi session 項目 `straw-boss`（`tower`），讓在塔台分頁裡接回的塔台保留它的角色，以及主 agent 每次種類變更的 `{ duty, dutyFrom, dutyWhy, dutyAt }`（還原時以最後一個為準）。聊天者不為它們的角色寫任何項目：每個 session 在啟動時加入，所以 0.4.0 存下的項目（`asked`、`joined`）會被忽略。其他項目帶有 `nudged`（被要求回報的子 agent 執行），或 `closing`、`unclosed`、`resumed`、`continued` 與 `gaveUp`（被還原的子 agent 執行：已關閉、發現其實仍然開著、已交給啟動者去接回、被告知它的輪次被截斷，或已放棄），以及帶 `terminal` 的 `seen`（執行中子程序的 pane 所在的終端機）（見 [Herdr 還原帶回的單純子 agent](#herdr-還原後變成一般-pi-的子-agent)），以及 `workerRevive`（子 agent 的一次死亡與救回它的每一步：`reviving`、`revived`、`delivered`、`failed`、`skipped`；見[死掉的子 agent 會被救回](#死掉的子-agent-會被救回)）。
- 啟動者的 pi-herdr-agents artifacts 資料夾（`artifacts/<session id>/`，在 session 檔旁邊）裡的 `straw-boss-revive/`：它救回的每個子 agent 的救回通知和腳本（[死掉的子 agent 會被救回](#死掉的子-agent-會被救回)）。
- 設定團隊時：`<pi agent dir>/straw-boss/link/` 底下的檔案，以及 intercom 頻道 `straw-boss/link`（不具擁有者資格），由 sb server 與每個塔台註冊（[連線持有者](#straw-link跨電腦的塔台連線持有者)）。
- 控制頻道 `straw-boss/control`（不具擁有者資格，所以沒有擁有者）：由每個塔台與塔台開啟的主 agent 註冊，用於 `close-main` 的請求與它的答案（[關閉開啟的主 agent](#關閉開啟的主-agent)）。
- 它透過 intercom 送出的每則訊息（`boss_broadcast`、`call_tower`、`tower_send`、提醒、交給開啟的主 agent 的請求）都帶有一個訊息 id，其中含有目前行程的 nonce：pi-intercom 拒絕一個已見過、來自某個 session 卻帶不同內容的 id，而重啟的 pi 保留它的 session id。
- 每個已加入的 session 或塔台，對 Herdr 的 socket 有一條 `events.subscribe` 連線，它不帶任何有興趣的事件，只讀它的關閉（見[新的 Herdr server](#側邊欄網檢視)）。
- 塔台另外多保有一條 `events.subscribe` 連線來監看主工作區（`workspace.created`、`closed`、`moved`、`reordered`），不論有沒有 UI；它像上面那條一樣重新連線，並隨 session 關閉（[塔台之間的交談](#塔台之間的對話)）。
- 有 UI 的塔台為它的儀表板再多保有一條 `events.subscribe` 連線（pane、分頁與工作區的變動，見[塔台儀表板](#塔台儀表板)）；它像上面那條一樣重新連線，並隨儀表板關閉。
- 遠端存取開啟期間，一個 `tailscale serve` 項目（HTTPS 8443，代理到 GUI server 的遠端監聽），在它關閉或 server 停止時移除；`paired.json`（裝置配對時所用的身分、是否要開遠端，以及已配對的裝置，以 cookie 雜湊配上名稱、配對、最後看到與到期時間）在每次變更時寫入，只有在沒有東西要保留時才刪除：沒有裝置且不要遠端（遠端關閉之後的最後一次解除配對，或遠端關閉且沒有裝置），或沒有記住的身分。

  單單關閉遠端會保留裝置；在要遠端時解除最後一個裝置的配對會保留這個意願；不同的 Tailscale 身分開啟遠端會丟掉裝置；停止、接管、`/reload` 與 session 的結束都從不動它；過期的裝置在下次使用時，或讀檔時被丟棄。
- 老闆的 Mac 借出後會留下 `loan.json`；已配對手機開過通知後會留下 `push.json`，裡面有這台電腦的簽章金鑰和手機的訂閱（[把 Mac 借給 agent](#把-mac-借給-agent)）。兩個檔案的權限都是 600。
- Wi-Fi 存取被要求或曾被使用時：`lan.json`（意願、連接埠、裝置被允許時所用的 GUI token 的 SHA-256，以及被允許的裝置，以 cookie 雜湊配上名稱與時間；模式 600；只有在它沒有裝置、不要 Wi-Fi 存取且連接埠是預設的 `8445` 時才移除）、`lan-ca.json`（憑證與它的私鑰，模式 600，僅限擁有者，在 macOS 上不進 Time Machine；由 `lan reset` 取代，絕不由接回製作），以及 `lan-ca-files/`（公開的 `.mobileconfig` 與 `.crt`，按需寫入並隨憑證一起移除），在主 slot 的狀態資料夾裡；以及 `server.log` 裡絕不含代碼、cookie、token 或金鑰的 `lan-*` 行。

  在 Windows 上，兩個機密檔案放在資料夾的擁有者加 SYSTEM ACL 之下，而 `lan-ca.json` 在回讀清單上。次要 slot 一個都不寫。
- 每個分頁一個 intercom 擴充頻道，`straw-boss/tab/<hex of the tab id>`，由每個已加入的 session 與塔台註冊；頻道的擁有者（第一個加入的）只記錄主 agent，而它並不因此就是主 agent。超過 24 字元的分頁 id 會被拒絕。
- 狀態資料夾裡的 `trust/<uuid>.json`、`<uuid>.answer.json` 與 `<uuid>.result.json`（一個 700 的資料夾，檔案 600，每個都以 rename 寫入）：尚未加入網的 pi 的專案信任問題、server 的答案，以及哪一方回答了（[專案信任](#瀏覽器檢視)）。詢問的 pi 在它被決定或結束時移除它的請求與答案；server 移除行程已不在的請求、2 分鐘後的結果，以及任何寫到一半的東西。`gui.json` 帶有 `trust: 1`：sb server 讀取它們。
- 對話頻道 `straw-boss/gui/<sha256 prefix of the server's session id>`：只由 sb server 以具擁有者資格註冊（它的 intercom id 是 `gui.json` 的 `ownerSession`），並在 `gui.json` 指名一個行程存活的 server 期間，由每個 session（包含子 agent）加入；每個 session 從啟動起每 2 秒檢查一次 `gui.json`。除了對話框之外，它還帶著 session 的文件清單（pi-herdr-doc-review 的 id、路徑、顯示名稱、理由、修訂版；橋接在啟動時再向擁有者要一次清單，所以重新載入的 session 會列出開著的內容）與寄給單一文件、每個答案 id 一次的表單答案，以及按鍵板的編輯器檢查：server 問 session 的橋接 Enter 會送出什麼，而橋接以一個類別回答（空的、文字、另一個 slash 或 `!` 指令，或不明）與至多一個會結束或取代 session 的指令名稱，絕不是草稿，而且只回給 `gui.json` 現在指名、行程存活的 server。伺服器以 intercom 在當次讀取時指出的 session 所在 pane，以及橋接提供的 session 檔案，把橋接連到該 pane 上的單位。它不採用橋接提供的 pane id（啟動時的 `HERDR_PANE_ID`，Herdr 移動 pane 時會變更），所以 session 移動之後仍可連線。

塔台分頁只用無線電塔字形（U+F043B）當標籤，它的 Herdr agent 名為小寫的 `tower-<workspace id>`（Herdr 的 agent 名稱在每個 server 裡是唯一的）。

</details>

## 從 shell 使用

唯讀的探索在 Herdr pane 裡的任何 shell 都能用：

```bash
herdr workspace get "$HERDR_WORKSPACE_ID" | jq -r '.result.workspace.tokens.tower'
herdr pane list --workspace "$HERDR_WORKSPACE_ID" | jq -r '.result.panes[] | select(.tokens.sb_role) | [.pane_id, .tokens.sb_role] | @tsv'
node ~/.pi/agent/npm/node_modules/pi-intercom/cli.mjs ask --to "$TOWER_SESSION_ID" --text "<message>"
```

開啟一個不存在的塔台需要一個 pi session。

## Windows

Windows 支援是實驗性的。Herdr 在那裡的 API 是具名管道，而位於 socket 路徑的檔案（預設是 `%APPDATA%\herdr\herdr.sock`）只是一個記著 server 的 pid 與啟動時間的標記。這個套件裡每個用戶端（擴充、它的監看、側邊欄外掛）都連到 `\\.\pipe\` 後接 socket 路徑，如同 Herdr 自己的 CLI。socket 路徑的找法與 Herdr 一樣：`HERDR_SOCKET_PATH`，否則是 `HERDR_SESSION` session 的 socket，否則是 Herdr 設定資料夾裡的預設值（`XDG_CONFIG_HOME`，否則 `%APPDATA%`）。

<details>
<summary>細節</summary>

sb server 的控制 socket 也是一個具名管道。管道名稱是整台機器上每個帳號共用的一個命名空間，而守著 Unix socket 的 700 資料夾在這裡派不上用場，所以 server 在啟動時隨機為它的管道取名（`\\.\pipe\sb-<16 hex>`），並把名稱記在你個人設定檔裡的 `server.json`，由 session 在那裡讀取。另一個帳號在管道存在之前無從得知名稱，但管道存在之後名稱可以被列出，而結束的 server 留下一個任何人都能拿走的空名。

所以管道和 Unix socket 一樣使用握手（`src/server/socket.ts`，控制協定 2）：server 在啟動時抽一個新的 32 位元組機密，寫進 `server.json`（模式 600），而機密從不經過管道。用戶端以 `hello` 加一個新的 nonce 開頭；server 回答它自己的 nonce 與 `HMAC(secret, "sb-control server" + both nonces)`；用戶端檢查它，然後才連同請求送出它自己的證明（`"sb-control client"`，同樣的 nonce），而 server 只在那個證明通過後才動作。

占用已死 server 名稱的東西學不到任何可以重用的東西（它看得到 nonce，卻無法做出證明），也永遠拿不到請求；從不回答的對端花掉 hello 的 5 秒，而不是整段等待。這擋住占用已無 server 的名稱的人；它擋不住坐在用戶端與一個執行中的 server 之間、雙向轉送的行程。請求寫出之後的失敗（server 關閉了連線，或沒有在時限內回答）是「請求可能仍會被執行」：用戶端不會再送一次。

更新之後，仍在執行的行程保留它們啟動時的協定：新套件的 session 會在它的啟動時間證明那就是那個行程之後，在 server 鎖之下，以 SIGTERM 結束協定 1 的 sb server（它的 `server.json` 沒有 `proto`），並啟動一個新的：更新後的第一個 session 重啟 sb server。已經講協定 2 並有回答的較舊 server，會被平順地升級（重啟請求），絕不發訊號。

有一條規則適用於啟動 server 的每一種方式（`ensure`、session 的 look、`/boss server`、`up`、塔台的詢問、`restart` 與 `serve`），以及每個 `stopped` 標記（`stop`）：當 `server.json` 指名一個執行中卻沒有回答 hello 的行程時，不啟動 server，也不標記任何東西為已停止，除非這個套件對那個行程發了訊號並看到它離開（`launch` 與 `stopped` 標記自己檢查，不論呼叫者之前看到什麼）。

這樣的 server 被告知為放著不管，`status` 顯示它為無法連線，而 `restart`、`stop`、`up` 與塔台的詢問都以一則指名能結束它的指令的訊息而失敗（Windows 上是 `taskkill /F /PID n`，沒有視窗的行程需要 `/F`；其他地方是 `kill n`，卡住的迴圈讓它繼續跑時用 `kill -9 n`）。這條規則同樣涵蓋只是慢或卡住的 server（在 Windows 上，逾時的 hello 也要等啟動時間，所以時間還沒被快取的卡住 server 會被暫停，而不是被第二個 server 加入），而啟動時間讀到了卻不是記錄裡那個的行程（pid 之後被重用）不是那個 server。

背景檢查發現 sb server 回應慢時，只在窗格顯示一行警告。如果三分鐘後同一個 pid 仍未回應，下一次檢查失敗時才顯示完整的處理方式，而且只顯示一次。手動執行 `/boss server` 則會立即顯示完整診斷。
頁尾分別列出每個問題的失敗次數與首次發生時間，例如 `sb: server slow ×12 since 00:02`。讀取 session 清單逾時、intercom 斷線、Herdr 未回應工作區清單查詢，各自只提醒一次。檢查成功後，窗格會通知一次，並從頁尾移除對應的項目。恢復後十分鐘內再發生的同一問題視為反覆波動：只留在頁尾，持續三分鐘才會再提醒一次（附處理方式），之後恢復時也只通知一次。次數只記在目前的 pi session，重新載入後從頭計算。

在 Windows 上，依據先前快取的時間而下的暫停判定，會先重讀一次，所以之後被重用的 pid 不會被暫停，它的號碼也不會被指名。在 Windows 上啟動時間來自一個要 3.5 到 5 秒、負載下更久的 PowerShell 呼叫：拒絕握手的 server 的第一次 look 最多等它 3 秒，而在那段等待裡沒讀到的時間，會讓 server 放著不管，由 `status` 說無法讀到啟動時間，且下一次 look 會自己再讀一次（讀取在背景繼續，而且同一時間最多跑一個，所以 session 每 2 秒的 look 不會每次都啟動一個 PowerShell）。

在發訊號之前，呼叫之前快取的時間會被忘掉並重讀，而那個讀取會等到一次讀取所需的時間（15 秒，或呼叫者剩下的時間）；同一次呼叫讀到的時間照原樣使用。如果讀取在那段時間內沒有回來，或不是記錄裡的，就不發任何訊號、不啟動任何東西，也不標記任何東西為已停止；稍後的一次 look 會發現時間已讀到，然後才結束那個 server。對端在證明機密之前說的任何東西，都不會顯示在錯誤裡。

轉送需要使用者自己的帳號（存活管道的第二個實例，或在 700 資料夾裡取代 socket）。舊套件的 session（用 `/reload` 重新載入 pi）會被較新的 server 告知不相符。管道隨它的 server 結束，所以沒有檔案要移除。

行程的啟動時間沒有 Node API，而 Windows 沒有 `ps`，所以在那裡它是透過 PowerShell 的 CIM 查詢讀取的（`powershell.exe -NoProfile -NonInteractive -Command "$ErrorActionPreference='Stop'; (Get-CimInstance Win32_Process -Filter 'ProcessId=<pid>').CreationDate.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ', [cultureinfo]::InvariantCulture)"`，隱藏，15 秒限制），它對服務或提升權限的行程也不需提升權限就能回答，而 `Get-Process` 做不到。一次呼叫在 Windows 11 ARM VM 上要 3.5 到 4 秒，負載下更久，所以沒有任何東西等它：pi 在它的 session 啟動時於背景讀自己的啟動時間，失敗時在 1、2、4、8 與 15 秒後重試，並在它的生命期間保留；別的行程的時間依 PID 快取十分鐘，在那個 PID 被看見已死時忘掉，而失敗的讀取在 5 秒後再問，然後是 10、20、40，最長 60 秒。

在第一個答案之前，啟動時間是未知的，算作「無法判斷」（記錄成立）。在自己的啟動時間已知之前寫的記錄（`gui.json`、`remote.json`、連線持有者的 `holder.json`），在它到達時再寫一次；「could not record its own start time」警告只在讀取放棄或那次寫入失敗時才出現。有了啟動時間，倖存者會像在 macOS 上一樣，接手擁有者已死的 GUI，而連線持有者的記錄與鎖不再被當成被別的行程重用的 PID。比較的兩邊都透過同一個函式讀取，所以 ISO 文字只需要穩定。平衡 pane 的分離式 `node` 以 `windowsHide` 啟動，所以不會出現 console 視窗。

側邊欄外掛宣告了 `windows`。Windows 沒有 bash，所以它的啟動 hook 與動作各有一個 Windows 的孿生版本，執行 `node`（Herdr 在 `PATH` 上找得到）而不是 `run.sh`，而且因為動作 id 在各平台之間是唯一的，Windows 的動作是 `wayne930242.straw-boss.net-windows`。Herdr 在 Windows 上的外掛支援本身是預覽。

專案信任轉送（[專案信任](#瀏覽器檢視)）需要 pi 的 agent 資料夾在你的使用者設定檔之內。轉送在 `<state>/trust/` 裡的檔案，只有在該資料夾是這個使用者的真實資料夾時才被信任，而 Windows 沒有使用者 id 可以據以判斷，所以資料夾必須位於 `%USERPROFILE%` 之下（Node 回報的家目錄，展開 8.3 短檔名之後比較），那底下的資料夾對使用者是私有的。當 `PI_CODING_AGENT_DIR` 指向別處（另一個磁碟機、共用資料夾）時，pi 回答 `undecided`，並像以前一樣在它的終端機裡詢問，而 GUI 永遠看不到這個問題；`src/trust/files.ts`（`ensureDir`）是這項檢查。

塔台 prompt 以 `node "<cli.mjs>" prompt …` 的方式輸入，cmd 與 PowerShell 接受它的方式和接受 `sh` 一樣，它透過和 `status` 相同的用戶端與 server 的具名管道交談（記錄在判斷出狀態資料夾的擁有者之後才讀）。它的退出按鍵是 Node 的：raw 模式裡的 Ctrl+D 與 Ctrl+C。在 Windows 上未執行。

pi quit 之後關閉 pane（塔台的 quit、`/boss close`）在 `node` 行程而不是 `sh` 裡等 pi 的退出，所以沒有 POSIX shell 也能運作。

Wi-Fi 存取（[瀏覽器檢視](#瀏覽器檢視)）在 Windows 上運作，有以下差異。Windows Defender 防火牆會擋下未經請求的進入連線，除非有規則允許，而相符的已啟用封鎖規則會勝過任何允許規則。在私有位址上的第一次監聽，通常會問「Windows Defender Firewall has blocked some features of Node.js」；取消那個提示會為 `node.exe` 加入封鎖規則，而允許它需要系統管理員。server 自己不建立防火牆規則。

在一次不提升權限的 PowerShell 啟動中，它讀取每個所服務網路的類別、防火牆對它是否開啟，以及每條可能相符的已啟用進入規則（依程式、連接埠、位址與介面類型），然後依這個順序說明該怎麼做：適用的封鎖規則，附一條給提升權限 PowerShell 的 `Disable-NetFirewallRule -Name '…'` 指令（含萬用字元、控制字元或不可見字元的規則名稱，會從指令中省略並另外指名，改附 wf.msc 的步驟）；沒有允許規則時，附一條針對連接埠上 TCP、`LocalSubnet`、Private 設定檔的 `New-NetFirewallRule` 指令；Windows 稱為 Public 的網路，附上要在哪裡把它設為 Private。

讀取失敗時會說明狀態未知，並給出兩條指令。讀取在監聽啟動之後於背景執行，從不卡住 GUI。電腦的名稱是它的 Windows 名稱轉小寫加上 `.local`；手機無法解析它時，QR 裡的位址仍然有效。Hyper-V 與 WSL 的轉接器會被服務（僅限本機 VM）；硬體位址全為零的 VPN 轉接器，例如 WireGuard，則不會。哪些企業 VPN 轉接器會被服務，記錄在發行說明裡。

作為用戶端，Windows 瀏覽器把憑證安裝在目前使用者的「受信任的根憑證授權單位」，並把唯一一則安全性警告的 SHA-1 指紋，與圖磚顯示的那個比對（出現第二則警告就選否，並在 certmgr.msc 裡移除第一個）。

worktree reaper 仍然只支援 macOS 與 Linux。它只在 pane 的 shell 前景沒有執行任何東西時才關閉 pane，而在 Windows 上，除非有 agent 在它底下執行，否則 Herdr 的 `pane process-info` 只回報 shell，所以執行建置、server 或編輯器的 pane 看起來會是閒置的而被關閉。移除一個 checkout 也需要每個行程的工作目錄，`lsof` 與 `/proc` 能給，而 Node 在 Windows 上不用原生程式碼就讀不到。

`tests/platform.test.ts` 在每個平台上檢查這些，而 `Windows` workflow 在載入 session 與側邊欄外掛載入的每個模組之後，在 Windows runner 上對真實的具名管道執行它。Herdr 本身不在 CI 裡執行，所以 pi 在 Windows 的 Herdr 裡啟動，是以手動檢查的。

</details>

## 開發

`npm run check` 對擴充功能和頁面做型別檢查，`npm test` 跑測試套件。頁面是 `gui/` 裡的純 TypeScript，由 Vite 建置到 `dist/gui`；側邊欄外掛是 `herdr-plugin/` 裡的純 JavaScript；提示詞是 `prompts/` 裡的純 markdown。

```bash
npm install
npm run check      # tsc --noEmit for the extension and for the page
npm run gui:build  # builds the page into dist/gui (npm test and npm pack do this first)
npm run build:server # bundles the sb server into dist/server (npm pack does this; the build fails on a value import of pi's packages)
npm run server -- status # runs src/server/cli.ts from the checkout through tsx
npm test           # node --test, against a fake Herdr and a fake intercom broker, in a temp home of its own per test process (tests/setup.ts)
npm run test:one -- tests/x.test.ts # one file, isolated the same way
npm run gui:dev    # the page with hot reload against a demo net; see below
```

<details>
<summary>細節</summary>

儀表板有它自己的檔案（`src/dashboard.ts`），它的渲染是快照的純函式，所以測試不需要終端機就能驅動它。它不畫出來就顯示的東西（標記、列，以及子 agent 的讀法）在 `src/netdata.ts` 裡，它不含對 pi-tui、typebox 或 pi-coding-agent 的任何值匯入，好讓 server 能載入它；`tests/pure-imports.test.ts` 走訪匯入圖，並在遇到一個時失敗。瀏覽器檢視的資料與 server（`src/net.ts`、`src/gui.ts`）和協調程式碼分開；`buildNet` 把 session、pane 與工作區變成 JSON 快照，是純函式（並填入可讀 session 檔案的登錄表），而 `collectNet` 讀取 Herdr 與 intercom，並重用 `src/netdata.ts` 的子 agent 連結。session 讀取器（`src/history.ts`）、項目對應（`src/items.ts`）以及串流與 API 的黏合層（`src/watch.ts`）以 fixture 檔案測試。

頁面是 `gui/` 裡的 vanilla TypeScript，由 Vite（僅為開發相依套件）建置到 `dist/gui`，隨 npm 套件出貨；`dist/` 不提交。頁面依元素 id 比對 DOM，用 `transform` 與 `opacity` 上的 CSS 做動畫（地圖的封包是沿著每條線路徑的 `transform` keyframes，`gui/headband.ts` 裡的 `routePackets`；`gui/calm.ts` 讓不會停的那些休息），而它的重新連線邏輯（`gui/stream.ts`）以假的串流與假的時鐘測試。地圖的 chunk 包含地圖、標頭、路由器與警示偵測（`gui/alerts.ts`）。頁面的訊息是 Paraglide 的（`gui/messages/<locale>.json`，由 `npm run gui:i18n` 編譯到被忽略的 `gui/paraglide/`，`check`、`gui:build`、`gui:dev` 與 `gui:demo` 會先執行它）。

頁面檔案從 `gui/sentences.ts` 匯入它的 `m`，絕不從 Paraglide：編譯步驟之後接著 `scripts/gui-sentences.mjs`，它寫出 `gui/paraglide/said/`（每則訊息一個模組，所以 tree shaking 不變），而被某個主題的句子包（`gui/themes/<view>/sentences.ts`）指名的訊息，在該主題顯示時用句子包的用詞說（鴉閣的 zh-TW 句子包在標準說塔台與主塔台的地方說管家與鴉閣，在標準說主 agent 與 agent 的地方，對主 agent 說血僕、對一般 agent 說眷屬；`tests/raven-words.test.ts`）。主題句子包裡的新訊息不需要其他步驟：下一次 `gui:i18n`（執行中的 `gui:dev` 要重啟）就會包好它。Paraglide 會在每則訊息裡重複選擇語言；我們的建置讓每則訊息共用同一套語言選擇邏輯（`scripts/messages-short.ts`、`gui/saidin.ts`）。遇到無法辨識的訊息格式，建置就會停止。

焦點檢視（`gui/views.ts` 協調 `gui/workspace.ts`、`gui/session.ts` 與 `gui/dossier.ts`）、帶 markdown 渲染器的通訊記錄（`gui/chat.ts`、`gui/markdown.ts`），以及覆蓋層的 DOM 與圖磚（`gui/layer.ts`）在第一次使用時載入。覆蓋層規則（對話框堆疊的 `gui/overlay.ts`、`gui/layer.ts` 裡的 `createTiles`）是純函式，不用瀏覽器就能測試（`tests/overlay.test.ts`）；第 2 與第 3 階段的對話框（ask_user、robot_hand、secret_drop）與 show_doc 文件（`gui/doc.ts`，它的規則在 `tests/doc-page.test.ts` 測試）插入同一個堆疊與圖磚。大小預算由 `tests/imports.test.ts` 檢查：地圖的 chunk ≤ 15 KB（gzip 後 6 KB），延遲載入的 chunk 合計 ≤ 35 KB（12 KB），樣式表 ≤ 22.1 KB（6.1 KB）。

側邊欄外掛是 `herdr-plugin/` 裡的純 JavaScript，不從 `src/` 匯入任何東西，所以不論 Herdr 在哪裡連結或安裝它，這個資料夾都能運作。`tests/netview.test.ts` 對一個保有 token 與唯一作用中檢視的假 Herdr，以及一個真實的 Unix socket 驅動它。`herdr-reaper/` 裡的 reaper 外掛以同樣的方式建成：它的決定（`decide.mjs`）是純函式，它的執行（`sweep.mjs`）以 Herdr、git、狀態儲存與時鐘作為引數，而 `tests/reaper.test.ts` 對假物件執行它們。

`npm run gui:dev` 在本機連接埠上以熱重載提供頁面，由一個用虛構名稱、每隔幾秒變動狀態的示範網供應資料。示範包含一個帶有每種聊天項目的 session（開啟任何單位），而 fixture 的工具列（左下）有 **drop stream**、**go silent**（沒有訊息、沒有錯誤：45 秒的卡住偵測）、**restore**，用來檢視斷線的頁面，以及 **doc arrives**，它讓 billing-main 多顯示一份文件：在它的通訊畫面上它開成一個圖磚，在別處它的徽章往上數。billing-main 列出一份 markdown 計畫與一份 HTML 審閱，後者的表單在示範裡不 post 到任何地方。

要改成把開發頁面指向存活的串流，執行 `/boss gui`，並以它的 URL 啟動開發 server：`GUI_LIVE=http://127.0.0.1:<port>/<token>/ npm run gui:dev`。

要在真實的 pi 裡檢查一個 checkout，同時你自己的 sb server 仍在執行（每個狀態資料夾一個），用 `--no-extensions` 啟動一個暫用的 pi，用 `-e` 載入 pi-intercom 與你的 provider，再用 `-e` 載入一個兩行的包裝，它呼叫這個 checkout 的 `createStrawBoss({ stateDir: "<scratch dir>", openUrl: async () => {} })`，並讓 `PI_CODING_AGENT_DIR` 與 `HOME` 指向暫用資料夾，以及一個暫用的 Herdr。它的 `/boss gui` 於是從這個 checkout 啟動第二個 sb server，記錄在暫用資料夾裡，而且不開啟瀏覽器。

prompt 是 `prompts/` 裡單純的 markdown，在 session 啟動時讀取，所以編輯在 `/reload` 之後生效。

</details>
