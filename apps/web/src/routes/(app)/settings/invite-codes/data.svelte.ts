// Data seam for the site admin's invite codes: GET, POST and disable on /api/admin/invite-codes.
// Only site admins load anything; for anyone else the screen explains and nothing is fetched.
import { isApiError } from '@dogpark/client-core';
import type { SiteInviteCode } from '@dogpark/shared';
import { dp } from '#lib/data/client.ts';
import { clock } from '#lib/data/clock.svelte.ts';
import { session } from '#lib/data/session.svelte.ts';
import { messageOf } from '#lib/errors.ts';
import type { LoadStatus } from '#lib/types.ts';
import { toasts } from '#lib/ui/toast.svelte.ts';

const PAGE = 50;

export function inviteCodesData() {
  const state = $state({
    codes: [] as SiteInviteCode[],
    status: 'loading' as LoadStatus,
    unavailable: null as string | null,
    cursor: null as string | null,
    loadingMore: false,
    justMade: null as SiteInviteCode | null,
    creating: false,
    createError: null as string | null,
    disabling: [] as string[],
  });
  const siteAdmin = () => session.viewer?.siteAdmin === true;

  async function load(more = false) {
    if (!siteAdmin()) return;
    if (more) state.loadingMore = true;
    else state.status = 'loading';
    try {
      const page = await dp.session.api.call('GET /api/admin/invite-codes', {
        query: { limit: PAGE, ...(more && state.cursor ? { cursor: state.cursor } : {}) },
      });
      const known = new Set(more ? state.codes.map((c) => c.code) : []);
      state.codes = more ? [...state.codes, ...page.codes.filter((c) => !known.has(c.code))] : page.codes;
      state.cursor = page.cursor;
      state.status = 'ready';
    } catch (error) {
      if (isApiError(error, 'Unavailable')) state.unavailable = messageOf(error);
      else if (more) toasts.show(messageOf(error), 'danger', 7000);
      else state.status = 'error';
    } finally {
      state.loadingMore = false;
    }
  }
  void load();

  return {
    get siteAdmin() {
      return siteAdmin();
    },
    get codes() {
      return state.codes;
    },
    get status() {
      return state.status;
    },
    get unavailable() {
      return state.unavailable;
    },
    get justMade() {
      return state.justMade;
    },
    get creating() {
      return state.creating;
    },
    get createError() {
      return state.createError;
    },
    get disabling() {
      return state.disabling;
    },
    get hasMore() {
      return !!state.cursor;
    },
    get loadingMore() {
      return state.loadingMore;
    },
    get now() {
      return clock.now;
    },
    async oncreate(input: { useCount: number; note: string }): Promise<boolean> {
      state.creating = true;
      state.createError = null;
      try {
        const { code } = await dp.session.api.call('POST /api/admin/invite-codes', { body: input });
        state.justMade = code;
        state.codes = [code, ...state.codes];
        return true;
      } catch (error) {
        if (isApiError(error, 'Unavailable')) state.unavailable = messageOf(error);
        state.createError = messageOf(error);
        return false;
      } finally {
        state.creating = false;
      }
    },
    oncopy(code: string) {
      navigator.clipboard.writeText(code).then(
        () => toasts.show('Code copied.', 'success'),
        () => toasts.show('Copying was blocked. Select the code and copy it yourself.', 'danger'),
      );
    },
    async ondisable(code: string) {
      state.disabling = [...state.disabling, code];
      try {
        await dp.session.api.call('POST /api/admin/invite-codes/disable', { body: { code } });
        state.codes = state.codes.map((c) => (c.code === code ? { ...c, status: 'disabled' } : c));
        if (state.justMade?.code === code) state.justMade = null;
        toasts.show('Code switched off.', 'success');
      } catch (error) {
        toasts.show(messageOf(error), 'danger', 7000);
      } finally {
        state.disabling = state.disabling.filter((c) => c !== code);
      }
    },
    onloadmore: () => void load(true),
    onretry: () => void load(),
  };
}
