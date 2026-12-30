---
title: 串流規則
description: 工具參數或回覆符合規則時，擋下工具呼叫或中斷回覆。規則可以只適用於指定角色。
---

要讓審查者不能執行 `npm run publish-demo` 這行指令，請在工作目錄建立 `.pi/rules/review.md`：

```markdown
---
agents: [reviewer]
condition: '^npm run publish-demo$'
scope: tool:bash
---
Review the release without publishing the demo.
```

啟動審查者，在它的 pi 工作階段輸入 `/ttsr`，就能查看載入了哪些串流規則、哪些檔案有問題。
這條規則只比對整行完全相同的指令，工人和主 agent 仍可執行。
即使沒有加入塔台，或 sb 伺服器停機，pi 仍會執行串流規則（TTSR）。

## 規則適用範圍

- 省略 `agents`，規則就適用於所有角色。
  `agents: [reviewer, worker]` 指定審查者和工人，`agents: [main]` 則涵蓋所有非子工作階段。
  沒有角色的子 agent 只套用不限角色的規則。
  找不到角色定義時，`/ttsr` 會在 `Problems` 列出角色名稱。
  若 `agents` 空白或格式有誤，TTSR 會提出警告，規則仍適用於所有角色。
- 同名規則以第一份符合角色的檔案為準。
  pi 先查工作目錄的 `.pi/rules`，再從專案往外查 pi-layers 公布的可信任規則目錄，最後查 `~/.pi/agent/rules`。
  沒有 pi-layers 時，只查頭尾兩個目錄。
  規則名稱就是去掉 `.md` 或 `.mdc` 的檔名。
- 若已有擴充套件註冊 `/ttsr`，Straw Boss 就交由該套件執行規則。
  輸入 `/boss doctor` 可以查到套件來源。

## 符合規則時怎麼處理

`condition` 可以寫一條正規表示式，也可以列出多條，符合其中一條就生效。
TTSR 預設比對 agent 的回覆文字和工具參數。
`scope` 可指定 `text`、`thinking`、`tool` 或特定工具，例如 `tool:write(*.ts)`。
設定 `globs` 後，只有檔案路徑符合樣式的呼叫才會觸發規則。

`interruptMode` 預設為 `always`：工具會在執行前遭攔截；回覆則會中斷，pi 以規則取代未完成的內容，讓 agent 重新回答。
`tool-only` 只攔截工具，`prose-only` 只中斷回覆。
若符合規則但不中斷（包括設為 `never`），pi 會把規則附在工具結果或回覆之後。

`repeatMode: once` 會記住已觸發的規則名稱，續接工作階段也不重複提醒。
設為 `repeatMode: after-gap`，經過 `repeatGap` 指定的回合數（預設 10）就能再次觸發。
攔截工具的規則每次都生效，重試也一樣。
