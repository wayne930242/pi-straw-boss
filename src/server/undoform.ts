import { fold } from "./nightwords.ts";

// The form of an `undo` (docs/specs/2026-12-25-auto-alert.md, The undo): the night rule takes one only when it begins with an act of a closed list, in the imperative, and goes on with the thing it acts on. Three reviews found honest
// ways to say "there is none" that a list of denials did not hold; what does not have the form counts as none here, so nobody has to foresee its wording. The agents are told the form (needcard.ts `UNDO_TEXT`) and may post again.

const ACTS_ZH = ["還原", "改回", "換回", "切回", "退回", "撤回", "撤掉", "刪掉", "刪除", "移除", "關掉", "重新打開", "重裝"], ACTS_EN = ["revert", "restore", "reset", "remove", "delete", "close", "reopen", "reinstall", "check out"], BACK = ["switch", "set", "put"];
const GIT = "git (?:revert|reset|checkout|switch|restore)";
/** The acts as a refused undo's asker is told them. */
export const ACTS_TEXT = `${ACTS_EN.join(", ")}, ${BACK.map((v) => `${v} … back`).join(", ")}; ${ACTS_ZH.join(", ")}; git revert, reset, checkout, switch or restore; or another command than git's in backticks`;

/** What an act is done to, by how it begins. A name is quoted, or holds a digit or a sign that joins its parts (`config.ts`, `MP-12`, `<commit>`, `--hard`). */
const QUOTED = "[\"'「『<]\\s*[^\\s\\p{P}]", NAME = "(?:[./~#_-]*[a-z]*\\d|[./~#_-]+[a-z]|[a-z]+[./_~#=-]+[a-z0-9])";
const THING_EN = `(?:${QUOTED}|${NAME}|(?:the|that|this|these|those|it|them|its|my|our|his|her|their|both|all|each|every|an?|new|old|older|previous|prior|last|former|original|added|temporary|default|commits?|branch|branches|files?|tickets?|issues?|prs?|flags?|settings?|main|master|develop|head)(?![a-z']))`;
/** Chinese has no article: a thing is pointed at (「那個」, 「上一版」), counted, called old or new, called by a Latin name, or is one of the things a main works on. */
const COUNT = "[個次張份些筆則條支段版組項欄頁行批列處句篇檔票]", SOME = "[一二兩三四五六七八九十幾\\d]+";
const THING_ZH = `(?:${QUOTED}|[./~#_-]*[a-z0-9]|[它舊新]|[這那該此本上前](?:${SOME})?${COUNT}|${SOME}${COUNT}|原(?:[本來先有始]的|檔|值|設定|分支|版|狀|樣|圖|文|碼|名)|先前|之前的|剛剛|剛才|所有|全部|整個|(?:我|我們|自己)的|檔案|檔名|設定|分支|提交|票|索引|欄位|旗標|開關|版面|排版|修改|改動|變更|測試|程式|函式|元件|參數|變數|預設|文字|標題|名稱|留言|標籤|狀態|草稿|資料|紀錄|記錄|套件|待辦|快取|樣式|顏色|圖片|文件)`;
const FORM = new RegExp([
	`^(?:${ACTS_ZH.join("|")})\\s*:?\\s*(?:到|成|為|至)?\\s*${THING_ZH}`,
	`^(?:${ACTS_EN.join("|").replace("check out", "check ?out")}|${GIT})(?:\\s*:\\s*|\\s+)(?:(?:back\\s+)?(?:to|from)\\s+|back\\s+|--\\s+)?${THING_EN}`,
	`^(?:${BACK.join("|")})\\s+(?:back\\s+(?:to\\s+)?${THING_EN}|${THING_EN}[^,;:!?]{0,60}?\\sback(?![a-z-]|\\s?(?:end|up)(?![a-z])))`,
	// `fold` makes a backtick a straight quote. Of git only the five acts undo; any other command names what it acts on.
	`^'${GIT}\\s+[^\\s']`, `^'(?!git\\s)[./~]*[a-z][\\w./+-]*\\s(?:[^']*\\s)?${NAME}`,
].join("|"), "u");
/** What takes an undo of the right form back, wherever it stands: a condition, a doubt or a denial. The Chinese denials are its negating characters, so 「改回不分欄的版面」 waits too. */
const BUT = new RegExp([
	"[不沒無未太]|假設|前提|做得到|如果|假如|假使|倘|若(?!干)|要是|萬一|除非|的話|只要|只能|只有|一旦|(?<![相同平高])等(?![級於寬高距比])|(?<![檢監電預忽重])視(?![窗圖覺角訊頻])|當[^,。;]*時|[需必]要時|時[再就]|之後|以後|到時|(?<!剛)才|有[^,。;]{0,10}就|看[情狀]況|要看|應該|大概|可能|也許|或許|盡量|試著|嘗試|待(?!辦)|[先再]問|永久|消失|\\?",
	"(?<![a-z-])(?:no|not|none|never|nothing|nobody|nowhere|without|cannot|cant|unable|neither|nor|n/a|if|unless|until|when|whenever|once|after|while|only|depend(?:s|ing)?|provided|assuming|given|pending|subject to|where|as soon as|in case|as needed|maybe|perhaps|probably|possibly|possible|hopefully|may|might|should|could|would|can|try|ask|later|tbd|unknown|unclear|unsure|uncertain|too|ok|okay|yes|easy|easily|permanent(?:ly)?|final|forever|gone|lost|impossible|(?:irrevers|irrevoc|irrecover|unrecover)[a-z]*)(?![a-z])|n't",
].join("|"), "u");

/** Whether an `undo` names an act and what it acts on, and takes neither back. */
export function undoes(undo: string): boolean {
	const text = fold(undo).trim();
	return FORM.test(text) && !BUT.test(text);
}
