---
title: Straw Link
description: "跨電腦的塔台：由隊友的電腦組成團隊，透過 relay 端對端加密。"
---

Straw Link 把做同一個專案的隊友電腦上的塔台連起來。
塔台可以寫給隊友電腦上的塔台（附 `device` 的 `tower_send`）、讀隊友的工作看板，並在頁面上看到他們的基地與自己的並排。
訊息經過 relay（[straw-relay](https://github.com/wayne930242/straw-relay)），由發送的裝置簽章，並用團隊的金鑰加密。

每台電腦的主要 sb 伺服器會持有連線，不需要讓 pi 工作階段一直開著。

地圖上方的 **Straw Link** 只計算地圖列出的裝置，不是所有團隊的名冊總人數。
同一台裝置即使有好幾個基地，或加入好幾個團隊，也只算一次。
「未知」表示頁面目前讀不到狀態，不代表沒有人上線。
頁面離線時，數字旁的時間是上次收到資料的時間。
中繼站失聯的通知會指出受影響的團隊；伺服器有回報失聯多久，頁面才會顯示分鐘數。

## 團隊

配對瀏覽器可以查看名冊和信任等級，管理團隊和審查加入申請則要在主機上操作。
轉送來的確認和對話框仍可在配對瀏覽器上回答。
無人值守的主機由基礎設施政策管理團隊與信任等級。
只有主機上的頁面會顯示「設定 Straw Link」，而且要等伺服器回報「尚未設定」才會出現。
如果連線持有者正在啟動，或主機政策不允許啟動，就不會出現這個按鈕。

1. **設定。** 在主機的頁面上，設定 → 團隊 → **設定 Straw Link**，或在 pi 裡用 `/boss link on`。
2. **建立團隊**，對應一個專案資料夾，需要 relay 的 origin 與它的一次性團隊 token：設定 → 團隊 → 建立，或 `/boss link create <relay> <dir>`。
3. **邀請**隊友：頁面以 QR code 與文字顯示邀請，10 分鐘內有效；在 pi 裡用 `/boss link invite <team>`，文字顯示在私密畫面上。
4. **加入**，在隊友的電腦上：貼上邀請（或 `/boss link join @file`）並選專案資料夾。頁面會顯示四個安全字；邀請者要從一堆誘餌中挑出相符的那一組，才算核准加入。

「建立」和「加入」都從家目錄開始瀏覽，除非請求已指定資料夾。
「位置」列出家目錄、可用的桌面和文件資料夾，還會從目前開啟的基地和窗格中列出最多十個工作資料夾。
開啟家目錄下未隱藏的子資料夾，按「選取目前資料夾」或在清單中按 Enter。
預填的資料夾也要確認，家目錄本身不能當專案。
如果已送出加入申請，選取專案後再按「使用這個資料夾」。
如果專案路徑有效，但選擇器無法瀏覽，請在 pi 裡輸入絕對路徑。

管理員可以移除裝置、變更角色與輪替團隊金鑰；任何人都可以離開團隊。它們都在同一個「設定 → 團隊」頁面上；在 pi 裡輸入時，每個都會先在這台電腦上詢問：

| 動作 | 在 pi 裡 |
| --- | --- |
| 變更裝置的信任等級 | `/boss link trust <device> <level>` |
| 變更角色 | `/boss link role <team> <device> admin\|member` |
| 移除裝置 | `/boss link remove <team> <device>` |
| 輪替團隊金鑰 | `/boss link rotate <team>` |

## 信任

每台電腦依裝置決定要信任隊友的訊息到什麼程度（[設定](/pi-straw-boss/docs/zh-tw/reference/configuration/)裡的 `link.trust`，或頁面上的名單）：

| 等級 | 隊友的訊息在這裡啟動的 turn 可以做什麼 |
| --- | --- |
| `reply`（預設） | 讀專案已追蹤的檔案、在專案內搜尋、讀塔台清單與工作看板，並回覆發送者。任何其他工具呼叫都會在這台電腦上開一個 confirm，在終端機或頁面上。 |
| `forward` | 同上，而且發送者的電腦也可以回答那個 confirm。 |
| `dispatch` | 什麼都不攔：塔台用它完整的工具處理請求。 |

在 `reply` 與 `forward`，指名憑證路徑（`~/.ssh`、`~/.aws`、`.env*`、金鑰）的呼叫會直接拒絕，不會要求確認。
`link_request` 在每個等級都被封鎖。

隊友的訊息絕不是老闆的指示：之後的本機 turn 會看到它被標示為同儕的請求。
`link_request`（create、invite、join、trust 等等）是 agent 對其中某個動作的請求；它絕不會未經詢問就執行，老闆要在對話框裡核准。

## 無人值守裝置

**無人值守裝置**是沒有人坐在前面的電腦（建置機、伺服器），透過 Straw Link 從隊友的電腦接工作。
它執行持有連線的 sb server，沒有開機時啟動的 pi session，由控制端從頁面邀請它。
在好幾位開發者共用的盒子上，單位的問題與通知只會送給派它出去的控制端與團隊的管理員。

控制端也可以**操作**盒子：盒子的塔台、主 agent 與工作者會以基地的形式顯示在控制端的頁面上，附它們的即時終端機，可以打字、按 Escape、停掉主 agent，範圍以盒子自己的政策為限。

盒子上的主 agent 也歸控制端這邊管。盒子的政策檔如果把你的電腦設為 `delegate`，遇到這些情況時，這裡的值守主 agent 會收到通知：盒子上的主 agent 把未完成的工作擱著、等一件事等了一天卻沒人追問、跑在你沒指定的模型上，或已經做完可以關閉。同一次查到好幾位時會一起送，太長就分成幾則，每一則都能完整讀到。當下送不出去的會晚點再送，但那時要還成立才送。由第三台裝置開啟的主 agent 不會列入。

盒子的卡片用本機頁面的字詞，稱呼它的每個主 agent 的種類與它的塔台的 run（見[概念](/pi-straw-boss/docs/zh-tw/guide/concepts/#種類)）；已結束的塔台 run 收在一個預設收合的「塔的執行」裡。

控制端的主 agent 透過[工作池](/pi-straw-boss/docs/zh-tw/guide/work-pool/#交給隊友的電腦)把工作交給盒子：盒子只收它信任到 `dispatch` 的控制端送來的項目，項目要求時替它開工作者，做完時告訴控制端。

### 調整盒子的工作者上限

控制端的常駐主 agent 可以把盒子的工作者上限，在盒子自己的 `capacity.budget` 上下 2 點以內調整，不必問你：`capacity_adjust {device, delta, why}`，例如 `{device: "box-2", delta: 1, why: "six ready todos wait"}`。
盒子只接受它信任到 `dispatch` 的控制端，調整以你的預算為基準保存（第二次 +1 仍是 +1），並回答它現在的上限或拒絕的理由。
`delta: 0` 把上限調回原值，上限也不會低於 1。上下超過 2 點仍由你決定：主 agent 會來問你。
盒子 `config.json` 裡你設的 `capacity.max` 限制任何調高，新的 `capacity.budget` 則讓調整永久作廢。盒子的塔台會在下次 run 時讀到一行安靜的紀錄。
盒子的 `/boss board` 那一行會寫出調整：`capacity 3 / 5 pts (boss 4, +1 by mac · standing)`。

### 工作與證據查詢

控制者可以請盒子執行它宣告過的閘門，兩端都不經模型：`link_job {action: "run", device: "box-2", job: "v3-unit", ref: "feat/x", why: "full unit suite before the slip"}`。
盒子的工作由你在它的 `config.json` `jobs` 宣告（程式、儲存庫、點數與時間限制）；控制者只能指名其中一個，並給一個分支或 sha。
盒子依 `capacity.budget` 排入這個工作，透過重型槽位在新的 worktree 裡執行，送回一行結果與日誌尾段：`link_job J7 «v3-unit» on box-2 @a1b2c3d4e5f6: fail (exit 1) in 6m12s · Failed! 3 failed, 812 passed · log ~/.pi/agent/straw-boss/jobs/in/<id>/out.log`。
盒子的看板會顯示它的工作，控制者則看到單位列。它只接受以 `dispatch` 信任的控制者送來的工作，被持有時只接受持有者的。

盒子沒有資料庫存取權。那裡的工作者需要資料時，向有權限的裝置要：`link_job {action: "evidence", target: "ws01-staging", queryFile: "q.sql", why: "slip evidence for MP-6610"}`。
那台裝置是有人值守的電腦（盒子不給資料庫存取權，所以盒子絕不提供證據查詢），在 `config.json` `evidence` 宣告它的目標。它的常駐主 agent 會完整閱讀每個查詢並核准或拒絕；沒有常駐主 agent，或 30 分鐘內沒人回答時，查詢會變成你清單上的一張核准或拒絕卡片。
sb 不過濾 SQL：目標 `argv` 裡的唯讀登入才是防線，所以絕不要宣告正式環境目標。結果檔（gzip 後最多 128 KiB）會送回工作者，裝置也為每個請求留一行不含查詢文字的稽核記錄。
請求者的 `why` 會顯示給核准者看，但不授予任何權限：對拒絕有異議時用 `call_tower why=blocked`，絕不是把你的話放進去再問一次。

### 盒子上略過 git hook

在無人值守的盒子上，agent 的 `git commit`、`git push` 或 `git merge` 不得略過儲存庫的 hook（`--no-verify`、`commit -n`、`-c core.hooksPath=…`、指名 core.hooksPath 的 `GIT_CONFIG_*`、`HUSKY=0`），也不得用 `git config` 設定 `core.hooksPath`：sb 會拒絕這道指令，並附上能核准它的指令。
`git config --global` 或 `--system` 的設定一律拒絕，而且那裡的 agent 不得寫入、編輯或提到核准檔 `hookgrants.json`。
要暫時允許，在盒子的 pi 終端機輸入（直接或透過 operate）：`/boss hooks grant <repo|.> <hours> <reason>`（最多 168 小時）。
核准涵蓋該儲存庫與它所有的 worktree。`/boss hooks` 列出核准，`/boss hooks revoke <id>` 結束其中一項。有人值守的電腦不受這道防護。

見[設定無人值守裝置](/pi-straw-boss/docs/zh-tw/guide/unattended-device/)。

## 等待額滿時

看到 `held · full (25 open from you)`，表示你的裝置在該工作區的 25 個名額都已用完。不用重送；有空位時，接收端會繼續處理。已經 `taken` 或 `told` 的等待，連續 24 小時沒變更狀態就會讓出名額，仍可在看板上找到並回覆。若看到 `held · full (100 open from you)`，表示連同已讓出名額的等待，未結的共有 100 筆；要等其中一筆結束才會收下一筆。

即使額滿，隊友仍能回覆這台電腦提出的問題，也能對這台電腦發起、尚未結束的等待送出註記；每筆等待最多有三則未結註記不占名額。提問的 session 在後續本機輪次仍看得到已核對的回覆全文；隊友主動送來的訊息則不再顯示內文。

用 `board_read {device: "box"}` 看該裝置的看板摘要；加上 `only:"waits"` 可讀取本機和它之間的雙向等待。若 `call_tower linkWait` 顯示回覆或註記已排入佇列，不必重送，工作區塔台恢復連線後，伺服器會再試。若無法送達，或等了七天仍未送出，伺服器會通知你或接手的主 agent，並寫明是哪筆等待、要送給哪個隊友。兩者都聯絡不到時，這筆紀錄會列在老闆的清單上。結案回報交給發起等待的人或已接手的主 agent；兩者都收不到時，交給值守主 agent，沒有人值守就交給工作區塔台。隊友回答你的 agent 提出的問題時，也照這個順序送，不會變成要你處理的卡片：回覆會等原 agent，只有它不在了才交給其他 agent。

若只要撤回 L1384，請用 `call_tower`，帶 `why: milestone` 和 `waitsOn: {device: "box", cancel: true, wait: "L1384"}`。省略 `wait` 會撤回**你送往該裝置的所有未結等待**。

## 在 pi 裡

`/boss link` 列出這台電腦的團隊、成員與等待中的加入請求；其他 `/boss link` 行則回答 confirm 與轉送來的問題、建立、顯示並取消邀請、執行上述管理動作，以及停掉盒子上的單位。
見[指令](/pi-straw-boss/docs/zh-tw/reference/commands/#straw-link)。

規則見 [Straw Link](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/#straw-link跨電腦的塔台連線持有者) 與 [Straw Link operate](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/#straw-link-operate有人看管的電腦操作無人值守的盒子)。
