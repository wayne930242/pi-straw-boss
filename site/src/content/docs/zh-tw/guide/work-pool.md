---
title: 工作池
description: "把工作交給專案，而不是交給某一個主智慧體：同一個專案裡閒著的主智慧體會認領，並把整個 todo 帶過去。"
---

每個專案在每台電腦上都有一個工作池：還沒人認領的 todo，以及會按時再來的 todo。
手上沒工作的主智慧體會自己拿下一件，工作不必等塔台派。
一個專案指一個 repository 連同它所有的 worktree。

## 交出工作

主智慧體想把清單裡的一部分交給別人做時，把那些 todo 移到池子，再放進去：

```text
todo {"action": "move", "ids": [4, 5], "to": "pool"}
pool {"action": "post", "move": "<回覆裡的 movePath>"}
```

每個 todo 成為一個項目；它們之間的 `blockedBy` 變成項目之間的先後順序。
主智慧體忘了第二個呼叫時，sb 會在它這一輪結束時把移動放進池子。
新的工作用 `pool {"action": "post", "task": {"subject": "…", "anchor": "…", "points": 2}}` 放進去。

你可以用 `/boss pool post <subject> [--points N] [--project DIR]` 以自己的身分放工作，腳本則用 `cli.mjs pool post`。

## 認領

sb 伺服器每分鐘把每個等著的項目提供給一個閒著的主智慧體：它的窗格不在 working、沒有可接的 todo、沒有東西在跑，而且它的主題涵蓋項目自己的目標（`metadata.cwd` 和 anchor 裡寫到的路徑）。
同一個項目只提供給每個主智慧體一次；不屬於它的，用 `pool {"action": "decline", "item": "p_k3f9qa2bcd", "why": "…"}` 婉拒，項目就交給下一個。
主智慧體認領後，匯入認領回覆裡寫的檔案：

```text
pool {"action": "claim", "item": "p_k3f9qa2bcd"}
todo {"action": "import", "path": "<認領檔>", "append": true}
```

todo 會完整帶過來：標題、說明、anchor、evidence、分支綁定與執行紀錄。
兩個主智慧體同時認領，不會兩個都成功。
沒有目標的項目，或沒有涵蓋它的主智慧體接手的項目，會變成給專案塔台的 `pool_waits` 通知，由塔台決定誰接，或為它開一個主智慧體。
工作區裡沒有主智慧體能接時，塔台把它標成無法安排，由 head tower 轉派；最後手段是為它開一個帶自己塔台的新工作區。

## 等待看板上的工作

在需要結果的那筆 todo 設定 `waitsOn`，例如 `todo {"action":"update","id":38,"waitsOn":"car:817d7ebf1 car:a2e6a6c1e"}`。
不論車單是誰送的，每台車落地時，sb server 都會通知你。兩台都落地，就能清除等待並接著做；如果車被撤下或退回，下一步仍由你決定。
等工作池項目用 `item:<id>`。也可以等 `train:<code>`、`todo:<session8>#<id>` 或 `todo:<uid>`；票單與發版連結目前還不會通知。

## 常駐型工作

`pool post` 帶 `every`（`30m`、`2h`、`1d`，最長 7 天）會建立常駐型項目：一輪做完，過了這段時間又會再到期。
同一時間只會有一輪被認領。
值守主智慧體只會收到常駐型項目和指名給它的項目。

## 認領者離開時

輪替或交棒的主智慧體保有它的認領：由接班者持有，什麼都不必改寫。
死掉的主智慧體保有認領 30 分鐘，這是塔台救回它的時間；之後項目帶著它 session 裡記下的進度退回池子。
被永久關閉的主智慧體，在塔台還能重開或領養它的工作時保有認領，最多 24 小時。
認領已經退回後留下的副本不能再更新或完成，所以不會有兩個主智慧體做完同一件事。

## 來自塔台的工作

從 0.163.0 起，塔台交出的每件工作都以池子項目送到主智慧體，絕不是一段自由文字：轉交呼叫、老闆自己的訊息、head 的轉達、別的塔台送來的訊息都一樣。
塔台把項目提供給一個主題範圍符合的主智慧體，主智慧體會在塔台的標頭下收到一則訊息，`kind=dispatch item=p_…`：

```
sb dispatch: pool item p_k3f9qa2bcd «Port the parser to the new AST» for «api» (session 01a2f3c4), work in skald/apps/web.
Your topic «web»: Skald web app, routes and UI. Take it only if that scope fits:
  pool {"action":"claim","item":"p_k3f9qa2bcd"}
Not your scope:
  pool {"action":"return","item":"p_k3f9qa2bcd","why":"not my scope: <one line>"}
```

認領之後，它會落在你的待辦裡，帶著原樣的請求、請求者，以及作為檢查的 `check:` 那一行。
附上理由退回，它會回到塔台，由塔台為它開一個主智慧體。
用文字回覆不算接下，直接開始做也不算。
15 分鐘沒有回應同樣會退回；每個項目每回合只提供一次，之後就為它開一個主智慧體，三個回合後交給老闆。

請求者最多收到兩行不會喚醒它的訊息：工作提供給了誰，以及誰把它接成待辦。
沒有主智慧體持有時，它可以用 `pool {"action":"drop","item":"p_…"}` 撤回請求；未決提供的主智慧體會收到提供作廢的通知。
只有塔台、被提供或持有它的主智慧體、請求者，以及老闆的 GUI 看得到派工項目。

## 交給隊友的電腦

有人值守電腦上的主智慧體，可以透過 [Straw Link](/pi-straw-boss/docs/zh-tw/guide/straw-link/) 把工作交給隊友的盒子：

```text
pool {"action": "post", "task": {"subject": "Port the parser", "anchor": "npm test -- parser", "points": 2}, "device": "box 2", "worker": {"branch": "feat/parser"}}
```

盒子要在它的政策信任這台電腦到 `dispatch`、而且沒有被其他控制端接管時才收。
帶 `worker` 時，盒子的 sb server 會自己在那個分支開一個工作者主智慧體，中間不經過任何模型；不帶時，項目提供給盒子上閒置的主智慧體。
`"device": "auto"` 先把項目留在本機，5 分鐘內本機沒人認領，sb 就把它推給第一台有空位的盒子。

被拒的推送，或盒子 10 分鐘內沒有確認收到的推送，會帶著理由回到你的池子。
那裡做完時你會收到一次通知，附上它的 commit 與 evidence；`pool list` 會列出每個項目送去哪裡、由誰持有。
盒子不會把工作交回給控制端：它用 `link_wait` 提問。

## 在頁面上

總塔台頁面的工作看板有一個 **工作池** 摺疊區：每個項目的狀態、認領者、點數與到期時間，以及結束它的 **撤下** 按鈕。
pi 裡的 `/boss pool` 和 `/boss board` 顯示一樣的內容，智慧體則用 `board_read {only:"pool"}` 讀取工作池項目。

完整規則見[工作池](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/#工作池)。
