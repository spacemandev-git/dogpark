<!--
  The platform's front page. It shows a community's app rather than describing it: an example run
  club's screens, drawn in HTML. Then what is in it, sharing a group with another community, who it
  is for, what every community gets (read from packages/communities), and the way to start.
-->
<script lang="ts">
	import AddressForm from '#lib/platform/AddressForm.svelte';
	import Ask from '#lib/platform/Ask.svelte';
	import AppMock from '#lib/platform/home/AppMock.svelte';
	import Qr from '#lib/platform/home/Qr.svelte';
	import { limitText, NEVER_LIMITED_TEXT } from '#lib/platform/limits.ts';
	import { SOURCE_URL } from '#lib/platform/operator.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const host = $derived(data.platformHost);
	const L = $derived(data.limits);

	const FOR = [
		'Run clubs',
		'Block clubs',
		'Supper clubs',
		'Climbing gyms',
		'Choirs and bands',
		'Volunteer crews',
		'Parents at one school',
		'Fan clubs',
		'Book clubs',
		'Pickup soccer',
		'Makerspaces',
		'Alumni groups'
	];
</script>

<svelte:head>
	<title>Dog Park: your community's own app</title>
	<meta
		name="description"
		content="Give your club its own app at its own address: groups, posts, polls, channels, events with tickets, and end-to-end encrypted chat. Free."
	/>
</svelte:head>

<div class="home">
	<section class="hero" aria-labelledby="hero-heading">
		<div class="hero-text">
			<span class="tag">For clubs, crews and neighbors</span>
			<h1 id="hero-heading">Your community gets its own app.</h1>
			<p class="lead">
				Groups, posts, polls, events with tickets, and private chat, at an address of your own. Members install it from
				the browser. It is free{#if data.operator}, from <a href={data.operator.url}>{data.operator.name}</a>, a nonprofit{/if}.
			</p>
			<p class="address big" aria-label="Your address: yourclub.{host}">
				<span class="muted">https://</span><b>yourclub</b>.{host}
			</p>
			<div class="row">
				<a class="btn" href="/start">Start a community</a>
				<a class="btn ghost" href="/communities">See communities</a>
			</div>
			<p class="muted small">Starting in Chicago, open to anyone.</p>
		</div>
		<figure class="hero-art">
			<div class="field">
				<AppMock {host} />
				<div class="float ticket" aria-hidden="true">
					<Qr size={64} />
					<div>
						<strong>Saturday long run</strong>
						<span>Admit one</span>
						<span class="pill ok">Checked in 6:52</span>
					</div>
				</div>
				<div class="float lock" aria-hidden="true">
					<span class="dot"></span> Chat with Maya is end-to-end encrypted
				</div>
			</div>
			<figcaption class="muted small">An example community. The run club and its people are made up.</figcaption>
		</figure>
	</section>

	<section class="band" aria-labelledby="inside-heading">
		<div class="wrap">
			<header class="section-head">
				<span class="tag" style="--tag-bg: var(--sky); --tag-ink: var(--sky-ink)">What is in it</span>
				<h2 id="inside-heading">Everything a club runs on, in one place</h2>
				<p class="muted">No more group chat, spreadsheet, ticket site and mailing list. One app, one address.</p>
			</header>

			<div class="tiles">
				<article class="tile wide peach">
					<div class="copy">
						<h3>Events with tickets</h3>
						<p>RSVPs, a ticket on every phone, and check-in at the door with your phone's camera.</p>
					</div>
					<div class="mini ticket-mini" aria-hidden="true">
						<div class="stub">
							<span class="small muted">Lakefront Runners</span>
							<strong>Spring social</strong>
							<span>Thu, Apr 9 · 7:00 PM</span>
							<span>Back room at Rosie's</span>
						</div>
						<div class="qr"><Qr size={92} seed={11} /><span>Show this at the door</span></div>
					</div>
				</article>

				<article class="tile grass">
					<div class="copy">
						<h3>Chat only you can read</h3>
						<p>Direct and group chats are end-to-end encrypted. Our servers hold only scrambled text.</p>
					</div>
					<div class="mini chat" aria-hidden="true">
						<span class="bubble them">Can you bring the pace flags?</span>
						<span class="bubble me">Yes, both sets</span>
						<span class="sealed">Encrypted on your phone</span>
					</div>
				</article>

				<article class="tile butter">
					<div class="copy">
						<h3>Posts and polls</h3>
						<p>A board for every group. Ask everyone a question and see the answer by morning.</p>
					</div>
					<div class="mini poll" aria-hidden="true">
						<strong>Tuesday track: earlier start?</strong>
						<span class="opt"><i style="width: 71%"></i><span>6:00 PM</span><b>71%</b></span>
						<span class="opt"><i style="width: 29%"></i><span>Keep 6:30</span><b>29%</b></span>
					</div>
				</article>

				<article class="tile lavender">
					<div class="copy">
						<h3>Channels for the chatter</h3>
						<p>Open rooms inside a group for carpools and lost water bottles, moderated by people you pick.</p>
					</div>
					<div class="mini channels" aria-hidden="true">
						<span class="ch on"># carpools</span>
						<span class="ch"># lost-and-found</span>
						<span class="ch"># gear-swap</span>
					</div>
				</article>

				<article class="tile sky">
					<div class="copy">
						<h3>Groups inside the community</h3>
						<p>Beginners, the race team, the Tuesday crew. Each has its own members, and can be open or private.</p>
					</div>
					<div class="mini groups" aria-hidden="true">
						<span><i class="g1">B</i>Beginners<em>Open</em></span>
						<span><i class="g2">R</i>Race team<em>Private</em></span>
						<span><i class="g3">T</i>Tuesday track<em>Open</em></span>
					</div>
				</article>

				<article class="tile wide full rose">
					<div class="copy">
						<h3>Installs from the web</h3>
						<p>
							No app store. People open your address, add it to their home screen, and get notifications like any
							other app. One account works in every community on Dog Park.
						</p>
					</div>
					<div class="mini notice" aria-hidden="true">
						<span class="nicon">LR</span>
						<span><strong>Lakefront Runners</strong>Saturday long run moves to 7:30 because of the race closure.</span>
					</div>
				</article>
			</div>
		</div>
	</section>

	<section class="wrap split" aria-labelledby="share-heading">
		<div class="stack" style="--gap: 14px">
			<span class="tag" style="--tag-bg: var(--lavender); --tag-ink: var(--lavender-ink)">Groups from next door</span>
			<h2 id="share-heading">Your members can add a group from another community</h2>
			<p>
				Some of your runners also climb, or volunteer at the food pantry. They can add those communities' groups to
				your app, beside your own, instead of keeping three apps.
			</p>
			<p>
				The group stays where it is, with its own members and its own rules. Nobody joins anything they did not
				choose, and the group is never yours to run.
			</p>
		</div>
		<div class="share-art" aria-hidden="true">
			<div class="found">
				<span class="gicon">TC</span>
				<div class="stack" style="--gap: 2px">
					<strong>Trail crew</strong>
					<span class="address small">trails.{host}</span>
				</div>
				<span class="addbtn">Add to Lakefront Runners</span>
			</div>
			<div class="side">
				<span class="side-head">Lakefront Runners</span>
				<span class="side-item">Beginners</span>
				<span class="side-item">Race team</span>
				<span class="side-head">Added by you</span>
				<span class="side-item added">Trail crew <em>trails.{host}</em></span>
			</div>
		</div>
	</section>

	<section class="band alt" aria-labelledby="for-heading">
		<div class="wrap split">
			<div class="stack" style="--gap: 14px">
				<span class="tag" style="--tag-bg: var(--butter); --tag-ink: var(--butter-ink)">Who it is for</span>
				<h2 id="for-heading">Any group that meets, plans or looks out for each other</h2>
				<p>
					Dog Park starts in Chicago, with the clubs and neighbors we know. Anyone anywhere can start a community.
				</p>
			</div>
			<ul class="chips">
				{#each FOR as kind (kind)}
					<li>{kind}</li>
				{/each}
			</ul>
		</div>
	</section>

	<section class="wrap" aria-labelledby="free-heading">
		<header class="section-head">
			<span class="tag" style="--tag-bg: var(--peach); --tag-ink: var(--peach-ink)">What it costs</span>
			<h2 id="free-heading">Free, with everything in it</h2>
			<p class="muted">There are no plans and nothing to pay. Every community gets the same app and the same room.</p>
		</header>
		<div class="gets">
			<dl class="sheet">
				<div><dt>Members</dt><dd>{limitText('members', L.limits.members)}</dd></div>
				<div><dt>Groups</dt><dd>{limitText('groups', L.limits.groups)}</dd></div>
				<div><dt>Photos, video and files</dt><dd>{limitText('storageBytes', L.limits.storageBytes)}</dd></div>
				<div><dt>Files in your private chats</dt><dd>{limitText('storageBytes', L.personalStorageBytes)}{L.personalStorageBytes === null ? '' : ' a person'}</dd></div>
				<div><dt>Largest single upload</dt><dd>{limitText('uploadBytes', L.limits.uploadBytes)}</dd></div>
				<div>
					<dt>Your own domain</dt>
					<dd>{L.limits.customDomains > 0 ? 'Yes, with member handles on it' : 'No'}</dd>
				</div>
			</dl>
			<div class="never">
				<h3>Never limited</h3>
				<ul>
					{#each L.neverLimited as key (key)}
						<li><strong>{NEVER_LIMITED_TEXT[key].title}.</strong> {NEVER_LIMITED_TEXT[key].detail}</li>
					{/each}
				</ul>
			</div>
		</div>
		<p class="muted">
			A limit only stops something new. If a community fills its storage, nothing is hidden or deleted; new uploads wait
			until there is room. To get more, <Ask />.
		</p>
	</section>

	<section class="wrap open" aria-labelledby="open-heading">
		<div class="stack" style="--gap: 10px">
			<h2 id="open-heading">{data.operator ? 'Run by a nonprofit, open to everyone' : 'Open source'}</h2>
			{#if data.operator}
				<p>
					Dog Park is provided by <a href={data.operator.url}>{data.operator.name}</a>, a <span class="nowrap">501(c)(3)</span> nonprofit in Illinois.
					It is not a business: there are no ads, and nothing about your members is sold.
				</p>
			{/if}
			<p>
				It is <a href={SOURCE_URL}>open source</a> under the MIT license, and built on atproto, the same network as
				Bluesky. A community that wants to can run the same software on its own server.
			</p>
		</div>
	</section>

	<section class="start" aria-labelledby="start-heading">
		<div class="wrap stack" style="--gap: 16px">
			<h2 id="start-heading">Pick your address</h2>
			<p>It takes a minute. You can change the name and color later; the address stays.</p>
			<AddressForm {host} id="home-address" />
		</div>
	</section>
</div>

<style>
	.home {
		padding-top: var(--site-nav);
	}

	.wrap {
		max-width: 72rem;
		margin: 0 auto;
		padding-inline: 16px;
	}

	.band > .wrap {
		padding-block: 0;
	}

	section {
		padding-block: clamp(48px, 8vw, 96px);
	}

	.band {
		background: var(--surface);
		border-block: 1px solid var(--line);
	}

	.band.alt {
		background: var(--surface-alt);
	}

	.section-head {
		display: flex;
		flex-direction: column;
		gap: 12px;
		max-width: 40rem;
		margin-bottom: 32px;
	}

	h2 {
		font-size: clamp(1.6rem, 3.4vw, 2.4rem);
	}

	/* --- Hero --- */
	.hero {
		display: grid;
		gap: 40px;
		max-width: 72rem;
		margin: 0 auto;
		padding: clamp(32px, 6vw, 72px) 16px clamp(48px, 7vw, 88px);
	}

	.hero-text {
		display: flex;
		flex-direction: column;
		gap: 20px;
		align-self: center;
	}

	.hero h1 {
		font-size: clamp(2.5rem, 6.4vw, 4.6rem);
		font-weight: 700;
		line-height: 1.02;
		letter-spacing: -0.03em;
	}

	.lead {
		max-width: 34rem;
		font-size: clamp(1.1rem, 1.8vw, 1.3rem);
		color: var(--ink-soft);
	}

	.address.big {
		width: fit-content;
		max-width: 100%;
		padding: 10px 16px;
		border: 1.5px dashed var(--control);
		border-radius: 14px;
		background: var(--surface);
		font-size: clamp(1rem, 2.4vw, 1.3rem);
	}

	.hero-art {
		margin: 0;
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	.field {
		position: relative;
		display: grid;
		place-items: center;
		padding: 40px 16px 56px;
		border-radius: var(--radius-lg);
		background: var(--grass);
		overflow: hidden;
	}

	/* Paths across the lawn: the park the dog runs in. */
	.field::before,
	.field::after {
		content: '';
		position: absolute;
		border: 14px solid var(--bg);
		border-radius: 50%;
		opacity: 0.55;
	}

	.field::before {
		width: 520px;
		height: 520px;
		left: -300px;
		top: -120px;
	}

	.field::after {
		width: 420px;
		height: 420px;
		right: -260px;
		bottom: -240px;
	}

	.field > :global(.phone) {
		position: relative;
		z-index: 1;
	}

	.float {
		position: absolute;
		z-index: 2;
		border: 1px solid var(--line);
		border-radius: 16px;
		background: var(--surface);
		font-size: 13px;
	}

	.float.ticket {
		left: 8px;
		bottom: 16px;
		display: flex;
		gap: 10px;
		align-items: center;
		padding: 10px 12px 10px 10px;
	}

	.float.ticket div {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.float.ticket span {
		color: var(--ink-soft);
	}

	.float.ticket .pill {
		color: var(--ink);
		width: fit-content;
	}

	.float.lock {
		right: 8px;
		top: 16px;
		display: flex;
		gap: 8px;
		align-items: center;
		max-width: 200px;
		padding: 8px 12px;
		font-weight: 600;
	}

	.dot {
		flex: none;
		width: 10px;
		height: 10px;
		border-radius: 50%;
		background: var(--accent-strong);
	}

	@media (min-width: 900px) {
		.hero {
			grid-template-columns: 1.1fr 1fr;
			gap: 56px;
		}

		.float.ticket {
			left: 20px;
		}

		.float.lock {
			right: 20px;
		}
	}

	/* --- Tiles --- */
	.tiles {
		display: grid;
		gap: 16px;
		grid-template-columns: 1fr;
	}

	.tile {
		display: flex;
		flex-direction: column;
		gap: 20px;
		justify-content: space-between;
		padding: 22px;
		border-radius: var(--radius-lg);
		background: var(--tile);
		color: var(--tile-ink);
	}

	.tile .copy {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.tile h3 {
		font-size: 1.3rem;
	}

	.peach {
		--tile: var(--peach);
		--tile-ink: var(--peach-ink);
	}

	.grass {
		--tile: var(--grass);
		--tile-ink: var(--grass-ink);
	}

	.butter {
		--tile: var(--butter);
		--tile-ink: var(--butter-ink);
	}

	.lavender {
		--tile: var(--lavender);
		--tile-ink: var(--lavender-ink);
	}

	.sky {
		--tile: var(--sky);
		--tile-ink: var(--sky-ink);
	}

	.rose {
		--tile: var(--rose);
		--tile-ink: var(--rose-ink);
	}

	.mini {
		border-radius: 16px;
		background: var(--surface);
		color: var(--ink);
		font-size: 14px;
	}

	@media (min-width: 700px) {
		.tiles {
			grid-template-columns: repeat(2, 1fr);
		}

		.tile.wide {
			grid-column: span 2;
			flex-direction: row;
			align-items: center;
		}

		.tile.wide .copy {
			flex: 1;
		}
	}

	@media (min-width: 1040px) {
		.tiles {
			grid-template-columns: repeat(3, 1fr);
		}

		.tile.wide {
			grid-column: span 2;
		}

		.tile.full {
			grid-column: 1 / -1;
		}
	}

	.ticket-mini {
		display: flex;
		flex-wrap: wrap;
		overflow: hidden;
		border: 1px solid var(--line);
	}

	.stub {
		display: flex;
		flex-direction: column;
		gap: 2px;
		flex: 1 1 12rem;
		padding: 16px;
	}

	.stub strong {
		font: 700 1.2rem var(--display);
	}

	.qr {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 6px;
		flex: 0 0 auto;
		margin: 0 auto;
		padding: 14px 16px;
		border-left: 2px dashed var(--line);
		font-size: 12px;
		color: var(--ink-soft);
	}

	.chat {
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding: 14px;
	}

	.bubble {
		max-width: 85%;
		padding: 8px 12px;
		border-radius: 16px;
		background: var(--surface-alt);
	}

	.bubble.me {
		align-self: flex-end;
		background: var(--accent-strong);
		color: var(--on-accent);
	}

	.sealed {
		align-self: center;
		font: 12px var(--mono);
		color: var(--ink-soft);
	}

	.poll {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 14px;
	}

	.poll .opt {
		position: relative;
		display: flex;
		justify-content: space-between;
		padding: 6px 10px;
		overflow: hidden;
		border: 1px solid var(--line);
		border-radius: 10px;
	}

	.poll .opt i {
		position: absolute;
		inset: 0 auto 0 0;
		background: var(--butter);
	}

	.poll .opt span,
	.poll .opt b {
		position: relative;
	}

	.channels,
	.groups {
		display: flex;
		flex-direction: column;
		gap: 4px;
		padding: 10px;
	}

	.ch {
		padding: 6px 10px;
		border-radius: 10px;
		font-family: var(--mono);
		font-size: 13px;
	}

	.ch.on {
		background: var(--lavender);
		color: var(--lavender-ink);
		font-weight: 700;
	}

	.groups span {
		display: flex;
		align-items: center;
		gap: 10px;
		padding: 4px;
		font-weight: 600;
	}

	.groups i {
		display: grid;
		place-items: center;
		width: 28px;
		height: 28px;
		border-radius: 8px;
		font-style: normal;
		font-size: 12px;
		color: #2b2733;
	}

	.g1 {
		background: #b8dcf5;
	}

	.g2 {
		background: #f6c3a5;
	}

	.g3 {
		background: #c6e9b0;
	}

	.groups em {
		margin-left: auto;
		font-style: normal;
		font-weight: 400;
		font-size: 12px;
		color: var(--ink-soft);
	}

	.notice {
		display: flex;
		gap: 12px;
		align-items: flex-start;
		max-width: 26rem;
		padding: 14px;
		border: 1px solid var(--line);
	}

	.notice span:last-child {
		display: flex;
		flex-direction: column;
	}

	.nicon {
		display: grid;
		place-items: center;
		flex: none;
		width: 36px;
		height: 36px;
		border-radius: 10px;
		background: #f4a259;
		color: #2b2733;
		font: 700 12px var(--display);
	}

	/* --- Sharing a group --- */
	.split {
		display: grid;
		gap: 40px;
		align-items: center;
	}

	@media (min-width: 900px) {
		.split {
			grid-template-columns: 1fr 1fr;
			gap: 64px;
		}
	}

	.split p {
		max-width: 34rem;
	}

	.share-art {
		display: flex;
		flex-direction: column;
		gap: 12px;
		padding: 20px;
		border-radius: var(--radius-lg);
		background: var(--lavender);
	}

	.found {
		display: flex;
		flex-wrap: wrap;
		gap: 12px;
		align-items: center;
		padding: 14px;
		border: 1px solid var(--line);
		border-radius: 16px;
		background: var(--surface);
	}

	.gicon {
		display: grid;
		place-items: center;
		width: 40px;
		height: 40px;
		border-radius: 12px;
		background: #9ccf8f;
		color: #2b2733;
		font: 700 13px var(--display);
	}

	.addbtn {
		margin-left: auto;
		padding: 8px 14px;
		border-radius: 999px;
		background: var(--accent-strong);
		color: var(--on-accent);
		font-weight: 700;
		font-size: 14px;
	}

	.side {
		display: flex;
		flex-direction: column;
		gap: 2px;
		width: min(100%, 300px);
		padding: 12px;
		border: 1px solid var(--line);
		border-radius: 16px;
		background: var(--surface);
		font-size: 14px;
	}

	.side-head {
		padding: 8px 8px 2px;
		font-size: 12px;
		font-weight: 700;
		color: var(--ink-soft);
	}

	.side-item {
		padding: 6px 8px;
		border-radius: 8px;
		font-weight: 600;
	}

	.side-item.added {
		display: flex;
		flex-direction: column;
		background: var(--grass);
		color: var(--grass-ink);
	}

	.side-item em {
		font: 400 12px var(--mono);
	}

	/* --- Who it is for --- */
	.chips {
		display: flex;
		flex-wrap: wrap;
		gap: 10px;
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.chips li {
		padding: 10px 16px;
		border: 1px solid var(--line);
		border-radius: 999px;
		background: var(--surface);
		font-weight: 600;
	}

	.chips li:nth-child(4n + 1) {
		background: var(--grass);
		color: var(--grass-ink);
		border-color: transparent;
	}

	.chips li:nth-child(4n + 3) {
		background: var(--peach);
		color: var(--peach-ink);
		border-color: transparent;
	}

	/* --- What every community gets --- */
	.gets {
		display: grid;
		gap: 16px;
		margin-bottom: 20px;
	}

	@media (min-width: 820px) {
		.gets {
			grid-template-columns: 1fr 1fr;
		}
	}

	.sheet {
		display: flex;
		flex-direction: column;
		margin: 0;
		padding: 8px 24px;
		border-radius: var(--radius-lg);
		background: var(--peach);
		color: var(--peach-ink);
	}

	.sheet div {
		display: flex;
		flex-wrap: wrap;
		justify-content: space-between;
		align-items: baseline;
		gap: 4px 16px;
		padding: 14px 0;
	}

	.sheet div + div {
		border-top: 1px solid color-mix(in srgb, currentColor 20%, transparent);
	}

	.sheet dt {
		font-weight: 600;
	}

	.sheet dd {
		margin: 0;
		font: 700 1.25rem var(--display);
		text-align: right;
	}

	.never {
		display: flex;
		flex-direction: column;
		gap: 12px;
		padding: 24px;
		border: 1px solid var(--line);
		border-radius: var(--radius-lg);
		background: var(--surface);
	}

	.never ul {
		display: flex;
		flex-direction: column;
		gap: 8px;
		margin: 0;
		padding-left: 1.1em;
	}

	.open {
		padding-block: 0 clamp(48px, 8vw, 96px);
	}

	.open > div {
		max-width: 44rem;
	}

	/* --- Start --- */
	.start {
		background: var(--accent);
		color: var(--accent-ink);
	}
</style>
