# Model breaker and fallback / 模型斷路器與備援

Set `towerRuns.modelBreaker` in `config.json` to stop towers and the head from failing run after run when their model's provider refuses every call (a used-up limit, an expired login).
An unattended tower or head run whose first model call fails before using a tool can quit as soon as Pi is idle; after 3 such failures in a row on one provider, no new run starts on it until one probe run gets through, and the events wait in the queue.
A usage limit holds until the reset its error names, a failed login is tried again every 30 minutes, or sooner when a held tower notices that you logged in again (at its next event, or within about a minute), and a message to the tower or `/boss tower retry` tries now.
The head gets one notice per hold, and each held tower's card shows the provider, the reason, and the next try.
The provider is the one Pi used, as each workspace's runs report it, so a gateway's model IDs are counted on the gateway, and projects with different default models do not hold each other.
`towerFallback` names a model on another provider, written `provider/model-id`; Pi may use no other provider for it. The server saves a slot under the hourly and daily caps before starting it. An optional `usageCeiling` also requires a fresh Claude 7-day reading below the ceiling, from a file that a tool of your own writes.
Unset, nothing changes. See [When a model provider fails](https://wayne930242.github.io/pi-straw-boss/docs/guide/model-breaker/).

在 `config.json` 設定 `towerRuns.modelBreaker`，模型供應商拒絕每一次呼叫時（用量用完、登入過期），塔台與主塔台就不會一次又一次地失敗。
塔台或主塔台若無人在場，第一次模型呼叫就失敗且未使用工具，Pi 可在閒置時立即退出；同一個供應商連續 3 次這類失敗後，就不再在它上面啟動新執行，直到一次試探執行成功，事件則留在佇列裡等待。
用量上限暫停到錯誤訊息寫明的重置時間，登入失敗每 30 分鐘再試一次；你重新登入後，被暫停的塔台會在下一個事件或約一分鐘內發現，並提早再試。對塔台寫訊息或執行 `/boss tower retry` 會立刻再試。
每次暫停主塔台只收到一則通知，每座被暫停塔台的卡片會顯示供應商、原因與下一次嘗試的時間。
供應商以各工作區的執行回報的為準，也就是 Pi 實際使用的那個，所以閘道的模型 ID 會算在閘道上，預設模型不同的專案也不會互相暫停。
`towerFallback` 指定另一個供應商的模型，寫成 `provider/model-id`；Pi 不會替它改用別的供應商。server 在啟動前會先儲存名額，受每小時及每天的上限限制。若設了 `usageCeiling`，也要有低於上限且仍有效的 Claude 7 天用量讀數，由你自己的工具寫入檔案。
未設定時行為不變。見[模型供應商故障時](https://wayne930242.github.io/pi-straw-boss/docs/zh-tw/guide/model-breaker/)。
