import { type ExtensionContext, getAgentDir, SettingsManager } from "@earendil-works/pi-coding-agent";

type Settings = Pick<SettingsManager, "getCompactionEnabled" | "getCompactionReserveTokens">;
/** pi's own reading of settings.json, the project's too when pi trusts it: a session has no way to ask for the ones it runs with. */
const read = (ctx: ExtensionContext): Settings => SettingsManager.create(ctx.cwd, getAgentDir(), { projectTrusted: ctx.isProjectTrusted() });

/** The tokens from which pi compacts by itself: the model's window less the reserve, which settings.json may set for all models or for one (`compaction.modelOverrides`). Undefined when it does not, or when pi cannot say. */
export function compactPoint(ctx: ExtensionContext, settings: (ctx: ExtensionContext) => Settings = read): number | undefined {
	try {
		const window = ctx.getContextUsage()?.contextWindow, s = settings(ctx);
		const at = window && s.getCompactionEnabled() ? window - s.getCompactionReserveTokens(ctx.model) : 0;
		return at > 0 ? at : undefined;
	} catch {
		return undefined; // an invalid setting, or a context without them
	}
}
