<!--
  Chat details: members, add or remove people (each change starts a new key epoch, so removed people
  cannot read what follows and new people cannot read what came before), mute, rename, and for a
  DM the safety number.
-->
<script lang="ts">
  import { LIMITS } from '@dogpark/shared';
  import type { ChatData, Source } from '../../data/types.ts';
  import Screen from '../../ui/Screen.svelte';
  import StateView from '../../ui/StateView.svelte';
  import Section from '../../ui/Section.svelte';
  import ListRow from '../../ui/ListRow.svelte';
  import { plural } from '../../lib/format.ts';
  import IconButton from '../../ui/IconButton.svelte';
  import SwitchRow from '../../ui/SwitchRow.svelte';
  import Field from '../../ui/Field.svelte';
  import Button from '../../ui/Button.svelte';
  import Avatar from '../../ui/Avatar.svelte';
  import { confirm } from '../../ui/dialogs.ts';
  import { toast, toastError } from '../../ui/toast.ts';

  let { source, onretry, onsafety, onsafetywith, onadd, onremove, onleave, onmute, onrename, onperson }: {
    source: Source<ChatData>;
    onretry: () => void;
    onsafety: () => void;
    onadd: () => void;
    onremove: (did: string) => Promise<void>;
    onleave: () => Promise<void>;
    onmute: (muted: boolean) => Promise<void>;
    onrename: (title: string) => Promise<void>;
    onperson: (did: string) => void;
    /** The safety number with one member, for group chats. */
    onsafetywith: (did: string) => void;
  } = $props();

  let title = $state<string | null>(null);
  let removed = $state<string[]>([]);

  async function remove(did: string, name: string, isMe: boolean) {
    const ok = await confirm(isMe ? 'Leave this chat?' : `Remove ${name}?`, isMe ? 'You will not see new messages. Someone in the chat can add you back.' : 'They will not be able to read new messages.', isMe ? 'Leave' : 'Remove');
    if (!ok) return;
    try {
      if (isMe) await onleave();
      else {
        await onremove(did);
        removed = [...removed, did];
      }
    } catch (e) {
      toastError(e);
    }
  }
</script>

<Screen title="Chat details">
  <StateView state={$source} skeleton="list" {onretry}>
    {#snippet ready(d: ChatData)}
      {@const shown = d.chat.members.filter((m) => !removed.includes(m.did))}
      <scrollView>
        <stackLayout paddingBottom={32}>
          {#if d.chat.kind === 'group'}
            <Section title="Name">
              <stackLayout padding="0 16">
                <Field label="Chat name" value={title ?? (d.chat.titleStatus === 'ok' ? d.chat.title : '')} onchange={(v) => (title = v)} maxLength={LIMITS.chatTitleMax} help="Encrypted, like the messages." />
                {#if title !== null && title.trim() !== d.chat.title}
                  <Button text="Save name" variant="soft" size="sm" marginTop={8} horizontalAlignment="left" ontap={() => onrename(title!.trim()).then(() => toast('Renamed')).catch(toastError)} />
                {/if}
              </stackLayout>
            </Section>
          {/if}
          <SwitchRow label="Mute notifications" checked={d.chat.muted} onchange={(v) => onmute(v).catch(toastError)} margin="8 16" />
          {#if d.chat.kind === 'dm' && d.chat.other?.e2eePublicKey}
            <ListRow title="Verify safety number" subtitle="Compare with the other person to make sure no one is in the middle" icon="verified" chevron={true} ontap={onsafety} />
          {/if}
          <Section title={plural(shown.length, 'person', 'people')} action={d.chat.kind === 'group' && d.chat.canManage ? 'Add' : ''} onaction={onadd} marginTop={8}>
            {#each shown as m (m.did)}
              {@const name = m.person.displayName || m.person.handle}
              {@const changed = d.chat.changedKeys.some((p) => p.did === m.did)}
              <gridLayout rows="auto" columns="auto, *, auto, auto" class="row" ontap={() => onperson(m.did)}>
                <Avatar col={0} {name} id={m.did} src={m.person.avatarUrl} />
                <stackLayout col={1} marginLeft={12} verticalAlignment="middle">
                  <label text={m.isMe ? `${name} (you)` : name} class="ink w-bold" />
                  <label text={changed ? 'Encryption key changed' : m.role === 'owner' ? 'Chat owner' : m.role === 'admin' ? 'Chat admin' : `@${m.person.handle}`} class={changed ? 'caption danger' : 'caption soft'} />
                </stackLayout>
                {#if d.chat.kind === 'group' && !m.isMe && m.person.e2eePublicKey}
                  <IconButton col={2} name="verified" label={`Safety number with ${name}`} ontap={() => onsafetywith(m.did)} />
                {/if}
                {#if d.chat.kind === 'group' && (m.isMe || (d.chat.canManage && m.role !== 'owner'))}
                  <Button col={3} text={m.isMe ? 'Leave' : 'Remove'} size="sm" variant="quiet" ontap={() => remove(m.did, name, m.isMe)} />
                {/if}
              </gridLayout>
            {/each}
          </Section>
          <label text="Adding or removing someone changes the chat key. New people cannot read earlier messages, and people who leave cannot read later ones." class="caption faint" textWrap={true} margin="16" />
        </stackLayout>
      </scrollView>
    {/snippet}
  </StateView>
</Screen>
