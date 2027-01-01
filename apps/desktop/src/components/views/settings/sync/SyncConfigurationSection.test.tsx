import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { SyncConfigurationSection } from './SyncConfigurationSection';
import { dismissCleartextSyncWarning, getCleartextSyncDestination } from '../../../../lib/cleartext-sync-warning';

const baseProps: Parameters<typeof SyncConfigurationSection>[0] = {
    t: {
        syncSetupGuideTitle: 'Data & Sync setup guide',
        sync: 'Sync',
        syncDescription: 'Sync description',
        syncBackend: 'Sync backend',
        syncBackendOff: 'Off',
        syncBackendFile: 'File',
        syncBackendWebdav: 'WebDAV',
        syncBackendCloud: 'Self-Hosted',
        syncBackendCloudkit: 'iCloud',
        syncBackendChoiceHint: 'Choose one sync method. Turn sync off to keep data local to this device.',
        syncBackendGroupCloud: 'Cloud Sync',
        syncBackendGroupCloudDesc: 'Easy account sync handled by Mindwtr.',
        syncBackendGroupFile: 'Folder / File Sync',
        syncBackendGroupFileDesc: 'Bring your own local synced folder.',
        syncBackendGroupAdvanced: 'Advanced / Custom Server',
        syncBackendGroupAdvancedDesc: 'Use WebDAV or your own Mindwtr Cloud endpoint.',
        syncFolderLocation: 'Folder',
        savePath: 'Save',
        browse: 'Browse',
        testFolder: 'Test folder',
        testingFolder: 'Testing folder…',
        folderTestSucceeded: 'Folder test passed.',
        portalPathNote: 'This path is a sandbox mapping to the folder you chose. External tools should watch the original folder.',
        pathHint: 'Path hint',
        webdavUrl: 'WebDAV URL',
        webdavHint: 'WebDAV hint',
        webdavUrlPlaceholder: 'https://example.com/folder',
        webdavUsername: 'Username',
        webdavPassword: 'Password',
        webdavSave: 'Save WebDAV',
        testConnection: 'Test connection',
        webdavTestHint: 'WebDAV test hint',
        webdavTestAccessibility: 'Test WebDAV connection',
        allowInsecureHttp: 'Allow insecure connections',
        allowInsecureHttpHint: 'Only use this on trusted networks.',
        cleartextSyncWarningWebdav: 'WebDAV sync is using HTTP. Data is unencrypted; use it only on a trusted network.',
        cleartextSyncWarningCloud: 'Self-hosted sync is using HTTP. Data is unencrypted; use it only on a trusted network.',
        cloudUrl: 'Cloud URL',
        cloudHint: 'Cloud hint',
        cloudToken: 'Cloud token',
        cloudTokenHint: 'Cloud token hint',
        cloudRememberToken: 'Remember token on this browser',
        cloudRememberTokenHint: 'Remember token hint',
        cloudSave: 'Save cloud',
        cloudProvider: 'Cloud provider',
        cloudProviderSelfHosted: 'Self-hosted',
        cloudProviderDropbox: 'Dropbox',
        cloudkitDesc: 'CloudKit description',
        dropboxAppKey: 'Dropbox account',
        dropboxAppKeyHint: 'Dropbox app key is injected at build/release time.',
        dropboxRedirectUri: 'Redirect URI',
        dropboxStatus: 'Status',
        dropboxConnected: 'Connected',
        dropboxNotConnected: 'Not connected',
        dropboxConnect: 'Connect Dropbox',
        dropboxDisconnect: 'Disconnect Dropbox',
        dropboxTest: 'Test connection',
        dropboxTestReachable: 'Reachable',
        dropboxTestFailed: 'Failed',
        calendarFeed: 'Calendar subscription',
        calendarFeedDesc: 'Publish a read-only feed.',
        calendarFeedWarning: 'Anyone with this URL can read the feed.',
        calendarFeedNone: 'No feed published yet.',
        calendarFeedCopy: 'Copy URL',
        calendarFeedGenerate: 'Generate URL',
        calendarFeedRegenerate: 'Regenerate',
        calendarFeedRevoke: 'Revoke',
        invalidUrlHttp: 'Invalid URL. Use http/https.',
    } as any,
    isTauri: true,
    syncBackend: 'cloud',
    onSetSyncBackend: vi.fn(),
    syncPath: '',
    onSyncPathChange: vi.fn(),
    onSaveSyncPath: vi.fn(),
    onBrowseSyncPath: vi.fn(),
    isTestingSyncPath: false,
    onTestSyncPath: vi.fn(),
    webdavUrl: '',
    webdavUsername: '',
    webdavPassword: '',
    webdavHasPassword: false,
    webdavAllowInsecureHttp: false,
    isSavingWebDav: false,
    isTestingWebDav: false,
    webdavTestState: 'idle',
    onWebdavUrlChange: vi.fn(),
    onWebdavUsernameChange: vi.fn(),
    onWebdavPasswordChange: vi.fn(),
    onWebdavAllowInsecureHttpChange: vi.fn(),
    onSaveWebDav: vi.fn(),
    onTestWebDavConnection: vi.fn(),
    cloudUrl: '',
    cloudToken: '',
    cloudRememberToken: false,
    cloudAllowInsecureHttp: false,
    cloudProvider: 'dropbox',
    dropboxConfigured: true,
    dropboxConnected: true,
    dropboxBusy: false,
    dropboxAuthInProgress: false,
    dropboxRedirectUri: 'http://127.0.0.1:53682/oauth/dropbox/callback',
    dropboxTestState: 'idle',
    onCloudUrlChange: vi.fn(),
    onCloudTokenChange: vi.fn(),
    onCloudRememberTokenChange: vi.fn(),
    onCloudAllowInsecureHttpChange: vi.fn(),
    onCloudProviderChange: vi.fn(),
    onSaveCloud: vi.fn(),
    calendarFeedUrl: null,
    calendarFeedBusy: false,
    onCopyCalendarFeedUrl: vi.fn(),
    onGenerateCalendarFeed: vi.fn(),
    onRevokeCalendarFeed: vi.fn(),
    onConnectDropbox: vi.fn(),
    onDisconnectDropbox: vi.fn(),
    onTestDropboxConnection: vi.fn(),
    isMacOS: false,
    webdavUrlError: false,
    cloudUrlError: false,
    isTestingCloud: false,
    cloudTestState: 'idle',
    onTestCloudConnection: vi.fn(),
} as any;

describe('SyncConfigurationSection', () => {
    it('shows a folder as the example WebDAV address, in the language of the app (#1739)', () => {
        const { getByLabelText } = render(<SyncConfigurationSection {...baseProps} syncBackend="webdav" />);
        expect(getByLabelText('WebDAV URL')).toHaveAttribute('placeholder', 'https://example.com/folder');
    });

    it('keeps the HTTP indication in settings after the banner is acknowledged', () => {
        dismissCleartextSyncWarning(getCleartextSyncDestination('webdav', 'http://sync.example.com/dav')!);
        const webdav = render(<SyncConfigurationSection {...baseProps} syncBackend="webdav" webdavUrl="http://sync.example.com/dav" />);
        expect(webdav.getByText(/WebDAV sync is using HTTP/)).toBeInTheDocument();
        webdav.rerender(<SyncConfigurationSection {...baseProps} syncBackend="webdav" webdavUrl="https://sync.example.com/dav" webdavAllowInsecureHttp />);
        expect(webdav.queryByText(/WebDAV sync is using HTTP/)).not.toBeInTheDocument();
        webdav.unmount();

        const cloud = render(<SyncConfigurationSection {...baseProps} syncBackend="cloud" cloudProvider="selfhosted" cloudUrl="http://sync.example.com" />);
        expect(cloud.getByText(/Self-hosted sync is using HTTP/)).toBeInTheDocument();
        cloud.rerender(<SyncConfigurationSection {...baseProps} syncBackend="cloud" cloudProvider="selfhosted" cloudUrl="http://localhost:3000" />);
        expect(cloud.queryByText(/Self-hosted sync is using HTTP/)).not.toBeInTheDocument();
    });

    it('names the WebDAV and self-hosted fields by their visible labels', () => {
        const webdav = render(<SyncConfigurationSection {...baseProps} syncBackend="webdav" />);
        expect(webdav.getByLabelText('WebDAV URL')).toBeInstanceOf(HTMLInputElement);
        expect(webdav.getByLabelText('Username')).toBeInstanceOf(HTMLInputElement);
        expect(webdav.getByLabelText('Password')).toBeInstanceOf(HTMLInputElement);
        webdav.unmount();

        const cloud = render(<SyncConfigurationSection {...baseProps} syncBackend="cloud" cloudProvider="selfhosted" />);
        expect(cloud.getByLabelText('Cloud URL')).toBeInstanceOf(HTMLInputElement);
        expect(cloud.getByLabelText('Cloud token')).toBeInstanceOf(HTMLInputElement);
    });

    it('keeps spelling and autofill helpers out of URL, login, token and path fields', () => {
        const noTextHelpers = { spellcheck: 'false', autocorrect: 'off', autocapitalize: 'off' };
        const expectAttributes = (element: HTMLElement, expected: Record<string, string>) => {
            Object.entries({ ...noTextHelpers, ...expected }).forEach(([name, value]) => expect(element).toHaveAttribute(name, value));
        };
        const webdav = render(<SyncConfigurationSection {...baseProps} syncBackend="webdav" />);
        expectAttributes(webdav.getByLabelText('WebDAV URL'), { type: 'url', autocomplete: 'url' });
        expectAttributes(webdav.getByLabelText('Username'), { autocomplete: 'username' });
        expectAttributes(webdav.getByLabelText('Password'), { type: 'password', autocomplete: 'current-password' });
        webdav.unmount();

        const cloud = render(<SyncConfigurationSection {...baseProps} syncBackend="cloud" cloudProvider="selfhosted" calendarFeedUrl="https://sync.example.com/feed.ics" />);
        expectAttributes(cloud.getByLabelText('Cloud URL'), { type: 'url', autocomplete: 'url' });
        expectAttributes(cloud.getByLabelText('Cloud token'), { type: 'password', autocomplete: 'off' });
        expectAttributes(cloud.getByLabelText('Calendar subscription'), { type: 'url', autocomplete: 'off' });
        cloud.unmount();

        const file = render(<SyncConfigurationSection {...baseProps} syncBackend="file" />);
        expectAttributes(file.getByLabelText('Folder'), { autocomplete: 'off' });
    });

    it('offers a folder test and explains document-portal paths', () => {
        const onTestSyncPath = vi.fn();
        const { getByRole, getByText, queryByText, rerender } = render(
            <SyncConfigurationSection
                {...baseProps}
                syncBackend="file"
                syncPath="/run/user/1000/doc/portal-id/Sync"
                onTestSyncPath={onTestSyncPath}
            />
        );

        fireEvent.click(getByRole('button', { name: 'Test folder' }));

        expect(onTestSyncPath).toHaveBeenCalledTimes(1);
        expect(getByRole('textbox', { name: 'Folder' })).toHaveValue('/run/user/1000/doc/portal-id/Sync');
        expect(getByText(baseProps.t.portalPathNote)).toBeInTheDocument();

        rerender(
            <SyncConfigurationSection
                {...baseProps}
                syncBackend="file"
                syncPath="/home/user/Sync"
                onTestSyncPath={onTestSyncPath}
            />
        );
        expect(queryByText(baseProps.t.portalPathNote)).not.toBeInTheDocument();
    });

    it('disables the folder test while it is running', () => {
        const { getByRole } = render(
            <SyncConfigurationSection
                {...baseProps}
                syncBackend="file"
                syncPath="/home/user/Sync"
                isTestingSyncPath
            />
        );

        expect(getByRole('button', { name: 'Testing folder…' })).toBeDisabled();
    });

    it('shows Dropbox as a first-level sync backend without the nested cloud provider picker', () => {
        const { getByRole, queryByText } = render(<SyncConfigurationSection {...baseProps} />);
        const dropboxButton = getByRole('button', { name: /^Dropbox$/ });
        const selfHostedButton = getByRole('button', { name: /^Self-hosted$/ });

        expect(dropboxButton).toBeInTheDocument();
        expect(dropboxButton).toHaveAttribute('aria-pressed', 'true');
        expect(selfHostedButton).toBeInTheDocument();
        expect(selfHostedButton).toHaveAttribute('aria-pressed', 'false');
        expect(queryByText('Cloud Sync')).toBeInTheDocument();
        expect(queryByText('Easy account sync handled by Mindwtr.')).toBeInTheDocument();
        expect(queryByText('Folder / File Sync')).not.toBeInTheDocument();
        expect(queryByText('Advanced / Custom Server')).not.toBeInTheDocument();
        expect(queryByText('Cloud provider')).not.toBeInTheDocument();
        expect(queryByText('Sync description')).not.toBeInTheDocument();
        expect(getByRole('link', { name: /Data & Sync setup guide/ })).toHaveAttribute(
            'href',
            'https://docs.mindwtr.app/data-sync/'
        );
    });

    it('shows the selected backend group instead of all groups at once', () => {
        const { queryByText } = render(
            <SyncConfigurationSection
                {...baseProps}
                syncBackend="webdav"
                cloudProvider="dropbox"
            />
        );

        expect(queryByText('Advanced / Custom Server')).toBeInTheDocument();
        expect(queryByText('Use WebDAV or your own Mindwtr Cloud endpoint.')).toBeInTheDocument();
        expect(queryByText('Cloud Sync')).not.toBeInTheDocument();
        expect(queryByText('Folder / File Sync')).not.toBeInTheDocument();
    });

    it('uses settings-style switches for insecure HTTP options', () => {
        const onWebdavAllowInsecureHttpChange = vi.fn();
        const { getByRole, queryByRole } = render(
            <SyncConfigurationSection
                {...baseProps}
                syncBackend="webdav"
                onWebdavAllowInsecureHttpChange={onWebdavAllowInsecureHttpChange}
            />
        );

        const switchControl = getByRole('switch', { name: 'Allow insecure connections' });
        expect(switchControl).toHaveAttribute('aria-checked', 'false');
        expect(queryByRole('checkbox')).not.toBeInTheDocument();

        fireEvent.click(switchControl);

        expect(onWebdavAllowInsecureHttpChange).toHaveBeenCalledWith(true);
    });

    it('shows the remember-token switch only for browser self-hosted sync', () => {
        const onCloudRememberTokenChange = vi.fn();
        const { getByRole, rerender, queryByRole } = render(
            <SyncConfigurationSection
                {...baseProps}
                isTauri={false}
                cloudProvider="selfhosted"
                cloudRememberToken={false}
                onCloudRememberTokenChange={onCloudRememberTokenChange}
            />
        );

        const switchControl = getByRole('switch', { name: 'Remember token on this browser' });
        expect(switchControl).toHaveAttribute('aria-checked', 'false');

        fireEvent.click(switchControl);

        expect(onCloudRememberTokenChange).toHaveBeenCalledWith(true);

        rerender(
            <SyncConfigurationSection
                {...baseProps}
                isTauri
                cloudProvider="selfhosted"
                cloudRememberToken={false}
                onCloudRememberTokenChange={onCloudRememberTokenChange}
            />
        );

        expect(queryByRole('switch', { name: 'Remember token on this browser' })).not.toBeInTheDocument();
    });

    it('keeps Dropbox selection backward-compatible with the stored cloud backend shape', () => {
        const onSetSyncBackend = vi.fn();
        const onCloudProviderChange = vi.fn();
        const { getByRole } = render(
            <SyncConfigurationSection
                {...baseProps}
                cloudProvider="selfhosted"
                syncBackend="file"
                onCloudProviderChange={onCloudProviderChange}
                onSetSyncBackend={onSetSyncBackend}
            />
        );

        fireEvent.click(getByRole('button', { name: /^Dropbox$/ }));

        expect(onCloudProviderChange).toHaveBeenCalledWith('dropbox');
        expect(onSetSyncBackend).toHaveBeenCalledWith('cloud');
    });

    it('offers the calendar subscription controls only for self-hosted sync', () => {
        const onGenerateCalendarFeed = vi.fn();
        const { getByRole, queryByRole, queryByText, rerender } = render(
            <SyncConfigurationSection {...baseProps} cloudProvider="dropbox" />
        );

        expect(queryByText('Calendar subscription')).not.toBeInTheDocument();

        rerender(
            <SyncConfigurationSection
                {...baseProps}
                cloudProvider="selfhosted"
                onGenerateCalendarFeed={onGenerateCalendarFeed}
            />
        );

        expect(queryByText('Calendar subscription')).toBeInTheDocument();
        expect(queryByText('Anyone with this URL can read the feed.')).toBeInTheDocument();
        expect(queryByText('No feed published yet.')).toBeInTheDocument();

        expect(queryByRole('button', { name: 'Copy URL' })).not.toBeInTheDocument();
        expect(queryByRole('button', { name: 'Revoke' })).not.toBeInTheDocument();

        fireEvent.click(getByRole('button', { name: 'Generate URL' }));
        expect(onGenerateCalendarFeed).toHaveBeenCalled();
    });

    it('shows the published subscription URL with copy, regenerate and revoke', () => {
        const onCopyCalendarFeedUrl = vi.fn();
        const onRevokeCalendarFeed = vi.fn();
        const { getByDisplayValue, getByRole, queryByRole } = render(
            <SyncConfigurationSection
                {...baseProps}
                cloudProvider="selfhosted"
                calendarFeedUrl="https://example.com/v1/calendar/abc.ics"
                onCopyCalendarFeedUrl={onCopyCalendarFeedUrl}
                onRevokeCalendarFeed={onRevokeCalendarFeed}
            />
        );

        expect(getByDisplayValue('https://example.com/v1/calendar/abc.ics')).toHaveAttribute('readonly');
        expect(queryByRole('button', { name: 'Generate URL' })).not.toBeInTheDocument();
        expect(queryByRole('button', { name: 'Regenerate' })).toBeInTheDocument();

        fireEvent.click(getByRole('button', { name: 'Copy URL' }));
        fireEvent.click(getByRole('button', { name: 'Revoke' }));

        expect(onCopyCalendarFeedUrl).toHaveBeenCalled();
        expect(onRevokeCalendarFeed).toHaveBeenCalled();
    });

    it('hides the Dropbox redirect URI when OAuth is not in progress', () => {
        const { queryByText } = render(<SyncConfigurationSection {...baseProps} />);

        expect(queryByText(/Redirect URI:/i)).not.toBeInTheDocument();
    });

    it('shows the Dropbox redirect URI while OAuth is in progress', () => {
        const { getByText } = render(
            <SyncConfigurationSection
                {...baseProps}
                dropboxAuthInProgress
            />
        );

        expect(getByText(/Redirect URI:/i)).toBeInTheDocument();
        expect(getByText(baseProps.dropboxRedirectUri)).toBeInTheDocument();
    });


    it('shows the translated URL error for the self-hosted and WebDAV fields', () => {
        const selfHosted = render(
            <SyncConfigurationSection {...baseProps} syncBackend="cloud" cloudProvider="selfhosted" cloudUrlError />
        );
        expect(selfHosted.getByText('Invalid URL. Use http/https.')).toBeInTheDocument();
        selfHosted.unmount();

        const webdav = render(
            <SyncConfigurationSection {...baseProps} syncBackend="webdav" webdavUrlError />
        );
        expect(webdav.getByText('Invalid URL. Use http/https.')).toBeInTheDocument();
    });


    it('offers a self-hosted connection test', () => {
        const onTestCloudConnection = vi.fn();
        const { getByRole } = render(
            <SyncConfigurationSection
                {...baseProps}
                syncBackend="cloud"
                cloudProvider="selfhosted"
                cloudUrl="https://sync.example.com"
                onTestCloudConnection={onTestCloudConnection}
            />
        );

        fireEvent.click(getByRole('button', { name: 'Test connection' }));

        expect(onTestCloudConnection).toHaveBeenCalledTimes(1);
    });
});
