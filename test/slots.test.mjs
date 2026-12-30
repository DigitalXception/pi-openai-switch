import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { addOpenAiAccount, openAiCommand, removableOpenAiSlots, saveAddedOpenAiAccount } from "../slots.mjs";

const credential = (label) => ({
	type: "oauth", access: `mock-access-${label}`, refresh: `mock-refresh-${label}`,
	expires: 2_000_000_000_000, clientId: `mock-client-${label}`, extra: label,
});
const one = credential("one");
const two = credential("two");
const other = credential("other-provider");

async function fixture(t, initial) {
	const dir = await mkdtemp(join(tmpdir(), "pi-openai-switch-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const path = join(dir, "auth.json");
	const write = (value) => writeFile(path, JSON.stringify(value), { mode: 0o600 });
	await write(initial);
	return {
		path, dir, write,
		raw: () => readFile(path, "utf8"),
		read: async () => JSON.parse(await readFile(path, "utf8")),
		command: (args, confirm) => openAiCommand(path, args, confirm),
	};
}

test("import moves two aliases and preserves other providers", async (t) => {
	const f = await fixture(t, { "openai@work": one, "openai@personal": two, anthropic: other });
	const result = await f.command("import openai@work openai@personal");
	assert.equal(result.changed, true);
	assert.equal(result.selectModel, true);
	assert.match((await f.command("")).message, /account 1 is active/);
	assert.deepEqual(await f.read(), { openai: one, "openai@2": two, anthropic: other });
	assert.deepEqual(await readdir(f.dir), ["auth.json"]);
});

test("both accounts can be enrolled using native logins without aliases", async (t) => {
	const f = await fixture(t, { openai: one });
	await f.command("park");
	assert.deepEqual(await f.read(), { "openai@1": one });
	assert.match((await f.command("")).message, /account 2 is signed out/);
	await f.write({ ...(await f.read()), openai: two }); // Native /login of account 2.
	await f.command("1");
	assert.deepEqual(await f.read(), { openai: one, "openai@2": two });
	const alreadyActive = await f.command("1");
	assert.equal(alreadyActive.changed, false);
	assert.equal(alreadyActive.selectModel, true);
});

test("adding accounts preserves a consecutive layout and switches three or more slots", async (t) => {
	const three = credential("three");
	const four = credential("four");
	const f = await fixture(t, { openai: one, "openai@2": two, anthropic: other });
	assert.match((await saveAddedOpenAiAccount(f.path, three)).message, /account 3/);
	assert.deepEqual(await f.read(), { openai: three, "openai@1": one, "openai@2": two, anthropic: other });
	await f.command("1");
	assert.deepEqual(await f.read(), { openai: one, "openai@2": two, "openai@3": three, anthropic: other });
	await saveAddedOpenAiAccount(f.path, four);
	assert.deepEqual(await f.read(), { openai: four, "openai@1": one, "openai@2": two, "openai@3": three, anthropic: other });
});

test("cancelled or failed login leaves auth.json unchanged", async (t) => {
	const f = await fixture(t, { openai: one, "openai@2": two, anthropic: other });
	const before = await f.raw();
	await assert.rejects(addOpenAiAccount(f.path, async () => { throw new Error("cancelled"); }), /cancelled/);
	assert.equal(await f.raw(), before);
});

test("add enrolls an existing native login and invalid credentials do not mutate", async (t) => {
	const f = await fixture(t, { openai: one, anthropic: other });
	await saveAddedOpenAiAccount(f.path, two);
	assert.deepEqual(await f.read(), { openai: two, "openai@1": one, anthropic: other });
	const before = await f.raw();
	await assert.rejects(saveAddedOpenAiAccount(f.path, { type: "oauth", access: "secret" }));
	assert.equal(await f.raw(), before);
});

test("numeric commands reject extra arguments and noncanonical slot keys", async (t) => {
	const f = await fixture(t, { openai: one, "openai@2": two });
	const before = await f.raw();
	await assert.rejects(f.command("2 junk"), /Usage/);
	assert.equal(await f.raw(), before);
	await f.write({ openai: one, "openai@01": two });
	const malformed = await f.raw();
	await assert.rejects(f.command(""), /Malformed OpenAI account slot key/);
	await assert.rejects(saveAddedOpenAiAccount(f.path, credential("new")), /Malformed OpenAI account slot key/);
	assert.equal(await f.raw(), malformed);
});

test("malformed or gapped managed slots are refused without mutation", async (t) => {
	const f = await fixture(t, { openai: one, "openai@1": two, "openai@3": other, "openai@5": one });
	const before = await f.raw();
	await assert.rejects(f.command(""), /Malformed/);
	await assert.rejects(f.command("remove 1", () => assert.fail("Unexpected confirmation")), /Malformed/);
	await assert.rejects(saveAddedOpenAiAccount(f.path, credential("new")), /Malformed/);
	assert.equal(await f.raw(), before);
});

test("switching parks the latest OAuth refresh token, not a stale copy", async (t) => {
	const rotated = { ...one, refresh: "mock-rotated-refresh-token" };
	const f = await fixture(t, { openai: rotated, "openai@2": two, anthropic: other });
	await f.command("2");
	assert.deepEqual(await f.read(), { openai: two, "openai@1": rotated, anthropic: other });
	await f.command("1");
	assert.deepEqual(await f.read(), { openai: rotated, "openai@2": two, anthropic: other });
});

test("simultaneous switches serialize on Pi's auth lock", async (t) => {
	const f = await fixture(t, { openai: one, "openai@2": two });
	const results = await Promise.all([f.command("2"), f.command("2")]);
	assert.equal(results.filter((result) => result.changed).length, 1);
	assert.deepEqual(await f.read(), { openai: two, "openai@1": one });
	assert.deepEqual(await readdir(f.dir), ["auth.json"]);
});

test("invalid or ambiguous state is never overwritten", async (t) => {
	const f = await fixture(t, { openai: one, "openai@work": one, "openai@personal": two });
	const before = await f.raw();
	await assert.rejects(f.command("import openai@work openai@personal"), /no existing native/);
	await assert.rejects(f.command("2"), /Two logins/);
	await assert.rejects(f.command("import openai@1 openai@1"), /Usage/);
	assert.equal(await f.raw(), before);
	await writeFile(f.path, 'bad-json-with-mock-secret');
	await assert.rejects(f.command("2"), { message: "Invalid auth.json; nothing was changed." });
	assert.equal(await f.raw(), 'bad-json-with-mock-secret');
});

test("API key states cannot be switched or removed by an OAuth-only command", async (t) => {
	const f = await fixture(t, { openai: { type: "api_key", key: "mock-key" }, "openai@2": two });
	const before = await f.raw();
	await assert.rejects(f.command("2"), /Only native OAuth/);
	await assert.rejects(f.command("remove 1", () => assert.fail("Unexpected confirmation")), /Only native OAuth/);
	assert.equal(await f.raw(), before);
});

test("removing an inactive slot compacts later slots without replacing the current login", async (t) => {
	const three = credential("three");
	const four = credential("four");
	const f = await fixture(t, { "openai@1": one, "openai@2": two, openai: three, "openai@4": four, anthropic: other });
	const result = await f.command("remove 2", () => true);
	assert.equal(result.changed, true);
	assert.equal(result.selectModel, false);
	assert.match(result.message, /account 2 is active/);
	assert.deepEqual(await f.read(), { "openai@1": one, openai: three, "openai@3": four, anthropic: other });
	assert.deepEqual(await removableOpenAiSlots(f.path), [
		{ slot: 1, active: false }, { slot: 2, active: true }, { slot: 3, active: false },
	]);
	await f.command("3");
	assert.deepEqual(await f.read(), { "openai@1": one, "openai@2": three, openai: four, anthropic: other });
});

test("removing the active slot picks the lowest remaining slot and preserves the rest in order", async (t) => {
	const three = credential("three");
	const four = credential("four");
	const f = await fixture(t, { openai: one, "openai@2": two, "openai@3": three, "openai@4": four });
	const result = await f.command("remove 1", () => true);
	assert.equal(result.selectModel, true);
	assert.deepEqual(await f.read(), { openai: two, "openai@2": three, "openai@3": four });
	await f.command("2");
	await f.command("remove 2", () => true);
	assert.deepEqual(await f.read(), { openai: two, "openai@2": four });
	await f.command("remove 1", () => true);
	assert.deepEqual(await f.read(), { openai: four });
});

test("a lone native login is removable as slot 1, leaving other providers and unmanaged aliases", async (t) => {
	const f = await fixture(t, { openai: one, anthropic: other, "openai@work": two });
	assert.deepEqual(await removableOpenAiSlots(f.path), [{ slot: 1, active: true }]);
	const result = await f.command("remove 1", (title, message) => {
		assert.equal(title, "Remove OpenAI account 1?");
		assert.match(message, /last saved OpenAI login/);
		return true;
	});
	assert.equal(result.changed, true);
	assert.equal(result.selectModel, false);
	assert.match(result.message, /No saved OpenAI login/);
	assert.deepEqual(await f.read(), { anthropic: other, "openai@work": two });
	assert.deepEqual(await readdir(f.dir), ["auth.json"]);
	assert.deepEqual(await removableOpenAiSlots(f.path), []);
});

test("parked logins can be removed without signing in or treating the signed-out slot as saved", async (t) => {
	const f = await fixture(t, { "openai@1": one, "openai@3": two, anthropic: other });
	assert.deepEqual(await removableOpenAiSlots(f.path), [{ slot: 1, active: false }, { slot: 3, active: false }]);
	await assert.rejects(f.command("remove 2", () => assert.fail("Unexpected confirmation")), /no saved login/);
	await f.command("remove 1", () => true);
	assert.deepEqual(await f.read(), { "openai@2": two, anthropic: other });
	assert.match((await f.command("")).message, /account 1 is signed out/);
	await f.command("remove 2", () => true);
	assert.deepEqual(await f.read(), { anthropic: other });
});

test("bare, malformed, missing and unconfirmed removals never change the file", async (t) => {
	const f = await fixture(t, { openai: one, anthropic: other });
	const before = await f.raw();
	const noPrompt = () => assert.fail("Unexpected confirmation");
	assert.equal((await f.command("", noPrompt)).changed, false);
	for (const args of ["remove", "remove 0", "remove -1", "remove 01", "remove 1.0", "remove 1 extra", "remove 9007199254740992"]) {
		await assert.rejects(f.command(args, noPrompt), /Usage: \/account remove <slot>/);
	}
	await assert.rejects(f.command("remove 2", noPrompt), /no saved login/);
	await assert.rejects(f.command("remove 1"), /requires interactive confirmation/);
	assert.equal((await f.command("remove 1", () => false)).changed, false);
	await assert.rejects(f.command("remove 1", () => { throw new Error("dialog failed"); }), /dialog failed/);
	assert.equal(await f.raw(), before);
	assert.deepEqual(await readdir(f.dir), ["auth.json"]);
});

test("an account change while prompting invalidates removal, but unrelated changes are preserved", async (t) => {
	const f = await fixture(t, { openai: one, "openai@2": two, "openai@3": credential("three") });
	await assert.rejects(f.command("remove 1", async () => {
		await f.command("remove 1", () => true);
		return true;
	}), /accounts changed while awaiting confirmation/);
	assert.deepEqual(await f.read(), { openai: two, "openai@2": credential("three") });
	await f.command("remove 2", async () => {
		await f.write({ ...await f.read(), anthropic: other });
		return true;
	});
	assert.deepEqual(await f.read(), { openai: two, anthropic: other });
});
