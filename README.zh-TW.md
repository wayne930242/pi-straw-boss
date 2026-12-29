# pi-straw-boss

[English](README.md) | 繁體中文

**很多個 pi 做同一個專案，也不會互相踩到。** [Herdr](https://herdr.dev) 是給 agent 用的終端機工作區管理器；pi-straw-boss 讓你在 Herdr 各個分頁（tab）裡跑的 agent（agent）有一條輕量的指揮鏈：每個分頁一個主 agent（main agent），每個工作區（workspace）一座塔台（tower），還有一張即時的畫面，看得到誰在做什麼。

**[說明文件](https://wayne930242.github.io/pi-straw-boss/docs/zh-tw/)** · **[直接在瀏覽器試用](https://wayne930242.github.io/pi-straw-boss/?link=live)**（用假資料跑的展示頁，不用安裝任何東西）

在 Orca，可用 [SB Net 外掛](https://wayne930242.github.io/pi-straw-boss/docs/zh-tw/guide/orca-plugin/) 查看本機 pi 工作階段和子代理。下圖兩個同名的 `hold` 子代理分別在 `GitTest` 和 `FolderTest`；點選哪一列，就切到哪個子代理的終端窗格。

<img src="docs/orca-sb-net.png" width="350" alt="Orca 的 SB Net 面板中，GitTest 和 FolderTest 各有一個正在工作的 hold 子代理">

![標準檢視的工作地圖。上方的 Straw Link 顯示 3 位隊友有 2 位上線，另有 1 件事待決定、1 件加入申請待審查。](docs/gui-home-zh-TW.png)

從工作地圖上方或「禪模式」選單都能開啟「團隊」。
已配對的裝置可以查看名冊，加入申請則要在主機上審查。

<p align="center"><img src="docs/gui-teams-zh-TW.png" width="49%" alt="唯讀的團隊名冊，下方有一台無人值守裝置的加入申請"> <img src="docs/gui-zen-menu-zh-TW.png" width="49%" alt="禪模式選單顯示 Straw Link 運作中，點這一列就能開啟團隊"></p>

<p align="center"><img src="docs/gui-phone-map-zh-TW.png" width="27%" alt="手機上的「團隊」在工作地圖上方"> <img src="docs/gui-phone-teams-zh-TW.png" width="27%" alt="配對手機上的名冊列出各裝置的角色、上線狀態與信任等級"> <img src="docs/gui-phone-zen-menu-zh-TW.png" width="27%" alt="手機的禪模式選單，有 Straw Link 狀態與「團隊」入口"></p>

![展開對話中的待辦清單，任務旁會顯示點數](docs/gui-todo.png)

<p align="center"><img src="docs/gui-plan-board.png" width="57%" alt="主塔台頁面工作板上的主 agent 計畫：未完成的 todo 依依賴分成步驟，每項寫出狀態、負責者（附連結和「切過去」）、接在哪些之後，以及在等誰、等到何時"> <img src="docs/gui-plan-session.png" width="41%" alt="同一份計畫畫在 session 頁面的 todo 區，完整清單收合在圖下方：已完成的任務和點數，以及每項的驗收條件和最近一次執行紀錄"></p>

<p align="center"><img src="docs/gui-pool-zh-TW-desktop.png" width="77%" alt="桌機上的工作池：兩件開放的工作都列出前置項目數，其中一件還有時間限制。已認領的每日核對工作列出持有者和到期時間"> <img src="docs/gui-pool-zh-TW-phone.png" width="21%" alt="手機上的同三件工作，清單上方顯示目前時間"></p>

<p align="center"><img src="docs/gui-board-capacity.png" width="49%" alt="標準檢視的戰況板：裝置預算畫成每格 1 點的補給格，每個已部署的單位橫跨它的點數，旁邊是空格、放待命工作的兵營，以及每位指揮官的單位與可接件數"> <img src="docs/gui-board-raven.png" width="49%" alt="鴉閣檢視的同一張板：已部署的蝙蝠點亮燭火墓位，空墓泛霧，閣門前有待命的蝙蝠，額度停機是合上的棺木，停滯的主 agent 上方群鴉盤旋"></p>

<p align="center"><img src="docs/gui-storybook-day-zh-TW.png" width="80%" alt="白天的繪本地圖，每張紙卡上都有代表角色的動物圖示"></p>

<p align="center"><img src="docs/gui-comms.png" width="49%" alt="單位的通訊畫面：即時的對話紀錄、排隊等下一輪的訊息、待辦清單、背景 Monitor，以及單位檔案"> <img src="docs/gui-zen-confirm-zh-TW.png" width="49%" alt="禪模式顯示隊友的塔台要在 Mac 上執行的指令，可以允許、拒絕或晚點再說。"></p>

<p align="center"><img src="docs/gui-zen-result-zh-TW.png" width="65%" alt="在禪模式送出回答後，卡片只留下你選的「Wait for the review」（等審查完），然後淡出。"></p>

<p align="center"><img src="docs/gui-car-card.png" width="34%" alt="主代理單位卡上的車廂：一節在第二次全檢查、畫在 app 關卡的梯子上，一節在等另一班火車占用的負載，一節已落地並附版本號，每張都有「看這班火車」"> <img src="docs/gui-car-yard.png" width="64%" alt="從車廂小卡打開的調車場，捲到那節車廂的火車並加上標示：步驟畫成膠囊、需要的負載，以及每節車廂的驗收與通知"></p>

<p align="center"><img src="docs/gui-stacked-trains.png" width="80%" alt="調車場裡的疊車：1211g 正在合併，疊在它上面的 1211h 已在它的 head 上跑完檢查，等它合併後重切；1211i 已重切到 base 上並沿用檢查"></p>

![工作區頁上等老闆回答的問題：每個發問者的圓牌上有金色計數，清單列出每題的編號、種類、主旨、發問者、位置、卡住的 todo、時間，以及「終端機」](docs/gui-asks.png)

## 為什麼需要它

同一個專案跑上幾個 agent，它們很快就會互相干擾：兩個 dev server 搶同一個 port、兩條分支改同一個 migration，而且沒有一個 agent 知道其他 agent 存在。
pi-straw-boss 讓它們能找到彼此、互相協調，不需要排程器，也不用另外部署服務。

- **每個人都會加入。** Herdr 裡的每個 pi 一啟動就加入所在分頁的網。工作變多（步驟變多、要派工作者、涉及不只一個 app）的 agent 會升任為分頁的**主 agent**；你，也就是老闆，可以用 `/boss` 接手。
- **每個工作區一座塔台**：它是一個在自己分頁裡的 agent，在 agent 開始互相干擾時開起來（聊天者派出子 agent，或有 agent 升任）。它協調各個主 agent 和其他塔台；沒有 session 負責的工作，它會開一個分頁、啟動新的主 agent 來處理。你不用跟它說話。
- **你自己的主塔台**，和你保持一場長對話，把你交代的每件事轉給該處理的工作區。
- **瀏覽器畫面** `/boss gui`：即時看到每個工作區、agent 和子 agent，它們在等你回答的問題，可以直接在桌面或已配對的手機上回答。選「繪本」會看到隨日夜換色的手帳；按頁首的「禪」，就能一次只看一件事。
- **合併火車**：專案可以把審查過的分支整批合併，重型檢查（lint、build、完整測試）每列火車只跑一次，不必每條分支各跑一次。
- **Straw Link** 連起隊友電腦上的塔台，無人值守的建置機也能接隊友送來的工作。
- **自動模式**：跟主塔台說你要去睡了，在你回來之前，沒有 agent 會等你。agent 照常工作，需要你的事等你回來時退回給提出的 agent，由它再問你一次。

## 安裝

```bash
pi install npm:pi-straw-boss
```

若要使用 Herdr 的協調功能，需要在 [Herdr](https://herdr.dev) 0.9.4 以上的版本裡執行 pi、安裝 Herdr 的 pi 整合（`herdr integration install pi`），以及 [pi-intercom](https://www.npmjs.com/package/pi-intercom) 0.18.1 以上；sb server 需要它，安裝時不會一併裝上（`pi install npm:pi-intercom`）。安裝也會一併帶來子代理派工（`subagent`、`subagent_cancel`、`subagent_resume`、`subagents_list`），由 sb 以 Maestro 引擎當宿主，任何 pi session 都能用，沒有 pi-intercom 也能派工。裝了 pi-intercom 0.19.0 以上版本，父 session 還可以用 `subagent_steer` 補充指示給執行中的子代理。Straw Boss 取代已停用的 pi-herdr-agents 宿主。若還載入舊宿主，請執行啟動警告列出的 `pi remove` 指令，再用 `/reload`（[子代理宿主](https://wayne930242.github.io/pi-straw-boss/docs/zh-tw/reference/how-it-works/the-subagent-host/)）。合併火車另外需要宣告了[合併火車契約](https://wayne930242.github.io/pi-straw-boss/docs/zh-tw/guide/merge-train/#合併火車契約)的 `integrating` 與 `deploying` skill。Windows 支援仍屬實驗性質。工作契約需要 pi-anchorloop 3.15.0 以上版本。sb 隨附它的 agent 所用的角色（`worker`、`designer`、`writer`、`reader`、`scout`、`planner`、`reviewer`、`media-tester`、`visual-tester`、`adversarial-reviewer`）；請解除安裝 pi-herdr-roles，它的同名角色會互相衝突。規劃者用 `coordinating`，交出計畫就停；偵察者用 `investigating`，審查者用 `inspecting`。可搭配的選用套件見[安裝](https://wayne930242.github.io/pi-straw-boss/docs/zh-tw/guide/install/)。

## 快速開始

**你只和自己所在分頁的主 agent 說話，不和其他任何人說話。** 它規劃工作、派出子 agent、替你和塔台溝通，只有屬於你的決定才回來找你。一件工作，一個分頁：每件新工作都開一個新的 Herdr 分頁。塔台、聊天者與子 agent 都不需要你理會；選用的主塔台接收跨工作區的指示。見[你怎麼使用它](https://wayne930242.github.io/pi-straw-boss/docs/zh-tw/guide/quick-start/#你怎麼使用它)，各圖示代表什麼見[圖示](https://wayne930242.github.io/pi-straw-boss/docs/zh-tw/guide/icons/)。

1. 在 Herdr 分頁裡開 pi，交給它工作。它會自己加入網；工作變多時升任為分頁的主 agent，工作區的塔台也會跟著開起來。
2. `/boss status` 列出每個分頁的主 agent 和各座塔台。
3. `/boss tower` 打開工作區的塔台和它的儀表板。
4. `/boss gui` 在瀏覽器看整張網。

交辦時，讓子 agent 跑自己待辦上的檢查，整批改動的檢查留給主 agent。
見[交辦時怎麼分配檢查](https://wayne930242.github.io/pi-straw-boss/docs/zh-tw/guide/quick-start/#交辦時怎麼分配檢查)與[交接工單](https://wayne930242.github.io/pi-straw-boss/docs/zh-tw/guide/concepts/#交接工單)。

## 常用指令

| 指令 | 作用 |
| --- | --- |
| `/boss` | 接手成為這個分頁的主 agent。 |
| `/boss releaser` | 指派[發布者][releaser-guide]，向整合員確認可部署的版本。 |
| `/boss status`、`/boss tower` | 列出主 agent 和塔台；打開塔台。 |
| `/boss head <訊息>` | 和主塔台說話。 |
| `/boss gui` | 在瀏覽器打開整張網。`/boss gui remote` 讓手機透過 tailnet 配對。 |
| `/boss send <名稱> <文字>`、`/boss answer` | 以老闆身分寫給任何 session；回答其他 session 正在等的對話框。 |
| `/boss memory` | 塔台的長期指示、決定和等待事項。 |
| `/boss auto on`、`/boss auto off` | 自動模式，你不在時用。 |
| `/boss server` | sb server：每台電腦一個的背景程序，負責執行塔台和提供網頁。 |
| `/boss roles-check [資料夾]` | 把每個角色 `tools:` 列的工具名稱，和這個 session 的工具比對。 |
| `/boss park`、`/boss unpark` | 機器負載過大時停放主 agent 的子 agent，之後再恢復（`all`：每個主 agent）。 |
| `/boss wrap` | 關閉前，選擇把未完成的個人待辦存入專案的本機 `ttt` 看板（Backlog），或留在原對話。 |

[releaser-guide]: https://wayne930242.github.io/pi-straw-boss/docs/zh-tw/guide/releaser/

所有工具和指令見[指令](https://wayne930242.github.io/pi-straw-boss/docs/zh-tw/reference/commands/)。

## 說明文件

[說明文件網站](https://wayne930242.github.io/pi-straw-boss/docs/zh-tw/)有正體中文和[英文](https://wayne930242.github.io/pi-straw-boss/docs/)版：概念、瀏覽器畫面、手機、主塔台、自動模式、合併火車、Straw Link、無人值守裝置、Herdr 外掛、設定，以及版本紀錄。
[docs/how-it-works.zh-TW.md](docs/how-it-works.zh-TW.md) 是完整的行為說明（[English](docs/how-it-works.md)）。

## 授權

MIT。瀏覽器畫面的圖示來自 [game-icons.net](https://game-icons.net)（Lorc 與 Delapouite，[CC BY 3.0](https://creativecommons.org/licenses/by/3.0/)）；見 [gui/ICONS.md](gui/ICONS.md)。標準、鴉閣與繪本使用的錄音不屬 MIT，依 Casper 音效庫的授權使用；見 [NOTICE.md](NOTICE.md)。
