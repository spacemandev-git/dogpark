<!-- Shown while a group page finds its group: the header's shape, so the page does not jump. -->
<script lang="ts">
  import Skeleton from '#lib/social/ui/Skeleton.svelte';
</script>

<div class="stack" aria-busy="true" aria-label="Loading group">
  <Skeleton height="140px" radius="var(--radius-lg)" />
  <Skeleton width="45%" height="28px" />
  <Skeleton lines={2} />
</div>
