<!--
  Cloudflare's check that a person is there, for the sign-up forms. Its script is loaded here, so
  on these pages only, and the widget is rendered explicitly so it can be reset: a token is good
  for one try.
-->
<script lang="ts">
	interface Turnstile {
		render(el: HTMLElement, options: Record<string, unknown>): string;
		reset(id: string): void;
		remove(id: string): void;
	}

	let { siteKey, token = $bindable(''), onerror }: { siteKey: string; token?: string; onerror: (message: string) => void } = $props();

	let widgetId: string | null = null;
	const turnstile = () => (window as unknown as { turnstile?: Turnstile }).turnstile;

	function widget(el: HTMLElement) {
		let gone = false;
		const render = () => {
			if (gone) return;
			widgetId = turnstile()!.render(el, {
				sitekey: siteKey,
				action: 'signup',
				callback: (t: string) => (token = t),
				'expired-callback': () => (token = ''),
				'error-callback': () => (token = '')
			});
		};
		if (turnstile()) render();
		else {
			const script = document.createElement('script');
			script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
			script.async = true;
			script.onload = render;
			script.onerror = () => onerror('The check that you are a person did not load. Reload the page to try again.');
			document.head.append(script);
		}
		return () => {
			gone = true;
			if (widgetId !== null) turnstile()?.remove(widgetId);
			widgetId = null;
		};
	}

	/** Asks for a new token: the last one was spent, or was refused. */
	export function reset() {
		token = '';
		if (widgetId !== null) turnstile()?.reset(widgetId);
	}
</script>

<div class="turnstile" {@attach widget}></div>

<style>
	/* Turnstile's frame is 300px wide; it must not push a 360px screen sideways. */
	.turnstile {
		min-height: 65px;
		max-width: 100%;
		overflow: hidden;
	}
</style>
