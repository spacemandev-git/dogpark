<!--
  Create a group: the address is checked with the group host as it is typed; pictures upload to the
  person's own media first (the group does not exist yet), then the group is made and opened.
-->
<script lang="ts">
  import { titled } from '#lib/social/community.svelte.ts';
  import { goto } from '$app/navigation';
  import { social } from '#lib/social/data/client.ts';
  import { rememberGroup } from '#lib/social/data/groups.svelte.ts';
  import { uploadImage } from '#lib/social/data/images.ts';
  import { messageOf } from '#lib/social/errors.ts';
  import { groupPath } from '#lib/social/paths.ts';
  import CreateGroupScreen from '#lib/social/screens/CreateGroupScreen.svelte';
  import type { CreateGroupDraft } from '#lib/social/screens/drafts.ts';

  let addressStatus = $state<'unknown' | 'checking' | 'available' | 'taken'>('unknown');
  // Learned from the first address check: the group host's handle domain.
  let handleSuffix = $state('.groups.dogpark.space');
  let saving = $state(false);
  let error = $state<string | null>(null);
  let checking = '';

  async function check(address: string) {
    checking = address;
    if (!address) return void (addressStatus = 'unknown');
    addressStatus = 'checking';
    try {
      const result = await social.groups.checkAddress(address);
      if (checking !== address) return;
      if (result.handle.startsWith(address)) handleSuffix = result.handle.slice(address.length);
      addressStatus = result.available ? 'available' : 'taken';
    } catch {
      // Unknown, not taken: creating will say if the address is in use.
      if (checking === address) addressStatus = 'unknown';
    }
  }

  async function create(draft: CreateGroupDraft) {
    saving = true;
    error = null;
    try {
      const [avatarMediaId, bannerMediaId] = await Promise.all([
        draft.avatar ? uploadImage(draft.avatar, { kind: 'profile', id: '' }) : undefined,
        draft.banner ? uploadImage(draft.banner, { kind: 'profile', id: '' }) : undefined,
      ]);
      const group = await social.groups.create({
        name: draft.name,
        address: draft.address,
        description: draft.description,
        visibility: draft.visibility,
        joinPolicy: draft.joinPolicy,
        listed: draft.listed,
        ...(avatarMediaId ? { avatarMediaId } : {}),
        ...(bannerMediaId ? { bannerMediaId } : {}),
      });
      rememberGroup(group.handle, group.did);
      await goto(groupPath(group.handle));
    } catch (err) {
      error = messageOf(err);
    } finally {
      saving = false;
    }
  }
</script>

<svelte:head><title>{titled('New group')}</title></svelte:head>
<CreateGroupScreen {handleSuffix} {addressStatus} {saving} {error} oncheckaddress={check} onsubmit={create} />
