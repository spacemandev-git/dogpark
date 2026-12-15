<!--
  The door scanner for check-in. Uses the camera (BarcodeDetector where the browser has it, jsQR
  otherwise) with a manual code entry fallback, and shows a large, unambiguous result.
-->
<script lang="ts">
  import { onDestroy } from 'svelte';
  import jsQR from 'jsqr';
  import Icon from '../icons/Icon.svelte';
  import Button from '../ui/Button.svelte';
  import TextField from '../ui/TextField.svelte';
  import Avatar from '../ui/Avatar.svelte';
  import { fullDateTime, timeOfDay } from '../format.ts';
  import type { ScanResult } from '../scan.ts';

  type CameraState = 'idle' | 'starting' | 'scanning' | 'denied' | 'unavailable';

  interface Props {
    result?: ScanResult | null;
    checking?: boolean;
    /** Forces a camera state, for previews. */
    initialCamera?: CameraState;
    oncode: (code: string) => void;
    onnext: () => void;
  }

  let { result = null, checking = false, initialCamera = 'idle', oncode, onnext }: Props = $props();
  // Only the starting state comes from the prop; the camera itself drives it afterwards.
  // svelte-ignore state_referenced_locally
  let camera = $state<CameraState>(initialCamera);
  let manual = $state('');
  let video: HTMLVideoElement | undefined = $state();
  let stream = $state.raw<MediaStream | null>(null);
  let timer: ReturnType<typeof setInterval> | null = null;
  const canvas = typeof document === 'undefined' ? null : document.createElement('canvas');

  interface Detector {
    detect(source: CanvasImageSource): Promise<{ rawValue: string }[]>;
  }
  const BarcodeDetectorCtor = (globalThis as { BarcodeDetector?: new (o: { formats: string[] }) => Detector }).BarcodeDetector;
  const detector: Detector | null = BarcodeDetectorCtor ? new BarcodeDetectorCtor({ formats: ['qr_code'] }) : null;

  async function start() {
    if (!navigator.mediaDevices?.getUserMedia) {
      camera = 'unavailable';
      return;
    }
    camera = 'starting';
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
      camera = 'scanning';
      timer = setInterval(scanFrame, 250);
    } catch (error) {
      camera = (error as DOMException)?.name === 'NotAllowedError' ? 'denied' : 'unavailable';
    }
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
  }

  async function scanFrame() {
    if (!video || result || checking || video.readyState < 2) return;
    let code: string | null = null;
    if (detector) {
      const found = await detector.detect(video).catch(() => []);
      code = found[0]?.rawValue ?? null;
    } else if (canvas) {
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;
      ctx.drawImage(video, 0, 0);
      const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
      code = jsQR(image.data, image.width, image.height, { inversionAttempts: 'dontInvert' })?.data ?? null;
    }
    if (code) oncode(code);
  }

  // The <video> is re-created each time a result is dismissed, so the stream is attached on every mount.
  function showStream(el: HTMLVideoElement) {
    if (!stream) return;
    el.srcObject = stream;
    el.play().catch(() => {});
  }

  onDestroy(stop);
</script>

<div class="scanner">
  {#if result}
    <div class={['result', result.kind]} role="status" aria-live="assertive">
      {#if result.kind === 'invalid'}
        <span class="icon-big"><Icon name="xCircle" size={48} /></span>
        <p class="headline">Not a valid ticket</p>
        <p>{result.message}</p>
      {:else}
        <Avatar name={result.name} seed={result.did} src={result.avatarUrl} size={72} />
        <p class="headline">{result.kind === 'checkedIn' ? 'Checked in' : 'Already checked in'}</p>
        <p class="who">{result.name}</p>
        {#if result.kind === 'already'}
          <p>First checked in at {timeOfDay(result.firstAt)}<span class="visually-hidden"> ({fullDateTime(result.firstAt)})</span>. Check they are the ticket holder.</p>
        {:else}
          <p>{timeOfDay(result.at)}</p>
        {/if}
      {/if}
      <Button variant="primary" icon="qr" onclick={onnext}>Scan next ticket</Button>
    </div>
  {:else}
    <div class="viewport">
      {#if camera === 'scanning'}
        <!-- svelte-ignore a11y_media_has_caption -->
        <video bind:this={video} {@attach showStream} playsinline muted aria-label="Camera view"></video>
        <span class="frame" aria-hidden="true"></span>
        <p class="status">{checking ? 'Checking ticket…' : 'Point the camera at a ticket QR code'}</p>
      {:else}
        <div class="placeholder">
          <Icon name="camera" size={40} />
          {#if camera === 'denied'}
            <p><strong>Camera access is blocked.</strong> Allow the camera for this site in your browser settings, or type the code below.</p>
            <Button onclick={start} icon="refresh">Try again</Button>
          {:else if camera === 'unavailable'}
            <p><strong>No camera available.</strong> Type the code from the ticket below instead.</p>
          {:else}
            <p>Scan tickets with this device's camera.</p>
            <Button variant="primary" icon="camera" loading={camera === 'starting'} onclick={start}>Start camera</Button>
          {/if}
        </div>
      {/if}
    </div>
    <form
      class="manual"
      onsubmit={(e) => {
        e.preventDefault();
        if (manual.trim()) oncode(manual.trim());
        manual = '';
      }}
    >
      <TextField label="Or enter the ticket code" bind:value={manual} autocomplete="off" autocapitalize="off" spellcheck={false} />
      <Button type="submit" variant="secondary" disabled={!manual.trim() || checking} loading={checking}>Check in</Button>
    </form>
  {/if}
</div>

<style>
  .scanner {
    display: flex;
    flex-direction: column;
    gap: var(--space-lg);
  }
  .viewport {
    position: relative;
    aspect-ratio: 1;
    max-height: 60vh;
    width: 100%;
    border-radius: var(--radius-xl);
    background: var(--surface-alt);
    overflow: hidden;
    display: grid;
    place-items: center;
  }
  video {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .frame {
    position: absolute;
    inset: 18%;
    border: 4px solid var(--on-primary);
    border-radius: var(--radius-lg);
    outline: 9999px solid var(--overlay);
  }
  .status {
    position: absolute;
    bottom: var(--space-lg);
    left: 50%;
    translate: -50% 0;
    padding: var(--space-xs) var(--space-md);
    border-radius: var(--radius-pill);
    background: var(--surface);
    font-weight: var(--weight-bold);
    white-space: nowrap;
  }
  .placeholder {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--space-md);
    padding: var(--space-xl);
    text-align: center;
    color: var(--ink-soft);
    max-width: 36ch;
  }
  .placeholder p {
    color: var(--ink);
  }
  .manual {
    display: flex;
    align-items: flex-end;
    gap: var(--space-sm);
    flex-wrap: wrap;
  }
  .manual > :global(.field) {
    flex: 1 1 220px;
  }
  .result {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--space-sm);
    padding: var(--space-xxl) var(--space-xl);
    border-radius: var(--radius-xl);
    text-align: center;
  }
  .result.checkedIn {
    background: var(--success-soft);
  }
  .result.already {
    background: var(--warning-soft);
  }
  .result.invalid {
    background: var(--danger-soft);
  }
  .icon-big {
    color: var(--danger);
  }
  .headline {
    font-size: var(--text-xxl);
    font-weight: 800;
  }
  .who {
    font-size: var(--text-xl);
    font-weight: var(--weight-bold);
  }
  .result :global(.btn) {
    margin-top: var(--space-md);
  }
</style>
