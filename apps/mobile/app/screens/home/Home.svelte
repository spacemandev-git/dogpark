<!--
  Home: what is new across the person's groups. On the web this is a feed with a sidebar; on a phone
  the sidebar becomes two horizontal strips at the top (chats and channels, then upcoming events)
  above the feed, and "new post" is a floating button.
-->
<script lang="ts">
  import { AccessibilityRole } from '@nativescript/core';
  import type { Source, HomeData } from '../../data/types.ts';
  import Screen from '../../ui/Screen.svelte';
  import StateView from '../../ui/StateView.svelte';
  import Section from '../../ui/Section.svelte';
  import EmptyState from '../../ui/EmptyState.svelte';
  import Button from '../../ui/Button.svelte';
  import Avatar from '../../ui/Avatar.svelte';
  import Icon from '../../ui/Icon.svelte';
  import InlineError from '../../ui/InlineError.svelte';
  import PostCard from '../../components/PostCard.svelte';
  import EventCard from '../../components/EventCard.svelte';
  import { glyph } from '../../ui/icons.ts';

  let {
    source,
    onretry,
    onpost,
    onvote,
    ongroup,
    onperson,
    onlink,
    onevent,
    onchat,
    onchannel,
    onsettings,
    onfindpeople,
    oncompose,
    oninvites,
    onfindgroups,
    onallevents,
    onallchats,
  }: {
    source: Source<HomeData>;
    onretry: () => void;
    onpost: (uri: string) => void;
    onvote: (uri: string, option: number | null) => Promise<void>;
    ongroup: (did: string) => void;
    onperson: (did: string) => void;
    onlink: (url: string) => void;
    onevent: (uri: string) => void;
    onchat: (id: string) => void;
    onchannel: (id: string) => void;
    onsettings: () => void;
    onfindpeople: () => void;
    oncompose: () => void;
    oninvites: () => void;
    onfindgroups: () => void;
    onallevents: () => void;
    onallchats: () => void;
  } = $props();
</script>

<Screen title="Dog Park" large={true} lead="none" actions={[{ icon: 'search', label: 'Find people', ontap: onfindpeople }, { icon: 'settings', label: 'Settings', ontap: onsettings }]}>
  <StateView state={$source} skeleton="feed" {onretry}>
    {#snippet ready(home: HomeData)}
      <gridLayout>
        <scrollView>
          <stackLayout paddingBottom={96}>
            {#if home.pendingInvites > 0}
              <InlineError kind="info" text={`You have ${home.pendingInvites === 1 ? 'an invite' : `${home.pendingInvites} invites`} to join a group. Tap to see.`} margin="0 16 12 16" ontap={oninvites} accessibilityRole={AccessibilityRole.Button} />
            {/if}

            {#if home.chats.length || home.channels.length}
              <Section title="Chats and channels" action="All chats" onaction={onallchats}>
                <scrollView orientation="horizontal" scrollBarIndicatorVisible={false}>
                  <stackLayout orientation="horizontal" paddingLeft={12} paddingRight={12} paddingBottom={8}>
                    {#each home.chats as c (c.id)}
                      <stackLayout width={76} marginLeft={4} marginRight={4} accessible={true} accessibilityRole={AccessibilityRole.Button} accessibilityLabel={`Chat with ${c.title}${c.unread ? `, ${c.unread} unread` : ''}`} ontap={() => onchat(c.id)}>
                        <gridLayout width={56} height={56} horizontalAlignment="center">
                          <Avatar name={c.title} id={c.id} src={c.kind === 'dm' ? (c.other?.avatarUrl ?? '') : ''} size={56} />
                          {#if c.unread}<label class="badge" text={String(c.unread)} horizontalAlignment="right" verticalAlignment="top" />{/if}
                        </gridLayout>
                        <label text={c.title} class="caption ink center" marginTop={4} />
                      </stackLayout>
                    {/each}
                    {#each home.channels as ch (ch.channel.id)}
                      <stackLayout width={76} marginLeft={4} marginRight={4} accessible={true} accessibilityRole={AccessibilityRole.Button} accessibilityLabel={`Channel ${ch.channel.name} in ${ch.group.name}${ch.unread ? `, ${ch.unread} unread` : ''}`} ontap={() => onchannel(ch.channel.id)}>
                        <gridLayout width={56} height={56} borderRadius={18} class="surface-alt" horizontalAlignment="center">
                          <Icon name="tag" class="soft" />
                          {#if ch.unread}<label class="badge" text={String(ch.unread)} horizontalAlignment="right" verticalAlignment="top" />{/if}
                        </gridLayout>
                        <label text={ch.channel.name} class="caption ink center" marginTop={4} />
                        <label text={ch.group.name} class="caption faint center" fontSize={10} />
                      </stackLayout>
                    {/each}
                  </stackLayout>
                </scrollView>
              </Section>
            {/if}

            {#if home.upcoming.length}
              <Section title="Upcoming" action="All events" onaction={onallevents} marginTop={8}>
                <scrollView orientation="horizontal" scrollBarIndicatorVisible={false}>
                  <stackLayout orientation="horizontal" paddingLeft={16} paddingRight={8} paddingBottom={8}>
                    {#each home.upcoming as e (e.event.uri)}
                      <EventCard item={e} compact={true} marginRight={8} onopen={() => onevent(e.event.uri)} />
                    {/each}
                  </stackLayout>
                </scrollView>
              </Section>
            {/if}

            <Section title="From your groups" marginTop={8}>
              {#if home.posts.length === 0}
                <EmptyState icon="pets" title="Nothing here yet" body="When people post in your groups, it shows up here. Find a group near you to get started.">
                  <Button text="Find groups" ontap={onfindgroups} />
                </EmptyState>
              {:else}
                {#each home.posts as item (item.post.uri)}
                  <PostCard {item} onvote={(option: number | null) => onvote(item.post.uri, option)} onopen={() => onpost(item.post.uri)} ongroup={() => ongroup(item.group.did)} {onperson} {onlink} />
                {/each}
                {#if home.postPager.hasMore}
                  <Button text="Show older posts" variant="quiet" size="sm" horizontalAlignment="center" marginBottom={16} busy={home.postPager.loadingMore} disabled={home.postPager.loadingMore} ontap={home.postPager.more} />
                {/if}
              {/if}
            </Section>
          </stackLayout>
        </scrollView>
        <button class="fab" text={glyph('edit')} horizontalAlignment="right" verticalAlignment="bottom" margin={16} accessibilityLabel="New post" accessibilityRole={AccessibilityRole.Button} ontap={oncompose} />
      </gridLayout>
    {/snippet}
  </StateView>
</Screen>
