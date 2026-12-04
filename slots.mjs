import { randomUUID } from "node:crypto";
import { open, readFile, realpath, rename, rm } from "node:fs/promises";
import lockfile from "proper-lockfile";

const LIVE = "openai";
const PARKED = ["openai@1", "openai@2"];
const usage = "/account [1|2|park|import <slot-1-key> <slot-2-key>]";

function oauth(value) {
	return value?.type === "oauth" && typeof value.access === "string" && !!value.access &&
		typeof value.refresh === "string" && !!value.refresh && Number.isFinite(value.expires);
}

function transition(auth, action, keys) {
	const parked = PARKED.filter((key) => Object.hasOwn(auth, key));
	const live = Object.hasOwn(auth, LIVE);
	if (action === "import") {
		if (live || parked.length) throw new Error("Import requires no existing native openai login or managed slots.");
		if (keys.some((key) => !Object.hasOwn(auth, key) || !oauth(auth[key]))) {
			throw new Error("Both import keys must contain saved OpenAI OAuth credentials.");
		}
		auth[LIVE] = auth[keys[0]];
		auth[PARKED[1]] = auth[keys[1]];
		for (const key of keys) delete auth[key];
		return { changed: true, selectModel: true, message: "Imported both logins. OpenAI account 1 is active." };
	}
	if (parked.length > 1 || parked.some((key) => !oauth(auth[key])) || (live && !oauth(auth[LIVE]))) {
		throw new Error("Unexpected OpenAI credential state; auth.json was left unchanged. Only native OAuth logins are supported.");
	}
	const active = parked.length ? (parked[0] === PARKED[0] ? 2 : 1) : undefined;
	if (!action) {
		const message = active
			? live ? `OpenAI account ${active} is active.` : `OpenAI account ${active} is signed out. Run /login openai.`
			: live ? "Native OpenAI login is not enrolled. Use /account park to save it as account 1."
				: "No native OpenAI login. Run /login openai to get started.";
		return { changed: false, message };
	}
	if (action === "park") {
		if (active || !live) throw new Error("Park is only for setup: first sign in with /login openai.");
		auth[PARKED[0]] = auth[LIVE];
		delete auth[LIVE];
		return { changed: true, message: "Saved account 1. Run /login openai and sign into account 2." };
	}
	if (!active || !live) throw new Error("Two logins are required. Use /account for setup or sign-in status.");
	const slot = Number(action);
	if (slot === active) return { changed: false, selectModel: true, message: `OpenAI account ${active} is already active.` };

	// Pi may have refreshed the live login since the previous switch. Move the
	// whole current record so the outgoing slot always retains the latest grant.
	auth[PARKED[active - 1]] = auth[LIVE];
	auth[LIVE] = auth[PARKED[slot - 1]];
	delete auth[PARKED[slot - 1]];
	return { changed: true, selectModel: true, message: `OpenAI account ${slot} is active for this Pi profile.` };
}

async function writeAuth(path, auth, assertLocked) {
	const temp = `${path}.${randomUUID()}.tmp`;
	try {
		const file = await open(temp, "wx", 0o600);
		try {
			await file.writeFile(`${JSON.stringify(auth, null, 2)}\n`, "utf8");
			await file.sync();
		} finally {
			await file.close();
		}
		assertLocked();
		await rename(temp, path);
	} finally {
		await rm(temp, { force: true }).catch(() => {});
	}
}

export async function openAiCommand(authPath, args) {
	const [action = "", ...keys] = args.trim().split(/\s+/);
	const validImport = action === "import" && keys.length === 2 && keys[0] !== keys[1] &&
		keys.every((key) => /^openai[@-][a-zA-Z0-9_-]+$/.test(key) && !PARKED.includes(key));
	if (!validImport && (keys.length || !["", "1", "2", "park"].includes(action))) throw new Error(`Usage: ${usage}`);

	const path = await realpath(authPath).catch((error) => {
		if (error.code === "ENOENT") throw new Error("No auth.json. Run /login openai first.");
		throw error;
	});
	// Use the same lock path and stale interval as Pi's asynchronous auth store.
	let compromised = false;
	const release = await lockfile.lock(path, {
		stale: 30_000,
		retries: { retries: 10, minTimeout: 25, maxTimeout: 500 },
		onCompromised: () => { compromised = true; },
	});
	try {
		const raw = await readFile(path, "utf8");
		let auth;
		try { auth = JSON.parse(raw.replace(/^\uFEFF/, "")); } catch { /* never print credential text */ }
		if (!auth || typeof auth !== "object" || Array.isArray(auth)) throw new Error("Invalid auth.json; nothing was changed.");
		const result = transition(auth, action, keys);
		if (result.changed) await writeAuth(path, auth, () => {
			if (compromised) throw new Error("Lost the auth.json lock; nothing was changed.");
		});
		return result;
	} finally {
		await release().catch(() => {});
	}
}
