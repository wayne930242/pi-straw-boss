# Auto mode in two stages: one round of questions, then rest (2026-12-25)

Status: T1 to T7 are built on `feat/auto-alert`; T8 is in the separate skills project. Base `rc/0.188.0` (`12cc0c7f`). It extends [auto mode](2026-11-09-auto-mode.md) as amended by [auto return](2026-11-21-auto-return.md), and stores its questions as [Asks](2026-11-28-boss-asks.md). [Wait cards](2026-11-07-wait-cards.md) keep their own owner.

## Boss words (binding, 2026-12-25)

> 「auto on 以後，很多工作都會因此卡住，因為所有問題都會被擋住。我認為 auto on 應該分兩個階段：auto alert，然後讓 agent 把今晚要做的事情、何時休眠，回報到我打 auto alert 的那個 agent，然後有什麼授權、要確認的，都先直接問我一輪，然後 auto on 的時候，就以該休眠時間為目標通知大家我要休息了才對」

> 「這應該是 auto alert 之後可以帶 prompt 吧？不用把時間寫死」

> 「未來api你通知他們以後你不要阻塞，然後他們回報是直接用決策卡片給你，然後你這邊提出來讓我確認之後決策直接送回原本的發問者（可以允許你調整我們的 ask 套件）」

For new questions after auto on, he picked **能復原的照建議做，早上列給你**: "代理有明確建議、做錯可以改回來的，就先做，早上列清單讓你看、可以改回。正式區、刪除資料、誰能看或改資料、花錢、對外發送，除非睡前你已經同意，否則一律等你。" It holds for all projects.

## The design in short

1. `/boss auto alert [words]` returns at once. The server tells the mains, and the session he typed it in is the **collector**.
2. A main answers with one CLI command: its plan for tonight, and its needs as **need cards**. No session gets a new tool.
3. A need card is an Ask of a new kind, `need`, in the Ask store. The collector never words one.
4. He opens the **sheet** when he likes: every open card by project, "all as recommended" for a group, single ones taken out, the rest left open.
5. His answer goes from the card to the session that asked, written by the server. The stored record is the proof.
6. `/boss auto on [words]` tells everyone he rests, until when, and who owns sleep.
7. After that, a new question is posted with the same command. The server, not the agent, says "go on as recommended" or "this waits".
8. `/boss auto off` lists what went by the rule with how to undo it, what waited, and what each project reached of its plan.

## What the first rounds showed

Read from the state folder and the round's files as counts, kinds and times only.

| Fact | What it asks of the design |
|---|---|
| The shell loop that sent the alert was cut off after 23 of 36 mains | The server sends, and records who took it |
| 35 of 36 reports were in by 00:42, five minutes after the first send; the collector had set 01:00 | No deadline; he starts with what is there |
| 37 report files: 32 needs in words, 2 that name an open wait card, at most 4 from one main; 2 files had nothing at all | One command takes a plan and several cards |
| Needs by kind: production 13, product 5, other 5, who may see 4, outside 3, delete 2 | 22 of 32 fall under his five exceptions, so the round matters more than the rule |
| Options: 24 needs have two, 8 have three. Longest option 41 characters, longest question 160 | Fits an Ask (120 and 500). A wait card's label holds 24, and 4 options are longer |
| He changed the time after the alert was out | New words amend the round |
| Night of 12/23 to 12/24: 19 blocked calls answered by towers, 16 with basis `none` | The rule cannot depend on a tower's memory |

## Where a need lives

**An Ask, not a wait card.** Tower memory takes 12 open waits per tower, a press queues an event that starts a tower run, and only a tower run writes a card. Thirty answers in a round would start up to thirty runs. The Ask store has the parts needed: one file per question, first valid answer wins, a digest, replay of a resent answer, survival of a restart. This is also the direction of the earlier ask design: one question, one store, one answer path.

New on `AskRecord` (`src/server/askstore.ts`), with `kind: "need"`, `blocking: false` and exactly one question:

```ts
need?: {
  round?: string;            // the round it joined
  why: string;               // ≤160
  recommend: number;         // index of the recommended option
  because: string;           // ≤160, why that one
  touches: Touch[];          // [] is written as "none"; production | delete | access | money | outside
  where: Place[];            // every place in which it changes something; own | test | ticket | elsewhere
  undo: string | false;      // how to undo it, ≤160; false: it cannot be undone
  without: string;           // ≤160, what stops with no answer
};
ruled?: { option: number; at: number; undone?: number }; // the night rule let it go; never an answer of the boss
held?: "undo"; // it waits for the form of its undo alone (The undo, below)
told?: { status: "waiting" | "delivered" | "gone"; batch: string; at: number; fails?: number }; // whether the asker heard his answer; `batch`: the submit it came in
over?: number; // when his answer that covers an act ended
```

- **A card never changes.** Other words are another card, so what he approved is what was stored. The asker may withdraw an open one.
- **Where it changes something.** `where` is required and holds one or more of four places. A missing or unknown one refuses the command, and the refusal explains the four. A card stored before the field was there reads as `elsewhere`.
- **`ruled` is not `answer`.** The record closes with `closed.why: "rule"`. A reader of answers can then never take the rule for his word.
- **A gone asker.** A card follows a rotation (`rotatedTo`). Otherwise it closes as `asker-ended` after `GONE_MS`, as a blocking Ask does today, and the lists name it.
- **Secrets.** Every text field passes `secretShaped`; a hit refuses the whole command and names the field.
- **How long a card is kept.** Other questions push none out. His answer about the product itself is kept 90 days, his answer that covers an act 14 days after it ended, and a card with no answer of his 14 days. One whose asker has yet to hear his answer is kept until it has. The end of an answer is written on its card, so a later night or a lost return list brings no permission back.
- **Wait cards stay where they are.** The sheet shows open ones in the same list and presses them through the existing `tower-memory` press. A main does not post a card for a wait that is open already.

## Our ask package

`ask_user_question` is served by `@juicesharp/rpiv-ask-user-question` 2.16.0: a third-party package (MIT), installed from npm, not ours and not a fork.

| Needed | rpiv 2.16.0 |
|---|---|
| Many cards in one sitting | At most 4 questions a call |
| One answer for a group, with single ones taken out | No |
| Leave some open and return to them | A partial submit ends the call; the blanks are only named in the result |
| Send each answer to another session | No: the result goes to the calling tool |
| Cards that arrive while it is open | No: the questions are fixed at the call |

**Decision: no fork.** Four of the five are about where a question lives, which is the store's job. sb already draws its own question panel (`src/waitquestion.ts`), and the sheet is built beside it. `ask_user_question` stays the way to ask him in one's own tab while he is there.

## Stage one: the alert

### The command

`/boss auto alert [words]` in pi, under the same conditions as `/boss auto on`: a screen, no tower run, no teammate's turn, an attended device. It grants nothing and switches nothing, so it needs no confirm. The handler sends `auto-alert { words }`, prints whom the server is telling, and hands the collector's agent one message with his words and its duties. The words are free text of at most 1,000 characters, kept verbatim.

The primary server writes the round to `auto-round.json` beside `auto.json`:

```ts
interface Round {
  v: 1; id: string; state: "collecting" | "night" | "ended";
  collector: { session: string; name: string };
  words: { text: string; at: string }[];      // the last one counts, all are kept
  until?: string;                              // the target, ISO
  asked: { session: string; name: string; workspace: string; told: "waiting" | "delivered" | "failed" | "gone";
           got: number; tries: number; fails?: number; next?: number }[]; // `got`: how many of `words` it has been sent
  skipped: { name: string; why: string }[];
  plans: Record<string, { tonight: string[]; until?: string; safeStop?: string; reached?: string[]; at: string; name: string }>;
  sent?: string;                               // when the last main was first told
  wake?: { to: string; text: string; fails?: number; done?: string }; // the collector's one wake, as it was worded
  ended?: string;
}
```

It is a separate file on purpose. A session on an older build checks the hash of the fields it knows in `auto.json`; a new hashed field there would read as a broken file, and that session would miss auto on.

### Who is asked

Live local mains on the net, standing ones included, that have an open todo, a running turn, background work, an armed loop or an open wait. Trains, subagents and members go through their main. Towers, mains opened for a teammate's device, and other Herdr slots are not asked. Mains with nothing open are listed as skipped; the on notice still reaches them.

The filter will not save much: on 12/24 there were 36 mains and 447 open todos. The price is one model turn per main, so the server sends four at a time, five seconds apart, which reaches 36 mains in under a minute.

### The message and the answer

The message is written by code and sent by the server (`tellonce.ts`, kind `auto_notice`). `tellVia` does not say whether a session may have a message it could not confirm, so it cannot send one twice safely: `tellOnce` counts only the receipt of the session it is for, and the record keeps the try before the send. After a restart, or when the end is unknown, the same message goes under the same id, which its receiver takes once; after a sure failure it goes under a new one, because the broker answers an id it knows with the failure it had. A main is tried four times, 15 seconds apart, then it is untold until the words change or it rotates. It holds his words verbatim, "this is not auto mode yet and grants nothing", the command below with its absolute path, the four places of `where` and the form of `undo` in one line each, and what waits at night. Everything a main needs is in it, so **a session on the older build can take part without a reload**.

```sh
node <package>/dist/server/cli.mjs auto report <<'JSON'
{ "tonight": ["…"], "until": "05:30", "safeStop": "…",
  "needs": [{ "q": "…", "why": "…", "options": ["…", "…"], "recommend": 0, "because": "…",
              "touches": ["production"], "where": ["elsewhere"], "undo": "…", "without": "…" }] }
JSON
```

- The caller is the session in `PI_INTERCOM_SESSION_ID`; a shell with `PI_SUBAGENT_ID` is refused, as in `cli.mjs reload`.
- All failing fields come back in one refusal. A pass returns the `Q<n>` of each card.
- A second report replaces the plan and adds only cards whose digest is new.
- One report carries at most 12 cards, 20 lines of 160 characters for tonight and as many for `reached`; one session has at most 20 open cards. A report with `reached` alone leaves the plan as it is.
- A question he answered with a condition or in his own words may be posted anew with `auto ask`; any other the session has already is named again.
- `auto ask` posts one card, `auto withdraw Q12` takes one back, `auto show Q12` prints a record. **There is no command that answers a card.**
- The message tells the main to think ahead to conditional needs ("if the tests pass, deploy X to Y?") and to leave out what his words, a standing instruction or an answered card already settle.

### Who is woken

The server gathers. It wakes the collector's agent once: when every asked main has reported, or three minutes after the last send if a card is open, whichever comes first. The message says how many cards wait and to call `boss_wait_ask`. Nothing waits for the last main. Later cards raise only the count in the collector's status line: `今晚 23/36 已回 · 14 張待決 · /boss auto ask`.

### Changed words

A second `/boss auto alert <words>` while a round is collecting **amends** it. Cards, answers and plans stay. The new words go to everybody asked, with "report again only if this changes your plan or your needs". Typed in another session, it also moves the collector there.

### The target time

No code reads a time out of his words. The collector sets it with `cli.mjs auto until 11:00`, accepted only from the collector's session. If his words name none, it proposes the latest `until` of the plans. The sheet's head and the confirm of auto on both show it, so he sees it before it counts.

## The sheet

It opens in the collector's terminal in two ways: he types `/boss auto ask` (which works in any local pane), or the agent calls `boss_wait_ask` with no ids. The tool exists and is the collector's only step: it names no card and words nothing.

```text
今晚 · 做到 11:00 · 23/36 已回 · 14 張待決
MP Center（6）
 ✓ Q12 把修正版放上正式區？            → 測試通過就放（建議）   正式區 · 可退回
 ✓ Q13 舊草稿要不要留到下週？          → 保留（建議）           可復原
 · Q17 這批舊檔可以刪掉嗎？            → 先不刪（建議）         刪除 · 不能復原
Skald（5）
 …
原有等待卡（3）
Enter 選擇 · ↑/↓ 移動 · 按 n 新增備註 · Tab 切換問題 · Esc 取消
```

- **Enter** opens the card: question, why, options with the recommended one first, undo, what stops without it. He may pick another option, add a condition to it, write his own answer, or decline.
- **Use seen recommendations**, a row of the confirmation, marks the recommendation of every open need card whose version was fully shown on screen and that has no answer or draft.
  The list counts cards above and below the screen; a detail counts lines. Enter scrolls to unseen options before it can mark one.
- **Tab** and Shift+Tab, or → and ←, change cards. Behind the last card stands **Submit**, the confirmation: the marked answers, their number and their kinds.
  In a sheet he opened himself, Enter sends after a fresh check. ↑ and ↓ move between its rows, Esc leaves without sending and most other keys return to the card without marking.
  In a sheet the agent opened, the cursor starts on **Back to edit**: ↓ moves to the send row, and Enter sends only from there.
  A sheet he opened turns to that order at the first Enter on the send row once a paired device typed into it: the phone shows the review later than the terminal, so that Enter may have been meant for the last card.
  In both, an Enter on **Submit answers** within one second of the counts appearing sends nothing; **Back to edit** works at once. The confirmation stays, says so and starts the second again.
  The second is counted in ticks of the running process, not by the clock: while it stands still he sees nothing new, and his keys wait.
- **Esc** from the list leaves with nothing sent. Marks survive a reload of the same session in the same process, by card key and digest.
- New cards join their group while the sheet is open and never move the row he is on.
- Doubles are not merged. Merging needs someone to reword two cards, and that is the copy he ruled out. Cards of one project stand together, which is where doubles meet.
- The sheet ends itself after ten minutes without a key, so the collector's turn is not held for ever.

### Focus, drafts and recovery

Herdr shows the pane as waiting for an answer while the sheet is open.
The sheet opens unlocked and the first key works, however it was opened (the owner, 2026-12-31).
The same holds for a restored draft, a refreshed list and the return from a confirmation.
Opening, marking and sending require a frame showing the target, so a key handled before the frame is painted does nothing there.
A refresh keeps the cursor on the same question. When that question was answered, withdrawn or replaced, it stays under the cursor with nothing to choose until he presses Tab, Shift+Tab, ← or →; no other card takes its place. ↑ and ↓ do nothing there: they may have been meant for its options.
When the card under the cursor is revised, the cursor stays on the option with the same words. If that option is gone, it stands on none, and Enter does nothing until he moves.
The sheet the tool opened, or one that took more than a second to appear, starts its confirmation on **Back to edit**: he may be typing elsewhere.

Text typed for elsewhere may then mark cards. It must not send them.
No pause and no speed tells a typed Enter from a meant one, so sending from such a sheet needs a key that no text produces.
That key is ↓, which already moves through every list of the sheet, and the confirmation names it.
The cursor starts on the harmless row, a repeat event does not move it, nor does a ↓ in the first second of the confirmation, and the send row must be on screen before Enter counts.
What remains needs a tick, the Submit tab, a stray ↓ over a second later and an Enter.

A paste is recognised by pi's bracketed paste, which arrives as one event, and marks nothing.
The time between keys is not evidence on the list: a stalled process handles separate presses together.
A terminal that does not bracket a paste delivers it key by key, like typing.
In an editor an Enter therefore waits 10 ms: words that follow at once are the next line of such a paste and stay in the editor. A Tab that begins that line stays in the text like a pasted one. Any other key lets the Enter through first.
On the confirmation, where a wrong key can send, keys handled less than 30 ms apart still count as a burst and send nothing.

If a look finishes in the 30 ms after an Enter on the confirmation, the key still works unless a card it acts on changed. In that case the sheet asks for the key again.
If Enter arrives during a check, the confirmation says **Checking…**. The same check accepts that Enter once if the confirmation still stands and the marked versions match.
Outside the editor, a paste or another multi-character event cannot mark or send a card.
If the card closes during an edit, the text stays available to copy. Enter sends nothing.

The editor counts remaining characters against 2,048 bytes for a condition or 8,192 for an answer, preserving excess text for editing.
The Tab key does nothing in the editor. A paste keeps its tabs and newlines and reports the number of other control characters removed.
A failed look pauses sending until the server answers and the sheet checks the card versions again.
After 60 seconds of failures the sheet closes and reports what it kept. It restores a draft only for the same session, card and digest.
When a card changes or closes, the terminal prints the draft and the words inside its mark for copying. It does the same when his own key removes such a mark, or puts a condition in place of his own answer or the other way round.
On `/new`, `/resume` or a fork, pi clears the chat after the session has ended, so the next session of the same process shows the words.
On quit they go to stdout once the screen has stopped. They are never in a tool result or a file.
The result of answers on their way when the session ends follows the same path. The shutdown waits up to two seconds for it, then says the result is unknown.
Held Backspace, ← and → repeat in the editor, including in Kitty terminals.
The collector's status line follows a rotation and returns after a teammate's turn.

### 清單操作與草稿

打開清單時，Herdr 會顯示這個分頁正在等你回答。
清單一打開就能操作，第一個按鍵就有效，不論是你還是智慧體打開的。
要打開、勾選或送出，必須先看到對應的畫面。
游標所在的卡片在別處回答、撤回或換掉時，畫面會停在原卡，沒有選項可按；按 Tab、Shift+Tab、← 或 → 才換到別張。
卡片內容改過時，游標留在同一個選項；那個選項不在了，就不會停在任何選項上。
在清單或確認畫面貼上文字，不會勾選或送出。終端機沒有標示為貼上的文字，會當成你在打字。在確認畫面，接連按鍵相隔不到 30 毫秒也不會送出。

箭頭旁的數字表示畫面上方和下方各還有幾張卡或幾行字。
確認畫面的「採用看過且未答的建議」會勾選所有完整顯示過、還沒回答也沒有草稿的建議。
卡片裡還有選項沒顯示過，按 Enter 會先捲到那裡。
按 Tab 走到最後的「Submit」，核對答案、張數和種類，再按 Enter 送出。
如果清單是智慧體打開的，要先按 ↓ 移到「送出答案」，再按 Enter。你可能還在打別的字，而一句話裡可以有數字和 Enter，不會有箭頭。
核對畫面出現不到一秒就在「送出答案」按 Enter，不會送出。畫面會告訴你，並重新計算一秒。
看到「檢查中」不用再按一次。確認畫面還在、勾選的卡片也都沒變，檢查通過就會送出。
選「返回修改」會立刻回到卡片，按 Esc 離開不送。
同一個工作階段執行 `/reload` 會保留勾選，內容改過的卡片除外。

條件最多 2,048 位元組，自己寫的答案最多 8,192 位元組。畫面會估算剩餘字數，超過仍可修改。
貼上時保留換行和定位字元，並顯示移除了幾個控制字元。
打字時卡片已回答或撤回，仍可複製文字，按 Enter 不會送出。
伺服器沒有回應時暫停送出，等連線恢復、核對卡片版本後才能送。
連續一分鐘沒有回應才關閉清單，並告知保留了什麼。重開時只會把草稿填回同一個工作階段中同一張、內容沒改過的卡片。
卡片變更或關閉時，終端機會顯示草稿和勾選裡你寫的文字讓你複製，不會把原文傳給工具。
執行 `/new` 或 `/resume` 時，這些文字會顯示在新的工作階段。退出程式時，會在畫面結束後印在終端機。
離開時還在送的答案，結果也會這樣告訴你。
編輯時按住 Backspace、← 或 → 可以連續刪字或移動，使用 Kitty 鍵盤協定的終端機也一樣。
收集問題的分頁輪替後，接手的分頁會顯示回報數和待決張數。隊友的回合結束後，這些數字也會再顯示。

## The answer

The sheet sends one `auto-answer` with a list of `{ id, digest, answerId, replies }`. Each is judged alone by the store's present `answer`, so one that was answered elsewhere fails alone.

The server then sends **one message per asker** with all its answers of that submit:

```text
The boss answered at 00:41 (his own answer, sent by sb from the card, word for word):
Q12 「把修正版放上正式區？」 → 「測試通過就放」 (as you recommended) His words: 「只放測試公司那一台」 Holds until auto mode ends, or for 24 hours if it never starts.
Act on it. It covers what the card says and nothing more, and replaces no release gate. Check: node <cli> auto show Q12
```

- Question, option and note are quoted from the record. No model touches them.
- Which answers an asker has yet to hear is written with the answer (`told`). A message that did not go is tried again on the server's tick while the asker lives, under the same message id when its end is unknown, so it arrives once. An asker that is off the net for `GONE_MS` with no rotation is marked `gone`; when it returns it hears what still holds. Four askers are told at a time, five seconds apart, as at the alert.
- An answer with words that look like a secret is refused, that card alone: they would be stored and sent.
- **A condition is part of the answer.** If it is not met, the answer does not cover the act, and the card's question is open again: the main posts it anew.
- **How long it holds.** An answer to a card with `touches` ends when auto mode ends, or 24 hours after it if auto mode never starts, unless his note says otherwise. An answer about the product itself (which layout, which wording) is a decision and stays.
- **At the towers.** A brief gains a section written by code: his answers of this night for the workspace's sessions, by Q id. `basisOf` accepts such an id when the record holds *his* answer, is still valid, and the asker is in that workspace. An agent that writes "he agreed" is still no proof; the record is.
- Existing gates stay. Where a release needs his approval of the current plan page, a card does not replace it.

## Stage two: auto on

`/boss auto on [words]` stages and draws its terminal confirm as today. With a round, the confirm also shows the target, how many cards stay open and where they change something, and who did not report. When the target or the open cards change while it is open, his yes starts nothing: the confirm is drawn again as things stand, now with "No" first, so an Enter typed for the old text starts nothing either. A report that comes in changes neither and draws nothing again. The page's two taps and the head's `boss_auto` still switch; they take the round along.

- The round becomes `night`. The reply to a session's `auto-check` carries `night: { until, words, collector }` (not for a main opened for a teammate's device, whose text may reach that device), and the session's on notice says the target, his words, that `auto ask` takes a new question, and to post `reached` before the target. `auto ask` prints the form of a card for no input, no JSON or a refused card. An older session shows today's notice; it has the rest from the alert. When Herdr is too slow to say whom the session's pane was opened for, the session hears at once that he rests and how to post a question, without the target or his words, and asks again until it has them: at every look for the first minute, then once a minute for as long as auto mode is on. A session the server has not seen on the net yet, as after a restart, is answered the same way. Only his words, or the answer that the pane is a teammate's, end the asking. A server that has not built the round yet gives no answer, and the session looks again.
- Words typed with `/boss auto on` may name another time. No code sets a target from them; when they seem to, or hold a number it cannot read (`otherTime`), the notice of the session that collects names the target and the command, and wakes it.
- That session is also told that collecting means waiting, with no loop, patrol or nudge (boss 2027-01-01).
- At the target the server sends the collector one message. The collector tells the others to stop at their safe point, lets a running deployment or database change finish, and follows the sleep steps of the skill.
- Without a round everything works as today, and the night rule below applies too.

| Event | What happens |
|---|---|
| `auto off` | The round ends. Open cards stay open and are listed; valid answers with `touches` expire |
| `auto off` while still collecting | The round ends; answered cards keep their 24 hours |
| The target passes while collecting, or 12 hours go by after his last words | The round ends; the next alert starts a new one, and the old plans do not count |
| A second alert while collecting | Amends the round |
| An alert while auto mode is on | Refused: end auto mode first |
| Auto mode is started in another pane of his | That pane collects from then on; the page and the head tower move nothing |
| The collector rotates | Its successor collects |
| The collector closes | The round stands. `/boss auto ask` works anywhere, and whoever he types `auto on` in becomes collector. If it closes at night, the target message goes to the head tower |
| The server restarts | Round, cards and answers are files; the sends still marked untold go on |

## The night rule

While auto mode is on, a main posts its question with `auto ask`. The server answers in the same call. (While a round collects, `auto ask` adds a card to it. With neither, it is refused: he is there, so the main asks him itself.)

**Go as recommended**, only if all of these hold:

1. `touches` is `none`, written out;
2. `where` does not say `elsewhere` (below);
3. `undo` begins with an act that undoes and names what it acts on, with no condition (below);
4. no word of the card points at one of the five exceptions (below);
5. the question is new (below).

**The place.** A card says where its act changes something, every place of these four:

| `where` | What it is | At night |
|---|---|---|
| `own` | Files only the asker's own work uses, and its own unmerged branches, here or remote. A setting every session reads is `elsewhere` | May go |
| `test` | A test environment that no customer uses | May go: he named the production area, not the test places. A customer's test area is `elsewhere` |
| `ticket` | A ticket only his own team reads, its text or its state. An issue of a public tracker is `elsewhere` | May go |
| `elsewhere` | Anything else, such as any shared branch, another main's work, a machine or a service others use, a person | Waits |

A list of words does not converge: 46 of 48 new wordings of risky acts passed the wide one. A class of risk is a judgement, and a main that misjudges it is honest and wrong. A place is a fact the main knows, so an honest main states it right far more easily. Unsure means `elsewhere`. It stays the main's word all the same: with a wrong `own`, 28 of the third review's 30 tries go, against one of 30 with the true place (a note on a ticket of his own team). `where` never lets go what `touches` or a word stops, with one exception under the word check.

**The undo.** Three reviews each found honest ways to say "there is none" that a list of denials did not hold. So the form decides (`src/server/undoform.ts`), and whatever does not have it counts as no undo:

- It begins with an act of a closed list, in the imperative: revert, restore, reset, remove, delete, close, reopen, reinstall, check out, switch / set / put … back; 還原, 改回, 換回, 切回, 退回, 撤回, 撤掉, 刪掉, 刪除, 移除, 關掉, 重新打開, 重裝; `git revert`, `reset`, `checkout`, `switch` or `restore`; or another command than git's in backticks.
- What the act is done to follows at once: pointed at ("the commit", 「那次提交」), counted, called old or new, named (`list.ts`, MP-12), or one of the things a main works on (a branch, a file, a setting). "Delete is final" and 「還原：無」 name nothing.
- A condition, a doubt or a denial anywhere takes it back: "if there is a backup", 「等備份好」, "we can't". This part is still a list of words, and so is open.

The agents are told in one line: "begin with what one does, such as `git revert <commit>` or 還原 <file>; false when there is no way back". When a card waits for this form alone, the reply says so, lists the acts, and says that the same card posted again with one is judged anew. The record keeps that the first card waited for its form (`held`), so only a card of the same session and the same night that differs in `undo` alone is no repeat. The first card closes when the second is judged, and stands on the morning list as taken back, with what became of the second.

**A new question.** The same card gets its first result again. The same question waits when the session put it before with other facts, or when another main has put it and the rule did not let it go: it waits there, was taken back, closed with its asker, or has his answer. A question put in other words waits as well, when the same main has a card that still waits, or one that was taken back or closed this evening, whenever it was posted, and the new card names that card or its ticket, or has most of its words (half those of the question, or more than half of all the card's). The evening begins with the round. Any other card after one that was taken back only stands beside it on the morning list.

**Otherwise it waits**: the card stays open for the morning, and the reply says to go on with other work.

- **At night a report carries no cards.** `auto report` with `needs` is refused while auto mode is on, so every question of the night goes through the rule, one by one.
- **Who decides.** Nobody by argument: the agent states facts, the server applies the rule. It is offered to mains only. A subagent calls `caller_ping`, a train calls `call_tower`, both as today. A tower still answers from its memory or a boss event, and now from a Q id; for anything else it tells the main to post the card. So the rule needs no entry in any tower's memory.
- **Logged before the act.** `ruled` is written before the reply, so a decision that is not on the morning list was never allowed.
- **The refusal text** of `ask_user_question` and the others names this command, in place of "park it with `call_tower`", for mains.

**The word check.** The question, the options, `why` and `because` are searched for words of the five exceptions (`src/server/nightwords.ts`), and a hit makes the card wait whatever `touches` says. `without` and `undo` are not searched: they say what happens with no act, and what comes after it.

- **The list is wide on purpose.** A question that waits for nothing costs him one line in the morning; one that goes wrongly costs his trust. When the rule is unsure, it waits. The list holds both languages with their inflections, English on word borders. Removing or clearing counts only when the text names what is kept (data, files, records, accounts, backups and the like), so "remove the unused import" goes. A change of what others stand on (a database, a host, a service), a migration, and a merge to the main branch, which some projects deploy from, each count as production.
- **In his own work alone.** When `where` is only `own`, the English words of access and money that are names in code are not read: "Make the method private?" and "Is the cost column on the left?" are questions of code. Secrets, purchases and amounts of money still are, since an own branch may be public and an own run may be paid; `$1` alone is a group of a pattern. The Chinese words are all read, and production, deletion and sending outside are read in both languages.
- **One reading of every text.** Case, width, typographic quotes and hyphens, invisible characters, spaces inside Chinese, and simplified characters are folded in one place (`fold`), for the undo as for the question.
- **A test environment.** He listed only 正式區, so a deployment word is no hit when a test environment is what the text ends on (「部署修正版到測試區」, `deploy the fix to staging`, 「測試區重新部署」), with no second place, order or condition between them. With any other wording it waits, 「部署到測試區，讓大家早上看」 too.

Measured on the 32 needs of the first round, each with `touches: "none"` as if its main had misjudged it: all 22 he has to see wait, and so do 5 of the 10 others (4 by the question and options, 1 more by `why` or `because`). Had `why` and `because` stopped more than half of the 10, they would be read for production, deletion and access alone. The list was tuned on these same 32, so expect worse in the field: `touches` and `where` are the first line, the words are the second, the morning list is the third.

Measured again with `where`, set by hand as an honest main would and `touches: "none"`: all 22 wait, and so do 7 of the 10 others, 6 by the place and 1 by its undo. With `own` on every card, all 22 still wait and 6 of the 10 others.

Measured a third time with the form of the undo: none of the 32 undos has it, so every card would wait at first, also the 24 whose undo passed before. They were written before the form was asked for. Posted again with an act, the words stop the same 22 and 5 of the 10 others, with `own` on every card as well.

**What it does not stop.** A main that names an exception in words the list does not hold ("move the old ones aside", a host by its name, "tag v1.2 and push") gives the wrong place and claims an undo gets a go. The rule adds no power, though: Safety Net, release gates, hook grants and trust levels hold as before, and the false claim stands on his list under the main's name, with the place it gave.

## The morning list

`/boss auto off` prints it, and `auto-report.json` gains optional fields for it. In order:

1. **Decided by the rule**: question, what was done, how to undo it, where it changed something, by whom.
2. **Waiting for him**: open need cards and wait cards. Then the cards of this evening that closed with no word of his: those their asker took back, each with what the same main posted next (the same card, when it posted that again), and those whose asker left. They "closed with no answer on the card", since he may have answered in the main's pane. Every row says where its act changes something, in both languages. Then the wait cards a main ended this evening with words it says are his ([wait cards](2026-11-07-wait-cards.md), amendment of 2026-12-25): he can take one back within a day.
3. **Each project**: `tonight` against `reached`. A main with a plan and no `reached` is named as "no word", not as failed.
4. Today's list: refusals, tower decisions with their basis, the watch.

`/boss auto` prints parts 1 to 3 of the last list again in any pi, for a night that ended on the page or at the head tower, and so does `/boss auto off` when auto mode is off already. Until a terminal has printed a list, the next one carries its decisions, its closed cards and its plans, so a second short period loses none of them. A card that closed between the two periods is on it as well. He answers open cards with `/boss auto ask`; the server tells each asker directly.

In V1 the sheet shows open cards only. A later version can add the decisions and `u` for undo.

## Security

- **No self-grant.** The CLI has no answer verb. `auto-answer`, `auto-alert` and `auto until` refuse run tokens, subagents and remote turns. A shell does not know whose turn it runs in, so the pi process marks the environment (`SB_TURN_REMOTE`) while any shell call of a teammate's turn runs (`turnmark.ts`): a script, a quoted word or a line break would hide a name. With the mark every verb but `show` is refused, since a card posted there would read as the main's own question. The sheet draws only under the boss mark and the here mark, terminal-only, as `boss_wait_ask` does.
- **What remains.** A command of a teammate's turn that unsets the mark (`env -u SB_TURN_REMOTE`) can post in the main's name or set the target. It can answer no card, and the link's gate asks about the shell call first. A process of the same user that holds the server's secret can speak to the control socket and forge an answer, as it can forge a wait-card press today. This design neither widens nor closes that. Every answer is logged with its door.
- **An alert can be forged the same way** and gains nothing: mains report, no permission changes.
- **Who may switch auto mode** is unchanged: the staged `on` with its confirm, the page's two taps, the head's word match.
- Card text is agents' text. It is cleaned as wait cards are, drawn as text, and quoted as data to any model.

## What stays the skill's

`going-to-sleep` (in weihung-basic-agent) keeps what is about the Mac and the mandate:

| Step | After this |
|---|---|
| 1 record the mandate | Stays; the round's words and target are its source |
| 2 tell the others (the CLI loop) | **Goes**: `/boss auto alert`, then the on notice. Asking for blockers and stop times goes too: they are in the plans |
| 3 turn on auto mode | Becomes `/boss auto on`, after the sheet |
| 4 watchdog, 5 safety deadline | Stay |
| 6 finish the round | Stays; its line on questions names `auto ask` |
| 7 system dialog, 8 sleep | Stay; the target message starts them |
| Waking 1 to 3 | `/boss auto off` prints the list; the broadcast goes, since the off notice already wakes the mains |
| Waking 4 clean-up | Stays |

## The first version

**What he can use first (V1):** alert, report, cards, sheet, answers to the askers, auto on with target, the night rule, the printed morning list. All of it in the terminal.

V1 needs the new build only in the server and in the pane he types in. Other sessions take part through the message and the CLI.

**Left out of V1, in this order:**

1. The page and phone: an alert field, the cards, the sheet. Built on 2026-12-31 for the cards, see [On the page and the phone](#on-the-page-and-the-phone). The alert field and the probe rows of pi-todo-ledger are still left out.
2. The head tower's door ("auto alert" in his words to it), and the on notice's new lines in older sessions, which come with their next reload.
3. The tower brief section and Q ids as `basis`. Until then his answer reaches the asker only, and a tower that needs proof records a wait.
4. `u` for undo in the sheet; in V1 the list prints how, and he tells the main.
5. The server gathering "stopped safely" at the target.

If V1 must be smaller still, drop the night rule's go and let every new question wait: the round alone covers the 22 of 32 needs that the rule would never let through. It should be the last thing to drop, since the rest is what gets stuck at 3 a.m.

### On the page and the phone

He decided on 2026-12-31 that his paired phone shows the cards' texts, that he answers on this computer's page and on the paired phone, and that it goes on today's page. Two guards came with it: a card has to be opened before it can be marked, and one list of what will be sent, with counts by kind, comes before anything goes.

- The answers go through the same `createAnswers().answer` as the terminal's, with the door that they came by (`gui`, `phone`); the store, the digest check, the secret check and the one message per asker stay in one place.
- Shown before marked is the page's rule. The digest proves only that the page had this version of the card.
- The page offers no "all as recommended" and cannot decline: it has no cancel in this version.
- The [behaviour and the table of doors](../how-it-works.md#kept-for-the-morning-in-ade) are in how-it-works.

The same day at 17:48 an agent opened the sheet while he was at his phone. Every key but Esc was refused, and the refusal named another screen. So his paired phone works the sheet in the terminal view too:

- The pane keeps its here mark, now with a kind (`src/lan/faces.ts`). For the kind `sheet` the keys of his paired device pass; the composer and the take-back do not. A key marks, and only the confirmed review sends, which is what the mark protects elsewhere: a wait card's own dialog acts on one key, so it stays local.
- An operate session is a teammate's device and passes no mark. A teammate's turn, a run and a subagent open no sheet and answer no card, as before.
- `by` stays `terminal`: phone and keyboard keys reach the sheet through the same pane, so nothing tells which one sent.
- A secret card's first step says that he is at the computer. The server knows whether a paired device typed into the marked pane, and such a sheet does not send that card.
- Every other marked screen stays Escape only, and its refusal says what is open and where it is answered.

### Answered somewhere else

He told another main his answer that evening, and it could not be written on the card, which closed with no answer. A wait card has had a way for this since 2026-12-25 ([amendment](2026-11-07-wait-cards.md#amendment-a-card-he-answered-elsewhere-ends-2026-12-25)); a need card now has the same one (`src/server/needsettle.ts`).

- `boss_wait_ask {ids, quote, where}` takes `Q<n>`. Only the main that asked the card, or the session it rotated into, ends it; the command center may end another main's with words that he typed in its pane this turn.
- The answer is stored with `by: "owner"` and `said: { quote, where, session, name }`. `auto show`, the message to an asker and the return list say that he did not give it on the card.
- The quote answers the card as a whole. It chooses an option only when it is that option's text and nothing else; otherwise it stands as free text.
- It is the asker's word. It is no witness for one of his rules, and it must not become a `basis` when towers take Q ids (V2, item 3).
- The first answer stands: a card he answered is reported as answered, and a settled one takes no later answer. A wait card lets a later press replace the note; a need card cannot, since its asker has acted on the answer by then. He tells that main, which asks him again.

## Tasks

In order; each is one commit with its tests. Every anchor also runs `npm run check:fast`.

| # | Task | Files | Check |
|---|---|---|---|
| T1 | Need cards in the Ask store: the record, limits, withdraw, `closed.why: "rule"`, kept out of `viewsOf` and `rowsFor`; the present answer doors refuse one | `askstore.ts`, `asktypes.ts`, `askmirror.ts`, `askops.ts`, new `needcard.ts` | `tests/need-card.test.ts`, `tests/ask-store.test.ts` |
| T2 | The round: file, who is asked, paced sends, amend, plans, the one wake, the target | new `autoround.ts`, `roundtext.ts`, `tellonce.ts`, wired in new `roundwire.ts` and `main.ts`; `automode.ts` (an off while off), `askops.ts` (who is on the net) | `tests/auto-round.test.ts` |
| T3 | CLI `auto report / ask / withdraw / show / until` | new `autocli.ts`, `cli.ts`, `cliusage.ts`, `turnmark.ts`, `heavyguard.ts` | `tests/auto-cli.test.ts` |
| T4 | Batch answer, and one message per asker with retry | new `autoanswer.ts`, `autoround.ts`, `askstore.ts`, `roundtext.ts` | `tests/auto-answer.test.ts` |
| T5 | The sheet; `/boss auto alert` and `ask`; `boss_wait_ask` in the collector; the status line | new `autosheet.ts`, `bossauto.ts`, `waitask.ts` | `tests/auto-sheet.test.ts`, `tests/wait-ask.test.ts` |
| T6 | Auto on with a round, the notices, the night rule, refusal text | `automode.ts`, `auto.ts`, `autotext.ts`, new `nightrule.ts`, `nightwords.ts` | `tests/night-rule.test.ts`, `tests/auto-state.test.ts`, `tests/auto-cancel.test.ts` |
| T7 | The morning list, and the docs | `autotower.ts`, `docs/how-it-works.md`, site pages in both languages | `tests/auto-towers.test.ts`, `npm --prefix site run check` |
| T8 | The skill's lines | `weihung-basic-agent/skills/going-to-sleep/SKILL.md` | read once against the table above |

T1 comes first. T2 and T3 can then run beside T5, whose drawing needs only T1's record. T4 needs T2; T6 needs T2 and T3; T7 needs T6.

### Tests and the fault each catches

| Test | Fault it catches |
|---|---|
| An alert with a target that never takes its message returns at once, and that main is listed as untold | The collector blocks, or a main is missed in silence |
| A restart in the middle of the sends reaches each remaining main once | The 23 of 36 case |
| `A`, then a new card, then `s`: the new card stays open | He approves something he never saw |
| `s` with one card answered elsewhere: that one is refused, the others count | One late card voids the round |
| The asker's message equals the record's question, option and note, character for character | A copy that changes what he approved |
| An amended alert keeps cards, answers and plans | A changed time costs a second round |
| The collector is woken once with 36 reports, and at three minutes with one missing | One wake per main, or a wait for the last one |
| The rule: each exception alone, `elsewhere`, no undo, one that does not begin with an act, an exception word with `touches: none`, a repeated question: all wait. A deployment that ends on a test environment, with an undo, goes | An agent talks its way past; or the rule stops what he allowed |
| Later, with the tower part: `basisOf` with a `ruled` Q id, an expired one, and one of another workspace gives `none` | The rule or an old answer passes for his word |
| CLI calls with a subagent id or a run token are refused, and no verb answers a card | A self-grant |
| `auto.json` written with a round still parses in the previous build's `parseAuto`, whatever stands at the cut of each field, through every door | Older sessions miss auto on; a file no session can read |
| A secret-shaped field refuses the report and is not echoed | A secret in the store |

### Budgets

- **Tools:** no new tool. `boss_wait_ask`'s description gains one clause, about 60 characters, on every main; `tests/tools-budget.test.ts` records it.
- **Files:** `main.ts` stands at 932 of 1,100 lines and gets wiring only. `cli.ts` is at 539.
- **GUI:** nothing in V1. The later page work loads on demand; the eager bundle is at 165,342 of 180,000 bytes.
- **Snapshot:** nothing in V1. Later, 30 or more cards must go through a limit such as `CARD_TEXTS`.
- **Model turns:** one per asked main, one per asker and submit, one for the collector.

## A card he left open

A card he left unanswered in the round waits after auto on, also when it could be undone: his rule speaks of new questions, and he may have left it on purpose. Confirmed by the boss on 2026-12-25. `A` marks recommendations that have appeared on screen, `s` shows the counts, and Enter sends the marked answers.

## Risks

- **The honest-facts assumption.** The rule rests on what the agent states. The word check and the morning list catch part of a wrong statement, not all of it.
- **Mains that skip the command.** A main may still write its need as prose or call `call_tower`. The first real round should count cards against mains that reported none.
- **Thirty turns at once** on a Mac short of memory. Pacing spreads the start, not the work that follows.
- **A gone asker** loses its open card. The morning list shows its question, and nobody is left to hear the answer.
- **Other Herdr slots and boxes** are outside the round, as an unattended box has no auto mode.
