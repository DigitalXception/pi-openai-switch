import { join } from "node:path";
import { getAgentDir, SettingsManager, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { openAiCommand } from "./slots.mjs";

export default function (pi: ExtensionAPI) {
	pi.registerCommand("account", {
		description: "Show account status; switch with 1 or 2. Setup: park, then /login openai; import moves existing aliases.",
		getArgumentCompletions: (prefix) => [
			{ value: "1", label: "1 — Switch to account 1", description: "Activate saved account 1." },
			{ value: "2", label: "2 — Switch to account 2", description: "Activate saved account 2." },
			{ value: "park", label: "park — Save the current login as account 1 for setup", description: "First setup step; then sign in to account 2 with /login openai." },
			{ value: "import", label: "import — Move two existing OpenAI OAuth aliases into slots", description: "Moves both credentials; syntax: import <slot-1-key> <slot-2-key>." },
		].filter((item) => item.value.startsWith(prefix)),
		handler: async (args, ctx) => {
			const agentDir = getAgentDir();
			let result;
			try {
				result = await openAiCommand(join(agentDir, "auth.json"), args);
			} catch (error) {
				ctx.ui.notify(error instanceof Error ? error.message : "Could not switch OpenAI accounts.", "error");
				return;
			}
			ctx.ui.notify(result.message, "info");
			if (!result.changed && !result.selectModel) return;

			try {
				await ctx.modelRegistry.refresh({ allowNetwork: false, providers: ["openai"] });
				const selected = ctx.model;
				const current = selected?.provider === "unknown" && selected.id === "unknown" ? undefined : selected;
				// Reload can leave a removed account alias selected, or no model at all.
				// Keep native OpenAI selections and unrelated providers untouched.
				if (!result.selectModel || (current && !current.provider.startsWith("openai@"))) return;
				const preferredId = current?.id ?? SettingsManager.create(ctx.cwd, agentDir, {
					projectTrusted: ctx.isProjectTrusted(),
				}).getDefaultModel();
				const model = preferredId
					? ctx.modelRegistry.find("openai", preferredId)
					: ctx.modelRegistry.getAvailable().find((candidate) => candidate.provider === "openai");
				if (model && await pi.setModel(model)) return;
			} catch {
				// The credential swap on disk succeeded even if Pi's session could not rebind.
			}
			ctx.ui.notify("Login saved. Select a native OpenAI model with /model if needed.", "warning");
		},
	});
}
