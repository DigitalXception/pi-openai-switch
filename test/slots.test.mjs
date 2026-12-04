import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { addOpenAiAccount, openAiCommand, saveAddedOpenAiAccount } from "../slots.mjs";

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
		command: (args) => openAiCommand(path, args),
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

test("API key states cannot be switched by an OAuth-only command", async (t) => {
	const f = await fixture(t, { openai: { type: "api_key", key: "mock-key" }, "openai@2": two });
	const before = await f.raw();
	await assert.rejects(f.command("2"), /Only native OAuth/);
	assert.equal(await f.raw(), before);
});
