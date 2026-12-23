<script lang="ts">
  import type { Snippet } from 'svelte';

  interface Props {
    kind?: 'main' | 'second' | 'danger' | 'link';
    type?: 'button' | 'submit';
    // Kept focusable, so that keyboard users don't lose their place.
    disabled?: boolean;
    onclick?: () => void;
    children: Snippet;
  }

  let { kind = 'main', type = 'button', disabled = false, onclick, children }: Props = $props();
</script>

<button
  {type}
  class={kind}
  aria-disabled={disabled}
  onclick={(event) => {
    if (disabled) {
      event.preventDefault();
    } else {
      onclick?.();
    }
  }}
>
  {@render children()}
</button>

<style>
  button {
    min-height: 48px;
    padding: 0 24px;
    border: 1px solid transparent;
    border-radius: 6px;
    font-size: 17px;
    font-weight: 600;
    cursor: pointer;
  }
  .main {
    background: var(--blue);
    color: #fff;
  }
  .main:hover {
    background: #1e40af;
  }
  .second {
    border-color: #a3a3a3;
    background: #fff;
    color: var(--ink);
  }
  .second:hover {
    background: #f5f5f5;
  }
  .danger {
    background: #b91c1c;
    color: #fff;
  }
  .danger:hover {
    background: #991b1b;
  }
  .link {
    padding: 0 12px;
    background: none;
    font-size: 16px;
    font-weight: 400;
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  .link:focus-visible {
    outline-color: currentColor;
  }
  [aria-disabled='true'] {
    cursor: not-allowed;
  }
  [aria-disabled='true']:not(.link) {
    border-color: #d4d4d4;
    background: #e5e5e5;
    color: var(--muted);
  }
</style>
