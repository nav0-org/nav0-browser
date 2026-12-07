import { createIcons, icons } from 'lucide';

interface PermissionPromptData {
  requestId: string;
  origin: string;
  permissions: Array<{ type: string; label: string; icon: string }>;
  isSecure: boolean;
  isPrivate: boolean;
  faviconUrl: string | null;
  isInsecureBlocked: boolean;
  isFloodBlocked: boolean;
  canRemember: boolean;
}

let stripContainer: HTMLElement;
let currentRequestId: string | null = null;
let initialized = false;

// `requestId` answers that request only, and only while its strip is up: a
// timer set for one prompt mustn't answer whichever is showing when it fires.
function respond(decision: string, requestId: string | null = currentRequestId): void {
  if (!requestId || requestId !== currentRequestId) return;
  window.BrowserAPI.respondToPermissionPrompt(window.BrowserAPI.appWindowId, requestId, decision);
  currentRequestId = null;
  hideStrip();
}

function updateStrip(data: PermissionPromptData): void {
  currentRequestId = data.requestId;

  const originEl = document.getElementById('perm-origin') as HTMLElement;
  const labelEl = document.getElementById('perm-label') as HTMLElement;
  const lockIcon = document.getElementById('perm-lock-icon') as unknown as SVGElement;
  const warningIcon = document.getElementById('perm-warning-icon') as unknown as SVGElement;
  const privateNote = document.getElementById('perm-private-note') as HTMLElement;
  const insecureNote = document.getElementById('perm-insecure-note') as HTMLElement;
  const allowOnceBtn = document.getElementById('perm-allow-once') as HTMLButtonElement;
  const alwaysAllowBtn = document.getElementById('perm-always-allow') as HTMLButtonElement;
  const denyOnceBtn = document.getElementById('perm-deny-once') as HTMLButtonElement;
  const alwaysDenyBtn = document.getElementById('perm-always-deny') as HTMLButtonElement;

  // Origin
  if (originEl) originEl.textContent = data.origin;

  // Permission label (combine all requested permissions)
  if (labelEl) {
    const labels = data.permissions.map((p) => p.label);
    labelEl.textContent = labels.join(', ');
  }

  // Secure/insecure icon. Lucide has made these <svg>s, which have no hidden
  // property: toggle the attribute.
  if (lockIcon && warningIcon) {
    lockIcon.toggleAttribute('hidden', !data.isSecure);
    warningIcon.toggleAttribute('hidden', data.isSecure);
  }

  // Notes
  if (privateNote) privateNote.hidden = !data.isPrivate;

  // Screen sharing grants are never kept: no Always buttons.
  if (alwaysAllowBtn) alwaysAllowBtn.hidden = !data.canRemember;
  if (alwaysDenyBtn) alwaysDenyBtn.hidden = !data.canRemember;

  // Button states
  if (data.isInsecureBlocked) {
    if (insecureNote) insecureNote.hidden = false;
    if (allowOnceBtn) allowOnceBtn.disabled = true;
    if (alwaysAllowBtn) alwaysAllowBtn.disabled = true;
    if (denyOnceBtn) denyOnceBtn.disabled = false;
    if (alwaysDenyBtn) alwaysDenyBtn.disabled = false;
  } else if (data.isFloodBlocked) {
    if (insecureNote) insecureNote.hidden = true;
    if (allowOnceBtn) allowOnceBtn.disabled = true;
    if (alwaysAllowBtn) alwaysAllowBtn.disabled = true;
    if (denyOnceBtn) denyOnceBtn.disabled = true;
    if (alwaysDenyBtn) alwaysDenyBtn.disabled = true;
    const floodedRequestId = data.requestId;
    setTimeout(() => respond('deny_once', floodedRequestId), 1500);
  } else {
    if (insecureNote) insecureNote.hidden = true;
    if (allowOnceBtn) allowOnceBtn.disabled = false;
    if (alwaysAllowBtn) alwaysAllowBtn.disabled = false;
    if (denyOnceBtn) denyOnceBtn.disabled = false;
    if (alwaysDenyBtn) alwaysDenyBtn.disabled = false;
  }

  createIcons({ icons });
}

function showStrip(data: PermissionPromptData): void {
  stripContainer.hidden = false;
  updateStrip(data);
  window.dispatchEvent(new Event('resize'));
}

function hideStrip(): void {
  stripContainer.hidden = true;
  currentRequestId = null;
  window.dispatchEvent(new Event('resize'));
}

export function initPermissionPrompt(): void {
  if (initialized) return;
  initialized = true;

  stripContainer = document.getElementById('permission-strip') as HTMLElement;

  // Button handlers
  document
    .getElementById('perm-allow-once')
    ?.addEventListener('click', () => respond('allow_once'));
  document
    .getElementById('perm-always-allow')
    ?.addEventListener('click', () => respond('always_allow'));
  document.getElementById('perm-deny-once')?.addEventListener('click', () => respond('deny_once'));
  document
    .getElementById('perm-always-deny')
    ?.addEventListener('click', () => respond('always_deny'));

  // Escape = deny once (when strip visible)
  document.addEventListener('keydown', (e: KeyboardEvent) => {
    if (stripContainer.hidden) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      respond('deny_once');
    }
  });

  // Listen for show/hide IPC from main process
  window.BrowserAPI.onShowPermissionStrip((data: any) => {
    showStrip(data as PermissionPromptData);
  });

  window.BrowserAPI.onHidePermissionStrip(() => {
    hideStrip();
  });
}
