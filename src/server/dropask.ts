// Whether a line of a wait card tells the boss to take an item out of the work pool (docs/specs/2026-11-07-wait-cards.md, AC7). It looks for the instruction, not for the words: a card may ask him about the pool or about what
// `pool drop` says. It reads clause by clause, since an instruction opens its clause, in English with the verb and in Chinese with a request, the verb, or 把 and what goes. Pure.

const CLAUSE = /[.;:!?,\n。；：！？，]\s*|\b(?:and|then)\s+/i;
/** The command with an item of its own, wherever it stands: nobody writes that only to speak of it. */
const COMMAND = /\bpool\s+drop\s+["'`]?p_\w+/i;
const LEAD = String.raw`^\W*(?:(?:please|you|now|need to|have to|must|should|just)\s+)*`;
const EN = [
	new RegExp(String.raw`${LEAD}(?:run|type|enter|use|execute|paste|send)\s+\W*(?:boss\s+)?pool\s+drop\b`, "i"),
	/^\W*(?:boss\s+pool\s+drop\b|pool\s+drop\W*$)/i,
	new RegExp(String.raw`${LEAD}(?:drop|remove|delete|withdraw)\s+(?:(?:the|this|that|its)\s+)?(?:(?:work\s+)?pool\s+item|p_\w+)`, "i"),
	new RegExp(String.raw`${LEAD}(?:drop|remove|delete|withdraw)\b.{0,60}\bfrom\s+the\s+(?:work\s+)?pool\b`, "i"),
];
const VERB = "(?:撤掉|撤下|撤回|撤銷|撤除|丟掉|丟棄|移除|刪掉|刪除|拿掉)", THING = String.raw`(?:p_\w+|工作池|池子|池裡)`, ASK = "^[^\\p{L}]*(?:請|麻煩|你|要不要|再|然後|先|並|手動|直接|可以|要)*\\s*";
const ZH = [
	new RegExp(String.raw`${ASK}(?:輸入|執行|打|跑|下|用|貼上).{0,12}pool\s+drop`, "iu"),
	new RegExp(`${ASK}${VERB}.{0,8}${THING}(?!.*時)`, "iu"),
	new RegExp(`${ASK}(?:把|將|從|到|在).{0,12}${THING}.{0,12}${VERB}`, "iu"),
	new RegExp(`${ASK}(?:把|將).{0,20}${VERB}.{0,8}${THING}`, "iu"),
];

/** Words of a page or a text about the pool, with no item named: an ordinary change, no drop. */
const ABOUT = /\bpool\s+(?:page|panel|view|text|button|help)|(?:工作池|池子|池裡)的?(?:頁|畫面|提示|文字|說明|按鈕)/i, ITEM = /\bitems?\b|\bp_\w+|項目/i;

export const asksDrop = (text: string): boolean => COMMAND.test(text) || text.split(CLAUSE).some((clause) => !(ABOUT.test(clause) && !ITEM.test(clause)) && [...EN, ...ZH].some((re) => re.test(clause)));
