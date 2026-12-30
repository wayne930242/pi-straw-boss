---
title: 合併火車
description: 把專案裡審查過的分支批次放進火車，讓重型關卡每列火車只跑一次，而不是每個分支跑一次。
---

專案可以為每個 app 設一條合併火車。
不再由每位協調者合併自己的分支，而是由一位**整合員**主 agent 把協調者的分支當成**車廂**，組成**火車**。
每列火車把它的車廂合併在一起，讓合併後的結果只審查一次，並只跑一次重型關卡（lint、建置、完整測試）。
app 列出部署階段時，火車會接著部署。

這是選用的，依 app 設定，寫在專案的 `apps.json`。
沒有 `integration` 欄位的 app 維持舊的流程。

## 誰做什麼

| 誰 | 做什麼 |
| --- | --- |
| **協調者**（主 agent） | 審查自己的分支（沒有 P0 或 P1 發現），跑它這次變更的行為測試與專案 skill 的輕量檢查，跑 app 要求的驗收（經你點頭），然後用 `call_tower` 的 `why: shared` 送出**車廂單**。 |
| **塔台** | 把車廂單轉給專案唯一的整合員（沒有在跑就開一個），並在整合員要求時開出每列火車。 |
| **整合員**（`integ <project>`） | 接收或退回每節車廂、組成火車，並請塔台開出它們。它不監督火車。 |
| **火車**（`train 1106m`） | 為一列火車而開的獨立 session，做下面的步驟。它從不等人。 |

```mermaid
sequenceDiagram
  participant C as 協調者
  participant T as 塔台
  participant I as 整合員
  participant R as 火車
  C->>T: 車廂單
  T->>I: 轉發車廂單
  I-->>C: 已收到或已退回
  I->>T: 要求開一列火車
  T->>R: 開出火車
  R->>R: 下面的步驟
  R-->>C: 已落地或已放棄
```

火車做完這些步驟就結束：

1. 在 worktree 裡把車廂組裝到最新的 base 上。
2. 請一位全新的審查者讀組裝結果。
3. 跑完整的關卡。
4. 合併，並監看 pipeline。
5. 在它的階段有寫的地方部署並驗證。
6. 失敗時回滾或回報。

火車會在專案 `apps.json` 的 `dir` 指定的 app 資料夾裡啟動，讓 pi 在建立組裝用的 worktree 之前就能讀到 app 的指示。
例如，`"dir": "apps/web"` 指的是專案根目錄下的 `apps/web`，清單不能指定啟動目錄。

若已啟用直接發車，火車啟動受阻，且尚未建立步驟、執行監看程式或變更車廂狀態，就照以下步驟重試：

1. 火車先呼叫 `call_tower`（`why: blocked`、`reply: false`），說明啟動失敗的原因。
2. 火車再呼叫一次 `call_tower`（`why: blocked`、`reply: false`），訊息只寫 `abort-before-assembly`。
   接著結束這一回合，保留窗格。
3. 原先發車的本機整合員先排除問題，等火車閒置。
   只有這位整合員能重試：呼叫一次 `call_tower`（`why: shared`），訊息第一行寫 `retry-before-assembly: <舊 session 的完整 id>`，從第二行開始照原文貼上清單。
4. sb 請舊火車確認中止並退出，等到舊 session 和窗格都消失，才以原來的代號、車廂和發車設定開新 session。

若 sb 無法確認交接結果，請用回覆中的 session id 查詢新火車的狀態或紀錄，不要重送。
只重送原清單不會另開新火車。
如果找不到舊 session、火車已有看板目錄，或發車後又加了車廂，sb 就拒絕更換 session。

車廂有四個狀態，sb server 會為每一個發通知給協調者：

```mermaid
stateDiagram-v2
  [*] --> received: 整合員接受車廂單
  [*] --> returned: 整合員拒絕它
  received --> landed: 火車合併了它
  received --> dropped: 火車放棄了它
  landed --> [*]
  returned --> [*]: 通知協調者
  dropped --> [*]: 通知協調者
  returned --> received: 同一個 head 再送一次
  dropped --> received: 同一個 head 再送一次
```

被退回或被放棄的車廂，如果協調者把車廂單改好、用同一個 head 再送一次，會像新車廂一樣被接收或退回。已經落地的車廂不會再被接收：一節車廂只落地一次，再送一次的協調者會被告知它已經在 base 上。整合員收車時指名已經開出的火車，只要那班火車還沒跑第一輪 assemble，車廂就會加入它，sb 也會通知火車把它組裝進去；之後的收車會被拒絕，車廂改搭下一班。

交車後，sb 會讓協調者的待辦跟著車廂走，協調者不必回報，也不必守著等。落地後還要做的事寫在車廂單裡，一件一行 `then:`；沒有就寫 `then: none`。sb 會挑出跟車廂的票有關的待辦。如果它挑錯，或說看不出是哪一個，就在車廂單加上 `todo: #<編號>` 再送一次。

- **已接收：** sb 把待辦標為已交車並完成。接著做下一件能做的事；沒有其他工作，就呼叫 `boss_wrap`，在摘要寫明車廂和 head。
- **被退回或被放棄：** sb 重新打開同一個待辦、寫上原因，並喚醒協調者。
- **已落地：** `then:` 列的事會變成一個新待辦，附上版本和 commit。沒有列就不通知；但如果沒有待辦跟著這節車廂，sb 會請你把它完成的那一個關掉。

只有需要這次合併結果的工作才等，車廂落地時 sb 會清除那個等待。協調者收工後，被退回或被放棄的車廂直接交給塔台重新分派，`then:` 列的事則放進工作池。更新後第一次啟動會處理哪些等待，可以先用 `cli.mjs train waits` 查看。

整合員：

- 一個專案在整台電腦上只有一位整合員。它的專案是 `apps.json` 最上層的 `integration.project`，沒有就用 repository 的資料夾名稱；你的整合員若已經用別的名稱在跑，就設定這個欄位。
- 你已經用自己的名稱在跑的整合員（例如 `integ web` 與 `integ api`）會留著：塔台不會在它們旁邊再開一個，而是把每張車廂單轉發給跑那個 app 火車的那一個。
- 在共用的機器上，為隊友的裝置開的主 agent 用同樣的方式送出車廂單。

火車落地後若需部署至客戶環境，請指定[發布者](/pi-straw-boss/docs/zh-tw/guide/releaser/)，由它向整合員確認可部署的版本，並另行取得部署授權。

## 看車廂在哪

用 `/boss cars` 在終端機查看車廂和進度。在瀏覽器打開協調者的單位卡，點車廂上的「看這列火車」，就會跳到調車場裡的那列火車。見[車廂與調車場](/pi-straw-boss/docs/zh-tw/guide/browser-view/#車廂與調車場)。

## 你要設定什麼

- **`apps.json`**：頂層的 `integration`（`skill`、`minCars` 4、`budget`、`maxHeavy` 1、`maxCars` 4（設預算時為 32）、`maxWaitMin` 60、`maxTrains` 3），以及每個 app 的 `integration`（`base`、`skill`、`stages`、`accept`、`targets`）。[`prompts/apps-config.md`](https://github.com/wayne930242/pi-straw-boss/blob/main/prompts/apps-config.md) 說明每個欄位。
- **疊車。** 每個 app 的 `integration.overlap: 1` 讓下一列火車在仍在合併的火車 head 上組裝並跑檢查，等那列火車合併後再重切到 base 上；重切只改到 `integration.recutIgnore` 列出的路徑（例如 `["CHANGELOG.md", "package.json#version"]`）時，檢查照舊成立。合併會 squash 或 rebase 的 app 請維持 `0`（預設）。`sb config` 分類設定鍵之後兩者就是權限鍵；在那之前，每次變更都在 commit 訊息寫明理由。見[疊車](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/#疊車)。
- **階段。** `merge` 一定有，之後可選 `deploy`。`auto` 目標憑設定裡的長期指示接受每列火車；`strict` 目標（預設）只在每張車廂單都帶著你對它的授權時才接受火車。
- **專案 skill。** 把專案的檢查和步驟寫在這裡。見[撰寫專案 skill](#撰寫專案-skill)。

## 撰寫專案 skill

把專案的檢查和步驟寫在 pi 能載入的 `SKILL.md` 裡。
在 `apps.json` 的頂層 `integration.skill` 填入這個 skill 的 `name`，不是檔案路徑。
個別 app 可以用自己的 `integration.skill` 覆寫預設值；只有設了 `integration` 的 app 才會用合併火車。
設定檔放在 repository 根目錄的 `.straw-boss/apps.json`；沒有這份檔案時，就讀 `.claude/straw-boss/apps.json`。

Straw Boss 依照 [`integrating` skill 的專案 skill 契約][project-skill-contract] 找段落，標題必須一字不差，包含 `##` 和英文字母的大小寫。
合併火車不讀專案 skill 的其他部分。
如果你的專案 skill 和 `integrating` 會因同一項工作觸發，請在專案 skill 寫明流程依 `integrating` 執行。
下表標為「整合員」的段落供負責整批車廂的整合員使用；發車後，由火車自己的 session 執行步驟。

| 標題 | 誰讀 | 要寫什麼 | 必填嗎？ |
| --- | --- | --- | --- |
| `## Light checks` | 協調者 | 交接前要跑哪些檢查，以及怎麼回報結果。 | 必填 |
| `## Train assembly` | 整合員 | 合併各節車廂後、跑關卡前要做的專案步驟，例如重排 migration 或重新產生快照。 | 非必填 |
| `## Full gates` | 整合員 | 要跑哪些重型檢查、哪些要在低負載時跑、怎麼找出造成失敗的車廂，以及哪些失敗可以當成偶發問題重跑。 | 必填 |
| `## Merge` | 整合員 | 怎麼把火車合併到整合分支。 | 必填 |
| `## Post-merge` | 整合員 | 合併後要監看什麼、怎麼確認發版，以及由誰關閉票單。 | 非必填 |
| `## Deploy` | 整合員 | 各目標的部署方式與順序、除了車廂單的 `auth` 還需要什麼，以及部署失敗時怎麼回滾。 | `stages` 包含 `deploy` 時必填 |
| `## Deploy verify` | 整合員 | 要用什麼證據確認各目標正在跑這列火車的版本。 | `stages` 包含 `deploy` 時必填 |
| `## Acceptance` | 協調者 | 哪些車廂要做哪些驗收、交接前在哪裡做、怎麼做，以及是否允許驗收通過後再改動分支。整合員不做驗收。 | app 在 `integration.accept` 列了驗收種類時必填 |
| `## Urgent lane` | 整合員 | 車廂何時可以插隊，以及能不能中斷正在跑的關卡。沒寫可以中斷，就不中斷。 | 選填 |
| `## Load` | 整合員 | 專案的鎖名稱和負載門檻。 | 選填 |

少了必填標題，整合員就不發車，會用 `why=blocked` 通知塔台，指出哪一處設定有誤。

複製下面的 `SKILL.md`，把提示換成你專案的做法，用不到且非必填的段落可以刪掉。

```markdown
---
name: project-merge-train
description: 專案的分支已通過審查、準備搭上合併火車時使用。
---

合併火車的流程依 `integrating` skill 執行。

## Light checks
列出交接前要跑的指令，以及怎麼回報結果。

## Train assembly
列出合併各節車廂後、跑關卡前要做的事。

## Full gates
列出重型檢查、哪些要在低負載時跑、怎麼找出失敗車廂，以及哪些偶發失敗可以重跑。

## Merge
說明怎麼把火車合併到整合分支。

## Post-merge
寫明合併後要監看什麼、怎麼確認發版，以及由誰關閉票單。

## Deploy
按順序列出部署目標、每個目標的步驟、`auth` 之外的前提，以及怎麼回滾。

## Deploy verify
寫明怎麼確認各目標正在跑這列火車的版本。

## Acceptance
寫明哪些車廂要做哪些驗收、在哪裡做、怎麼做，以及驗收後還能有什麼變更。

## Urgent lane
寫明車廂何時可以插隊或中斷正在跑的關卡。

## Load
寫明專案的鎖名稱和負載門檻。
```

[project-skill-contract]: https://github.com/wayne930242/anchorloop/blob/master/skills/integrating/SKILL.md#project-skill-contract

## 合併火車契約

火車的程序不在 Straw Boss 裡。
它是兩個 skill：`integrating`（合併）與 `deploying`（部署），Straw Boss 把它們留白的地方補上。
Straw Boss 不指定套件：pi 載入的這兩個 skill，各自要在 frontmatter 宣告**合併火車契約**第 1 版。

```yaml
metadata:
  merge-train-contract: "1"
```

第 1 版就是 Straw Boss 的 prompt 對這兩個 skill 的假設：

- 它們名為 `integrating` 與 `deploying`，階段是 `merge`，之後可選 `deploy`。
- 它們從 session 的指示讀一個 `## Seam bindings` 區塊，接縫有 Handoff route、Batch owner、Approval、Record、Escalation route、Settings 與 Step runner。
- 它們照[專案 skill 的標題](#撰寫專案-skill)找專案的檢查，標題一字不差。
- 車廂的協調者在交接之前照 `## Acceptance` 跑完驗收；火車沒有任何階段等人。
- 車廂以 `car:` 車廂單送來，帶著 `auth`、`accept`、`deploy`、`departs` 與 `coordinator`。
- 設定有 `base`、`skill`、`stages`、`accept`、`targets`（`auto` 或 `strict`）、`minCars`、`budget`、`maxHeavy`、`maxCars` 與 `maxWaitMin`。

版本是整數，只有在照前一版寫的宿主會出錯時才往上加。
還能服務舊宿主的 skill 把兩版都列出來：`merge-train-contract: "1 2"`。

Straw Boss 自己檢查這項宣告，因為模型讀 skill 分不出程序是舊的還是新的。
兩個 skill 都宣告契約之前，火車和整合員會改變東西的 `todo` 與 `MonitorCreate` 呼叫都會被拒絕並附上原因，也不會有火車發車。

[pi-anchorloop](https://www.npmjs.com/package/pi-anchorloop) 是其中一個實作，Straw Boss 也是搭配它開發的。
2.16.3 是第一個在 skill 裡宣告第 1 版的版本；更早的版本沒有宣告，Straw Boss 會拒絕。

## 在一台電腦上關掉它

在 `herdr server` 與它的 session 的環境裡設 `STRAW_BOSS_INTEGRATION=off`，或在[設定](/pi-straw-boss/docs/zh-tw/reference/configuration/)裡設 `"integration": "off"`。
這樣就沒有主 agent 或塔台會擔任整合員，合併或部署要等你開口，`apps.json` 裡的 `integration` 也會被忽略。

## 指令

`node dist/server/cli.mjs train status` 列出每列火車、它的步驟、等待、鎖與車廂。
`train check` 在車廂單送出前驗證它與它的驗收證據，`train clear` 釋放 session 已不在的火車仍持有的東西。`train end` 結束一列不會再有 land 步驟來結束的過時火車（它的車廂都離開了，或它的 session 在合併後死掉），結果是附 commit 的 `landed` 或 `none`，加上原因與證據；`landed` 的結束會列出整合員為這列火車收下的車廂，整合員再逐一用 `train_car landed` 設定。`train status --state stale` 列出剩下的。sb server 重啟後，仍在跑的火車的 `train_car` 會被拒，直到它的整合員請塔台用同一份清單再開一次：塔台把在跑的火車收回來，不開新分頁，它也能照常落地。

規則見[合併火車](/pi-straw-boss/docs/zh-tw/reference/how-it-works/how-it-works/#合併火車)。
