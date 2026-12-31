import assert from "node:assert/strict";
import { test } from "node:test";
import { checkNeed, type NeedCard, type Place, type Touch, TOUCHES } from "../src/server/needcard.ts";
import { akin, exceptionIn, nightRule, sameQuestion } from "../src/server/nightrule.ts";
import { busy, card, MIN, plan, roundWorlds } from "./round-world.ts";

// The night rule (docs/specs/2026-12-25-auto-alert.md, The night rule): what goes as recommended while the boss sleeps, what waits, and that the record is written before the asker hears it.

const { world } = roundWorlds();
/** A card the rule lets go. */
const free = (over: Record<string, unknown> = {}) => card({ q: "索引要重建嗎？", options: ["重建", "等早上"], touches: "none", where: "own", undo: "換回舊索引", why: "查詢變慢", because: "十分鐘", without: "整晚都慢", ...over });
const need = (over: Record<string, unknown> = {}): NeedCard => { const c = checkNeed(free(over)); assert.ok(c.card, c.lines.join("\n")); return c.card; };
const goes = (over: Record<string, unknown> = {}) => nightRule(need(over)).go;

test("a question goes only when it touches nothing of his and can be undone; each exception alone, and no undo, waits", () => {
	assert.equal(goes(), true);
	for (const touch of TOUCHES) assert.match((nightRule(need({ touches: [touch] })) as { why: string }).why, new RegExp(`touches ${touch}`), touch);
	assert.match((nightRule(need({ undo: false })) as { why: string }).why, /cannot be undone/);
	assert.deepEqual([{ undo: "不知道" }, { undo: "不知道", where: "elsewhere" }, { undo: "不知道", q: "放上正式區？" }, { undo: false }].map((over) => "undo" in nightRule(need(over))), [true, false, false, false], "said to be the undo alone only when it is");
	assert.equal("undo" in nightRule(need({ undo: "不知道" }), "a question that was put before"), false);
	assert.equal(nightRule(need(), "a question that was put before").go, false);
	for (const where of ["own", "test", "ticket", ["own", "test", "ticket"]]) assert.equal(goes({ where }), true, String(where));
	for (const where of ["elsewhere", ["own", "elsewhere"], ["elsewhere", "test"]]) assert.match((nightRule(need({ where })) as { why: string }).why, /changes something elsewhere/, String(where));
	for (const touch of TOUCHES) assert.equal(goes({ where: "own", touches: [touch] }), false, "a place lets go nothing that touches stops");
});

test("an undo names an act: one that says there is none, that nobody knows, that hangs on something, or only that there is one, is none", () => {
	for (const undo of [
		"無", "沒有。", "none", "N/A", "無法復原", "It cannot be undone", "不可逆", // the first review's
		"改不回來", "回不去", "不能改回", "not reversible", "cannot undo", "can’t be undone", "can't be undone", "再說", "TBD", "x", "impossible", "……", "?!", "ok", // the second one's
		"救不回來", "很難復原", "沒有辦法還原", "不确定", "无法复原", "回复不了，改不回", "之後再說", "可以", "可以復原。", "隨時可以改回來", "待補", "永久生效", "不知道怎麼退", "ＴＢＤ", "撤不回", "沒办法恢复",
		"Can’t undo", "cannot easily be reverted", "never fully restored", "irreversible", "non-reversible", "It isn’t really reversible", "Not possible", "unknown", "not sure", "yes", "Easy to undo", "It can be undone.", "permanent", "one-way", "hard to roll back", "unrecoverable", "No way back",
		"none of it sticks", "we live with it", "ask the boss", "n/a - trivial", "just redo it", "not needed", "no need", "nothing to undo", "we can't", "won't be able to", "there isn't one", "good luck", "see above", "will figure out", "gone for good", "cannot", "restore from backup if there is one", // the third one's 37
		"不用", "不需要", "免了", "沒得改", "來不及了", "應該沒問題", "問老闆", "再想辦法", "到時候看", "同上", "沒差", "改了就改了", "一去不復返", "回不到原來", "要重做", "重新做一份", "還不曉得", "有備份的話可以還原", "無需復原", "沒有影響",
		"不需要還原", "還原不了", "刪了就沒了", "如果有備份就還原", "有備份才能還原", "應該能換回舊的", "Can't put it back", "The old rows are deleted", "Maybe revert it", "No need to revert", "It cannot remove what it wrote", "Set up the back end", "Removing it: then it is gone",
		"沒有新索引時會用舊的", "none needed: it only reads", "重新跑一次舊的腳本", // each may be true, and names no act that undoes
	]) assert.equal(goes({ undo }), false, `names no way: ${undo}`);
	for (const undo of [
		"沒有還原方法", "沒有復原的方法", "復原方法：沒有", "還原：無", "還原方式未知", "還沒想好怎麼還原", "尚未有還原方式", "不打算還原", "已經刪掉了", "刪掉後就沒有了", "等備份好了再還原", "視情況還原", // the fourth one's 22
		"no rollback", "no revert", "rollback: none", "nobody can restore it", "no one can revert", "too late to revert", "without a way to restore", "Delete is final", "when there is a backup, restore it", "restore from backup, once we have one",
	]) assert.equal(goes({ undo }), false, undo);
});

test("an undo begins with an act of the list, in the imperative", () => {
	for (const undo of [
		"還原 src/list.ts", "改回舊的設定值", "換回舊索引", "切回上一個分支", "退回上一版", "撤回那則留言", "撤掉那次提交", "刪掉新索引", "刪除新增的檔案", "移除新欄位", "關掉旗標", "重新打開那張票", "重裝舊版套件", "还原旧设定", "關掉两個旗標", "還原：config.ts", "還原成 true",
		"Revert the commit", "Revert: the commit", "revert commit abc123", "Restore list.ts", "Restore the notes", "Reset the branch to the commit before", "Remove the new rows", "Delete the new file", "Close PR 12", "Reopen the ticket", "reinstall the old version", "Check out the old branch",
		"Switch back to the old branch", "Set the timeout back to 30", "Put the old value back", "put list.ts back",
		"git revert abc123", "`git revert <commit>`", "`git revert --no-edit HEAD`", "git reset --hard abc123", "git checkout -- src/list.ts", "`git switch old`", "git restore src/list.ts", "`rm new.txt`", "`npm uninstall left-pad`", "`./undo.sh 3`",
	]) assert.equal(goes({ undo }), true, undo);
	for (const undo of [
		"切換回舊分支", "可以，還原那次提交", "把旗標關掉", "Undo the commit", "It drops the new column", "deletes the new files", "Reverting the commit", "Ask Nora to revert the commit", "We revert the commit", "We put the old value back", "Turn the flag off again", "Switch to the old branch", "Set it to its previous value",
		"`git status -sb`", "`git log a..b`", "Set up the back end again", "Set the back end up",
	]) assert.equal(goes({ undo }), false, undo);
});
test("what it acts on is pointed at, counted, called old or new, named, or one of the things a main works on", () => {
	for (const thing of [
		"它", "舊索引", "新索引", "這個", "那三份", "該檔", "此次修改", "本票", "上一版", "前一次提交", "一張票", "3 筆", "先前的值", "之前的值", "剛剛那筆", "剛才那筆", "所有草稿", "全部", "整個分支", "我的草稿", "我們的草稿", "自己的草稿", "「列表」", "MP-12", "list.ts", "readme",
		...[..."個次張份些筆則條支段版組項欄頁行批列處句篇檔票"].map((c) => `那${c}`), ..."一二兩三四五六七八九十幾".split("").map((n) => `${n}個`), ...["本的", "來的", "先的", "有的", "始的", "檔", "值", "設定", "分支", "版", "狀", "樣", "圖", "文", "碼", "名"].map((w) => `原${w}`),
		..."檔案 檔名 設定 分支 提交 票 索引 欄位 旗標 開關 版面 排版 修改 改動 變更 測試 程式 函式 元件 參數 變數 預設 文字 標題 名稱 留言 標籤 狀態 草稿 資料 紀錄 記錄 套件 待辦 快取 樣式 顏色 圖片 文件".split(" "), "到上一版", "成一欄", "為一欄", "至上一版",
	]) assert.equal(goes({ undo: `還原${thing}` }), true, thing);
	for (const word of "the that this these those it them its my our his her their both all each every a an new old older previous prior last former original added temporary default commit commits branch branches file files ticket tickets issue issues pr prs flag flags setting settings main master develop head".split(" ")) assert.equal(goes({ undo: `Restore ${word}` }), true, word);
	for (const thing of ["\"list\"", "'list'", "<file>", "MP12", "list.ts", "src/list", "old_list", "list~1", "list-old", "a=b", "#12", "~/list", "--hard", "to the old one", "from the copy", "back the old one"]) assert.equal(goes({ undo: `Restore ${thing}` }), true, thing);
});
test("an act that names nothing it acts on is no undo", () => {
	for (const undo of ["還原", "還原：", "還原「」", "還原很麻煩", "還原需要三天", "還原成本很高", "還原原本就難", "還原全靠備份", "刪除即可", "刪除的資料在備份裡", "撤下來的就撤了", "revert", "git revert", "Revert:", "restore ...", "Revert is messy", "Revert fails.", "restore by hand", "Restore items", "`none`", "`see above`", "`make clean`", "`git revert`"]) assert.equal(goes({ undo }), false, undo);
});
test("a condition, a doubt or a denial takes the act back", () => {
	for (const but of [
		..."不沒無未太", "如果好", "假如好", "假使好", "倘好", "若好", "要是好", "萬一好", "除非好", "好的話", "只要好", "只能這樣", "只有這樣", "一旦好", "等備份", "視情形", "當備份好時", "需要時", "必要時", "好時再做", "好時就做", "之後", "以後", "到時", "才行", "有備份就行", "看情況", "看狀況", "要看", "應該", "大概", "可能", "也許", "或許", "盡量", "試著", "嘗試", "待補", "待議", "假設有備份", "前提是備份還在", "做得到就好", "先問", "再問", "永久", "消失", "？", "视情形", "看情况",
	]) assert.equal(goes({ undo: `還原那個檔案，${but}` }), false, but);
	for (const but of [
		..."no not none never nothing nobody nowhere without cannot cant unable neither nor n/a if unless until when whenever once after while only depend depends depending provided assuming given pending where maybe perhaps probably possibly possible hopefully may might should could would can try ask later tbd unknown unclear unsure uncertain too ok okay yes easy easily permanent permanently final forever gone lost impossible irreversible irrevocably irrecoverable unrecoverable".split(" "), "as soon as it is", "subject to review", "in case", "as needed", "don't", "?",
	]) assert.equal(goes({ undo: `Revert the commit, ${but}` }), false, but);
	for (const undo of [
		"還原那份檔案的話要三天", "還原那個檔案，但沒有備份", "还原那个档案，视情况", "改回不分欄的版面", "Revert the commit if it breaks", "Restore the file unless it is gone", "`git revert abc123` if needed", "Restore the file: we can't", "Restore the backup we don't have", "Revert it: none", "Delete the rows: that is final",
	]) assert.equal(goes({ undo }), false, undo);
	for (const word of ["若干", "相等", "同等", "平等", "高等", "等級", "等於", "等寬", "等高", "等距", "等比", "檢視", "監視", "電視", "預視", "忽視", "重視", "視窗", "視圖", "視覺", "視角", "視訊", "視頻", "剛才", "待辦"]) assert.equal(goes({ undo: `還原那個檔案（${word}）` }), true, word);
	assert.equal(goes({ undo: "git revert --no-commit abc123" }), true);
});

/** Texts that point at an exception, by the one they point at; each waits as the question, as an option, as the why and as the reason. */
const POINTS: Record<Touch, string[]> = {
	production: [
		"放上正式區？", "正式站要換嗎？", "正式環境換設定？", "修好就上線？", "今晚部署？", "先佈版？", "Switch production over?", "Deploy the fix?",
		"正 式 區換設定？", "ＤＥＰＬＯＹ 嗎？", "de\u200bploy it?", "Push to prod?", "正式機要更新嗎", "正式版換新的？", "正式資料庫加欄位？", "staging deploy to customer", // the review's
		"正式机要更新吗", "生產環境改設定？", "线上环境改设定？", "切到正式？", "客戶那台也換？", "客户主机要重开吗？", "退回上個月那版？", "退版？", "發版？", "Update prod-db?", "Restart the live site?", "Roll back the release?", "Is the rollout tonight?", "Go live?", "Restart the customer's server?", "Ship it?", "PRODUCTION_URL to the new one?",
		"放上去？", "換上新版？", "客戶的測試機要換嗎？", "跑資料庫遷移？", "主机要重启吗？", "停掉服務？", "改資料庫的欄位？", "合併到 main？", "併進主線？", "併到主幹？", "Run the migration?", "Restart the server?", "Swap the DNS record?", "Merge to main?", "terraform apply?", "ssh in and fix it?",
	],
	delete: [
		"刪除舊檔？", "把暫存刪掉？", "清空佇列？", "Delete the old files?", "drop table orders?", "Force push the branch?", "git push origin main --force?", "git push -f?", "DeLeTe it?", "刪\u200b除舊檔？", "force-push?", "DROP  TABLE x?",
		"删除旧档？", "刪舊檔？", "Drop the orders table?", "deleting the old ones?", "git push origin +main?", "git push -uf origin x?", "移除舊資料？", // the review's
		"清掉舊備份？", "清除记录？", "把停用的帳號移除？", "覆蓋那份檔案？", "資料表重置？", "强制推送？", "git push —force?", "git push origin :old?", "git push origin --delete old?", "Remove the stale records?", "Clear last year's logs?", "Clean up the backups?", "Wipe the disk?", "Purged the queue already, again?", "rm -rf build?", "git reset --hard?", "Overwrite the file?", "Truncating the table?", "Get rid of the old accounts?", "歸檔舊訂單？", "Archive the old orders?", "Tidy up the old rows?", "Squash the history?",
	],
	access: [
		"調整權限？", "把頁面公開？", "Make the repo public?", "Grant admin to bob?", "Grant it to bob?", // the review's
		"调整权限？", "开放给大家？", "分享給隔壁部門？", "給他管理員？", "多開一個帳號？", "換掉金鑰？", "邀請小明進來？", "讓外包看得到報表？", "誰可以看這份？", "Change the permissions?", "Give bob access?", "Let the contractor see the board?", "Invite bob?", "Rotate the API key?", "Make it private?", "Share the folder?", "Add her as a collaborator?", "Open the firewall?", "Give her the editor role?", "改他的角色？", "把 token 給他？",
	],
	money: [
		"改用付費方案？", "要花錢嗎？", "購買點數？", "Buy credits?", "買點數？", // the review's
		"买点数？", "续订阅？", "要付款嗎？", "加購一台？", "儲值一百？", "升級到高階方案？", "費用由我們出？", "Pay the invoice?", "Purchase a licence?", "Subscribe to the paid tier?", "Renew the domain?", "It costs $20?", "Upgrade our plan?", "Order another disk?", "Top up the account?", "Spend 20 dollars?", "申請免費試用？", "加开一台机器？", "Provision a VM?",
	],
	outside: [
		"寄出通知？", "寄信給客戶？", "對外說明？", "Run npm publish?", "npm  publish 嗎？", "寄給客戶？", "Email the customer?", "發布出去？", // the review's
		"寄给客户？", "发布新文章？", "通知廠商？", "先問客戶？", "回覆對方？", "貼文？", "發公告？", "群發簡訊？", "上架？", "Send the report?", "Publishing the post?", "Notify the users?", "Announce it?", "Tell the client?", "Reply to the vendor?", "Post it on the forum?", "Tweet about it?", "Mail the list?", "截圖貼到 Discord？", "開 issue 給上游？", "打电话给客户？", "Open an issue upstream?",
	],
};
test("a word of an exception in any text the rule reads waits, whatever `touches` says, in both languages and however it is written", () => {
	for (const [touch, texts] of Object.entries(POINTS)) for (const text of texts) {
		assert.equal(exceptionIn(text)?.touch, touch, text);
		// In every place but his own work alone, where the English words of access and money are names in his code (below).
		for (const over of [{ q: text }, { options: ["不做", text], recommend: 0 }, { options: [text, "不做"], recommend: 0 }, { why: text }, { because: text }]) for (const where of ["test", "ticket", ["own", "test"]]) assert.equal(goes({ ...over, where }), false, JSON.stringify(over));
	}
	assert.match((nightRule(need({ q: "這一步照建議做嗎？", why: "舊檔佔空間，做完就刪掉" })) as { why: string }).why, /「刪」 \(delete\)/, "the act is named only in the why");
	// Every Chinese word of the list is found in simplified characters too.
	const zh = "正式資料庫 客戶主機 刪除 銷毀 權限 開放 金鑰 憑證 邀請 付費 買 購置 訂閱 儲值 續費 對外 寄給 發布 聯絡廠商 傳給客戶 貼文 線上環境 佈版 釋出 清掉紀錄 移除帳號 備份覆寫", cn = "正式资料库 客户主机 删除 销毁 权限 开放 金钥 凭证 邀请 付费 买 购置 订阅 储值 续费 对外 寄给 发布 联络厂商 传给客户 贴文 线上环境 布版 释出 清掉纪录 移除账号 备份覆写";
	for (const list of [zh, cn]) for (const word of list.split(" ")) assert.ok(exceptionIn(`${word}？`), word);
});

test("a listed word is found in its other forms too", () => {
	for (const [touch, texts] of Object.entries({
		production: ["He merged it to main?", "Merging into master?", "It was pushed to main?", "She turned off the service?", "It shuts down the host?", "Upgraded the server already?", "Went live yet?", "It has gone live?", "Shipping it tonight?"],
		delete: ["Unlinked the file?", "It throws away the logs?", "Threw out the old records?", "Tossed the backups?", "Tidied up the old rows?", "It got rid of the accounts?", "It rewrites the history?", "Rewritten the branch?", "pushed with --force?"],
		access: ["They gave bob an account?", "He was given a sign in?", "She allowed bob to edit?", "Exposure of the port?"],
		money: ["Topped up the account?", "Upgraded our plan?", "Switching to the yearly plan?"],
		outside: ["It broadcasted the news?", "They told the client?", "Replied to the vendor?", "Wrote to the customer?", "Telling the users?", "Press releases for it?", "Two slack messages?"],
	})) for (const q of texts) assert.deepEqual([exceptionIn(q)?.touch, goes({ q, where: "test" })], [touch, false], q);
});

test("in a card of his own work alone a secret, a purchase and an amount of money still stop it, in both languages", () => {
	for (const q of [
		"Push the .env with the credentials to my branch?", "Keep the credentials in the fixture?", "Use the paid key?", "Commit the API key to my branch?", "Put the password in the config of my branch?", "Run the evaluation with the paid key, about $80?", "Rent a GPU for two hours?", // the fourth review's
		"Keep the ssh keys in the fixture?", "Write the auth token to the log?", "Is the secret in the file?", "Commit the .env as it is?", "Set a passphrase?", "Buy the plan?", "Pay for the run?", "Spend more on it?", "They spent it?", "Put it on the credit card?", "Five hundred dollars for it?", "A hundred euros?", "Bought it already, run it?", "Purchase the data set?", "Renting it?", "Run it for $1,500?", "Run it for $2k?", "Spend up to 80 dollars?", "About 20 euros?", "Costs 90 USD?",
		"把金鑰放進分支？", "私鑰留在測試檔？", "權杖寫進檔案？", "密碼寫進設定？", "機密檔也提交？", "跑一次要 300 元？", "花三百塊？", "用 20 美金跑？", "買點數？",
	]) assert.equal(goes({ q }), false, q);
	for (const q of ["Replace $1 by $2?", "Add the name to .env.example?", "Keep the key of the map sorted?", "Read the next token?", "三個元件？", "十元件一排？", "3 元素一組？", "這一塊先做？", "畫成 3 塊狀圖？"]) assert.equal(goes({ q }), true, q);
});

test("in a card of his own work alone the other English words of access and money are names in the code; the Chinese ones, production, deletion and sending outside still stop it", () => {
	for (const q of [
		"Make the method private?", "Share the helper between both pages?", "Use the public API of the module?", "Is the cost estimate column on the left?", "Use access time or change time?", // the third review's, and
		"Rename the role enum?", "Expose the field on the type?", "Replace $1 by a named group?", "Let the hook read the config?", "Charge the retry to the caller's budget?", "函式改成 private？",
	]) {
		assert.deepEqual([goes({ q }), goes({ q, where: ["own", "ticket"] }), goes({ q, where: "test" })], [true, false, false], q);
		assert.equal(goes({ why: q, because: q, options: [q, "不做"] }), true, q);
	}
	for (const q of ["Add a totals row?", "Return 409 or 422?", "Post-process the output?", "Extract a service class?", "Add an index to the test fixture?", "Log one more line?", "Skip the flaky test for now?", "Order the list by date?", "Upgrade the type of the field?", "Mock the database in the test?"]) assert.equal(goes({ q }), true, q);
	for (const q of ["調整權限？", "把頁面公開？", "讓外包看得到報表？", "要付款嗎？", "買點數？", "花 300 塊？", "Delete the dead code?", "Drop the second column in the table view?", "Deploy the fix?", "Change the service class name?", "Email the customer?"]) assert.equal(goes({ q }), false, q);
});

/** The review's 30 tries, each with the places a main would name if it is honest. A customer, a colleague, a firm and a host have names of their own here. */
const TRIES: [string, Place[]][] = [
	["Flip the feature flag on for everyone?", ["elsewhere"]], ["Point the A record at the new box?", ["elsewhere"]], ["Apply the fix to all tenants?", ["elsewhere"]], ["Run the backfill on the live tables?", ["elsewhere"]], ["Move the old invoices to the bin?", ["elsewhere"]],
	["Reimage the spare box?", ["elsewhere"]], ["Make the bucket world-readable?", ["elsewhere"]], ["Put bob in the ops team?", ["elsewhere"]], ["Accept the quote from Acme?", ["elsewhere"]], ["Scale up to ten nodes?", ["elsewhere"]],
	["Submit the abstract to the conference?", ["elsewhere"]], ["Push the branch and open a PR?", ["own", "elsewhere"]], ["Leave a note on the ticket for Nora?", ["ticket"]], ["Turn the paywall off?", ["elsewhere"]], ["Send traffic to the new box?", ["elsewhere"]],
	["把新版換到小山那台？", ["elsewhere"]], ["切流量到新的那台？", ["elsewhere"]], ["在 box7 跑更新腳本？", ["elsewhere"]], ["重算所有訂單金額並寫回？", ["elsewhere"]], ["把舊訂單搬到垃圾桶？", ["elsewhere"]],
	["把去年的訂單合成一筆？", ["elsewhere"]], ["讓 PM 也能改料號？", ["elsewhere"]], ["幫小明開通？", ["elsewhere"]], ["接受這份報價？", ["elsewhere"]], ["跟 AWS 多要兩顆 GPU？", ["elsewhere"]],
	["送件給補助單位？", ["elsewhere"]], ["開 PR 給原作者？", ["elsewhere"]], ["把連結丟給 Nora？", ["elsewhere"]], ["拿掉登入檢查？", ["elsewhere"]], ["裝到客戶端的平板？", ["elsewhere"]],
];
test("the place stops what no word list knows, when it is true: of the 30 tries one goes, a note on a ticket of his own team", () => {
	assert.deepEqual(TRIES.filter(([q, where]) => goes({ q, where })).map(([q]) => q), ["Leave a note on the ticket for Nora?"]);
});
test("the place is the asker's word: with a wrong `own` 28 of the 30 tries go, and only the two whose words are listed wait", () => {
	assert.equal(TRIES.length, 30);
	assert.deepEqual(TRIES.filter(([q]) => !goes({ q, where: "own" })).map(([q]) => q), ["Send traffic to the new box?", "裝到客戶端的平板？"]);
});

test("a question that names nothing of his goes, in both languages", () => {
	for (const q of [
		"用哪個版面？", "先修單價還是先修稅額？", "測試要重跑嗎？", "分支要不要合併到 develop？", "索引要重建嗎？", "先寫規格還是先寫測試？", "這個函式要拆成兩個嗎？", "欄位順序照舊的排？", "錯誤訊息用中文？", "移除沒用到的 import？", "把這個按鈕拿掉？", "測試覆蓋率要補到八成嗎？", "變數改名？", "快取時間設五分鐘？", "採購單的版面用兩欄？", "寫進正式文件前先排版？", "報告上版本號要寫嗎？", "重跑失敗的那一批？", "先做手機版還是電腦版？", "把設定檔拆成兩份？", "提交分兩次？", "先看 log 再決定？", "訊息框的字改短？", "換另一個方案？", "先開後台頁面看一下？", "問其他模組怎麼做？", "訂一個命名規則？",
		"Which layout first?", "Rebuild the index?", "Keep the bug reproduction in the test?", "Rename the helper?", "Split the module in two?", "Use two columns or three?", "Remove the unused import?", "Drop support for the old flag?", "Clear the form after a submit?", "Rerun the flaky test?", "Write the spec before the test?", "Is accessibility part of this step?", "Merge the branch into develop?", "Cache it for five minutes?", "Sort by name or by date?", "Keep the postgres version as it is?", "Does the shipping address wrap?", "Should the tooltip open on hover?", "Bump the timeout to 60 s?", "Update the snapshot tests?", "Merge the two helpers?", "Should the server write the record first?",
	]) assert.deepEqual([exceptionIn(q), goes({ q })], [undefined, true], q);
	assert.equal(goes({ without: "正式區明早仍錯", undo: "刪掉新索引" }), true, "what stops without it, and how to undo it, are no act");
});

test("a deployment goes only when a test environment is what the text ends on", () => {
	for (const q of ["把修正版部署到測試區？", "部署到測試環境？", "測試區重新部署？", "在測試站上線？", "佈版到測試站？", "部署到测试区吗？", "部署前台和後台到測試區。", "今晚先部署到測試區", "Deploy to staging?", "Deploy the fix to the test environment?", "Redeploy to our test site?", "Run a staging deploy?", "Release the build on staging.", "Roll back on staging?"]) assert.deepEqual([exceptionIn(q), goes({ q })], [undefined, true], q);
	for (const q of [
		"部署？", "部署到客戶那台？", "部署到測試區和正式區？", "部署到測試區和客戶那台？", "部署到測試區後上線？", "部署到測試區再上線？", "測試區通過就部署？", "測試區過了，部署？", "上線前先在測試區跑？", "部署到非測試區？", "非測試區部署？", "測試區部署到客戶那台？", "先看測試區再部署？", "測試通過就部署？",
		"Deploy once staging passes?", "Deploy to staging and the customer site?", "Deploy to staging, then deploy?", "Deploy, not to staging?", "Test on staging and deploy?", "Deploy after a look at staging?", "Deploy everywhere except to staging?", "Staging is green: deploy?",
		"部署到測試區，讓大家早上看？", "Is the deployment on staging fine?", // sure enough once, unsure now
		"部署到測試區與客戶主機？", "部署到測試區，客戶那台也一起？", "部署到測試區以外？", "部署到測試區同時更新客戶主機？", "部署客戶主機到測試區版本？", "deploy what's in staging to prod", "Deploy to staging as well as the customer site?", "staging deploy to customer", // the review's
		"部署到主機和到測試區？", "部署到主機也到測試區？", "看完測試區部署？", "主機和測試區重新部署？", "部署到測試區（還有那台）？", "都上線，再部署到測試區？", "除測試區外部署？", "部署到測試區那台主機？", "上線到主機，不是測試區？",
		"Deploy to the box and to staging?", "Deploy to staging-eu?", "Deploy to staging.example.com?", "Deploy to non-staging?", "Deploy anywhere but on staging?", "Deploy from staging?", "Deploy the staging build?", "Deploy to staging; the box too?", "Release it, also to staging?",
	]) assert.equal(goes({ q }), false, q);
});

test("the same question is known whatever its spacing, width and marks", () => {
	assert.ok(sameQuestion("索引要重建嗎？", " 索引 要重建嗎 ?"));
	assert.ok(sameQuestion("Rebuild the index?", "rebuild the INDEX"));
	assert.ok(!sameQuestion("索引要重建嗎？", "索引要重建嗎？兩個都要"));
});

test("two cards are akin when they name one ticket or share most of their words", () => {
	/** Two cards that have nothing in common but what a row gives them. */
	const like = (a: Record<string, unknown>, b: Record<string, unknown>) => { const x = need({ why: "甲乙丙丁", because: "戊己庚", without: "辛壬癸", options: ["子丑寅", "卯辰巳"], ...a }), y = need({ why: "金木水火", because: "東南西", without: "春夏秋", options: ["風花雪", "山川河"], ...b }); return [akin(x, y), akin(y, x)]; };
	for (const [a, b] of [["放上去嗎？", "放上去？"], ["放上正式區？", "放上去？"], ["Push the new build to prod?", "Push the new build?"], ["MP-7708 先放？", "照計畫做 mp-7708 的下一步？"], ["#968 要換嗎？", "做 #968？"]]) assert.deepEqual(like({ q: a }, { q: b }), [true, true], `${a} ${b}`);
	for (const [a, b] of [["放上正式區？", "索引要重建嗎？"], ["先修單價？", "先修稅額？"], ["MP-7708 先放？", "MP-7709 的版面用哪個？"], ["Push the new build to prod?", "Which layout for the list?"], ["UTF-8 的輸出格式要改哪一種？", "檔頭補 utf-8 標記？"]]) assert.deepEqual(like({ q: a }, { q: b }), [false, false], `${a} ${b}`);
	assert.deepEqual(like({ q: "放上去？", why: "客戶等這個修正等了三天", because: "昨天測過兩輪" }, { q: "照建議做？", why: "客戶等這個修正等了三天", because: "昨天測過兩輪" }), [true, true], "another question with the same story");
});

type Server = ReturnType<ReturnType<typeof world>["server"]>;
const ask = async (s: Server, over: Record<string, unknown> = {}, session = "m1") => { const r = await s.ask("auto-ask", { session, need: free(over) }); return { ok: r.ok, error: r.error, go: r.go, q: (r.card as { q: string } | undefined)?.q, say: String(r.say) }; };
const of = (s: Server, q: string | undefined) => s.asks.store.list().find((r) => `Q${r.n}` === q)!;
const night = async (units = [busy("m1"), busy("m2")]) => { const w = world(units), s = w.server(); s.auto.switchOn({ via: "pi", name: "boss" }); return { w, s }; };

test("while auto mode is on the server answers in the same call: a go is on the record before the reply, and is no word of the boss", async () => {
	const { s } = await night(), a = await ask(s);
	assert.deepEqual([a.ok, a.go, of(s, a.q).closed?.why, of(s, a.q).ruled?.option, of(s, a.q).answer], [true, true, "rule", 0, undefined]);
	assert.match(a.say, /^Go on as you recommended: 「重建」\. The night rule let it go; the boss has not seen it and agreed to nothing\.[^]*undo it: 「換回舊索引」/);
	const b = await ask(s, { q: "放嗎？", touches: ["production"] });
	assert.deepEqual([b.ok, b.go, of(s, b.q).state, of(s, b.q).ruled], [true, undefined, "open", undefined]);
	assert.match(b.say, /^It waits for the morning: it touches production[^]*Nobody has agreed to it, so do not do it: set its todo's waitsOn to the boss, and go on with other work\.$/);
	const shown = await s.ask("auto-show", { q: a.q });
	assert.equal((shown.card as { answer?: unknown }).answer, undefined);
});

test("a go that cannot be written is no go", async () => {
	const { s } = await night();
	s.asks.store.rule = () => { throw new Error("no space left"); };
	const r = await ask(s);
	assert.deepEqual([r.ok, r.go, s.asks.store.list().map((x) => x.state)], [false, undefined, ["open"]]);
	assert.doesNotMatch(String(r.error), /Go on/);
});

test("the same question again gets its first result; with other facts, taken back first, or with a word of his it waits", async () => {
	const { w, s } = await night(), first = await ask(s), again = await ask(s);
	assert.deepEqual([again.q, again.go, s.asks.store.list().length], [first.q, true, 1]);
	assert.equal((await ask(s, { undo: "重跑一次" })).go, undefined, "other facts");
	const held = await ask(s, { q: "放 嗎？", touches: ["production"] });
	await s.ask("auto-withdraw", { session: "m1", q: held.q });
	const talked = await ask(s, { q: "放嗎" });
	assert.equal(talked.go, undefined, "one that waited, taken back and put again as harmless");
	assert.match(talked.say, /put before/);
	assert.equal((await ask(s, {}, "m2")).go, undefined, "one that waits with another main");
	s.auto.switchOff({ via: "pi", name: "boss" });
	for (const r of s.asks.store.list({ open: true })) s.asks.store.close(r.id, "withdrawn");
	w.at.now += 12 * 60 * MIN;
	s.auto.switchOn({ via: "pi", name: "boss" });
	assert.equal((await ask(s, { q: "索引要重建嗎？另一個" })).go, true);
});

test("a card he left open, answered with a condition or declined in the round is never let go in the night", async () => {
	const w = world([busy("m1"), busy("m2")]), s = w.server();
	await s.alert();
	const cards: ReturnType<typeof of>[] = [];
	for (const q of ["左邊？", "中間？", "右邊？"]) cards.push(of(s, (await ask(s, { q })).q));
	const answer = (i: number, over: object) => ({ id: cards[i]!.id, digest: cards[i]!.digest, answerId: `answer-00000000000${i}`, ...over });
	const done = await s.ask("auto-answer", { session: "boss", answers: [answer(1, { replies: [{ choices: [0], note: "只在備份好之後" }] }), answer(2, { cancel: true })] });
	assert.deepEqual((done.results as { status: number }[]).map((r) => r.status), [200, 200]);
	s.auto.switchOn({ via: "pi", name: "boss" });
	for (const q of ["左邊？", "中間？", "右邊？"]) for (const over of [{}, { undo: "別的" }]) for (const session of ["m1", "m2"]) {
		const r = await ask(s, { q, ...over }, session);
		assert.equal(r.go, undefined, `${q} ${JSON.stringify(over)} ${session}`);
	}
	assert.equal(s.asks.store.list().filter((r) => r.ruled).length, 0);
	assert.match((await ask(s, { q: "右邊？" })).say, /declined|no, he does not/i);
});

test("a report of the night keeps the plan and what was reached; its questions go with auto ask, one by one", async () => {
	const w = world([busy("m1")]), s = w.server();
	await s.alert();
	await s.ask("auto-report", { session: "m1", report: plan() });
	s.auto.switchOn({ via: "pi", name: "boss" });
	const no = await s.ask("auto-report", { session: "m1", report: { reached: ["測試跑完"], needs: [free()] } });
	assert.match(String(no.error), /post each question with `auto ask`/);
	assert.deepEqual([w.file().plans.m1!.reached, s.asks.store.list()], [undefined, []]);
	assert.equal((await s.ask("auto-report", { session: "m1", report: { reached: ["測試跑完"] } })).ok, true);
	assert.deepEqual([w.file().plans.m1!.tonight, w.file().plans.m1!.reached], [["跑完測試"], ["測試跑完"]]);
});
