import React from 'react';
import renderer, { act } from 'react-test-renderer';
import { Text, TextInput, TouchableOpacity } from 'react-native';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SyncEncryptionRemoteVersionUnavailableError, type AppData, type Language } from '@mindwtr/core';
import type { ThemeColors } from '@/hooks/use-theme-colors';
import { SyncEncryptionCard } from './sync-settings-encryption-card';
import { SettingsGuideLink } from './settings.shell';

type EncryptionState = 'off' | 'enabled' | 'remote-encrypted-no-key' | 'remote-plaintext';
type TransitionOptions = { appData?: unknown; onProgress?: (progress: unknown) => void };

const encryptionMocks = vi.hoisted(() => ({
  changeSyncEncryptionPassphrase: vi.fn(
    async (_current: string, _next: string, _options?: TransitionOptions): Promise<void> => undefined,
  ),
  declineSyncEncryptionPassphrase: vi.fn(async (): Promise<void> => undefined),
  abandonSyncEncryptionTransition: vi.fn(async (): Promise<string | null> => 'enable'),
  recheckPartlyEncryptedLocation: vi.fn(async (): Promise<string> => 'mixed'),
  disableSyncEncryption: vi.fn(async (_options?: TransitionOptions): Promise<void> => undefined),
  upgradeSyncEncryption: vi.fn(async (_passphrase: string, _options?: TransitionOptions): Promise<void> => undefined),
  enableSyncEncryption: vi.fn(
    async (_passphrase: string, _options?: TransitionOptions): Promise<void> => undefined,
  ),
  getSyncEncryptionStatus: vi.fn(async (): Promise<{ state: EncryptionState; incompleteTransition?: string; partlyEncrypted?: boolean }> => ({ state: 'off' })),
  isSyncEncryptionBackendPending: vi.fn(async (): Promise<boolean> => false),
  provideSyncEncryptionPassphrase: vi.fn(
    async (_passphrase: string): Promise<'ok' | 'wrong-passphrase'> => 'ok',
  ),
  isSyncEncryptionCleanupDeferredError: (error: unknown) => (
    error instanceof Error && error.name === 'SyncEncryptionCleanupDeferredError'
  ),
}));

vi.mock('@/lib/sync-encryption-service', () => encryptionMocks);
vi.mock('@/lib/sync-crypto-native', () => ({
  mobileSyncCryptoPrimitives: {


    randomBytes: (n: number) => new Uint8Array(n).fill(1),
  },
}));
vi.mock('@/lib/settings-utils', () => ({ logSettingsError: vi.fn() }));


vi.mock('expo-router', () => ({
  useRouter: () => ({ back: vi.fn(), canGoBack: () => false }),
}));
vi.mock('lucide-react-native', async () => {
  const ReactModule = await vi.importActual<typeof import('react')>('react');
  const Icon = (props: Record<string, unknown>) => ReactModule.createElement('Icon', props);
  return { AlertTriangle: Icon, Check: Icon, RefreshCw: Icon, ChevronRight: Icon, ExternalLink: Icon };
});
vi.mock('@expo/vector-icons', async () => {
  const ReactModule = await vi.importActual<typeof import('react')>('react');
  return { Ionicons: (props: Record<string, unknown>) => ReactModule.createElement('Icon', props) };
});
vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
vi.mock('@/hooks/use-theme-colors', () => ({
  useThemeColors: () => ({ text: '#f8fafc', secondaryText: '#94a3b8', tint: '#3b82f6', border: '#334155' }),
}));
vi.mock('@/contexts/language-context', () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}));

const tc = {
  bg: '#0f172a',
  cardBg: '#111827',
  border: '#334155',
  inputBg: '#1e293b',
  text: '#f8fafc',
  secondaryText: '#94a3b8',
  tint: '#3b82f6',
  warning: '#8C5A00',
  danger: '#BA1A1A',
} as unknown as ThemeColors;

const findText = (tree: renderer.ReactTestRenderer, content: string) =>
  tree.root.findAllByType(Text).find((node) => node.props.children === content);

const flatStyle = (style: unknown): Record<string, unknown> => (
  Array.isArray(style) ? Object.assign({}, ...style.filter(Boolean)) : (style as Record<string, unknown>)
);

const t = (key: string) => key;

const appData = {
  tasks: [],
  projects: [],
  sections: [],
  areas: [],
  settings: {},
} as unknown as AppData;

const renderCard = async (language?: Language) => {
  let tree!: renderer.ReactTestRenderer;
  await act(async () => {
    tree = renderer.create(<SyncEncryptionCard appData={appData} t={t} tc={tc} language={language} />);
  });
  return tree;
};

const texts = (tree: renderer.ReactTestRenderer): string[] =>
  tree.root
    .findAllByType(Text)
    .map((node) => node.props.children)
    .filter((child): child is string => typeof child === 'string');

const press = async (tree: renderer.ReactTestRenderer, label: string) => {
  const target = tree.root
    .findAllByType(TouchableOpacity)
    .find((node) => node.findAllByType(Text).some((child) => child.props.children === label));
  if (!target) throw new Error(`No pressable containing "${label}"`);
  await act(async () => {
    target.props.onPress();
  });
};

const typeInto = async (tree: renderer.ReactTestRenderer, label: string, value: string) => {
  const input = tree.root
    .findAllByType(TextInput)
    .find((node) => node.props.accessibilityLabel === label);
  if (!input) throw new Error(`No input labelled "${label}"`);
  await act(async () => {
    input.props.onChangeText(value);
  });
};

const inputLabels = (tree: renderer.ReactTestRenderer): string[] =>
  tree.root.findAllByType(TextInput).map((node) => node.props.accessibilityLabel as string);

describe('SyncEncryptionCard', () => {
  it('offers "Abandon setup" while a change is unfinished, warns first, and drops it on this device only', async () => {
    encryptionMocks.getSyncEncryptionStatus.mockResolvedValue({ state: 'off', incompleteTransition: 'enable' });
    const tree = await renderCard();
    expect(texts(tree)).toContain('settings.syncEncryptionErrorTransitionIncomplete');

    await press(tree, 'settings.syncEncryptionAbandon');
    expect(texts(tree)).toContain('settings.syncEncryptionAbandonWarning');
    expect(texts(tree)).not.toContain('settings.syncEncryptionEnable');
    expect(encryptionMocks.abandonSyncEncryptionTransition).not.toHaveBeenCalled();

    encryptionMocks.getSyncEncryptionStatus.mockResolvedValue({ state: 'off' });
    await press(tree, 'settings.syncEncryptionAbandon');
    expect(encryptionMocks.abandonSyncEncryptionTransition).toHaveBeenCalledTimes(1);
    expect(texts(tree)).not.toContain('settings.syncEncryptionAbandon');
    expect(texts(tree)).not.toContain('settings.syncEncryptionErrorTransitionIncomplete');
    expect(texts(tree)).toContain('settings.syncEncryptionEnable');
  });

  it('holds a partly encrypted location: no Enable, RN\'s words, and "Check this location again" until it is whole', async () => {
    encryptionMocks.getSyncEncryptionStatus.mockResolvedValue({ state: 'off', partlyEncrypted: true });
    const tree = await renderCard();
    expect(texts(tree)).toContain('settings.syncEncryptionPartlyEncrypted');
    expect(texts(tree)).not.toContain('settings.syncEncryptionEnable');

    await press(tree, 'settings.syncEncryptionRecheck');
    expect(encryptionMocks.recheckPartlyEncryptedLocation).toHaveBeenCalledTimes(1);
    expect(texts(tree)).toContain('settings.syncEncryptionPartlyEncrypted');

    encryptionMocks.getSyncEncryptionStatus.mockResolvedValue({ state: 'off' });
    await press(tree, 'settings.syncEncryptionRecheck');
    expect(texts(tree)).not.toContain('settings.syncEncryptionPartlyEncrypted');
    expect(texts(tree)).toContain('settings.syncEncryptionEnable');
  });

  it('never offers "Abandon setup" with nothing unfinished', async () => {
    encryptionMocks.getSyncEncryptionStatus.mockResolvedValue({ state: 'off' });
    const tree = await renderCard();
    expect(texts(tree)).not.toContain('settings.syncEncryptionAbandon');
  });

  it('follows the current saved language and English fallback for the guide', async () => {
    const tree = await renderCard('en');
    const guideUrl = () => tree.root.findByType(SettingsGuideLink).props.url;
    expect(guideUrl()).toBe('https://docs.mindwtr.app/data-sync/#sync-encryption');
    await act(async () => tree.update(<SyncEncryptionCard appData={appData} t={t} tc={tc} language="zh" />));
    expect(guideUrl()).toBe('https://docs.mindwtr.app/zh-Hans/data-sync/#%E5%90%8C%E6%AD%A5%E5%8A%A0%E5%AF%86');
    await act(async () => tree.update(<SyncEncryptionCard appData={appData} t={t} tc={tc} language="uk" />));
    expect(guideUrl()).toBe('https://docs.mindwtr.app/data-sync/#sync-encryption');
  });
  beforeEach(() => {
    vi.clearAllMocks();
    encryptionMocks.getSyncEncryptionStatus.mockResolvedValue({ state: 'off' });
    encryptionMocks.provideSyncEncryptionPassphrase.mockResolvedValue('ok');
    encryptionMocks.isSyncEncryptionBackendPending.mockResolvedValue(false);
  });

  it.each([
    ['upgrade', true], ['enable', false], ['disable', false], ['change-passphrase', false],
  ] as const)('offers upgrade only for a matching interrupted transition: %s', async (incompleteTransition, available) => {
    encryptionMocks.getSyncEncryptionStatus.mockResolvedValue({ state: 'enabled', incompleteTransition });
    const tree = await renderCard();
    expect(texts(tree).includes('settings.syncEncryptionUpgrade')).toBe(available);
  });

  it.each(['enabled', 'remote-encrypted-no-key'] as const)('confirms upgrade with a current passphrase and no UI snapshot for %s', async (state) => {
    encryptionMocks.getSyncEncryptionStatus.mockResolvedValue({ state });
    const tree = await renderCard();
    expect(encryptionMocks.upgradeSyncEncryption).not.toHaveBeenCalled();
    await press(tree, 'settings.syncEncryptionUpgrade');
    expect(texts(tree)).toContain('settings.syncEncryptionUpgradeWarning');
    const submit = tree.root.findAllByType(TouchableOpacity).find((node) => node.findAllByType(Text).some((child) => child.props.children === 'settings.syncEncryptionUpgrade'));
    expect(submit?.props.disabled).toBe(true);
    await typeInto(tree, 'settings.syncEncryptionCurrentPassphrase', 'synthetic phrase');
    await press(tree, 'settings.syncEncryptionUpgrade');
    expect(encryptionMocks.upgradeSyncEncryption).toHaveBeenCalledWith('synthetic phrase', { onProgress: expect.any(Function) });
    expect(texts(tree)).not.toContain('settings.syncEncryptionUpgradeWarning');
  });

  it('offers trusted-local upgrade confirmation after a document mismatch', async () => {
    const { SyncEncryptionReconciliationRequiredError } = await import('@mindwtr/core');
    encryptionMocks.getSyncEncryptionStatus.mockResolvedValue({ state: 'enabled' });
    encryptionMocks.upgradeSyncEncryption
      .mockRejectedValueOnce(new SyncEncryptionReconciliationRequiredError('mismatch', {
        reason: 'document-mismatch',
        canPublishTrustedLocal: true,
        documentDiff: {
          localOnlyTasks: 1,
          remoteOnlyTasks: 2,
          differingTasks: 0,
          localOnlyProjects: 0,
          remoteOnlyProjects: 0,
          differingProjects: 0,
          localOnlySections: 0,
          remoteOnlySections: 0,
          differingSections: 0,
          localOnlyAreas: 0,
          remoteOnlyAreas: 0,
          differingAreas: 0,
          localOnlyPeople: 0,
          remoteOnlyPeople: 0,
          differingPeople: 0,
          settingsDiffer: false,
        },
      }))
      .mockResolvedValueOnce(undefined);
    const tree = await renderCard();
    await press(tree, 'settings.syncEncryptionUpgrade');
    await typeInto(tree, 'settings.syncEncryptionCurrentPassphrase', 'synthetic phrase');
    await press(tree, 'settings.syncEncryptionUpgrade');
    expect(texts(tree)).toContain('settings.syncEncryptionErrorReconciliation');
    expect(texts(tree)).toContain('settings.syncEncryptionUpgradeUseLocalWarning');
    expect(texts(tree)).toContain('settings.syncEncryptionUpgradeUseLocal');
    await press(tree, 'settings.syncEncryptionUpgradeUseLocal');
    expect(encryptionMocks.upgradeSyncEncryption).toHaveBeenLastCalledWith('synthetic phrase', {
      onProgress: expect.any(Function),
      allowTrustedLocalPublish: true,
    });
  });

  it('shows both warnings before anything can be enabled', async () => {
    const tree = await renderCard();
    expect(texts(tree)).not.toContain('settings.syncEncryptionWarningLost');

    await press(tree, 'settings.syncEncryptionEnable');

    expect(texts(tree)).toContain('settings.syncEncryptionWarningLost');
    expect(texts(tree)).toContain('settings.syncEncryptionWarningDevices');
  });

  it('swaps to the pre-first-sync copy while no durable backend exists', async () => {
    encryptionMocks.isSyncEncryptionBackendPending.mockResolvedValue(true);
    encryptionMocks.getSyncEncryptionStatus.mockResolvedValue({ state: 'enabled' });
    const tree = await renderCard();

    await press(tree, 'settings.syncEncryptionDisable');

    expect(texts(tree)).toContain('settings.syncEncryptionDisableWarningNoBackend');
    expect(texts(tree)).not.toContain('settings.syncEncryptionDisableWarning');
  });

  it('shows the first-sync-encrypted hint when enabling before sync is set up', async () => {
    encryptionMocks.isSyncEncryptionBackendPending.mockResolvedValue(true);
    const tree = await renderCard();

    await press(tree, 'settings.syncEncryptionEnable');

    expect(texts(tree)).toContain('settings.syncEncryptionEnableBeforeFirstSyncHint');
  });

  it('enables with the typed passphrase and the local document', async () => {
    const tree = await renderCard();
    await press(tree, 'settings.syncEncryptionEnable');
    await typeInto(tree, 'settings.syncEncryptionPassphrase', 'first swimmer bagpipe');
    await typeInto(tree, 'settings.syncEncryptionPassphraseConfirm', 'first swimmer bagpipe');
    await press(tree, 'settings.syncEncryptionEnable');

    expect(encryptionMocks.enableSyncEncryption).toHaveBeenCalledTimes(1);
    const [passphrase, options] = encryptionMocks.enableSyncEncryption.mock.calls[0];
    expect(passphrase).toBe('first swimmer bagpipe');

    expect(options?.appData).toBe(appData);
  });

  it('blocks a mismatch client-side and never calls the API', async () => {
    const tree = await renderCard();
    await press(tree, 'settings.syncEncryptionEnable');
    await typeInto(tree, 'settings.syncEncryptionPassphrase', 'first swimmer bagpipe');
    await typeInto(tree, 'settings.syncEncryptionPassphraseConfirm', 'first swimmer bagpipa');
    await press(tree, 'settings.syncEncryptionEnable');

    expect(encryptionMocks.enableSyncEncryption).not.toHaveBeenCalled();
    expect(texts(tree)).toContain('settings.syncEncryptionErrorMismatch');
  });

  it('keeps the submit row disabled while either field is empty', async () => {
    const tree = await renderCard();
    await press(tree, 'settings.syncEncryptionEnable');

    const submitRow = () => tree.root
      .findAllByType(TouchableOpacity)
      .filter((node) => node.findAllByType(Text)
        .some((child) => child.props.children === 'settings.syncEncryptionEnable'))
      .at(-1)!;
    expect(submitRow().props.disabled).toBe(true);

    await typeInto(tree, 'settings.syncEncryptionPassphrase', 'only one side');
    expect(submitRow().props.disabled).toBe(true);

    await typeInto(tree, 'settings.syncEncryptionPassphraseConfirm', 'only one side');
    expect(submitRow().props.disabled).toBe(false);
  });

  it('fills both fields from the generator', async () => {
    const tree = await renderCard();
    await press(tree, 'settings.syncEncryptionEnable');
    await press(tree, 'settings.syncEncryptionGenerate');
    expect(texts(tree)).toContain('settings.syncEncryptionGeneratedHint');

    await press(tree, 'settings.syncEncryptionEnable');
    const [passphrase] = encryptionMocks.enableSyncEncryption.mock.calls[0];
    expect(passphrase.split(' ')).toHaveLength(6);
  });

  it('passes both values through when changing the passphrase', async () => {
    encryptionMocks.getSyncEncryptionStatus.mockResolvedValue({ state: 'enabled' });
    const tree = await renderCard();
    expect(texts(tree)).toContain('settings.syncEncryptionStatusOn');

    await press(tree, 'settings.syncEncryptionChange');
    await typeInto(tree, 'settings.syncEncryptionCurrentPassphrase', 'old phrase');
    await typeInto(tree, 'settings.syncEncryptionNewPassphrase', 'new phrase');
    await typeInto(tree, 'settings.syncEncryptionPassphraseConfirm', 'new phrase');
    await press(tree, 'settings.syncEncryptionChange');

    expect(encryptionMocks.changeSyncEncryptionPassphrase).toHaveBeenCalledWith(
      'old phrase',
      'new phrase',
      expect.objectContaining({ appData }),
    );
  });

  it('re-warns before turning encryption off, then disables', async () => {
    encryptionMocks.getSyncEncryptionStatus.mockResolvedValue({ state: 'enabled' });
    const tree = await renderCard();

    await press(tree, 'settings.syncEncryptionDisable');
    expect(texts(tree)).toContain('settings.syncEncryptionDisableWarning');

    await press(tree, 'settings.syncEncryptionDisable');
    expect(encryptionMocks.disableSyncEncryption).toHaveBeenCalled();
  });

  it('points a wedged disable at the passphrase change that has to finish first', async () => {
    encryptionMocks.getSyncEncryptionStatus.mockResolvedValue({ state: 'enabled' });
    encryptionMocks.disableSyncEncryption.mockRejectedValueOnce(
      new Error('SYNC_ENCRYPTION_TERMINAL: wrong passphrase or corrupted data'),
    );
    const tree = await renderCard();

    await press(tree, 'settings.syncEncryptionDisable');
    await press(tree, 'settings.syncEncryptionDisable');

    expect(texts(tree)).toContain('settings.syncEncryptionErrorRotationFirst');
  });

  it('explains how to resume a transition whose remote version could not be verified', async () => {
    encryptionMocks.getSyncEncryptionStatus.mockResolvedValue({ state: 'enabled' });
    encryptionMocks.disableSyncEncryption.mockRejectedValueOnce(
      new SyncEncryptionRemoteVersionUnavailableError('data.json has no strong ETag'),
    );
    const tree = await renderCard();

    await press(tree, 'settings.syncEncryptionDisable');
    await press(tree, 'settings.syncEncryptionDisable');

    const error = findText(tree, 'settings.syncEncryptionErrorTransitionIncomplete');
    expect(error?.props.accessibilityRole).toBe('alert');
    expect(error?.props.accessibilityLiveRegion).toBe('assertive');
    expect(texts(tree)).not.toContain('settings.syncEncryptionErrorRotationFirst');
  });

  it('closes a committed transition and shows a non-retry cleanup warning', async () => {
    encryptionMocks.getSyncEncryptionStatus
      .mockResolvedValueOnce({ state: 'off' })
      .mockResolvedValue({ state: 'enabled' });
    const cleanupError = Object.assign(new Error('SYNC_ENCRYPTION_COMMITTED_CLEANUP_DEFERRED'), {
      name: 'SyncEncryptionCleanupDeferredError',
      outcome: undefined,
      cleanupCause: new Error('release failed'),
      retryAfterMs: 12_000,
    });
    encryptionMocks.enableSyncEncryption.mockRejectedValueOnce(cleanupError);
    const tree = await renderCard();

    await press(tree, 'settings.syncEncryptionEnable');
    await typeInto(tree, 'settings.syncEncryptionPassphrase', 'correct horse battery');
    await typeInto(tree, 'settings.syncEncryptionPassphraseConfirm', 'correct horse battery');
    await press(tree, 'settings.syncEncryptionEnable');

    const warning = findText(tree, 'settings.syncEncryptionCleanupDeferred');
    expect(warning?.props.accessibilityRole).not.toBe('alert');
    expect(warning?.props.accessibilityLiveRegion).toBe('polite');
    expect(texts(tree)).not.toContain('settings.syncEncryptionErrorGeneric');
    expect(inputLabels(tree)).not.toContain('settings.syncEncryptionPassphrase');
  });

  it('closes committed File Sync encryption and tells the user to restart instead of retrying it', async () => {
    encryptionMocks.getSyncEncryptionStatus
      .mockResolvedValueOnce({ state: 'off' })
      .mockResolvedValue({ state: 'enabled' });
    const cleanupError = Object.assign(new Error('SYNC_ENCRYPTION_COMMITTED_CLEANUP_DEFERRED'), {
      name: 'SyncEncryptionCleanupDeferredError',
      outcome: undefined,
      cleanupCause: new Error('File Sync release failed'),
      cleanupKind: 'file-lock',
      retryAfterMs: 0,
    });
    encryptionMocks.enableSyncEncryption.mockRejectedValueOnce(cleanupError);
    const tree = await renderCard();

    await press(tree, 'settings.syncEncryptionEnable');
    await typeInto(tree, 'settings.syncEncryptionPassphrase', 'correct horse battery');
    await typeInto(tree, 'settings.syncEncryptionPassphraseConfirm', 'correct horse battery');
    await press(tree, 'settings.syncEncryptionEnable');

    expect(texts(tree)).toContain('settings.syncEncryptionFileCleanupDeferred');
    expect(texts(tree)).not.toContain('settings.syncEncryptionErrorGeneric');
    expect(inputLabels(tree)).not.toContain('settings.syncEncryptionPassphrase');
  });

  it('re-prompts inline when the entered passphrase is wrong', async () => {
    encryptionMocks.getSyncEncryptionStatus.mockResolvedValue({ state: 'remote-encrypted-no-key' });
    encryptionMocks.provideSyncEncryptionPassphrase.mockResolvedValue('wrong-passphrase');
    const tree = await renderCard();
    expect(texts(tree)).toContain('settings.syncEncryptionLockedTitle');

    await press(tree, 'settings.syncEncryptionUnlock');
    await typeInto(tree, 'settings.syncEncryptionPassphrase', 'not the right one');
    await press(tree, 'settings.syncEncryptionUnlock');

    expect(encryptionMocks.provideSyncEncryptionPassphrase).toHaveBeenCalledWith('not the right one');
    const error = findText(tree, 'settings.syncEncryptionErrorWrongPassphrase');
    expect(error?.props.accessibilityRole).toBe('alert');
    expect(error?.props.accessibilityLiveRegion).toBe('assertive');

    expect(inputLabels(tree)).toContain('settings.syncEncryptionPassphrase');


    const order = texts(tree);
    expect(order.indexOf('settings.syncEncryptionErrorWrongPassphrase'))
      .toBeGreaterThan(order.indexOf('settings.syncEncryptionPassphrase'));
    expect(order.indexOf('settings.syncEncryptionErrorWrongPassphrase'))
      .toBeLessThan(order.indexOf('settings.syncEncryptionUnlock'));
    expect(order.indexOf('settings.syncEncryptionErrorWrongPassphrase'))
      .toBeLessThan(order.indexOf('settings.syncEncryptionDecline'));
  });

  it('declines through the persisted API and says sync stays paused', async () => {
    encryptionMocks.getSyncEncryptionStatus.mockResolvedValue({ state: 'remote-encrypted-no-key' });
    const tree = await renderCard();

    await press(tree, 'settings.syncEncryptionUnlock');
    await press(tree, 'settings.syncEncryptionDecline');

    expect(encryptionMocks.declineSyncEncryptionPassphrase).toHaveBeenCalled();
    expect(texts(tree)).toContain('settings.syncEncryptionPausedDesc');
    expect(inputLabels(tree)).not.toContain('settings.syncEncryptionPassphrase');
  });

  it('surfaces a peer-disabled sync location with the disable remedy and no passphrase change', async () => {
    encryptionMocks.getSyncEncryptionStatus.mockResolvedValue({ state: 'remote-plaintext' });
    const tree = await renderCard();

    expect(texts(tree)).toContain('settings.syncEncryptionRemotePlaintextDesc');

    expect(texts(tree)).not.toContain('settings.syncEncryptionChange');

    await press(tree, 'settings.syncEncryptionDisable');
    await press(tree, 'settings.syncEncryptionDisable');
    expect(encryptionMocks.disableSyncEncryption).toHaveBeenCalled();
  });

  it('renders nothing until the first status read resolves', () => {

    encryptionMocks.getSyncEncryptionStatus.mockReturnValue(new Promise(() => undefined));
    let tree!: renderer.ReactTestRenderer;
    act(() => {
      tree = renderer.create(<SyncEncryptionCard appData={appData} t={t} tc={tc} />);
    });
    expect(tree.root.findAllByType(Text)).toHaveLength(0);
    act(() => {
      tree.unmount();
    });
  });

  it('shows recovery and retries when the status read fails without claiming encryption is off', async () => {


    encryptionMocks.getSyncEncryptionStatus
      .mockRejectedValueOnce(new Error('keyring unavailable'))
      .mockResolvedValue({ state: 'off' });
    const tree = await renderCard();
    expect(texts(tree)).toContain('settings.syncEncryptionStateUnavailable');
    expect(texts(tree)).not.toContain('settings.syncEncryptionEnable');

    await press(tree, 'settings.syncEncryptionRetry');
    expect(texts(tree)).toContain('settings.syncEncryptionEnable');
  });

  it('draws warnings and errors from the theme tokens, not hardcoded hexes', async () => {
    const tree = await renderCard();
    await press(tree, 'settings.syncEncryptionEnable');
    expect(flatStyle(findText(tree, 'settings.syncEncryptionWarningLost')?.props.style).color)
      .toBe(tc.warning);
    expect(flatStyle(findText(tree, 'settings.syncEncryptionWarningDevices')?.props.style).color)
      .toBe(tc.warning);

    await typeInto(tree, 'settings.syncEncryptionPassphrase', 'correct horse');
    await typeInto(tree, 'settings.syncEncryptionPassphraseConfirm', 'battery staple');
    await press(tree, 'settings.syncEncryptionEnable');
    const error = findText(tree, 'settings.syncEncryptionErrorMismatch');
    expect(flatStyle(error?.props.style).color).toBe(tc.danger);

    expect(error?.props.accessibilityRole).toBe('alert');
    expect(error?.props.accessibilityLiveRegion).toBe('assertive');
  });

  it('announces the passphrase reveal as a switch', async () => {
    const tree = await renderCard();
    await press(tree, 'settings.syncEncryptionEnable');
    const toggle = tree.root
      .findAllByType(TouchableOpacity)
      .find((node) => node.findAllByType(Text)
        .some((child) => child.props.children === 'settings.syncEncryptionShowPassphrase'));

    expect(toggle?.props.accessibilityRole).toBe('switch');
    expect(toggle?.props.accessibilityState).toEqual({ checked: false });
  });
});

describe('SyncEncryptionCard transport refresh (#1001)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    encryptionMocks.getSyncEncryptionStatus.mockResolvedValue({ state: 'off' });
    encryptionMocks.isSyncEncryptionBackendPending.mockResolvedValue(false);
  });

  it('re-reads encryption state when a transport action finishes', async () => {
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(<SyncEncryptionCard appData={appData} t={t} tc={tc} transportBusy />);
    });
    expect(texts(tree)).not.toContain('settings.syncEncryptionLockedTitle');


    encryptionMocks.getSyncEncryptionStatus.mockResolvedValue({ state: 'remote-encrypted-no-key' });
    await act(async () => {
      tree.update(<SyncEncryptionCard appData={appData} t={t} tc={tc} transportBusy={false} />);
    });
    expect(texts(tree)).toContain('settings.syncEncryptionLockedTitle');
  });
});
