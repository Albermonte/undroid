// SPDX-License-Identifier: MIT

export function withOriginTrial(html, token) {
	if (!token) return html;
	if (!/^[A-Za-z0-9+/=]+$/.test(token)) throw new Error("WEBMCP_OT_TOKEN: the origin trial token must be base64");
	if (!html.includes("</head>")) throw new Error("withOriginTrial: no </head> in the page");
	return html.replace("</head>", `<meta http-equiv="origin-trial" content="${token}">\n</head>`);
}
