import { join } from "node:path";
import { getAgentDir, SettingsManager, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { openAiCommand } from "./slots.mjs";

export default function (pi: ExtensionAPI) {
	pi.registerCommand("openai", {
		description: "Show or switch the profile's active ChatGPT login (/openai 1 or 2)",
		getArgumentCompletions: (prefix) => ["1", "2", "park", "import"]
			.filter((value) => value.startsWith(prefix)).map((value) => ({ value, label: value })),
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
