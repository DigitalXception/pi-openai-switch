import { LoginDialogComponent } from "@earendil-works/pi-coding-agent";

/** Run Pi's native OpenAI OAuth flow using the built-in interactive login dialog. */
export async function nativeOpenAiLogin(ctx, getDeviceId) {
	if (ctx.mode !== "tui") throw new Error("/account add requires Pi's interactive TUI; no account was changed.");
	let credential;
	let failure;
	let settled = false;
	const completed = await ctx.ui.custom((tui, _theme, _keybindings, done) => {
		const finish = (success) => {
			if (settled) return;
			settled = true;
			done(success);
		};
		const dialog = new LoginDialogComponent(tui, "openai", (success) => {
			if (!success) finish(false);
		});
		dialog.dispose = () => {
			if (!settled) dialog.cancel();
		};
		const provider = ctx.modelRegistry.getProvider("openai");
		const oauth = provider?.auth?.oauth;
		if (!oauth) {
			failure = new Error("Native OpenAI OAuth is unavailable.");
			finish(false);
			return dialog;
		}
		void oauth.login({
			signal: dialog.signal,
			prompt: (prompt) => {
				if (prompt.type === "select") return ctx.ui.select(prompt.message, prompt.options.map((option) => option.label)).then((label) => {
					const selected = prompt.options.find((option) => option.label === label);
					if (!selected) throw new Error("Login cancelled");
					return selected.id;
				});
				if (prompt.type === "manual_code") return dialog.showManualInput(prompt.message);
				return dialog.showPrompt(prompt.message, prompt.placeholder);
			},
			notify: (event) => {
				switch (event.type) {
					case "auth_url": dialog.showAuth(event.url, event.instructions); break;
					case "device_code": dialog.showDeviceCode(event); break;
					case "progress": dialog.showProgress(event.message); break;
					case "info": dialog.showInfo(event.message, event.links); break;
				}
			},
		}, { getDeviceId }).then((result) => {
			credential = result;
			finish(true);
		}).catch((error) => {
			failure = error instanceof Error ? error : new Error("OpenAI login failed.");
			finish(false);
		});
		return dialog;
	});
	if (!completed || !credential) {
		if (failure && failure.message !== "Login cancelled") throw new Error("OpenAI login failed; no account was added.");
		throw new Error("Login cancelled; no account was added.");
	}
	return credential;
}
