// Settings → About: which Counter this is, and whether a newer one is out.
//
// The check runs in the main process against the project's GitHub releases
// (src/main/services/updateCheck.ts). On Windows and Linux, automatic updates
// (autoUpdate.ts) download a newer version in the background and install it
// when no shift is open; the owner can switch that off here. Otherwise (a Mac,
// or switched off) the owner opens the release page on the shop PC, gets the
// installer for this edition and runs it over the old one (CLAUDE.md §16).

import { useEffect, useState } from 'react';
import { counter } from '../../lib/ipc';
import type { AppAboutResponse, AppAutoUpdateState, AppCloudBackupStatus, AppUpdateInfo } from '../../../shared/types/ipc';
import { useSession } from '../../store/session';
import { Checkbox } from '../../components/ui/checkbox';
import { FeedbackBanner } from '../../components/FeedbackBanner';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../components/ui/card';
import { formatDate } from '../../lib/dates';

const PLATFORM_NAMES: Record<string, string> = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' };

export function formatWhen(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
}

export function AboutTab() {
  const [about, setAbout] = useState<AppAboutResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const role = useSession((s) => s.workerRole);
  const isOwner = role === 'OWNER' || role === 'FOUNDER';

  useEffect(() => {
    void (async () => {
      const r = await counter.appAbout();
      if (r.success) setAbout(r.data); else setError(r.error);
    })();
  }, []);

  async function checkNow() {
    setChecking(true); setError(null);
    const r = await counter.appCheckForUpdate();
    setChecking(false);
    if (!r.success) { setError(r.error); return; }
    setAbout((a) => (a ? { ...a, update: r.data } : a));
  }

  async function setAuto(enabled: boolean) {
    setError(null);
    const r = await counter.appSetAutoUpdate(enabled);
    if (!r.success) { setError(r.error); return; }
    setAbout((a) => (a ? { ...a, autoUpdate: r.data } : a));
  }

  async function installNow() {
    setError(null);
    const r = await counter.appInstallUpdateNow();
    if (!r.success) setError(r.error);
  }

  async function openDownloadPage() {
    const r = await counter.appOpenDownloadPage();
    if (!r.success) setError(r.error);
  }

  if (!about) {
    return error ? <FeedbackBanner>{error}</FeedbackBanner> : <p className="text-sm text-text-tertiary">Loading…</p>;
  }
  const update = about.update;
  const auto = about.autoUpdate;
  const autoOn = !!auto?.supported && auto.enabled;

  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <Card>
        <CardHeader>
          <CardTitle>{about.editionName}</CardTitle>
          <CardDescription>The till software on this computer.</CardDescription>
        </CardHeader>
        <CardContent>
          <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
            <dt className="text-text-secondary">Version</dt>
            <dd className="font-mono tnum">{about.version}</dd>
            <dt className="text-text-secondary">Computer</dt>
            <dd>{PLATFORM_NAMES[about.platform] ?? about.platform} ({about.arch})</dd>
          </dl>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2">
            Updates <UpdateBadge update={update} />
          </CardTitle>
          <CardDescription>
            {autoOn
              ? 'Counter looks for a new version every few hours when the computer is online, downloads it, and installs it when no shift is open.'
              : 'Counter looks for a new version twice a day when the computer is online. It downloads nothing by itself.'}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {auto && (
            <AutoUpdatePanel auto={auto} isOwner={isOwner} onShopPc={about.canOpenDownloadPage}
              onToggle={(v) => void setAuto(v)} onInstallNow={() => void installNow()} />
          )}
          {autoOn && update?.status === 'AVAILABLE' && update.latestVersion ? (
            <p className="text-sm">
              Version <span className="font-mono tnum">{update.latestVersion}</span> is out. This till runs{' '}
              <span className="font-mono tnum">{update.currentVersion}</span> and will update itself.
            </p>
          ) : update?.status === 'AVAILABLE' && update.latestVersion ? (
            <div className="flex flex-col gap-3">
              <p className="text-base font-semibold">
                Version <span className="font-mono tnum">{update.latestVersion}</span> is available
                {update.releasedAt ? ` (released ${formatDate(update.releasedAt)})` : ''}.
                This till runs <span className="font-mono tnum">{update.currentVersion}</span>.
              </p>
              <ol className="list-decimal space-y-1 pl-5 text-sm text-text-secondary">
                <li>Close the day and back up (Backups tab). Copy the backup to a USB stick.</li>
                <li>
                  On the download page, get{' '}
                  {update.installerName
                    ? <span className="font-mono text-text-primary">{update.installerName}</span>
                    : <>the {about.editionName} installer for {PLATFORM_NAMES[about.platform] ?? about.platform}</>}
                  .
                </li>
                <li>Close Counter, run the installer, then open Counter again.</li>
              </ol>
              <p className="text-sm text-text-secondary">
                Sales, stock, customers and settings stay as they are. Counter saves a copy of the database before it updates it.
              </p>
              {about.canOpenDownloadPage
                ? <Button variant="primary" className="self-start" onClick={() => void openDownloadPage()}>Open download page</Button>
                : <p className="text-sm text-text-tertiary">Open the download page on the shop PC.</p>}
              {update.notes && (
                <details className="text-sm">
                  <summary className="cursor-pointer text-text-secondary">Release notes</summary>
                  <p className="mt-2 whitespace-pre-line text-text-secondary">{update.notes}</p>
                </details>
              )}
            </div>
          ) : update?.status === 'UP_TO_DATE' ? (
            <p className="text-sm">This is the latest version.</p>
          ) : (
            <p className="text-sm text-text-secondary">
              {update?.error
                ? 'Couldn’t check for updates. The computer may be offline; Counter will try again later.'
                : 'Not checked yet. Counter checks shortly after it starts.'}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-3 text-xs text-text-tertiary">
            <Button size="sm" onClick={() => void checkNow()} disabled={checking}>
              {checking ? 'Checking…' : 'Check now'}
            </Button>
            <span>Last checked {formatWhen(update?.checkedAt ?? null)}</span>
            {update?.error && <span>· last attempt: {update.error}</span>}
          </div>
          {error && <FeedbackBanner>{error}</FeedbackBanner>}
        </CardContent>
      </Card>

      {about.cloudBackup && <OnlineBackupCard backup={about.cloudBackup} />}
    </div>
  );
}

/** The automatic online copy of the database (src/main/services/cloudBackup.ts). */
function OnlineBackupCard({ backup }: { backup: AppCloudBackupStatus }) {
  const stale = backup.enabled && !!backup.lastSuccessAt
    && Date.now() - new Date(backup.lastSuccessAt).getTime() > 3 * 24 * 60 * 60 * 1000;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          Online backup{' '}
          {!backup.enabled ? <Badge>Off</Badge>
            : !backup.lastSuccessAt ? <Badge>Not saved yet</Badge>
            : stale ? <Badge tone="warning">Out of date</Badge>
            : <Badge tone="success">Saved</Badge>}
        </CardTitle>
        <CardDescription>
          Counter saves a copy of this shop’s records online about once a day when the computer
          is on the internet. Nothing needs setting up. Keep the USB backup too.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-2 text-sm">
        {!backup.enabled ? (
          <p className="text-text-secondary">{backup.disabledReason}</p>
        ) : (
          <>
            <p>
              {backup.lastSuccessAt
                ? <>Last saved {formatWhen(backup.lastSuccessAt)}
                    {backup.lastSizeBytes != null && <> ({formatSize(backup.lastSizeBytes)})</>}.</>
                : 'No copy has been saved online yet. Counter tries a few minutes after it starts.'}
            </p>
            {backup.running && <p className="text-text-secondary">Saving a copy now…</p>}
            {backup.lastError && (
              <p className="text-xs text-text-tertiary">
                Last attempt {formatWhen(backup.lastAttemptAt)} didn’t go through: {backup.lastError}.
                Counter tries again within the hour.
              </p>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

function formatSize(bytes: number): string {
  return bytes >= 1_048_576 ? `${(bytes / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function AutoUpdatePanel({ auto, isOwner, onShopPc, onToggle, onInstallNow }: {
  auto: AppAutoUpdateState;
  isOwner: boolean;
  onShopPc: boolean;
  onToggle: (enabled: boolean) => void;
  onInstallNow: () => void;
}) {
  if (!auto.supported) {
    return auto.unsupportedReason
      ? <p className="text-xs text-text-tertiary">Automatic updates: {auto.unsupportedReason}</p>
      : null;
  }
  return (
    <div className="rounded-lg flex flex-col gap-3 border border-border-subtle p-3">
      <label className="flex items-start gap-3 text-sm">
        <Checkbox className="mt-0.5" checked={auto.enabled} disabled={!isOwner}
          onCheckedChange={(checked) => onToggle(checked === true)} />
        <span>Install updates automatically
          <small className="block text-xs text-text-secondary mt-1">
            New versions download in the background. Counter installs one only when every shift is
            closed, then starts again by itself. It saves a copy of the database first.
          </small>
        </span>
      </label>
      {!isOwner && <p className="text-xs text-text-tertiary">Only an owner or founder can change this.</p>}
      {auto.enabled && auto.status === 'DOWNLOADING' && (
        <p className="text-sm">Downloading version <span className="font-mono tnum">{auto.version}</span>
          {auto.percent != null ? ` (${auto.percent}%)` : ''}…</p>
      )}
      {auto.status === 'READY' && (
        <div className="flex flex-col gap-2">
          <p className="text-sm font-semibold">
            Version <span className="font-mono tnum">{auto.version}</span> is downloaded.
            {auto.enabled ? ' It installs when every shift is closed.' : ' Automatic install is off.'}
          </p>
          {isOwner && onShopPc && (
            <Button size="sm" variant="primary" className="self-start" onClick={onInstallNow}>
              Install now and restart
            </Button>
          )}
        </div>
      )}
      {auto.status === 'INSTALLING' && <p className="text-sm font-semibold">Installing — Counter will close and start again.</p>}
      {auto.enabled && auto.status === 'ERROR' && auto.error && (
        <p className="text-xs text-text-tertiary">Last download attempt failed: {auto.error}. Counter will try again.</p>
      )}
    </div>
  );
}

function UpdateBadge({ update }: { update: AppUpdateInfo | null }) {
  if (update?.status === 'AVAILABLE') return <Badge tone="accent">Update available</Badge>;
  if (update?.status === 'UP_TO_DATE') return <Badge tone="success">Up to date</Badge>;
  return <Badge>Not known</Badge>;
}
