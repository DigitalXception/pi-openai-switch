import { randomUUID } from "node:crypto";
import { open, readFile, realpath, rename, rm } from "node:fs/promises";
import lockfile from "proper-lockfile";

const LIVE = "openai";
const usage = "/account [add|<slot>|park|import <slot-1-key> <slot-2-key>]";

function oauth(value) {
	return value?.type === "oauth" && typeof value.access === "string" && !!value.access &&
		typeof value.refresh === "string" && !!value.refresh && Number.isFinite(value.expires);
}

function layout(auth) {
	const keys = Object.keys(auth).filter((key) => /^openai@\d+$/.test(key));
	if (keys.some((key) => {
		const suffix = key.slice(7);
		const slot = Number(suffix);
		return !Number.isSafeInteger(slot) || slot < 1 || String(slot) !== suffix;
	})) throw new Error("Malformed OpenAI account slot key; auth.json was left unchanged.");
	const slots = keys.map((key) => Number(key.slice(7))).sort((a, b) => a - b);
	if (new Set(slots).size !== slots.length || slots.some((slot) => slot < 1 || !oauth(auth[`openai@${slot}`])) ||
		(Object.hasOwn(auth, LIVE) && !oauth(auth[LIVE]))) {
		throw new Error("Unexpected OpenAI credential state; auth.json was left unchanged. Only native OAuth logins are supported.");
	}
	if (slots.length && slots.at(-1) > slots.length + 1) {
		throw new Error("Malformed OpenAI account slots; auth.json was left unchanged.");
	}
	const total = slots.length ? slots.length + 1 : 0;
	const active = slots.length ? Array.from({ length: total }, (_, i) => i + 1).find((n) => !slots.includes(n)) : undefined;
	return { slots, total, active };
}

function transition(auth, action, keys) {
	const { slots, active } = layout(auth);
	const live = Object.hasOwn(auth, LIVE);
	if (action === "import") {
		if (live || slots.length) throw new Error("Import requires no existing native openai login or managed slots.");
		if (keys.some((key) => !Object.hasOwn(auth, key) || !oauth(auth[key]))) {
			throw new Error("Both import keys must contain saved OpenAI OAuth credentials.");
		}
		auth[LIVE] = auth[keys[0]];
		auth["openai@2"] = auth[keys[1]];
		for (const key of keys) delete auth[key];
		return { changed: true, selectModel: true, message: "Imported both logins. OpenAI account 1 is active." };
	}
	if (!action) {
		const listed = slots.length ? ` Saved slots: ${Array.from({ length: slots.length + 1 }, (_, i) => i + 1).join(", ")}; run /account <number> to activate one.` : "";
		const message = active
			? live ? `OpenAI account ${active} is active.${listed}` : `OpenAI account ${active} is signed out. Run /login openai.${listed}`
			: live ? "Native OpenAI login is not enrolled. Use /account park to save it as account 1."
				: "No native OpenAI login. Run /login openai to get started.";
		return { changed: false, message };
	}
	if (action === "park") {
		if (active || !live) throw new Error("Park is only for setup: first sign in with /login openai.");
		auth["openai@1"] = auth[LIVE];
		delete auth[LIVE];
		return { changed: true, message: "Saved account 1. Run /login openai and sign into account 2." };
	}
	if (!active || !live) throw new Error("Two logins are required. Use /account for setup or sign-in status.");
	const slot = Number(action);
	if (slot === active) return { changed: false, selectModel: true, message: `OpenAI account ${active} is already active.` };
	if (!Number.isSafeInteger(slot) || slot < 1 || slot > slots.length + 1 || !Object.hasOwn(auth, `openai@${slot}`)) {
		throw new Error("That OpenAI account slot is not enrolled.");
	}
	auth[`openai@${active}`] = auth[LIVE];
	auth[LIVE] = auth[`openai@${slot}`];
	delete auth[`openai@${slot}`];
	return { changed: true, selectModel: true, message: `OpenAI account ${slot} is active for this Pi profile.` };
}

async function writeAuth(path, auth, assertLocked) {
	const temp = `${path}.${randomUUID()}.tmp`;
	try {
		const file = await open(temp, "wx", 0o600);
		try { await file.writeFile(`${JSON.stringify(auth, null, 2)}\n`, "utf8"); await file.sync(); }
		finally { await file.close(); }
		assertLocked();
		await rename(temp, path);
	} finally { await rm(temp, { force: true }).catch(() => {}); }
}

async function updateAuth(authPath, update) {
	const path = await realpath(authPath).catch((error) => {
		if (error.code === "ENOENT") throw new Error("No auth.json. Run /login openai first.");
		throw error;
	});
	let compromised = false;
	const release = await lockfile.lock(path, {
		stale: 30_000, retries: { retries: 10, minTimeout: 25, maxTimeout: 500 },
		onCompromised: () => { compromised = true; },
	});
	try {
		const raw = await readFile(path, "utf8");
		let auth;
		try { auth = JSON.parse(raw.replace(/^\uFEFF/, "")); } catch { /* never print credential text */ }
		if (!auth || typeof auth !== "object" || Array.isArray(auth)) throw new Error("Invalid auth.json; nothing was changed.");
		const result = update(auth);
		if (result.changed) await writeAuth(path, auth, () => {
			if (compromised) throw new Error("Lost the auth.json lock; nothing was changed.");
		});
		return result;
	} finally { await release().catch(() => {}); }
}

export async function addOpenAiAccount(authPath, login) {
	const credential = await login();
	return saveAddedOpenAiAccount(authPath, credential);
}

export async function saveAddedOpenAiAccount(authPath, credential) {
	if (!oauth(credential)) throw new Error("OpenAI login returned an invalid credential; nothing was changed.");
	return updateAuth(authPath, (auth) => {
		const state = layout(auth);
		const live = Object.hasOwn(auth, LIVE);
		if (state.slots.length && !live) throw new Error("The active OpenAI account is signed out. Sign in before adding another account.");
		let newSlot;
		if (!state.slots.length && live) {
			// Enroll an existing native login as account 1, then activate the new account 2.
			auth["openai@1"] = auth[LIVE];
			newSlot = 2;
		} else if (!state.slots.length) {
			newSlot = 1;
		} else {
			newSlot = state.slots.length + 2;
			if (live && state.active) auth[`openai@${state.active}`] = auth[LIVE];
		}
		auth[LIVE] = credential;
		return { changed: true, selectModel: true, message: `Added OpenAI account ${newSlot}; it is now active.` };
	});
}

export async function openAiCommand(authPath, args) {
	const [action = "", ...keys] = args.trim().split(/\s+/);
	const numericAction = /^(?:0|[1-9]\d*)$/.test(action);
	if (numericAction && keys.length) throw new Error(`Usage: ${usage}`);
	const validImport = action === "import" && keys.length === 2 && keys[0] !== keys[1] &&
		keys.every((key) => /^openai[@-][a-zA-Z0-9_-]+$/.test(key) && !/^openai@\d+$/.test(key));
	if (!validImport && (keys.length || !["", "park", "add"].includes(action)) && !numericAction) {
		throw new Error(`Usage: ${usage}`);
	}
	if (action === "add") throw new Error("Use the native /account add login flow.");
	return updateAuth(authPath, (auth) => transition(auth, action, keys));
}
