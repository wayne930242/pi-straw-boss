---
title: 先在一個專案試用核心
description: 關掉 Herdr 分頁後，讓主 agent 繼續執行。
---

核心試用預設關閉。
開啟後，新的主 agent 會在 `sbcore` 執行，Herdr 工作區會自動開一個分頁讓你查看。
不想看了就關掉分頁；要結束主 agent，請在主 agent 裡執行 `/boss close`。
工作區、塔台和合併火車仍需要 Herdr。

## 先用測試專案試跑

1. 執行 `/boss core`，確認相容的核心是否正在執行。
   如果已有執行檔，想讓核心在登入 Mac 時自動啟動，可以執行 `/boss core install`。
   sb 會列出安裝指令，等你確認才執行，不會下載執行檔。
2. 到想試用的專案執行 `/boss core on`。
   主工作目錄和所有連結的工作樹共用設定，交接時新開的主 agent 也適用。
   執行 `/boss core` 可以查看這個專案的設定和其他專案的預設值。
   初次加入 `core` 設定時，請重啟 sb 伺服器，並重新載入現有對話。
3. 在有塔台的工作區執行 `/boss open main <dir>`。
   這位主 agent 派出的 agent 也會在核心執行。
   要更改執行中的 agy 工作指示，請先用 `subagent_cancel` 取消，再用 `subagent_resume` 附上新指示接續工作。
   關掉檢視分頁，再執行 `/boss core show <編號>`，就能看到同一位主 agent。
   Herdr 在線上更新後，請關掉舊的檢視分頁，再執行 `/boss core show <編號>`。
   要用別的終端機查看，請複製 `/boss core attach <編號>` 列出的指令。
4. 執行 `/boss core off`，之後這個專案新開的主 agent 就會回到 Herdr。
   復原或喚醒時，主 agent 仍在原來的地方執行。
   試用版還不能把現有 agent 移到另一邊。

要一次切換所有專案，請執行 `/boss core on all` 或 `/boss core off all`。
這兩個指令會把 `config.json` 的 `core.newAgents` 分別設為 `"core"` 或 `"herdr"`，並清空例外清單 `core.exceptProjects`。
之後仍可單獨切換個別專案。

## 看不到主 agent 時

如果 sb 沒能把開啟請求送到核心，會改在 Herdr 開啟新的主 agent，並說明原因。
如果核心拒絕請求，請先查看原因。
如果 sb 無法確認窗格是否已經關閉，請先用 `/boss core` 查詢訊息裡的窗格編號，不要重送請求。

主 agent 意外中斷時，如果已有復原指令，核心可以重新啟動它。
塔台會收到通知，工作到一半的主 agent 也會收到提醒，先確認哪些操作已經完成。
如果在第一則訊息前就中斷，還沒有可以復原的對話。
