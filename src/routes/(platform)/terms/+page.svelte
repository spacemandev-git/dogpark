<!--
  The terms of service. A change to what they mean needs a new date in `#lib/platform/operator.ts`,
  which asks everyone to accept them again at their next sign-in.
-->
<script lang="ts">
	import LegalPage from '#lib/platform/LegalPage.svelte';
	import { SOURCE_URL } from '#lib/platform/operator.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const op = $derived(data.operator);
</script>

<svelte:head>
	<title>Terms of service · Dog Park</title>
	<meta name="description" content="The agreement between you and {op.name} when you use Dog Park." />
</svelte:head>

{#snippet mail()}<a href="mailto:{op.support}">{op.support}</a>{/snippet}

<LegalPage title="Terms of service" version={op.terms}>
	{#snippet short()}
		<ul>
			<li>Dog Park is free. {op.name}, a nonprofit, provides it.</li>
			<li>What you post stays yours. We only get the permission we need to store it and show it.</li>
			<li>You must be 13 or older.</li>
			<li>Be decent to people, and do not break the law here.</li>
			<li>Members run the communities, groups and events. We do not.</li>
			<li>What you post in public can be copied by others, and we cannot take those copies back.</li>
		</ul>
	{/snippet}

	<h2>1. Who this agreement is with</h2>
	<p>
		Dog Park is provided by <a href={op.url}>{op.name}</a>, an Illinois nonprofit that is tax-exempt under section
		<span class="nowrap">501(c)(3)</span> of the Internal Revenue Code. In these terms, “we” and “us” mean {op.name}, and “Dog Park” means
		dogpark.space, the community apps we host, including the ones on a community’s own domain, and the account server
		and group server behind them.
	</p>
	<p>
		These terms are an agreement between you and {op.name}. You accept them by checking the box when you create an
		account or first sign in. If you do not agree, do not use Dog Park. If you start a community for a club or an
		organization, you also accept these terms for it, and you confirm that you may.
	</p>
	<p>
		Other people can run this software on their own servers. Those servers are not ours, and these terms do not cover
		them.
	</p>

	<h2>2. Who can use Dog Park</h2>
	<p>
		You must be at least 13. If you are under 18, you need a parent’s or guardian’s permission, and they must agree to
		these terms for you. You cannot use Dog Park if we removed you for breaking these terms, unless we have told you
		that you may come back.
	</p>

	<h2>3. Your account</h2>
	<ul>
		<li>
			Keep your password to yourself. You are responsible for what is done with your account. If you think someone else
			has got into it, change the password and write to us.
		</li>
		<li>
			Your encrypted chats are locked with a passphrase only you know. We cannot reset it. If you lose it, and you have
			no device that can still open your chats, your old messages cannot be read again by you or by us.
		</li>
		<li>
			You can sign in with an account from another server, such as Bluesky. That server’s own terms also apply to that
			account, and we cannot reset its password or restore it.
		</li>
		<li>Do not use a name that makes people think you are someone else.</li>
	</ul>

	<h2>4. What you post</h2>
	<p>
		What you post is yours. You give us permission to store it, copy it, resize or convert it, send it and show it,
		anywhere in the world and without payment, for one purpose: to run Dog Park. That includes showing it to the people
		you shared it with, sending it to the servers that host the groups you post in, and keeping backups. We do not sell
		it, and we do not use it for advertising.
	</p>
	<p>
		This permission ends when you delete what you posted. Backups made before that expire on their own schedule, and
		other people may have kept copies.
	</p>
	<p>You must have the right to post what you post: you made it, or the person who made it lets you.</p>
	<p>
		Dog Park is part of an open network called atproto. Anyone can read what you post in public, such as your profile
		and posts in groups that are open to everyone, and other servers can copy it. Deleting it here asks those servers to
		delete it too. We cannot make them.
	</p>

	<h2>5. What is not allowed</h2>
	<p>Do not use Dog Park to:</p>
	<ul>
		<li>break the law, or help someone else break it;</li>
		<li>threaten, harass or stalk anyone, or call for violence;</li>
		<li>attack people for who they are, including their race, religion, disability, sex, gender, orientation or origin;</li>
		<li>share sexual content involving anyone under 18, in any form. We report it to the authorities;</li>
		<li>share intimate pictures of someone, or their private details, without their consent;</li>
		<li>pretend to be another person, community or organization;</li>
		<li>send spam, run scams or spread malware;</li>
		<li>sell or trade things that are illegal to sell;</li>
		<li>post work you have no right to post;</li>
		<li>
			break into Dog Park, overload it, collect people’s information in bulk, or get around a block, a limit or a
			removal.
		</li>
	</ul>

	<h2>6. Communities and groups</h2>
	<p>
		Each community and group is run by its own admins and moderators. They are members, not our staff, and they do not
		speak for us. They decide who joins, they set their own rules on top of these, and they can remove posts, remove
		people and delete the groups they run. If you disagree with one of their decisions, talk to them first.
	</p>
	<p>If you run a community or a group, you also agree to:</p>
	<ul>
		<li>look after it, and act when someone reports a thing that breaks these terms;</li>
		<li>use what you learn about members, such as who they are and where they go, only to run it;</li>
		<li>not take a name or an address to keep it from others, or to pass as someone else.</li>
	</ul>
	<p>
		A community’s address, like yourclub.dogpark.space, is yours to use while your community is here. You do not own it,
		and nobody can use it again after you delete the community.
	</p>

	<h2>7. Events and meeting people</h2>
	<p>
		Members organize the events on Dog Park. Unless an event says that {op.name} runs it, we have no part in it. We do
		not check organizers, places or the people who come, and you go at your own risk. Dog Park does not take payments, so
		anything you pay an organizer is between you and them. Use good sense when you meet someone you only know from the
		internet.
	</p>

	<h2>8. Private chats</h2>
	<p>
		Private chats are end-to-end encrypted. We cannot read them, search them or recover them. These terms still apply
		to what you send. If someone in a chat shows us what was sent there, we can act on it. Channels and posts inside
		groups are not end-to-end encrypted, so that moderators can do their work.
	</p>

	<h2>9. When we step in</h2>
	<p>
		We can remove content, limit or suspend an account, or close a community when it breaks these terms, puts people in
		danger, or when the law requires it. When we can, we tell you what we did and why. If you think we got it wrong,
		write to {@render mail()} and a person will look at it again.
	</p>

	<h2>10. Copyright notices</h2>
	<p>If someone posted your work without permission, write to {@render mail()} with:</p>
	<ul>
		<li>what the work is, and a link to each copy you want removed;</li>
		<li>your name, address, phone number and email;</li>
		<li>a statement that you believe in good faith that the use is not allowed by you, your agent or the law;</li>
		<li>
			a statement, under penalty of perjury, that what you wrote is accurate and that you own the rights or may act for
			the person who does;
		</li>
		<li>your signature. A typed name is enough.</li>
	</ul>
	<p>
		We pass the notice on to the person who posted it, and they can send us a counter-notice. We close the accounts of
		people who do this again and again.
	</p>

	<h2>11. A free service</h2>
	<p>
		Dog Park costs you nothing. There are limits, such as how much a community can store, and we may change them. A lower
		limit does not delete what is already there. We may also add, change or remove features. If we ever have to close
		Dog Park, we aim to tell you at least 30 days before, so that you can take your things with you.
	</p>

	<h2>12. Open source</h2>
	<p>
		The software behind Dog Park is open source under the MIT license. You can read it, change it and run it yourself:
		<a href={SOURCE_URL}>see the code</a>. That license covers the code. It does not cover the names and logos of Dog
		Park and {op.name}, or anything people post here.
	</p>

	<h2>13. Leaving</h2>
	<p>
		You can stop at any time. <a href="/account">Your account page</a> has a button that deletes what Dog Park keeps
		about you, and the <a href="/privacy">privacy notice</a> says what that covers. To delete the account itself, if it is
		on our account server, write to {@render mail()}. Sections 4, 14, 15, 16 and 17 still apply after you leave, to what
		happened before.
	</p>

	<h2>14. No warranties</h2>
	<p>
		We provide Dog Park as it is and as it is available, without warranties of any kind, express or implied. That
		includes the implied warranties of merchantability, fitness for a particular purpose, title and non-infringement. We
		do not promise that it will always work, that it has no mistakes, or that nothing will ever be lost. Keep your own
		copy of anything you cannot afford to lose.
	</p>

	<h2>15. Limits on what we owe</h2>
	<p>
		As far as the law allows, {op.name} and its directors, officers, staff, volunteers and contributors are not liable
		for indirect, incidental, special, consequential or punitive damages, for lost data, profits or goodwill, or for
		what members do, on Dog Park or at an event. If we are liable to you for anything else about Dog Park, the most we
		owe you in total is $100. Some places do not allow limits like these. There, they apply only as far as the law
		lets them.
	</p>

	<h2>16. If your actions cost us</h2>
	<p>
		If someone makes a legal claim against {op.name} because of something you posted, or because you broke these terms or
		the law, you agree to cover the reasonable costs of that claim, as far as the law allows.
	</p>

	<h2>17. Disagreements</h2>
	<p>
		If something is wrong, write to {@render mail()} first and give us 30 days to put it right. If that does not work,
		Illinois law applies, without its rules on choosing another place’s law, and the case goes to the state or federal
		courts in Cook County, Illinois. If the law where you live gives you rights that an agreement cannot take away, you
		keep them.
	</p>

	<h2>18. Changes to these terms</h2>
	<p>
		When we change what these terms mean, we change the date at the top and ask you to accept them again the next time
		you sign in. We may fix mistakes and make sentences clearer without asking.
	</p>

	<h2>19. The rest</h2>
	<p>
		These terms are the whole agreement between you and us about Dog Park. If a court finds that one part does not hold,
		the rest still does. If we do not act on something at once, we can still act on it later. You cannot pass this
		agreement to someone else. We can pass it to another organization that takes over Dog Park, and we will tell you if
		we do.
	</p>

	<h2>20. Contact</h2>
	<p>{op.name}, {@render mail()}</p>
</LegalPage>
