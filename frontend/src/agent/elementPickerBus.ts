import type { ElementChipItem } from './elementPicker';

export interface PickerLaunchOptions {
  fromModal?: boolean;
  mode?: 'card' | 'element';
  onCommitted?: () => void;
}

export interface PickerChipEditPayload {
  chip: ElementChipItem;
  onSave: (comment: string) => void;
  onRemove: () => void;
}

interface PickerHostBridge {
  begin: (opts: PickerLaunchOptions) => void;
  toggle: () => void;
  stop: () => void;
  editChip: (payload: PickerChipEditPayload) => void;
}

let bridge: PickerHostBridge | null = null;
const activeListeners = new Set<(active: boolean) => void>();
let hostActive = false;
let pagePickActive = false;

export function registerElementPickerHost(next: PickerHostBridge): () => void {
  bridge = next;
  return () => {
    if (bridge === next) bridge = null;
  };
}

export function setPickerBusState(host: boolean, pagePick: boolean) {
  hostActive = host;
  if (pagePickActive !== pagePick) {
    pagePickActive = pagePick;
    activeListeners.forEach((fn) => fn(pagePick));
  }
}

export function subscribeElementPickerActive(fn: (active: boolean) => void): () => void {
  activeListeners.add(fn);
  return () => { activeListeners.delete(fn); };
}

export function isElementPickerActive(): boolean {
  return hostActive;
}

export function beginElementPicker(opts: PickerLaunchOptions = {}) {
  bridge?.begin(opts);
}

export function toggleElementPicker(opts: PickerLaunchOptions = {}) {
  if (pagePickActive) bridge?.stop();
  else bridge?.begin(opts);
}

export function stopElementPicker() {
  bridge?.stop();
}

export function openElementChipEditor(payload: PickerChipEditPayload) {
  bridge?.editChip(payload);
}
