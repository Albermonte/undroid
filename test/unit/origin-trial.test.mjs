import { test } from "node:test";
import assert from "node:assert/strict";
import { withOriginTrial } from "../../scripts/origin-trial.mjs";

const HTML = "<!doctype html>\n<html>\n<head>\n<meta charset=\"utf-8\">\n<title>x</title>\n</head>\n<body></body>\n</html>\n";

test("withOriginTrial adds the meta only with a token", () => {
	assert.equal(withOriginTrial(HTML, undefined), HTML);
	assert.equal(withOriginTrial(HTML, ""), HTML);
	const out = withOriginTrial(HTML, "abc+/=");
	assert.ok(out.includes('<meta http-equiv="origin-trial" content="abc+/=">'));
	assert.ok(out.indexOf("origin-trial") < out.indexOf("</head>"));
	assert.equal(out.match(/origin-trial/g).length, 1);
	assert.throws(() => withOriginTrial(HTML, 'a"><script>'), /token/);
	assert.throws(() => withOriginTrial("<html></html>", "abc"), /head/);
});
