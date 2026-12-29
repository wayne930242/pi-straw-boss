---
title: 快速開始
description: 每個分頁只和一個主 agent 說話，再用四個步驟看網運作起來。
---

## 你怎麼使用它

**你只和自己所在分頁的主 agent 說話，不和其他任何人說話。**
主 agent 是你的入口：它規劃工作、派出子 agent、檢查它們的結果、替你和塔台溝通，只有屬於你的決定（例如合併或部署）才回來找你。

- **一件工作，一個分頁。** 要開始一件新工作，就開一個新的 Herdr 分頁，在裡面啟動 pi，像交給任何 pi 一樣把工作交給它。工作變多時（好幾個步驟、要派子 agent，或涉及不只一個 app），這個 pi 會自己成為該分頁的主 agent；在它裡面輸入 `/boss`，可以讓它立刻成為主 agent。
- **你不需要和塔台說話。** 塔台協調一個工作區裡的各個主 agent，從不問你任何事；少數時候你想告訴它什麼，可以用 `/boss tower <prompt>`。主 agent 卡在只有你能做的決定時，問題會出現在該主 agent 的分頁裡，或成為[瀏覽器檢視](/pi-straw-boss/docs/zh-tw/guide/browser-view/)裡的一張等待卡。
- **不用理會子 agent 與聊天者。** 派出子 agent 的主 agent 替它發言，並把它的結果回報給你。子 agent 還在工作時，若發現它方向錯了，告訴主 agent 即可。主 agent 可以用 `subagent_steer` 補充指示，不必重開工作；若已結束，就改用 `subagent_resume`。
- **先分清楚誰跑哪項檢查。** 解析器測試列在修正的待辦裡；完整測試另列一項，等修正完成再跑。見[交辦時怎麼分配檢查](#交辦時怎麼分配檢查)。
- **在你所在的地方回答。** agent 正在等的問題，會出現在它自己的分頁、`/boss gui` 與 `/boss answer` 裡。在其中一處回答即可，其他地方會跟著消失。想留在終端機處理等待卡，輸入 `/boss wait`。有裝 rpiv 的 `ask_user_question` 時，可用 Tab 換張，按 Enter 執行選取的動作。

```mermaid
flowchart LR
  you(["你"]) -->|"你的工作"| main["你所在分頁的<br/>主 agent"]
  main -->|subagent| sub["子 agent"]
  main -->|call_tower| tower["塔台"]
  main -->|"屬於你的決定"| you
```

[主塔台](/pi-straw-boss/docs/zh-tw/guide/head-tower/)是另一個入口，而且是選用的：一段長對話，把每項指示交給負責的工作區，適合你同時處理好幾個專案，或要去睡覺的時候（[自動模式](/pi-straw-boss/docs/zh-tw/guide/auto-mode/)）。
畫面上每個圖示代表什麼，見[圖示](/pi-straw-boss/docs/zh-tw/guide/icons/)。

## 交辦時怎麼分配檢查

假設修正解析器要跑 `npm run test:one -- tests/parser.test.ts`，整批改動合在一起後，主 agent 才跑 `npm test`。
把解析器測試填在修正待辦的 `check.commands`，再把完整測試另列為一項待辦，用 `blockedBy` 指向修正待辦。
呼叫 `subagent` 或 `subagent_resume` 時，把修正待辦的 UID 或 `<session8>#<id>` 填入 `item`。
子 agent 的簡報會列出上層待辦，分清楚它負責的檢查，以及留給主 agent 的檢查。
臨時偵察仍可不帶 `item`，但這次派工不會把偵察者的執行紀錄連到待辦。

使用 pi-todo-ledger 時，綁定分支的待辦只認列在該分支目前提交上的指令執行，且須由 ledger 記錄：由結案的工作階段執行，或由該工作階段為這項待辦派出的子 agent 執行。
子 agent 的文字回報可幫主 agent 找到結果，不能代替執行紀錄。
要求先跑出一次失敗結果，或另有審查判定時，這兩項證據都和通過的指令分開記。
主 agent 還是要跑原先留給自己的整批檢查。

啟動或接續子 agent 時，sb 會向相容的 ledger 查詢該工作目錄目前的檢查說明。
只有工作目錄仍乾淨、提交也沒變，才可略過標成 `green on head` 的指令。
一秒內若沒有有效的說明，簡報就保留原本的檢查；缺項清單是空的，還不足以免跑。
搭配相容的 ledger，sb 也能辨識[已在執行的檢查](#檢查已在執行時)。

### 檢查已在執行時

sb 可以在重型 `bash` 或 `MonitorCreate` 呼叫啟動前拒絕重複執行。
兩次呼叫須在同一個工作目錄、同一筆提交上執行相符的指令，而且原有的執行須能替這次呼叫涵蓋的每一項待辦提供證據：它要由同一工作階段執行，或由主 agent 為這些待辦派出的子 agent 執行。
無關的工作與列車閘門不共用這類檢查。

`sb: not run` 表示呼叫遭拒，沒有通過，也沒有排隊等稍後執行。
等通知點名的呼叫或監控執行結束，再讀取待辦的檢查狀態，補跑仍缺的指令。
如果通知說舊登記正在移除、這次沒有結果，依通知重試。
電腦從休眠醒來時，只要持有者還在，原有的登記可能繼續有效；同樣先看待辦狀態，不要另開一份檢查。

## 四個步驟看網運作

1. **在 Herdr 分頁裡開 pi，並交給它工作。** 它會自己加入網。工作變多時，它會自己升任為該分頁的主 agent，同時開出該工作區的塔台。輸入 `/boss` 可以由你讓它成為該分頁的主 agent。
2. **輸入 `/boss status`**，查看每個分頁的主 agent 與各座塔台。
3. **輸入 `/boss tower`**，開啟該工作區的塔台並查看它的儀表板。agent 開始互相衝突時，它也會自己開。你不需要對它說話。
4. **在任何 session 輸入 `/boss gui`**，在瀏覽器裡看整張網。

![瀏覽器裡 Harbor API 的工作區儀表板：塔台、小隊、agent 和子 agent](/pi-straw-boss/docs/img/tower-dashboard.png)

## 塔台自己運作

sb server 的塔台服務預設是開的：它為事件醒來，並保管一份小小的記憶，所以你不必對它說話。
`/boss tower <prompt>` 會寫給它，`/boss memory` 會顯示它的記憶，在[設定](/pi-straw-boss/docs/zh-tw/reference/configuration/)裡設定 `towerModel` 可以給它較輕量的模型。
run 怎麼運作、交接筆記是什麼，見[塔台怎麼運作](/pi-straw-boss/docs/zh-tw/guide/concepts/#塔台怎麼運作)。

## 下一步

- [概念](/pi-straw-boss/docs/zh-tw/guide/concepts/)：誰是聊天者、主 agent、塔台與主塔台，以及每一種 agent 與 run。
- [圖示](/pi-straw-boss/docs/zh-tw/guide/icons/)：哪個圖示與側邊欄標記代表哪個角色與種類。
- [瀏覽器檢視](/pi-straw-boss/docs/zh-tw/guide/browser-view/)：地圖、通訊畫面、警示與禪檢視。
- [指令](/pi-straw-boss/docs/zh-tw/reference/commands/)：每個工具與 `/boss` 指令。
