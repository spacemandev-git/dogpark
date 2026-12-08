<!-- Join requests waiting for an admin: who is asking, their message, approve or decline. -->
<script lang="ts">
  import type { GroupAdminData, Source } from '../../data/types.ts';
  import Screen from '../../ui/Screen.svelte';
  import StateView from '../../ui/StateView.svelte';
  import Button from '../../ui/Button.svelte';
  import EmptyState from '../../ui/EmptyState.svelte';
  import InlineError from '../../ui/InlineError.svelte';
  import PersonLine from '../../components/PersonLine.svelte';
  import { toastError } from '../../ui/toast.ts';
  import { agoPhrase } from '../../lib/format.ts';

  let {
    source,
    onretry,
    ondecide,
    onperson,
  }: {
    source: Source<GroupAdminData>;
    onretry: () => void;
    ondecide: (memberDid: string, approve: boolean) => Promise<void>;
    onperson: (did: string) => void;
  } = $props();

  let decided = $state<Record<string, boolean>>({});
  let busy = $state('');

  async function decide(did: string, approve: boolean) {
    busy = did;
    try {
      await ondecide(did, approve);
      decided = { ...decided, [did]: approve };
    } catch (e) {
      toastError(e);
    } finally {
      busy = '';
    }
  }
</script>

<Screen title="Join requests">
  <StateView state={$source} skeleton="list" {onretry}>
    {#snippet ready(d: GroupAdminData)}
      {#if d.joinRequests.length === 0}
        <EmptyState icon="howToReg" title="No requests waiting" body="When someone asks to join, they show up here and admins get a notification." />
      {:else}
        <scrollView>
          <stackLayout paddingBottom={24}>
            {#each d.joinRequests as r (r.request.id)}
              <stackLayout class="card" margin="0 16 8 16">
                <PersonLine user={r.user} meta={`@${r.user.handle} · asked ${agoPhrase(r.request.createdAt)}`} {onperson} />
                {#if r.request.message}<label text={r.request.message} class="ink" textWrap={true} marginTop={8} />{/if}
                {#if r.user.did in decided}
                  <InlineError kind={decided[r.user.did] ? 'ok' : 'info'} text={decided[r.user.did] ? `${r.user.displayName} is now a member.` : 'Request declined.'} marginTop={8} />
                {:else}
                  <gridLayout rows="auto" columns="*, 8, *" marginTop={12}>
                    <Button col={0} text="Decline" variant="quiet" disabled={busy === r.user.did} ontap={() => decide(r.user.did, false)} />
                    <Button col={2} text="Approve" busy={busy === r.user.did} ontap={() => decide(r.user.did, true)} />
                  </gridLayout>
                {/if}
              </stackLayout>
            {/each}
          </stackLayout>
        </scrollView>
      {/if}
    {/snippet}
  </StateView>
</Screen>
