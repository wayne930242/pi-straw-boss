// Deterministic ANSI theme: the snapshots distinguish colour roles, weight and selected backgrounds.
const codes: Record<string, number> = { accent: 36, muted: 37, dim: 90, text: 97, success: 32, warning: 33 };
export const theme = {
	fg: (role: string, s: string) => `\x1b[${codes[role]}m${s}\x1b[39m`,
	bg: (role: string, s: string) => `\x1b[${role === "selectedBg" ? 44 : 41}m${s}\x1b[49m`,
	bold: (s: string) => `\x1b[1m${s}\x1b[22m`,
};
export function sample(lang: "en" | "zh-TW") {
	const zh = lang === "zh-TW", headers = zh ? ["封面", "目錄", "插圖", "索引"] : ["Cover", "Contents", "Art", "Index"];
	const questions = headers.map(header => ({ header, question: zh ? `要放大${header}的字嗎？` : `Use larger type for ${header}?`, options: [
		{ label: zh ? "放大" : "Enlarge", description: zh ? "字會比較好讀。" : "Make it easier to read." },
		{ label: zh ? "原樣" : "Keep", description: zh ? "保留原本的版面。" : "Keep the layout." },
	] }));
	return { questions, type: zh ? "自行輸入。" : "Type something.", draft: zh ? "明天再說" : "Tomorrow" };
}
