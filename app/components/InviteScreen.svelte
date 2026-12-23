<script lang="ts">
  import type { Snapshot } from '../client.ts';
  import type { Game } from '../game.svelte.ts';
  import { inviteLink, savedGame } from '../storage.ts';
  import { me, splitName } from '../wording.ts';
  import Arm from './Arm.svelte';
  import Button from './Button.svelte';
  
  let { game, snapshot }: { game: Game; snapshot: Snapshot } = $props();

  const link = inviteLink(savedGame.get()!);
  const [name, number] = $derived(splitName(me(snapshot)));
  let input: HTMLInputElement;
  let copied = $state(false);
  let timer: number | undefined;

  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
    } catch {
      input.focus();
      input.select();
      return;
    }
    copied = true;
    clearTimeout(timer);
    timer = window.setTimeout(() => (copied = false), 2000);
  }

  // Rejects when the person closes the share sheet, which is fine.
  const share = () => navigator.share({ url: link }).catch(() => {});
</script>

<div class="layout">
  <section class="me" aria-label="You">
    <Arm side="me" />
    <div>
      <p class="name"><strong>{name}</strong><span class="number">{number}</span></p>
      <Button kind="link" disabled={game.busy} onclick={() => game.changeName()}>Change name</Button>
    </div>
  </section>

  <div class="card content">
    <div>
      <h1 tabindex="-1" data-focus>Send this link to a friend</h1>
      <p class="intro">The game starts as soon as they join.</p>
    </div>
    <div class="link">
      <input
        class="field" type="text" readonly aria-label="Invite link" value={link}
        bind:this={input} onfocus={() => input.select()}
      />
      <Button onclick={copy}><span aria-live="polite">{copied ? 'Copied' : 'Copy link'}</span></Button>
      {#if 'share' in navigator}
        <Button kind="second" onclick={share}>Share</Button>
      {/if}
    </div>
    <p class="intro small">
      Anyone with the link can take the open spot. You can switch apps to send it, and we'll keep your game.
    </p>
  </div>

  <div class="seat" aria-hidden="true">
    <div class="empty"></div>
    <p class="name"><strong>Your friend</strong></p>
  </div>
</div>

<style>
  .layout {
    --u: 7px;
    display: grid;
    grid-template: 'me seat' 'card card' / 1fr 1fr;
    gap: 24px 12px;
    width: min(100%, 520px);
  }
  .me {
    grid-area: me;
  }
  .seat {
    grid-area: seat;
    text-align: right;
  }
  .me, .seat {
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-width: 0;
  }
  .seat {
    align-items: flex-end;
  }
  .me {
    align-items: flex-start;
  }
  .me :global(.link) {
    margin-left: -12px;
  }
  .empty {
    width: calc(var(--u) * 13);
    height: calc(var(--u) * 14);
    border: 3px dashed var(--orange);
    border-radius: 8px;
  }
  .number {
    display: inline-block; /* keeps the number in one piece */
  }
  .name {
    font-size: 18px;
    line-height: 26px;
    overflow-wrap: anywhere;
  }
  .content {
    grid-area: card;
    display: flex;
    flex-direction: column;
    gap: 22px;
    padding: 28px 20px 24px;
  }
  h1 {
    font-size: 30px;
  }
  .link {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
  }
  .link .field {
    flex: 1 1 200px;
    min-width: 0;
    font-size: 16px;
    text-overflow: ellipsis;
  }
  .link :global(button) {
    flex: 1 0 auto;
    min-width: 130px;
  }
  .small {
    margin: 0;
    font-size: 15px;
    line-height: 22px;
  }
  @media (width >= 70rem) {
    .layout {
      --u: 12px;
      grid-template: 'me card seat' / minmax(0, 220px) 520px minmax(0, 220px);
      align-items: center;
      gap: 48px;
      width: auto;
    }
    .me {
      align-items: flex-end;
      text-align: right;
    }
    .me :global(.link) {
      margin: 0 -12px 0 0;
    }
    .seat {
      align-items: flex-start;
      text-align: left;
    }
    .name {
      font-size: 21px;
      line-height: 28px;
    }
    .content {
      padding: 40px 32px 32px;
    }
    h1 {
      font-size: 36px;
    }
  }
</style>
