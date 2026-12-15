/**
 * The platform's additions to the Content Security Policy that SvelteKit writes (`vite.config.ts`).
 * A community's app never needs them, so only the platform host's pages carry them: sign-up's
 * Turnstile check and its call to our PDS, the payment page's frame, and sign-in's redirect to
 * whichever server a person's account is on. They are added here rather than at build time
 * because the PDS's address is a setting of the deployment, not of the build.
 *
 * They are on every platform page, not only /signup and the payment page: the browser keeps the
 * policy of the page it first loaded while the app moves between pages.
 */

export function extendCsp(policy: string, additions: Readonly<Record<string, readonly string[]>>): string {
	const left = new Map(Object.entries(additions).filter(([, sources]) => sources.length > 0));
	const directives = policy
		.split(';')
		.map((d) => d.trim())
		.filter(Boolean)
		.map((directive) => {
			const name = directive.split(/\s+/, 1)[0]!;
			const extra = left.get(name);
			if (!extra) return directive;
			left.delete(name);
			return `${directive} ${extra.join(' ')}`;
		});
	for (const [name, sources] of left) directives.push(`${name} 'self' ${sources.join(' ')}`);
	return directives.join('; ');
}
