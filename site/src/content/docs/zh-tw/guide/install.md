---
title: 安裝
description: 安裝 pi-straw-boss 與它需要的套件。
---

```bash
pi install npm:pi-straw-boss
```

Straw Boss 的通訊網、塔台與 GUI 整合需要 [Herdr](https://herdr.dev)。Herdr worktree 工作區裡的子 agent 與 session 不會加入網：由啟動它們的 session 代為發言。

## 在 Orca 本機派工

請確認派工的 session 能從 `PATH` 找到 `orca`，新開的終端 shell 也能找到 `pi` 和 `orca`。
不必另裝 Orca 技能。
沒有 Herdr 環境時，可以在本機 Orca 用以下兩種方式請 Pi 派出子 agent：

- 在 Orca 的 worktree 根目錄開啟 Pi 聊天；從子目錄開啟的聊天無法派工。
  Straw Boss 會在同一個 worktree 裡為每個子 agent 各開一個終端分頁。
- 在 Orca 本機終端啟動 `pi`。
  Straw Boss 會為子 agent 開一個窗格，分頁的窗格數達到上限後才在同一個 worktree 裡另開分頁。

結果會送回派工的 session。
要停止仍在執行的子 agent，請同一個 session 取消。
若移動或重啟窗格，Straw Boss 可能無法再確認那是原本的窗格，這時請自行核對後再關閉。

終端模式的派工、結果回傳與取消已在 macOS 上用 Orca CLI 1.4.316 和 pi 1.10.0 驗證。
另裝 [Orca 的 SB Net 外掛](/pi-straw-boss/docs/zh-tw/guide/orca-plugin/)後，側欄會把子 agent 列在派工的終端底下。
Pi 聊天本身沒有終端，因此 SB Net 不會把子 agent 列在聊天底下。
本機派工和側欄都不會在 Orca 提供 Herdr 通訊網、塔台或 GUI 核准。
其他 agent 宿主、Orca 遠端工作階段、Windows 上的 Orca，以及其他終端應用程式都不在這個選項的支援範圍內。

## 需求

Herdr session 需要：

- **在 Herdr 0.9.4 或更新版本裡執行的 pi。**
- **Herdr 的 pi 整合**，即 `herdr integration install pi`。沒有它，Herdr 不會為 pane 裡的 pi session 命名，該 session 也就無法加入網。缺少這個整合時，每個 session 會在啟動 20 秒後警告一次。
- **[pi-intercom](https://www.npmjs.com/package/pi-intercom) 0.18.1 或更新版本。** 網的頻道與訊息、GUI 的對話框轉送，以及 sb server 的連線，都透過它進行。server 在啟動時檢查版本，並把過舊或缺少的 pi-intercom 寫進 `start-error.json` 與 `boss_server status`。
- **宣告了[合併火車契約](/pi-straw-boss/docs/zh-tw/guide/merge-train/#合併火車契約)的 skill**，只有[合併火車](/pi-straw-boss/docs/zh-tw/guide/merge-train/)需要。`integrating` 與 `deploying` skill 就是火車的程序，[pi-anchorloop](https://www.npmjs.com/package/pi-anchorloop) 2.16.3 或更新版本提供這兩個 skill。沒有它們，遇到車廂單的主 agent 或整合員會回報 `blocked` 並指名這份契約，且不會合併任何東西。

Windows 支援還在實驗階段。
有哪些不同，見 [Windows](/pi-straw-boss/docs/zh-tw/reference/how-it-works/windows/)。

## 搭配使用

請依需要使用的功能選擇套件。
若要用 `boss_rotate` 輪替工作階段，請看表格下方的套件需求。

| 套件 | Straw Boss 怎麼用它 |
| --- | --- |
| [pi-herdr-agents](https://github.com/giuseppecrj/pi-herdr-agents) | 不需要：Straw Boss 自己當子代理的宿主（[子代理宿主](/pi-straw-boss/docs/zh-tw/reference/how-it-works/the-subagent-host/)）。如果仍由 pi-herdr-agents 派出子 agent，啟動時的警告會列出移除指令。執行該指令，再用 `/reload` 切換到 Straw Boss。無論用哪個宿主，子 agent 都顯示在啟動它們的 session 底下，包括塔台儀表板、側邊欄與 GUI。不論哪個宿主，派出子 agent 的聊天者都會升任主 agent，並開出它的塔台。 |
| [@juicesharp/rpiv-ask-user-question](https://www.npmjs.com/package/@juicesharp/rpiv-ask-user-question) 2.13 或更新版本 | `ask_user_question` 的問卷可以從 GUI 回答或取消，等待中的問卷會把它的單位標示為等待中。 |
| [pi-robot-hand](https://www.npmjs.com/package/pi-robot-hand) 0.3.0 或更新版本 | `robot_hand` 的選擇器可以從 GUI 回答。 |
| pi-code（hooks 擴充套件，含它的對話框事件） | 它的 hook 確認（「Allow bash?」）可以從 GUI 回答。 |
| [pi-better-show](https://www.npmjs.com/package/pi-better-show) 0.1.0 或更新版本 | session 展示的文件會開在通訊畫面旁，Markdown 區塊的答案會送回文件的擁有者。已封存的 pi-herdr-doc-review 仍可作為文件來源。 |
| [pi-todo-ledger](https://www.npmjs.com/package/pi-todo-ledger) | 提供計畫圖所需的待辦、記錄綁定分支的檢查執行，並顯示列車車廂及待答問題。在 `settings.json` 的 `packages` 中把它放在 `pi-straw-boss` 前面，讓它在 sb 改寫重型工作指令前先讀到原指令。調整後重新載入。 |
| [@juicesharp/rpiv-todo](https://www.npmjs.com/package/@juicesharp/rpiv-todo) 2.13 或更新版本 | 沒有 pi-todo-ledger 時，作為 GUI 待辦清單的備援來源。 |

要讓待辦跟著[車廂](/pi-straw-boss/docs/zh-tw/guide/merge-train/)一起結清，需要 pi-todo-ledger 0.23.0。
啟用 sb 的子代理宿主後，`boss_rotate` 需要 pi-todo-ledger 0.22.0 和 [pi-todo-monitor](https://www.npmjs.com/package/pi-todo-monitor) 0.2.0。
即使關閉宿主，只要待辦套件回覆了輪替檢查，監控套件也必須回覆。
以上兩種情況只要缺少監控套件的回覆，即使工作階段閒置、待辦清單空白，sb 也會拒絕輪替。
舊版 `pi-loop-monitor` 0.2.8 仍會把結束狀態回報給 `thread_wait`，但無法移交執行中的工作。
切換前，請等舊監控執行完畢，依 `pi list` 顯示的來源移除 `pi-loop-monitor`，再安裝 `pi-todo-monitor` 並執行 `/reload`。
兩套監控會註冊同名工具，不能同時載入。

任何擴充套件的 `select` 與 `confirm` 也都可以從 GUI 回答，不必改動那個擴充套件。
不論在 pi 或在 GUI 裡，先回答的算數。
`input`、`editor` 與 `custom` 對話框完全不碰：它們在 GUI 裡以唯讀顯示，點一下就能切到終端機。

## 選用的 Herdr 外掛

儲存庫附了兩個 Herdr 外掛：一個是 Herdr 側邊欄用的網檢視，一個是清理 agent 留在 worktree 工作區裡的 pane 與 checkout 的 reaper（清理外掛）。
見 [Herdr 外掛](/pi-straw-boss/docs/zh-tw/guide/herdr-plugins/)。
