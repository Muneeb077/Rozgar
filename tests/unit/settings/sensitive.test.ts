/**
 * Triage "Notes" (Fixer M2-B): `settings.set` that lets resume / job text go to a cloud AI needs re-auth.
 */
import { describe, expect, it, vi } from 'vitest';
import { createIpcRouter, type IpcHandlers, type IpcSenderEvent } from '../../../src/main/ipc/router';
import { createReauthGate, REAUTH_REASONS } from '../../../src/main/reauth/gate';
import { reauthActionFor, reauthHandlers } from '../../../src/main/reauth/handlers';
import { patchEnablesCloudAi } from '../../../src/main/settings/sensitive';
import { defaultSettings, type Settings } from '../../../src/shared/contracts/settings';

const local = (): Settings['ai'] => ({ ...defaultSettings().ai, localOnly: true, providerByTask: { score: 'ollama', tailor: 'ollama', cover_letter: 'ollama', answer: 'ollama' } });
const cloud = (): Settings['ai'] => defaultSettings().ai;

describe('patchEnablesCloudAi', () => {
  it('turning local-only off is sensitive', () => {
    expect(patchEnablesCloudAi(local(), { ai: { ...local(), localOnly: false } })).toBe(true);
  });

  it('moving one task from Ollama to Claude is sensitive', () => {
    const cur = { ...local(), localOnly: false };
    expect(patchEnablesCloudAi(cur, { ai: { ...cur, providerByTask: { ...cur.providerByTask, tailor: 'claude' } } })).toBe(true);
  });

  it('re-saving cloud settings, going more private, or patching other sections is not', () => {
    expect(patchEnablesCloudAi(cloud(), { ai: cloud() })).toBe(false);
    expect(patchEnablesCloudAi(cloud(), { ai: local() })).toBe(false);
    expect(patchEnablesCloudAi(cloud(), { ai: { ...cloud(), providerByTask: { ...cloud().providerByTask, score: 'ollama' } } })).toBe(false);
    expect(patchEnablesCloudAi(local(), { latex: { compiler: 'pdflatex' } })).toBe(false);
    expect(patchEnablesCloudAi(local(), { ai: local() })).toBe(false);
  });

  it('unknown current settings err towards asking', () => {
    expect(patchEnablesCloudAi(null, { ai: cloud() })).toBe(true);
    expect(patchEnablesCloudAi(null, { ai: local() })).toBe(false);
  });
});

describe('settings.set behind the gate', () => {
  const ev = { senderFrame: { url: 'app://rozgar/index.html' }, sender: { id: 1 } } as unknown as IpcSenderEvent;

  function setup(answer: boolean, current: Settings) {
    let stored = current;
    const handlers: IpcHandlers = {
      'settings.set': (patch) => {
        stored = { ...stored, ...patch };
        return stored;
      },
    };
    const prompt = vi.fn((_r: { reason: string }) => Promise.resolve(answer));
    const gate = createReauthGate<unknown>({ prompt });
    const router = createIpcRouter({
      isTrustedSender: () => true,
      handlers: reauthHandlers(handlers, gate, { secretConfigured: () => false, currentSettings: () => stored }),
    });
    return { router, prompt, get: () => stored };
  }

  it('turning local-only off prompts with its own reason; cancel leaves it on', async () => {
    const s = setup(false, { ...defaultSettings(), ai: local() });
    const r = await s.router.dispatch('settings.set', ev, { ai: { ...local(), localOnly: false } });
    expect(r.ok).toBe(false);
    expect(s.prompt.mock.calls[0]![0].reason).toBe(REAUTH_REASONS['settings.cloudAi']);
    expect(s.get().ai.localOnly).toBe(true);
  });

  it('approval saves it; ordinary changes never prompt', async () => {
    const s = setup(true, { ...defaultSettings(), ai: local() });
    expect((await s.router.dispatch('settings.set', ev, { latex: { compiler: 'pdflatex' } })).ok).toBe(true);
    expect(s.prompt).not.toHaveBeenCalled();
    expect((await s.router.dispatch('settings.set', ev, { ai: { ...local(), localOnly: false } })).ok).toBe(true);
    expect(s.prompt).toHaveBeenCalledTimes(1);
    expect(s.get().ai.localOnly).toBe(false);
  });

  it('a throwing currentSettings errs towards asking', () => {
    expect(reauthActionFor('settings.set', { ai: cloud() }, { secretConfigured: () => false, currentSettings: () => { throw new Error('db'); } })).toBe('settings.cloudAi');
  });
});
