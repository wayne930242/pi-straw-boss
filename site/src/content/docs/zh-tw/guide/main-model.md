---
title: 如何選擇主 agent 的模型
description: 直接指定新主 agent 的模型，或讓 Jev 依主題選擇，再查看塔台記下的結果。
---

<!-- source: site/src/content/docs/guide/main-model.md @ 431f1052 -->

要替一個新主 agent 指定模型，呼叫 `boss_open_main` 或 `boss_fork` 時，在 `model` 填入完整的 `provider/model-id`。
請選用已登入的模型。
要固定思考強度，就在指定 `model` 時一起帶上 `thinking`，例如 `"thinking": "medium"`。
如果還得等塔台選擇，`boss_fork` 會回報 `model: pending tower pick`。

## 依主題選擇

沒有指定 `model` 時，塔台可以請 Jev 替新開的協調者或值守主 agent 分類。
塔台只提供主題名稱、範圍、程式庫、主 agent 的種類，以及請求者的名稱與種類，不會傳送請求內文。
火車和整合員會跳過這一步。

把下面的設定寫進目標工作目錄的 `.pi/jev-picks.json`，並把模型換成你能使用的模型。
要讓多個專案共用這條規則，請寫在 `~/.pi/agent/jev-picks.json`。

```json
{
  "mainModel": {
    "criteria": {
      "billing": {
        "description": "Implement invoices and payment reconciliation.",
        "kinds": ["coordinator"],
        "result": {
          "model": ["openai-codex/gpt-6.3-astra", "claude-bridge/claude-opus-5-5"],
          "thinking": "medium"
        }
      }
    }
  }
}
```

在類別的 `result` 或 `mainModel.fallback` 裡，`model` 可以填一個完整的 `provider/model-id`，也可以按優先順序列出一個以上的模型，不能重複。
啟動時，塔台會依序查看工作階段可用的模型，選第一個已登入且支援指定思考強度的模型。
如果都不符合，pi 就沿用預設值。
`model:` 那一行會說明跳過各模型的原因，例如 `skipped openai-codex/gpt-6.3-astra has no configured authentication`。
如果模型名稱拼錯，`sb_doctor` 會提出警告，其他候選模型仍可使用。
塔台不會探測供應商的服務是否中斷，啟動後也不會切換模型。

如果只有這條規則，值守主 agent 會沿用 pi 的預設模型，塔台不會呼叫 Jev。
設定有誤時，`sb_doctor` 會指出檔案和欄位。
修正前無法自動選擇新模型，但仍可直接指定，塔台會附上警告。

## 查看塔台的選擇

塔台的回覆和新主 agent 的第一則提示可能會寫著 `model: billing → openai-codex/gpt-6.3-astra · medium (Jev 0.86)`。
其中 `billing` 是類別，`0.86` 是 Jev 的信心分數。
`(given)` 表示呼叫者指定了模型。
`pi default (no categories)` 表示沒有適用的規則。

塔台會把候選清單和選擇結果記在主題裡。
重試、重新啟動或交給接班者時，即使設定已經改了，塔台仍會沿用紀錄，並標出 `(recorded)`。
修改規則不會更換執行中的主 agent 所用的模型。
如果規則的結果用 `thinkingBias` 取代 `thinking`，畫面上的 `auto` 表示思考強度可以隨每則提示調整。

在本機戰況板上，把游標移到主 agent 名稱旁的模型，就能看到選擇來源，若有類別也會一起顯示。
使用 `board_read` 時，請看本機那一列的 `model` 欄位。
