<!--
  The camera QR scanner for check-in. Asks for camera permission first and explains what to do when
  it is refused. Reports each distinct code once; the parent pauses scanning while it shows a result.
-->
<script lang="ts">
  import { onMount } from 'svelte';
  import { cameraPermission, openAppSettings, requestCameraPermission, type CameraPermission } from '../lib/native/camera-permission.ts';
  import { firstQrValue, registerScanner } from '../lib/native/scanner.ts';
  import Button from '../ui/Button.svelte';
  import EmptyState from '../ui/EmptyState.svelte';

  registerScanner();

  let { paused = false, oncode, ...rest }: { paused?: boolean; oncode: (code: string) => void; [key: string]: unknown } = $props();
  let permission = $state<CameraPermission>(cameraPermission());
  let last = '';
  let lastAt = 0;

  onMount(async () => {
    if (permission === 'undetermined') permission = await requestCameraPermission();
  });

  function detected(e: { data: unknown }) {
    if (paused) return;
    const code = firstQrValue(e.data);
    if (!code) return;
    const now = Date.now();
    // The camera reports the same code many times a second; let it through again after a pause.
    if (code === last && now - lastAt < 4000) return;
    last = code;
    lastAt = now;
    oncode(code);
  }
</script>

<gridLayout {...rest} class="surface-alt" borderRadius={20}>
  {#if permission === 'granted'}
    <mlkitView detectionType="barcode" barcodeFormats={['qr_code']} cameraPosition="rear" pause={paused} ondetection={detected} accessibilityLabel="Camera viewfinder. Point it at a ticket's QR code." />
    <stackLayout width={220} height={220} borderWidth={3} borderColor="white" borderRadius={24} isPassThroughParentEnabled={true} accessibilityHidden={true} />
  {:else}
    <EmptyState icon="camera" title={permission === 'denied' ? 'Camera access is off' : 'Scan tickets with the camera'}
      body={permission === 'denied' ? 'Turn on camera access for Dog Park in Settings, or type the ticket code instead with the pencil at the top.' : 'Dog Park uses the camera only to read tickets at the door. You can also type a code with the pencil at the top.'}>
      {#if permission === 'denied'}
        <Button text="Open Settings" variant="soft" ontap={openAppSettings} />
      {:else}
        <Button text="Allow camera" variant="soft" ontap={async () => (permission = await requestCameraPermission())} />
      {/if}
    </EmptyState>
  {/if}
</gridLayout>
