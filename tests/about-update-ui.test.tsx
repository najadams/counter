// @vitest-environment jsdom
//
// Settings → About shows the version and what to do about an update; the Home
// notice appears for a newer release and "Remind tomorrow" hides it.

import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppAboutResponse } from '../src/shared/types/ipc';

const counterMock = vi.hoisted(() => ({
  appAbout: vi.fn(),
  appCheckForUpdate: vi.fn(),
  appOpenDownloadPage: vi.fn(),
  appSetAutoUpdate: vi.fn(),
  appInstallUpdateNow: vi.fn(),
}));
vi.mock('../src/renderer/lib/ipc', () => ({ counter: counterMock, isDesktopHost: true }));
const sessionRole = vi.hoisted(() => ({ role: 'OWNER' as string }));
vi.mock('../src/renderer/store/session', () => ({
  useSession: (sel: (s: { workerRole: string }) => unknown) => sel({ workerRole: sessionRole.role }),
}));

import { AboutTab } from '../src/renderer/screens/settings/AboutTab';
import { UpdateBanner } from '../src/renderer/components/UpdateBanner';

const base: AppAboutResponse = {
  version: '0.4.1', edition: 'FRIENDLY', editionName: 'Counter Friendly', platform: 'win32', arch: 'x64',
  canOpenDownloadPage: true,
  autoUpdate: null,
  cloudBackup: null,
  update: {
    status: 'AVAILABLE', currentVersion: '0.4.1', latestVersion: '0.4.2', releasedAt: '2026-09-25T09:00:00Z',
    releaseUrl: 'https://github.com/najadams/counter/releases/tag/v0.4.2',
    installerName: 'Counter-Friendly-Setup-0.4.2-x64.exe', notes: 'Corrections keep what was paid.',
    checkedAt: '2026-09-25T10:00:00Z', error: null,
  },
};

beforeEach(() => {
  for (const fn of Object.values(counterMock)) fn.mockReset();
  counterMock.appOpenDownloadPage.mockResolvedValue({ success: true, data: { opened: true } });
  localStorage.clear();
  sessionRole.role = 'OWNER';
});

const auto = (over: Partial<NonNullable<AppAboutResponse['autoUpdate']>> = {}): NonNullable<AppAboutResponse['autoUpdate']> => ({
  supported: true, enabled: true, status: 'IDLE', version: null, percent: null, error: null, unsupportedReason: null, ...over,
});

describe('automatic updates in Settings → About', () => {
  it('says the till updates itself instead of listing manual steps', async () => {
    counterMock.appAbout.mockResolvedValue({ success: true, data: { ...base, autoUpdate: auto() } });
    render(<AboutTab />);
    expect(await screen.findByText(/will update itself/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open download page' })).toBeNull();
    expect(screen.getByRole('checkbox')).toBeChecked();
  });

  it('a downloaded update offers Install now to the owner, and the owner can switch it off', async () => {
    counterMock.appAbout.mockResolvedValue({ success: true, data: { ...base, autoUpdate: auto({ status: 'READY', version: '0.4.2' }) } });
    counterMock.appInstallUpdateNow.mockResolvedValue({ success: false, error: 'Close every open shift first, so nobody is selling when Counter restarts.' });
    counterMock.appSetAutoUpdate.mockResolvedValue({ success: true, data: auto({ enabled: false, status: 'READY', version: '0.4.2' }) });
    render(<AboutTab />);
    expect(await screen.findByText(/It installs when every shift is closed/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Install now and restart' }));
    expect(await screen.findByText(/Close every open shift first/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('checkbox'));
    expect(counterMock.appSetAutoUpdate).toHaveBeenCalledWith(false);
    expect(await screen.findByText(/Automatic install is off/)).toBeInTheDocument();
  });

  it('a cashier sees the switch but cannot change it or install', async () => {
    sessionRole.role = 'CASHIER';
    counterMock.appAbout.mockResolvedValue({ success: true, data: { ...base, autoUpdate: auto({ status: 'READY', version: '0.4.2' }) } });
    render(<AboutTab />);
    expect(await screen.findByText('Only an owner or founder can change this.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Install now and restart' })).toBeNull();
  });

  it('on a Mac, says why it cannot update itself and keeps the manual steps', async () => {
    counterMock.appAbout.mockResolvedValue({
      success: true,
      data: { ...base, platform: 'darwin', autoUpdate: auto({ supported: false, enabled: false, status: 'UNSUPPORTED', unsupportedReason: 'On a Mac, install updates from the download page (automatic updates need a signed app).' }) },
    });
    render(<AboutTab />);
    expect(await screen.findByText(/automatic updates need a signed app/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open download page' })).toBeInTheDocument();
  });

  it('the Home notice says it installs by itself, with no download button', async () => {
    counterMock.appAbout.mockResolvedValue({ success: true, data: { ...base, autoUpdate: auto({ status: 'READY', version: '0.4.2' }) } });
    render(<UpdateBanner />);
    expect(await screen.findByText(/It is downloaded and installs when every shift is closed/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Download page' })).toBeNull();
  });
});
afterEach(cleanup);

describe('Settings → About', () => {
  it('shows the version, and how to install an available update', async () => {
    counterMock.appAbout.mockResolvedValue({ success: true, data: base });
    render(<AboutTab />);
    expect(await screen.findByText('Counter Friendly')).toBeInTheDocument();
    expect(screen.getByText('0.4.1', { selector: 'dd' })).toBeInTheDocument();
    expect(screen.getByText('Update available')).toBeInTheDocument();
    expect(screen.getByText('Counter-Friendly-Setup-0.4.2-x64.exe')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Open download page' }));
    expect(counterMock.appOpenDownloadPage).toHaveBeenCalledOnce();
  });

  it('on a phone, says to use the shop PC instead of offering the button', async () => {
    counterMock.appAbout.mockResolvedValue({ success: true, data: { ...base, canOpenDownloadPage: false } });
    render(<AboutTab />);
    expect(await screen.findByText('Open the download page on the shop PC.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open download page' })).toBeNull();
  });

  it('checks again on request', async () => {
    counterMock.appAbout.mockResolvedValue({ success: true, data: { ...base, update: null } });
    counterMock.appCheckForUpdate.mockResolvedValue({
      success: true, data: { ...base.update!, status: 'UP_TO_DATE', latestVersion: '0.4.1' },
    });
    render(<AboutTab />);
    fireEvent.click(await screen.findByRole('button', { name: 'Check now' }));
    expect(await screen.findByText('This is the latest version.')).toBeInTheDocument();
    expect(screen.getByText('Up to date')).toBeInTheDocument();
  });

  it('offline: says so plainly', async () => {
    counterMock.appAbout.mockResolvedValue({
      success: true,
      data: { ...base, update: { ...base.update!, status: 'UNKNOWN', latestVersion: null, checkedAt: null, error: 'fetch failed' } },
    });
    render(<AboutTab />);
    expect(await screen.findByText(/Couldn’t check for updates/)).toBeInTheDocument();
  });
});

describe('Home update notice', () => {
  it('shows a newer release until "Remind tomorrow"', async () => {
    counterMock.appAbout.mockResolvedValue({ success: true, data: base });
    const { unmount } = render(<UpdateBanner />);
    expect(await screen.findByText('Counter Friendly 0.4.2 is available. This till runs 0.4.1.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remind tomorrow' }));
    expect(screen.queryByText(/is available/)).toBeNull();
    unmount();

    // Still hidden on the next visit to Home, for the same version…
    render(<UpdateBanner />);
    await screen.findByText((_, el) => el === document.body);
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByText(/is available/)).toBeNull();
    cleanup();

    // …but a newer release shows straight away.
    counterMock.appAbout.mockResolvedValue({
      success: true, data: { ...base, update: { ...base.update!, latestVersion: '0.4.3' } },
    });
    render(<UpdateBanner />);
    expect(await screen.findByText('Counter Friendly 0.4.3 is available. This till runs 0.4.1.')).toBeInTheDocument();
  });

  it('shows nothing when up to date', async () => {
    counterMock.appAbout.mockResolvedValue({
      success: true, data: { ...base, update: { ...base.update!, status: 'UP_TO_DATE', latestVersion: '0.4.1' } },
    });
    const { container } = render(<UpdateBanner />);
    await new Promise((r) => setTimeout(r, 0));
    expect(container).toBeEmptyDOMElement();
  });
});

describe('online backup in Settings → About', () => {
  const cloud = (over: Partial<NonNullable<AppAboutResponse['cloudBackup']>> = {}): NonNullable<AppAboutResponse['cloudBackup']> => ({
    enabled: true, disabledReason: null, lastSuccessAt: new Date().toISOString(), lastSizeBytes: 3_400_000,
    lastAttemptAt: new Date().toISOString(), lastError: null, running: false, ...over,
  });

  it('shows when the shop’s records were last saved online', async () => {
    counterMock.appAbout.mockResolvedValue({ success: true, data: { ...base, cloudBackup: cloud() } });
    render(<AboutTab />);
    expect(await screen.findByText('Saved')).toBeInTheDocument();
    expect(screen.getByText(/Last saved .*3\.2 MB/)).toBeInTheDocument();
  });

  it('says so when no copy has been saved, and why the last try failed', async () => {
    counterMock.appAbout.mockResolvedValue({
      success: true,
      data: { ...base, cloudBackup: cloud({ lastSuccessAt: null, lastSizeBytes: null, lastError: 'getaddrinfo ENOTFOUND' }) },
    });
    render(<AboutTab />);
    expect(await screen.findByText('Not saved yet')).toBeInTheDocument();
    expect(screen.getByText(/didn’t go through: getaddrinfo ENOTFOUND/)).toBeInTheDocument();
  });

  it('says why it is off', async () => {
    counterMock.appAbout.mockResolvedValue({
      success: true,
      data: { ...base, cloudBackup: cloud({ enabled: false, disabledReason: 'Not in a development run.' }) },
    });
    render(<AboutTab />);
    expect(await screen.findByText('Not in a development run.')).toBeInTheDocument();
  });
});
