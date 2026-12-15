<!--
  The platform's pages (dogpark.space): each page's content, then the site's footer. The nav and
  `main` come from the root layout.
-->
<script lang="ts">
	import { page } from '$app/state';
	import Footer from '#lib/platform/Footer.svelte';
	import type { LayoutProps } from './$types';

	let { children }: LayoutProps = $props();
</script>

{@render children()}

<Footer signedIn={Boolean(page.data.user)} />
