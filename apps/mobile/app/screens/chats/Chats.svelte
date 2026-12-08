<!--
  Chats tab: end-to-end encrypted direct and group chats. Until encryption is set up on this phone
  (or unlocked with the recovery passphrase) the list cannot be read, and says so.
-->
<script lang="ts">
  import { AccessibilityRole } from '@nativescript/core';
  import type { ChatsData, Source } from '../../data/types.ts';
  import Screen from '../../ui/Screen.svelte';
  import StateView from '../../ui/StateView.svelte';
  import EmptyState from '../../ui/EmptyState.svelte';
  import Button from '../../ui/Button.svelte';
  import Avatar from '../../ui/Avatar.svelte';
  import Icon from '../../ui/Icon.svelte';
  import { ago } from '../../lib/format.ts';

  let { source, onretry, onchat, onnew, onsetup, onunlock }: {
    source: Source<ChatsData>;
    onretry: () => void;
    onchat: (id: string) => void;
    onnew: () => void;
    onsetup: () => void;
    onunlock: () => void;
  } = $props();

  const ready = $derived($source.status === 'ready' && $source.value.e2ee.status === 'ready');
</script>

<Screen title="Chats" large={true} lead="none" actions={ready ? [{ icon: 'add', label: 'New chat', ontap: onnew }] : []}>
  <StateView state={$source} skeleton="list" {onretry}>
    {#snippet ready(d: ChatsData)}
      {#if d.e2ee.status === 'needsSetup'}
        <EmptyState icon="lock" title="Private chats, end to end" body="Chats are encrypted on your phone before they are sent, so only the people in them can read them. Not even Dog Park can. Set a recovery passphrase to start.">
          <Button text="Set up encrypted chat" ontap={onsetup} />
        </EmptyState>
      {:else if d.e2ee.status === 'locked'}
        <EmptyState icon="key" title="Your chats are locked on this phone"
          body={d.e2ee.hasBackup ? 'Your chat key is backed up with your recovery passphrase. Enter it to read and send messages here.' : 'This phone does not have your chat key, and there is no passphrase backup to restore it from. You can start over with a new key; earlier chats stay unreadable.'}>
          <Button text={d.e2ee.hasBackup ? 'Unlock with passphrase' : 'Start over with a new key'} ontap={onunlock} />
        </EmptyState>
      {:else if d.chats.length === 0}
        <EmptyState icon="chat" title="No chats yet" body="Start a private conversation with someone from your groups.">
          <Button text="New chat" ontap={onnew} />
        </EmptyState>
      {:else}
        <scrollView>
          <stackLayout paddingBottom={24}>
            {#each d.chats as c (c.id)}
              <gridLayout rows="auto" columns="auto, *, auto" class="row" ontap={() => onchat(c.id)} accessible={true} accessibilityRole={AccessibilityRole.Button}
                accessibilityLabel={`${c.title}${c.unread ? `, ${c.unread} unread` : ''}${c.muted ? ', muted' : ''}. ${c.lastMessage?.preview ?? ''}`}>
                <Avatar col={0} name={c.title} id={c.id} src={c.kind === 'dm' ? (c.other?.avatarUrl ?? '') : ''} size={48} />
                <stackLayout col={1} marginLeft={12} verticalAlignment="middle">
                  <label text={c.title} class="ink {c.unread ? 'w-bold' : ''}" maxLines={1} />
                  <label text={c.lastMessage ? `${c.lastMessage.isMine ? 'You: ' : c.kind === 'group' ? `${c.lastMessage.sender.displayName || c.lastMessage.sender.handle}: ` : ''}${c.lastMessage.preview}` : 'No messages yet'} class="caption {c.unread ? 'ink' : 'soft'}" maxLines={1} />
                </stackLayout>
                <stackLayout col={2} verticalAlignment="middle" horizontalAlignment="right">
                  <label text={c.lastMessageAt ? ago(c.lastMessageAt) : ''} class="caption faint" horizontalAlignment="right" />
                  <stackLayout orientation="horizontal" horizontalAlignment="right" marginTop={2}>
                    {#if c.muted}<Icon name="notifications" size={14} class="faint" label="Muted" />{/if}
                    {#if c.unread}<label text={String(c.unread)} class="badge" marginLeft={4} />{/if}
                  </stackLayout>
                </stackLayout>
              </gridLayout>
            {/each}
            <gridLayout rows="auto" columns="auto, *" margin="16" opacity={0.8}>
              <Icon col={0} name="lock" size={16} class="faint" />
              <label col={1} text="Chats are end-to-end encrypted." class="caption faint" marginLeft={6} />
            </gridLayout>
          </stackLayout>
        </scrollView>
      {/if}
    {/snippet}
  </StateView>
</Screen>
