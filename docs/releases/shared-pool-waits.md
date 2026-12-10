# Board-link waits (unreleased)

A todo can wait on someone else's car, a train, a pool item, or another todo. Set `waitsOn` to the links separated by spaces. The sb server notifies the main holding the todo and follows a handover; a returned or dropped car does not release the wait. Ticket and release links stay open in this version.

After release, the `coordinating` and `orders-coordinator` skill instructions can replace manual car polling with these links. No ledger update is required.

Todo 可以等別人送出的車、整班列車、工作池項目或另一筆 todo。把連結用空格隔開填進 `waitsOn`，sb server 就會通知持有 todo 的主智慧體；交接後改通知接班者。車被退回或撤下不算落地。票單與發版連結在這版仍會維持等待。
