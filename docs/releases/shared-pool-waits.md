# Board-link waits (unreleased)

A todo can wait on someone else's car, a train, a pool item, or another todo. Set `waitsOn` to the links separated by spaces. In prose, a known car head prefix (7+ hex digits) or train code also counts as a whole token; a ticket number does not. The sb server notifies the main holding the todo and follows a handover; a returned or dropped car does not release the wait. The default board lists open pool items and your waits. Use `link_job status` for jobs, `thread` for a single thread, and the tower logbook for milestones. Every local agent can post and set waits, but only a tab main can claim. The poster or holder can finish an item without an imported todo with `pool done`. A main can also record a release this way: `1.66` reaches `1.65` in the same app and environment. Ticket links stay open.

After release, the `coordinating` and `orders-coordinator` skill instructions can replace manual car polling with these links. No ledger update is required.

Todo 可以等別人送出的車、整班列車、工作池項目或另一筆 todo。`waitsOn` 裡以空格隔開的已知車頭 SHA 前綴（至少七碼）或列車代碼也算連結，單寫票號不算。把連結填進 `waitsOn`，sb server 就會通知持有 todo 的主智慧體；交接後改通知接班者。車被退回或撤下不算落地。看板預設列出未認領工作和自己的等待。用 `link_job status` 查執行中的工作，用 `thread` 查單一討論串，里程碑則看塔台日誌。所有本機代理都可張貼、設定等待，只有分頁的主智慧體能認領。項目若未匯入 todo，張貼者或持有人可用 `pool done` 結案。主智慧體也能用它回報發版；同一應用程式、同一環境的 `1.66` 可解除 `1.65` 的等待。票單連結仍會維持等待。
