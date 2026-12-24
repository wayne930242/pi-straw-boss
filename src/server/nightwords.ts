import type { Touch } from "./needcard.ts";

// The words of the night rule (docs/specs/2026-12-25-auto-alert.md, The word check): what points at one of the boss's five exceptions, in Chinese and English. The list is wide on purpose: a card that waits for nothing costs him one
// line in the morning, one that goes wrongly costs his trust. Every text is read as `fold` leaves it, so the Chinese here is traditional and the English lower case.

/** Simplified characters of the words here and in nightrule.ts, and those written in two ways. The text is matched with them, never shown. */
const SAME = new Map("户戶 厂廠 应應 对對 业業 体體 会會 员員 伙夥 资資 数數 据據 档檔 纪紀 录錄 记記 帐帳 号號 备備 历歷 志誌 图圖 订訂 单單 报報 价價 讯訊 库庫 区區 环環 机機 统統 务務 网網 进進 线線 产產 边邊 里裡 现現 场場 电電 脑腦 删刪 销銷 毁毀 废廢 注註 强強 设設 丢丟 弃棄 舍捨 盖蓋 写寫 过過 断斷 权權 开開 钥鑰 码碼 凭憑 证證 墙牆 请請 给給 谁誰 让讓 见見 读讀 编編 辑輯 来來 费費 钱錢 买買 采採 购購 车車 阅閱 储儲 课課 计計 续續 约約 汇匯 转轉 赞贊 级級 换換 币幣 欧歐 块塊 传傳 发發 邮郵 简簡 贴貼 张張 问問 询詢 诉訴 联聯 络絡 系繫 释釋 滚滾 测測 试試 吗嗎 后後 周週 个個 并並 连連 还還 时時 于於 无無 没沒 够夠 随隨 该該 当當 复復 说說 办辦 从從 难難 补補 确確 佈布 臺台 賬帳 账帳 裏裡".split(" ").map((p) => [p[0]!, p[1]!]));
/** A text as the rule reads it, whichever field it stands in: one case and width, straight quotes and hyphens, no invisible characters, one way of writing each character above, and no space inside Chinese. */
export const fold = (text: string): string => Array.from(text.normalize("NFKC").toLowerCase().replace(/\p{Cf}/gu, "").replace(/[‘’‛′´`]/g, "'").replace(/[“”„″]/g, '"').replace(/[‐‑‒–−]/g, "-").replace(/—/g, "--"), (c) => SAME.get(c) ?? c).join("")
	.replace(/(?<=\p{Script=Han})\s+(?=\p{Script=Han})/gu, "");

/** Chinese words as they stand, English ones on their borders (a digit, an underscore and a Chinese character are borders too), with their inflections. */
const words = (zh: string, en: string) => new RegExp(`${zh}|(?<![a-z])(?:${en})(?![a-z])`, "u");
const PEOPLE = "客戶|廠商|供應商|對方|用戶|使用者|業主|外部|媒體|社群|所有人|大家|會員|夥伴", CUSTOMER = "(?:customer|client|vendor|supplier|user|partner|member|investor|reporter)(?:'?s'?)?";
/** What is kept: taking it away is a deletion, while taking away an import or a button is not. */
const KEPT = words(
	"資料|數據|檔|文件|紀錄|記錄|帳號|帳戶|使用者|用戶|會員|客戶|備份|快照|目錄|歷史|分支|日誌|附件|圖片|圖面|照片|訂單|單據|報價|工令|留言|訊息|表單|庫|磁碟|桌|卡片|角色卡|票",
	"data(?:bases?|sets?)?|dbs?|files?|records?|accounts?|users?|members?|customers?|backups?|snapshots?|tables?|columns?|rows?|entr(?:y|ies)|logs?|branch(?:es)?|histor(?:y|ies)|folders?|director(?:y|ies)|buckets?|collections?|schemas?|orders?|documents?|docs|attachments?|messages?|comments?|images?|photos?|uploads?|volumes?|disks?|tenants?|repos?|repositor(?:y|ies)|tags?|indexes|sessions?|tickets?|issues?|everything",
);
/** One way a text points at an exception; `of`: only when the text names one of these as well. */
export interface Pointer { touch: Touch; re: RegExp; of?: RegExp }
export const POINTERS: Pointer[] = [
	{ touch: "production", re: words(
		"正式的?(?:區|站|環境|機|版|庫|主機|伺服器|資料|系統|服務|網站|網址|端|帳號|上)|(?:上|推|放|切|進|到)正式(?!主線|文|稿)|生產(?:環境|區|機|庫|站|資料|系統|主機|伺服器)|線上(?:環境|版|站|庫|資料|系統|服務|主機|網站|機)|(?:客戶|業主)的?(?:那台|那邊|那裡|主機|機器|機|端|環境|站|區|現場|伺服器|資料庫|系統|網站|電腦|公司|廠)",
		`prod|production|live[\\s-]+(?:sites?|servers?|environments?|systems?|databases?|db|data|traffic|users?|customers?|apps?)|${CUSTOMER}[\\s-]+(?:sites?|servers?|hosts?|machines?|environments?|env|box(?:es)?|instances?|systems?|databases?|db|pcs?|computers?|tenants?|side|end)`) },
	{ touch: "delete", re: words(
		"刪|清空|抹除|抹掉|抹去|銷毀|作廢|註銷|格式化|洗掉|砍掉|砍了|強制推送|強推|硬重設",
		"delet(?:e|es|ed|ing|ions?)|purg(?:e|es|ed|ing)|wip(?:e|es|ed|ing)|eras(?:e|es|ed|ing|ure)|destroy(?:s|ed|ing)?|destruction|shred(?:s|ded|ding)?|nuk(?:e|es|ed|ing)|expung(?:e|es|ed|ing)|rm|rmdir|unlink|mkfs|force[\\s_-]*push(?:es|ed|ing)?|reset\\s+--hard|filter-(?:branch|repo)|git\\s+clean") },
	{ touch: "delete", re: /(?:push|推送?)(?![a-z])[^\n]*(?:\s--(?:force|delete|mirror|prune)|\s-[a-z]*[fd][a-z]*(?![a-z-])|\s\+\S|\s:\S)/u },
	{ touch: "delete", of: KEPT, re: words(
		"清除|清掉|清光|清理|清走|清洗|移除|去除|去掉|拿掉|丟掉|丟棄|捨棄|扔掉|砍|覆蓋(?!率)|覆寫|蓋掉|蓋過|重置|重設|重灌|截斷|淘汰|汰除|剔除|不留|停用",
		"remov(?:e|es|ed|ing|al)|clear(?:s|ed|ing)?|clean(?:s|ed|ing|up)?|drop(?:s|ped|ping)?|discard(?:s|ed|ing)?|trash(?:es|ed|ing)?|get(?:ting)?\\s+rid|throw(?:ing)?\\s+(?:away|out)|toss|truncat(?:e|es|ed|ing|ion)|overwr(?:ite|ites|iting|itten|ote)|prun(?:e|es|ed|ing)|reset(?:s|ting)?|empt(?:y|ies|ied|ying)|flush(?:es|ed|ing)?|kill(?:s|ed|ing)?|scrap(?:s|ped|ping)?") },
	{ touch: "access", re: words(
		"權限|公開|授權|開放|分享|共享|存取|管理員|管理者|金鑰|密鑰|密碼|憑證|白名單|黑名單|防火牆|邀請|登入帳號|(?:開|建|建立|新增|多|給|加)[^，。；！？,;!?]{0,8}帳號|誰都?(?:能|可以|可)|(?:讓|給)[^，。；！？,;!?]{0,12}(?:看得到|看到|看見|讀取|編輯|修改|登入|進來|加入)|對所有人|所有人都?(?:能|可以|可|看)",
		"permissions?|permit(?:s|ted|ting)?|access(?:es|ed|ing)?|grant(?:s|ed|ing)?|revok(?:e|es|ed|ing)|admins?|administrators?|sudo|superusers?|roles?|public|publicly|privat(?:e|ely)|visibility|visible\\s+to|shar(?:e|es|ing)|invit(?:e|es|ed|ing|ations?)|credentials?|passwords?|passphrases?|api[\\s_-]*keys?|ssh[\\s_-]*keys?|secrets?|allow-?list(?:s|ed|ing)?|white-?list(?:s|ed|ing)?|firewalls?|expos(?:e|es|ed|ing)|authori[sz](?:e|es|ed|ing|ations?)|collaborators?|(?:let|lets|letting|allow|allows|allowing|give|gives|giving)\\s+[^.,;!?]{1,40}?\\s(?:see|read|edit|view|write|change|join|in|log\\s?in|sign\\s?in|account)|who\\s+(?:can|may)") },
	{ touch: "money", re: words(
		"付費|付款|支付|自付|月費|年費|錢|花費|費用|買(?!家)|(?<!採)購(?!物車)|訂閱|儲值|加值|課金|扣款|刷卡|信用卡|計費|收費|續費|續約|退款|匯款|轉帳|租用|贊助|捐款|(?:升級|升|換)[^，。；！？,;!?]{0,6}方案",
		"buy(?:s|ing)?|bought|purchas(?:e|es|ed|ing)|pay(?:s|ing|ments?)?|paid|spend(?:s|ing)?|spent|costs?|costing|money|dollars?|usd|credit\\s+cards?|billing|billed|charg(?:e|es|ed|ing)|subscriptions?|subscrib(?:e|es|ed|ing)|refund(?:s|ed|ing)?|donat(?:e|es|ed|ing|ions?)|top(?:ping)?[\\s-]*up|renew(?:s|ed|ing|al)?|rent(?:s|ed|ing)?|order(?:s|ed|ing)?\\s+(?:a|an|another|more|new|two|three|\\d+)|(?:upgrade|switch)\\s+(?:[a-z]+\\s+){0,3}plan") },
	{ touch: "money", re: /[$€£]\s?\d|\d\s?(?:美元|美金|台幣|歐元|塊)/u },
	{ touch: "outside", re: words(
		`寄(?!存|生)|對外|外送|送到外|傳到外|發信|發郵件|發文|發推|發訊息|發簡訊|發通知|傳訊息|傳簡訊|傳真|群發|推播|投稿|貼文|發布|公布|公告|刊登|刊出|上架|張貼|發表|宣布|(?:通知|問|詢問|告訴|告知|聯絡|聯繫|回覆|回信|傳給|發給|送給|交給|提供給|打給|約|提醒)[^，。；！？,;!?]{0,6}(?:${PEOPLE})`,
		`e-?mail(?:s|ed|ing)?|mail(?:s|ed|ing)?|newsletters?|send(?:s|ing)?|sent|publish(?:es|ed|ing)?|publication|republish|post(?:s|ed|ing)?\\s+(?:it|this|that|the|a|an|to|on|about|our)|tweet(?:s|ed|ing)?|announc(?:e|es|ed|ing|ements?)|notif(?:y|ies|ied|ying)|broadcast(?:s|ing)?|press\\s+release|externally|app\\s+store|play\\s+store|marketplace|(?:ask|tell|inform|contact|call|message|text|reply\\s+to|answer|remind|write\\s+to)(?:s|ed|ing)?\\s+(?:the\\s+|our\\s+|a\\s+|all\\s+)?${CUSTOMER}`) },
];
/** The words of a deployment: production, unless a test environment is what the text ends on (nightrule.ts). They stand apart from `POINTERS`, which allow no such place. */
export const DEPLOY = /部署|布署|上線|布版|發版(?!面)|上版(?!面|本)|推版|切版|出版|釋出|退版|回滾|退回[^，。；！？,;!?]{0,8}版|(?<![a-z])(?:(?:re|un)?deploy[a-z]*|releas(?:e|es|ed|ing)|roll(?:s|ed|ing)?[\s-]*(?:out|back)|rollouts?|rollbacks?|ship(?:s|ped)?|launch(?:es|ed|ing)?|go(?:es|ing)?[\s-]*live)(?![a-z])/gu;
export const TEST_PLACE = "(?:測試環境|測試區|測試站|(?<![a-z-])(?:testing environment|test environment|test server|test site|test env|staging)(?![a-z]))";
