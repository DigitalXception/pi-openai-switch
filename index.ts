import { join } from "node:path";
import { getAgentDir, SettingsManager, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { addOpenAiAccount, openAiCommand, removableOpenAiSlots } from "./slots.mjs";
import { nativeOpenAiLogin } from "./account-add.mjs";

export default function (pi: ExtensionAPI) {
	pi.registerCommand("account", {
		description: "Show, switch, add, or remove saved OpenAI accounts.",
		getArgumentCompletions: async (prefix) => {
			const removing = /^remove\s+(\d*)$/.exec(prefix);
			if (removing) {
				const slots = await removableOpenAiSlots(join(getAgentDir(), "auth.json")).catch(() => []);
				return slots.filter(({ slot }) => String(slot).startsWith(removing[1])).map(({ slot, active }) => ({
					value: `remove ${slot}`, label: `remove ${slot} — OpenAI account ${slot}${active ? " (active)" : ""}`,
				}));
			}
			return [
				{ value: "add", label: "add — Add an OpenAI account", description: "Sign in using Pi's native OpenAI OAuth flow." },
				{ value: "1", label: "1 — Switch to account 1", description: "Activate saved account 1." },
				{ value: "2", label: "2 — Switch to account 2", description: "Activate saved account 2." },
				{ value: "remove", label: "remove <slot> — Remove a saved OpenAI login", description: "Specify a slot number and confirm removal." },
				{ value: "park", label: "park — Save the current login as account 1 for setup", description: "First setup step; then sign in to account 2 with /login openai." },
				{ value: "import", label: "import — Move two existing OpenAI OAuth aliases into slots", description: "Moves both credentials; syntax: import <slot-1-key> <slot-2-key>." },
			].filter((item) => item.value.startsWith(prefix));
		},
		handler: async (args, ctx) => {
			const agentDir = getAgentDir();
			const authPath = join(agentDir, "auth.json");
			let result;
			try {
				if (args.trim() === "add") {
					if (ctx.mode !== "tui") throw new Error("/account add requires Pi's interactive TUI; no account was changed.");
					const settings = SettingsManager.create(ctx.cwd, agentDir, { projectTrusted: ctx.isProjectTrusted() });
					const deviceId = settings.getOrCreateDeviceId();
					await settings.flush();
					result = await addOpenAiAccount(authPath, () => nativeOpenAiLogin(ctx, () => deviceId));
				} else {
					result = await openAiCommand(authPath, args, ctx.hasUI ? (title, message) => ctx.ui.confirm(title, message) : undefined);
				}
			} catch (error) {
				ctx.ui.notify(error instanceof Error ? error.message : "Could not manage OpenAI accounts.", "error");
				return;
			}
			ctx.ui.notify(result.message, "info");
			if (!result.changed && !result.selectModel) return;

			try {
				const refresh = await ctx.modelRegistry.refresh({ allowNetwork: false, providers: ["openai"] });
				if (refresh?.aborted || refresh?.errors.has("openai")) throw new Error("OpenAI model refresh failed.");
			} catch {
				ctx.ui.notify("Could not refresh OpenAI models. Run /reload if needed.", "warning");
				return;
			}
			if (!result.selectModel) return;

			try {
				const selected = ctx.model;
				const current = selected?.provider === "unknown" && selected.id === "unknown" ? undefined : selected;
				// Reload can leave a removed account alias selected, or no model at all.
				// Keep native OpenAI selections and unrelated providers untouched.
				if (current && !current.provider.startsWith("openai@")) return;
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
