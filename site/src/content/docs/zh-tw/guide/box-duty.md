---
title: 回覆無人機器的問題
---

同一台電腦由一位值守主 agent 跨工作區接收無人機器的問題。
請它呼叫 `boss_duty {duty:"standing", boxes:true, reason:"回覆無人機器的問題"}`，再由你確認。
交棒或重新載入後，值守席仍有人接手。用 `boxes:false` 卸任。

## 查看與回覆

先用 `board_read {only:"boxes"}` 列出待處理事項，再用 `board_read {only:"boxes", wait:"L12@w3"}` 看單筆內容。
回覆時保留工作區編號，例如 `call_tower {linkWait:{id:"L12@w3", state:"done"}, message:"請用測試環境"}`。
對方請求核准時，`done` 表示同意。即使引述你的原話，拒絕也要用 `declined`。
只有你能決定的事，仍須由你答覆。

## 提問或指定收件人

無人機器的主 agent 遇到阻礙時，呼叫 `call_tower {why:"blocked", message:"該用哪個環境？"}`，把傳回的 `wait:` 連結填入待辦的 `waitsOn`。
送達不代表已經答覆。
值守席或專案主管可用 `standing.main` 指定收件人，例如 `call_tower {why:"milestone", standing:{device:"lab", main:"checks"}, message:"已建置完成"}`。
通知不必回覆，一天後自動失效。
