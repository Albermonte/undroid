import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { withPostHog } from "../../scripts/posthog-snippet.mjs";

function runSnippet(referrer = "") {
	const html = withPostHog("<html><head></head><body></body></html>", "phc_test", "https://eu.i.posthog.com");
	const script = /<script>\n([\s\S]*)\n<\/script>/.exec(html)[1];
	const firstScript = { parentNode: { insertBefore() {} } };
	const context = { document: { referrer, createElement: () => ({}), getElementsByTagName: () => [firstScript] }, URL };
	context.window = context;
	vm.runInNewContext(script, context);
	return context;
}

const initConfig = () => runSnippet().posthog._i[0][1];

const exception = (type, value) => ({ event: "$exception", properties: { $exception_list: [{ type, value }] } });

test("the PostHog snippet records no sessions and masks the text and attributes of clicked elements", () => {
	const config = initConfig();
	assert.equal(config.cookieless_mode, "always");
	assert.equal(config.disable_session_recording, true);
	assert.equal(config.mask_all_text, true);
	assert.equal(config.mask_all_element_attributes, true);
});

test("the PostHog snippet drops uncaught agent tool rejections, whose messages carry the caller's text", () => {
	const { before_send: beforeSend } = initConfig();
	assert.equal(beforeSend(exception("AgentError", "GUEST_ERROR: com.example.private has no launcher activity")), null);
});

test("the PostHog snippet sends the type of other exceptions but not their message", () => {
	const { before_send: beforeSend } = initConfig();
	const sent = beforeSend(exception("SyntaxError", `Unexpected token 'a', "acme.apk" is not valid JSON`));
	assert.deepEqual(sent.properties.$exception_list, [{ type: "SyntaxError", value: "" }]);
	const bare = { event: "$exception", properties: {} };
	assert.equal(beforeSend(bare), bare);
});

test("the PostHog snippet lets PostHog see only the host of the referrer", () => {
	const cases = [
		["https://www.google.com/search?q=private-marker", "https://www.google.com"],
		["https://user:secret@example.com:8443/private-app.apk", "https://example.com:8443"],
		["android-app://com.google.android.gm/", "android-app://com.google.android.gm"],
		["", ""],
	];
	for (const [referrer, seen] of cases) assert.equal(runSnippet(referrer).document.referrer, seen);
});
