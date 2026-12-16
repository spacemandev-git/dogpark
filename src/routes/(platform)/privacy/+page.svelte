<!--
  The privacy notice. It states what the code does, so a change to what is stored, for how long, or
  who it is sent to belongs here in the same commit.
-->
<script lang="ts">
	import LegalPage from '#lib/platform/LegalPage.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const op = $derived(data.operator);
</script>

<svelte:head>
	<title>Privacy notice · Dog Park</title>
	<meta name="description" content="What Dog Park keeps about you, why, who sees it, and how to delete it." />
</svelte:head>

{#snippet mail()}<a href="mailto:{op.support}">{op.support}</a>{/snippet}

<LegalPage title="Privacy notice" version={op.terms}>
	{#snippet short()}
		<ul>
			<li>No ads, no tracking, and we do not sell anything about you.</li>
			<li>Private chats are end-to-end encrypted. We cannot read them.</li>
			<li>A community’s admins never see your email address.</li>
			<li>What you post in public is public, and other servers can copy it.</li>
			<li>You can delete what we keep about you from your account page.</li>
		</ul>
	{/snippet}

	<p>
		Dog Park is provided by <a href={op.url}>{op.name}</a>, an Illinois nonprofit. This notice covers dogpark.space, the
		community apps we host, and the account server and group server behind them. It does not cover servers that other
		people run with the same software, or accounts you have elsewhere, such as Bluesky.
	</p>

	<h2>What we keep</h2>
	<ul>
		<li>
			<strong>Your account:</strong> your handle, its permanent ID, the server it lives on, your email address and whether
			it is confirmed, and the name, bio and picture you choose. If your account is on our account server, that server
			keeps your password, scrambled so that nobody can read it back. We also keep the date you accepted our terms.
		</li>
		<li>
			<strong>Where you are signed in:</strong> which community’s app, what kind of browser, and when it was last used.
			This ends when you sign out, or 30 days after you last used it.
		</li>
		<li>
			<strong>What you do in communities:</strong> your groups and roles, posts, comments, votes, reactions, photos, videos
			and files, messages in channels, RSVPs, tickets, and when you were checked in at an event.
		</li>
		<li>
			<strong>Private chats:</strong> the encrypted messages and files, who is in each chat, and when and how much was sent.
			We cannot see what any of it says. Your key backup is locked with your passphrase, which we never receive.
		</li>
		<li>
			<strong>Your location, only if you share it:</strong> some groups are open only to people in an area and ask your
			browser where you are. We keep the last place only, rounded to about 100 meters.
		</li>
		<li>
			<strong>Groups from other servers:</strong> the groups of other servers running this software that you add to an app
			here, with their names and pictures, and which version of each server’s terms you agreed to. What is in those groups
			stays on their server; we pass your requests to it and do not keep the answers.
		</li>
		<li>
			<strong>Notifications:</strong> what you want to hear about, and the address your browser gives us to send them to.
		</li>
		<li>
			<strong>Connections:</strong> your IP address, used to stop abuse and to check that a person is signing up. It can
			appear in server logs for a short time. On the sign-up page we also use it to look up which country you are in, in a
			list on our own server (<a href="https://db-ip.com">IP Geolocation by DB-IP</a>).
		</li>
		<li>
			<strong>A request for an account:</strong> because of spam, people signing up from outside the United States ask first.
			We keep the name you give, your country, what you write and the community you came from until 30 days after the answer,
			or after you ask if nobody answers. We delete your email address as soon as someone answers.
		</li>
	</ul>

	<h2>Why we keep it</h2>
	<p>
		To run Dog Park: to sign you in, show your communities to you and you to them, send the notifications you asked for,
		keep people safe and fix what breaks. We count things like members, posts and storage for each community, to know what
		it costs us. We do not build a profile of you.
	</p>

	<h2>Who can see it</h2>
	<ul>
		<li>
			<strong>Everyone:</strong> your handle, name, bio and picture, and what you post in groups that are open to everyone.
		</li>
		<li>
			<strong>Members of a group:</strong> what you post in it, and that you are in it.
		</li>
		<li>
			<strong>Admins of a community or group:</strong> its members, and the RSVPs, tickets and check-ins of its events. They
			do not see your email address, your location or your chats. If you ask for an account from outside the United States,
			the people who answer see your name, your country, what you wrote and which community you came from. Those are our site
			admins and, where we have allowed it, the admins of that community.
		</li>
		<li>
			<strong>The people at {op.name} who run the servers:</strong> they can reach what is not end-to-end encrypted,
			including posts in private groups. They look only when they need to: to fix a problem, to act on a report, or when
			the law requires it.
		</li>
		<li>
			<strong>Authorities,</strong> when the law requires it. We tell you first, unless we are not allowed to or someone is in
			danger.
		</li>
	</ul>

	<h2>An open network</h2>
	<p>
		Dog Park is part of atproto, the network Bluesky is also on. That is why your account works in other apps. It also
		means that public records are passed on: the ID and handle of an account made here are listed in a public directory
		(plc.directory), and what an account makes public is sent to the network’s relay, where any service can copy it. If
		you join a group that lives on another server, that server sees you as a member and receives what you post there.
	</p>
	<p>
		When you use a group of another server running this software, your account server vouches for you to that server, and
		we send it your ID, your name, the address of your picture and which of our apps you use, never your email address or
		your IP address. That server then keeps what you do in its groups under its own terms, which we show you before you
		first use it.
	</p>
	<p>
		The other way around, someone whose account is used through another server’s app can use groups here. Of them we keep
		their ID, handle, the name their app gave us, which app and account server they came from, which version of these
		terms they agreed to and when they were last here, beside what they post and join, as for anyone. Their picture is
		shown only through our own server, and we remove it a week after their last visit if they are in no group here and have
		posted nothing. A site admin can block them, or everyone from one account server.
	</p>

	<h2>Companies that help us</h2>
	<ul>
		<li><strong>Fly.io</strong> runs our servers and databases, in the United States.</li>
		<li><strong>Tigris</strong> stores photos, videos and files.</li>
		<li><strong>Cloudflare</strong> checks on the sign-up page that you are a person (Turnstile).</li>
		<li><strong>Resend</strong> delivers our emails, such as the code that confirms your address.</li>
		<li>
			<strong>Your browser’s maker</strong> (Apple, Google, Mozilla or Microsoft) delivers notifications, if you turn them
			on.
		</li>
	</ul>
	<p>They get what they need for that job and nothing else. We also keep encrypted backups with a separate storage company.</p>
	<p>
		Posts can hold videos and music from YouTube, Vimeo, Spotify, SoundCloud and Loom. Those sites learn nothing about
		you until you press play.
	</p>

	<h2>Cookies</h2>
	<p>
		We use cookies only to sign you in and keep you signed in. Your browser also stores your settings, your chat keys and a
		copy of the app so that it opens without a connection. There are no advertising or analytics cookies.
	</p>

	<h2>How long we keep it, and deleting it</h2>
	<p>
		We keep your information while you use Dog Park. You can edit or delete what you posted at any time. The button on
		<a href="/account">your account page</a> deletes what Dog Park keeps about you: your name, bio, picture, email address,
		sessions, notifications, location, chat key backup and the groups you added from other servers. If you started a
		community and took its address in the last 30 days, we keep your ID beside that address until the 30 days are over, so
		that deleting an account is no way to take many addresses.
	</p>
	<p>
		Your account stays, and so do your memberships and what you posted, which the groups you were in still show to their
		members. To take those down, delete your posts and leave the groups first. If your account is on our account server and
		you want it deleted too, write to {@render mail()}. Backups that still hold deleted things are gone within 90 days.
	</p>

	<h2>Your choices</h2>
	<p>
		You can ask what we keep about you, ask us to correct or delete it, or ask for a copy. Write to {@render mail()} from the
		address on your account. Depending on where you live, the law may give you more rights, and we respect those too.
	</p>

	<h2>Children</h2>
	<p>
		Dog Park is for adults. You must be 18 to have an account, and we do not knowingly keep information about anyone
		younger. If you think someone under 18 has an account, write to us and we will delete it.
	</p>

	<h2>Safety</h2>
	<p>
		Connections are encrypted, chats are end-to-end encrypted, and few people can reach the servers. No system is perfect.
		If something happens that puts your information at risk, we will tell you.
	</p>

	<h2>Changes</h2>
	<p>When we change this notice in a way that matters to you, we change the date at the top and tell you when you next sign in.</p>

	<h2>Contact</h2>
	<p>{op.name}, {@render mail()}</p>
</LegalPage>
