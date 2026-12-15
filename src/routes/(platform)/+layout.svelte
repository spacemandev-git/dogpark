<!--
  The platform's pages (dogpark.space): each page's content, then the site's footer. The nav and
  `main` come from the root layout.
-->
<script lang="ts">
	import Footer from '#lib/platform/Footer.svelte';
	import type { LayoutProps } from './$types';

	let { data, children }: LayoutProps = $props();
</script>

{@render children()}

<Footer signedIn={Boolean(data.user)} operator={data.operator} />
