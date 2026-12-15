<!--
  The front page's picture of a community's app on a phone, made of HTML so it stays sharp and
  follows the light or dark theme. The community, its people and its posts are an invented example.
-->
<script lang="ts">
	let { host }: { host: string } = $props();
</script>

<div class="phone" role="img" aria-label="A phone showing an example run club's app: its next event, a post and a poll.">
	<div class="screen" aria-hidden="true">
		<div class="bar">
			<span class="icon">LR</span>
			<span class="who">
				<strong>Lakefront Runners</strong>
				<span class="host">lakefront.{host}</span>
			</span>
		</div>
		<div class="tabs">
			<span class="on">Board</span><span>Events</span><span>Channels</span><span>Members</span>
		</div>

		<div class="card event">
			<div class="date"><span>Sat</span><b>14</b></div>
			<div class="what">
				<strong>Saturday long run</strong>
				<span>7:00 AM, Montrose Harbor</span>
				<span class="going"><i></i><i></i><i></i> 23 going</span>
			</div>
			<span class="rsvp">Going</span>
		</div>

		<div class="card post">
			<div class="by"><span class="av a1">MR</span><strong>Maya R.</strong><span class="when">2h</span></div>
			<p>Water stop at Fullerton again this week. Bring a cup, we're going cupless after that.</p>
		</div>

		<div class="card poll">
			<strong>Spring race: which one?</strong>
			<div class="opt"><span class="fill" style="width: 64%"></span><span>Half marathon</span><b>64%</b></div>
			<div class="opt"><span class="fill" style="width: 36%"></span><span>10K</span><b>36%</b></div>
		</div>

		<div class="dock"><span class="on">Home</span><span>Events</span><span>Chats</span><span>Inbox</span></div>
	</div>
</div>

<style>
	.phone {
		--club: #f4a259;
		width: 100%;
		max-width: 300px;
		padding: 10px;
		border: 1.5px solid var(--ink);
		border-radius: 40px;
		background: var(--ink);
	}

	.screen {
		display: flex;
		flex-direction: column;
		gap: 10px;
		height: 560px;
		overflow: hidden;
		padding: 18px 12px 0;
		border-radius: 30px;
		background: var(--bg);
		font-size: 13px;
		line-height: 1.35;
		color: var(--ink);
	}

	.bar {
		display: flex;
		align-items: center;
		gap: 10px;
	}

	.icon,
	.av {
		display: grid;
		place-items: center;
		flex: none;
		border-radius: 10px;
		font: 700 12px var(--display);
		color: #2b2733;
	}

	.icon {
		width: 34px;
		height: 34px;
		background: var(--club);
	}

	.who {
		display: flex;
		flex-direction: column;
		min-width: 0;
	}

	.who strong {
		font: 700 15px var(--display);
	}

	.host {
		font: 11px var(--mono);
		color: var(--ink-soft);
	}

	.tabs {
		display: flex;
		gap: 6px;
		overflow: hidden;
	}

	.tabs span {
		padding: 4px 10px;
		border-radius: 999px;
		background: var(--surface-alt);
		font-weight: 600;
		white-space: nowrap;
	}

	.tabs .on {
		background: var(--peach);
		color: var(--peach-ink);
	}

	.card {
		padding: 12px;
		border: 1px solid var(--line);
		border-radius: 16px;
		background: var(--surface);
	}

	.event {
		display: flex;
		gap: 10px;
		align-items: center;
	}

	.date {
		display: flex;
		flex-direction: column;
		align-items: center;
		flex: none;
		width: 44px;
		padding: 4px 0;
		border-radius: 12px;
		background: var(--peach);
		color: var(--peach-ink);
		font-size: 11px;
		font-weight: 700;
		text-transform: uppercase;
	}

	.date b {
		font: 700 18px/1 var(--display);
	}

	.what {
		display: flex;
		flex-direction: column;
		flex: 1;
		min-width: 0;
	}

	.what span {
		color: var(--ink-soft);
	}

	.going {
		display: flex;
		align-items: center;
		margin-top: 4px;
	}

	.going i {
		width: 16px;
		height: 16px;
		margin-right: -5px;
		border: 2px solid var(--surface);
		border-radius: 50%;
		background: var(--sky);
	}

	.going i:nth-child(2) {
		background: var(--grass);
	}

	.going i:nth-child(3) {
		background: var(--lavender);
		margin-right: 6px;
	}

	.rsvp {
		flex: none;
		align-self: flex-start;
		padding: 5px 10px;
		border-radius: 999px;
		background: var(--accent-strong);
		color: var(--on-accent);
		font-weight: 700;
	}

	.post p {
		margin-top: 6px;
	}

	.by {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.av {
		width: 26px;
		height: 26px;
		border-radius: 50%;
		font-size: 10px;
	}

	.a1 {
		background: #b8dcf5;
	}

	.when {
		margin-left: auto;
		color: var(--ink-soft);
	}

	.poll {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.opt {
		position: relative;
		display: flex;
		justify-content: space-between;
		padding: 6px 10px;
		overflow: hidden;
		border: 1px solid var(--line);
		border-radius: 10px;
	}

	.opt span,
	.opt b {
		position: relative;
	}

	.opt .fill {
		position: absolute;
		inset: 0 auto 0 0;
		background: var(--butter);
	}

	.dock {
		display: flex;
		justify-content: space-around;
		margin: auto -12px 0;
		padding: 12px 8px 16px;
		border-top: 1px solid var(--line);
		background: var(--surface);
		font-size: 11px;
		font-weight: 600;
		color: var(--ink-soft);
	}

	.dock .on {
		color: var(--accent-strong);
	}
</style>
