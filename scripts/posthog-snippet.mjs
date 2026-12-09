// SPDX-License-Identifier: MIT

// The PostHog browser snippet (loads posthog-js from the PostHog assets CDN;
// calls made before it loads are queued by the stub). The page has no bundler,
// so the snippet goes into the built HTML's <head>, where the project token and
// host from the build's environment are inlined; later code uses window.posthog.
const METHODS = "capture register register_once register_for_session unregister unregister_for_session getFeatureFlag getFeatureFlagPayload isFeatureEnabled reloadFeatureFlags updateEarlyAccessFeatureEnrollment getEarlyAccessFeatures on onFeatureFlags onSurveysLoaded onSessionId getSurveys getActiveMatchingSurveys renderSurvey canRenderSurvey identify setPersonProperties group resetGroups setPersonPropertiesForFlags resetPersonPropertiesForFlags setGroupPropertiesForFlags resetGroupPropertiesForFlags reset get_distinct_id getGroups get_session_id get_session_replay_url alias set_config startSessionRecording stopSessionRecording sessionRecordingStarted captureException loadToolbar get_property getSessionProperty createPersonProfile opt_in_capturing opt_out_capturing has_opted_in_capturing has_opted_out_capturing clear_opt_in_out_capturing debug";

const json = (v) => JSON.stringify(v).replaceAll("<", "\\u003c");

function scrubEvent(event) {
	const exceptions = event?.event === "$exception" ? event.properties?.$exception_list : null;
	if (Array.isArray(exceptions)) {
		if (exceptions.some((e) => e?.type === "AgentError")) return null;
		for (const e of exceptions) if (e) e.value = "";
	}
	return event;
}

// posthog-js reads document.referrer for events, search keywords and the
// person properties it sends with flag requests, so it only gets the host.
function keepReferrerHost(doc) {
	try {
		const { protocol, host } = new URL(doc.referrer);
		Object.defineProperty(doc, "referrer", { value: `${protocol}//${host}`, configurable: true });
	} catch {}
}

export function withPostHog(html, token, host) {
	if (!token || !host) return html;
	if (!html.includes("</head>")) throw new Error("withPostHog: no </head> in the page");
	const script = `(${keepReferrerHost})(document);
!function(t,e){var o,n,p,r;e.__SV||(window.posthog&&window.posthog.__loaded)||(window.posthog=e,e._i=[],e.init=function(i,s,a){function g(t,e){var o=e.split(".");2==o.length&&(t=t[o[0]],e=o[1]),t[e]=function(){t.push([e].concat(Array.prototype.slice.call(arguments,0)))}}(p=t.createElement("script")).type="text/javascript",p.crossOrigin="anonymous",p.async=!0,p.src=s.api_host.replace(".i.posthog.com","-assets.i.posthog.com")+"/static/array.js",(r=t.getElementsByTagName("script")[0]).parentNode.insertBefore(p,r);var u=e;for(void 0!==a?u=e[a]=[]:a="posthog",u.people=u.people||[],u.toString=function(t){var e="posthog";return"posthog"!==a&&(e+="."+a),t||(e+=" (stub)"),e},u.people.toString=function(){return u.toString(1)+".people (stub)"},o=${json(METHODS)}.split(" "),n=0;n<o.length;n++)g(u,o[n]);e._i.push([i,s,a])},e.__SV=1)}(document,window.posthog||[]);
posthog.init(${json(token)},{api_host:${json(host)},defaults:"2026-01-30",cookieless_mode:"always",disable_session_recording:true,mask_all_text:true,mask_all_element_attributes:true,capture_exceptions:{capture_unhandled_errors:true,capture_unhandled_rejections:true,capture_console_errors:false},logs:{serviceName:"undroid-web"},before_send:${scrubEvent}});`;
	return html.replace("</head>", () => `<script>\n${script}\n</script>\n</head>`);
}
