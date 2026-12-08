/**
 * Navigation primitives. The signed-in app is five tabs, each a native Frame with its own stack;
 * composers and pickers are full-screen modals. Screens never import this: they get callbacks from
 * `routes.ts`, which uses these.
 */

import { Application, Frame, type View } from '@nativescript/core';
import { closeModal, goBack, isModalOpened, navigate, showModal } from '@nativescript-community/svelte-native';
import { get, writable } from 'svelte/store';
import type { Component } from 'svelte';

export const TABS = ['home', 'groups', 'chats', 'events', 'notifications'] as const;
export type TabName = (typeof TABS)[number];

export const currentTab = writable<TabName>('home');

export function frameId(tab: TabName): string {
  return `tab-${tab}`;
}

function frameOf(tab: TabName): Frame | undefined {
  return Frame.getFrameById(frameId(tab)) ?? undefined;
}

export function selectTab(tab: TabName): void {
  currentTab.set(tab);
  // Android's back button goes to the topmost frame in NativeScript's frame stack, so the visible
  // tab's frame must be on top of it.
  (frameOf(tab) as unknown as { _pushInFrameStackRecursive?: () => void })?._pushInFrameStackRecursive?.();
}

// Svelte components with arbitrary props: the routes give each its exact props.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyComponent = Component<any>;

export function push<P extends Record<string, unknown>>(page: AnyComponent, props: P, tab: TabName = get(currentTab)): void {
  if (tab !== get(currentTab)) selectTab(tab);
  navigate({ page, props, frame: frameId(tab) });
}

/** Back one screen in the current tab, or closes the modal on top. */
export function back(): void {
  if (isModalOpened()) {
    closeModal(undefined);
    return;
  }
  const frame = frameOf(get(currentTab));
  if (frame?.canGoBack()) goBack({ frame });
}

export function popToRoot(tab: TabName): void {
  const frame = frameOf(tab);
  const first = frame?.backStack[0];
  if (frame && first) frame.goBack(first);
}

/**
 * What a new modal is shown from: the modal on top if one is open, otherwise the root view.
 * Not svelte-native's default, the page in `Frame.topmost()`: the tabs' pages have controllers that
 * UIKit does not count as part of its hierarchy ("presenting from detached view controller is not
 * supported"), and right after launch the topmost frame is the last tab created, which is not
 * showing. A link or a notification opened then showed nothing.
 */
function modalLauncher(): View | undefined {
  const root = Application.getRootView() as View | undefined;
  const modals = root?._getRootModalViews() ?? [];
  return (modals[modals.length - 1] as View | undefined) ?? root;
}

export function present<T, P extends Record<string, unknown>>(page: AnyComponent, props: P): Promise<T | undefined> {
  const target = modalLauncher();
  return showModal<T, P>({ page, props, ...(target ? { target } : {}), fullscreen: true, animated: true, android: { cancelable: true } });
}

export function dismiss(result?: unknown): void {
  if (isModalOpened()) closeModal(result);
}
