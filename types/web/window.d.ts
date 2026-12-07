interface Window {
	KW: unknown;
	undroid: unknown;
	/** PostHog's browser snippet, injected at build time (scripts/posthog-snippet.mjs); absent in local dev. */
	posthog?: {
		capture(event: string, properties?: Record<string, unknown>): void;
		/** Structured log export; undefined until the SDK has loaded from the CDN. */
		logger?: Record<"info" | "warn" | "error", (body: string, attributes?: Record<string, unknown>) => void>;
	};
}
