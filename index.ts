import { join } from "node:path";
import { getAgentDir, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { openAiCommand } from "./slots.mjs";

export default function (pi: ExtensionAPI) {
	pi.registerCommand("openai", {
		description: "Show or switch the profile's active ChatGPT login (/openai 1 or 2)",
		getArgumentCompletions: (prefix) => ["1", "2", "park", "import"]
			.filter((value) => value.startsWith(prefix)).map((value) => ({ value, label: value })),
		handler: async (args, ctx) => {
			try {
				const { changed, message } = await openAiCommand(join(getAgentDir(), "auth.json"), args);
				ctx.ui.notify(message, "info");
				if (changed) {
					try {
						await ctx.modelRegistry.refresh({ allowNetwork: false, providers: ["openai"] });
					} catch {
						ctx.ui.notify("Saved on disk; reload Pi if the model picker does not update.", "warning");
					}
				}
			} catch (error) {
				ctx.ui.notify(error instanceof Error ? error.message : "Could not switch OpenAI accounts.", "error");
			}
		},
	});
}
